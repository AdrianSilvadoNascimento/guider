import fs from "fs";
import path from "path";

// `/guider init` copies the agent hooks into the project (scripts/guider-hooks/).
// Updating the skill doesn't touch that copy, so a project would keep old guards
// forever. When the current project has it, refresh the hook scripts from the
// archive just downloaded. Only the hook scripts: .guider-hooks.json, agent
// settings, check-docs.mjs and graph.mjs may be tuned per project, so they stay.
export const HOOKS_DIR = path.join("scripts", "guider-hooks");

// Returns the project-relative paths it changed (empty when none, or when the
// project has no hooks installed).
export function syncProjectHooks(zip, folder, cwd = process.cwd()) {
  const target = path.join(cwd, HOOKS_DIR);
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) return [];

  const prefix = `${folder}/assets/hooks/`;
  const changed = [];
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory || !entry.entryName.startsWith(prefix)) continue;
    const name = entry.entryName.slice(prefix.length);
    // Flat directory of scripts only: no nesting, no traversal.
    if (!/^[\w.-]+\.mjs$/.test(name)) continue;
    const dest = path.join(target, name);
    const data = entry.getData();
    if (fs.existsSync(dest) && fs.readFileSync(dest).equals(data)) continue;
    fs.writeFileSync(dest, data);
    changed.push(path.join(HOOKS_DIR, name).split(path.sep).join("/"));
  }
  return changed;
}
