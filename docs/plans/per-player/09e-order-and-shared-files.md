### Order

**Round 4 (r3 W2; RULINGS 132).** The animation lanes below are `characters.md` rev. 3's (§11.7, `:1543-1550`), the
last recorded order of the character chain; RULINGS 132 stopped that design and `design-shots` re-sets its lanes and
names. This file therefore states, per shared file, **the invariant** it needs from whatever animation or shot lanes
are adopted, and mirrors rev. 3's rows as their current instance. Until engine.md §12 carries the adopted rows (R-E19),
a cut treats every lane of an adopted animation or shot design that holds a file of its lock as a predecessor or a
never-beside, and an unordered one as a STOP item.

**Reconcile revision 1 (P2; shots I-2, §9.14, the adopted design's rows, RULINGS 143).** The shot lanes are the
adopted instance of every "animation / shot" placeholder below; the rows marked `reconcile:` replace rev. 3's
instance, and the invariants stand. M3s is merged (`a5f887b`, RULINGS 151), so the server slot has no outside holder.
**Reconcile revision 2 (critique_perplayer_r1 m4; E-P26):** the rows mirror engine.md §12 as now written (LHJ and
the preload-priority lane on `scene/*`, LBI / LFL / LRB on `game.ts`, `game.test.ts` as its own row, `budget.ts`
with I-2's change, `App.svelte`); the rev. 3 rows (the pre-M3s server slot, `scene/*` and `game.ts` with MD2 / MA1a /
MA1b / MA2) are struck and quoted in §27. One row differs on purpose and is stricter: `requests.test.ts` never beside
(R-E35); a cut that follows it complies with engine.md's row too, so it is no STOP item under §14 Q13.

```
reconcile:    server slot: (LRF, M3s merged) GM6k -> GM6s1 -> GM6s2 (the entry lever LEL merged, RULINGS 141)
as of 9a83251: GM6k merged fd62933 (RULINGS 163) -> GM6s1 merged 81a15b0 (RULINGS 168) -> GM6s2 running (lock 22,
              RULINGS 169 / 170); engine GM1a ef8b4dc and GM1b 03a00bc merged, GM1c / GM2a wait for GM6s2
as of 9b4fd25: GM6s2 merged 2815340 (RULINGS 176): the server chain GM6k -> GM6s1 -> GM6s2 is done; engine GM1c
              8c2fa03 and GM2a 9b4fd25 merged, GM1d and GM3w running; GM6a next when a client slot frees (RULINGS 182)
as of 837b1ed: GM6a merged 23e1d31 (RULINGS 188; D5.1 adopted); engine GM1d 794181b, GM3w 508bd36, GM2b 1782d6d,
              GM3m a3f0678 and GM3c 837b1ed merged; engine GM3s and shots SH1 running; no lane of this plan runs
as of 461424d: no lane of this plan runs; engine GM3s 65e10ad, shots SH1 2db33c3 and SH2 7f45dee, lever X 597dded
              merged; engine GM3 and lever P running (RULINGS 209); GM6t's App.svelte edge (GM3s) is met
as of 52e328e: no lane of this plan runs; engine lever P 3d120bc, GM3 7082a35, GM3k 3131844 and the recovery lane
              8e099ee merged; engine GM3u and E6 running (RULINGS 225); lever O5 on the shelf (RULINGS 224), so
              GM6t's App.svelte edge stays met
as of 0b91acc: no lane of this plan runs; engine E6 d5e04ef, GM3u 33b4f8d, lever O5 9a0ae2d and the fix lanes Q63
              340f47c and Q64 d820803 merged; engine GM3p running (RULINGS 232-234); O5 ran (the trigger fired at E6's
              merge, RULINGS 228) and merged, so GM6t's App.svelte predecessor is met; lever Y on the shelf (RULINGS 234)
as of a064399: GM6t merged a064399 (RULINGS 269; after O5, the Q64 fix and the Q67 fix 4f26e8e on App.svelte);
              engine GM3p d478384 and GM3b ac9cab1, shots SH3a efd3811 and SH3b e1e7637, the fix lanes Q67 4f26e8e and
              Q69 99be5c1 merged; shots SH3c running (lane A, RULINGS 263); no lane of this plan runs or is next
as of 768fc9d: no lane of this plan runs or is next; shots SH3c 5d3013e and SH4 768fc9d, engine GM4g 56cc302 merged;
              engine GM4 running (lane A, RULINGS 285-288), the world chain's predecessor of GM6c1a
as of 48489b7: no lane of this plan runs; engine GM4 d695053, GM4u aac7a97 and GM5 5190235, shots SH5a 48489b7
              merged; engine GM5q running (lane A, RULINGS 313, 316); GM4 was the world chain's predecessor of
              GM6c1a, so its row is met (no slot ruled; never beside GM5f)
as of f6487fc: no lane of this plan runs; engine GM5q 5142d5d, GM5f 402d4d8 and GM7r 9516951, shots SH5b f6487fc
              merged; engine GM7p running (lane A, RULINGS 342, 344, 345); GM6c1a's row stays met (no slot ruled;
              never beside GM7p / GM7g on scripts/story/puzzles/index.ts)
as of b0b1b41: no lane of this plan runs; engine GM7p 8be35a0, GM7g 9dc5765 and GM8i 6e459a3 merged; no code lane
              runs (the docs lane docs-errata-20 in lane C, RULINGS 362; engine GM8h next in lane A); GM6c1a's row
              stays met (no slot ruled; never beside GM8a / GM8b on scripts/story/puzzles/index.ts, nor GM9p)
as of 172e47e: no lane of this plan runs; engine GM8h 4471fbf and shots SH6 b0ef547 merged (side by side, by disjoint
              locks, RULINGS 363 S3, 365; RULINGS 372, 374); no code lane runs (the docs lane docs-errata-21 in lane C,
              RULINGS 376; engine GM8h2 next in lane A, RULINGS 375); GM6c1a's row stays met (no slot ruled; never
              beside GM8a / GM8b on scripts/story/puzzles/index.ts, nor GM9p)
as of ec3500a: no lane of this plan runs; engine GM8h2 c0bd001, GM8a 121f856, GM8a2 27c6cd5 and GM8b 3e248eb and
              shots SH7 70c125c merged; the docs lane docs-errata-22a in lane A (RULINGS 405); GM9p mech-carry-proof
              running in lane C, launched from ec3500a by RULINGS 402 (rulings gm9p-rulings.md; lock 11, 13 since RULINGS 404 (+ `client/scripts/story/stories.ts`, `stories.test.ts`): the build half,
              the carry data half client/src/mechanics/data/{carry,index}.ts in the engine chunk, story/items.json and
              their tests; E_engine 0.2, engine STOP +812 B over 216,049, RULINGS 402, 403; resumed to implement; GREEN at
              round 3, then a fix round for a pre-merge lens finding, RULINGS 404); GM6c1a's row stays met (no slot ruled;
              never beside GM9p on client/scripts/story.ts; GM8a / GM8b on scripts/story/puzzles/index.ts are merged)
as of 79a3e37: no lane of this plan runs on main; engine GM9p 80f014c merged (GM8a 121f856, GM8a2 27c6cd5, GM8b
              3e248eb and shots SH7 70c125c merged before it); the docs lane docs-errata-23 is the running docs lane;
              per-player GM6c1a implements on its own branch from `79a3e37` (never described as merged or green) and shots SH8 is
              in cut on its own branch; GM6c1a's row stays met (no slot ruled; never beside GM9p on
              client/scripts/story.ts; GM8a / GM8b on scripts/story/puzzles/index.ts, both merged 121f856 / 3e248eb)
reconcile r2: (E-P26, engine.md §12 "Order and conflicts" engine §12 Order and conflicts owns every row below; mirrored)
reconcile:    scene/*: M3c, LHJ (merged) -> GM2a's field -> GM6a -> SH1 -> SH4 -> SH5a -> SH5b -> SH6 -> SH7 -> SH8 ->
              {GM6d1, SH9, SH10, SH12a, SH12b, the carried preload-priority lane} one at a time by launch (GM6a before
              SH4 and every shot lane; GM6d1 after SH7's loop and SH8)
              Changed by RULINGS 381, 392 (as of ec3500a; docs lane docs-errata-22a, group B): SH7 merged 70c125c; SH8 is next, ahead of GM6d1
reconcile:    game.ts: LBI, LFL (merged) -> LRB (merged 3c62a86, RULINGS 157) -> L1 (RULINGS 158; merged eec24fe, RULINGS 159) -> GM2a -> GM3w -> SH1 -> SH5a -> SH5b -> SH7 ->
              GM6c2 -> GM6c3 -> GM6d1 -> GM9r, one at a time
              Changed by RULINGS 381, 392 (as of ec3500a; docs lane docs-errata-22a, group B): SH7 merged 70c125c; GM6c2 is next
reconcile:    game.test.ts: LEL, LBI, LFL (merged) -> LRB (merged 3c62a86) -> the game.ts row's holders that test it, in that
              row's order -> SH12a
              Changed by RULINGS 381, 392 (as of ec3500a; docs lane docs-errata-22a, group B): SH7 merged 70c125c (game.test.ts)
reconcile:    requests.test.ts (new by GM3p): GM3p -> {GM6c2, SH7, every later lane that adds a start or a HOST_WAITS
              row} by launch, never beside (engine.md §12's row allows "disjoint rows may run beside"; this file keeps
              the stricter reading, which satisfies that row too, and R-E35 asks engine.md to drop the clause)
              Changed by RULINGS 381, 392 (as of ec3500a; docs lane docs-errata-22a, group B): SH7 merged 70c125c (its scene/motion import() row)
reconcile:    budget.ts / budget.test.ts: M3c, LEL, LFL (merged) -> {SH3a, GM3s} by launch, never beside -> SH3b -> GM4g
              -> GM7p -> GM6d2 -> SH12b (I-2 as engine.md adopts it, with its one change)
reconcile:    build.test.ts: GM1d -> GM2b -> GM3b -> GM4g -> GM8a -> GM8b; GM6c1a, GM6c1b by launch, never beside ->
              SH12a;  explore/controller.ts: GM1a -> GM3 (test) -> GM3b -> GM4 -> GM8i -> GM6c4 -> SH9
              Changed by RULINGS 386, 388, 401 (as of ec3500a; docs lane docs-errata-22a, group B): build.test.ts reads GM1d -> GM2b -> GM3b -> GM4g -> GM4 d695053 -> GM8b 3e248eb (GM8a never held it); explore/controller.ts reads GM1a -> GM3 (test) -> GM3b -> GM4 -> GM8i -> GM8h2 c0bd001 -> GM6c4 -> SH9
reconcile:    story/ch1/world.json: GM1d -> GM3b -> GM4u -> GM9r -> GM6c4 -> GM6d2, each holder's cut checking I-18
              (`gate`'s "closeup": null `:49`, its onFail manor_gate_forced `:97`; Changed by RULINGS 172 (as of `c56512a`; docs lane `docs-errata-r1`, group E); SH11 reads, no SH lane edits it);
              story.ts: SH2 never beside GM6c1a / GM6c1b;  App.svelte: GM3w -> GM3s -> GM6t
reconcile:    api/meta.ts: LEL (merged) -> GM6s2 (META_KINDS' value_changed row)
world chain:  ... GM1c -> GM1d -> GM2b -> ... -> GM4 -> GM6c1a (after GM6s2) -> GM6c1b (after GM6k) -> ...
lint codes:   no lane of this file holds lint.ts (round 5, r4 W1, E-P13): lint.ts is GM1d's one hunk, then SH12b's
              (reconcile r2, E-P26: was "A(lint.ts) never beside it"). GM6c1a -> GM6c1b -> GM6d2 each add one
              line to scripts/story/mechanics/index.ts (engine.md §12's row, every module lane by launch, never
              beside); GM6c1a and GM6c1b each add one call to
              client/scripts/story.ts (with GM9p's cross-chapter pass; by launch, never beside); GM6c1b holds
              mechanics/core.ts after GM2b and world.test.ts by launch against GM9p (R-E23)
world texts:  (round 6, r5 W1, R-E25; round 7, E-P16 (a), (e)) GM3c lands the walk (scripts/story/world.ts), the
              types and world/text-unwalked (scripts/story/mechanics/texts.ts, GM3c only) and MECHANIC_TEXTS
              (scripts/story/mechanics/index.ts); every later module lane with texts adds its line there in world-chain
              order; GM6c1a after GM3c (it reads the roles; BLOCKED at its cut without them); GM6d2 adds `labels` by
              launch, never beside a module lane (the index.ts row); no lane of this file holds world.ts or texts.ts
runtime:      GM6c2 (after GM6c1a, GM6s2, GM3m, GM3p, and the game.ts chain) -> GM6c3 -> GM6c4 (after GM6c1b, GM6t)
              -> GM6d2 (after GM6d1, GM3b, GM4, GM4g, GM7p); GM6c2 and GM8h by launch, never beside, and the later wires
              E-P12 (GM6c2 commit 6 or R-E24)
overlay:      GM6t (after GM3m with R-E18, GM3s, the entry lever; before GM6c4)
```
Cited in the block above: [engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts).

Changed by RULINGS 159-173 (as of `9a83251`; docs lane `docs-errata-10`, group B): the block's `as of 9a83251:` row is
new; it states the server slot's state (SHAs from `git log --first-parent main`). GM6s2's next client neighbours,
engine GM1c and GM2a, hold `client/src/puzzles/session.test.ts` and `client/src/app/{game,yields}.test.ts`, which
GM6s2's lock holds, so they start after it merges (RULINGS 170, 173); the status block of the one order is
[engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts).

Changed by RULINGS 174-182 (as of `9b4fd25`; docs lane `docs-errata-11`, group B): the block's `as of 9b4fd25:` row is
new; it states the server slot's state (SHAs from `git log --first-parent main`). GM6s2 merged as `2815340` (RULINGS
176), so no lane of this plan holds the server slot (GM6k, GM6s1 and GM6s2 are this plan's only server lanes), and the
idle slot runs the docs lane `docs-errata-11` (RULINGS 182). GM6a's predecessor, GM2a's field on `scene/*`, merged as
`9b4fd25` (RULINGS 181); GM6a starts when a client slot frees (GM1d and GM3w hold both), and with GM3w it gates SH1
(RULINGS 182). The world chain row's "GM6c1a (after GM6s2)" is met on that edge.

Changed by RULINGS 183-197 (as of `837b1ed`; docs lane `docs-errata-12`, group B): the block's `as of 837b1ed:` row is
new (SHAs from `git log --first-parent main`). GM6a merged as `23e1d31` (RULINGS 188, with the take-over rule D5.1
adopted into §6.1), so the `scene/*` row's next holder is SH1, which runs (RULINGS 196). The server slot still holds no
lane of this plan; it runs the docs lane `docs-errata-12` (RULINGS 197). GM3c merged as `837b1ed`, so the `world
texts:` row's "GM6c1a after GM3c" is met; GM6c1a still waits for GM4 on the world chain. The `App.svelte` row's GM6t
follows GM3s, which runs (RULINGS 194, 195). The status block of the one order is
[engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts).

Changed by RULINGS 198-209 (as of `461424d`; docs lane `docs-errata-13`, group B): the block's `as of 461424d:` row is
new (SHAs from `git log --first-parent main`). Shots SH1 merged as `2db33c3` (RULINGS 201), so the `scene/*` row's next
holder is SH4, and the `game.ts` row's next holder after SH1 is engine's lever P (running, RULINGS 209; engine §12's
`game.ts` row: P after SH1, before SH5a). Engine GM3s merged as `65e10ad` (RULINGS 204), so the `App.svelte` row's GM6t
edge is met and the `budget.ts` row's `{SH3a, GM3s}` pair is down to SH3a, which follows the levers X (merged `597dded`,
RULINGS 208) and P on that file (engine §12's `budget.ts` row). Shots SH2 merged as `7f45dee` (RULINGS 207), so the
`story.ts` row's never-beside with GM6c1a / GM6c1b no longer holds anything back. No lane of this plan runs: GM6t's `App.svelte`
predecessor has merged, but no ruling places it yet and both client slots run engine GM3 and lever P (RULINGS 209);
GM6c1a still waits for GM4 on the world chain. The server slot runs the docs lane `docs-errata-13` (RULINGS 209).

Changed by RULINGS 209-225 (as of `52e328e`; docs lane `docs-errata-14`, group B): the block's `as of 52e328e:` row is
new (SHAs from `git log --first-parent main`). Engine's lever P merged as `3d120bc` (RULINGS 213) and the recovery lane
as `8e099ee` (RULINGS 224), so on engine §12's `game.ts` row the holders after SH1 are E6 (running, lane C, RULINGS
225), then O5 only while the trigger holds, then SH5a. On the `budget.ts` row SH3a now follows P directly: the recovery
lane took no `budget*` hunk (RULINGS 218 Q6), and O5 and Y are approved designs on the shelf (RULINGS 221, 222, 224).
The `App.svelte` row's GM6t keeps its GM3s edge met; O5 comes before it only if the trigger holds again at a merge
(engine §12's `App.svelte` row). No lane of this plan runs: GM6t has no ruled slot yet (engine GM3u and E6 hold both
client slots, RULINGS 225), and its entry term is watched against Ledger 2's 1.070 KB at its cut (RULINGS 224); GM6c1a
still waits for GM4 on the world chain. The server slot runs the docs lane `docs-errata-14` (RULINGS 225).

Changed by RULINGS 225-237 (as of `0b91acc`; docs lane `docs-errata-15`, group B): the block's `as of 0b91acc:` row is
new (SHAs from `git log --first-parent main`). On engine §12's `game.ts` row E6 (`d5e04ef`, RULINGS 228), lever O5
(`9a0ae2d`, RULINGS 234) and the Q64 fix (`d820803`, RULINGS 236) merged after the recovery lane, so the next holder
after SH1 is SH5a, and GM6c2's place on that row is unchanged. On the `budget.ts` row SH3a now follows O5 (Y is on the
shelf, RULINGS 234). The `App.svelte` row's GM6t follows O5 (merged; the trigger fired at E6's merge, RULINGS 228) and
the Q64 fix's one prop after it, so GM6t is free on that file. The `requests.test.ts` row's first holder, engine GM3p,
runs (lane A; its lock creates the file, RULINGS 232-234), so GM6c2 follows it there. O5 and the Q64 fix together held
seven of GM6c3's 14 lock files: O5 moved `Backlog.svelte` to `ui/overlays/` and held `ui/state.svelte.ts`,
`ui/menus.svelte.test.ts`, `app/game.ts` and `app/game.test.ts`; the Q64 fix held `ui/state.svelte.ts`,
`ui/DialogueBox.svelte`, `ui/typewriter.svelte.test.ts` (appended after `:269`; `lineOf` `:51` unchanged),
`app/game.ts` and `app/game.test.ts` (the moved path, the glob and the stage tap: the note under its lock,
[GM6c3 `values-ink-text`](09c-lanes-gm6c3-gm6c4.md#gm6c3-values-ink-text-client-overlay); `game.ts` and `game.test.ts`: the `game.ts` row sentence above). No lane of this plan runs:
GM6t has no ruled slot yet (lane C is kept for engine GM3b, RULINGS 237), and its entry term is watched against Ledger
2's 1.331 KB at its cut (RULINGS 236); GM6c1a still waits for GM4 on the world chain. The server slot runs the docs
lane `docs-errata-15` (RULINGS 237).

Changed by RULINGS 238-270 (as of `a064399`; docs lane `docs-errata-16`, group B): the block's `as of a064399:` row is
new (SHAs from `git log --first-parent main`). GM6t `toast-motion` merged as `a064399` (RULINGS 269; it ran in lane C
from `adf7e47`, RULINGS 266). On the `App.svelte` row it followed GM3s, then engine's O5 and the fix lanes Q64
(`d820803`) and Q67 (`4f26e8e`, RULINGS 251), which no row names; it was the row's last holder of this design, and the
`overlay:` row's "before GM6c4" edge is met. Its entry term was Ledger 2's last planned one (39.179 / 40.0 on `a064399`,
RULINGS 269). The `requests.test.ts` row's first holder, engine GM3p, merged as `d478384` (RULINGS 243), so GM6c2's
edge on that file is met. Engine GM3b merged as `ac9cab1` (RULINGS 258), so on the `build.test.ts`, `explore/controller.ts` and
`story/ch1/world.json` rows the next holders are GM4g, GM4 and GM4u; the `runtime:` row's "GM6d2 after ... GM3b" edge
is met. Shots SH3a (`efd3811`) and SH3b (`e1e7637`) merged (RULINGS 256, 262), so on the `budget.ts` row the next
holder is GM4g, after SH3c on `scripts/assets/manifest.ts` (engine §12's GM4g row). The Q69 fix (`99be5c1`, RULINGS
265) followed GM3b on `yields.ts`, so GM6c2, GM6c4 and GM6d2 still take that file by launch. No lane of this plan runs
or is next: GM6c1a waits for GM4 on the world chain, and every later lane of this plan follows it or GM4. Shots SH3c
runs in lane A and the docs lane `docs-errata-16` in lane C (RULINGS 263, 270), two lanes at most (RULINGS 255).

Changed by RULINGS 271-291 (as of `768fc9d`; docs lane `docs-errata-17`, group B): the block's `as of 768fc9d:` row is
new (SHAs from `git log --first-parent main`). Shots SH3c (`5d3013e`, RULINGS 277), engine GM4g (`56cc302`, RULINGS
284) and shots SH4 (`768fc9d`, RULINGS 290) merged. GM4g was the `budget.ts` row's holder after SH3b, so that row's
next holder is engine GM7p, then GM6d2; on the `build.test.ts` row GM4g merged, and engine GM4 holds the file now
(admitted for its emit red-first, RULINGS 286 Q1), before GM8a and GM6c1a / GM6c1b by launch. On the
`explore/controller.ts` row engine GM4 is the running holder (RULINGS 285-288), then GM8i, GM6c4 and SH9; on the
`scene/*` row SH4 merged, so SH5a is next there, ahead of every later holder of this design (GM6d1). On the `game.ts`
row SH4 took one admitted line (RULINGS 275 Q1) between SH1 and SH5a, so GM6c2's place is unchanged. No lane of this
plan runs or is next: GM6c1a waits for GM4 on the world chain (GM6s2 and GM3c merged), and every later lane of this
plan follows it or GM4. Engine GM4 runs in lane A and the docs lane `docs-errata-17` in lane C (RULINGS 285, 291); two
lanes at most (RULINGS 255, 276).

Changed by RULINGS 292-316 (as of `48489b7`; docs lane `docs-errata-18`, group B): the block's `as of 48489b7:` row is
new (SHAs from `git log --first-parent main`). Engine GM4 (`d695053`, RULINGS 292), GM4u (`aac7a97`, RULINGS 304) and
GM5 (`5190235`, RULINGS 312), and shots SH5a (`48489b7`, RULINGS 314) merged. GM4 was the world chain's predecessor of
GM6c1a, so GM6c1a's row is met (GM6s2, GM1c, GM1d, GM3c and GM4 all merged); no ruling slots it, since lane A runs
engine GM5q and then GM5f and lane C runs the docs lane `docs-errata-18` and then shots SH5b (RULINGS 313-316), two
lanes at most (RULINGS 255, 276), and it never runs beside GM5f, a later holder of `scripts/story/mechanics/index.ts`
(engine §12's row). GM4 took `scripts/story/emit.ts` after GM4g, so GM6c1a is that row's next holder; GM4 also held
`build.test.ts` (admitted for its emit red-first, RULINGS 286 Q1), whose next holders are engine GM8a and GM6c1a /
GM6c1b by launch. On the `explore/controller.ts` row GM4 merged, so engine GM8i is next, then GM6c4 and SH9. On the
`story/ch1/world.json` row GM4u merged (ch1's `desk_view`, the first committed view), so engine GM9r is next, then GM6c4
and GM6d2. On the `scene/*` row SH5a merged, so SH5b is next there, ahead of every later holder of this design (GM6d1);
on the `game.ts` row SH5a merged too, so SH5b and SH7 come before GM6c2, whose place is unchanged. The `runtime:` row's
"GM6d2 after ... GM4" edge is met. Every later lane of this plan follows GM6c1a or a lane still to come. Engine GM5q
runs in lane A and the docs lane `docs-errata-18` in lane C (RULINGS 313, 315).

Changed by RULINGS 317-347 (as of `f6487fc`; docs lane `docs-errata-19`, group B): the block's `as of f6487fc:` row is
new (SHAs from `git log --first-parent main`). Engine GM5q (`5142d5d`, RULINGS 326), GM5f (`402d4d8`, RULINGS 334) and
GM7r (`9516951`, RULINGS 341), and shots SH5b (`f6487fc`, RULINGS 346) merged (file lists from `git diff --stat` of each
merge against its first parent). GM5f added its `flags` line to `scripts/story/mechanics/index.ts`, held
`scripts/story/mechanics/core.ts` (one hunk) and `scripts/story/world.test.ts`, and merged, so its never-beside with
GM6c1a and GM6c1b is spent; GM6c1a's row stays met, but engine GM7p (lane A, RULINGS 342, 344, 345) now holds
`scripts/story/puzzles/index.ts`, beside which GM6c1a never runs (engine §12's row, RULINGS 178), nor beside GM7g, so
GM6c1a follows GM7p's merge at the earliest, with no slot ruled. GM7p also holds `scripts/story/world.test.ts`
(test-only, RULINGS 342), so GM6c1b takes that file by launch after GM7p, and `client/scripts/budget.ts` /
`budget.test.ts`, so the `budget.ts` row's GM6d2 follows GM7p there (the `runtime:` row's "GM6d2 after ... GM7p" edge is
open). GM7r held `client/src/puzzles/session.ts` and `session.test.ts` and `app/yields.ts`, and merged; GM6c2 still
never runs beside GM7g or GM8h on `session.ts`, and takes `yields.ts` by launch. On the `scene/*` row SH5b merged, so
SH6 is next there; on the `game.ts` row SH5b merged too, so SH7 comes before GM6c2, whose place is unchanged; SH5b
added one start row to `requests.test.ts` (RULINGS 325), as the row's "every later lane that adds a start" reads. GM5f
also held `explore/controller.ts` (its presence gate) after GM4; engine GM8i is still that row's next holder, then GM6c4
and SH9. Every later lane of this plan follows GM6c1a or a lane still to come. Engine GM7p runs in lane A and the docs
lane `docs-errata-19` in lane C (RULINGS 342, 347), two lanes at most (RULINGS 255, 276, 338).

Changed by RULINGS 348-362 (as of `b0b1b41`; docs lane `docs-errata-20`, group B): the block's `as of b0b1b41:` row is
new (SHAs from `git log --first-parent main`). Engine GM7p (`8be35a0`, RULINGS 351), GM7g (`9dc5765`, RULINGS 359) and
GM8i (`6e459a3`, RULINGS 361) merged (file lists from `git diff --stat` of each merge against its first parent). GM7p
and GM7g held `scripts/story/puzzles/index.ts` and merged, so GM6c1a's never-besides with them are spent; it still never
runs beside GM8a or GM8b there (engine §12's row, RULINGS 178), nor beside GM9p on `client/scripts/story.ts`; its row
stays met, with no slot ruled. GM7p held `client/scripts/budget.ts` / `budget.test.ts` and merged, so the `budget.ts`
row's next holder of this plan is GM6d2, and the `runtime:` row's "GM6d2 after ... GM7p" edge is met. All three held
`scripts/story/world.test.ts` (GM7g and GM8i side by side, by disjoint hunk, RULINGS 352 S2) and merged; GM9p is that
row's next holder, GM6c1b by launch against it. GM8i added its `devices` line to `scripts/story/mechanics/index.ts` and
held `client/src/mechanics/data/index.ts` and `client/src/explore/controller.ts` / `controller.test.ts`, and merged:
its never-beside on the index file is spent, GM9p comes next on `mechanics/data/index.ts` (then GM6d2), and GM6c4 is
now the `explore/controller.ts` row's next holder, then SH9. GM7g held `client/src/puzzles/session.test.ts` (test) and
merged; GM6c2 still never runs beside GM8h on `session.ts`, and GM8h comes before GM6c4 on `ExploreView.svelte`. By
length the chain shots SH6 -> SH7 -> GM6c2 -> GM6c3 -> GM6d1 -> engine GM9r -> GM6c4 -> SH9 is now the longest of the
three plans (engine §12's status block). Every later lane of this plan follows GM6c1a or a lane still to come. The docs
lane `docs-errata-20` runs in lane C (RULINGS 362), two lanes at most (RULINGS 255, 276, 338).

Changed by RULINGS 363-376 (as of `172e47e`; docs lane `docs-errata-21`, group B): the block's `as of 172e47e:` row is
new (SHAs from `git log --first-parent main`). Engine GM8h (`4471fbf`, RULINGS 372) and shots SH6 (`b0ef547`, RULINGS
374) merged (file lists from `git diff --name-only` of each merge against its first parent). GM8h held
`client/src/puzzles/session.ts`, `app/yields.ts`, `ui/explore/ExploreView.svelte`, `ui/puzzle-view.svelte.ts` and
`ui/puzzles/PuzzleHost.svelte` and merged, so GM6c2's never-beside GM8h on `session.ts` is spent and GM6c4's place on
`ExploreView.svelte` after GM8h is met; GM8h's split made engine GM8h2 (RULINGS 363 S1, 375), which holds `app/yields.ts`,
`explore/controller.ts` and `ui/explore/ExploreView.svelte` (one hunk) before GM8a and GM8d, so it is a holder of those
rows ahead of GM6c4 (engine §12's `yields.ts` and `explore/controller.ts` chains) and never runs beside GM6c2, GM6c4 or
GM6d2 (RULINGS 375 S3); it does not take
`ui/explore-view.svelte.ts` (RULINGS 375 D5), so that file's next holder of this plan is GM6c4. On the
`explore/controller.ts` row the chain reads GM8i -> GM8h2 -> GM6c4 -> SH9. SH6 held `scene/{controller,executor,registry,
shot-view,flatten}.ts` and their tests and `client/src/arch.test.ts`, and merged: on the `scene/*` row SH7 is next, then
SH8, ahead of GM6d1 and every later holder of this design; SH6 held no `game.ts` file, so the `game.ts` row stays SH5b ->
SH7 -> GM6c2, and GM6c2 is still not the row's next holder. Every later lane of this plan follows GM6c1a or a lane
still to come. By length the chain SH7 -> GM6c2 -> GM6c3 -> GM6d1 -> engine GM9r -> GM6c4 -> SH9 is now as long as the
mechanics chain from GM8h2 (10 lanes each to SH12b; engine §12's status block). The docs lane `docs-errata-21` runs in
lane C (RULINGS 376), two lanes at most (RULINGS 255, 276, 338).

Changed by RULINGS 377-405 (as of `ec3500a`; docs lane `docs-errata-22a`, group B): the block's `as of ec3500a:` row is
new (SHAs from `git log --first-parent main`). Engine GM8h2 (`c0bd001`, RULINGS 386), GM8a (`121f856`, RULINGS 394),
GM8a2 (`27c6cd5`, RULINGS 399) and GM8b (`3e248eb`, RULINGS 401) and shots SH7 (`70c125c`, RULINGS 392) merged (file
lists from `git diff --name-only` of each merge against its first parent). They touched these rows of this plan:
`app/yields.ts` (GM8h2); `app/game.ts`, `app/game.test.ts`, `requests.test.ts` and `scene/*` (SH7);
`puzzles/session.test.ts` (GM8a, then GM8b: test only, the forced pin); `build.test.ts` (GM8b; GM8a never held it,
RULINGS 388); `scripts/story/world.test.ts` (GM8a2: one code-list hunk); `explore/controller.ts` (GM8h2); and
`ui/explore/ExploreView.svelte` with `explore.svelte.test.ts` (GM8h2, then the key-set line's GM8a and GM8b: the new
`mech.*` keys). GM6c2's, GM6c4's and GM6d2's never-beside GM8h2 (the paragraph above, RULINGS 375 S3) is spent: GM8h2
merged (`c0bd001`). The prose above (GM8h2 holds `app/yields.ts`, `explore/controller.ts` and `ExploreView.svelte`) and
the rows now agree. **The critical path on `ec3500a`** (recount from the rows; RULINGS 241's order stands): the longest
chain is per-player GM6c1a -> GM6c2 (after GM6c1a and SH7, merged `70c125c`; 12f:614 in
[engine 12f](../engine/12f-order-and-conflicts.md), and the `runtime:` row of the block above, 09e:101) -> GM6c3 -> GM6d1
(after SH8, by launch, 12f:615) -> GM9r (`game.ts`, 12f:625) -> GM6c4 (`story/ch1/world.json`, 12f:683) -> SH9
(`explore/controller.ts`, 12f:608) -> SH11 -> SH12a -> SH12b: **10 lanes**; the mechanics chain is GM8d (or GM9p) -> GM9r
-> the same tail: 7 lanes on the rows, and 9 if GM9d runs before GM8d as RULINGS 402 prefers (GM9p -> GM9d -> GM8d ->
GM9r -> the tail; gm9p-rulings C1: GM9d "after GM8b and GM9p, before GM8d preferred", quoted with its source: GM9d's row
and order are GM9p's docs lane's), still under 10. GM6c1a never runs beside GM9p (`client/scripts/story.ts`, 12f:656), so
the path's head waits while GM9p runs. On `172e47e` the two chains were tied at 10 (RULINGS 378). (Lines of 12f and of
this file as of the tree after this commit.)

Until GM6d2, per-player codes show in documents, item descriptions, ink lines, choices and the tier-3 hint (synthesis
§6.4 item 4), which needs no label on the art.

### Shared files (W4, m9)

**Reconcile revision 1 (P2, P4):** the "Order" block's `reconcile:` rows replace the A(f) / rev. 3 instances in the
rows below (`client/src/app/game.ts`, `client/src/scene/*`, `client/scripts/budget.ts`, `build.test.ts`,
`explore/controller.ts`, `story/ch1/world.json`), as shots I-2 asks engine.md §12 to adopt them; two rows are new:
`client/src/requests.test.ts` (GM3p -> ... -> **GM6c2**, engine.md §12 owns it) and `client/src/api/meta.ts` (LEL,
merged -> **GM6s2**); the `client/src/api/*` row's "entry lever" is merged (LEL, RULINGS 141). **Reconcile
revision 2 (m4, E-P26):** the replacement is now made in the table body itself: the rows of `game.ts` (split into
`game.ts` and `game.test.ts`), `scene/*`, `emit.ts`, `build.test.ts`, `lint.ts`, `story.ts`, `explore/controller.ts`,
`budget.ts`, `story/ch1/world.json` and `api/*` read engine.md §12 as written in its reconcile revision 1
([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)), the rows `requests.test.ts` and `api/meta.ts` are added, and every superseded text is
quoted in §27. The `engine.md:N` cites of the older rows (round 6 numbers) are kept where the row is unchanged and are
re-located at each cut.

**One owner per row (m9).** For every file that lanes of both designs hold, **engine.md §12's "Order and conflicts"
table owns the order**; the rows below mirror its **round-6** table as read on 2026-11-03 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts), with
R-E16, R-E19, R-E23 and R-E25 applied there: A(f) for the animation / shot holders, rev. 3's names as the recorded
instance, E-P14; round 6, r5 m4, E-P15 (b); round 7, E-P16 (e)) with this file's lanes in bold; every `engine.md:N`
here is as read in round 7 and re-located at each cut (m2). A disagreement is settled by engine.md's row and fixed
here, **except a row engine.md has not yet applied from a request of this file** (round 7: none; R-E25's two rows
are applied, [engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts), [engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): such a row would hold as written here until engine.md applies it. A cut that finds
the two tables differing on any file of its lock stops and asks the orchestrator (r4 m3; the STOP rule of "Order";
§14 Q13). Files only this file's lanes hold are owned here.

| File | Holders in order (this file's lanes in bold) |
|---|---|
| `client/src/app/yields.ts`, `yields.test.ts` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): GM1a -> GM2a -> GM3w (`yields.ts` only) -> GM3s -> GM3 -> GM3u -> GM3p -> GM3b -> GM4 -> GM4u -> GM5 -> GM7r -> GM8h -> GM9r; **GM6c2**, **GM6c4**, **GM6d2** by launch, never beside one of these; the later of **GM6c2** / GM8h wires E-P12; the later of **GM6c2** / GM7r wires the countdown zero's non-posting branch to `settle` (round 7, R-E27 (d)); every `session.attempt()` site goes through GM3p's `post(o)` from GM3p on (GM7r / GM8h call it from their first commit; GM6c2 adds `o.trying = true` inside it; round 9, E-P18 (b): R-E28 accepted with GM3p as the lander, [engine §14.2 Answers to per-player.md §12](../engine/14-interface-requests.md#142-answers-to-per-playermd-12) as read, so round 8's "the later lane routes it" and its STOP rule lapse; pin `yields: every attempt starts through post`) Changed by RULINGS 377, 386 (as of `ec3500a`; docs lane `docs-errata-22a`, group B): GM8h2 merged `c0bd001`; the chain reads ... -> GM8h -> **GM8h2** -> GM9r (12f's `app/yields.ts` row). |
| `client/src/app/yield-runtime.ts` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): lever Y (the body move, merged `1c996a7`) -> **GM6c2** (merged `1ba501d`) -> GM9r (merged `c56512a`); no lane of this file holds it (GM6c4 is facade-only, GM6d2's lock excludes it). Changed by RULINGS 171 (as of `c56512a`; docs lane `docs-errata-r1`, group C): RULING 171 (b) G9-I5 - the fifteenth lock path had no holder row here |
| `client/src/app/game.ts` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): LBI, LFL (merged) -> LRB (merged `3c62a86`, RULINGS 157) -> L1 (RULINGS 158; merged `eec24fe`, RULINGS 159) -> GM2a -> GM3w -> SH1 -> SH5a -> SH5b -> SH7 -> **GM6c2** -> **GM6c3** -> **GM6d1** -> GM9r, one at a time (reconcile r2) Changed by RULINGS 381, 392 (as of `ec3500a`; docs lane `docs-errata-22a`, group B): SH7 merged `70c125c`; **GM6c2** is the next holder. |
| `client/src/app/game.test.ts` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): LEL, LBI, LFL (merged) -> LRB (merged `3c62a86`) -> the `game.ts` row's holders that test it (**GM6c2**, **GM6c3**, **GM6d1** among them), in that row's order -> SH12a (reconcile r2) Changed by RULINGS 381, 392 (as of `ec3500a`; docs lane `docs-errata-22a`, group B): SH7 merged `70c125c`. |
| `client/src/puzzles/session.ts`, `session.test.ts` | engine.md §12: GM1c -> GM7r -> GM7g (test) -> GM8h; **GM6c2** never beside GM7r / GM7g / GM8h (E-P10) Changed by RULINGS 394, 396 (as of `ec3500a`; docs lane `docs-errata-22a`, group B): `session.test.ts` gains GM8a (`121f856`) -> GM8b (`3e248eb`), test only (the forced pin; gm8a-rulings S5); `session.ts` has no holder since GM8h. |
| `client/src/scene/*` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): M3c, LHJ (merged) -> GM2a's field -> **GM6a** -> SH1 -> SH4 -> SH5a -> SH5b -> SH6 -> SH7 -> SH8 -> {**GM6d1**, SH9, SH10, SH12a, SH12b, the carried preload-priority lane} one at a time by launch; no `scene/*` lane beside another (reconcile r2) Changed by RULINGS 381, 392 (as of `ec3500a`; docs lane `docs-errata-22a`, group B): SH7 merged `70c125c` (`controller.ts`, `executor.ts`, `render-loop.ts`, their three test files and `shot-view.ts`); SH8 is next, ahead of **GM6d1**. |
| `client/src/world/{types,decode}.ts`, `decode.test.ts` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): GM1c -> GM1d -> GM2b -> GM3c -> **GM6c1a** |
| `client/scripts/story/world.ts` (round 6, R-E25; round 7, E-P16 (d), (e)) | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): GM1a -> GM1b -> GM1c -> GM2b -> GM3c (`WorldTextLine`, the walk over `MECHANIC_TEXTS`); **no lane of this file**, no later lane of either design |
| `client/scripts/story/mechanics/texts.ts` (round 6, R-E25, new; round 7, E-P16 (a), (e)) | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): GM3c only (the types, `KERNEL_TEXT_ROLES`, `TEXTS_LINT`); later lanes import its types; **no lane of this file** (round 6 put GM6d2 here: `MECHANIC_TEXTS` moved to `mechanics/index.ts`) |
| `client/scripts/story/emit.ts` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): GM2b -> GM3b -> GM4g -> GM4 -> **GM6c1a** -> **GM6c1b** -> **GM6d2**; no SH lane holds it (shots §9.14; reconcile r2) |
| `client/scripts/story/build.test.ts` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): GM1d -> GM2b -> GM3b -> GM4g -> GM8a -> GM8b; **GM6c1a**, **GM6c1b** by launch, never beside -> SH12a (reconcile r2) Changed by RULINGS 388, 401 (as of `ec3500a`; docs lane `docs-errata-22a`, group B): the chain reads GM1d -> GM2b -> GM3b -> GM4g -> GM4 (`d695053`) -> GM8b (`3e248eb`); GM8a never held it (RULINGS 388's lock: `build.test.ts` leaves; `gm8a-rulings.md` D13); **GM6c1a**, **GM6c1b** by launch, never beside -> SH12a as above. |
| `client/scripts/story/mechanics/index.ts` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): every module lane in world-chain order (one `MECHANIC_LINTS` line each and, from GM3c on, one `MECHANIC_TEXTS` line each, `null` for a module without texts; GM3c adds `core: null` and the `TEXTS_LINT` line); **GM6c1a** (`VALUES_LINT` and, round 6, `VALUE_TEXTS_LINT`, after GM1d) -> **GM6c1b** (`KEY_LINT`, a `runsFrom: 'story'` entry; R-E23 applied) -> **GM6d2** (`LABELS_LINT` and, round 7, `labels: LABELS_TEXTS`), each by launch, never beside a module lane |
| `client/scripts/story/mechanics/core.ts` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): GM1b (new) -> GM2b (the four `renamed` codes) -> **GM6c1b** (the lift of `world/renamed-puzzles`, E-P13) |
| `client/src/mechanics/data/index.ts` | engine.md §12: GM1b -> GM3c -> GM3 -> GM3b -> GM4 -> GM5 -> GM5f -> GM8i -> GM9p -> **GM6d2** |
| `client/scripts/story/lint.ts` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): **GM1d** (one hunk, `Finding.code`) -> SH12b (the one-line removal of `budget/knot-set`); **no lane of this file** (R-E23 applied; reconcile r2) |
| `client/scripts/story.ts` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts), R-E23 applied): GM1d only if its verify item finds a `Finding.code` reader there, then GM9p (the carry cross-chapter pass); **GM6c1a** (`lintValueTexts`), **GM6c1b** (`lintPuzzleKeys`, the flags), by launch, never beside GM9p; GM6c1a -> GM6c1b (this file's order); SH2 never beside GM1d, GM2b, GM3c, GM9p, **GM6c1a**, **GM6c1b** (reconcile r2) |
| `client/scripts/story/world.test.ts` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): GM1d -> GM2b -> GM3c (round 6: the walk's tests; E-P16 (e)) -> GM9p; **GM6c1b** by launch, never beside (R-E23 applied) Changed by RULINGS 388, 395 (as of `ec3500a`; docs lane `docs-errata-22a`, group B): GM1d -> GM2b -> GM3c -> ... -> GM8i -> **GM8a2** (`27c6cd5`, one code-list hunk; RULINGS 388 S1, 395) -> GM9p; **GM6c1b** by launch, never beside. |
| `client/scripts/story/values.ts`, `client/scripts/story/values.test.ts` | **GM6c1a** (new) -> **GM6c4** (the lift); no later lane (round 6: GM6d2 imports, never edits) |
| `client/src/explore/reconcile.ts`, `explore.test.ts` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): GM1a -> GM1b -> GM2a -> GM2b -> GM3 (test) -> GM5q (test, when it runs) -> GM5f; **GM6c1b** never beside (round 6, r5 m4: + GM5q) -> GM9r (`explore.test.ts` only: the two held-expectation lines `:1654` and `:1658`, which read `['desk_view', ['brass_key', 'medal_sun']]` and `['desk_view', ['brass_key', 'medal_sun'], []]` once GM9r's C5 gives ch1's hall `brass_key`), never beside. Changed by RULINGS 195 (as of `c56512a`; docs lane `docs-errata-r1`, group D)
| `client/src/explore/controller.ts`, `controller.test.ts` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): GM1a -> GM3 (test) -> GM3b -> GM4 -> GM8i -> **GM6c4** -> SH9 (design-shots I-16: `shotImages` in the neighbour preload, one hunk; never beside; reconcile r2) Changed by RULINGS 377, 386 (as of `ec3500a`; docs lane `docs-errata-22a`, group B): GM8i -> **GM8h2** (`c0bd001`) -> **GM6c4** -> SH9. |
| `client/src/ui/explore/ExploreView.svelte`, `explore.svelte.test.ts` | engine.md §12: GM3w -> GM3s -> GM3u -> GM4u -> GM5 -> GM8h -> **GM6c4** (E-P10 adds GM8h) Changed by RULINGS 382, 386, 394, 401 (as of `ec3500a`; docs lane `docs-errata-22a`, group B): GM8h -> **GM8h2** (`c0bd001`) -> **GM6c4**; the key-set line of `explore.svelte.test.ts` also passes GM8a (`121f856`) -> GM8b (`3e248eb`), test only (the new `mech.*` keys; gm8a-rulings S5; `gm8b-mech-sequence/pack-carries.md` section 5.2). |
| `client/src/ui/explore-view.svelte.ts`, the other `ui/explore/**` files | engine.md §12: GM3w -> GM3s -> GM3u -> GM4u -> GM5 -> **GM6c4** |
| `client/scripts/budget.ts`, `budget.test.ts` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): M3c, LEL, LFL (merged) -> {SH3a, GM3s} by launch, never beside -> SH3b (the sheet helper, `LABELS_BOUND`) -> GM4g -> GM7p -> **GM6d2** -> SH12b (`knotRows`, never beside) (reconcile r2; design-shots I-2 with engine.md's one change) |
| `story/ch1/world.json` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): GM1d -> GM3b -> GM4u -> GM9r -> **GM6c4** -> **GM6d2**, one at a time; every holder's cut checks design-shots I-18 (`gate`'s `"closeup": null`, `:49`; its `onFail` `manor_gate_forced`, `:97`; Changed by RULINGS 172 (as of `c56512a`; docs lane `docs-errata-r1`, group E)); SH11 reads it, no SH lane edits it (reconcile r2) |
| `story/locales/en/ch1.json` (round 6, r5 m4) | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): GM4u (the demo view's title and labels) -> GM9r (the carried item's texts) -> **GM6c4** (the drawer's clue and hints) -> **GM6d2** (the label's en), by launch, never beside |
| `client/src/ui/state.svelte.ts` | engine.md §12: GM3s (one field and the slot types); **GM6c3** by launch |
| `client/src/ui/App.svelte` | engine.md §12: GM3w -> GM3s; then **GM6t** (one prop) |
| `client/src/i18n/{ru,en}.ts` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): none; **no lane of this file** from round 4 (GM6c2's strings live in `i18n/values.ts`, r3 W1; R-E19 applied) |
| `client/src/i18n/values.ts` | **GM6c2** (new) |
| `client/e2e/helpers.ts` | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): GM2a (body literals) -> GM8d; **GM6c4** -> **GM6d2** by launch, never beside |
| `client/e2e/puzzles.spec.ts` | L15b (merged `fbcfd38`; the file is new there) -> LFU3 (merged `48bc82a`) -> the Q67 fix (merged `4f26e8e`) -> GM9r (merged `c56512a`); no lane of this file holds it and no later lane edits it (GM6c4 never touched it); GM9r's C5 changed one expectation line, `:145` -> `.toEqual({ room: 'study', held: ['brass_key', 'medal_sun'] })` (RULING 195 (c)); engine.md §12 has no row for this file, so there is no order to disagree with. Changed by RULINGS 195, 210 (as of `be34408`; docs lane `docs-errata-r2`, group D): the row is new - RULING 195 (c) put the file in GM9r's lock and RULING 210 (d) records the missing holder row |
| `client/e2e/values.spec.ts` | **GM6c4** -> **GM6d2**; no SH lane edits it, and SH10's `e2e full` runs it: GM6d2's zoom predicate holds under GM4's scaling zoom and SH10's push + dissolve (reconcile r2, m5), so the two lanes need no order on this file |
| `client/src/ui/typewriter.ts`, `ui/{DialogueBox,Choices,Backlog}.svelte` | **GM6c3**; an overlay half's lanes by launch, if one is ruled (orchestrator Q6) |
| `client/src/ui/Toast.svelte`, `ui/screens.svelte.test.ts`, `ui/toast-motion.ts` | **GM6t** |
| `client/src/api/*` (generated `api.ts`, `decode.ts`, `endpoints.ts`, their tests and fixtures) | LEL (merged `7b37278`, RULINGS 141) -> **GM6s2**; LRB (merged `3c62a86`) left `client/src/api/**` untouched (`lrb-reload-bounds/spec.md:54`, critique_perplayer_r1) (reconcile r2) |
| `client/src/api/meta.ts` | LEL (merged) -> **GM6s2** (`META_KINDS`' `value_changed` row; reconcile r1, listed as a row in r2) |
| `client/src/requests.test.ts` (new by GM3p) | engine.md §12 ([engine §12 Order and conflicts](../engine/12f-order-and-conflicts.md#order-and-conflicts)): GM3p -> {**GM6c2** (E-P23 (a)), SH7 (its `scene/motion/` `import()` row, if GM3p has merged), every later lane that adds a start or a `HOST_WAITS` row} by launch; **this file: never beside** (engine.md's "disjoint rows may run beside" is not taken: the lane rule is never two lanes on one file at once; R-E35) Changed by RULINGS 381, 392 (as of `ec3500a`; docs lane `docs-errata-22a`, group B): SH7 merged `70c125c` (its `scene/motion/` `import()` row). |
| `server/src/content.rs`, `server/tests/it/content.rs` | M3s by launch, never beside **GM6k** -> **GM6s1** (`it/content.rs` only if touched) -> **GM6s2** |
| `server/src/db/puzzles.rs`, `puzzles/mod.rs`, `api/puzzles.rs` | **GM6k** -> **GM6s1** -> **GM6s2** |
| `server/tests/it/refunds.rs`, `db/economy.rs`, `api/cards.rs` | LRF (merged `a93fe54`) -> **GM6k** |
