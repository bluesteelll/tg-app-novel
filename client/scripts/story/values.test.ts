// The per-player build half's tests (per-player §4): the emitted domain of a type whose device shows no full-length
// configuration before input, and the rules on the mark. This file's later commits add the text rules' tests beside it.
import { readFileSync } from 'node:fs';

import { Story as UntypedStory } from 'inkjs';
import type { Story as InkStory } from 'inkjs/engine/Story';
import { expect, test } from 'vitest';

import type { Cond } from '../../src/mechanics/data/conditions.ts';
import { CODE_RULES } from '../../src/puzzles/rules/code.ts';
import type { CodeParams } from '../../src/puzzles/rules/code.ts';
import { PUZZLE_TYPES } from '../../src/puzzles/rules/index.ts';
import type { PuzzleTypeData, PuzzleTypes } from '../../src/puzzles/rules/index.ts';
import { decodeAssetCatalog } from '../../src/story/catalog.ts';
import type { AssetCatalog } from '../../src/story/catalog.ts';
import type { ChapterId, KnotName, LineId, PuzzleLocalId, YieldCommand } from '../../src/story/staging.ts';
import { decodeWorldSource, toServer } from '../../src/world/decode.ts';
import type { DocId, HotspotKey, ItemId, RoomId, ServerDomain, WorldSource } from '../../src/world/types.ts';
import { compileChapter } from './compile.ts';
import type { Finding, SourceChapter } from './lint.ts';
import { MECHANIC_LINTS } from './mechanics/index.ts';
import type { WorldLintInput } from './mechanics/index.ts';
import { acceptanceHolds, domainSize } from './puzzles/code.ts';
import { ENTROPY_FLOOR, VALUES_CODES, VALUES_LINT, VALUE_TEXT_CODES, lintValueTexts } from './values.ts';
import type { ValueEnTable, ValueGraph, ValueLine, ValueTextCode, ValueTextsInput } from './values.ts';

// inkjs's ink.d.mts re-exports through extensionless paths, which `module: nodenext` does not resolve, so the binding
// arrives as `any`; the package's CJS typings of the same class give it its real type (as playthrough.ts does).
const Story: typeof InkStory = UntypedStory;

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
  // node:* and a type edge into world.ts / graph.ts / emit.ts / locales.ts turn `npm run check` red (§3.3). The pin
  // reads both quote styles and any spelling of the four modules, so a re-quoted or re-based specifier cannot slip
  // past it, and it covers every file of this lane's app-program graph: `puzzles/code.ts` is one of them (N1).
  const IMPORT_RE = /\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g;
  const FORBIDDEN = ['world', 'graph', 'emit', 'locales'];
  /** The module a specifier names, however it is reached: `./world.ts`, `../world`, `../../src/world.ts`. */
  const moduleOf = (specifier: string): string => (specifier.split('/').pop() ?? '').replace(/\.(?:ts|js|mjs)$/, '');
  for (const path of ['client/scripts/story/values.ts', 'client/src/world/values.ts', 'client/scripts/story/puzzles/code.ts']) {
    const specifiers = [...readRepo(path).matchAll(IMPORT_RE)].map((m) => m[1] ?? '');
    expect(specifiers.filter((s) => s.startsWith('node:')), path).toEqual([]);
    if (path.startsWith('client/scripts/')) {
      expect(specifiers.filter((s) => FORBIDDEN.includes(moduleOf(s))), path).toEqual([]);
    }
  }
});

// ---------------------------------------------------------------------------------------------------------------
// The text rules (per-player §4): driven through `lintValueTexts(input)` over fixture lines, so no module is needed.

/** One per-player `code` puzzle of a text-rule fixture world; `hints` default to one tier. */
type Spec = {
  readonly id: string;
  readonly dials: number;
  readonly clues?: readonly Cond[];
  readonly hints?: readonly { readonly id: string; readonly ru: string }[];
};

/** A world whose per-player `code` puzzles are `specs`, on no lock: a linear puzzle's place (no section holds it). */
function textsWorld(specs: readonly Spec[]): WorldSource {
  const puzzles: Record<string, unknown> = {};
  for (const s of specs) {
    puzzles[s.id] = {
      type: 'code',
      title: t(`ch1.${s.id}.t001`, 'Ящик стола'),
      prompt: t(`ch1.${s.id}.p001`, 'Код.'),
      closeup: null,
      params: { dials: s.dials },
      maxAttempts: null,
      giveUp: false,
      perPlayer: {},
      hints: s.hints ?? [{ id: `ch1.${s.id}.h001`, ru: 'Подсказка.' }],
      ...(s.clues === undefined ? {} : { clues: s.clues }),
    };
  }
  const decoded = decodeWorldSource({ format: 1, items: {}, docs: {}, sections: {}, puzzles });
  if (!decoded.ok) {
    throw new Error(`invariant: the fixture decodes: ${JSON.stringify(decoded.error)}`);
  }
  return decoded.value;
}

/** One world line of the walk, as the text rules read it: a doc body paragraph unless `o` says otherwise. */
function L(id: string, text: string, o: Omit<Partial<ValueLine>, 'id' | 'text'> = {}): ValueLine {
  return { file: 'story/ch1/world.json', line: 1, hint: false, path: 'docs.diary.body.0', role: 'read', reach: [], ...o, id: id as LineId, text };
}

/** An en table holding `entries` (line ID -> { ru, en }). */
function enTable(entries: Readonly<Record<string, { readonly ru: string; readonly en: string }>>): ValueEnTable {
  return { file: 'story/locales/en/ch1.json', entries: new Map(Object.entries(entries)), keyLine: () => 1 };
}

/** Stage 5's input for ch1: its world lines `lines`, and `graph` / `yields` / `sources` only when given. */
function textsInput(o: {
  readonly world?: WorldSource;
  readonly lines: readonly ValueLine[];
  readonly graph?: ValueGraph | null;
  readonly yields?: ReadonlyMap<KnotName, readonly YieldCommand[]> | null;
  readonly sources?: ReadonlyMap<string, string>;
  readonly en?: ValueEnTable | null;
}): ValueTextsInput {
  return {
    chapter: LISTED,
    worldFile: 'story/ch1/world.json',
    world: o.world ?? textsWorld([{ id: 'drawer', dials: 4 }]),
    lines: o.lines,
    graph: o.graph ?? null,
    yields: o.yields ?? null,
    sources: o.sources ?? new Map(),
    en: o.en ?? null,
  };
}

/** The findings of one code, in the order the rule reported them. */
function said(input: ValueTextsInput, code: ValueTextCode): readonly Finding[] {
  return lintValueTexts(input).filter((f) => f.code === code);
}

test('story: a placeholder of an unknown puzzle is refused', () => {
  const found = said(textsInput({ lines: [L('ch1.diary.b001', 'Код: $code(drawr).')] }), 'world/placeholder');
  expect(found).toHaveLength(1);
  expect(found[0]?.message).toContain('$code(drawr) names no per-player puzzle of ch1');
  // The control: the same line naming the chapter's per-player puzzle is clean.
  expect(said(textsInput({ lines: [L('ch1.diary.b001', 'Код: $code(drawer).')] }), 'world/placeholder')).toEqual([]);
});

test('story: ru and en placeholders differ', () => {
  const line = L('ch1.diary.b001', 'Код: $code(drawer).');
  const found = said(textsInput({ lines: [line], en: enTable({ 'ch1.diary.b001': { ru: 'Код: $code(drawer).', en: 'Code: $code(drawer.1).' } }) }), 'world/placeholder');
  expect(found).toHaveLength(1);
  expect(found[0]?.message).toContain('the ru and en texts hold different placeholders');
  // The control: the same placeholder in both languages is clean.
  const same = textsInput({ lines: [line], en: enTable({ 'ch1.diary.b001': { ru: 'Код: $code(drawer).', en: 'Code: $code(drawer).' } }) });
  expect(said(same, 'world/placeholder')).toEqual([]);
});

test('story: a hint naming another puzzle is refused', () => {
  const world = textsWorld([{ id: 'drawer', dials: 4 }, { id: 'dial', dials: 3 }]);
  const hint = { role: 'hint', hint: true, path: 'puzzles.drawer.hints.0' } as const;
  const found = said(textsInput({ world, lines: [L('ch1.drawer.h001', 'Наберите $code(dial).', hint)] }), 'world/placeholder');
  expect(found).toHaveLength(1);
  expect(found[0]?.message).toContain('a hint of drawer names $code(dial)');
  // The control: a hint naming its own puzzle is clean.
  expect(said(textsInput({ world, lines: [L('ch1.drawer.h001', 'Наберите $code(drawer).', hint)] }), 'world/placeholder')).toEqual([]);
});

test('story: a placeholder in a look text is refused', () => {
  const look = L('ch1.hall.l001', 'На обороте: $code(drawer).', { role: 'toast', path: 'sections.s1.rooms.hall.hotspots.0.look' });
  const found = said(textsInput({ lines: [look] }), 'world/placeholder');
  expect(found).toHaveLength(1);
  expect(found[0]?.message).toContain('a placeholder in a toast text');
});

test('story: a placeholder in a toast or name text of a module is refused', () => {
  const toast = L('ch1.use.s001', 'Слышно: $code(drawer).', { role: 'toast', path: 'mods.use.texts.0' });
  const name = L('ch1.use.n001', 'Ящик $code(drawer)', { role: 'name', path: 'mods.use.texts.1' });
  const found = said(textsInput({ lines: [toast, name] }), 'world/placeholder');
  expect(found).toHaveLength(2);
  expect(found[0]?.message).toContain('a placeholder in a toast text');
  expect(found[1]?.message).toContain('a placeholder in a name text');
  // The control: the same text as a module `read` line is clean (a read text is a clue surface).
  const read = L('ch1.use.r001', 'Слышно: $code(drawer).', { role: 'read', path: 'mods.use.texts.0' });
  expect(said(textsInput({ lines: [read] }), 'world/placeholder')).toEqual([]);
});

test('story: a read text of any module is a clue surface', () => {
  const reach: readonly Cond[] = [{ all: [{ visited: 'attic' as RoomId }, { open: 'hall.door' as HotspotKey }] }];
  const read = L('ch1.use.r001', 'Слышно: $code(drawer).', { role: 'read', path: 'mods.use.texts.0', reach });
  // A clue whose conjuncts cover every conjunct of the reach's `all` shows the value.
  const shows = textsWorld([{ id: 'drawer', dials: 4, clues: [{ all: [{ open: 'hall.door' as HotspotKey }, { visited: 'attic' as RoomId }, { has: 'key' as ItemId }] }] }]);
  expect(said(textsInput({ world: shows, lines: [read] }), 'world/clue-shows-value')).toEqual([]);
  // A clue holding one conjunct of it does not: the refusal names the form the author copies.
  const hides = textsWorld([{ id: 'drawer', dials: 4, clues: [{ visited: 'attic' as RoomId }] }]);
  const found = said(textsInput({ world: hides, lines: [read] }), 'world/clue-shows-value');
  expect(found).toHaveLength(1);
  expect(found[0]?.message).toContain('{"all":[{"visited":"attic"},{"open":"hall.door"}]}');
});

test('story: a per-player puzzle whose declared clue shows no value is refused', () => {
  const read = L('ch1.diary.b001', 'Код: $code(drawer).', { reach: [{ doc: 'diary' as DocId }] });
  const hides = textsWorld([{ id: 'drawer', dials: 4, clues: [{ visited: 'attic' as RoomId }] }]);
  const found = said(textsInput({ world: hides, lines: [read] }), 'world/clue-shows-value');
  expect(found).toHaveLength(1);
  expect(found[0]?.message).toContain('no declared clue shows its value');
  // The control: the clue the reach names shows it.
  const shows = textsWorld([{ id: 'drawer', dials: 4, clues: [{ doc: 'diary' as DocId }] }]);
  expect(said(textsInput({ world: shows, lines: [read] }), 'world/clue-shows-value')).toEqual([]);
});

/** The knot that yields `drawer`, its header at line 1 of ch1/main.ink. */
const STUDY: ValueGraph = { chapter: 'ch1' as ChapterId, knots: new Map([['study' as KnotName, { file: 'ch1/main.ink', line: 1 }]]), lines: [] };
const STUDY_YIELDS: ReadonlyMap<KnotName, readonly YieldCommand[]> = new Map([['study' as KnotName, [{ kind: 'puzzle', puzzle: 'drawer' as PuzzleLocalId, then: 'after' as KnotName }]]]);
/** ch1/main.ink with `body` between the knot header and the `# puzzle:` yield. */
const ink = (body: string): ReadonlyMap<string, string> => new Map([['ch1/main.ink', `=== study ===\n${body}# puzzle: drawer then=after\n`]]);

test('story: a linear per-player puzzle without a clue line before its yield is refused', () => {
  const world = textsWorld([{ id: 'drawer', dials: 4 }]);
  const at = (body: string): ValueTextsInput => textsInput({ world, lines: [], graph: STUDY, yields: STUDY_YIELDS, sources: ink(body) });
  // A pin: a plain top-level line before the yield is on every path, so it shows the value.
  expect(said(at('Код: $code(drawer). #id:ch1.study.a001\n'), 'world/clue-shows-value')).toEqual([]);
  // Behind a choice: only the paths that take it read the value.
  expect(said(at('* [Спросить]\n  Код: $code(drawer). #id:ch1.study.a002\n'), 'world/clue-shows-value')).toHaveLength(1);
  // Behind a conditional block: it may print nothing.
  expect(said(at('{flag: seen:\n  Код: $code(drawer). #id:ch1.study.a003\n}\n'), 'world/clue-shows-value')).toHaveLength(1);
});

// ---------------------------------------------------------------------------------------------------------------
// The ink half (per-player §4): `story/placeholder` over the chapter's ink lines and choice texts, and the R4 check
// that the placeholder grammar is ink-safe.

/** The chapter's ink lines and choice texts as the graph reads them: each written at `line` of ch1/main.ink. */
function inkGraph(lines: readonly { readonly id: string; readonly text: string; readonly line: number }[]): ValueGraph {
  return {
    chapter: 'ch1' as ChapterId,
    knots: new Map(),
    lines: lines.map((l) => ({ id: l.id as LineId, text: l.text, file: 'ch1/main.ink', line: l.line })),
  };
}

test('story: an ink placeholder of an unknown puzzle is refused', () => {
  const found = said(textsInput({ lines: [], graph: inkGraph([{ id: 'ch1.study.a001', text: 'Код: $code(drawr).', line: 2 }]) }), 'story/placeholder');
  expect(found).toHaveLength(1);
  expect(found[0]?.message).toContain('$code(drawr) names no per-player puzzle of ch1');
  // The finding names the ink line it is about.
  expect(found[0]?.file).toBe('ch1/main.ink');
  expect(found[0]?.line).toBe(2);
  // The control: the same ink line naming the chapter's per-player puzzle is clean.
  const known = inkGraph([{ id: 'ch1.study.a001', text: 'Код: $code(drawer).', line: 2 }]);
  expect(said(textsInput({ lines: [], graph: known }), 'story/placeholder')).toEqual([]);
  // The same rules as the world half: an index past the puzzle's entries, and ru / en holding different placeholders.
  const past = said(textsInput({ lines: [], graph: inkGraph([{ id: 'ch1.study.a001', text: 'Код: $code(drawer.9).', line: 2 }]) }), 'story/placeholder');
  expect(past).toHaveLength(1);
  expect(past[0]?.message).toContain("is past the puzzle's 4 entries");
  const differs = said(
    textsInput({ lines: [], graph: known, en: enTable({ 'ch1.study.a001': { ru: 'Код: $code(drawer).', en: 'Code: $code(drawer.1).' } }) }),
    'story/placeholder',
  );
  expect(differs).toHaveLength(1);
  expect(differs[0]?.message).toContain('the ru and en texts hold different placeholders');
});

test('story: an ink line with a placeholder compiles and plays verbatim', () => {
  // A pin (R4, green on arrival): the placeholder grammar is ink-safe. The fixture holds a narration line, a speaker
  // line, a line starting with the placeholder, one holding it in brackets and a choice whose text holds it; every
  // displayed text and `#id:` tag survives `compileChapter` and the inkjs runtime verbatim.
  const source = [
    'Код на бумаге: $code(drawer). #id:ch1.r4.a001',
    'ally: Набери $code(drawer). #id:ch1.r4.a002',
    '$code(drawer.1) — первая цифра. #id:ch1.r4.a003',
    'Вторая цифра ($code(drawer.2)). #id:ch1.r4.a004',
    '* [Набрать $code(drawer) #id:ch1.r4.a005]',
    '  Готово. #id:ch1.r4.a006',
    '-> END',
    '',
  ].join('\n');
  const files = new Map([['ch1/main.ink', source]]);
  const r = compileChapter(LISTED, (key) => files.get(key) ?? null);
  expect(r.findings, JSON.stringify(r.findings)).toEqual([]);
  if (r.compiled === null) {
    throw new Error('invariant: the fixture compiles');
  }
  const story = new Story(r.compiled.json);
  const steps: { readonly text: string; readonly tags: readonly string[] }[] = [];
  while (story.canContinue) {
    steps.push({ text: (story.Continue() ?? '').trim(), tags: [...(story.currentTags ?? [])] });
  }
  expect(steps.map((s) => s.text)).toEqual([
    'Код на бумаге: $code(drawer).',
    'ally: Набери $code(drawer).',
    '$code(drawer.1) — первая цифра.',
    'Вторая цифра ($code(drawer.2)).',
  ]);
  expect(steps.map((s) => s.tags)).toEqual([['id:ch1.r4.a001'], ['id:ch1.r4.a002'], ['id:ch1.r4.a003'], ['id:ch1.r4.a004']]);
  // The choice's own text and tag, then the line its body shows.
  expect(story.currentChoices).toHaveLength(1);
  const choice = story.currentChoices[0];
  expect(choice?.text.trim()).toBe('Набрать $code(drawer)');
  expect(choice?.tags ?? []).toContain('id:ch1.r4.a005');
  story.ChooseChoiceIndex(0);
  expect({ text: (story.Continue() ?? '').trim(), tags: [...(story.currentTags ?? [])] }).toEqual({ text: 'Готово.', tags: ['id:ch1.r4.a006'] });
  expect(story.canContinue).toBe(false);
});
