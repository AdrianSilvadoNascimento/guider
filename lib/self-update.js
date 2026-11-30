import { spawnSync } from "child_process";
import chalk from "chalk";
import { resolveQuarantineDays } from "./skills/download.js";
import { disabled, fetchLatestAged, isNewer } from "./version-check.js";

// `npx @adrianfsf/guider skills update` can run an old CLI from the npx cache,
// and an old CLI is the wrong tool to update with. Before `install`/`update`,
// look up the newest CLI that has cleared the same release quarantine as the
// skill (so --allow-fresh applies to both) and, when it's newer, run the
// command again through it. Fails open: any error keeps the current CLI.
const LOOKUP_TIMEOUT_MS = 5000;

export async function ensureLatestCli(pkg, opts = {}, deps = {}) {
  const {
    env = process.env,
    argv = process.argv.slice(2),
    platform = process.platform,
    fetchImpl = fetch,
    spawn = spawnSync,
    log = (line) => process.stderr.write(`${line}\n`),
  } = deps;
  if (env.GUIDER_NO_REEXEC || disabled(env)) return { reexec: false };

  let latest;
  try {
    const days = resolveQuarantineDays(opts, env);
    ({ latest } = await fetchLatestAged(pkg, days, { fetchImpl, timeoutMs: LOOKUP_TIMEOUT_MS }));
  } catch {
    return { reexec: false };
  }
  if (!latest || !isNewer(latest, pkg.version)) return { reexec: false };

  const spec = `${pkg.name}@${latest}`;
  // cmd.exe quoting of forwarded arguments isn't safe to get right here; say
  // what to run instead.
  if (platform === "win32") {
    log(chalk.yellow(`! guider ${pkg.version} is outdated. Run: npx ${spec} ${argv.join(" ")}`));
    return { reexec: false };
  }

  log(chalk.dim(`→ guider ${pkg.version} is outdated; running ${latest} via npx`));
  const result = spawn("npx", ["--yes", spec, ...argv], {
    stdio: "inherit",
    env: { ...env, GUIDER_NO_REEXEC: "1" },
  });
  if (result.error || result.status === null) return { reexec: false };
  return { reexec: true, status: result.status };
}
