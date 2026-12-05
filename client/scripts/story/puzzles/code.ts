// The `code` lock's lint half (engine plan §7.1 "BUILD"; build only, no node:*): its source `solution`'s rules, and
// the per-player domain half (per-player §4) the values lint and the build's server mirror share.
import { CODE_RULES } from '../../../src/puzzles/rules/code.ts';
import type { CodeParams } from '../../../src/puzzles/rules/code.ts';
import { shapeProblem } from '../../../src/puzzles/rules/index.ts';
import type { ServerDomain } from '../../../src/world/types.ts';
import type { PuzzleTypeLint } from './index.ts';

/** `MAX_ANSWER_LEN` (server/src/puzzles/mod.rs:34). */
const MAX_ANSWER_LEN = 64;
/** The largest `answerMax` / `answerLen` of an all-distinct domain (server/src/puzzles/values.rs). */
const DISTINCT_MAX_VALUE = 15;
const DISTINCT_MAX_LEN = 16;

/**
 * `check_shape` of server/src/puzzles/values.rs, in the server's order and with its refusals: null when `d` fits a
 * puzzle of `shape`, else why not. The ranges themselves are the author's; nothing here reads a value.
 */
export function domainShapeProblem(d: ServerDomain, shape: { len: number; max: number }): string | null {
  if (shape.len === 0 || shape.len > MAX_ANSWER_LEN) {
    return 'answerLen is outside 1..=MAX_ANSWER_LEN'; // the server's own text (values.rs `check_shape`)
  }
  if (d.positions.length !== shape.len) {
    return 'positions do not match answerLen';
  }
  if (d.positions.some(([lo, hi]) => lo > hi)) {
    return "a position's lo is above its hi";
  }
  if (d.positions.some(([, hi]) => hi > shape.max)) {
    return "a position's hi is above answerMax";
  }
  if (d.exclude.some((e) => e.length !== shape.len)) {
    return 'an exclude does not match answerLen';
  }
  if (d.exclude.some((e) => e.some((x) => x > shape.max))) {
    return 'an exclude entry is above answerMax';
  }
  if (d.distinct && (shape.max > DISTINCT_MAX_VALUE || shape.len > DISTINCT_MAX_LEN)) {
    return `distinct needs answerMax <= ${DISTINCT_MAX_VALUE} and answerLen <= ${DISTINCT_MAX_LEN}`;
  }
  return null;
}

/** `v` has one entry per position, each in its range, and all distinct when `distinct` (values.rs `in_ranges`). */
function inRanges(d: ServerDomain, v: readonly number[]): boolean {
  return (
    v.length === d.positions.length &&
    v.every((x, i) => {
      const range = d.positions[i];
      return range !== undefined && range[0] <= x && x <= range[1];
    }) &&
    (!d.distinct || new Set(v).size === v.length)
  );
}

/** The tuples of the ranges whose entries are all distinct (values.rs `distinct_tuples`): a count over the masks used. */
function distinctTuples(positions: ReadonlyArray<readonly [number, number]>): bigint {
  const masks = 1 << (DISTINCT_MAX_VALUE + 1);
  let ways: bigint[] = new Array<bigint>(masks).fill(0n);
  ways[0] = 1n;
  for (const [lo, hi] of positions) {
    const next: bigint[] = new Array<bigint>(masks).fill(0n);
    for (let mask = 0; mask < masks; mask += 1) {
      const count = ways[mask] ?? 0n;
      if (count === 0n) {
        continue;
      }
      for (let v = lo; v <= hi; v += 1) {
        const bit = 1 << v;
        if ((mask & bit) === 0) {
          next[mask | bit] = (next[mask | bit] ?? 0n) + count;
        }
      }
    }
    ways = next;
  }
  return ways.reduce((sum, count) => sum + count, 0n);
}

/**
 * The domain's size and the product of its ranges (values.rs `Domain::parse`), in bigint as the server's u128: the
 * excludes deduplicated, and only those that lie in the domain subtracted. `shape` bounds the all-distinct count,
 * which exists only within the server's caps; a domain beyond them is refused by `domainShapeProblem` before
 * anything counts it.
 */
export function domainSize(d: ServerDomain, shape: { len: number; max: number }): { size: bigint; product: bigint } {
  const product = d.positions.reduce((p, [lo, hi]) => p * (BigInt(Math.max(hi - lo, 0)) + 1n), 1n);
  const tuples = d.distinct && shape.max <= DISTINCT_MAX_VALUE && shape.len <= DISTINCT_MAX_LEN ? distinctTuples(d.positions) : product;
  const seen = new Set<string>();
  let excluded = 0;
  for (const e of d.exclude) {
    const key = e.join(',');
    if (!seen.has(key) && inRanges(d, e)) {
      seen.add(key);
      excluded += 1;
    }
  }
  const out = BigInt(excluded);
  return { size: tuples > out ? tuples - out : 0n, product };
}

/**
 * The server's acceptance bound (values.rs `MIN_ACCEPTANCE`, 1/16 of the position product): below it a rejection draw
 * would take too long. The one place the bound is written, so the type's half and the vectors test share it.
 */
export function acceptanceHolds(size: bigint, product: bigint): boolean {
  return size * 16n >= product;
}

export const CODE_LINT = Object.freeze({
  /** Null when `s` is a valid solution: shape, range, and different from `initial` (lint `world/solution`). */
  validateSolution(p: CodeParams, s: readonly number[]): string | null {
    const shape = shapeProblem(s, CODE_RULES.answerShape(p));
    if (shape !== null) {
      return shape;
    }
    return s.every((d) => d === 0) ? 'the solution equals the initial state (all zeros)' : null;
  },
  /**
   * Per-player: null when the emitted domain `d` fits a `code` of `p` (the server's `check_shape` and its acceptance
   * bound), else the server's own refusal. The floor of 1,000 values is the values lint's own rule.
   */
  domainFits(p: CodeParams, d: ServerDomain): string | null {
    const shape = CODE_RULES.answerShape(p);
    const problem = domainShapeProblem(d, shape);
    if (problem !== null) {
      return problem;
    }
    const { size, product } = domainSize(d, shape);
    return acceptanceHolds(size, product) ? null : 'too sparse to draw';
  },
  // A commit type's goal is its one source `solution`, which the server compares by equality (X5).
  countSolutions: (): 1 => 1,
  // Its `world/solution*` codes are the core's (LINT_CODES).
  codes: {},
}) satisfies PuzzleTypeLint<CodeParams>;
