// The `path` puzzle's build half (engine plan §7.1 "BUILD", §7.4; GM7p D4, D5, D7): the bounded search, the solution
// check, and the three equalities of H1 that keep a drawn path from ever posting what the server does not hold.
import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import { PATH_PLAY, advance, touch } from '../../../src/puzzles/play/path.ts';
import { PUZZLE_TYPES, instanceOf, shapeProblem } from '../../../src/puzzles/rules/index.ts';
import type { PuzzleTypeData, PuzzleTypes } from '../../../src/puzzles/rules/index.ts';
import { PATH_RULES } from '../../../src/puzzles/rules/path.ts';
import type { PathParams } from '../../../src/puzzles/rules/path.ts';
import { decodeAssetCatalog } from '../../../src/story/catalog.ts';
import type { AssetCatalog } from '../../../src/story/catalog.ts';
import type { ChapterId, PuzzleLocalId } from '../../../src/story/staging.ts';
import { decodeWorldSource, toServer } from '../../../src/world/decode.ts';
import type { SourceChapter } from '../lint.ts';
import { reachFindings } from '../mechanics/clues.ts';
import type { WorldLintInput } from '../mechanics/index.ts';
import { PUZZLE_LINTS } from './index.ts';
import type { PuzzleTypeLint } from './index.ts';
import { PATH_LINT, PATH_SEARCH_STEPS, countPaths, searchPaths } from './path.ts';
import { answerLenFindings } from './shape.ts';

/** 3 x 2, ends 0 and 3: `0 1 2 / 3 4 5`; one path, 0 1 2 5 4 3. */
const P32: PathParams = { cols: 3, rows: 2, ends: [0, 3], blocked: [] };
/** 3 x 2, ends 0 and 5: one path, 0 3 4 1 2 5. */
const P32_WRAP: PathParams = { cols: 3, rows: 2, ends: [0, 5], blocked: [] };
/** 3 x 3, ends 0 and 8: two paths, 0 1 2 5 4 3 6 7 8 and 0 3 6 7 4 1 2 5 8. */
const P33: PathParams = { cols: 3, rows: 3, ends: [0, 8], blocked: [] };
/** 3 x 3, ends 1 and 0, the centre blocked: one path around the ring, 0 3 6 7 8 5 2 1. */
const P33_RING: PathParams = { cols: 3, rows: 3, ends: [1, 0], blocked: [4] };
/** 2 x 2, ends 0 and 3: both ends on one colour of an even grid, so no path (the parity check). */
const P22_PARITY: PathParams = { cols: 2, rows: 2, ends: [0, 3], blocked: [] };
/** 3 x 3, ends 0 and 8, 4 and 5 blocked: the parity holds, but cell 2's only open neighbour is 1 (walled in). */
const P33_DEAD: PathParams = { cols: 3, rows: 3, ends: [0, 8], blocked: [4, 5] };
/**
 * 4 x 4, ends 0 and 3, 5 and 6 blocked: the parity holds, but 1 and 2 are a corridor between the two ends, so no line
 * through every cell exists; the search needs 61 extensions to exhaust it.
 */
const P44_CORRIDOR: PathParams = { cols: 4, rows: 4, ends: [0, 3], blocked: [5, 6] };
/**
 * The bound's instance on the largest decode-legal grid: 47 open cells, both ends on the majority colour (the parity
 * holds), but cell 6's only open neighbour is 5, so no path exists, and an unpruned search walks until its bound.
 */
const P77_BOUND: PathParams = { cols: 7, rows: 7, ends: [0, 48], blocked: [13, 24] };

test('path: solve finds the one path from the lower-index end', () => {
  expect(PATH_LINT.solve(P32)).toEqual([0, 1, 2, 5, 4, 3]);
  // The ends' listed order does not matter: the path starts at the lower index.
  expect(PATH_LINT.solve({ ...P32, ends: [3, 0] })).toEqual([0, 1, 2, 5, 4, 3]);
  expect(PATH_LINT.solve(P32_WRAP)).toEqual([0, 3, 4, 1, 2, 5]);
  expect(PATH_LINT.solve(P33_RING)).toEqual([0, 3, 6, 7, 8, 5, 2, 1]);
  // No path: by the parity, and by a walled-in cell the search exhausts.
  expect(PATH_LINT.solve(P22_PARITY)).toBeNull();
  expect(PATH_LINT.solve(P33_DEAD)).toBeNull();
  expect(searchPaths(P22_PARITY)).toEqual({ paths: [], complete: true, steps: 0 });
  expect(searchPaths(P33_DEAD)).toMatchObject({ paths: [], complete: true });
  // Whatever it returns reaches, in the play half's own rule, and is its canonical form.
  for (const p of [P32, P32_WRAP, P33_RING, P33]) {
    const s = PATH_LINT.solve(p);
    expect(s, JSON.stringify(p)).not.toBeNull();
    expect(PATH_PLAY.reached(p, s ?? []), JSON.stringify(p)).toBe(true);
    expect(PATH_PLAY.canonical(p, s ?? []), JSON.stringify(p)).toEqual(s);
  }
});

test('path: countSolutions counts canonical paths up to two', () => {
  expect(PATH_LINT.countSolutions(P22_PARITY, 2)).toBe(0);
  expect(PATH_LINT.countSolutions(P33_DEAD, 2)).toBe(0);
  // One line, drawn either way, counts once.
  expect(PATH_LINT.countSolutions(P32, 2)).toBe(1);
  expect(PATH_LINT.countSolutions({ ...P32, ends: [3, 0] }, 2)).toBe(1);
  expect(PATH_LINT.countSolutions(P32_WRAP, 2)).toBe(1);
  expect(PATH_LINT.countSolutions(P33_RING, 2)).toBe(1);
  expect(PATH_LINT.countSolutions(P33, 2)).toBe(2);
  expect(searchPaths(P33).paths).toEqual([
    [0, 1, 2, 5, 4, 3, 6, 7, 8],
    [0, 3, 6, 7, 4, 1, 2, 5, 8],
  ]);
});

test('path: a search past its bound stops, never hangs', () => {
  // The bound on a small instance first: a budget below what the exhaustive search needs answers null, and the same
  // search without a bound answers its count. A search with no bound fails here, before the 7 x 7 below runs.
  const full = searchPaths(P44_CORRIDOR, Number.POSITIVE_INFINITY);
  expect(full.complete).toBe(true);
  expect(full.paths).toEqual([]);
  expect(full.steps).toBeGreaterThan(20);
  expect(countPaths(P44_CORRIDOR, Number.POSITIVE_INFINITY)).toBe(0);
  expect(searchPaths(P44_CORRIDOR, 20)).toEqual({ paths: [], complete: false, steps: 20 });
  expect(countPaths(P44_CORRIDOR, 20)).toBeNull();
  // A path found before the bound counts for solve, and the count stays unknown.
  const twoAtBound = searchPaths(P33, searchPaths(P33, Number.POSITIVE_INFINITY).steps - 1);
  expect(twoAtBound.paths).toHaveLength(1);
  expect(twoAtBound.complete).toBe(false);
  // The bound's instance on 7 x 7, at the shipped bound: stopped, not hung (its time per instance is in the lane's
  // report).
  expect(PATH_SEARCH_STEPS).toBe(1_000_000);
  expect(PATH_LINT.countSolutions(P77_BOUND, 2)).toBeNull();
  expect(PATH_LINT.solve(P77_BOUND)).toBeNull();
  expect(searchPaths(P77_BOUND, PATH_SEARCH_STEPS)).toMatchObject({ paths: [], complete: false, steps: PATH_SEARCH_STEPS });
});

test('path: the solution check refuses a reversed path and any other', () => {
  const v = (p: PathParams, s: readonly number[]): string | null => PATH_LINT.validateSolution(p, s);
  expect(v(P32, [0, 1, 2, 5, 4, 3])).toBeNull();
  // R8b: the reversed path is the same line, but the server compares the posted canonical form by equality.
  expect(v(P32, [3, 4, 5, 2, 1, 0])).toBe(
    'the solution is written from its higher-index end: a path is posted from its lower-index end, [0, 1, 2, 5, 4, 3]',
  );
  expect(v(P32, [0, 1, 4, 3])).toBe("the solution is not the path's solve [0, 1, 2, 5, 4, 3]");
  expect(v(P33_RING, [0, 3, 6, 7, 8, 5, 2, 1])).toBeNull();
  expect(v(P33_RING, [1, 2, 5, 8, 7, 6, 3, 0])).toContain('higher-index end');
  // No path, two paths: the reach pass reports them; this check adds nothing whatever the solution.
  expect(v(P33_DEAD, [0, 1, 2])).toBeNull();
  for (const s of [[0, 1, 2, 5, 4, 3, 6, 7, 8], [0, 3, 6, 7, 4, 1, 2, 5, 8], [8, 7, 6, 3, 4, 5, 2, 1, 0], [1, 2, 3]]) {
    expect(v(P33, s), JSON.stringify(s)).toBeNull();
  }
});

test("path: the posted answer has the instance's shape and the server's length", () => {
  const samples: readonly PathParams[] = [P32, P32_WRAP, P33_RING, P33, { cols: 4, rows: 4, ends: [0, 3], blocked: [] }, { cols: 2, rows: 7, ends: [0, 1], blocked: [] }];
  for (const p of samples) {
    const s = PATH_LINT.solve(p);
    if (s === null) {
      throw new Error(`expected a path for ${JSON.stringify(p)}`);
    }
    // H1 (1): the shape's length is every solution's length, and the solve fits the instance the session builds.
    expect(s.length, JSON.stringify(p)).toBe(PATH_RULES.answerShape(p).len);
    expect(shapeProblem(s, instanceOf(PATH_RULES, p).shape), JSON.stringify(p)).toBeNull();
  }
  // What the server receives: through the fixture seam, so the type need not be registered for the build to emit it.
  const types: PuzzleTypes = [PATH_RULES, ...PUZZLE_TYPES];
  const fuse = {
    type: 'path',
    title: { id: 'ch1.fuse.0001', ru: 'Щиток' },
    prompt: { id: 'ch1.fuse.0002', ru: 'Провод' },
    closeup: null,
    params: { cols: 3, rows: 3, ends: [1, 0], blocked: [4] },
    maxAttempts: null,
    giveUp: false,
    solution: [0, 3, 6, 7, 8, 5, 2, 1],
    hints: [],
  };
  const src = decodeWorldSource({ format: 1, items: {}, docs: {}, sections: {}, puzzles: { fuse } }, { types });
  if (!src.ok) {
    throw new Error(`expected the world to decode: ${JSON.stringify(src.error)}`);
  }
  const decoded = src.value.puzzles['fuse' as PuzzleLocalId];
  const server = toServer(src.value, {}, 'ch1' as ChapterId, undefined, { types }).puzzles['fuse' as PuzzleLocalId];
  if (decoded === undefined || server === undefined) {
    throw new Error('expected the fuse puzzle in both');
  }
  const params = PATH_RULES.decodeParams(fuse.params);
  if (!params.ok) {
    throw new Error(`expected the fuse params to decode: ${params.error}`);
  }
  expect(server.answerLen).toBe('solution' in server ? server.solution.length : -1);
  expect('solution' in server ? server.solution : null).toEqual(PATH_LINT.solve(params.value));
  expect(PATH_LINT.validateSolution(params.value, decoded.solution ?? [])).toBeNull();
});

test('path: every drawn answer that reaches the end posts the solve', () => {
  // H1 (3), D4: every answer the step rules can draw from an empty path that reaches posts `solve`, both ways.
  for (const p of [P32, P33_RING]) {
    const seen = new Set<string>(['[]']);
    const queue: (readonly number[])[] = [[]];
    const reachedFrom = new Set<number>();
    let reached = 0;
    for (let a = queue.shift(); a !== undefined; a = queue.shift()) {
      if (PATH_PLAY.reached(p, a)) {
        reached++;
        reachedFrom.add(a[0] ?? -1);
        expect(PATH_PLAY.canonical(p, a), JSON.stringify(a)).toEqual(PATH_LINT.solve(p));
      }
      for (let c = 0; c < p.cols * p.rows; c++) {
        for (const next of [touch(p, a, c), advance(p, a, c)]) {
          if (next !== null && !seen.has(JSON.stringify(next))) {
            seen.add(JSON.stringify(next));
            queue.push(next);
          }
        }
      }
    }
    // Drawn from each end, and the walk was not vacuous.
    expect(reached, JSON.stringify(p)).toBe(2);
    expect([...reachedFrom].sort((x, y) => x - y), JSON.stringify(p)).toEqual([...p.ends].sort((x, y) => x - y));
    expect(seen.size, JSON.stringify(p)).toBeGreaterThan(10);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// GM7p's reach lints on a path world (engine plan §7.4, 12e:66-69), through a one-puzzle world's per-world input.

/** The committed asset catalog: a per-world pass's input carries it (these passes read none of it). */
function committedCatalog(): AssetCatalog {
  const text = readFileSync(new URL('../../../../assets/catalog.json', import.meta.url), 'utf8');
  const catalog = decodeAssetCatalog(JSON.parse(text.startsWith(String.fromCharCode(0xfeff)) ? text.slice(1) : text));
  if (!catalog.ok) {
    throw new Error('invariant: the committed catalog decodes');
  }
  return catalog.value;
}
const CATALOG = committedCatalog();

/**
 * A world whose one puzzle `fuse` has `type`, `params` and `maxAttempts`, decoded with `types` (the real registry by
 * default), as a per-world pass's input; its line lookup numbers each path in the order it is first asked for.
 */
function fuseInput(params: unknown, type = 'path', types: PuzzleTypes = PUZZLE_TYPES, maxAttempts: number | null = null): WorldLintInput {
  const fuse = {
    type,
    title: { id: 'ch1.fuse.0001', ru: 'Щиток' },
    prompt: { id: 'ch1.fuse.0002', ru: 'Провод' },
    closeup: null,
    params,
    maxAttempts,
    giveUp: false,
    solution: [0],
    hints: [],
  };
  const text = `${JSON.stringify({ format: 1, items: {}, docs: {}, sections: {}, puzzles: { fuse } }, null, 2)}\n`;
  const r = decodeWorldSource(JSON.parse(text), { types });
  if (!r.ok) {
    throw new Error(`invariant: the fixture decodes: ${JSON.stringify(r.error)}`);
  }
  const asked: string[] = [];
  const line = (path: string): number => {
    const i = asked.indexOf(path);
    return i >= 0 ? i + 1 : asked.push(path);
  };
  const chapter: SourceChapter = { id: 'ch1' as ChapterId, paid: false, entry: 'ch1/main.ink' }; // a fixture chapter id
  return { chapter, file: 'story/ch1/world.json', text, world: r.value, catalog: CATALOG, knots: null, yielded: null, declared: new Map(), line, moduleLines: new Map() };
}

test('story: a 49-cell path passes the answer bound', () => {
  // A wiring pin (12e:66-67): GM1d's answer bound reads a reach type's length from its lint half's `solve`, through the
  // real registries; the largest decode-legal path (7 x 7, nothing blocked) posts 49 entries, within the bound of 64.
  const p49: PathParams = { cols: 7, rows: 7, ends: [0, 48], blocked: [] };
  // The fixture through the search proper, bounded: its snake is the first path found.
  expect(searchPaths(p49).paths[0]?.length).toBe(49);
  expect(answerLenFindings(fuseInput(p49))).toEqual([]);
  // The positive control: the real registries with only `solve` overridden to post 65 entries are refused at the bound.
  const long = { ...PUZZLE_LINTS, path: { ...PATH_LINT, solve: () => Array.from({ length: 65 }, () => 0) } };
  expect(answerLenFindings(fuseInput(p49), long).map((f) => [f.code, f.message])).toEqual([
    ['world/answer-len', "puzzle 'fuse' posts 65 entries: 1..64 (the server refuses longer, §7.4)"],
  ]);
});

/** A fixture reach type that starts reached: one cell, lit at the start. */
const GLOW: PuzzleTypeData<'glow', null> = Object.freeze({
  type: 'glow',
  check: 'reach',
  goal: 'shown',
  presentation: 'overlay',
  wrong: 'none',
  commit: 'control',
  decodeParams: (raw: unknown) => (JSON.stringify(raw) === '{}' ? ({ ok: true, value: null } as const) : ({ ok: false, error: 'a glow has {}' } as const)),
  answerShape: () => ({ len: 1, max: 1 }),
  initial: () => [1],
  startShown: () => null,
});
const GLOW_LINT: PuzzleTypeLint<null> = { solve: () => [1], reached: (_p, a) => a[0] === 1, canonical: (_p, a) => a, countSolutions: () => 1 };

test('story: a reach puzzle reached at its start is refused', () => {
  // N6 (12e:67-69): a device seeded at its goal would post before any input.
  const types: PuzzleTypes = [...PUZZLE_TYPES, GLOW];
  const lints = { ...PUZZLE_LINTS, glow: GLOW_LINT };
  const input = fuseInput({}, 'glow', types);
  expect(reachFindings(input, lints, types)).toEqual([
    {
      code: 'world/reach-solution',
      severity: 'E',
      file: 'story/ch1/world.json',
      line: input.line('puzzles.fuse.params'),
      message: "puzzle 'fuse' (glow) is reached at its start: it would post before any input (§7.4)",
    },
  ]);
  // The control: the same type starting unlit.
  const unlit: PuzzleTypes = [...PUZZLE_TYPES, { ...GLOW, initial: () => [0] }];
  expect(reachFindings(fuseInput({}, 'glow', unlit), lints, unlit)).toEqual([]);
});

test('story: a seeded reached/solve mismatch is refused', () => {
  // N4 (R8, R8b): a lint half whose `solve` the play half's own rule refuses, or does not orient, is refused.
  const input = fuseInput({ cols: 3, rows: 2, ends: [0, 3], blocked: [] });
  expect(reachFindings(input)).toEqual([]);
  const messages = (solve: () => readonly number[]): string[] =>
    reachFindings(input, { ...PUZZLE_LINTS, path: { ...PATH_LINT, solve } }).map((f) => `${f.code}: ${f.message}`);
  expect(messages(() => [3, 4, 5, 2, 1, 0])).toEqual([
    "world/reach-solution: puzzle 'fuse' (path): its solve [3, 4, 5, 2, 1, 0] is not canonical: the device posts [0, 1, 2, 5, 4, 3] (R8b)",
  ]);
  expect(messages(() => [0, 1])).toEqual(["world/reach-solution: puzzle 'fuse' (path): its solve [0, 1] does not reach its goal by the device's own rule (R8)"]);
  // A lint half without the hooks is refused, and no solution at all is one finding.
  expect(reachFindings(input, { ...PUZZLE_LINTS, path: { countSolutions: () => 1 } }).map((f) => f.message)).toEqual([
    "puzzle 'fuse' (path): its type's lint half has no solve, reached or canonical (§7.4)",
  ]);
  expect(reachFindings(fuseInput({ cols: 2, rows: 2, ends: [0, 3], blocked: [] })).map((f) => `${f.code}: ${f.message}`)).toEqual([
    "world/reach-solution: puzzle 'fuse' (path) has no solution: no answer reaches its goal (§7.4)",
  ]);
  // A search stopped at its bound is world/unique-solution's alone.
  expect(reachFindings(fuseInput({ cols: 7, rows: 7, ends: [0, 48], blocked: [13, 24] })).map((f) => `${f.code}: ${f.message}`)).toEqual([
    "world/unique-solution: puzzle 'fuse' (path): the solution search stopped at its bound before it proved one solution (§7.4)",
  ]);
});

test('story: a reach type with a local wrong state may set maxAttempts', () => {
  // world/attempts-without-wrong keys on the type's wrong state, not on its check: 07:534's `sequence` (GM8b) is a reach
  // type that counts its wrong presses locally against maxAttempts, so its count moves.
  const lints = { ...PUZZLE_LINTS, glow: GLOW_LINT, chime: GLOW_LINT };
  // The control: a reach type with no wrong answer (unlit at its start, so nothing else is found).
  const glowTypes: PuzzleTypes = [...PUZZLE_TYPES, { ...GLOW, initial: () => [0] }];
  expect(reachFindings(fuseInput({}, 'glow', glowTypes, 3), lints, glowTypes).map((f) => f.code)).toEqual(['world/attempts-without-wrong']);
  const chimeTypes: PuzzleTypes = [...PUZZLE_TYPES, { ...GLOW, type: 'chime', wrong: 'local', initial: () => [0] }];
  expect(reachFindings(fuseInput({}, 'chime', chimeTypes, 3), lints, chimeTypes)).toEqual([]);
});

test('story: a lint half that lacks any one reach hook is a finding', () => {
  // Each hook is checked on its own: a half lacking only one is refused as a finding, never a throw at the missing
  // hook's first call. The all-absent half above is caught by whichever of the three checks survives.
  const input = fuseInput({ cols: 3, rows: 2, ends: [0, 3], blocked: [] });
  const { solve: _solve, ...noSolve } = PATH_LINT;
  const { reached: _reached, ...noReached } = PATH_LINT;
  const { canonical: _canonical, ...noCanonical } = PATH_LINT;
  for (const [hook, half] of Object.entries({ solve: noSolve, reached: noReached, canonical: noCanonical })) {
    expect(reachFindings(input, { ...PUZZLE_LINTS, path: half }).map((f) => f.message), `a half without ${hook}`).toEqual([
      "puzzle 'fuse' (path): its type's lint half has no solve, reached or canonical (§7.4)",
    ]);
  }
});
