import fs from "fs";
import path from "path";
import chalk from "chalk";
import { extractSkill, fetchSkill, quarantineNotice } from "./install.js";
import { syncProjectHooks } from "./hooks-sync.js";
import { allSkillsDirs, resolveSkillsDir } from "../utils.js";
import { REGISTRY } from "./registry.js";

const hasLocationFlag = (opts) => Boolean(opts.dir || opts.project || opts.codex);

// Dirs that hold `folder`, across every agent and location.
function locationsOf(folder, cwd) {
  return [...new Set(allSkillsDirs(cwd))].filter((dir) => fs.existsSync(path.join(dir, folder)));
}

// Registry skills installed in any of `dirs`.
function installedSkills(dirs) {
  return Object.keys(REGISTRY).filter((name) => dirs.some((dir) => fs.existsSync(path.join(dir, name))));
}

// Download a skill once, then extract it into every location that has it.
async function updateOne(name, dirs, opts, cwd) {
  const fetched = await fetchSkill(name, opts);
  const targets = dirs ?? locationsOf(fetched.folder, cwd);
  if (targets.length === 0) {
    console.error(chalk.red(`✗ ${name} is not installed anywhere. Run: guider skills install ${name}`));
    return false;
  }
  for (const dir of targets) extractSkill(fetched, dir, opts);

  if (opts.hooks !== false) {
    const changed = syncProjectHooks(fetched.zip, fetched.folder, cwd);
    if (changed.length) {
      console.log(chalk.green(`✓ Refreshed ${changed.length} agent hook script(s) in this project:`));
      for (const file of changed) console.log(chalk.dim(`  ${file}`));
      console.log(chalk.dim("  Review with: git diff scripts/guider-hooks"));
    }
  }

  const notice = quarantineNotice(fetched);
  if (notice) console.log(chalk.yellow(notice));
  return true;
}

export async function updateSkill(name, opts = {}) {
  const cwd = process.cwd();
  // A location flag keeps the old behavior: that one dir. Without one, update
  // every copy (Claude and Codex, global and this project).
  const dirs = hasLocationFlag(opts) ? [resolveSkillsDir(opts)] : null;

  let names;
  if (name) {
    names = [name];
  } else {
    names = installedSkills(dirs ?? allSkillsDirs(cwd));
    if (names.length === 0) {
      console.log(chalk.yellow("No installed skills found in registry to update."));
      return;
    }
    console.log(chalk.dim(`Updating ${names.length} skill(s)...\n`));
  }

  let ok = true;
  for (const skill of names) {
    try {
      ok = (await updateOne(skill, dirs, opts, cwd)) && ok;
    } catch (err) {
      console.error(chalk.red(`✗ ${skill}: ${err.message}`));
      ok = false;
    }
  }
  if (!ok) process.exit(1);
}
