// Module `labels`' build-half tests (per-player §6.2, §6.5): the decoder's strict keys and its round trip through
// `toPublic`, the three lint codes, the registration, the text walk with its role and reach, and the text rules a
// label's text meets. Build only: the node project covers `scripts/**/*.test.ts` (vite.config.ts).
import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import { LABEL_STYLES } from '../../../src/mechanics/data/labels.ts';
import { decodeAssetCatalog } from '../../../src/story/catalog.ts';
import type { AssetCatalog } from '../../../src/story/catalog.ts';
import type { ChapterId } from '../../../src/story/staging.ts';
import { decodeWorldSource, toPublic } from '../../../src/world/decode.ts';
import type { WorldIssue } from '../../../src/world/decode.ts';
import type { RoomId, WorldSource } from '../../../src/world/types.ts';
import type { ChapterGraph } from '../graph.ts';
import { LINT_CODES } from '../lint.ts';
import type { Finding, SourceChapter } from '../lint.ts';
import { checkLocales, decodeEnTable, decodeNameTable } from '../locales.ts';
import { lintValueTexts } from '../values.ts';
import { worldLines } from '../world.ts';
import { MECHANIC_LINTS, MECHANIC_STORIES, MECHANIC_TEXTS } from './index.ts';
import type { WorldLintInput } from './index.ts';
import { LABEL_CODES, LABELS_LINT, LABELS_TEXTS, LABEL_MAX_H, LABEL_MAX_TEXT, LABEL_MAX_W, MAX_LABELS_PER_ROOM } from './labels.ts';

const FILE = 'story/ch1/world.json';
const CH1: SourceChapter = { id: 'ch1' as ChapterId, paid: false, entry: 'ch1/main.ink' };
const BOM = String.fromCharCode(0xfeff);

type Json = Readonly<Record<string, unknown>>;

const t = (id: string, ru: string): { id: string; ru: string } => ({ id, ru });

/** A repo file as text, its path from the repo root (as values.test.ts reads them). */
function readRepo(path: string): string {
  return readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');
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

/** The label of every fixture: `drawer_code` on the room's bg, reading the drawer's per-player code. */
function label(over: Json = {}): Json {
  return { id: 'drawer_code', on: 'bg', rect: [400, 800, 480, 180], text: t('ch1.manor.l013', 'Код ящика: $code(drawer)'), style: 'brass', ...over };
}

/** Each fixture room's title line ID: the kernel's line ID takes a four-character suffix. */
const ROOM_TITLE: Readonly<Record<string, string>> = { hall: 'ch1.manor.r001', study: 'ch1.manor.r002', cellar: 'ch1.manor.r003' };

function room(bg: string, over: Json = {}): Json {
  return { bg, title: t(ROOM_TITLE[bg] ?? 'ch1.manor.r009', 'Комната'), onEnter: [], hotspots: [], ...over };
}

/** A manor section with `hall` and the rooms given; `over` replaces a top-level key (the puzzles, the items). */
function worldOf(rooms: Json = {}, over: Json = {}): Json {
  return { format: 1, items: {}, docs: {}, puzzles: {}, sections: { manor: { start: 'hall', bgm: null, rooms: { hall: room('hall'), ...rooms } } }, ...over };
}

/** The per-player `drawer` code (4 dials of 0..9) with the clues given. */
function drawerPuzzle(clues: readonly unknown[] = []): Json {
  return {
    type: 'code',
    title: t('ch1.drawer.t001', 'Ящик стола'),
    prompt: t('ch1.drawer.p001', 'Код.'),
    closeup: null,
    params: { dials: 4 },
    maxAttempts: null,
    giveUp: false,
    perPlayer: {},
    hints: [],
    clues,
  };
}

/** An `object` hotspot that draws a picture: the study's drawer. */
const DRAWER_SPOT: Json = { id: 'drawer', kind: 'object', rect: [450, 1000, 400, 250], label: t('ch1.manor.l007', 'Ящик стола'), look: null, prop: 'drawer', lock: null, then: [] };
/** A `take` hotspot that draws a picture and leaves the room when it is taken. */
const STAR_SPOT: Json = { id: 'star', kind: 'take', rect: [650, 1200, 200, 200], label: t('ch1.manor.l010', 'Что-то блестит'), gives: { item: 'medal_star' }, prop: 'medal_star', then: [] };
/** A `look` hotspot: it draws nothing, so it is no anchor. */
const NOTE_SPOT: Json = { id: 'note', kind: 'look', rect: [100, 100, 200, 200], label: t('ch1.manor.l020', 'Записка'), look: t('ch1.manor.t020', 'Пусто.'), then: [] };

function mustDecode(raw: Json): WorldSource {
  const r = decodeWorldSource(raw);
  if (!r.ok) {
    throw new Error(`invariant: the fixture decodes: ${JSON.stringify(r.error)}`);
  }
  return r.value;
}

function issuesOf(raw: Json): readonly WorldIssue[] {
  const r = decodeWorldSource(raw);
  return r.ok ? [] : r.error;
}

/** The world as the labels lint reads it: the lint reports at the author's line; these tests read codes and messages. */
function inputOf(raw: Json): WorldLintInput {
  return { chapter: CH1, file: FILE, text: `${JSON.stringify(raw, null, 2)}\n`, world: mustDecode(raw), catalog: CATALOG, knots: null, yielded: null, declared: new Map(), line: () => 1, moduleLines: new Map() };
}

/** The labels lint's findings of one code over a fixture world. */
function findingsOf(raw: Json, code: string): readonly Finding[] {
  return ('lint' in LABELS_LINT ? LABELS_LINT.lint(inputOf(raw)) : []).filter((f) => f.code === code);
}

/** The world and its text as the text passes read them. */
function worldText(raw: Json): { readonly world: WorldSource; readonly text: string; readonly lines: ReturnType<typeof worldLines> } {
  const text = `${JSON.stringify(raw, null, 2)}\n`;
  const world = mustDecode(raw);
  return { world, text, lines: worldLines(world, FILE, text) };
}

test('world: labels decode with strict keys', () => {
  const d = mustDecode(worldOf({ cellar: room('cellar', { labels: [label()] }) })).mods.labels;
  expect(d.rooms['cellar' as RoomId]).toEqual([{ id: 'drawer_code', on: 'bg', rect: [400, 800, 480, 180], text: { id: 'ch1.manor.l013', ru: 'Код ящика: $code(drawer)' }, style: 'brass' }]);
  // The place's source path is kept, so `encode` writes the labels back where they were written.
  expect(d.paths).toEqual({ 'room:cellar': 'sections.manor.rooms.cellar' });
  // A room without labels is absent, path and all: a labelless world encodes [].
  expect(mustDecode(worldOf()).mods.labels).toEqual({ rooms: {}, paths: {} });
  // Strict keys: an unknown key, a missing key, a style outside LABEL_STYLES, a rect that is no [x, y, w, h], an id
  // that is no id and an `on` that is no string are each reported at their source path.
  const at = 'sections.manor.rooms.cellar.labels.0';
  expect(issuesOf(worldOf({ cellar: room('cellar', { labels: [label({ states: ['open'] })] }) }))).toEqual([{ path: `${at}.states`, reason: 'shape', detail: expect.stringContaining('unknown key') }]);
  const noStyle: Record<string, unknown> = { ...label() };
  delete noStyle['style'];
  expect(issuesOf(worldOf({ cellar: room('cellar', { labels: [noStyle] }) }))).toEqual([{ path: `${at}.style`, reason: 'shape', detail: expect.stringContaining('missing') }]);
  expect(issuesOf(worldOf({ cellar: room('cellar', { labels: [label({ style: 'gold' })] }) }))).toEqual([{ path: `${at}.style`, reason: 'shape', detail: expect.stringContaining(LABEL_STYLES.join(', ')) }]);
  expect(issuesOf(worldOf({ cellar: room('cellar', { labels: [label({ rect: [400, 800, 480] })] }) }))).toEqual([{ path: `${at}.rect`, reason: 'shape', detail: expect.stringContaining('[x, y, w, h]') }]);
  expect(issuesOf(worldOf({ cellar: room('cellar', { labels: [label({ id: 'Drawer Code' })] }) }))).toEqual([{ path: `${at}.id`, reason: 'id', detail: expect.stringContaining('not an id') }]);
  expect(issuesOf(worldOf({ cellar: room('cellar', { labels: [label({ on: 7 })] }) }))).toEqual([{ path: `${at}.on`, reason: 'shape', detail: expect.stringContaining('not a string') }]);
  // The text is the kernel's: a line ID the kernel refuses is the kernel's issue, at the text's path.
  expect(issuesOf(worldOf({ cellar: room('cellar', { labels: [label({ text: { id: 'l013', ru: 'Код' } })] }) })).map((i) => i.path)).toEqual([`${at}.text.id`]);
});

test('story: five labels in a room are refused', () => {
  const five = [0, 1, 2, 3, 4].map((i) => label({ id: `code_${i}`, rect: [100, 100 + i * 200, 400, 180] }));
  const found = findingsOf(worldOf({ cellar: room('cellar', { labels: five }) }), 'world/label-size');
  expect(found).toHaveLength(1);
  expect(found[0]?.message).toContain(`5 labels: at most ${MAX_LABELS_PER_ROOM} per room`);
  // Four are the bound, and a label over 512 x 256 canonical px is refused by the same code.
  expect(findingsOf(worldOf({ cellar: room('cellar', { labels: five.slice(0, 4) }) }), 'world/label-size')).toEqual([]);
  expect(findingsOf(worldOf({ cellar: room('cellar', { labels: [label({ rect: [100, 100, LABEL_MAX_W + 1, 180] })] }) }), 'world/label-size')[0]?.message).toContain(`${LABEL_MAX_W + 1} x 180`);
  expect(findingsOf(worldOf({ cellar: room('cellar', { labels: [label({ rect: [100, 100, 400, LABEL_MAX_H + 1] })] }) }), 'world/label-size')[0]?.message).toContain(`400 x ${LABEL_MAX_H + 1}`);
});

test('story: an anchor label outside its anchor is refused', () => {
  const study = (rect: readonly number[]): Json => worldOf({ study: room('study', { hotspots: [DRAWER_SPOT], labels: [label({ on: 'study.drawer', rect })] }) });
  // Inside the drawer's rect [450, 1000, 400, 250]: accepted.
  expect(findingsOf(study([460, 1010, 200, 100]), 'world/label-anchor')).toEqual([]);
  const found = findingsOf(study([400, 800, 480, 180]), 'world/label-anchor');
  expect(found).toHaveLength(1);
  expect(found[0]?.message).toContain("the rect lies outside its anchor's rect");
});

test('story: a label on an unknown anchor is refused', () => {
  const study = (on: string): Json => worldOf({ study: room('study', { hotspots: [DRAWER_SPOT, NOTE_SPOT], labels: [label({ on })] }) });
  // A hotspot of another room, a hotspot key no hotspot of the room has, and a PropId are each no anchor of the room.
  for (const on of ['hall.drawer', 'study.nope', 'drawer']) {
    const found = findingsOf(study(on), 'world/label-anchor');
    expect(found, on).toHaveLength(1);
    expect(found[0]?.message, on).toContain(`'${on}' is no anchor of room study`);
  }
  // A hotspot that draws no picture is no anchor either: the label would wait for an anchor that never comes.
  expect(findingsOf(study('study.note'), 'world/label-anchor')[0]?.message).toContain('draws no picture');
});

test('story: a label whose rendered text exceeds 64 characters is refused', () => {
  const cellar = (ru: string): Json => worldOf({ cellar: room('cellar', { labels: [label({ text: t('ch1.manor.l013', ru) })] }) }, { puzzles: { drawer: drawerPuzzle() } });
  // The bound is the RENDERED text: a template of 60 characters plus the drawer's four digits is 64.
  expect(findingsOf(cellar(`${'я'.repeat(60)}$code(drawer)`), 'world/label-size')).toEqual([]);
  const found = findingsOf(cellar(`${'я'.repeat(61)}$code(drawer)`), 'world/label-size');
  expect(found).toHaveLength(1);
  expect(found[0]?.message).toContain(`the rendered text is ${LABEL_MAX_TEXT + 1} characters`);
  // A text with no placeholder is its own rendering.
  expect(findingsOf(cellar('я'.repeat(LABEL_MAX_TEXT)), 'world/label-size')).toEqual([]);
  expect(findingsOf(cellar('я'.repeat(LABEL_MAX_TEXT + 1)), 'world/label-size')).toHaveLength(1);
});

test('story: two labels with one id in a room are refused', () => {
  const found = findingsOf(worldOf({ cellar: room('cellar', { labels: [label(), label({ rect: [400, 1100, 480, 180] })] }) }), 'world/label-id');
  expect(found).toHaveLength(1);
  expect(found[0]?.message).toContain("'drawer_code' repeats label 0 of this room");
  // The same id in another room is another label.
  expect(findingsOf(worldOf({ cellar: room('cellar', { labels: [label()] }), study: room('study', { labels: [label()] }) }), 'world/label-id')).toEqual([]);
});

test('story: the label lint codes are registered once', () => {
  const entries = MECHANIC_LINTS.filter((l) => l.id === 'labels');
  expect(entries).toHaveLength(1);
  expect(Object.keys(entries[0]?.codes ?? {}).sort()).toEqual(Object.keys(LABEL_CODES).sort());
  // No other registry entry declares a label code, and none of them is a DSL code.
  const others = MECHANIC_LINTS.filter((l) => l.id !== 'labels').flatMap((l) => Object.keys(l.codes));
  expect(others.filter((c) => Object.hasOwn(LABEL_CODES, c))).toEqual([]);
  expect(Object.keys(LABEL_CODES).filter((c) => Object.hasOwn(LINT_CODES, c))).toEqual([]);
  // The module declares its texts and enters no knot.
  expect(MECHANIC_TEXTS.labels).toBe(LABELS_TEXTS);
  expect(MECHANIC_STORIES.labels).toBeNull();
});

test('labels: mechanics/labels.ts imports no node module', () => {
  // The build's labels.ts is compiled by the app program too (mechanics/index.ts registers its entries), where a
  // `node:` import, or a type edge into world.ts / graph.ts / emit.ts / locales.ts, turns `npm run check` red.
  const IMPORT_RE = /\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g;
  const FORBIDDEN = ['world', 'graph', 'emit', 'locales'];
  /** The module a specifier names, however it is reached: `./world.ts`, `../world`, `../../src/world.ts`. */
  const moduleOf = (specifier: string): string => (specifier.split('/').pop() ?? '').replace(/\.(?:ts|js|mjs)$/, '');
  const specifiers = [...readRepo('client/scripts/story/mechanics/labels.ts').matchAll(IMPORT_RE)].map((m) => m[1] ?? '');
  expect(specifiers.filter((s) => s.startsWith('node:'))).toEqual([]);
  expect(specifiers.filter((s) => FORBIDDEN.includes(moduleOf(s)))).toEqual([]);
});

test('story: label texts are world lines with role read and their reach', () => {
  const raw = worldOf({
    study: room('study', {
      hotspots: [DRAWER_SPOT],
      labels: [label({ id: 'bg_code' }), label({ id: 'drawer_code', on: 'study.drawer', rect: [460, 1010, 200, 100], text: t('ch1.manor.l014', 'Код: $code(drawer)') })],
    }),
  });
  const { lines } = worldText(raw);
  const mine = lines.filter((l) => l.path.includes('.labels.'));
  // Both labels are walked at their source path, as `read` lines whose reach is the room they sit in: a label is a
  // surface the player reads at leisure, and the room is what puts it on screen.
  expect(mine.map((l) => [l.id, l.path, l.role, l.reach])).toEqual([
    ['ch1.manor.l013', 'sections.manor.rooms.study.labels.0.text', 'read', [{ visited: 'study' }]],
    ['ch1.manor.l014', 'sections.manor.rooms.study.labels.1.text', 'read', [{ visited: 'study' }]],
  ]);
  // The kernel's own lines are unchanged beside them.
  expect(lines.filter((l) => !l.path.includes('.labels.')).map((l) => l.role)).toEqual(['name', 'name', 'name']);
});

test('story: a placeholder typo in a label is refused', () => {
  const raw = worldOf({ cellar: room('cellar', { labels: [label({ text: t('ch1.manor.l013', 'Код ящика: $code(drawr)') })] }) }, { puzzles: { drawer: drawerPuzzle() } });
  const { world, lines } = worldText(raw);
  const found = lintValueTexts({ chapter: CH1, worldFile: FILE, world, lines, graph: null, yields: null, sources: new Map(), en: null }).filter((f) => f.code === 'world/placeholder');
  expect(found).toHaveLength(1);
  expect(found[0]?.message).toContain('$code(drawr) names no per-player puzzle of ch1');
});

test('story: a label-only clue is accepted', () => {
  const cellar = (clues: readonly unknown[]): Json => worldOf({ cellar: room('cellar', { labels: [label()] }) }, { puzzles: { drawer: drawerPuzzle(clues) } });
  const shows = (raw: Json): readonly Finding[] => {
    const { world, lines } = worldText(raw);
    return lintValueTexts({ chapter: CH1, worldFile: FILE, world, lines, graph: null, yields: null, sources: new Map(), en: null }).filter((f) => f.code === 'world/clue-shows-value');
  };
  // The label is the only read surface holding the drawer's code, and the declared clue contains its reach.
  expect(shows(cellar([{ visited: 'cellar' }]))).toEqual([]);
  // The rule is live: without the clue the same world is refused, and the refusal names the label's reach.
  const refused = shows(cellar([]));
  expect(refused).toHaveLength(1);
  expect(refused[0]?.message).toContain('ch1.manor.l013: {"visited":"cellar"}');
});

test("story: a label's en entry is checked, not an orphan", () => {
  const raw = worldOf({ cellar: room('cellar', { labels: [label()] }) });
  const { lines } = worldText(raw);
  const GRAPH: ChapterGraph = { chapter: CH1.id, firstKnot: null, knots: new Map(), globals: [], vars: [], lines: [], carried: new Map() };
  const check = (en: Json): readonly Finding[] =>
    checkLocales({
      chapters: null,
      graphs: new Map([[CH1.id, GRAPH]]),
      en: new Map([['ch1', decodeEnTable('locales/en/ch1.json', JSON.stringify(en)).table]]),
      names: { ru: decodeNameTable('locales/ru/story.json', null).table, en: decodeNameTable('locales/en/story.json', null).table },
      cast: {},
      retired: new Set(),
      stories: [],
      worlds: new Map([[CH1.id, lines]]),
    }).findings;
  const full = Object.fromEntries(lines.map((l) => [l.id, { ru: l.text, en: `en ${l.id}` }]));
  // Every line has an entry, the label's among them: nothing is missing and nothing is an orphan.
  expect(check(full)).toEqual([]);
  // Without the label's entry it is a missing line, as any kernel text's.
  expect(check(Object.fromEntries(Object.entries(full).filter(([id]) => id !== 'ch1.manor.l013'))).map((f) => f.code)).toEqual(['loc/missing-en']);
  // An entry no line of the chapter has is an orphan: the label's text is walked, so its own entry never is.
  expect(check({ ...full, 'ch1.manor.l999': { ru: 'x', en: 'y' } }).map((f) => f.code)).toEqual(['loc/orphan-en']);
});

test('story: a label on a takeable prop is refused', () => {
  const raw = worldOf(
    { cellar: room('cellar', { hotspots: [STAR_SPOT], labels: [label({ on: 'cellar.star', rect: [660, 1210, 100, 100] })] }) },
    { items: { medal_star: { name: t('ch1.item.i001', 'Звезда'), desc: t('ch1.item.i002', 'Медаль.'), glyph: 'star' } } },
  );
  const found = findingsOf(raw, 'world/label-anchor');
  expect(found).toHaveLength(1);
  expect(found[0]?.message).toContain("'cellar.star' is a take hotspot's anchor");
  // The rect is inside the anchor, so the take rule is the whole refusal.
  expect(findingsOf(raw, 'world/label-size')).toEqual([]);
});

test('world: labels encode writes them back into the public world', () => {
  const body = toPublic(mustDecode(worldOf({ cellar: room('cellar', { labels: [label()] }) }))) as unknown as {
    readonly sections: { readonly manor: { readonly rooms: { readonly cellar: { readonly labels?: unknown; readonly bg: string } } } };
  };
  // The emitted world carries the room's labels at their own source path, beside the kernel's keys.
  expect(body.sections.manor.rooms.cellar.labels).toEqual([label()]);
  expect(body.sections.manor.rooms.cellar.bg).toBe('cellar');
  // A labelless world emits no labels key at all: its body and version are the kernel's own.
  const plain = toPublic(mustDecode(worldOf())) as unknown as { readonly sections: { readonly manor: { readonly rooms: { readonly hall: { readonly labels?: unknown } } } } };
  expect(plain.sections.manor.rooms.hall.labels).toBeUndefined();
});
