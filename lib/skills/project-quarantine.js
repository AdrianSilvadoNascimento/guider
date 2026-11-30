import fs from "fs";
import path from "path";

// `/guider init` writes a release quarantine into the project's package-manager
// config (references/supply-chain.md). The CLI reuses it, so the team sets the
// window once. Each reader returns days, or null when the file or key is
// missing or unusable. A value of 0 or below is ignored: a file in the repo can
// shorten the window, never switch it off — only the person running the
// command can, with --allow-fresh or GUIDER_ALLOW_FRESH.

const MINUTE = 1 / (24 * 60);
const UNIT_DAYS = { s: MINUTE / 60, m: MINUTE, h: 1 / 24, d: 1, w: 7 };

function read(root, name) {
  try {
    return fs.readFileSync(path.join(root, name), "utf8");
  } catch {
    return null;
  }
}

// First capture of `pattern` in `name`, or null.
function setting(root, name, pattern) {
  const text = read(root, name);
  const match = text && text.match(pattern);
  return match ? match[1].trim().replace(/^["']|["']$/g, "") : null;
}

const number = (raw, unitDays) => (raw && /^\d+(\.\d+)?$/.test(raw) ? Number(raw) * unitDays : null);

// "7d", "12h", "3w" — and a bare number in `bareUnitDays`.
function duration(raw, bareUnitDays) {
  if (!raw) return null;
  const bare = number(raw, bareUnitDays);
  if (bare !== null) return bare;
  const match = raw.match(/^(\d+(?:\.\d+)?)\s*([smhdw])$/i);
  return match ? Number(match[1]) * UNIT_DAYS[match[2].toLowerCase()] : null;
}

// "7 days", "1 week", or ISO 8601 "P7D" / "P1W" / "PT12H". Timestamps → null.
function humanDuration(raw) {
  if (!raw) return null;
  const words = raw.match(/^(\d+(?:\.\d+)?)\s*(day|week|hour)s?$/i);
  if (words) return Number(words[1]) * { day: 1, week: 7, hour: 1 / 24 }[words[2].toLowerCase()];
  const iso = raw.match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/i);
  if (!iso || raw.toUpperCase() === "P" || raw.toUpperCase() === "PT") return null;
  const [, w = 0, d = 0, h = 0, m = 0] = iso.map((v) => Number(v ?? 0));
  return w * 7 + d + h / 24 + m * MINUTE;
}

const SOURCES = [
  { label: ".npmrc min-release-age", days: (r) => number(setting(r, ".npmrc", /^\s*min-release-age\s*=\s*(.+)$/m), 1) },
  { label: "pnpm-workspace.yaml minimumReleaseAge", days: (r) => number(setting(r, "pnpm-workspace.yaml", /^\s*minimumReleaseAge\s*:\s*(.+)$/m), MINUTE) },
  { label: ".npmrc minimum-release-age", days: (r) => number(setting(r, ".npmrc", /^\s*minimum-release-age\s*=\s*(.+)$/m), MINUTE) },
  { label: ".yarnrc.yml npmMinimalAgeGate", days: (r) => duration(setting(r, ".yarnrc.yml", /^\s*npmMinimalAgeGate\s*:\s*(.+)$/m), MINUTE) },
  { label: "bunfig.toml minimumReleaseAge", days: (r) => number(setting(r, "bunfig.toml", /^\s*minimumReleaseAge\s*=\s*(.+)$/m), MINUTE / 60) },
  { label: "deno.json minimumDependencyAge", days: (r) => {
    const raw = setting(r, "deno.json", /"minimumDependencyAge"\s*:\s*("[^"]*"|\d+)/);
    return number(raw, MINUTE) ?? humanDuration(raw);
  } },
  { label: "pyproject.toml exclude-newer", days: (r) => humanDuration(setting(r, "pyproject.toml", /^\s*exclude-newer\s*=\s*(.+)$/m)) },
  { label: "uv.toml exclude-newer", days: (r) => humanDuration(setting(r, "uv.toml", /^\s*exclude-newer\s*=\s*(.+)$/m)) },
];

// The project's quarantine in whole days (rounded up, at least 1), from the
// strictest setting found in `root`. null when the project sets none.
export function projectQuarantine(root = process.cwd()) {
  let best = null;
  for (const source of SOURCES) {
    const days = source.days(root);
    if (days === null || !Number.isFinite(days) || days <= 0) continue;
    if (!best || days > best.exact) best = { exact: days, source: source.label };
  }
  return best && { days: Math.max(1, Math.ceil(best.exact - 1e-9)), source: best.source };
}
