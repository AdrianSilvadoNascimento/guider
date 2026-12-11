// Machine-resource helpers for Guider's agent hooks (references/machine-resources.md).
// Dependency-free, no side effects on import. Two jobs: read how much memory the
// machine has left, and recognize long-running services (dev servers, watchers)
// both in a command the agent is about to run and in the processes already
// running, so a second copy can be stopped before it starts.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import os from "node:os";
import { basename, join, resolve, sep } from "node:path";

// ---------------------------------------------------------------------------
// Reading a shell command
// ---------------------------------------------------------------------------

// Drops here-document bodies: text written to a file is not a command.
function stripHeredocs(command) {
  const kept = [];
  let until = null;
  for (const line of command.split("\n")) {
    if (until) {
      if (line.trim() === until) until = null;
      continue;
    }
    kept.push(line);
    const match = line.match(/(?<!<)<<-?\s*(['"]?)([A-Za-z_]\w*)\1/);
    if (match) until = match[2];
  }
  return kept.join("\n");
}

// Splits a shell command into segments (one per simple command), each a list of
// tokens. Quotes are honoured, so `grep "turbo dev" .` yields the single token
// `turbo dev` and never looks like a launch.
export function splitCommand(command) {
  const text = stripHeredocs(String(command ?? ""));
  const segments = [];
  let tokens = [];
  let token = "";
  let open = false; // a token is in progress (it may be an empty quoted string)
  let quote = null;
  const endToken = () => {
    if (open) tokens.push(token);
    token = "";
    open = false;
  };
  const endSegment = () => {
    endToken();
    if (tokens.length) segments.push(tokens);
    tokens = [];
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote === "'") {
      if (char === "'") quote = null;
      else token += char;
    } else if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === "\\" && i + 1 < text.length) token += text[++i];
      else token += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      open = true;
    } else if (char === "\\") {
      if (text[i + 1] === "\n") i++;
      else if (i + 1 < text.length) {
        token += text[++i];
        open = true;
      }
    } else if (char === "#" && !open) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if (char === "\n" || char === ";" || char === "|" || char === "(" || char === ")") {
      endSegment();
    } else if (char === "&") {
      // `2>&1` and `&>file` are redirections; a lone `&` or `&&` ends the command.
      if (text[i - 1] === ">" || text[i - 1] === "<" || text[i + 1] === ">") {
        token += char;
        open = true;
      } else endSegment();
    } else if (char === " " || char === "\t" || char === "\r") {
      endToken();
    } else {
      token += char;
      open = true;
    }
  }
  endSegment();
  return segments;
}

const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ash", "ksh", "fish"]);
const KILLERS = new Set(["kill", "pkill", "killall", "fuser", "kill-port", "taskkill"]);

// Commands that run another command: their own flags are skipped, then the
// wrapped command is read as if it stood alone.
const WRAPPERS = {
  env: { values: ["-u", "--unset", "-C", "--chdir"] },
  sudo: { values: ["-u", "-g"] },
  time: {},
  nohup: {},
  exec: {},
  command: {},
  setsid: {},
  stdbuf: {},
  nice: { values: ["-n", "--adjustment"] },
  timeout: { values: ["-s", "--signal", "-k", "--kill-after"], positionals: 1 },
  "cross-env": {},
  npx: { values: ["-p", "--package"] },
  pnpx: {},
  bunx: {},
};

// The name a token runs as: `/usr/bin/pnpm` and `pnpm.cjs` are both `pnpm`.
function toolName(token) {
  return basename(String(token ?? "")).replace(/\.(c|m)?js$|\.py$|\.exe$|\.cmd$/, "");
}

function dropRedirections(tokens) {
  const kept = [];
  for (let i = 0; i < tokens.length; i++) {
    if (/^\d*[<>]|^&>/.test(tokens[i])) {
      if (/^(\d*(>>?|<|>\|)|&>>?)$/.test(tokens[i])) i++; // the target is the next token
      continue;
    }
    kept.push(tokens[i]);
  }
  return kept;
}

// Strips env assignments and wrapper commands from the front of a segment.
function unwrap(segment) {
  let tokens = dropRedirections(segment);
  for (let round = 0; round < 8; round++) {
    while (tokens.length && ASSIGNMENT.test(tokens[0])) tokens = tokens.slice(1);
    const name = toolName(tokens[0]);
    if (name === "dotenv" || name === "env-cmd") {
      const dashes = tokens.indexOf("--");
      if (dashes < 0) return [];
      tokens = tokens.slice(dashes + 1);
      continue;
    }
    const wrapper = Object.hasOwn(WRAPPERS, name) ? WRAPPERS[name] : null;
    if (!wrapper) return tokens;
    let next = 1;
    while (next < tokens.length && tokens[next].startsWith("-")) next += wrapper.values?.includes(tokens[next]) ? 2 : 1;
    tokens = tokens.slice(next + (wrapper.positionals ?? 0));
  }
  return tokens;
}

// Sorts arguments into positionals and flags. `--flag=value` and, for the flags
// named in `valueFlags`, `--flag value` both record the value. Stops at `--`.
function parseArgs(tokens, valueFlags = []) {
  const positionals = [];
  const flags = new Map();
  let rest = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "--") {
      rest = tokens.slice(i + 1);
      break;
    }
    if (!token.startsWith("-") || token.length === 1) {
      positionals.push(token);
      continue;
    }
    const equals = token.indexOf("=");
    let name = token;
    let value = true;
    if (equals > 0) {
      name = token.slice(0, equals);
      value = token.slice(equals + 1);
    } else if (valueFlags.includes(token) && i + 1 < tokens.length) value = tokens[++i];
    flags.set(name, [...(flags.get(name) ?? []), value]);
  }
  return { positionals, flags, rest };
}

function flagValues(parsed, names) {
  return names.flatMap((name) => parsed.flags.get(name) ?? []).filter((value) => typeof value === "string");
}

// ---------------------------------------------------------------------------
// Recognizing a service
// ---------------------------------------------------------------------------

const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const RUNTIMES = new Set(["node", "nodejs", "python", "python3"]);
const RUNTIME_VALUE_FLAGS = ["-r", "--require", "--import", "--loader", "--experimental-loader", "-W", "-X"];
const DIR_FLAGS = ["-C", "--dir", "--prefix", "--cwd"];
const FILTER_FLAGS = ["--filter", "-F"];

// A package script that keeps running: `dev`, `start`, `web:dev`, `build:watch`…
const SERVICE_SCRIPT = /^(start|preview|storybook)$|(^|[:_-])(dev|watch|serve)($|[:_-])/;

// tool → the subcommands that start a long-running process
const SERVICE_SUBCOMMANDS = {
  next: ["dev", "start"],
  nuxt: ["dev"],
  astro: ["dev", "preview"],
  remix: ["dev"],
  "react-router": ["dev"],
  "react-scripts": ["start"],
  ng: ["serve"],
  nest: ["start"],
  expo: ["start"],
  storybook: ["dev"],
  wrangler: ["dev"],
  flask: ["run"],
  manage: ["runserver"],
  rails: ["server", "s"],
};

function withScope(key, scope) {
  const unique = [...new Set(scope)].sort();
  return unique.length ? `${key}|${unique.join(",")}` : key;
}

function packageScriptKey(manager, args) {
  const scopeFlags = manager === "npm" ? [...FILTER_FLAGS, "--workspace", "-w"] : FILTER_FLAGS;
  const parsed = parseArgs(args, [...DIR_FLAGS, ...scopeFlags]);
  const [verb, ...others] = parsed.positionals;
  const scope = flagValues(parsed, scopeFlags);
  let script = verb;
  if (verb === "exec" || verb === "dlx" || verb === "x") {
    const rest = args.slice(args.indexOf(verb) + 1);
    return serviceKey(rest[0] === "--" ? rest.slice(1) : rest);
  }
  if (verb === "run" || verb === "run-script") script = others[0];
  else if (manager === "yarn" && verb === "workspace") {
    scope.push(others[0]);
    script = others[1] === "run" ? others[2] : others[1];
  } else if (manager === "npm" && verb !== "start") script = null; // `npm dev` is not a thing
  if (!script || !SERVICE_SCRIPT.test(script)) return null;
  // `pnpm dev -- --filter=web` hands the filter to the script (turbo)
  scope.push(...flagValues(parseArgs(parsed.rest, FILTER_FLAGS), FILTER_FLAGS));
  return withScope(`script:${script}`, scope);
}

function turboKey(args) {
  const parsed = parseArgs(args, [...FILTER_FLAGS, "--cwd", "--concurrency", "--cache-dir", "--output-logs", "--env-mode"]);
  let tasks = parsed.positionals;
  const watch = tasks[0] === "watch";
  if (watch || tasks[0] === "run") tasks = tasks.slice(1);
  const live = watch ? tasks : tasks.filter((task) => SERVICE_SCRIPT.test(task));
  if (!live.length) return null;
  return withScope(`turbo:${watch ? "watch:" : ""}${[...live].sort().join("+")}`, flagValues(parsed, FILTER_FLAGS));
}

// The identity of the long-running service a command starts, or null. The same
// function reads a command the agent is about to run and the argv of a process
// already running, so the two can be compared. Filters are part of the
// identity; ports, hosts and env are not: `PORT=3001 pnpm dev` is still
// `pnpm dev`. Names are matched as whole tokens, never as text, so `vite-node`
// and `trigger.dev` are not `vite` and `dev`.
export function serviceKey(segment) {
  let tokens = unwrap(segment);
  if (!tokens.length) return null;
  let name = toolName(tokens[0]);
  let watching = false;
  if (RUNTIMES.has(name)) {
    let next = 1;
    while (next < tokens.length && tokens[next].startsWith("-")) {
      const flag = tokens[next];
      if (flag === "-m" && tokens[next + 1]) break; // python -m <module>
      if (/^(-e|-p|-c|--eval|--print)$/.test(flag)) return null; // inline code, not a service
      if (flag === "--watch") watching = true;
      next += RUNTIME_VALUE_FLAGS.includes(flag) ? 2 : 1;
    }
    if (tokens[next] === "-m") next++;
    tokens = tokens.slice(next);
    if (!tokens.length) return null;
    name = toolName(tokens[0]);
    if (watching) return `node:watch:${name}`;
  }
  const args = tokens.slice(1);
  if (args.some((arg) => /^(--help|-h|--version|-V)$/.test(arg))) return null;
  if (PACKAGE_MANAGERS.has(name)) return packageScriptKey(name, args);
  if (name === "turbo") return turboKey(args);
  if (name === "next-server") return "next:dev"; // the worker `next dev` leaves behind

  const parsed = parseArgs(args);
  const [first, second] = parsed.positionals;
  const has = (...flags) => flags.some((flag) => parsed.flags.has(flag));
  if (Object.hasOwn(SERVICE_SUBCOMMANDS, name)) {
    if (!SERVICE_SUBCOMMANDS[name].includes(first)) return null;
    return `${name}:${first === "s" ? "server" : first}`;
  }
  switch (name) {
    case "vite":
      if (has("-v")) return null;
      if (first === "preview") return "vite:preview";
      if (first === "build" || first === "optimize") return first === "build" && has("--watch", "-w") ? "vite:watch" : null;
      return "vite:dev";
    case "tsc":
      return has("--watch", "-w") ? "tsc:watch" : null;
    case "tsx":
      return first === "watch" ? `tsx:watch:${second ?? ""}` : null;
    case "nodemon":
      return `nodemon:${first ?? ""}`;
    case "webpack-dev-server":
      return "webpack:serve";
    case "webpack":
      if (["serve", "server", "s"].includes(first)) return "webpack:serve";
      return has("--watch", "-w") || first === "watch" ? "webpack:watch" : null;
    case "jest":
      return has("--watch", "--watchAll") ? "jest:watch" : null;
    case "vitest":
      return first === "watch" || first === "dev" || has("--watch", "-w", "--ui") ? "vitest:watch" : null;
    case "nx":
      return ["serve", "dev", "start"].includes(first) ? `nx:${first}:${second ?? ""}` : null;
    case "uvicorn":
    case "gunicorn":
      return `${name}:${first ?? ""}`;
    default:
      return null;
  }
}

const HEAVY_TOOLS = new Set([
  "jest", "vitest", "playwright", "cypress", "pytest", "turbo", "nx", "tsc", "webpack", "next", "vite",
  "gradle", "gradlew", "mvn", "remotion",
]);
const HEAVY_SUBCOMMANDS = {
  docker: ["build", "compose", "run", "buildx"],
  "docker-compose": ["up", "build", "run"],
  cargo: ["build", "test", "run", "check"],
  go: ["build", "test", "run"],
};
const HEAVY_SCRIPT = /(^|[:_-])(test|tests|build|e2e|typecheck)($|[:_-])/;

// A one-shot job that can take a lot of memory: a test run or a build.
function isHeavy(segment) {
  const tokens = unwrap(segment);
  const name = toolName(tokens[0]);
  if (!name) return false;
  if (HEAVY_TOOLS.has(name)) return true;
  const { positionals } = parseArgs(tokens.slice(1), [...DIR_FLAGS, ...FILTER_FLAGS]);
  if (Object.hasOwn(HEAVY_SUBCOMMANDS, name)) return HEAVY_SUBCOMMANDS[name].includes(positionals[0]);
  if (!PACKAGE_MANAGERS.has(name)) return false;
  const script = positionals[0] === "run" || positionals[0] === "run-script" ? positionals[1] : positionals[0];
  return Boolean(script) && HEAVY_SCRIPT.test(script);
}

// Follows `cd` and the package managers' directory flags. null when the target
// can't be known from the text (`cd "$DIR"`): the caller must not block then.
function changeDir(dir, target) {
  if (dir === null) return null;
  if (target === undefined) return os.homedir();
  if (target === "-" || /[$`*?]/.test(target)) return null;
  if (target === "~" || target.startsWith("~/")) return join(os.homedir(), target.slice(1));
  return resolve(dir, target);
}

// What a command would start: one entry per segment that launches a service
// or a heavy job. `key` is the service identity (null for a one-shot job),
// `cwd` the directory it would run in (null when unknown) and `restart` is true
// when an earlier segment stops a process first (`kill 4242 && pnpm dev`).
export function launches(command, cwd) {
  const found = [];
  let dir = cwd;
  let restart = false;
  for (const segment of splitCommand(command)) {
    const tokens = unwrap(segment);
    if (!tokens.length) continue;
    const name = toolName(tokens[0]);
    if (name === "cd" || name === "pushd") {
      dir = changeDir(dir, tokens[1]);
      continue;
    }
    if (SHELLS.has(name) && /^-[a-z]*c$/.test(tokens[1] ?? "") && tokens.length === 3) {
      for (const inner of launches(tokens[2], dir)) found.push({ ...inner, restart: restart || inner.restart });
      continue;
    }
    if (tokens.some((token) => KILLERS.has(toolName(token)))) {
      restart = true;
      continue;
    }
    const key = serviceKey(tokens);
    if (!key && !isHeavy(tokens)) continue;
    const moved = flagValues(parseArgs(tokens.slice(1), DIR_FLAGS), DIR_FLAGS)[0];
    found.push({ key, cwd: moved === undefined ? dir : changeDir(dir, moved), restart, command: tokens.join(" ") });
  }
  return found;
}

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------

const MB = 1024 * 1024;

// /proc/meminfo → megabytes. MemAvailable counts reclaimable cache, which
// MemFree does not: MemFree alone reports a healthy machine as nearly full.
export function parseMeminfo(text) {
  const field = (name) => {
    const match = text.match(new RegExp(`^${name}:\\s+(\\d+)\\s*kB`, "m"));
    return match ? Number(match[1]) / 1024 : null;
  };
  const totalMb = field("MemTotal");
  if (totalMb === null) return null;
  const availableMb = field("MemAvailable") ?? (field("MemFree") ?? 0) + (field("Buffers") ?? 0) + (field("Cached") ?? 0);
  return { totalMb, availableMb };
}

// macOS `vm_stat` → megabytes the system can hand out without swapping: free,
// inactive, speculative and purgeable pages.
export function parseVmStat(text, totalBytes) {
  const pageSize = Number(text.match(/page size of (\d+) bytes/)?.[1] ?? 4096);
  const pages = (name) => Number(text.match(new RegExp(`^Pages ${name}:\\s+(\\d+)`, "m"))?.[1] ?? 0);
  const available = pages("free") + pages("inactive") + pages("speculative") + pages("purgeable");
  if (!available) return null;
  return { totalMb: totalBytes / MB, availableMb: (available * pageSize) / MB };
}

// A container's memory limit is lower than what /proc/meminfo shows.
function cgroupLimit(memory) {
  try {
    const limit = Number(readFileSync("/sys/fs/cgroup/memory.max", "utf8").trim());
    const used = Number(readFileSync("/sys/fs/cgroup/memory.current", "utf8").trim());
    if (!Number.isFinite(limit) || !Number.isFinite(used) || limit / MB >= memory.totalMb) return memory;
    return { totalMb: limit / MB, availableMb: Math.min(memory.availableMb, Math.max(0, (limit - used) / MB)) };
  } catch {
    return memory;
  }
}

export function memory() {
  const fallback = { totalMb: os.totalmem() / MB, availableMb: os.freemem() / MB };
  try {
    if (process.platform === "linux") {
      const parsed = parseMeminfo(readFileSync("/proc/meminfo", "utf8"));
      return parsed ? cgroupLimit(parsed) : fallback;
    }
    if (process.platform === "darwin") {
      const result = spawnSync("vm_stat", { encoding: "utf8", timeout: 2000 });
      return (result.status === 0 && parseVmStat(result.stdout, os.totalmem())) || fallback;
    }
  } catch {
    // fall through to what Node reports
  }
  return fallback;
}

export function cpuCount() {
  return os.availableParallelism?.() ?? os.cpus().length;
}

export function isWsl() {
  return process.platform === "linux" && /microsoft/i.test(os.release());
}

// Below this much available memory, starting something heavy is a risk: 15% of
// the machine, never under 1.5 GB or over 4 GB. `override` is `lowMemoryMb`.
export function lowMemoryFloor(totalMb, override) {
  if (typeof override === "number" && override >= 0) return override;
  return Math.min(4096, Math.max(1536, totalMb * 0.15));
}

// An upper bound for parallel test workers: keep 2 GB for the rest of the
// machine, allow 2 GB per worker, never more than half the CPUs.
export function suggestWorkers(cpus, availableMb) {
  const byMemory = Math.floor((availableMb / 1024 - 2) / 2);
  return Math.max(1, Math.min(byMemory, Math.ceil(cpus / 2)));
}

export function formatMb(megabytes) {
  return megabytes >= 1024 ? `${(megabytes / 1024).toFixed(1)} GB` : `${Math.round(megabytes)} MB`;
}

export function formatAge(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "?";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h${String(minutes % 60).padStart(2, "0")}m`;
  return `${Math.floor(hours / 24)}d`;
}

// ---------------------------------------------------------------------------
// Running processes
// ---------------------------------------------------------------------------

// argv of a running process. npm overwrites its own title, so its argv arrives
// as one string ("npm run dev") padded with NULs, flags stripped.
export function processTokens(cmdline) {
  const parts = cmdline.split("\0").filter(Boolean);
  return parts.length === 1 ? parts[0].trim().split(/\s+/) : parts;
}

// What to show the agent: `node /usr/bin/pnpm dev` reads as `pnpm dev`.
function displayCommand(tokens) {
  let list = tokens;
  if (RUNTIMES.has(toolName(list[0]))) {
    let next = 1;
    while (next < list.length && list[next].startsWith("-")) next++;
    if (next < list.length) list = list.slice(next);
  }
  const text = [toolName(list[0]), ...list.slice(1)].join(" ");
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
}

// `[[dd-]hh:]mm:ss` from `ps -o etime` → seconds.
function parseElapsed(text) {
  const match = text.match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/);
  if (!match) return NaN;
  const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0));
  return ((days * 24 + hours) * 60 + minutes) * 60 + seconds;
}

// `ps -axo pid=,ppid=,rss=,etime=,command=` → process list (macOS, and Linux in tests).
export function parsePs(text) {
  const procs = [];
  for (const line of text.split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/);
    if (!match) continue;
    procs.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      rssKb: Number(match[3]),
      ageSeconds: parseElapsed(match[4]),
      tokens: match[5].trim().split(/\s+/),
    });
  }
  return procs;
}

// `lsof -a -d cwd -Fpn -p <pids>` → Map(pid → working directory).
export function parseLsofCwd(text) {
  const cwds = new Map();
  let pid = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid !== null) cwds.set(pid, line.slice(1));
  }
  return cwds;
}

// Every process with a service identity, shells excluded (the agent's own shell
// wrapper carries the whole command text). `topPid` is the outermost service in
// the same process tree and `treeRssKb` the memory of everything under it, so
// one `turbo dev` is reported once, not as ten processes.
export function foldServices(procs) {
  const byPid = new Map(procs.map((proc) => [proc.pid, proc]));
  const children = new Map();
  for (const proc of procs) children.set(proc.ppid, [...(children.get(proc.ppid) ?? []), proc.pid]);
  const keyed = new Map();
  for (const proc of procs) {
    if (!proc.tokens?.length || SHELLS.has(toolName(proc.tokens[0]).replace(/^-/, ""))) continue;
    const key = serviceKey(proc.tokens);
    if (key) keyed.set(proc.pid, key);
  }
  const treeRss = (pid, seen = new Set()) => {
    if (seen.has(pid)) return 0;
    seen.add(pid);
    const own = byPid.get(pid)?.rssKb ?? 0;
    return (children.get(pid) ?? []).reduce((sum, child) => sum + treeRss(child, seen), own);
  };
  const services = [];
  for (const [pid, key] of keyed) {
    let topPid = pid;
    const seen = new Set([pid]);
    for (let parent = byPid.get(pid)?.ppid; byPid.has(parent) && !seen.has(parent); parent = byPid.get(parent).ppid) {
      seen.add(parent);
      if (keyed.has(parent)) topPid = parent;
    }
    const proc = byPid.get(pid);
    services.push({ pid, key, topPid, command: displayCommand(proc.tokens), ageSeconds: proc.ageSeconds });
  }
  for (const service of services) {
    const top = services.find((candidate) => candidate.pid === service.topPid);
    service.treeRssKb = treeRss(service.topPid);
    service.topCommand = top.command;
    service.topAgeSeconds = top.ageSeconds;
  }
  return services;
}

// Which container a Linux process belongs to, from its cgroup line.
function containerId(pid) {
  try {
    return readFileSync(`/proc/${pid}/cgroup`, "utf8").match(/(?:docker|containerd|kubepods|libpod|crio|lxc)[^\n]*?([0-9a-f]{32,64})/)?.[1] ?? null;
  } catch {
    return null;
  }
}

function scanLinux() {
  const uptime = os.uptime();
  const procs = [];
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const cmdline = readFileSync(`/proc/${name}/cmdline`, "utf8");
      if (!cmdline) continue; // kernel thread
      const status = readFileSync(`/proc/${name}/status`, "utf8");
      const stat = readFileSync(`/proc/${name}/stat`, "utf8");
      const startTicks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
      procs.push({
        pid: Number(name),
        ppid: Number(status.match(/^PPid:\s+(\d+)/m)?.[1] ?? 0),
        rssKb: Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1] ?? 0),
        ageSeconds: uptime - startTicks / 100,
        tokens: processTokens(cmdline),
      });
    } catch {
      // the process ended, or belongs to another user
    }
  }
  const ours = containerId("self");
  const services = [];
  for (const service of foldServices(procs)) {
    // A container's processes show up in the host's /proc with container paths.
    const container = containerId(service.pid);
    if (container && container !== ours) continue;
    try {
      services.push({ ...service, cwd: readlinkSync(`/proc/${service.pid}/cwd`) });
    } catch {
      // cwd unreadable: can't place it, so leave it out
    }
  }
  return services;
}

// macOS has no /proc: one `ps` for the list, then one `lsof` for the working
// directories of the few processes that are services.
export function scanWithPs() {
  const listed = spawnSync("ps", ["-axo", "pid=,ppid=,rss=,etime=,command="], { encoding: "utf8", timeout: 3000, maxBuffer: 16 * MB });
  if (listed.status !== 0) return [];
  const services = foldServices(parsePs(listed.stdout));
  if (!services.length) return [];
  const pids = services.map((service) => service.pid).join(",");
  const located = spawnSync("lsof", ["-a", "-d", "cwd", "-Fpn", "-p", pids], { encoding: "utf8", timeout: 2000 });
  // lsof exits 1 when one of the pids is gone but still prints the others.
  const cwds = parseLsofCwd(located.stdout ?? "");
  return services.filter((service) => cwds.has(service.pid)).map((service) => ({ ...service, cwd: cwds.get(service.pid) }));
}

// Long-running services on this machine, each with its real working directory.
// Empty on platforms where processes can't be listed cheaply (native Windows).
export function runningServices() {
  try {
    if (process.platform === "linux") return scanLinux();
    if (process.platform === "darwin") return scanWithPs();
  } catch {
    // never let a scan error reach the guard
  }
  return [];
}

export function realPath(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function inside(path, root) {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

// The running service a launch would duplicate: same identity, same directory.
export function findDuplicate(launch, services) {
  if (!launch.key || !launch.cwd || launch.restart) return null;
  const dir = realPath(launch.cwd);
  return services.find((service) => service.key === launch.key && service.cwd === dir) ?? null;
}

// One line per service tree, the outermost process standing for the tree.
function describeService(service, root) {
  const where = service.cwd === root ? "" : `, in ${inside(service.cwd, root) ? service.cwd.slice(root.length + 1) : service.cwd}`;
  return `\`${service.topCommand}\` (pid ${service.topPid}, up ${formatAge(service.topAgeSeconds)}, ${formatMb(service.treeRssKb / 1024)}${where})`;
}

export function duplicateMessage(service, root) {
  return (
    "Blocked by Guider: this would start a second copy of a service that is already running: " +
    `${describeService(service, realPath(root))}. Reuse the running one. If it is unresponsive and this session ` +
    `started it, stop it first (kill ${service.topPid}) and run the command again; if you did not start it, ask the user.`
  );
}

// Service trees split into this project's and everyone else's.
function groupServices(services, root) {
  const tops = services.filter((service) => service.pid === service.topPid);
  return {
    here: tops.filter((service) => inside(service.cwd, root)),
    elsewhere: tops.filter((service) => !inside(service.cwd, root)),
  };
}

// Running containers: names of the ones whose compose project lives in this
// repo, and a count of the rest. null when docker isn't there or is slow.
export function containers(root) {
  const result = spawnSync("docker", ["ps", "--format", '{{.Names}}\t{{.Label "com.docker.compose.project.working_dir"}}'], {
    encoding: "utf8",
    timeout: 1500,
  });
  if (result.status !== 0 || typeof result.stdout !== "string") return null;
  const here = [];
  let elsewhere = 0;
  for (const line of result.stdout.split("\n")) {
    const [name, dir] = line.split("\t");
    if (!name) continue;
    if (dir && inside(dir, root)) here.push(name);
    else elsewhere++;
  }
  return { here, elsewhere };
}

// ---------------------------------------------------------------------------
// What the hooks say
// ---------------------------------------------------------------------------

const MAX_LISTED = 5;

function listed(items) {
  const shown = items.slice(0, MAX_LISTED).join("; ");
  return items.length > MAX_LISTED ? `${shown}; and ${items.length - MAX_LISTED} more` : shown;
}

// SessionStart: the machine's numbers, the rules in one line, and what is
// already running in this project. The rules travel with the hook so projects
// set up before this rule existed get them on `guider skills update`.
export function sessionBlock(root) {
  const realRoot = realPath(root);
  const { totalMb, availableMb } = memory();
  const cpus = cpuCount();
  const workers = suggestWorkers(cpus, availableMb);
  const lines = [
    `Machine at session start: ${formatMb(totalMb)} RAM, ${formatMb(availableMb)} available, ${cpus} CPUs` +
      (isWsl() ? ", WSL2 (the VM's memory is capped: running out stops the whole distro)." : "."),
    "Machine-resource rules: start only the services the task needs (one app, not the whole monorepo); reuse what " +
      "is already running; run tests and builds one-shot, not in watch mode, one heavy job at a time, with at most " +
      `${workers} test worker${workers === 1 ? "" : "s"}; stop what you started when the task is done, and ask ` +
      "before stopping anything you did not start.",
  ];
  const { here } = groupServices(runningServices(), realRoot);
  const docker = containers(realRoot);
  const running = [];
  if (here.length) running.push(listed(here.map((service) => describeService(service, realRoot))));
  if (docker?.here.length) running.push(`containers: ${listed(docker.here)}`);
  if (running.length) lines.push(`Already running in this project: ${running.join("; ")}.`);
  return lines.join("\n");
}

// True when the launch starts every app of a Turborepo: an unfiltered
// `turbo dev`, or a package script that calls turbo without a filter.
function startsEveryApp(launch) {
  if (!launch.key || launch.key.includes("|") || !launch.cwd) return false;
  if (!existsSync(join(launch.cwd, "turbo.json"))) return false;
  if (launch.key.startsWith("turbo:")) return true;
  if (!launch.key.startsWith("script:")) return false;
  try {
    const script = JSON.parse(readFileSync(join(launch.cwd, "package.json"), "utf8")).scripts?.[launch.key.slice("script:".length)];
    return typeof script === "string" && /\bturbo\b/.test(script) && !/--filter|\s-F\s/.test(script);
  } catch {
    return false;
  }
}

// PreToolUse advice for a command that starts a service or a heavy job. Never
// blocks; returns the lines to hand the agent, possibly none.
export function resourceAdvice(found, root, config = {}, scan = runningServices) {
  const notes = [];
  const realRoot = realPath(root);
  if (found.some(startsEveryApp)) {
    notes.push(
      "This starts every app in the monorepo. If the task needs one app, stop it and start only that one " +
        "(`turbo dev --filter=<app>`, or the app's own dev script).",
    );
  }
  const { totalMb, availableMb } = memory();
  if (availableMb < lowMemoryFloor(totalMb, config.lowMemoryMb)) {
    const workers = suggestWorkers(cpuCount(), availableMb);
    const { here, elsewhere } = groupServices(scan(), realRoot);
    const docker = containers(realRoot);
    let note =
      `Memory is low: ${formatMb(availableMb)} of ${formatMb(totalMb)} available. Run one heavy job at a time, ` +
      `cap test workers at ${workers}, and prefer a one-shot run over watch mode.`;
    const mine = [...here.map((service) => describeService(service, realRoot)), ...(docker?.here ?? []).map((name) => `container ${name}`)];
    if (mine.length) note += ` Running in this project: ${listed(mine)}; stop the ones this session started and no longer needs.`;
    const others = [];
    if (elsewhere.length) others.push(`${elsewhere.length} dev server${elsewhere.length === 1 ? "" : "s"}/watcher${elsewhere.length === 1 ? "" : "s"}`);
    if (docker?.elsewhere) others.push(`${docker.elsewhere} container${docker.elsewhere === 1 ? "" : "s"}`);
    if (others.length) note += ` Outside this project: ${others.join(" and ")}; ask the user before touching them.`;
    notes.push(note);
  }
  return notes;
}
