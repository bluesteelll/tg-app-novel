# Codex lane workflow

[Project rules](../AGENTS.md) define the product invariants and required gates. [Workflow reference](WORKFLOW.md) holds the gate-kit contract, report conventions, and rationale. [MiniMax Code workflow](MCODE-WORKFLOW.md) covers lanes that still run there.

## Resume an existing lane

1. Read `C:/tmp/novel-orch/RESUME.md`, the applicable entries in `RULINGS.md`, and the lane's accepted brief. Verify trunk, lane HEAD, worktree status, report files, and machine-lock ownership. Check gate output directories for `DONE`, `exit_code`, and any `KILLED` marker. The kit's wait status indicates completion only.
2. Keep the existing branch, worktree, path lock, and fixed inputs. Reuse a completed report when its tested HEAD and evidence match. Preserve prior reports and gate logs. If a stage needs to be replaced, give its replacement a distinct report path and record the reason.
3. Before stopping, update the live checkpoint with the verified trunk and lane HEADs, completed verdicts and paths, active agent and gate ownership, next stage, and owner decisions still needed. Read back the saved checkpoint and commit it in the orchestration repository.

## Run a lane in Codex

The primary Codex agent is the orchestrator. Use `collaboration.spawn_agent` with `fork_turns: "none"`, a role name, and a concise English brief. Give each agent the canonical role file in [the role directory](../.claude/agents/), pinned base and HEAD, worktree, inputs, path lock, report path, and expected verdict. The role body governs responsibilities and report content. Apply the Codex routing below to the spawn call. Agents return a short verdict, the relevant HEAD, and the report path. Confirm the file on disk before advancing.

| Role | Codex model | Effort |
| --- | --- | --- |
| Architect, architecture critic, developer, code reviewer (including triage), results analyst | `gpt-6.2-astra` | `xhigh` |
| Project analyst (including context-pack scout), tester, researcher, doc writer, narrative designer | `gpt-6.2-sol` | `high` |

For a new lane, finish its spec and estimated path lock before dispatch. Create its worktree under `C:/Users/blues/.codex/worktrees/<lane>/novel`, attach it to the Codex chat, and use that checkout for implementation. Each worktree has its own dependencies and build output. Use scratch checkouts for red-firsts and mutations. Keep at most two lanes active and assign one holder to the machine-intensive gates. Follow the [gate kit](WORKFLOW.md#gate-kit-installed-2026-10-30) for long gates and use bounded waits.

| Stage | Handoff |
| --- | --- |
| Cut and critique | The architect writes the proposed path lock, acceptance commands and test names, pins, and stop conditions. The critic reviews the cut independently. Allow one full critique and at most one delta critique. |
| Implement | The developer works inside the accepted lock, records the expected red-first failure and the passing test, and runs the gates the diff touches. |
| Pack | The project analyst writes the shared context pack, including exact gate commands, expected test names, file ranges, baseline pins, and the fixed HEAD. Keep it within 15k tokens. |
| Test and review | Spawn independent agents in parallel. The tester owns the full gates for the round, counts tests by name, and checks pins and mutations in scratch. The reviewer reads pinned Git objects and traces behavior against the accepted cut. |
| Triage and fix | Ask a separate reviewer to verify disputed findings. Open a fix round for a confirmed Critical finding or tester RED. Carry Important findings as binding constraints to the next stage and record Minor findings as remainders. Keep the fix in the authorized lock and recheck the diff and affected gates, with at least two fresh tester mutations where delta mutation checks apply. |
| Verdict and integration | The results analyst gives the final verdict for payments, entitlements, authentication, and paid-content delivery. For other lanes the orchestrator closes the round from the tester and reviewer reports. Recheck owner decisions and outstanding conditions before merging. |

Use the [integration procedure](WORKFLOW.md#the-orchestrators-loop) for synchronization, final validation, and merge-tree comparison. The orchestrator owns merges and pushes `main` after a verified merge. Keep lane branches local and use the repository owner's configured Git identity.
