// The per-player placeholder grammar and renderer (per-player §5.1): the server's vectors are the oracle for the
// join rule and for the render of every template shape. The app program has no `node:fs`, so the fixture is read
// through `?raw`, as src/story/dsl-doc.test.ts reads the committed doc and catalogs.
import { expect, test } from 'vitest';

import vectorsText from '../../../server/tests/fixtures/values/vectors.json?raw';
import type { PuzzleLocalId } from '../story/staging.ts';
import { lineChapter, placeholders, renderText } from './values.ts';
import type { TextRun, ValueLookup } from './values.ts';

type VectorRow = { readonly template: string; readonly own: string; readonly value: readonly number[]; readonly max: number; readonly text: string };
/** U+00B7, spelled here and not imported: the mask's character is pinned by these tests, never by the module's own export. */
const MASK = '\u00B7';
const vectors = JSON.parse(vectorsText) as { readonly render: readonly VectorRow[] };

/** The row's own puzzle shows its value; any other puzzle of the text is `still` with an unknown length. */
function lookupOf(row: VectorRow): (p: PuzzleLocalId) => ValueLookup {
  return (p) => (p === row.own ? { state: 'shown', value: row.value, max: row.max } : { state: 'still', len: null });
}

const valueRuns = (runs: readonly TextRun[] | undefined): ReadonlyArray<Extract<TextRun, { kind: 'value' }>> =>
  (runs ?? []).filter((r): r is Extract<TextRun, { kind: 'value' }> => r.kind === 'value');

test('values: render matches the server vectors', () => {
  expect(vectors.render).toHaveLength(13);
  for (const row of vectors.render) {
    const shown = renderText(row.template, lookupOf(row));
    expect(shown.text, row.template).toBe(row.text);
    // `puzzles` names the puzzles the text holds, once each, so a value change re-renders only the views naming one.
    expect(shown.puzzles, row.template).toEqual(row.template.includes('$code(') ? [row.own] : []);
  }
});

test('values: a malformed placeholder renders still', () => {
  // A malformed text never resolves and never asks the lookup: the mask, no motion, no Retry.
  const never = (): ValueLookup => {
    throw new Error('a malformed text must not ask the lookup');
  };
  for (const bad of ['Код: $code(', 'Код: $code(drawer', 'Код: $code(1x)', 'Код: $code(drawer.0)', 'Код: $code(drawer.x)']) {
    const shown = renderText(bad, never);
    expect(shown.text, bad).toContain(MASK.repeat(3));
    expect(valueRuns(shown.runs), bad).toEqual([expect.objectContaining({ state: 'still', text: MASK.repeat(3) })]);
  }
  // The one parser refuses the same texts, at the placeholder's own offset, with its reason.
  expect(placeholders('Код: $code(')).toEqual({ ok: false, error: { at: 5, reason: 'syntax' } });
  expect(placeholders('Код: $code(drawer')).toEqual({ ok: false, error: { at: 5, reason: 'syntax' } });
  expect(placeholders('Код: $code(1x)')).toEqual({ ok: false, error: { at: 5, reason: 'syntax' } });
  expect(placeholders('Код: $code(drawer.0)')).toEqual({ ok: false, error: { at: 5, reason: 'index' } });
  expect(placeholders('Код: $code(drawer.100)')).toEqual({ ok: false, error: { at: 5, reason: 'index' } });
  expect(placeholders('Код: $code(drawer.x)')).toEqual({ ok: false, error: { at: 5, reason: 'syntax' } });
  // A well-formed text parses to its spans; any other `$` is literal.
  expect(placeholders('Цена $5 за $code(drawer)')).toEqual({
    ok: true,
    value: [{ start: 11, end: 24, ph: { puzzle: 'drawer', index: null } }],
  });
});

test('values: runs concatenate to the text', () => {
  const shown = renderText('Код: $code(drawer), первая — $code(drawer.1).', () => ({ state: 'shown', value: [1, 8, 4, 7], max: 9 }));
  expect(shown.runs?.map((r) => r.text).join('')).toBe(shown.text);
  expect(shown.text).toBe('Код: 1847, первая — 1.');
  expect(valueRuns(shown.runs).map((r) => [r.puzzle, r.index, r.state, r.text])).toEqual([
    ['drawer', null, 'shown', '1847'],
    ['drawer', 1, 'shown', '1'],
  ]);
  // A text with no placeholder is one plain run: `runs` is absent.
  const plain = renderText('Без кода.', () => {
    throw new Error('a text without a placeholder must not ask the lookup');
  });
  expect(plain).toEqual({ text: 'Без кода.', puzzles: [] });
  // A value that is not shown carries the mask sized by `len`, three when the length is unknown here.
  const pending = renderText('$code(dial)', () => ({ state: 'pending', len: 3 }));
  expect(pending.text).toBe(MASK.repeat(3));
  const unknown = renderText('$code(dial)', () => ({ state: 'still', len: null }));
  expect(unknown.text).toBe(MASK.repeat(3));
});

test('values: a line id gives its chapter', () => {
  expect(lineChapter('ch1.drawer.h003')).toBe('ch1');
  expect(lineChapter('ch12.knot.choice1')).toBe('ch12');
  expect(lineChapter('')).toBeNull();
  expect(lineChapter('.drawer.h003')).toBeNull();
});
