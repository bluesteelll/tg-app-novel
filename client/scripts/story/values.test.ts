// The per-player build half's tests (per-player §4): the emitted domain of a type whose device shows no full-length
// configuration before input, and the rules on the mark. This file's later commits add the text rules' tests beside it.
import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import { CODE_RULES } from '../../src/puzzles/rules/code.ts';
import type { CodeParams } from '../../src/puzzles/rules/code.ts';
import { PUZZLE_TYPES } from '../../src/puzzles/rules/index.ts';
import type { PuzzleTypeData, PuzzleTypes } from '../../src/puzzles/rules/index.ts';
import { decodeAssetCatalog } from '../../src/story/catalog.ts';
import type { AssetCatalog } from '../../src/story/catalog.ts';
import type { ChapterId, PuzzleLocalId } from '../../src/story/staging.ts';
import { decodeWorldSource, toServer } from '../../src/world/decode.ts';
import type { ServerDomain } from '../../src/world/types.ts';
import type { SourceChapter } from './lint.ts';
import { MECHANIC_LINTS } from './mechanics/index.ts';
import type { WorldLintInput } from './mechanics/index.ts';
import { acceptanceHolds, domainSize } from './puzzles/code.ts';
import { ENTROPY_FLOOR, VALUES_CODES, VALUES_LINT, VALUE_TEXT_CODES } from './values.ts';

/** A fixture type whose device shows no full-length configuration before input: `startShown` is null. */
const CHIME: PuzzleTypeData<string, unknown> = Object.freeze({
  type: 'chime',
  check: 'commit',
  goal: 'secret',
  presentation: 'overlay',
  wrong: 'posted',
  commit: 'control',
  decodeParams: (raw: unknown) => ({ ok: true, value: raw }) as const,
  answerShape: () => ({ len: 3, max: 9 }),
  initial: () => [0, 0, 0],
  startShown: () => null,
});

const t = (id: string, ru: string): { id: string; ru: string } => ({ id, ru });

test('values: a null startShown adds no exclude', () => {
  // A pin: green on arrival, seen red on the mutation "`startShown` is always appended".
  const raw = {
    format: 1,
    items: {},
    docs: {},
    sections: {},
    puzzles: {
      chime: {
        type: 'chime',
        title: t('ch1.chime.t1tl', 'Колокольчики'),
        prompt: t('ch1.chime.p1rm', 'Три звона.'),
        closeup: null,
        params: {},
        maxAttempts: null,
        giveUp: false,
        perPlayer: { positions: [[0, 9], [0, 9], [0, 9]], distinct: false, exclude: [[1, 2, 3]] },
        hints: [],
      },
    },
  };
  const types = [...PUZZLE_TYPES, CHIME];
  const r = decodeWorldSource(raw, { types });
  if (!r.ok) {
    throw new Error(`invariant: the fixture decodes with its types: ${JSON.stringify(r.error)}`);
  }
  const entry = toServer(r.value, {}, 'ch1' as ChapterId, undefined, { types }).puzzles['chime' as PuzzleLocalId];
  // The type shows no start configuration, so the emitted domain keeps exactly the source's excludes.
  expect(entry !== undefined && 'perPlayer' in entry ? entry.perPlayer.exclude : null).toEqual([[1, 2, 3]]);
});

// ---------------------------------------------------------------------------------------------------------------
// The rules on the mark (per-player §4): driven through `VALUES_LINT.lint(input)` with a `WorldLintInput` fixture.

const BOM = String.fromCharCode(0xfeff);

/** A repo file as text, its path from the repo root (as build.test.ts reads them). */
function readRepo(path: string): string {
  return readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
}

/** The committed asset catalog: `WorldLintInput` carries one, and no rule of this file reads it. */
const CATALOG: AssetCatalog = (() => {
  const text = readRepo('assets/catalog.json');
  const decoded = decodeAssetCatalog(JSON.parse(text.startsWith(BOM) ? text.slice(1) : text));
  if (!decoded.ok) {
    throw new Error(`invariant: the committed catalog decodes: ${JSON.stringify(decoded.error)}`);
  }
  return decoded.value;
})();

/** A chapter story/chapters.json lists. */
const LISTED: SourceChapter = { id: 'ch1' as ChapterId, paid: false, entry: 'ch1/main.ink' };
/** A chapter no list holds: the runtime rule reads no chapter list (§3.2), so it refuses this one the same way. */
const UNLISTED: SourceChapter = { id: 'ch9' as ChapterId, paid: false, entry: 'ch9/main.ink' };

/** A mark's keys; an absent key is the decoder's default (the answer shape's full range, not distinct, no excludes). */
type Mark = { readonly positions?: ReadonlyArray<readonly [number, number]>; readonly distinct?: boolean; readonly exclude?: ReadonlyArray<readonly number[]> };

/**
 * A world whose one puzzle `drawer` is a per-player puzzle of `type` with `params`, as the values lint's input. Every
 * assertion below filters its findings by code: a marked puzzle is always refused by `world/per-player-runtime`.
 */
function markInput(type: string, params: unknown, mark: Mark = {}, chapter: SourceChapter = LISTED, types: PuzzleTypes = PUZZLE_TYPES): WorldLintInput {
  const drawer = {
    type,
    title: t('ch1.drawer.t001', 'Ящик стола'),
    prompt: t('ch1.drawer.p001', 'Код.'),
    closeup: null,
    params,
    maxAttempts: null,
    giveUp: false,
    perPlayer: { ...mark },
    hints: [],
  };
  const text = `${JSON.stringify({ format: 1, items: {}, docs: {}, sections: {}, puzzles: { drawer } }, null, 2)}\n`;
  const decoded = decodeWorldSource(JSON.parse(text), { types });
  if (!decoded.ok) {
    throw new Error(`invariant: the fixture decodes: ${JSON.stringify(decoded.error)}`);
  }
  // The lint reports at the author's line; these tests read codes and messages, never lines.
  return { chapter, file: 'story/ch1/world.json', text, world: decoded.value, catalog: CATALOG, knots: null, yielded: null, declared: new Map(), line: () => 1, moduleLines: new Map() };
}

/** The real `code` half with a permissive `decodeParams`: the fixture's `dials: 17` is what the decoder refuses. */
const WIDE_CODE: PuzzleTypeData<'code', CodeParams> = { ...CODE_RULES, decodeParams: (raw: unknown) => ({ ok: true, value: raw as CodeParams }) };

/**
 * A `code` puzzle of 17 dials, decoded through `WIDE_CODE`: the only way to reach the distinct caps, which no
 * decodable type's answer shape exceeds (`code` is 2..6 dials of 0..9) and which the vectors never reach either.
 */
function wideInput(distinct: boolean): WorldLintInput {
  const positions = Array.from({ length: 17 }, (): readonly [number, number] => [0, 9]);
  return markInput('code', { dials: 17 }, { positions, distinct }, LISTED, [WIDE_CODE, ...PUZZLE_TYPES]);
}

test('story: a per-player mark in a listed chapter is refused until the runtime', () => {
  // A listed chapter's mark is refused until GM6c4 ships the runtime. The rule reads no chapter list, so a fixture
  // chapter no list holds is refused the same way (the declared deviation, §3.2).
  const listed = VALUES_LINT.lint(markInput('code', { dials: 4 })).filter((f) => f.code === 'world/per-player-runtime');
  expect(listed).toHaveLength(1);
  expect(listed[0]?.message).toContain("puzzle 'drawer' is per-player");
  expect(VALUES_LINT.lint(markInput('code', { dials: 4 }, {}, UNLISTED)).filter((f) => f.code === 'world/per-player-runtime')).toHaveLength(1);
});

test('story: a 3-dial per-player code is refused', () => {
  // 10^3 tuples less the start shown [0,0,0] = 999: under the server's floor of 1,000 (values.rs ENTROPY_FLOOR).
  const three = VALUES_LINT.lint(markInput('code', { dials: 3 })).filter((f) => f.code === 'world/entropy-floor');
  expect(three.map((f) => f.message)).toEqual(["puzzle 'drawer': 999 values, under 1000"]);
  // The must-pass half: 4^5 = 1,024 tuples less [0,0,0,0,0] = 1,023, and 1,023 x 16 >= 1,024.
  const five = VALUES_LINT.lint(markInput('code', { dials: 5 }, { positions: [[0, 3], [0, 3], [0, 3], [0, 3], [0, 3]] }));
  expect(five.filter((f) => f.code === 'world/entropy-floor')).toEqual([]);
  expect(five.filter((f) => f.code === 'world/per-player-domain')).toEqual([]);
});

test('story: per-player order is refused', () => {
  // `order` has no `domainFits`: only a type that draws its answer from a domain can be per-player.
  const found = VALUES_LINT.lint(markInput('order', { pieces: ['coin', 'key'] })).filter((f) => f.code === 'world/per-player-type');
  expect(found.map((f) => f.message)).toEqual(["puzzle 'drawer' is per-player, but type 'order' has no domainFits"]);
});

test('story: a per-player position outside the answer shape is refused', () => {
  // K2's named red: a code dial is 0..9, and a position's hi of 10 is above answerMax.
  const found = VALUES_LINT.lint(markInput('code', { dials: 4 }, { positions: [[0, 9], [0, 10], [0, 9], [0, 9]] })).filter((f) => f.code === 'world/per-player-domain');
  expect(found.map((f) => f.message)).toEqual(["puzzle 'drawer': a position's hi is above answerMax"]);
});

test('story: an all-distinct domain beyond the distinct caps is refused', () => {
  // I8: `distinct` is legal only with answerMax <= 15 and answerLen <= 16 (values.rs:192). The vectors never reach a
  // cap, and no decodable type's answer shape does, so the fixture's `dials: 17` is what exercises it.
  const wide = VALUES_LINT.lint(wideInput(true)).filter((f) => f.code === 'world/per-player-domain');
  expect(wide.map((f) => f.message)).toEqual(["puzzle 'drawer': distinct needs answerMax <= 15 and answerLen <= 16"]);
  // The cap is what refuses: the same domain, not distinct, holds 10^17 - 1 values and passes.
  expect(VALUES_LINT.lint(wideInput(false)).filter((f) => f.code === 'world/per-player-domain')).toEqual([]);
});

test('story: domain sizes match the server vectors', () => {
  // The independent oracle (vectors.json `about`): every row's size, floor and acceptance, over `domainSize`.
  const text = readRepo('server/tests/fixtures/values/vectors.json');
  const vectors = JSON.parse(text.startsWith(BOM) ? text.slice(1) : text) as {
    domains: readonly { domain: ServerDomain; answerLen: number; answerMax: number; size: number; floor: boolean; acceptance: boolean }[];
  };
  expect(vectors.domains).toHaveLength(12);
  for (const row of vectors.domains) {
    const at = `answerLen ${row.answerLen}, answerMax ${row.answerMax}, distinct ${row.domain.distinct}`;
    const { size, product } = domainSize(row.domain, { len: row.answerLen, max: row.answerMax });
    expect(Number(size), at).toBe(row.size);
    expect(size >= ENTROPY_FLOOR, at).toBe(row.floor);
    expect(acceptanceHolds(size, product), at).toBe(row.acceptance);
  }
});

test('story: the values lint codes are registered once', () => {
  // Both entries sit in MECHANIC_LINTS once each, each with its own table's codes: a registration that typed nothing
  // cannot pass vacuously.
  const ids = MECHANIC_LINTS.map((l) => l.id);
  expect(ids.filter((id) => id === 'values')).toHaveLength(1);
  expect(ids.filter((id) => id === 'value-texts')).toHaveLength(1);
  const values = MECHANIC_LINTS.find((l) => l.id === 'values');
  const texts = MECHANIC_LINTS.find((l) => l.id === 'value-texts');
  expect(values === undefined ? [] : Object.keys(values.codes).sort()).toEqual(Object.keys(VALUES_CODES).sort());
  expect(texts === undefined ? [] : Object.keys(texts.codes).sort()).toEqual(Object.keys(VALUE_TEXT_CODES).sort());
});

test('values: values.ts imports no node module', () => {
  // The build's values.ts is compiled by the app program too (mechanics/index.ts registers its entries), where
  // node:* and a type edge into world.ts / graph.ts / emit.ts / locales.ts turn `npm run check` red (§3.3).
  const IMPORT_RE = /\b(?:from|import)\s*\(?\s*'([^']+)'/g;
  const FORBIDDEN = ['./world.ts', './graph.ts', './emit.ts', './locales.ts'];
  for (const path of ['client/scripts/story/values.ts', 'client/src/world/values.ts']) {
    const specifiers = [...readRepo(path).matchAll(IMPORT_RE)].map((m) => m[1] ?? '');
    expect(specifiers.filter((s) => s.startsWith('node:')), path).toEqual([]);
    if (path.startsWith('client/scripts/')) {
      expect(specifiers.filter((s) => FORBIDDEN.includes(s)), path).toEqual([]);
    }
  }
});
