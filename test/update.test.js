import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import { syncProjectHooks } from "../lib/skills/hooks-sync.js";

const DAY = 24 * 60 * 60 * 1000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();

function skillZip() {
  const zip = new AdmZip();
  zip.addFile("guider/SKILL.md", Buffer.from("new"));
  zip.addFile("guider/assets/hooks/_lib.mjs", Buffer.from("// new lib\n"));
  zip.addFile("guider/assets/hooks/pre-tool-guard.mjs", Buffer.from("// new guard\n"));
  zip.addFile("guider/assets/check-docs.mjs", Buffer.from("// new docs gate\n"));
  return zip;
}

// HOME and cwd point at temp dirs, so the "every copy" search stays inside them.
async function withSandbox(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "guider-home-"));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "guider-cwd-"));
  const realHome = process.env.HOME;
  const realCwd = process.cwd();
  const realFetch = globalThis.fetch;
  const realLog = console.log;
  const realError = console.error;
  const realExit = process.exit;
  const out = [];
  let downloads = 0;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.chdir(cwd);
  globalThis.fetch = async (url) => {
    if (url.includes("/releases?per_page=30")) {
      return new Response(
        JSON.stringify([{ tag_name: "v2.1.0", published_at: ago(10), assets: [{ name: "guider.skill", url: "https://api.github.com/a/1" }] }]),
      );
    }
    if (url.endsWith("/a/1")) {
      downloads++;
      return new Response(skillZip().toBuffer());
    }
    return new Response("", { status: 404 });
  };
  console.log = (line) => out.push(String(line));
  console.error = (line) => out.push(String(line));
  process.exit = (code) => {
    throw Object.assign(new Error("exit"), { code });
  };
  try {
    const { updateSkill } = await import("../lib/skills/update.js");
    await fn({ home, cwd, out, updateSkill, downloads: () => downloads });
  } finally {
    process.env.HOME = realHome;
    process.chdir(realCwd);
    globalThis.fetch = realFetch;
    console.log = realLog;
    console.error = realError;
    process.exit = realExit;
  }
}

const seed = (dir) => {
  fs.mkdirSync(path.join(dir, "guider"), { recursive: true });
  fs.writeFileSync(path.join(dir, "guider", "SKILL.md"), "old");
};

test("syncProjectHooks refreshes only the hook scripts, and only when they changed", () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "guider-hooks-"));
  const hooks = path.join(cwd, "scripts/guider-hooks");
  fs.mkdirSync(hooks, { recursive: true });
  fs.writeFileSync(path.join(hooks, "_lib.mjs"), "// new lib\n");
  fs.writeFileSync(path.join(hooks, "pre-tool-guard.mjs"), "// old guard\n");
  fs.writeFileSync(path.join(cwd, "scripts/check-docs.mjs"), "// tuned\n");
  fs.writeFileSync(path.join(cwd, ".guider-hooks.json"), '{"mode":"warn"}');

  assert.deepEqual(syncProjectHooks(skillZip(), "guider", cwd), ["scripts/guider-hooks/pre-tool-guard.mjs"]);
  assert.equal(fs.readFileSync(path.join(hooks, "pre-tool-guard.mjs"), "utf8"), "// new guard\n");
  assert.equal(fs.readFileSync(path.join(cwd, "scripts/check-docs.mjs"), "utf8"), "// tuned\n");
  assert.equal(fs.readFileSync(path.join(cwd, ".guider-hooks.json"), "utf8"), '{"mode":"warn"}');
  assert.deepEqual(syncProjectHooks(skillZip(), "guider", cwd), []);
  assert.deepEqual(syncProjectHooks(skillZip(), "guider", fs.mkdtempSync(path.join(os.tmpdir(), "no-hooks-"))), []);
});

test("update without a location flag updates every copy from one download, and the project hooks", async () => {
  await withSandbox(async ({ home, cwd, out, updateSkill, downloads }) => {
    seed(path.join(home, ".claude/skills/user"));
    seed(path.join(cwd, ".agents/skills"));
    fs.mkdirSync(path.join(cwd, "scripts/guider-hooks"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "scripts/guider-hooks/pre-tool-guard.mjs"), "// old guard\n");

    await updateSkill("guider", {});

    for (const dir of [path.join(home, ".claude/skills/user"), path.join(cwd, ".agents/skills")]) {
      assert.equal(fs.readFileSync(path.join(dir, "guider/SKILL.md"), "utf8"), "new", dir);
    }
    assert.equal(fs.existsSync(path.join(home, ".codex/skills/guider")), false);
    assert.equal(downloads(), 1);
    assert.equal(fs.readFileSync(path.join(cwd, "scripts/guider-hooks/pre-tool-guard.mjs"), "utf8"), "// new guard\n");
    assert.match(out.join("\n"), /Refreshed 2 agent hook script/);
  });
});

test("update --no-hooks leaves the project hooks alone", async () => {
  await withSandbox(async ({ home, cwd, updateSkill }) => {
    seed(path.join(home, ".claude/skills/user"));
    fs.mkdirSync(path.join(cwd, "scripts/guider-hooks"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "scripts/guider-hooks/pre-tool-guard.mjs"), "// old guard\n");
    await updateSkill("guider", { hooks: false });
    assert.equal(fs.readFileSync(path.join(cwd, "scripts/guider-hooks/pre-tool-guard.mjs"), "utf8"), "// old guard\n");
  });
});

test("update of a skill installed nowhere fails instead of installing it", async () => {
  await withSandbox(async ({ home, out, updateSkill }) => {
    await assert.rejects(updateSkill("guider", {}), (err) => err.code === 1);
    assert.match(out.join("\n"), /not installed anywhere/);
    assert.equal(fs.existsSync(path.join(home, ".claude/skills/user/guider")), false);
  });
});
