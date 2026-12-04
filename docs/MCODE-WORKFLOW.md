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
| Orchestrator state | `D:/tmp/novel-orch/` | `RESUME.md`, `RULINGS.md`, `inventory.md` |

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
2. Read `AGENTS.md`, `docs/WORKFLOW.md`, `D:/tmp/novel-orch/RESUME.md` and `RULINGS.md`.
3. Write the spec: `D:/tmp/novel-orch/<lane>/spec.md` - goal, acceptance gates as exact commands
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
- **The gate kit is local.** `D:/tmp/novel-orch/kit` holds a PowerShell kit written for this machine:
  `launch.ps1` starts a gate detached and returns immediately, `runner.ps1` runs it and enforces the
  time budget (it kills the PID tree when the budget expires and writes `KILLED`), `wait.ps1` waits
  one bounded slice (exit 0 = finished, which is not passed; exit 1 = still running; exit 2 = killed)
  and `summary.ps1` folds several gates into one verdict. Its README is the contract and lists this
  project's gate lines and budgets. Reading the verdict line, not the wait's exit code, is what decides
  a gate.

## The hook

`.minimax/hooks.json` registers the project's clarify gate on `UserPromptSubmit`: an imperative
prompt with no file, path or symbol in it reminds the orchestrator to confirm the scope before
any write. It reminds, it never blocks. The detection logic is imported from
`.claude/hooks/clarify_gate.py`; only the output format differs, because MiniMax Code adds plain
stdout to the context where Claude Code expects a JSON envelope.

A project hook has to be switched on once in the desktop client: Settings -> Hooks -> Project,
with this project picked.

## Environment on this machine

- Node.js 26.14.0 LTS and npm 11.21.3. The PowerShell execution policy is `RemoteSigned`
  (CurrentUser), so the documented `npm --prefix client ...` commands run as written; `npm.cmd` is
  the fallback when a policy blocks the `npm.ps1` shim.
- PostgreSQL 18.7 at `C:/Program Files/PostgreSQL/18/bin` - set `PG_BIN` to it. The project runs
  its own trust-auth cluster on `DEV_PG_PORT` 5487 via `cargo run -p pgdev -- up`; the Windows
  service on 5432 is not used by the project.
- Rust 1.100.1 (the workspace asks for 1.94), Python 3.14.10, Playwright 1.64.1 with Chromium.