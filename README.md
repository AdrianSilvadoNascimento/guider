<div align="center">

<img src="docs/assets/hero.gif" alt="guider — easy to do the right thing, hard to do the wrong one. Works with Claude and Codex / ChatGPT." width="100%" />

[![npm](https://img.shields.io/npm/v/@adrianfsf/guider?color=7c9cff&label=npm)](https://www.npmjs.com/package/@adrianfsf/guider)
[![CI](https://github.com/AdrianSilvadoNascimento/guider/actions/workflows/ci.yml/badge.svg)](https://github.com/AdrianSilvadoNascimento/guider/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-36d6a6)](LICENSE)
![Agents](https://img.shields.io/badge/agents-Claude%20%7C%20Codex%20%2F%20ChatGPT-d97757)

**One skill that writes your engineering standards down, wires machines to enforce them,<br/>and holds the line on every change your coding agent makes.**

</div>

---

## Install or update in one line

> [!IMPORTANT]
> `@latest` makes `npx` check npm instead of reusing an old cached CLI.
> `--allow-fresh` takes the newest release now instead of waiting out the 7-day
> [release quarantine](docs/installation.md#release-quarantine).

```bash
npx @adrianfsf/guider@latest skills install guider <agent> <location> --allow-fresh
```

Pick one flag from each group:

| Group | Flag | Installs to |
|---|---|---|
| `<agent>` | `--claude` | Claude Code |
| | `--codex` | Codex / ChatGPT |
| `<location>` | `--project` | This repository only (`./.claude/skills` or `./.agents/skills`) |
| | `--global` | Every project on this machine (`~/.claude/skills/user` or `~/.codex/skills`) |

Copy-paste examples:

```bash
# Claude Code, this project only
npx @adrianfsf/guider@latest skills install guider --claude --project --allow-fresh

# Claude Code, all projects
npx @adrianfsf/guider@latest skills install guider --claude --global --allow-fresh

# Codex / ChatGPT, this project only
npx @adrianfsf/guider@latest skills install guider --codex --project --allow-fresh
```

Leave out the flags and the CLI asks which agent and where. No token is needed.

To update later, run this from the project root:

```bash
npx @adrianfsf/guider@latest skills update guider
```

It updates every copy it finds (Claude and Codex, global and this project) and
refreshes the project's agent hooks. If a newer release is still in quarantine,
it prints the version and the date it clears.

The quarantine follows your project: the window `/guider init` set for your
package manager (e.g. `min-release-age=1` in `.npmrc`) applies to guider too.
Otherwise it's 7 days. To skip it on purpose, pass `--allow-fresh` for one run,
or set `GUIDER_ALLOW_FRESH=1` in your shell for every run. A repo file can
shorten the window, never turn it off. Details in
[release quarantine](docs/installation.md#release-quarantine).

<div align="center">
<img src="docs/assets/install.gif" alt="Terminal demo: install guider v2.1.0 into the project, run /guider init, then skills update refreshes every copy and the agent hooks." width="820" />
</div>

Then, inside your agent, onboard the project:

```text
/guider init
```

---

## What you get

Guider makes a codebase **easy to do the right thing in and hard to do the wrong
thing in.** The same `SKILL.md` works in Claude and Codex / ChatGPT, with no conversion.

| Command | What it does |
|---|---|
| **`/guider init`** | Studies the repo, interviews you about what it can't infer, writes the standards down and scaffolds the gates (linters, hooks, CI). |
| **`/guider audit`** | Read-only pass. Finds where the code contradicts its own standards and prints a risk-tagged report. |
| **`/guider fix`** | Applies the audit's findings: safe fixes automatically, risky ones after you confirm. |
| **`/guider spec`** | Generates or improves OpenAPI / Swagger docs from code and gates drift in CI. |

### New in v2

- **Agent hooks.** Rules are enforced *while the agent works* in Claude Code and Codex, not only at review time.
  A warn-only mode reports and logs instead of blocking, for gradual adoption in an existing repo.
- **Security first.** IDOR, injection, sessions and races are always high severity and ship with a negative test.
- **Code graph.** Impact, cycle and layer analysis scope every audit and fix by blast radius.
- **Release quarantine.** New dependency, skill and plugin versions wait 7 days (or your project's window)
  before adoption.
- **Machine resources.** The agent sees the machine's memory at session start and is stopped from launching
  a second copy of a dev server or watcher that is already running. No more frozen WSL2 or laptop.

### The docs it maintains

- **`AGENTS.md`** is the single source of truth, readable by any agent.
- **`CLAUDE.md`** is a thin entry point that imports `AGENTS.md`, so rules are never duplicated.
- **`ARCHITECTURE.md`**, **`APPLICATION.md`** and **`docs/README.md`** hold the detail, one topic each.

Full details: [docs/skill.md](docs/skill.md).

---

## Documentation

| Guide | What's inside |
|---|---|
| [docs/installation.md](docs/installation.md) | All `install` / `update` / `list` flags, release quarantine, tokens, checksum verification |
| [docs/skill.md](docs/skill.md) | The `guider` skill: subcommands, enforced areas, generated docs |
| [docs/maintainers.md](docs/maintainers.md) | Releasing a skill version, publishing the CLI, adding a skill to the registry |
| [docs/development.md](docs/development.md) | Local setup, lint, test, build, regenerating the README animations |

## License

MIT — see [LICENSE](LICENSE).
