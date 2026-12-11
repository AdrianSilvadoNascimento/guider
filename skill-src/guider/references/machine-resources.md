# Machine resources — the agent shares the machine

An agent can start a dev server, a watcher or a test run in one tool call, and
nothing stops it from starting the next one while the first still runs. A few
sessions later the machine holds three copies of the same dev server, the
containers of two projects and a test run on every core, and it stops
responding. The developer loses the session and often the whole machine.

So Guider treats memory and CPU as a budget the agent spends on purpose. The
goal is not to forbid heavy work. It is to do the same work with fewer things
running at once.

## The rules

- **Know the budget before heavy work.** The session-start hook prints total and
  available memory and the CPU count. Without the hook, read them once
  (`free -m` and `nproc` on Linux, `vm_stat` and `sysctl -n hw.ncpu` on macOS)
  before starting a build, a test suite or a dev server.
- **Start only what the task needs.** One app, not the whole monorepo:
  `turbo dev --filter=<app>`, or the app's own dev script. Name the compose
  services the task uses (`docker compose up -d db`) instead of bringing up
  every service. A task that only edits code and runs unit tests needs no dev
  server at all.
- **Reuse before you start.** Check what is already running and use it. Never
  start a second copy of a dev server or watcher because a port is busy: a busy
  port means the service is there.
- **One-shot over watch mode.** Run `vitest run`, `jest`, `tsc --noEmit` and let
  them exit. Watch mode is for a person at a terminal; an agent reads the
  result once and leaves the watcher running.
- **Cap parallelism.** Limit test workers (`--maxWorkers`, `pytest -n <N>`
  instead of `-n auto`) and task runners (`turbo --concurrency`). Run one heavy
  job at a time: a build and a test suite in parallel each assume they own the
  machine. Parallel subagents and worktrees multiply the cost, since each one
  installs, builds and tests on its own.
- **Stop what you started.** When the task is done, stop the dev servers,
  watchers and containers this session started (`docker compose stop`, or kill
  the background task). Never stop a process you did not start without asking:
  it may be the user's.
- **Running out of memory is a finding.** A test run or build that is killed
  for memory is not flaky. Lower the worker count or split the job, and record
  the limit that worked; don't retry it unchanged.

The worker cap the hooks suggest keeps 2 GB for the rest of the machine, allows
2 GB per worker and never exceeds half the CPUs. It is an upper bound for a
machine at that moment, not a target.

## Monorepos (Turborepo, Nx, workspaces)

A root `dev` script that runs `turbo dev` starts a watcher for every app and
package. That is the right default for a person who works on all of them and
the wrong one for a task in a single app.

- Give each app a scoped command and document it: `turbo dev --filter=web`, or
  a `dev:web` script.
- Filters follow dependencies (`--filter=web...` includes what `web` needs), so
  a scoped run still builds the shared packages.
- Set `--concurrency` for builds and tests on machines with little memory.

## Containers

- `docker compose up` with no service names starts everything in the file. Use
  profiles, or name the services, so a backend task does not start the frontend
  stack.
- Containers keep their memory after the session ends. `docker compose stop`
  frees it and keeps the data; `down -v` deletes volumes and needs the user's
  yes.
- Set `mem_limit` (or `deploy.resources.limits.memory`) on local services that
  grow without bound, such as search engines and databases with large caches.

## WSL2

WSL2 runs every distribution inside one virtual machine with a fixed memory
ceiling: by default half of the Windows host's memory. `/proc/meminfo` inside
the distribution shows that ceiling, not the host's memory. When the VM runs
out, the kernel kills processes or the distribution stops, taking every
terminal and agent session with it.

- Docker Desktop with the WSL2 backend runs in the same VM, so containers spend
  the same budget as the dev servers.
- The ceiling is set in `%UserProfile%\.wslconfig` on the Windows side, under
  `[wsl2]`: `memory=8GB`, `swap=4GB`, `processors=6`. Under `[experimental]`,
  `autoMemoryReclaim=gradual` reclaims cached memory slowly and automatically.
  A change applies after WSL restarts (`wsl --shutdown`).
- That file belongs to the user. The agent proposes the values and the reason;
  it never edits the file or runs `wsl --shutdown`, which ends every session in
  every distribution.
- Memory pressure on the Windows side is not visible from inside the VM. A
  healthy number in WSL does not mean the host is healthy.

## macOS

macOS compresses memory and swaps before it refuses an allocation, so the
machine slows down long before anything is killed. Activity Monitor's "free"
figure is misleading: most memory is in use as cache that can be reclaimed. The
hooks count free, inactive, speculative and purgeable pages from `vm_stat` as
available.

## What the hooks do

Details and config keys are in `agent-hooks.md`.

- **Session start** prints the machine's memory and CPUs, the rules above in
  one line, and the dev servers, watchers and containers already running in the
  project.
- **Before a shell command**, the `duplicateServices` guard blocks a second copy
  of a service that is already running in the same directory, and names the
  running process so the agent reuses it. This is the only part that blocks.
- **When memory is low**, a command that starts a service, a test run or a
  build gets the current numbers and a worker cap as advice. An unfiltered
  `turbo dev` at the monorepo root gets a note to start one app. Advice never
  blocks.

| Platform | Memory numbers | Running services and duplicate guard |
|---|---|---|
| Linux, WSL2 | `/proc/meminfo` (and the cgroup limit in a container) | Yes, from `/proc` |
| macOS | `vm_stat` | Yes, from `ps` and `lsof` |
| Windows (native) | Yes | No |

The guard recognizes package scripts named like a service (`dev`, `start`,
`serve`, `watch`, `preview`) and the common tools (turbo, next, vite, tsc
`--watch`, nodemon, webpack, jest and vitest in watch mode). It does not see
through `make dev`, a project's own shell script or `tmux`. With npm
workspaces, `npm run dev` and `npm run dev -w <app>` can look the same once
running, because npm hides its flags.

## What `/guider init` records

- In `AGENTS.md`: one hard rule, and in the commands line the scoped dev
  command (one app) and the command that stops the project's services.
- In `ARCHITECTURE.md` §Conventions, or the testing doc: the test worker cap
  the project uses, and which compose services each kind of task needs.
- Whether the agent hooks are installed, and the `duplicateServices` mode.

## What `/guider audit` checks

- A test runner with no worker cap in its config or scripts, in a repo large
  enough for it to matter (a monorepo, or more than a few hundred tests) —
  `safe` (adding config), severity `low`.
- A monorepo whose only documented dev command starts every app — `safe`
  (adding a scoped script and documenting it), `low`.
- No documented command to stop the project's local services — `safe`, `low`.
- A compose file that starts many services with no profiles and no memory
  limits — `risky` (changes how the team starts the stack), `low`.
- Scripts or docs that tell the reader to run tests in watch mode by default —
  `safe`, `low`.
