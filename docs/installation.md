# Installing & updating skills

The CLI manages skills for two agents. Both read the same `SKILL.md` format, so
the only difference is the destination directory.

| Tool | Global (all projects) | Project (current repo) |
|---|---|---|
| **Claude** (default) | `~/.claude/skills/user` | `./.claude/skills` |
| **Codex / ChatGPT** (`--codex`) | `~/.codex/skills` | `./.agents/skills` |

## Install

```bash
# Install a skill — prompts which agent (Claude or Codex / ChatGPT),
# then global vs. current project
npx @adrianfsf/guider skills install guider

# Skip the agent prompt with a tool flag
npx @adrianfsf/guider skills install guider --claude
npx @adrianfsf/guider skills install guider --codex

# Skip the location prompt too
npx @adrianfsf/guider skills install guider --claude --global
npx @adrianfsf/guider skills install guider --codex --project

# Explicit target directory (overrides --global/--project)
npx @adrianfsf/guider skills install guider --dir ./somewhere/skills

# Pin to a specific release tag
npx @adrianfsf/guider skills install guider --tag v1.0.0

# Verify the download against a SHA-256 digest
npx @adrianfsf/guider skills install guider --sha256 <hex>

# Install from a direct .skill URL (bypasses the registry)
npx @adrianfsf/guider skills install guider --url https://example.com/guider.skill
```

On a terminal, `install` first asks **which agent** (Claude or Codex / ChatGPT)
unless you pass `--claude`/`--codex`, then asks **global vs. current project**
unless you pass `--global`/`--project`/`--dir`. In a non-interactive shell
(CI, pipes) it skips both prompts and defaults to Claude, global — so nothing
hangs.

## Update

```bash
# Update guider everywhere it's installed (or --tag <tag> to pin)
npx @adrianfsf/guider@latest skills update guider

# Update every installed skill known to the registry
npx @adrianfsf/guider@latest skills update

# Only one copy: the Codex one, this project's, or an explicit dir
npx @adrianfsf/guider@latest skills update guider --codex
npx @adrianfsf/guider@latest skills update guider --project
npx @adrianfsf/guider@latest skills update guider --dir <path>
```

Without a location flag, `update` downloads the release once and writes it to
every copy it finds: Claude and Codex, global and the current project. A skill
installed nowhere is an error (`skills install` installs it), never a silent
install.

Each copy reports one of: **Updated** `v2.0.0 → v2.1.0`, **up to date**, or
**Kept** (an `--allow-fresh` copy newer than anything past the quarantine). When
a newer release is still in quarantine, `update` says which one and the date it
clears, so "up to date" never hides it.

**Project agent hooks.** `/guider init` copies the hooks into
`scripts/guider-hooks/`. Run `update` from the project root and it refreshes
those scripts from the new release and lists what changed (review with
`git diff scripts/guider-hooks`). It never touches `.guider-hooks.json`, agent
settings, `check-docs.mjs` or `graph.mjs`. Pass `--no-hooks` to skip.

**Stale CLI.** Before `install` or `update`, the CLI asks npm for the newest
version past the same quarantine. If it's newer than itself, it runs the command
again through `npx @adrianfsf/guider@<version>`. Offline or on error it carries
on with the current one. On Windows it prints the command instead. Off with
`GUIDER_NO_REEXEC=1`, `NO_UPDATE_NOTIFIER=1` or `CI`.

## Release quarantine

`install` and `update` only take a release that has been public for at least
**7 days**. A compromised or broken publish is usually caught and pulled within
that window, so it never reaches you. The newest release still inside the window
is skipped in favour of the newest one outside it.

The window comes from the first of these that is set:

1. `--allow-fresh`, or `GUIDER_ALLOW_FRESH=1` in your shell — skip it.
2. `--quarantine-days <n>` (1 day is the floor).
3. `GUIDER_QUARANTINE_DAYS=<n>`.
4. The project's own package-manager quarantine, read from the directory you run
   in — the one `/guider init` writes: `.npmrc` `min-release-age`,
   `pnpm-workspace.yaml` `minimumReleaseAge`, `.yarnrc.yml` `npmMinimalAgeGate`,
   `bunfig.toml` `minimumReleaseAge`, `deno.json` `minimumDependencyAge`, uv
   `exclude-newer`. Several set: the strictest wins, rounded up to whole days.
5. 7 days.

A project file can shorten the window but never switch it off: `0` there is
ignored. Skipping is the call of the person running the command, so it lives in
a flag or their own shell, never in the repo. The CLI says which window applied
(`Release quarantine: 1 day(s), from .npmrc min-release-age`) and warns when
`GUIDER_ALLOW_FRESH` skips it.

```bash
# Shorten the window for one run
npx @adrianfsf/guider@latest skills update guider --quarantine-days 1

# Skip it for one run (e.g. an urgent security fix)
npx @adrianfsf/guider@latest skills update guider --allow-fresh

# Skip it on every run — "I know what I'm doing"
export GUIDER_ALLOW_FRESH=1
```

A pinned `--tag` inside the window is refused, not silently swapped. A `--url`
install has no publish date, so the quarantine can't apply — pin it with
`--sha256`. The CLI's own update nudge and self re-run follow the same window.

## List

```bash
npx @adrianfsf/guider skills list            # Claude, global
npx @adrianfsf/guider skills list --project  # current project
npx @adrianfsf/guider skills list --codex    # Codex / ChatGPT
```

## Keeping the CLI up to date

The CLI checks npm for a newer version at most once a day and, when one exists,
prints a nudge on its next run:

```
Update available: 1.2.0 → 1.3.0
Run npm i -g @adrianfsf/guider@1.3.0 to update the CLI.
```

The check is best-effort and never blocks a command (it reads from a local
cache and refreshes in the background with a short timeout). To update:

```bash
npm i -g @adrianfsf/guider@latest   # if installed globally
# with npx, the next `npx @adrianfsf/guider@latest ...` fetches the new version
```

Silence the check with `NO_UPDATE_NOTIFIER=1` (it's also off automatically when
`CI` is set).

## Tokens & rate limits

Public installs are anonymous and don't need a token. The GitHub API rate-limits
anonymous requests, so if you hit the limit — or you're installing from a private
fork — pass a token:

```bash
npx @adrianfsf/guider skills install guider --token ghp_xxx
# or export it (also accepts $GH_TOKEN)
export GITHUB_TOKEN=ghp_xxx
```

## Safety

The installer downloads the release asset through the GitHub API, refuses any
archive whose entries would extract outside the target directory (zip-slip
protection), and — when `--sha256` is supplied — aborts on a checksum mismatch.
