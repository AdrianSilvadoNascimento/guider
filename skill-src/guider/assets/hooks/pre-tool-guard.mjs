#!/usr/bin/env node
// PreToolUse hook — copied into the project by `/guider init` (references/agent-hooks.md).
// Blocks three things before they happen:
//   1. writing secret files (.env*, private keys) — they belong in a secret manager;
//   2. adding a package while the package manager has no release quarantine
//      configured (references/supply-chain.md).
//   3. starting a second copy of a dev server or watcher that is already running
//      in the same directory (references/machine-resources.md).
// It also hands the agent the machine's memory numbers when they are low; that
// part is advice and never blocks.
// Anything it doesn't recognize is allowed. A guard in warn mode
// (.guider-hooks.json) reports instead of blocking.

import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { editedPaths, failOpen, guardMode, loadConfig, projectRoot, readInput, shellCommand, tellAgent, warnAgent } from "./_lib.mjs";

const SECRET_FILE = /^\.env(\..+)?$|\.(pem|key|p12|pfx)$|^id_(rsa|ed25519|ecdsa)$/;
const SECRET_OK = /^\.env\.(example|sample|template|defaults)$/;

// Flags whose next token is a value, not a package.
const VALUE_FLAGS = new Set([
  "--filter", "-F", "-C", "--dir", "--prefix", "--cwd", "-w", "--workspace", "--registry",
  "-r", "--requirement", "-c", "--constraint", "-e", "--editable", "-i", "--index-url",
  "--extra-index-url", "-t", "--target", "-p", "--python", "--group", "--optional", "--package",
]);

// True when `command` runs `<tool> [flags] <verb> [flags] <package>`. A bare
// `install` (from the lockfile), local paths and redirections don't count.
function addsPackage(command, tools, verbs) {
  for (const segment of command.split(/&&|\|\||[;|\n]/)) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean);
    for (let i = 0; i < tokens.length; i++) {
      if (!tools.includes(tokens[i]) || (tokens[i].startsWith("pip") && tokens[i - 1] === "uv")) continue;
      let j = i + 1;
      while (j < tokens.length && tokens[j].startsWith("-")) j += VALUE_FLAGS.has(tokens[j]) ? 2 : 1;
      const verb = verbs.find((candidate) => candidate.split(" ").every((word, k) => tokens[j + k] === word));
      if (!verb) continue;
      for (j += verb.split(" ").length; j < tokens.length; j++) {
        const token = tokens[j];
        if (/^\d*[<>]/.test(token)) break; // redirection: the rest isn't arguments
        if (token.startsWith("-")) {
          if (VALUE_FLAGS.has(token)) j++;
          continue;
        }
        if (/^(\.|\/|~|file:|link:|workspace:)/.test(token)) continue; // local path
        return true;
      }
    }
  }
  return false;
}

// package manager → how to spot "adds a package", how to tell quarantine is configured
const MANAGERS = [
  {
    name: "pnpm",
    adds: (command) => addsPackage(command, ["pnpm"], ["add", "install", "i"]),
    configured: (root) => fileHas(root, "pnpm-workspace.yaml", /minimumReleaseAge\s*:/) || fileHas(root, ".npmrc", /minimum-release-age/),
    fix: "minimumReleaseAge: 10080 in pnpm-workspace.yaml",
  },
  {
    name: "npm",
    adds: (command) => addsPackage(command, ["npm"], ["install", "i", "add"]),
    configured: (root) => fileHas(root, ".npmrc", /^\s*(min-release-age|before)\s*=/m),
    fix: "min-release-age=7 in .npmrc",
  },
  {
    name: "yarn",
    adds: (command) => addsPackage(command, ["yarn"], ["add"]),
    configured: (root) => fileHas(root, ".yarnrc.yml", /npmMinimalAgeGate\s*:/),
    fix: 'npmMinimalAgeGate: "7d" in .yarnrc.yml',
  },
  {
    name: "bun",
    adds: (command) => addsPackage(command, ["bun"], ["add", "install", "i"]),
    configured: (root) => fileHas(root, "bunfig.toml", /minimumReleaseAge\s*=/),
    fix: "minimumReleaseAge = 604800 under [install] in bunfig.toml",
  },
  {
    name: "uv",
    adds: (command) => addsPackage(command, ["uv"], ["add", "pip install"]),
    configured: (root) => fileHas(root, "pyproject.toml", /exclude-newer\s*=/) || fileHas(root, "uv.toml", /exclude-newer\s*=/),
    fix: 'exclude-newer = "7 days" under [tool.uv] in pyproject.toml',
  },
  {
    name: "pip",
    adds: (command) => addsPackage(command, ["pip", "pip3"], ["install"]),
    configured: (_root, command) => /--uploaded-prior-to/.test(command) || Boolean(process.env.PIP_UPLOADED_PRIOR_TO),
    fix: "--uploaded-prior-to P7D (or PIP_UPLOADED_PRIOR_TO=P7D)",
  },
];

// Cheap first pass: only a command that mentions one of these words can start a
// service or a heavy job. Everything else skips the resource checks entirely,
// which matters where the hook runs on every tool call (Codex).
const RESOURCE_HINT =
  /\b(dev|start|serve|server|watch|preview|runserver|test|tests|build|e2e|typecheck|jest|vitest|playwright|cypress|pytest|turbo|nx|tsc|tsx|webpack|vite|next|nodemon|docker|cargo|gradle|gradlew|mvn|remotion|storybook|uvicorn|gunicorn|flask|rails)\b|(^|\s)(-w|--watch(All)?)\b/;

// Duplicate services and low-memory advice. The helpers load on demand: a
// static import that failed would take the secret and quarantine guards with it.
async function resourceGuards(input, root, config, command, stop) {
  const duplicates = guardMode(config, "duplicateServices");
  const advise = config.resourceAdvice !== false;
  if ((duplicates === "off" && !advise) || !RESOURCE_HINT.test(command)) return;
  const resources = await import("./_resources.mjs");
  const cwd = input.tool_input?.workdir || input.cwd || root;
  const found = resources.launches(command, cwd);
  if (!found.length) return;
  let services;
  const scan = () => (services ??= resources.runningServices());
  if (duplicates !== "off") {
    for (const launch of found) {
      const running = resources.findDuplicate(launch, launch.key ? scan() : []);
      if (running) stop("duplicateServices", resources.duplicateMessage(running, root));
    }
  }
  if (!advise) return;
  const notes = resources.resourceAdvice(found, root, config, scan);
  if (!notes.length) return;
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: `Guider (machine resources): ${notes.join(" ")}` } }),
  );
}

function fileHas(root, name, pattern) {
  const path = join(root, name);
  return existsSync(path) && pattern.test(readFileSync(path, "utf8"));
}

failOpen(async () => {
  const input = await readInput();
  const root = projectRoot(input);
  const config = loadConfig(root);

  // Block in enforce mode; report and let the call through in warn mode.
  const stop = (guard, message) =>
    guardMode(config, guard) === "warn"
      ? warnAgent(root, "PreToolUse", guard, message.replace(/^Blocked by Guider/, "Guider would block this"))
      : tellAgent(message);

  if (guardMode(config, "secretFiles") !== "off") {
    const secret = editedPaths(input, root).find((path) => {
      const name = basename(path);
      return SECRET_FILE.test(name) && !SECRET_OK.test(name);
    });
    if (secret) {
      stop(
        "secretFiles",
        `Blocked by Guider: ${secret} holds secrets. Don't write it from the agent — ` +
        "ask the user to set the value in their secret manager or local env file.",
      );
    }
  }

  const command = shellCommand(input);
  if (command && guardMode(config, "quarantine") !== "off") {
    for (const manager of MANAGERS) {
      if (!manager.adds(command) || manager.configured(root, command)) continue;
      stop(
        "quarantine",
        `Blocked by Guider: "${manager.name}" has no release quarantine configured, so this could ` +
        `install a version published minutes ago. Ask the user to add ${manager.fix} ` +
        "(references/supply-chain.md), or to approve a recorded bypass for an urgent security fix.",
      );
    }
  }

  // Codex sends `["bash", "-lc", "<script>"]`: read the script, not the joined array.
  const argv = input.tool_input?.command;
  const script = Array.isArray(argv) && argv.length === 3 && /^-[a-z]*c$/.test(argv[1]) ? argv[2] : command;
  if (script) await resourceGuards(input, root, config, script, stop);
});
