---
name: novel-lane
description: Runs one tg-app-novel lane end to end in MiniMax Code (cut -> critique -> implement -> pack -> test || review -> triage -> fix -> delta re-verify) with the novel-* agents, the structured verdict contract and the gate rules of docs/WORKFLOW.md. Use when the owner asks for a lane, a feature unit, or a fix that spans more than a couple of files in tg-app-novel.
---

# Novel Lane

One lane = one reviewable unit on its own branch and worktree, driven stage by stage by the
orchestrator with the `novel-*` agents. This skill is the MCode port of `.claude/workflows/lane.js`
and it binds to the project rules in `AGENTS.md` and the rationale in `docs/WORKFLOW.md`.

## Read first

- `AGENTS.md` (project rules: principles 0-8, forbidden lists, conventions, git, gate commands).
- `docs/WORKFLOW.md` (why the gates carry `--workspace` and `--no-fail-fast`, model routing, token economy).
- `C:/tmp/novel-orch/RESUME.md` (the live checkpoint) and `C:/tmp/novel-orch/RULINGS.md` (numbered owner rulings).
- The lane spec: `C:/tmp/novel-orch/<lane>/spec.md`.

If `C:/tmp/novel-orch/` is missing, create it before the first stage: `RESUME.md`, `RULINGS.md`,
`inventory.md`, `embed/`, and the per-lane directory. It is outside the repository on purpose.

## Agents (this machine)

| Stage | Agent | Model | Effort | Report |
|---|---|---|---|---|
| cut | `novel-architect` | `minimax/MiniMax-M4` | xhigh | `<lane>/cut.md` |
| critique | `novel-critic` | `minimax/MiniMax-M4` | xhigh | `<lane>/critique.md` |
| implement, fix | `novel-developer` | `minimax/MiniMax-M4` | xhigh | `<lane>/impl.md`, `<lane>/fix_r<n>.md` |
| pack | `novel-analyst` | `minimax/MiniMax-M4` | high | `<lane>/pack_r<n>.md` |
| test | `novel-tester` | `minimax/MiniMax-M3.1-Flash` | high | `<lane>/test_r<n>.md` |
| review | `novel-reviewer` | `minimax/MiniMax-M4` | xhigh | `<lane>/review_r<n>.md` |
| triage | `novel-reviewer` | `minimax/MiniMax-M4` | xhigh | `<lane>/triage_r<n>.md` |
| final verdict | `novel-results-analyst` | `minimax/MiniMax-M4` | xhigh | `<lane>/results.md` |

Each agent also lives on disk at `C:/Users/blues/.minimax/agents/<name>/` with its role contract
in `agent.md` and its model in `config.yaml`. The role contract points back at the canonical
`.claude/agents/<role>.md`; when the two disagree, the `.claude` file wins.

Call them with `task` and pass `model` and `effort` per the table above: the project routes the
thinking and checking roles to the stronger model and the gathering and writing roles to the
cheaper one. `explore`, `worker` and `verifier` are not used in a lane.

## Stage machine

1. **cut** (architect) - the cut lists every spec item re-located on this tree, the touch set
   against the lock set, the commits in order with their gates and red-first evidence, the pins
   that move on purpose, how the result is seen working, and the questions only the orchestrator
   can decide. Verdict `CUT READY` or `CUT BLOCKED`.
2. **critique** (architecture critic) - attacks the cut before code exists. Verdict `APPROVED`
   or `CHANGES_REQUESTED` with counts of critical and important remarks.
3. **implement** (developer) - implements the cut commit by commit, red-first. Verdict `DONE` or
   `STOPPED`. The developer resolves or refutes every Critical and Important of the critique.
4. **pack** (analyst as scout) - a context pack of at most 15k tokens for the round: files and line
   ranges, the delta, the gates with exact commands, the pins. Verdict `DONE`.
5. **test and review in parallel** - the tester runs the suites and its own mutations; the reviewer
   reads the diff. Parallel because their roles differ, not to save tokens.
6. **triage** (reviewer as adversarial verifier) - tries to REFUTE every red test item and every
   Critical/Important remark. Per item: CONFIRMED, REFUTED or DEFERRED-OUT-OF-SCOPE.
7. **fix** (developer) - fixes the CONFIRMED items as follow-up commits, never an amend.
8. **delta re-verify** - rounds 2 and 3 are delta-scoped: only what the last fix touched, plus at
   least two new tester mutations aimed at the fix and at every gate the round added.

The loop is clean when the tester is GREEN and the reviewer reports 0 critical and 0 important.
A lane still red after round 3 is not merged: rule, then a fix-only relaunch or a split.

## The verdict contract

Every stage answers with a structured verdict and nothing else: `verdict`, `report` (the path it
saved), `head` (the HEAD sha it examined) and `summary` of at most 8 lines. The full text lives in
the report file, never in the answer. The report file is REQUIRED: the next stage reads it from
disk, so a verdict without its file leaves the run reading nothing while it reports success.
Confirm each report path exists before you read on or relaunch.

## Gates

From `AGENTS.md`:

- client: `npm --prefix client run check`, `run test`, `run story`, `run build` (with the budget check)
- server: `cargo fmt --all --check`, `cargo clippy --workspace --all-targets --locked -- -D warnings`,
  `cargo test --workspace --all-targets --no-fail-fast --locked`

`--workspace` and `--no-fail-fast` are load-bearing; never `--bail`. Count tests BY NAME against
the expected set: `No test files found`, `running 0 tests` and a glob that matched nothing are
vacuous greens and count as RED.

One owner per heavy gate per round: the developer runs the type-check and lint of the side it
touched, the tester runs the full suites and the budgets. A gate that can run past about three
minutes (a cold cargo build, clippy, the full cargo test, the e2e) runs detached in its own
console under a time budget, and you wait on it in bounded slices - never as a foreground call.

The PostgreSQL 18 binaries live in `C:/Program Files/PostgreSQL/18/bin`. `PG_BIN`, `DEV_PG_PORT=5487`
and an absolute `DEV_PG_ROOT` are set at the user level on this machine, so a server gate finds the cluster
without an inline export; bring it up with `cargo run -p pgdev -- up` and release it with
`cargo run -p pgdev -- down`.

## Token economy

- Do not merge stages to save agents: a merged agent re-reads the earlier stage's context on every
  later turn, and the merge kills independent refutation.
- One context pack per round: the tester and the reviewer briefs point at `pack_r<n>.md`.
- Logs stay on disk: read summaries, verdict lines and failure excerpts with ripgrep and ranged
  reads of at most about 200 lines. Never read a whole build log.
- Briefs and reports carry paths and section names, never pasted documents.
- The orchestrator returns verdicts and paths (at most about 2k tokens), not agent texts.

## Git

Local commits only, in the lane worktree, on the lane branch. Never `--force`, `--no-verify`,
`-c core.hooksPath=`, `git checkout` or `git restore` in any form, `git reset` in any form,
`stash`, `clean`, `--amend`. Never push from a lane. A commit message never contains the words
Claude or Anthropic and never carries a Co-Authored-By line.

## Merge (orchestrator only)

1. If `main` moved since the lane's sync, a developer agent merges `main` into the lane branch
   with `--no-ff` and the lane gets a delta re-verify.
2. `git merge-base --is-ancestor main <branch>`.
3. The full suites once on the lane's final HEAD.
4. `git merge --no-ff <branch>` in the main checkout.
5. `git rev-parse main^{tree}` must equal the lane's verified tree.
6. Push only with the owner's explicit go-ahead, and check `git log origin/main..main --format=%B`
   for the forbidden words first.
7. `cargo run -p pgdev -- down`, remove the worktree, close the lane in `RESUME.md`, commit ORCH.