# The MiniMax Code port of the agent workflow

This project was built for Claude Code. The Claude artifacts stay in the repository and stay
canonical: `.claude/agents/*.md` (the ten role contracts), `.claude/workflows/lane.js` (the lane
driver), `.claude/settings.json` (permissions and the prompt-cache TTL) and `docs/WORKFLOW.md`
(the orchestrator's reference). This document describes what was added so the same workflow runs
natively in MiniMax Code, and what differs.

## What was added

| Piece | Where | What it is |
|---|---|---|
| Ten agents | `C:/Users/blues/.minimax/agents/novel-*/` | one MCode agent per Claude role, with the role contract condensed and a pointer to the canonical `.claude` file |
| Model binding | `C:/Users/blues/.minimax/agents/novel-*/config.yaml` | the model each role runs on |
| Lane driver | `.minimax/skills/novel-lane/SKILL.md` | the stage machine, the briefs, the verdict contract, the gate and token-economy rules |
| Clarify gate | `.minimax/hooks.json` + `.minimax/clarify_gate.py` | the same backstop as Claude's hook, in MiniMax Code's hook format |
| Orchestrator state | `C:/tmp/novel-orch/` | `RESUME.md`, `RULINGS.md`, `inventory.md` |

## The agents

| Claude role | MCode agent | Model | Effort |
|---|---|---|---|
| architect | `novel-architect` | `minimax/MiniMax-M4` | xhigh |
| architecture-critic | `novel-critic` | `minimax/MiniMax-M4` | xhigh |
| developer | `novel-developer` | `minimax/MiniMax-M4` | xhigh |
| code-reviewer | `novel-reviewer` | `minimax/MiniMax-M4` | xhigh |
| results-analyst | `novel-results-analyst` | `minimax/MiniMax-M4` | xhigh |
| project-analyst | `novel-analyst` | `minimax/MiniMax-M4` | high (scout) |
| tester | `novel-tester` | `minimax/MiniMax-M3.1-Flash` | high |
| researcher | `novel-researcher` | `minimax/MiniMax-M3.1-Flash` | high |
| doc-writer | `novel-doc-writer` | `minimax/MiniMax-M3.1-Flash` | high |
| narrative-designer | `novel-narrative-designer` | `minimax/MiniMax-M3.1-Flash` | high |

The split follows the project rule in `AGENTS.md`: the thinking and checking roles get the
stronger model at the highest effort, the gathering and writing roles the cheaper one. The
Claude names were Opus and Sonnet; this MiniMax Code install has only the `minimax` provider, so
M4 stands in for Opus and M3.1-Flash for Sonnet. To change a role's model, edit its
`config.yaml`; to change the whole table, edit `docs/WORKFLOW.md` and `RULINGS.md` together.

Every agent body points at `AGENTS.md` (the project rules) and at its canonical
`.claude/agents/<role>.md`, so the two runtimes cannot drift apart silently.

## Running a lane

1. Load the `novel-lane` skill.
2. Read `AGENTS.md`, `docs/WORKFLOW.md`, `C:/tmp/novel-orch/RESUME.md` and `RULINGS.md`.
3. Write the spec: `C:/tmp/novel-orch/<lane>/spec.md` - goal, acceptance gates as exact commands
   or test names, how it is seen working, out of scope, the rulings it cites.
4. Estimate the lock set. A lane whose touch set leaves it, or hits another lane's set, is a
   `CUT BLOCKED`: rule and relaunch.
5. `git worktree add .claude/worktrees/<lane> -b <branch> <trunk-sha>`; `npm ci` in its `client/`.
6. Run the stages through the skill: cut, critique, implement, pack, test and review in parallel,
   triage, fix, delta re-verify. Every stage returns a verdict plus a report path, and the
   orchestrator confirms the report exists before reading on.
7. Merge only after the full suites pass on the lane's final HEAD, and only with the owner's
   explicit go-ahead for the push.

## What differs from the Claude Code original

- **No Workflow tool.** Claude Code runs `lane.js` as one workflow. MiniMax Code has no
  equivalent, so the orchestrator drives the same stages itself, one `task` call at a time, with
  the same briefs. The stage machine and the verdict contract are unchanged; what is lost is the
  automatic prefix replay on resume - a relaunched stage re-runs from the top of that stage, and
  new state goes only into the lane's `resumeNote`.
- **No per-agent tool restrictions.** A Claude role lists its tools in frontmatter. MCode agents
  get the standard toolset, so the scope limits live in the agent body (write only your report,
  never edit the repository).
- **No `subagentPromptCacheTtl`.** The cache TTL and the permission allow/deny lists from
  `.claude/settings.json` have no MiniMax Code equivalent; permissions follow the runtime's own
  permission mode.
- **Model names.** See the table above.
- **The gate kit is local.** `C:/tmp/novel-orch/kit` holds a PowerShell kit written for this machine:
  `launch.ps1` starts a gate detached and returns immediately, `runner.ps1` runs it and enforces the
  time budget (it kills the PID tree when the budget expires and writes `KILLED`), `wait.ps1` waits
  one bounded slice (exit 0 = finished, which is not passed; exit 1 = still running; exit 2 = killed)
  and `summary.ps1` folds several gates into one verdict. Its README is the contract and lists this
  project's gate lines and budgets. Reading the verdict line, not the wait's exit code, is what decides
  a gate.

## The hook

There is exactly one project hook, and it is the clarify gate:

| Field | Value |
|---|---|
| Event | `UserPromptSubmit` (after you send a message) |
| Matcher | none - the event has no matcher |
| Command | `python .minimax/clarify_gate.py` |
| Timeout | 5 s |
| Label in Settings | `Clarify gate (tg-app-novel)` |

What it does: an imperative prompt with no file, path or symbol in it reminds the orchestrator to
confirm the scope before any write. It reminds, it never blocks. The detection logic is imported
from the project's existing hook script; only the output format differs, because MiniMax Code adds
plain stdout to the context where a JSON envelope would be expected.

The command is a relative path on purpose. The hook runs with the conversation's workspace - the
project root - as the working directory, and the script resolves its own repository root from its
own location. A path built from a runtime variable was tried first and dropped: a `||` fallback on
Windows is not a safety net, because the pipe has already consumed the hook's stdin by the time
the fallback runs, so the fallback reads nothing. The script exits 0 on every path, so a broken
hook can never block what you typed.

### Turning it on

A project hook is off until you switch it on in the desktop client: **Settings -> Hooks -> Project**,
pick this project (`C:/projects/novel`), and enable the handler. It takes effect from the next turn,
not the current one. Changing the event, the matcher, the command or the timeout switches it off
again; renaming the label does not.

### Verifying it

Send an imperative prompt that names no file - "сделай штуку" - and the turn's context must contain
the `REMINDER (project rule -- clarify before acting)` line. A question, or a prompt that names a
file or a path, must stay silent. Both were checked against the script directly: the reminder path
and the silent path both exit 0.

## Environment on this machine

- Node.js 26.14.0 LTS and npm 11.21.3. The PowerShell execution policy is `RemoteSigned`
  (CurrentUser), so the documented `npm --prefix client ...` commands run as written; `npm.cmd` is
  the fallback when a policy blocks the `npm.ps1` shim.
- PostgreSQL 18.7 at `C:/Program Files/PostgreSQL/18/bin` - set `PG_BIN` to it. The project runs
  its own trust-auth cluster on `DEV_PG_PORT` 5487 via `cargo run -p pgdev -- up`; the Windows
  service on 5432 is not used by the project.
- Rust 1.100.1 (the workspace asks for 1.94), Python 3.14.10, Playwright 1.64.1 with Chromium.