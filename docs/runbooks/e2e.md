# The e2e gate

> Run the Playwright end-to-end gate: the whole suite on one machine, or in shards.
> Use it before a merge; it is the slowest gate and it wants the machine to itself.

The gate is one command, run from the repository root:

```powershell
npm --prefix client run e2e
```

([AGENTS.md:79](../../AGENTS.md#L79)). It expands to `npm run story && npm run assets && vite build --mode e2e --outDir dist-e2e && playwright test -c e2e/playwright.config.ts`
([client/package.json:17](../../client/package.json#L17)): the story compiles, the assets are written, the client is built
with the dev mock into `client/dist-e2e/`, and Playwright runs the suite against that build.

The suite is the 19 tracked spec files under `client/e2e/` (`git ls-files 'client/e2e/*.spec.ts'`, 19 paths) and 117
test names; the recorded run counted `  117 passed (10.7m)`.

[local-dev.md](local-dev.md) stays the short version: how to run the suite once. This runbook says how the gate is run
as a gate - detached, under a budget, sharded - what it measured, and what it does when it goes wrong. The feature map
links it at [FEATURE_MAP.md:163](../FEATURE_MAP.md#L163) and the README's runbook table links it too.

## Prerequisites

- Node.js 22.12 or later ([client/package.json:7](../../client/package.json#L7)).
- A Rust toolchain the workspace accepts: `rust-version = "1.94"` ([Cargo.toml:7](../../Cargo.toml#L7)).
- PostgreSQL 18 binaries. `PG_BIN` names the `bin` directory, `DEV_PG_PORT` the cluster's port and `DEV_PG_ROOT` its
  root, which must be an absolute path ([server/pgdev/src/cluster.rs:49](../../server/pgdev/src/cluster.rs#L49),
  [server/pgdev/src/cluster.rs:58-63](../../server/pgdev/src/cluster.rs#L58) and
  [server/pgdev/src/cluster.rs:66-68](../../server/pgdev/src/cluster.rs#L66)). On this machine they are set at the user level: `C:/Program Files/PostgreSQL/18/bin`,
  `DEV_PG_PORT=5487`, `DEV_PG_ROOT=C:/tmp/novel-orch/pg` ([AGENTS.md:82-85](../../AGENTS.md#L82)).
  `server-dev` brings the cluster up on demand and recreates the database `tgn_dev_<port>` empty on every launch
  ([server/dev/src/main.rs:97-108](../../server/dev/src/main.rs#L97)).
- The Playwright browser, once per machine - `npm ci` does not download it, and the suite runs Chromium
  ([client/e2e/playwright.config.ts:74](../../client/e2e/playwright.config.ts#L74)):

  ```powershell
  Push-Location client; npx playwright install chromium; Pop-Location
  ```

  ([local-dev.md:142](local-dev.md#L142)).
- A warm Rust cache, or the patience for a cold one: the harness waits at most 600 s for its
  `cargo run -p server-dev --locked` ([client/e2e/playwright.config.ts:84](../../client/e2e/playwright.config.ts#L84)
  and [client/e2e/playwright.config.ts:90](../../client/e2e/playwright.config.ts#L90)).
- Two free ports: `DEV_API_PORT` (default 8787) and `DEV_WEB_PORT` (default 4173)
  ([client/e2e/playwright.config.ts:26-27](../../client/e2e/playwright.config.ts#L26)). A port that already answers fails
  the run before any test ([client/e2e/playwright.config.ts:3-4](../../client/e2e/playwright.config.ts#L3)).

## The single run

The foreground form is the gate command above. The gate form runs it detached, under a budget, in its own console -
a gate that can run past about three minutes must not run in the foreground of the session that launched it, because a
reaped shell takes its children with it (`kit/README.md:9-13`, "Why"; the tree's own rule for long gates:
[AGENTS.md:163-165](../../AGENTS.md#L163)).

The command line this runbook prescribes; the archived 2026-12-04 `e2e/cmd.txt` predates the root re-point and still names the old root:

```
set "PATH=C:\Program Files\nodejs;%PATH%" && set "PG_BIN=C:\Program Files\PostgreSQL\18\bin" && set "DEV_PG_PORT=5487" && set "DEV_PG_ROOT=C:\tmp\novel-orch\pg" && cd /d C:\projects\novel && npm --prefix client run e2e
```

Machine-bound: this line names this machine's checkout, its Node and its PostgreSQL - see "Another checkout, another
machine" before you run it anywhere else.

It holds double quotes, so it goes through a file and not through `-Cmd` (`kit/README.md:30`). Write it to a file -
one line, no `@echo off` - and launch the gate with it, from any directory:

```powershell
& 'C:/tmp/novel-orch/kit/launch.ps1' -Out 'C:/tmp/novel-orch/e2e' -CmdFile '<the file holding that one line>' -BudgetSec 3600 -Label e2e-fast
```

The launch returns immediately and writes into `-Out`: `PID`, `owner.txt`, `cmd.txt`, `log`, `tick`, `gate.cmd`,
and - when the gate ends - `exit_code` and either `DONE` or `KILLED` (`kit/README.md:37-49`). `tick` is the
heartbeat: the gate's PID and how much of its budget is left (`kit/README.md:45`).

Wait for it in bounded slices and read the verdict, not the wait's exit code (`kit/README.md:64-72`):

```powershell
& 'C:/tmp/novel-orch/kit/wait.ps1' -Out 'C:/tmp/novel-orch/e2e' -SliceSec 60
```

Exit 0 from the wait means the gate FINISHED, which is not "passed": the gate's own verdict is `exit_code` and the
`VERDICT` line of `log` (`kit/README.md:51-52` and `kit/README.md:70-72`). The budget the kit's table gives the e2e
gate is 3600 s (`kit/README.md:118`); the lane checkpoint asks for 14400 s for the next full run
(`RESUME.md`, section "Next, in order"), because the gate is the only gate that needs the whole machine
(`RULINGS.md`, RULING 23), and it must not share the machine with other heavy work (`RULINGS.md`, RULING 18).

The measured result of the recorded single run: 11 min 0 s of gate time, `  117 passed (10.7m)` of suite time,
`exit_code` 0 (see "Measured numbers").

## The sharded run

Four shards run the same 19 spec files in parallel, each with its own server-dev, its own preview, its own database and
its own PostgreSQL cluster. The command line to run it on this machine; the archived 2026-12-04 `e2e-shards-gate/cmd.txt` predates the root re-point:

```
powershell -NoProfile -ExecutionPolicy Bypass -File C:\tmp\novel-orch\kit\shards.ps1 -Out C:\tmp\novel-orch\e2e-shards -Shards 4 -BudgetSec 3600
```

Machine-bound: this line names this machine's checkout, the kit's own path and its shard ports - see "Another
checkout, another machine" before you run it anywhere else.

It is a gate of its own, so it is launched through `launch.ps1` like any other (`kit/README.md:90-92`):

```powershell
& 'C:/tmp/novel-orch/kit/launch.ps1' -Out 'C:/tmp/novel-orch/e2e-shards-gate' -CmdFile '<the file holding that one line>' -BudgetSec 3600 -Label e2e-shards
```

Two output directories, on purpose: the gate's `-Out` holds the gate's own state (`log`, `exit_code`, `DONE`, the
archived `log-*`), and the shards' `-Out` - the one the command line above names - holds `shard-N.log`,
`shard-N.cmd` and `shard-N-results/` for each shard.

| Shard | Spec files | Estimate | API port | Web port | Cluster port | Cluster root | Passed |
|---|---|---|---|---|---|---|---|
| 0 | `mechanics.spec.ts`, `overlays.spec.ts`, `lazy-recovery-sticky.spec.ts` | 175 s | 8800 | 4200 | 5490 | `C:/tmp/novel-orch/pg-shard0` | 23 |
| 1 | `shots.spec.ts`, `perf.spec.ts`, `purchase.spec.ts`, `meta.spec.ts`, `social.spec.ts` | 170 s | 8801 | 4201 | 5491 | `C:/tmp/novel-orch/pg-shard1` | 35 |
| 2 | `build-skew.spec.ts`, `layout.spec.ts`, `memory.spec.ts`, `stories.spec.ts`, `scene-env.spec.ts`, `boot.spec.ts` | 175 s | 8802 | 4202 | 5492 | `C:/tmp/novel-orch/pg-shard2` | 29 |
| 3 | `animation.spec.ts`, `puzzles.spec.ts`, `lazy-recovery.spec.ts`, `smoke.spec.ts`, `handover.spec.ts` | 170 s | 8803 | 4203 | 5493 | `C:/tmp/novel-orch/pg-shard3` | 30 |

The four rows are the four `=== shard N (est Xs): ...` lines of the recorded gate log; the ports are the four
`=== shard N started, pid ..., api ..., web ...` lines and what each `shard-N.cmd` sets (`DEV_PG_PORT`); the roots are this
machine's (the archived shards predate the root re-point); the passed counts are the four shard logs' summary lines (23 + 35 + 29 + 30 = 117).

**Every shard needs its own PostgreSQL cluster** (`RULINGS.md`, RULING 16). `server-dev` brings the cluster its
environment names up on demand and recreates its own database empty on every launch
([server/dev/src/main.rs:103-107](../../server/dev/src/main.rs#L103),
[server/dev/src/lib.rs:66-70](../../server/dev/src/lib.rs#L66), whose `DROP ... WITH (FORCE)` ends a previous
instance's connections on that one database); no `server-dev` path stops a cluster - `DevCluster::down` is reachable
only from `pgdev down` and `pgdev reset` ([server/pgdev/src/main.rs:43](../../server/pgdev/src/main.rs#L43),
[server/pgdev/src/cluster.rs:213](../../server/pgdev/src/cluster.rs#L213) and
[server/pgdev/src/cluster.rs:234](../../server/pgdev/src/cluster.rs#L234)) - and the postmaster outlives the process
that started it ([server/pgdev/src/cluster.rs:679-681](../../server/pgdev/src/cluster.rs#L679)). The mechanism
behind a shared cluster is not established; what is recorded is the rule and the loss: "An existing connection was
forcibly closed by the remote host" and then "pool timed out" (`kit/README.md:98-102`), 20 lost tests before the
clusters were split (the run itself is failure mode 2). Each `shard-N.cmd` sets its own `DEV_PG_PORT` and
`DEV_PG_ROOT`.

Two budgets, both 3600 s, and they are not the same budget: the kit's table gives the e2e gate 3600 s
(`kit/README.md:118`), and the `-BudgetSec 3600` on the command line is `shards.ps1`'s own budget, which covers all
four shards together (`kit/shards.ps1:108-109`).

The bundle is built once, for all the shards: `shards.ps1` runs `npm run story`, `npm run assets` and
`vite build --mode e2e --outDir dist-e2e` itself (`kit/shards.ps1:33-39`), and each shard then runs only
`npx.cmd playwright test -c e2e/playwright.config.ts ...` (`kit/shards.ps1:93`). A `shard-N.cmd` copied out of the
shards' directory and run by hand needs `client/dist-e2e/` to exist already.

The measured result of the recorded sharded run: 3 min 30 s of gate time and the folded verdict
`VERDICT shards=4 passed=117 failed=0 skipped=0 exit=0,0,0,0` (see "Measured numbers").

## Measured numbers

Every number below is taken from the recorded run it names, never from memory. The table names the record, the line the
number comes from, and the tree the run was on.

Two trees, because the single run finished before the commit that carried its change existed: the single run
(09:24:45 - 09:35:45) ran on the working tree that became `9fdba28`, merged as `c38e05a` at 09:38:32 - the reflog of
the main checkout carries the merge at 09:38:32, after the run - while the sharded run (09:56:57) and the red sharded
run (09:41:33) both ran on `c38e05a`. The single run's speed shows the fast-walk change was in the working tree; no
record of that run names a commit, so the run is pinned to its timestamps and its log.

A third run, on a third tree, confirms the sharded timing: the run of 10:23:41 - 10:26:57 (3 min 16 s) ended with
the same folded verdict, on the working tree that became `745a2e4` (the main checkout's reflog: that commit was created
at 10:27:57, after the run).

| Number | Value | Record | The line it comes from | Tree |
|---|---|---|---|---|
| Single-run gate time | 11 min 0 s | `C:/tmp/novel-orch/e2e/log` | `=== gate started 2026-12-04T09:24:45 ===` and `=== gate finished 2026-12-04T09:35:45 exit=0 ===` | the tree that became `9fdba28` / `c38e05a` |
| Single-run suite time | 10.7 min | `C:/tmp/novel-orch/e2e/log` | `  117 passed (10.7m)` | the same |
| Tests passed | 117 | `C:/tmp/novel-orch/e2e/log` | `  117 passed (10.7m)` | the same |
| Single-run exit code | 0 | `C:/tmp/novel-orch/e2e/exit_code` | `0` | the same |
| Single-run owner | `blues / e2e-fast / 2026-12-04T09:24:44` | `C:/tmp/novel-orch/e2e/owner.txt` | the whole line, decoded: the file is 43 bytes - the UTF-8 BOM `ef bb bf`, this text and the closing `0d 0a` | the same |
| Sharded gate time | 3 min 30 s | `C:/tmp/novel-orch/e2e-shards-gate/log-20261204-102340` | `=== gate started 2026-12-04T09:56:57 ===` and `=== gate finished 2026-12-04T10:00:27 exit=0 ===` | `c38e05a` |
| Sharded verdict | `shards=4 passed=117 failed=0 skipped=0 exit=0,0,0,0` | `C:/tmp/novel-orch/e2e-shards-gate/log-20261204-102340` | the `VERDICT` line | `c38e05a` |
| Shard estimates | 175 s, 170 s, 175 s, 170 s | `C:/tmp/novel-orch/e2e-shards-gate/log-20261204-102340` | the four `=== shard N (est Xs): ...` lines | `c38e05a` |
| Shard ports | api 8800..8803, web 4200..4203 | `C:/tmp/novel-orch/e2e-shards-gate/log-20261204-102340` | the four `=== shard N started, pid ..., api ..., web ...` lines | `c38e05a` |
| Per-shard passed | 23, 35, 29, 30 (117 in all) | `C:/tmp/novel-orch/e2e-shards/shard-0.log` .. `shard-3.log` | `  23 passed`, `  35 passed`, `  29 passed`, `  30 passed` | the newest run (10:23:41), on the tree that became `745a2e4`; the same split on `c38e05a` (09:56:57) |
| Shards and budget | `-Shards 4`, `-BudgetSec 3600` | `C:/tmp/novel-orch/e2e-shards-gate/cmd.txt` | the one line | `c38e05a` |
| Red sharded run | `shards=4 passed=97 failed=20 skipped=0 exit=0,1,1,1`, gate `exit=1` | `C:/tmp/novel-orch/e2e-shards-gate/log-20261204-095045` | the `VERDICT` line and the `=== gate finished ... exit=1 ===` line | `c38e05a` |
| Killed run's remnant | 45 bytes, one line | `C:/tmp/novel-orch/e2e/log-20261204-092444` | `=== gate started 2026-12-04T09:09:41 ===` | not recorded: the run predates the commit |

The kit writes its records with a UTF-8 BOM: `owner.txt` (43 bytes), the single run's `log` and the killed run's
remnant (45 bytes) start with `ef bb bf`, so the table quotes decoded lines and a byte-exact comparison has to skip
the mark.

The sharded run's record is an archived copy: a later launch into `C:/tmp/novel-orch/e2e-shards-gate/` replaced
the `log` of that run and archived it under the new launch's timestamp (failure mode 6), so the frozen copy
`log-20261204-102340` carries the run of 09:56:57. The shard logs are rewritten by every sharded run, so the per-shard
counts are read from the newest ones; they are a property of the tree - the run of 09:56:57 and the run of 10:23:41
both ended 23 / 35 / 29 / 30.

The two wall times are derived, not quoted: 09:24:45 to 09:35:45 is 11 min 0 s, and 09:56:57 to 10:00:27 is 3 min 30 s.
The port ranges are the four `api` and the four `web` values of the four "shard N started" lines.

The shard estimates check out against the kit's cost table: `C:/tmp/novel-orch/kit/shard-costs.txt` holds 19 entries in
22 lines (3 comment lines and one `file=seconds` line per spec file). 150+15+10 = 175, 75+40+25+20+10 = 170,
65+50+25+15+10+10 = 175, 55+55+35+15+10 = 170. A file with no line in that table counts as a minute
(`kit/README.md:104-105`).

History, not a current number: before the harness stopped waiting the typewriter out, the first 28 tests took 8 min 16 s
(`RESUME.md`, section "E2E SLOWNESS ANALYSIS") and the whole suite was about 35 minutes
(`RESUME.md`, section "FINAL VERDICTS"). The change that made it fast was to
complete a revealing line with one tap instead of waiting it out
([client/e2e/helpers.ts:315-318](../../client/e2e/helpers.ts#L315),
[client/src/ui/DialogueBox.svelte:87-93](../../client/src/ui/DialogueBox.svelte#L87)); the typewriter runs at 45
graphemes a second ([client/src/ui/typewriter.ts:10](../../client/src/ui/typewriter.ts#L10)).

## Failure modes

1. **A killed gate loses its log unless the kit streams it.** The runner used to capture the output in memory and write
   it at the end, so a gate killed from outside left no log at all; the runner now redirects the child's output into
   `log` as it runs (`kit/README.md:58-62`). The evidence is on disk: the killed run's remnant
   `C:/tmp/novel-orch/e2e/log-20261204-092444` is 45 bytes and holds nothing but
   `=== gate started 2026-12-04T09:09:41 ===`. The loss is a numbered ruling: `RULINGS.md`, RULING 17 - a gate killed
   from outside "left no log at all, which is how the run of 09:15 was lost".
2. **The shards must not share a cluster.** The recorded red sharded run is
   `C:/tmp/novel-orch/e2e-shards-gate/log-20261204-095045`: `VERDICT shards=4 passed=97 failed=20 skipped=0
   exit=0,1,1,1`, the gate finished `exit=1`, and 117 - 97 = 20 tests were lost. The error text behind those counts
   survives only in the kit's README ("An existing connection was forcibly closed by the remote host", then "pool timed
   out", `kit/README.md:100-102`): the red run's own shard logs are gone, because `shards.ps1` deletes every
   `shard-*.log` at the start of a run (`kit/shards.ps1:24-28`) and the green rerun overwrote them.
3. **The gate must not share the machine with other heavy work.** The 09:15 run lost the layout spec while
   `npm run check` and vitest ran on the same machine; it passed in the next run (15.9 s). The e2e gate is the only
   gate that needs the whole machine (`RULINGS.md`, RULING 23); the not-sharing rule behind it is `RULINGS.md`,
   RULING 18, and the kit's own rule is "One gate at a time, detached, under a time budget, with a verdict you
   can read from a log" (`kit/README.md:3`).
4. **A sharded run that dies before "shard 0 started" is a kit-script bug, not a tree bug.**
   `C:/tmp/novel-orch/e2e-shards-gate/log-20261204-093951`: `Join-Path : Cannot bind argument to parameter 'Path'
   because it is an empty string.` - the parameter default was evaluated while `$PSScriptRoot` was still empty. The
   cost table is resolved in the body now (`kit/shards.ps1:22-23`).
   `C:/tmp/novel-orch/e2e-shards-gate/log-20261204-094132`: 19 times
   `Method invocation failed because [System.String] does not contain a method named 'ContainsKey'` - PowerShell does
   not tell `$costs` from `$Costs`, so the parameter holding the cost table's path was also the hashtable. The weights
   live in their own variable now (`kit/shards.ps1:45`).
5. **The folded count can be stale.** `C:/tmp/novel-orch/e2e-shards-gate/log-20261204-095656`: all four shards exited
   0, but the fold still reported `passed=117 failed=20` and the gate exited 1. The cause was a shard log that still
   held the previous run's summary line; the shard logs are truncated at the start of a run now
   (`kit/shards.ps1:24-28` and `RESUME.md`, section "E2E GATE: SPEED WORK"). Read the four per-shard exit codes and
   the four per-shard `N passed` lines before the folded `VERDICT`.
6. **The gate must not be started twice.** A second launch into the same output directory archives the previous run's
   `log` as `log-<timestamp>` and clears `DONE`, `KILLED`, `exit_code` and `tick` (`kit/launch.ps1:20-27`), so a
   running gate loses its verdict files. The timestamp in that archive name is the time of the NEW launch, not of the run
   it holds: `C:/tmp/novel-orch/e2e/log-20261204-092444` is the remnant of the run that started at 09:09:41 and was
   replaced at 09:24:44.

## What the tree does

- The harness starts two servers and reuses neither: `cargo run -p server-dev --locked` on `DEV_API_PORT`
  ([client/e2e/playwright.config.ts:81-101](../../client/e2e/playwright.config.ts#L81)) and `vite preview` on
  `DEV_WEB_PORT`, both with `reuseExistingServer: false`.
- Two projects, mapped by file: `chromium` runs every spec but `lazy-recovery-sticky.spec.ts`, `chromium-sticky`
  runs only that one ([client/e2e/playwright.config.ts:73-80](../../client/e2e/playwright.config.ts#L73)).
- The vacuous-green guards: `forbidOnly` and `retries: 0`
  ([client/e2e/playwright.config.ts:63-64](../../client/e2e/playwright.config.ts#L63)) and the reporter, which fails a
  run with a skipped test ([client/e2e/playwright.config.ts:67](../../client/e2e/playwright.config.ts#L67); the header
  comment at [client/e2e/playwright.config.ts:4](../../client/e2e/playwright.config.ts#L4) names it).
- The dev server's database is `tgn_dev_<port>`, recreated empty on every launch
  ([server/dev/src/main.rs:97-108](../../server/dev/src/main.rs#L97)), and the cluster it uses is the one
  `DEV_PG_PORT`, `DEV_PG_ROOT` and `PG_BIN` name
  ([server/pgdev/src/cluster.rs:49](../../server/pgdev/src/cluster.rs#L49)).
- `server-dev` listens on `DEV_API_PORT`, default 8787
  ([server/dev/src/main.rs:19-20](../../server/dev/src/main.rs#L19),
  [server/dev/src/main.rs:82-95](../../server/dev/src/main.rs#L82)).

## Another checkout, another machine

The recorded commands are machine-bound: they name `C:\projects\novel`, `C:\Program Files\nodejs` and
`C:\Program Files\PostgreSQL\18\bin`, and the kit's `shards.ps1` defaults `-Repo` to `C:\projects\novel`
(`kit/shards.ps1:8`). Copied as they are, they run another tree's tests - or no tree at all. The knobs:

| Knob | What it sets | Recorded value |
|---|---|---|
| `launch.ps1 -Out` | the gate's output directory | `C:/tmp/novel-orch/e2e` |
| `launch.ps1 -CmdFile` | a file whose first line is the command; use it when the line has a double quote (`kit/README.md:30`) | the file holding the recorded one-liner |
| `launch.ps1 -BudgetSec` | the gate's time budget in seconds (`kit/README.md:31`) | 3600 |
| `launch.ps1 -Label` | a short name written into `owner.txt` (`kit/README.md:32`) | `e2e-fast` |
| `shards.ps1 -Repo` | the checkout the shards run in (`kit/shards.ps1:8`) | `C:\projects\novel` |
| `shards.ps1 -PgPort` | the first shard's cluster port; shard *n* gets `-PgPort + n` (`kit/shards.ps1:10` and `kit/shards.ps1:90`) | 5490 |
| `shards.ps1 -PgRoot` | the cluster root; shard *n* gets `-PgRoot<n>` (`kit/shards.ps1:11` and `kit/shards.ps1:91`) | `C:\tmp\novel-orch\pg-shard` |
| `shards.ps1 -Out` | the shards' output directory | `C:/tmp/novel-orch/e2e-shards` |
| `shards.ps1 -Shards` | how many shards | 4 |
| `shards.ps1 -BudgetSec` | the budget for all shards together (`kit/shards.ps1:108-109`) | 3600 |
| `shards.ps1 -Costs` | the cost table the balancer weighs the spec files with (`kit/shards.ps1:9` and `kit/shards.ps1:22-23`) | the kit's own `shard-costs.txt` |

So: replace the checkout in the command line and pass `-Repo` to `shards.ps1`; replace `PG_BIN` and `DEV_PG_ROOT`
with the other machine's PostgreSQL 18 directory and cluster root; keep the ports apart from anything else on the
machine. The kit itself is written for this machine (Windows, PowerShell 5.1) and lives outside the repository; its
README is its contract (`kit/README.md:4`).

## Paths outside the repository

Every path below is outside the repository: it does not travel with a clone, it is not on HEAD, and it exists only on
this machine. Everywhere else in this runbook, a path under `C:/tmp/novel-orch/` means one of these, a citation
`kit/<file>:<line>` means that file at that line in the kit, a citation `RULINGS.md`, RULING <n> means numbered item
<n> of the rulings file listed below, and a citation `RESUME.md`, section "<name>" means the section of that name in
the checkpoint listed below. The rulings file is append-only ("Append; never renumber"), so a ruling number is
stable. The checkpoint is rewritten at every stop, so its line numbers move: it is cited by section name and never by
line. A citation is stale when its source no longer carries the fragment this runbook quotes from it - a section
that is gone, or one whose content changed - re-point it or state the fact plainly.

| Path | What it is |
|---|---|
| `C:/tmp/novel-orch/kit/` | the gate kit: `launch.ps1`, `wait.ps1`, `summary.ps1`, `shards.ps1`, `shard-costs.txt` and `README.md`, its contract |
| `C:/tmp/novel-orch/e2e/` | the recorded single run: `log`, `cmd.txt`, `gate.cmd`, `exit_code`, `owner.txt`, `DONE`, `tick` |
| `C:/tmp/novel-orch/e2e/log-20261204-092444` | the killed run's remnant |
| `C:/tmp/novel-orch/e2e-shards-gate/` | the recorded sharded gate: `log`, `cmd.txt`, `gate.cmd`, `exit_code`, `owner.txt`, and the archived `log-*` runs |
| `C:/tmp/novel-orch/e2e-shards/` | the shards' own output: `shard-N.log`, `shard-N.cmd`, `shard-N-results/` |
| `C:/tmp/novel-orch/RESUME.md` | the lane checkpoint the history lines come from |
| `C:/tmp/novel-orch/RULINGS.md` | the numbered rulings lanes cite by number; append-only, so a number is stable |

The kit is the only one of these that a reader needs to run a gate; the rest are the records the numbers come from.

## Verify this runbook against the tree

This lane changed documentation only: no `.ts`, `.svelte`, `.rs`, `.ink`, locale table or config file moved, so no
code gate applies to it. `npm --prefix client run check`, `run test`, `run story`, `run build`,
`cargo fmt --all --check`, `cargo clippy --workspace --all-targets --locked -- -D warnings`,
`cargo test --workspace --all-targets --no-fail-fast --locked` and `npm --prefix client run e2e` are not re-run for a
documentation change. The gate that applies is the documentation gate below: every command and every path this runbook
names must exist and be checkable, and every number must match the record it cites.

Run from the repository root. "Found" means what the last column says.

| # | Command | Found means |
|---|---|---|
| V1 | `git ls-files docs/runbooks/e2e.md` | the path is printed: the file exists and is tracked |
| V2 | `git ls-files docs/runbooks` | 7 paths: the 6 old runbooks and `docs/runbooks/e2e.md` |
| V3 | `git ls-files 'client/e2e/*.spec.ts'` | 19 paths, and the shard table above names exactly these 19 |
| V4 | `git ls-files` for each in-repo path this runbook names | every path printed |
| V5 | read `client/package.json:17` | the line, trimmed, is exactly `"e2e": "npm run story && npm run assets && vite build --mode e2e --outDir dist-e2e && playwright test -c e2e/playwright.config.ts"` (line 17 carries four leading spaces, so a byte comparison of the whole line is not this check) |
| V6 | `Select-String -Path client/package.json -Pattern '"(story|assets|e2e)":'` | 3 matches; the npm scripts this runbook names are `e2e`, `story`, `assets`, `check`, `test` and `build`, and every one of them is a script of `client/package.json` - a script that is not in that file fails the item |
| V7 | `Test-Path` for `C:/tmp/novel-orch/kit/{launch.ps1,wait.ps1,summary.ps1,shards.ps1,shard-costs.txt,README.md}` | all True |
| V8 | `Test-Path` for the recorded runs of "Paths outside the repository" | all True |
| V9 | each number of "Measured numbers" | a quoted number appears verbatim in the record the table names; a derived number is the subtraction of the two stamps that record carries |
| V10 | each `file:line` citation | the line of that file reads that way |
| V11 | every relative link of this runbook, resolved against `docs/runbooks/` with `..` normalised, plus the map's link at `docs/FEATURE_MAP.md:163` | every target exists |
| V12 | `git diff --stat c38e05a..HEAD` on the lane branch; `git diff --stat c38e05a..HEAD -- README.md docs/FEATURE_MAP.md docs/runbooks/e2e.md` on `main`; and, once the lane branch is gone, `$m = @(git log --first-parent --format=%H c38e05a..main); if ($m) { $t = $m[-1]; "target $t"; git diff --stat "c38e05a..$t" }` | exactly three files: `docs/runbooks/e2e.md` (new), `docs/FEATURE_MAP.md` (1 insertion, 1 deletion, at line 163), `README.md` (1 insertion) - unscoped proves the lane touched only these three paths, and it stays checkable after the merge because the third command's target is then the lane's merge commit, the commit on `main` whose first parent is `c38e05a` (the last line of that `git log`, which the command prints as `target <sha>`; before the merge the command prints nothing); scoped reads the same on `main`, where the unscoped diff against `main`'s `HEAD` also carries the files of the lanes merged after `c38e05a`, and it keeps reading the same while no later lane has edited the three paths - a lane that edits one of them re-pins this row or states the fact plainly; the third command reads the OLDEST first-parent commit after `c38e05a`, so it names this lane's merge commit only while this lane is the first merge after the base - the order `RULINGS.md`, RULING 22 pins ("The lane merges BEFORE fix/e2e-reveal-complete") - and a lane that merges before this one makes the third command read that lane's diff instead: re-pin this row or state the fact plainly |
| V13 | `Select-String -Path docs/runbooks/e2e.md -Pattern '[\u0400-\u04FF]'` | no match: the runbook is English |
| V14 | `Select-String -Path README.md -Pattern '^\| \[e2e\.md\]\(docs/runbooks/e2e\.md\) \|'` | exactly 1 match, in the runbook table, right after the local-dev row, and its target resolves |
| V15 | `$r = Get-Content C:/tmp/novel-orch/RULINGS.md; $s = Get-Content C:/tmp/novel-orch/RESUME.md; $h = 0; while ($h -lt $r.Count -and $r[$h] -notmatch '^\d+\. ') { $h++ }; "RULINGS header (lines 1-$h) : " + (($r[0..($h-1)] -join ' ') -replace '\s+',' '); foreach ($n in 16,17,18,22,23) { $a = 0; while ($a -lt $r.Count -and $r[$a] -notmatch "^$n\. ") { $a++ }; if ($a -eq $r.Count) { "RULING $n : MISSING"; continue }; $z = $a + 1; while ($z -lt $r.Count -and $r[$z] -notmatch '^\d+\. ') { $z++ }; "RULING $n (lines $($a+1)-$z) : " + (($r[$a..($z-1)] -join ' ') -replace '\s+',' ') }; $names = 'Next, in order','E2E SLOWNESS ANALYSIS','FINAL VERDICTS','E2E GATE: SPEED WORK'; foreach ($nm in $names) { $a = 0; while ($a -lt $s.Count -and $s[$a] -notmatch "^#*\s*$nm") { $a++ }; if ($a -eq $s.Count) { "section $nm : MISSING"; continue }; $z = $a + 1; while ($z -lt $s.Count) { $st = $s[$z] -match '^#{1,6}\s'; foreach ($o in $names) { if ($s[$z] -match "^#*\s*$o") { $st = $true } }; if ($st) { break }; $z++ }; "section $nm (lines $($a+1)-$z) : " + (($s[$a..($z-1)] -join ' ') -replace '\s+',' ') }` | each cited ruling number is a numbered item of `RULINGS.md` and each cited checkpoint section is a heading or label line of `RESUME.md`: the command prints one line per citation - `RULINGS header (lines a-b) : <the lines before the first numbered item>`, `RULING <n> (lines a-b) : <that ruling's own lines>`, `section <name> (lines a-b) : <that section's own lines>`, whitespace folded, or `MISSING` when the citation is gone - and each printed block must carry the fragment this runbook quotes from it: RULING 16 "needs its OWN PostgreSQL cluster", RULING 17 "left no log at all, which is how the run of 09:15 was lost", RULING 18 "must not share the machine with other heavy work", RULING 22 "The lane merges BEFORE fix/e2e-reveal-complete", RULING 23 "the only gate that needs the whole machine", the `RULINGS.md` header "Append; never renumber", section "Next, in order" "14400", section "E2E SLOWNESS ANALYSIS" "8 min 16 s", section "FINAL VERDICTS" "about 35 minutes", section "E2E GATE: SPEED WORK" "The shard logs are truncated at the start of a run"; the blocks are scoped - a ruling's block ends at the next numbered item, a section's at the next heading or the next cited section - so a fragment that survives elsewhere in the file does not count; a source that no longer carries its fragment makes the citation stale - re-point it or state the fact plainly |

V11's link check, with the normalisation the raw join lacks:

```powershell
$base = Join-Path (Get-Location) 'docs/runbooks'
Select-String -Path "$base/e2e.md" -Pattern '\]\(([^)#]+)' -AllMatches |
  ForEach-Object { $_.Matches } | ForEach-Object { $_.Groups[1].Value } |
  Where-Object { $_ -notmatch '^https?://' } |
  ForEach-Object { $p = [System.IO.Path]::GetFullPath((Join-Path $base $_)); "{0} -> {1}: {2}" -f $_, $p, (Test-Path -LiteralPath $p) }
```

Every line must end in `True`.
