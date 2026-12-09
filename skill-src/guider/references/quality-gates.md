# Quality gates

Gates exist so that "the right thing" is the path of least resistance. A
convention only a human enforces is a convention that erodes; a convention a
machine enforces is permanent. Layer the gates so the cheap, fast checks run
first and often, and the slow, thorough ones guard the merge.

The principle: **fail fast and locally, fail thoroughly in CI.**

```
edit ──▶ format-on-save ──▶ pre-commit ──▶ pre-push ──▶ CI (PR) ──▶ CI (merge)
         (instant)          (seconds)      (fast tests)  (lint+type+   (full tests
                                                          fast tests)   + secret scan)
```

Scaffold only what's missing. Edit existing configs in place with a visible
diff. Never install dependencies or execute hooks during `/guider init` —
propose the commands and let the user run them.

## 1. Formatter + linter

One formatter, run on save and in a pre-commit hook, ends all whitespace and
line-length debate. The linter catches the real bugs (unused vars, shadowing,
floating promises, the project's custom rules).

- **TypeScript/JS** — Biome (formatter+linter in one) or ESLint + Prettier.
  Enforce the project's line length here.
- **Python** — Ruff (formatter+linter) or Black + Ruff/Flake8.
- **Go** — `gofmt`/`gofumpt` + `golangci-lint`. **Rust** — `rustfmt` + Clippy.

Where the conventions in `conventions.md` are mechanically checkable, prefer a
lint rule over a written guideline — a rule that fails the build beats a
sentence nobody re-reads. Custom rules worth adding when supported: ban string
literals where a domain enum exists, ban direct ORM access outside the
repository layer, enforce the naming rules.

## 2. Pre-commit hooks

Fast, local, blocking. Two common harnesses:

- **`pre-commit`** (the framework) — language-agnostic, one
  `.pre-commit-config.yaml`. Good for polyglot/Python repos.
- **Husky + lint-staged** — runs the formatter/linter on staged files only.
  Idiomatic for Node repos.

A commit should be blocked by: formatter, linter, and a **secret scan** (below).
Keep it under a few seconds — type-checking and tests belong in pre-push/CI, not
pre-commit, or the hook gets bypassed.

**Docs budgets (optional).** When the user opted in at `init`, add the copied
`check-docs.mjs` (`assets/check-docs.mjs`, Node ≥ 18, no dependencies): run it
on staged `*.md` files (`node scripts/check-docs.mjs <files>` from lint-staged
or a `pre-commit` local hook). It fails on a doc over budget or a line over the
agreed length, and only warns on history phrases and line-number pointers;
budgets live in an optional `.guider-docs.json` at the repo root
(`docs-standard.md` §7). Markdown is often in `.prettierignore`, so this is the
only gate that keeps the docs an agent reads on every task from growing
unchecked.

## 3. Secret-leak hook

A leaked credential in history is expensive to undo and sometimes impossible to
fully revoke. Scan **before** the secret ever lands in a commit.

- **gitleaks** or **trufflehog**, wired as a pre-commit hook *and* a CI job
  (local catches most; CI catches what was committed with `--no-verify`).
- Add an allowlist config for legitimate false positives (sample keys in tests,
  fixtures) so the gate stays trusted rather than muted wholesale.
- Pair with prevention: a committed `.env.example` (no real values), `.env` in
  `.gitignore`, and secrets sourced from a manager/CI secret store — never from
  the repo.

## 4. CI gates

CI is the gate humans can't bypass. Split it by cost:

**On every pull request (must pass to merge):**
- formatter check (no diff) + linter
- type-check
- **fast** test suite (see `references` to `data-integrity.md` and below)
- secret scan
- **OpenAPI drift check** (if the project exposes an HTTP API) — regenerate the
  spec and fail on any diff from the committed copy, so docs can't drift from
  code. See `api-docs.md`.
- build

**On merge to the main branch (and nightly):**
- **full** test suite (e2e, slow integration)
- security/dependency audit and advisory checks
- (if applicable) a frontend tooling gate, e.g. `npx impeccable detect` (§6)

Make the gates **required** branch-protection checks, not optional. A gate that
doesn't block is documentation.

## 5. Fast vs. full tests

The split keeps the inner loop quick without giving up coverage.

- **Fast** — unit tests + quick integration, no network, no real DB (or an
  in-memory/transactional one). Runs in seconds, on pre-push and every PR. This
  is the suite developers actually run while working.
- **Full** — end-to-end and slow integration against real services. Runs in CI
  on merge and nightly.

Expose them as two obvious commands (e.g. `test:fast` / `test:full`, or
markers/tags the runner selects). `init` records the project's exact commands.
Tie tests to the Karpathy "goal-driven execution" principle: turn a task into a
failing test, then make it pass — the test is the success criterion.

**Deterministic tests.** A test that fails only on some runs blocks CI as
surely as a real bug, and teaches the team to re-run instead of read.

- Fix what varies: seed the random generator, freeze the clock, and build
  fixtures with fixed IDs instead of `randomUUID()`/`faker` where the value
  shows up in an assertion.
- Never assert that free text does **not** contain a short number or hex
  string. A random UUID, hash or timestamp in that text contains `300` or
  `d3` sooner or later (a UUID ending `…d3002d9c` fails
  `not.toContain("300")`). Assert the structured field instead, strip IDs
  from the text first, or match with word boundaries (`/\b300\b/`).
- A flaky test is a bug in the test: fix the cause. Don't add retries or
  skip it without a backlog entry.

The post-edit agent hook warns on the negative-substring form as it is written
(`agent-hooks.md`).

## 6. Frontend tooling

Engineering gates don't judge whether the UI uses current platform practice or
looks generated. For that, Guider recommends specialist agent tooling from a
menu — Modern Web Guidance, Impeccable, frontend-design, and others — instead of
inventing rules. The menu, install commands and which tools have a CI gate live
in `frontend-tooling.md`.
