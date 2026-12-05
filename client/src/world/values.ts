// The per-player placeholder grammar and renderer (per-player §5.1): the one parser the build lint and the runtime
// share, the renderer with its runs, and the chapter a line ID belongs to. Pure (X4): types from story/staging.ts and
// story/catalog.ts only, no node:*, no value import outside the pure world layer.
import type { Result } from '../story/catalog.ts';
import type { ChapterId, PuzzleLocalId } from '../story/staging.ts';

/** `$code(<local>)` or `$code(<local>.<index>)`; `index` is null for the whole value. */
export type Placeholder = { readonly puzzle: PuzzleLocalId; readonly index: number | null };
/** A placeholder's half-open range in its text. */
export type PlaceholderSpan = { readonly start: number; readonly end: number; readonly ph: Placeholder };
/** `at` is the offset of the `$code(` that does not parse: `index` when its digits are not `[1-9][0-9]?`. */
export type PlaceholderError = { readonly at: number; readonly reason: 'syntax' | 'index' };
/** One `·` (U+00B7) per entry while a value is unavailable. */
export const VALUE_MASK = '\u00B7';
/**
 * shown: the digits. pending: the mask, shimmering; it may still resolve. still: the mask with no motion loop and no
 * Retry; it never resolves here (another chapter's text, a placeholder naming no per-player puzzle of this chapter,
 * a malformed one).
 */
export type ValueState = 'shown' | 'pending' | 'still';
/** A run of a shown text: plain text, or one rendered value. */
export type TextRun =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'value'; readonly puzzle: PuzzleLocalId; readonly index: number | null; readonly text: string; readonly state: ValueState };
/** A text as a view shows it: `text`, and, when it holds a value, its runs, whose texts concatenate to `text`. */
export type ShownText = { readonly text: string; readonly runs?: readonly TextRun[] };
/** What the renderer knows of one placeholder's puzzle; `len` sizes the mask, null (unknown here) gives three `·`. */
export type ValueLookup =
  | { readonly state: 'shown'; readonly value: readonly number[]; readonly max: number }
  | { readonly state: 'pending' | 'still'; readonly len: number | null };

const CODE = '$code(';
const LOCAL_RE = /^[a-z][a-z0-9_]*/;
const DIGITS_RE = /^[0-9]+/;
const INDEX_RE = /^[1-9][0-9]?$/;
/** The mask of a length nobody here knows. */
const UNKNOWN_MASK = VALUE_MASK.repeat(3);

/**
 * One `$code(` occurrence read as far as it goes: `end` is where the placeholder stops (a well-formed one after its
 * `)`), `error` why it is not one. A malformed occurrence still reports an `end`, so the renderer can mask it.
 */
function scan(text: string, start: number): { readonly end: number; readonly local: string; readonly index: number | null; readonly error: PlaceholderError['reason'] | null } {
  let at = start + CODE.length;
  const local = LOCAL_RE.exec(text.slice(at))?.[0] ?? '';
  if (local === '') {
    return { end: at, local, index: null, error: 'syntax' };
  }
  at += local.length;
  let index: number | null = null;
  if (text[at] === '.') {
    const digits = DIGITS_RE.exec(text.slice(at + 1))?.[0] ?? '';
    if (digits === '') {
      return { end: at + 1, local, index: null, error: 'syntax' };
    }
    at += 1 + digits.length;
    if (!INDEX_RE.test(digits)) {
      return { end: text[at] === ')' ? at + 1 : at, local, index: null, error: 'index' };
    }
    index = Number(digits);
  }
  if (text[at] !== ')') {
    return { end: at, local, index, error: 'syntax' };
  }
  return { end: at + 1, local, index, error: null };
}

/** Every placeholder of `text`, in order; the lint's and the renderer's one parser. Any other `$` is literal. */
export function placeholders(text: string): Result<readonly PlaceholderSpan[], PlaceholderError> {
  const spans: PlaceholderSpan[] = [];
  for (let at = text.indexOf(CODE); at !== -1; at = text.indexOf(CODE, scan(text, at).end)) {
    const found = scan(text, at);
    if (found.error !== null) {
      return { ok: false, error: { at, reason: found.error } };
    }
    spans.push({ start: at, end: found.end, ph: { puzzle: found.local as PuzzleLocalId, index: found.index } }); // the grammar checked it
  }
  return { ok: true, value: spans };
}

/** One placeholder's rendered text and state. */
function shown(l: ValueLookup, index: number | null): { readonly text: string; readonly state: ValueState } {
  if (l.state !== 'shown') {
    return { text: l.len === null ? UNKNOWN_MASK : VALUE_MASK.repeat(l.len), state: l.state };
  }
  if (index === null) {
    // Every entry in decimal, joined by '' while the answer is single-digit (1847), else by '-' (12-7-30).
    return { text: l.value.map((n) => String(n)).join(l.max <= 9 ? '' : '-'), state: 'shown' };
  }
  const entry = l.value[index - 1];
  // An index past the value's length can only come from a text the build lint refuses: the mask, never `undefined`.
  return entry === undefined ? { text: VALUE_MASK.repeat(l.value.length), state: 'still' } : { text: String(entry), state: 'shown' };
}

/**
 * `text` with each placeholder rendered through `lookup`; a malformed text renders every `$code(` as `still` and
 * never asks the lookup. `puzzles` lists the puzzles the text names, so a value change re-renders only the views that
 * hold one.
 */
export function renderText(text: string, lookup: (p: PuzzleLocalId) => ValueLookup): ShownText & { readonly puzzles: readonly PuzzleLocalId[] } {
  const parsed = placeholders(text);
  const runs: TextRun[] = [];
  const puzzles: PuzzleLocalId[] = [];
  let cursor = 0;
  const plain = (to: number): void => {
    if (to > cursor) {
      runs.push({ kind: 'text', text: text.slice(cursor, to) });
    }
  };
  if (parsed.ok) {
    for (const span of parsed.value) {
      const { puzzle, index } = span.ph;
      plain(span.start);
      if (!puzzles.includes(puzzle)) {
        puzzles.push(puzzle);
      }
      runs.push({ kind: 'value', puzzle, index, ...shown(lookup(puzzle), index) });
      cursor = span.end;
    }
  } else {
    for (let at = text.indexOf(CODE); at !== -1; at = text.indexOf(CODE, scan(text, at).end)) {
      const found = scan(text, at);
      plain(at);
      // A malformed occurrence names no puzzle a view could re-render on: its run is `still` and stays out of `puzzles`.
      runs.push({ kind: 'value', puzzle: found.local as PuzzleLocalId, index: null, text: UNKNOWN_MASK, state: 'still' });
      cursor = found.end;
    }
  }
  plain(text.length);
  const out = runs.map((r) => r.text).join('');
  return runs.some((r) => r.kind === 'value') ? { text: out, runs, puzzles } : { text: out, puzzles };
}

/** The chapter a line or choice ID belongs to: its first segment (`<chapter>.<knot>.<suffix>`); null when it has none. */
export function lineChapter(lineId: string): ChapterId | null {
  const first = lineId.split('.')[0];
  return first === undefined || first === '' ? null : (first as ChapterId); // an ID's first segment is its chapter id
}
