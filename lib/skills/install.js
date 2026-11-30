import fs from "fs";
import path from "path";
import crypto from "crypto";
import AdmZip from "adm-zip";
import chalk from "chalk";
import ora from "ora";
import { resolve } from "./registry.js";
import { download, resolveToken, resolveQuarantine } from "./download.js";
import { assertSafeEntries } from "./safe-extract.js";
import { promptSkillsDir } from "../utils.js";
import { isNewer } from "../version-check.js";

// Written into the installed skill folder so a later update can tell which
// release is there and never downgrade it silently.
export const RELEASE_MARKER = ".guider-release.json";

function readMarker(destDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(destDir, RELEASE_MARKER), "utf8"));
  } catch {
    return null;
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;
const tagVersion = (tag) => String(tag).replace(/^v/, "");
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

// Resolve flags, download the archive once and read it. Throws on any problem;
// callers decide how to report it. Returns what extractSkill needs, plus
// `newest` (the newest release, which the quarantine may be holding back).
export async function fetchSkill(name, opts = {}) {
  const source = resolve(name, opts);
  const { days: quarantineDays, source: quarantineSource } = resolveQuarantine(opts);
  const token = resolveToken(opts.token);

  // Say where a non-default window came from; a skipped one gets a warning.
  if (quarantineDays === 0 && quarantineSource === "GUIDER_ALLOW_FRESH") {
    console.warn(chalk.yellow("! Release quarantine skipped (GUIDER_ALLOW_FRESH is set)."));
  } else if (quarantineDays > 0 && quarantineSource) {
    console.log(chalk.dim(`Release quarantine: ${quarantineDays} day(s), from ${quarantineSource}.`));
  }

  if (source.kind === "url" && quarantineDays > 0) {
    console.warn(chalk.yellow("! --url has no publish date, so the release quarantine can't apply. Pin it with --sha256."));
  }

  let release = null;
  let newest = null;
  const buffer = await download(source, token, {
    quarantineDays,
    onRelease: (chosen, info = {}) => {
      release = chosen;
      newest = info.newest ?? null;
    },
  });

  // Optional integrity check before we trust the archive.
  if (opts.sha256) {
    const digest = crypto.createHash("sha256").update(buffer).digest("hex");
    if (digest.toLowerCase() !== opts.sha256.toLowerCase()) {
      throw new Error(`Checksum mismatch — expected ${opts.sha256}, got ${digest}.`);
    }
  }

  const zip = new AdmZip(buffer);
  const entries = zip.getEntries();
  if (entries.length === 0) throw new Error("Archive is empty — nothing to install.");
  const topLevel = new Set(entries.map((e) => e.entryName.split("/")[0]).filter(Boolean));
  const folder = topLevel.size === 1 ? [...topLevel][0] : name;

  return { name, zip, folder, release, newest, quarantineDays };
}

// Say so when the quarantine is holding back a newer release, so "up to date"
// never hides one. Returns the line, or null.
export function quarantineNotice(fetched, now = Date.now()) {
  const { release, newest, quarantineDays } = fetched;
  if (!newest?.tag_name || !release?.tag_name) return null;
  if (!isNewer(tagVersion(newest.tag_name), tagVersion(release.tag_name))) return null;
  const published = Date.parse(newest.published_at);
  const clears = published + quarantineDays * DAY_MS;
  return (
    `! ${newest.tag_name} was published ${day(published)} and is in the ${quarantineDays}-day release quarantine ` +
    `until ${day(Math.max(clears, now))}. Pass --allow-fresh to take it now.`
  );
}

// Extract a fetched archive into one skills dir. Returns a short status:
// "installed" | "reinstalled" | "up-to-date" | "kept".
export function extractSkill(fetched, skillsDir, opts = {}, log = console.log) {
  const { zip, release } = fetched;

  // Refuse zip-slip and derive the skill folder from the archive.
  const topLevel = assertSafeEntries(zip.getEntries().map((e) => e.entryName), skillsDir);
  const folder = topLevel.size === 1 ? [...topLevel][0] : fetched.name;
  const destDir = path.join(skillsDir, folder);
  const alreadyInstalled = fs.existsSync(destDir);
  const installed = alreadyInstalled ? readMarker(destDir) : null;
  const tag = release?.tag_name;

  // The quarantine picks an older release than `latest`; never let that
  // replace a newer copy that is already installed (unless a tag was pinned).
  if (tag && installed?.tag && !opts.tag && isNewer(tagVersion(installed.tag), tagVersion(tag))) {
    log(
      chalk.yellow(`! Kept ${folder} ${installed.tag} in ${destDir}: the newest release past the quarantine is ${tag}, which is older. `) +
      chalk.dim("Pass --allow-fresh to move to the latest release."),
    );
    return "kept";
  }

  fs.mkdirSync(skillsDir, { recursive: true });
  zip.extractAllTo(skillsDir, true); // overwrite existing (also repairs a damaged copy)
  if (tag) {
    fs.writeFileSync(
      path.join(destDir, RELEASE_MARKER),
      `${JSON.stringify({ tag, publishedAt: release.published_at ?? null })}\n`,
    );
  }

  const status = !alreadyInstalled ? "installed" : tag && installed?.tag === tag ? "up-to-date" : "reinstalled";
  const label = {
    installed: `✓ Installed ${chalk.bold(folder)}${tag ? ` ${tag}` : ""}`,
    reinstalled: `✓ Updated ${chalk.bold(folder)}${installed?.tag ? ` ${installed.tag} →` : ""}${tag ? ` ${tag}` : ""}`,
    "up-to-date": `✓ ${chalk.bold(folder)} ${tag} is up to date`,
  }[status];
  log(chalk.green(label) + chalk.dim(` → ${destDir}`));
  return status;
}

export async function installSkill(name, opts) {
  const skillsDir = await promptSkillsDir(opts);
  const spinner = ora(`Installing ${chalk.bold(name)}...`).start();
  try {
    const fetched = await fetchSkill(name, opts);
    spinner.stop();
    extractSkill(fetched, skillsDir, opts);
    const notice = quarantineNotice(fetched);
    if (notice) console.log(chalk.yellow(notice));
  } catch (err) {
    spinner.fail(chalk.red(`✗ ${err.message}`));
    process.exit(1);
  }
}
