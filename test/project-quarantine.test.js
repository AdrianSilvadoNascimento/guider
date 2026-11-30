import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { projectQuarantine } from "../lib/skills/project-quarantine.js";
import { resolveQuarantine } from "../lib/skills/download.js";

function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guider-pq-"));
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(root, name), content);
  return root;
}

test("reads the quarantine each package manager writes, in its own unit", () => {
  const cases = [
    [{ ".npmrc": "registry=x\nmin-release-age=1\n" }, 1, ".npmrc min-release-age"],
    [{ "pnpm-workspace.yaml": "packages: []\nminimumReleaseAge: 1440\n" }, 1, "pnpm-workspace.yaml minimumReleaseAge"],
    [{ ".npmrc": "minimum-release-age=4320" }, 3, ".npmrc minimum-release-age"],
    [{ ".yarnrc.yml": 'npmMinimalAgeGate: "2d"\n' }, 2, ".yarnrc.yml npmMinimalAgeGate"],
    [{ ".yarnrc.yml": "npmMinimalAgeGate: 2880\n" }, 2, ".yarnrc.yml npmMinimalAgeGate"],
    [{ "bunfig.toml": "[install]\nminimumReleaseAge = 604800\n" }, 7, "bunfig.toml minimumReleaseAge"],
    [{ "deno.json": '{ "minimumDependencyAge": "P3D" }' }, 3, "deno.json minimumDependencyAge"],
    [{ "pyproject.toml": '[tool.uv]\nexclude-newer = "5 days"\n' }, 5, "pyproject.toml exclude-newer"],
    [{ "uv.toml": 'exclude-newer = "1 week"\n' }, 7, "uv.toml exclude-newer"],
  ];
  for (const [files, days, source] of cases) {
    assert.deepEqual(projectQuarantine(project(files)), { days, source }, JSON.stringify(files));
  }
});

test("takes the strictest setting, rounds up to whole days, and ignores zero or timestamps", () => {
  const both = project({ ".npmrc": "min-release-age=1\n", "pnpm-workspace.yaml": "minimumReleaseAge: 4320\n" });
  assert.equal(projectQuarantine(both).days, 3);
  assert.equal(projectQuarantine(project({ "pnpm-workspace.yaml": "minimumReleaseAge: 720\n" })).days, 1);
  assert.equal(projectQuarantine(project({ ".npmrc": "min-release-age=0\n" })), null);
  assert.equal(projectQuarantine(project({ "pyproject.toml": 'exclude-newer = "2026-01-01T00:00:00Z"\n' })), null);
  assert.equal(projectQuarantine(project({})), null);
});

test("resolveQuarantine: flag, then env, then project, then 7 days; skipping is the runner's call", () => {
  const root = project({ ".npmrc": "min-release-age=1\n" });
  const empty = project({});
  assert.deepEqual(resolveQuarantine({}, {}, root), { days: 1, source: ".npmrc min-release-age" });
  assert.deepEqual(resolveQuarantine({}, {}, empty), { days: 7, source: null });
  assert.deepEqual(resolveQuarantine({}, { GUIDER_QUARANTINE_DAYS: "3" }, root), { days: 3, source: "GUIDER_QUARANTINE_DAYS" });
  assert.deepEqual(resolveQuarantine({ quarantineDays: "2" }, { GUIDER_QUARANTINE_DAYS: "3" }, root), { days: 2, source: "--quarantine-days" });
  assert.deepEqual(resolveQuarantine({}, { GUIDER_ALLOW_FRESH: "1" }, root), { days: 0, source: "GUIDER_ALLOW_FRESH" });
  assert.deepEqual(resolveQuarantine({ allowFresh: true }, {}, root), { days: 0, source: "--allow-fresh" });
  assert.deepEqual(resolveQuarantine({}, { GUIDER_ALLOW_FRESH: "0" }, empty), { days: 7, source: null });
});
