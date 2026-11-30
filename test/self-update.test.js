import { test } from "node:test";
import assert from "node:assert/strict";
import { ensureLatestCli } from "../lib/self-update.js";

const DAY = 24 * 60 * 60 * 1000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const pkg = { name: "@adrianfsf/guider", version: "2.0.0" };

// An npm document where 2.1.0 is 10 days old and 2.2.0 was published today.
const registry = (status = 200) => async () =>
  new Response(
    JSON.stringify({
      "dist-tags": { latest: "2.2.0" },
      versions: { "2.0.0": {}, "2.1.0": {}, "2.2.0": {} },
      time: { "2.0.0": ago(30), "2.1.0": ago(10), "2.2.0": ago(0) },
    }),
    { status },
  );

function deps(overrides = {}) {
  const calls = [];
  return {
    calls,
    env: {},
    argv: ["skills", "update", "guider"],
    platform: "linux",
    fetchImpl: registry(),
    spawn: (cmd, args, options) => {
      calls.push({ cmd, args, options });
      return { status: 0 };
    },
    log: () => {},
    ...overrides,
  };
}

test("re-runs through the newest CLI past the quarantine", async () => {
  const d = deps();
  const result = await ensureLatestCli(pkg, {}, d);
  assert.deepEqual(result, { reexec: true, status: 0 });
  assert.equal(d.calls[0].cmd, "npx");
  assert.deepEqual(d.calls[0].args, ["--yes", "@adrianfsf/guider@2.1.0", "skills", "update", "guider"]);
  assert.equal(d.calls[0].options.env.GUIDER_NO_REEXEC, "1");
});

test("--allow-fresh takes the CLI published today too", async () => {
  const d = deps();
  await ensureLatestCli(pkg, { allowFresh: true }, d);
  assert.equal(d.calls[0].args[1], "@adrianfsf/guider@2.2.0");
});

test("stays on the current CLI when it is current, offline, or told not to re-run", async () => {
  const cases = [
    [{ ...pkg, version: "2.1.0" }, deps()],
    [pkg, deps({ fetchImpl: async () => { throw new Error("offline"); } })],
    [pkg, deps({ fetchImpl: registry(500) })],
    [pkg, deps({ env: { GUIDER_NO_REEXEC: "1" } })],
    [pkg, deps({ env: { CI: "true" } })],
  ];
  for (const [current, d] of cases) {
    assert.deepEqual(await ensureLatestCli(current, {}, d), { reexec: false });
    assert.equal(d.calls.length, 0);
  }
});

test("falls back to the current CLI when npx can't start, and only advises on Windows", async () => {
  const broken = deps({ spawn: () => ({ error: new Error("ENOENT"), status: null }) });
  assert.deepEqual(await ensureLatestCli(pkg, {}, broken), { reexec: false });
  const lines = [];
  const windows = deps({ platform: "win32", log: (line) => lines.push(line) });
  assert.deepEqual(await ensureLatestCli(pkg, {}, windows), { reexec: false });
  assert.equal(windows.calls.length, 0);
  assert.match(lines[0], /npx @adrianfsf\/guider@2\.1\.0 skills update guider/);
});
