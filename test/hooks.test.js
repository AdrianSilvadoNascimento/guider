import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ASSETS = join(dirname(fileURLToPath(import.meta.url)), "../skill-src/guider/assets");

// A project with the hooks (and the graph/docs scripts) installed where init puts them.
function project(files = {}) {
  const root = mkdtempSync(join(tmpdir(), "hooks-"));
  cpSync(join(ASSETS, "hooks"), join(root, "scripts/guider-hooks"), { recursive: true });
  cpSync(join(ASSETS, "graph.mjs"), join(root, "scripts/graph.mjs"));
  cpSync(join(ASSETS, "check-docs.mjs"), join(root, "scripts/check-docs.mjs"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

function hook(root, name, payload) {
  return spawnSync(process.execPath, [join(root, "scripts/guider-hooks", name)], {
    cwd: root,
    input: JSON.stringify({ cwd: root, ...payload }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: root, PIP_UPLOADED_PRIOR_TO: "" },
  });
}

const AGENTS = `# AGENTS.md — demo

## Hard rules (worth interrupting a change over)

<!-- example comment -->
- Scope every lookup by ID to the caller.

## How we work

- Not a hard rule.
`;

test("session-start prints the hard rules and the graph summary", () => {
  const root = project({ "AGENTS.md": AGENTS, "src/a.js": 'import "./b.js";\n', "src/b.js": "" });
  spawnSync(process.execPath, ["scripts/graph.mjs", "build"], { cwd: root });
  const result = hook(root, "session-start.mjs", { hook_event_name: "SessionStart" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Scope every lookup by ID/);
  assert.doesNotMatch(result.stdout, /Not a hard rule|example comment/);
  assert.match(result.stdout, /Code graph: \d+ files/);
});

test("session-start is silent without AGENTS.md, a graph or the resource budget", () => {
  const root = project({ ".guider-hooks.json": JSON.stringify({ resourceAdvice: false }) });
  const result = hook(root, "session-start.mjs", {});
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "");
});

test("session-start prints the machine's memory, CPUs and the resource rules", () => {
  const result = hook(project(), "session-start.mjs", {});
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Machine at session start: [\d.]+ (GB|MB) RAM, [\d.]+ (GB|MB) available, \d+ CPUs/);
  assert.match(result.stdout, /reuse what is already running.*at most \d+ test workers?/s);
  assert.doesNotMatch(result.stdout, /Already running in this project/);
});

test("pre-tool-guard blocks writing secret files but allows .env.example", () => {
  const root = project();
  const blocked = hook(root, "pre-tool-guard.mjs", { tool_name: "Write", tool_input: { file_path: join(root, ".env.local") } });
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /\.env\.local holds secrets/);
  const allowed = hook(root, "pre-tool-guard.mjs", { tool_name: "Write", tool_input: { file_path: ".env.example" } });
  assert.equal(allowed.status, 0);
});

test("pre-tool-guard reads paths from a Codex apply_patch", () => {
  const patch = "*** Begin Patch\n*** Add File: config/server.pem\n+x\n*** End Patch";
  const result = hook(project(), "pre-tool-guard.mjs", { tool_name: "apply_patch", tool_input: { input: patch } });
  assert.equal(result.status, 2);
});

test("pre-tool-guard blocks adding a package without a quarantine, allows it with one", () => {
  const bare = project();
  const blocked = hook(bare, "pre-tool-guard.mjs", { tool_name: "Bash", tool_input: { command: "npm install -D lodash" } });
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /min-release-age=7/);
  for (const command of ["npm install", "npm ci", "npm test", "ls"]) {
    assert.equal(hook(bare, "pre-tool-guard.mjs", { tool_name: "Bash", tool_input: { command } }).status, 0, command);
  }
  const guarded = project({ ".npmrc": "min-release-age=7\n" });
  assert.equal(hook(guarded, "pre-tool-guard.mjs", { tool_name: "Bash", tool_input: { command: "npm i lodash" } }).status, 0);
  const uv = project({ "pyproject.toml": '[tool.uv]\nexclude-newer = "7 days"\n' });
  assert.equal(hook(uv, "pre-tool-guard.mjs", { tool_name: "Bash", tool_input: { command: "uv pip install x" } }).status, 0);
  const codexArray = hook(bare, "pre-tool-guard.mjs", { tool_name: "shell", tool_input: { command: ["bash", "-lc", "pnpm add zod"] } });
  assert.equal(codexArray.status, 2);
});

test("pre-tool-guard fails open on garbage input", () => {
  const root = project();
  const result = spawnSync(process.execPath, [join(root, "scripts/guider-hooks/pre-tool-guard.mjs")], {
    cwd: root,
    input: "not json",
    encoding: "utf8",
  });
  assert.equal(result.status, 0);
});

test("post-edit returns lint failures to the agent", () => {
  const root = project({
    "src/a.js": "bad\n",
    ".guider-hooks.json": JSON.stringify({ lint: "grep -q bad {file} && echo 'lint: bad token' && exit 1 || exit 0" }),
  });
  const result = hook(root, "post-edit.mjs", { tool_name: "Edit", tool_input: { file_path: "src/a.js", new_string: "bad" } });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /lint failed on src\/a\.js:\nlint: bad token/);
});

test("post-edit runs the docs gate on Markdown", () => {
  const root = project({ "AGENTS.md": "line\n".repeat(200) });
  const result = hook(root, "post-edit.mjs", { tool_name: "Write", tool_input: { file_path: "AGENTS.md" } });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /docs gate failed on AGENTS\.md/);
});

test("post-edit warns, without blocking, on a security sink in the written text", () => {
  const root = project({ "src/view.js": "el.innerHTML = name;\n" });
  const result = hook(root, "post-edit.mjs", {
    tool_name: "Edit",
    tool_input: { file_path: "src/view.js", new_string: "el.innerHTML = name;" },
  });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.match(output.hookSpecificOutput.additionalContext, /raw HTML injection point/);
  const unrelated = hook(root, "post-edit.mjs", {
    tool_name: "Edit",
    tool_input: { file_path: "src/view.js", new_string: "const ok = 1;" },
  });
  assert.equal(unrelated.stdout, "");
});

test("post-edit warns on a negative substring check for a short number in a test file", () => {
  const root = project({ "src/analysis.test.ts": "", "src/analysis.ts": "" });
  const edit = (file_path, new_string) => hook(root, "post-edit.mjs", { tool_name: "Edit", tool_input: { file_path, new_string } });

  const flaky = edit("src/analysis.test.ts", 'expect(summary).not.toContain("300");');
  assert.equal(flaky.status, 0, flaky.stderr);
  assert.match(JSON.parse(flaky.stdout).hookSpecificOutput.additionalContext, /random UUID or hash/);

  assert.equal(edit("src/analysis.test.ts", 'expect(summary).not.toMatch(/\\b300\\b/);').stdout, "");
  assert.equal(edit("src/analysis.test.ts", 'expect(summary).not.toContain("approved");').stdout, "");
  assert.equal(edit("src/analysis.ts", 'if (!text.includes("300")) {}').stdout, "");
});

test("post-edit catches the Python form of the flaky negative check", () => {
  const root = project({ "tests/test_report.py": "" });
  const result = hook(root, "post-edit.mjs", {
    tool_name: "Edit",
    tool_input: { file_path: "tests/test_report.py", new_string: "self.assertNotIn('300', report)" },
  });
  assert.match(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, /Flaky-test check/);
});

test("post-edit refreshes the code graph for edited source files", () => {
  const root = project({ "src/a.js": "", "src/b.js": "" });
  spawnSync(process.execPath, ["scripts/graph.mjs", "build"], { cwd: root });
  writeFileSync(join(root, "src/b.js"), 'import "./a.js";\n');
  hook(root, "post-edit.mjs", { tool_name: "Write", tool_input: { file_path: "src/b.js", content: 'import "./a.js";' } });
  const impact = spawnSync(process.execPath, ["scripts/graph.mjs", "impact", "src/a.js", "--json"], { cwd: root, encoding: "utf8" });
  assert.deepEqual(JSON.parse(impact.stdout).direct, ["src/b.js"]);
  assert.ok(existsSync(join(root, ".guider/graph.json")));
});

test("pre-tool-guard ignores lockfile installs, redirections, flag values and local paths", () => {
  const root = project();
  const allowed = [
    "npm install > /dev/null",
    "npm i 2>&1 | tail",
    "pnpm install --filter web",
    "pip install -e .",
    "pip install -r requirements.txt",
    "npm install\nnpm test",
    "npm install ./packages/local",
  ];
  for (const command of allowed) {
    assert.equal(hook(root, "pre-tool-guard.mjs", { tool_name: "Bash", tool_input: { command } }).status, 0, command);
  }
  const blocked = ["pnpm --filter web add zod", "cd x && yarn add react", "python -m pip install requests", "npm i -D --save-exact eslint"];
  for (const command of blocked) {
    assert.equal(hook(root, "pre-tool-guard.mjs", { tool_name: "Bash", tool_input: { command } }).status, 2, command);
  }
});

test("post-edit treats a lint timeout as skipped, not failed", () => {
  const root = project({
    "src/a.js": "x\n",
    ".guider-hooks.json": JSON.stringify({
      lint: `"${process.execPath}" -e "setTimeout(() => process.exit(1), 60000)"`,
      lintTimeoutSeconds: 1,
    }),
  });
  const result = spawnSync(process.execPath, [join(root, "scripts/guider-hooks/post-edit.mjs")], {
    cwd: root,
    input: JSON.stringify({ cwd: root, tool_name: "Edit", tool_input: { file_path: "src/a.js", new_string: "x" } }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    timeout: 40000,
  });
  assert.equal(result.status, 0, result.stderr);
});

test("warn mode reports what would be blocked, lets it through and logs it", () => {
  const root = project({ ".guider-hooks.json": JSON.stringify({ mode: "warn" }) });
  const secret = hook(root, "pre-tool-guard.mjs", { tool_name: "Write", tool_input: { file_path: ".env" } });
  assert.equal(secret.status, 0, secret.stderr);
  assert.match(JSON.parse(secret.stdout).hookSpecificOutput.additionalContext, /warn mode.*would block.*\.env holds secrets/s);
  const install = hook(root, "pre-tool-guard.mjs", { tool_name: "Bash", tool_input: { command: "npm i left-pad" } });
  assert.equal(install.status, 0, install.stderr);
  assert.match(JSON.parse(install.stdout).hookSpecificOutput.additionalContext, /min-release-age=7/);
  const log = readFileSync(join(root, ".guider/hook-warnings.log"), "utf8").trim().split("\n");
  assert.equal(log.length, 2);
  assert.match(log[0], /\tPreToolUse\tsecretFiles\t/);
  assert.match(log[1], /\tPreToolUse\tquarantine\t/);
});

test("a guard set to enforce still blocks under a global warn mode", () => {
  const root = project({ ".guider-hooks.json": JSON.stringify({ mode: "warn", secretFiles: "enforce" }) });
  const secret = hook(root, "pre-tool-guard.mjs", { tool_name: "Write", tool_input: { file_path: ".env" } });
  assert.equal(secret.status, 2);
  const install = hook(root, "pre-tool-guard.mjs", { tool_name: "Bash", tool_input: { command: "npm i left-pad" } });
  assert.equal(install.status, 0);
  const perGuard = project({ ".guider-hooks.json": JSON.stringify({ quarantine: "warn" }) });
  assert.equal(hook(perGuard, "pre-tool-guard.mjs", { tool_name: "Bash", tool_input: { command: "npm i x" } }).status, 0);
  assert.equal(hook(perGuard, "pre-tool-guard.mjs", { tool_name: "Write", tool_input: { file_path: ".env" } }).status, 2);
});

test("lintMode warn returns lint failures as context without failing the hook", () => {
  const root = project({
    "src/a.js": "bad\n",
    ".guider-hooks.json": JSON.stringify({
      lint: "grep -q bad {file} && echo 'lint: bad token' && exit 1 || exit 0",
      lintMode: "warn",
    }),
  });
  const result = hook(root, "post-edit.mjs", { tool_name: "Edit", tool_input: { file_path: "src/a.js", new_string: "bad" } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, /warn mode[\s\S]*lint: bad token/);
  assert.match(readFileSync(join(root, ".guider/hook-warnings.log"), "utf8"), /\tPostToolUse\tlint\tlint failed on src\/a\.js/);
});

test("warn mode still exits 0 when the log can't be written", () => {
  const root = project({ ".guider-hooks.json": JSON.stringify({ mode: "warn" }), ".guider": "not a directory" });
  const result = hook(root, "pre-tool-guard.mjs", { tool_name: "Write", tool_input: { file_path: ".env" } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /would block/);
});

// --- machine resources (references/machine-resources.md) ---

const resources = await import(pathToFileURL(join(ASSETS, "hooks/_resources.mjs")).href);
const keyOf = (command) => resources.serviceKey(resources.splitCommand(command)[0] ?? []);
const bash = (root, command, extra = {}) => hook(root, "pre-tool-guard.mjs", { tool_name: "Bash", tool_input: { command }, ...extra });
const context = (result) => JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
// `lowMemoryMb: 0` means memory is never "low", so a test only sees the guard it is about.
const calm = (extra = {}) => ({ ".guider-hooks.json": JSON.stringify({ lowMemoryMb: 0, ...extra }) });

test("serviceKey gives one identity to every way of starting the same service", () => {
  const cases = [
    ["pnpm dev", "script:dev"],
    ["PORT=3001 pnpm dev", "script:dev"],
    ["pnpm dev -- -p 3001", "script:dev"],
    ["timeout 30 pnpm dev", "script:dev"],
    ["npm run dev", "script:dev"],
    ["yarn dev", "script:dev"],
    ["node /usr/bin/pnpm dev", "script:dev"],
    ["pnpm --filter web dev", "script:dev|web"],
    ["npm run dev -w web", "script:dev|web"],
    ["yarn workspace web dev", "script:dev|web"],
    ["pnpm dev -- --filter=web", "script:dev|web"],
    ["npx turbo dev", "turbo:dev"],
    ["turbo run dev --filter=web", "turbo:dev|web"],
    ["turbo watch build", "turbo:watch:build"],
    ["pnpm exec next dev", "next:dev"],
    ["dotenv -e .env -- next dev -p 3001", "next:dev"],
    ["node /repo/node_modules/next/dist/bin/next dev", "next:dev"],
    ["vite", "vite:dev"],
    ["vite build --watch", "vite:watch"],
    ["tsc -w", "tsc:watch"],
    ["jest --watch", "jest:watch"],
    ["vitest --watch", "vitest:watch"],
    ["node --watch server.js", "node:watch:server"],
    ["python manage.py runserver", "manage:runserver"],
  ];
  for (const [command, key] of cases) assert.equal(keyOf(command), key, command);
});

test("serviceKey ignores one-shot commands and look-alike names", () => {
  const commands = [
    "turbo run build", "vite build", "vite --version", "vite-node scripts/seed.ts", "npm exec trigger.dev@4.4.4 mcp",
    "tsc --noEmit", "jest -w 2", "jest", "vitest", "vitest run", "npm test", "npm install", "npm dev", "pnpm build",
    "node idle.js", "node -e 'next dev'", "next build", "ls dev",
  ];
  for (const command of commands) assert.equal(keyOf(command), null, command);
});

test("launches reads only real command words, and follows cd and directory flags", () => {
  const found = (command) => resources.launches(command, "/repo");
  for (const command of [
    'grep -r "turbo dev" .',
    'git commit -m "fix: next dev crashes"',
    'echo "pnpm dev"',
    "cat > NOTES.md <<EOF\nrun pnpm dev to start\nEOF",
    "ssh box 'cd app && pnpm dev'",
    "# pnpm dev\nls",
    "git status",
  ]) {
    assert.deepEqual(found(command), [], command);
  }
  assert.equal(found("docker compose exec web pnpm dev").some((launch) => launch.key), false);
  assert.deepEqual(found("npm test").map((launch) => launch.key), [null]);

  const one = (command) => {
    const list = found(command).filter((launch) => launch.key);
    assert.equal(list.length, 1, command);
    return list[0];
  };
  assert.equal(one("pnpm dev").cwd, "/repo");
  assert.equal(one("cd apps/web && pnpm dev").cwd, join("/repo", "apps/web"));
  assert.equal(one("pnpm -C apps/web dev").cwd, join("/repo", "apps/web"));
  assert.equal(one("turbo dev --cwd=apps").cwd, join("/repo", "apps"));
  assert.equal(one('cd "$APP_DIR" && pnpm dev').cwd, null);
  assert.equal(one("pnpm dev > /tmp/dev.log 2>&1 &").key, "script:dev");
  assert.equal(one("pnpm dev & sleep 5; curl -s localhost:3000").key, "script:dev");
  assert.equal(one('bash -lc "pnpm dev"').key, "script:dev");
  assert.equal(one("pnpm dev").restart, false);
  assert.equal(one("kill 4242 && pnpm dev").restart, true);
  assert.equal(one("lsof -ti:3000 | xargs kill; pnpm dev").restart, true);
});

test("memory parsers read /proc/meminfo and vm_stat", () => {
  const meminfo = "MemTotal:       16000000 kB\nMemFree:          500000 kB\nMemAvailable:    8000000 kB\nCached:  7000000 kB\n";
  assert.deepEqual(resources.parseMeminfo(meminfo), { totalMb: 15625, availableMb: 7812.5 });
  const old = resources.parseMeminfo("MemTotal: 2048 kB\nMemFree: 1024 kB\nBuffers: 512 kB\nCached: 256 kB\n");
  assert.equal(old.availableMb, 1.75);
  assert.equal(resources.parseMeminfo("garbage"), null);

  const vmStat = [
    "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
    "Pages free:                               10000.",
    "Pages active:                            300000.",
    "Pages inactive:                          200000.",
    "Pages speculative:                         5000.",
    "Pages wired down:                        150000.",
    "Pages purgeable:                          41000.",
  ].join("\n");
  const mac = resources.parseVmStat(vmStat, 16 * 1024 ** 3);
  assert.equal(mac.totalMb, 16384);
  assert.equal(mac.availableMb, 256000 * 16384 / 1024 ** 2);
  assert.equal(resources.parseVmStat("nothing here", 1), null);
});

test("the low-memory floor and the worker cap stay inside their bounds", () => {
  assert.equal(resources.lowMemoryFloor(4096), 1536);
  assert.equal(resources.lowMemoryFloor(16384), 16384 * 0.15);
  assert.equal(resources.lowMemoryFloor(65536), 4096);
  assert.equal(resources.lowMemoryFloor(65536, 500), 500);
  assert.equal(resources.lowMemoryFloor(65536, 0), 0);
  assert.equal(resources.suggestWorkers(12, 1024), 1);
  assert.equal(resources.suggestWorkers(12, 9 * 1024), 3);
  assert.equal(resources.suggestWorkers(4, 64 * 1024), 2);
});

test("foldServices reports one tree per service and skips shells", () => {
  const services = resources.foldServices([
    // npm overwrites its title: one string, NUL padding, flags gone
    { pid: 10, ppid: 1, rssKb: 100000, ageSeconds: 7200, tokens: resources.processTokens(`npm run dev${"\0".repeat(40)}`) },
    { pid: 11, ppid: 10, rssKb: 1000, ageSeconds: 7200, tokens: ["sh", "-c", "turbo dev"] },
    { pid: 12, ppid: 11, rssKb: 200000, ageSeconds: 7199, tokens: ["/repo/node_modules/turbo-linux-64/bin/turbo", "dev"] },
    { pid: 13, ppid: 12, rssKb: 50000, ageSeconds: 7198, tokens: ["node", "/usr/bin/pnpm", "run", "dev"] },
    { pid: 14, ppid: 13, rssKb: 300000, ageSeconds: 7197, tokens: ["node", "/repo/node_modules/next/dist/bin/next", "dev"] },
    { pid: 20, ppid: 1, rssKb: 5000, ageSeconds: 5, tokens: ["/usr/bin/zsh", "-c", "eval 'grep -rn \"pnpm dev\" .'"] },
    { pid: 21, ppid: 1, rssKb: 5000, ageSeconds: 5, tokens: ["node", "/repo/node_modules/.bin/vite-node", "seed.ts"] },
    { pid: 22, ppid: 1, rssKb: 5000, ageSeconds: 5, tokens: resources.processTokens("npm exec trigger.dev@4.4.4 mcp\0\0") },
  ]);
  assert.deepEqual(services.map((service) => [service.pid, service.key]), [
    [10, "script:dev"], [12, "turbo:dev"], [13, "script:dev"], [14, "next:dev"],
  ]);
  for (const service of services) {
    assert.equal(service.topPid, 10);
    assert.equal(service.treeRssKb, 651000);
    assert.equal(service.topCommand, "npm run dev");
  }
  assert.equal(services[2].command, "pnpm run dev");
});

test("ps and lsof output parse into processes and working directories", () => {
  const procs = resources.parsePs("    1     0  13344    02:54:11 /sbin/init\n  812     1 204800 1-02:03:04 node /usr/bin/pnpm dev\n");
  assert.deepEqual(procs[1], { pid: 812, ppid: 1, rssKb: 204800, ageSeconds: 93784, tokens: ["node", "/usr/bin/pnpm", "dev"] });
  const cwds = resources.parseLsofCwd("p812\nfcwd\nn/Users/dev/app\np900\nfcwd\nn/Users/dev/other app\n");
  assert.equal(cwds.get(812), "/Users/dev/app");
  assert.equal(cwds.get(900), "/Users/dev/other app");
});

test("low memory adds advice to a heavy command without blocking it", () => {
  const low = project({ ".guider-hooks.json": JSON.stringify({ lowMemoryMb: 99999999 }) });
  const heavy = bash(low, "npm test");
  assert.equal(heavy.status, 0, heavy.stderr);
  assert.match(context(heavy), /machine resources.*Memory is low: .* available\. Run one heavy job at a time, cap test workers at \d+/s);
  assert.equal(bash(low, "git status").stdout, "");
  assert.equal(bash(low, 'git commit -m "run npm test"').stdout, "");

  assert.equal(bash(project(calm()), "npm test").stdout, "");
  const off = project({ ".guider-hooks.json": JSON.stringify({ lowMemoryMb: 99999999, resourceAdvice: false }) });
  assert.equal(bash(off, "npm test").stdout, "");
});

test("an unfiltered turbo dev at the monorepo root gets a start-one-app note", () => {
  const files = {
    ...calm(),
    "turbo.json": "{}",
    "package.json": JSON.stringify({ scripts: { dev: "turbo dev", "dev:web": "turbo dev --filter=web" } }),
    "apps/web/package.json": JSON.stringify({ scripts: { dev: "next dev" } }),
  };
  const root = project(files);
  for (const command of ["pnpm dev", "npx turbo run dev"]) {
    const result = bash(root, command);
    assert.equal(result.status, 0, result.stderr);
    assert.match(context(result), /starts every app in the monorepo/, command);
  }
  for (const command of ["pnpm --filter web dev", "turbo dev --filter=web", "pnpm dev:web", "cd apps/web && pnpm dev", "pnpm build"]) {
    assert.equal(bash(root, command).stdout, "", command);
  }
});

test("the other guards still work when the resource helpers are missing", () => {
  const root = project(calm());
  rmSync(join(root, "scripts/guider-hooks/_resources.mjs"));
  const skipped = bash(root, "pnpm dev");
  assert.equal(skipped.status, 0);
  assert.match(skipped.stderr, /guider hook skipped/);
  assert.equal(hook(root, "pre-tool-guard.mjs", { tool_name: "Write", tool_input: { file_path: ".env" } }).status, 2);
  assert.equal(bash(root, "npm i left-pad").status, 2);
  writeFileSync(join(root, "AGENTS.md"), AGENTS);
  const start = hook(root, "session-start.mjs", {});
  assert.equal(start.status, 0, start.stderr);
  assert.match(start.stdout, /Scope every lookup by ID/);
  assert.doesNotMatch(start.stdout, /Machine at session start/);
});

// A stand-in dev server: a real process, started the way a package binary is.
async function fakeService(root, args, script = 'console.log("ready"); setTimeout(() => {}, 30000);\n') {
  const bin = join(root, "node_modules/.bin/vite");
  mkdirSync(dirname(bin), { recursive: true });
  writeFileSync(bin, script);
  const child = spawn(process.execPath, args ?? [bin], { cwd: root, stdio: ["ignore", "pipe", "ignore"] });
  await once(child.stdout, "data");
  return child;
}

const canScan = process.platform === "linux" || process.platform === "darwin";

test("a second copy of a running service is blocked, a different one is not", { skip: !canScan }, async () => {
  const root = project(calm());
  mkdirSync(join(root, "apps/web"), { recursive: true });
  const service = await fakeService(root);
  try {
    for (const command of ["vite", "npx vite", "PORT=3001 vite --port 3001", "vite > /tmp/vite.log 2>&1 &"]) {
      const blocked = bash(root, command);
      assert.equal(blocked.status, 2, `${command}: ${blocked.stdout}${blocked.stderr}`);
      assert.match(blocked.stderr, new RegExp(`second copy of a service that is already running: \`vite\` \\(pid ${service.pid}, up `));
      assert.match(blocked.stderr, new RegExp(`kill ${service.pid}\\)`));
    }
    for (const command of [
      "vite build",
      "cd apps/web && vite",
      'cd "$APP_DIR" && vite',
      `kill ${service.pid} && vite`,
      "pnpm dev",
      'grep -rn "vite" .',
    ]) {
      const allowed = bash(root, command);
      assert.equal(allowed.status, 0, `${command}: ${allowed.stderr}`);
    }
    // the directory the command runs in comes from the payload, not the project root
    assert.equal(bash(root, "vite", { cwd: join(root, "apps/web") }).status, 0);
    assert.equal(bash(join(root), "cd ../.. && vite", { cwd: join(root, "apps/web") }).status, 2);
  } finally {
    service.kill();
  }
});

test("duplicateServices honours warn and off", { skip: !canScan }, async () => {
  const warn = project(calm({ duplicateServices: "warn" }));
  const off = project(calm({ duplicateServices: false }));
  const services = [await fakeService(warn), await fakeService(off)];
  try {
    const warned = bash(warn, "vite");
    assert.equal(warned.status, 0, warned.stderr);
    assert.match(context(warned), /warn mode.*Guider would block this: this would start a second copy/s);
    assert.match(readFileSync(join(warn, ".guider/hook-warnings.log"), "utf8"), /\tPreToolUse\tduplicateServices\t/);
    const ignored = bash(off, "vite");
    assert.equal(ignored.status, 0);
    assert.equal(ignored.stdout, "");
  } finally {
    for (const service of services) service.kill();
  }
});

test("a service started through npm is recognized by its rewritten title", { skip: process.platform !== "linux" }, async () => {
  const root = project(calm());
  // npm sets process.title to "npm run dev"; the padding leaves room for it in argv
  const script = `process.title = "npm run dev"; console.log("ready"); setTimeout(() => {}, 30000); // ${"x".repeat(60)}`;
  const service = await fakeService(root, ["-e", script]);
  try {
    const blocked = bash(root, "npm run dev");
    assert.equal(blocked.status, 2, blocked.stdout + blocked.stderr);
    assert.match(blocked.stderr, new RegExp(`\`npm run dev\` \\(pid ${service.pid},`));
    assert.equal(bash(root, "npm run build").status, 0);
  } finally {
    service.kill();
  }
});

test("session-start lists the services already running in the project", { skip: !canScan }, async () => {
  const root = project(calm());
  const service = await fakeService(root);
  try {
    const result = hook(root, "session-start.mjs", {});
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`Already running in this project: \`vite\` \\(pid ${service.pid}, up \\d+s, [\\d.]+ (MB|GB)\\)`));
  } finally {
    service.kill();
  }
});

test("the ps + lsof scan (the macOS path) finds a running service and its directory", { skip: !canScan }, async (t) => {
  if (spawnSync("lsof", ["-v"]).error) return t.skip("lsof is not installed");
  const root = project();
  const service = await fakeService(root);
  try {
    const found = resources.scanWithPs().find((candidate) => candidate.pid === service.pid);
    assert.ok(found, "service not found by ps");
    assert.equal(found.key, "vite:dev");
    assert.equal(found.cwd, resources.realPath(root));
  } finally {
    service.kill();
  }
});
