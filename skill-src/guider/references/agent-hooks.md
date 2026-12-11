# Agent hooks

Docs tell the agent the rules; git hooks catch a violation at commit time, after
the work is done. Agent hooks sit in between: the agent's harness runs them at
fixed points of the session, so a rule is enforced *while* the agent works — the
same "machines enforce it" stance as `quality-gates.md`, one step earlier.

Claude Code and Codex use the same model: JSON on stdin, exit code 2 plus stderr
to block or send feedback, stdout from `SessionStart` added to the context. So
one set of scripts serves both.

## The hooks

| Script | Event | What it does | Blocks? |
|---|---|---|---|
| `session-start.mjs` | `SessionStart` | Prints the `## Hard rules` section of `AGENTS.md`, the one-line code-graph summary (`code-graph.md`), and the machine's resource budget: memory, CPUs, the resource rules and the services already running in the project (`machine-resources.md`) | No |
| `pre-tool-guard.mjs` | `PreToolUse` | Refuses writes to secret files (`.env*` except `.env.example`, keys, certs); refuses adding a package when that package manager has no release quarantine configured (`supply-chain.md`); refuses a second copy of a dev server or watcher already running in the same directory, and adds memory advice when the machine is low (`machine-resources.md`) | Yes (unless in warn mode); memory advice never blocks |
| `post-edit.mjs` | `PostToolUse` on edits | Runs the per-file lint command and, for Markdown, `check-docs.mjs`; failures go back to the agent to fix now. Refreshes the code graph. Warns on security sinks in the written text (`security.md`), and on flaky negative substring checks in test files (`quality-gates.md` §5) | Lint/docs failures only |

All are dependency-free Node (≥ 18), local-only (no network), and **fail open**:
an internal error lets the tool call through rather than wedging the session.
The security warning is advisory because a regex can't tell a sanitized value
from a raw one; the audit and review decide.

## Install (by `/guider init`)

1. Copy `assets/hooks/` to `scripts/guider-hooks/` (beside `check-docs.mjs` and
   `graph.mjs`, which the hooks call when present).
2. **Claude Code** — merge `assets/templates/claude-settings.json.tmpl` into
   `.claude/settings.json` (shared with the team; `settings.local.json` is for
   personal overrides). Merge into existing `hooks` arrays — never replace them —
   and show the diff.
3. **Codex** — write `assets/templates/codex-hooks.json.tmpl` to
   `.codex/hooks.json`. Codex runs project hooks only after the user trusts them
   (`/hooks`); say so. Its commands use paths relative to the project root.
4. Optional `.guider-hooks.json` at the project root:

```json
{
  "lint": "npx eslint --no-warn-ignored {file}",
  "lintTimeoutSeconds": 20,
  "scriptsDir": "scripts",
  "secretFiles": true,
  "quarantine": true,
  "duplicateServices": true,
  "resourceAdvice": true,
  "lowMemoryMb": 2048,
  "securityWarnings": true,
  "testWarnings": true,
  "mode": "enforce",
  "lintMode": "enforce"
}
```

`lint` is the project's fastest per-file check (`{file}` is replaced, quoted):
`npx eslint {file}`, `npx biome check {file}`, `ruff check {file}`. Keep it
under a few seconds — it runs after every edit. A lint that times out is
skipped, not reported as a failure, and the whole hook stays inside a 25-second
budget. Leave type-checking and tests to
the git hooks and CI. Each guard can be switched off with `false`.

`resourceAdvice: false` drops the resource budget from session start and the
low-memory advice. `lowMemoryMb` is the available memory below which a heavy
command gets that advice; leave it out for the default (15% of the machine,
between 1.5 and 4 GB).

## Warn mode (gradual adoption)

A blocking guard dropped into an existing repo stops work on day one. Start it
in warn mode instead: set `"mode": "warn"`, or set one guard (`secretFiles`,
`quarantine`, `duplicateServices`) to `"warn"`. `lintMode: "warn"` does the same for the lint and
docs gate. A guard set to `"enforce"` blocks even under a global warn mode.

In warn mode the guard still runs. The agent gets "would block …" as context,
the tool call goes through, and one line goes to `.guider/hook-warnings.log`
(time, event, guard, reason). Read that log after a week or two. Fix the causes
— add the quarantine config, tune the lint — then flip guards to `"enforce"`
one by one. Warn is a ramp, not an end state: secret files and unquarantined
installs belong in enforce.

The project keeps its own copy of the scripts. `guider skills update`, run from
the project root, refreshes `scripts/guider-hooks/` from the new release and
leaves `.guider-hooks.json` and the settings files alone.

## Cost

Each hook is one short Node process: tens of milliseconds, plus the lint
command. `session-start` adds the hard rules (capped at 3,000 characters) and
the resource budget (three lines, plus one `docker ps` capped at 1.5 seconds)
once per session. The pre-tool guard lists processes only when the command
mentions a dev server, watcher, test run or build. Matchers keep the edit hooks off unrelated tool calls in Claude
Code; Codex hooks run on every tool call, and the scripts exit at once when
there's nothing to check.

## Turning them off

Remove the entries from `.claude/settings.json` / `.codex/hooks.json`, or set
the guard to `false` in `.guider-hooks.json` (prefer `"warn"`, which keeps the
signal). Claude Code also has
`disableAllHooks` for a session. A guard that blocks legitimate work is a bug in
the guard — fix the pattern rather than training people to disable it.
