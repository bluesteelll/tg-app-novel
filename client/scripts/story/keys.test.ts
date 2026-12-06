// The key record's build half (per-player §3.8): the six rules over fixture records, the registry entry and the
// node-free pin. Every fixture record is written by `appendLines` over the empty log, so no chain is ever hand-written.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import type { ChapterId } from '../../src/story/staging.ts';
import type { WorldSource } from '../../src/world/types.ts';
import { KEY_CODES, appendLines, encodeRecord, lintPuzzleKeys, parseRecord } from './keys.ts';
import { MECHANIC_LINTS } from './mechanics/index.ts';

/** The chain's hash, bound the way story.ts binds it. */
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** A record whose log is `lines`, written by the tool's own extend primitive over the empty log. */
function recordOf(lines: readonly string[]): string {
  const empty = parseRecord(null, sha256);
  if (!empty.ok) {
    throw new Error('invariant: an absent record is the empty log');
  }
  return appendLines(empty.record, lines, sha256).text;
}

/**
 * A chapter world for the rules below: the only keys they read are `puzzles`'s ids and `renamed.puzzles`. The rest of a
 * decoded world (items, docs, sections, mods, each puzzle's own data) is cast away, because no rule of this file reads
 * it and decoding a whole world per fixture would test the decoder instead of these rules.
 */
function chapter(id: string, puzzles: readonly string[], renamed?: Readonly<Record<string, string>>): { readonly id: ChapterId; readonly world: WorldSource } {
  const world = {
    format: 1,
    items: {},
    docs: {},
    puzzles: Object.fromEntries(puzzles.map((p) => [p, {}])),
    sections: {},
    mods: {},
    ...(renamed === undefined ? {} : { renamed: { puzzles: renamed } }),
  };
  return { id: id as ChapterId, world: world as unknown as WorldSource };
}

/** A repo file as text, its path from the repo root (as values.test.ts reads them). */
function readRepo(path: string): string {
  return readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
}

/** The record's findings as the gate prints them: the whole list, so a second finding cannot hide beside the first. */
const at = (code: string, message: string): { code: string; severity: string; file: string; line: number; message: string } => ({
  code,
  severity: 'E',
  file: 'story/puzzle-keys.json',
  line: 0,
  message,
});

test('story: a deleted record line breaks the chain', () => {
  // W4's edit: the record the tool wrote, with its first line removed by hand. The file keeps the chain of a log it no
  // longer has, so nothing reproduces it; the control above it is the same record unedited.
  const text = recordOf(['add ch1.gate', 'add ch1.desk_drawer', 'add ch2.cabinet']);
  const worlds = [chapter('ch1', ['gate', 'desk_drawer']), chapter('ch2', ['cabinet'])];
  expect(lintPuzzleKeys({ record: text, chapters: worlds, sha256 })).toEqual([]);
  const written = parseRecord(text, sha256);
  if (!written.ok) {
    throw new Error(`invariant: the tool's own record parses: ${written.error}`);
  }
  const edited = encodeRecord({ ...written.record, log: written.record.log.slice(1) });
  expect(lintPuzzleKeys({ record: edited, chapters: worlds, sha256 })).toEqual([
    at('puzzle-key/chain', 'chain mismatch at line 1: a line was removed or edited; restore the file from git'),
  ]);
});

test('story: a new puzzle without a recorded key is refused', () => {
  // A puzzle added to a world and --fix-ids not run: the record knows nothing of it.
  const record = recordOf(['add ch1.gate']);
  expect(lintPuzzleKeys({ record, chapters: [chapter('ch1', ['gate', 'drawer'])], sha256 })).toEqual([
    at('puzzle-key/unrecorded', 'ch1.drawer: no key serves it; run --fix-ids'),
  ]);
});

test('story: a deleted puzzle whose key is not retired is refused', () => {
  // The world lost `drawer` and its key still names it. The message names the only three fixes; the log's lines are
  // never one of them, which is why the record is built by appendLines and not by deleting a line.
  const record = recordOf(['add ch1.gate', 'add ch1.drawer']);
  const found = lintPuzzleKeys({ record, chapters: [chapter('ch1', ['gate'])], sha256 });
  expect(found).toEqual([
    at(
      'puzzle-key/dropped',
      'ch1.drawer serves ch1.drawer, which no chapter has: restore the puzzle, rename it (renamed.puzzles, then --fix-ids) or run --retire-puzzle ch1.drawer (refused after a release)',
    ),
  ]);
});

test('story: a retired key reused as a live id is refused', () => {
  // `old` was retired and a puzzle took its id again: the rows under the key would answer a different puzzle, and no
  // writer can unserve an id - the only remedy is restoring the record.
  const record = recordOf(['add ch1.gate', 'add ch1.old', 'retire ch1.old']);
  expect(lintPuzzleKeys({ record, chapters: [chapter('ch1', ['gate', 'old'])], sha256 })).toEqual([
    at('puzzle-key/retired-reused', 'ch1.old is a live puzzle and a retired key; restore the record from git'),
  ]);
});

test('story: a rename chain passes', () => {
  // §3.8:429's must-pass: a -> b before release r1, b -> c after it. Resolved, both entries end at c, and the one key
  // ch1.a served a, b and c in that order. A rule reading the raw map would look for a key serving ch1.b and refuse.
  const record = recordOf(['add ch1.a', 'serve ch1.a ch1.b', 'release r1', 'serve ch1.a ch1.c']);
  expect(lintPuzzleKeys({ record, chapters: [chapter('ch1', ['c'], { a: 'b', b: 'c' })], sha256 })).toEqual([]);
});

test('story: a rename into a puzzle with its own key is refused', () => {
  // A merge: `c` had its own key, so the rename's rows would meet another key's rows in one puzzle. The source key
  // still names a puzzle the world lost (the serve line a merge forbids was never written), hence the dropped finding.
  const record = recordOf(['add ch1.a', 'add ch1.c']);
  const found = lintPuzzleKeys({ record, chapters: [chapter('ch1', ['c'], { a: 'c' })], sha256 });
  expect(found.map((f) => f.code)).toEqual(['puzzle-key/dropped', 'puzzle-key/rename-agrees', 'puzzle-key/rename-agrees']);
  expect(found[1]?.message).toBe('ch1.a -> ch1.c: the key serving it (ch1.c) never served ch1.a; run --fix-ids');
  expect(found[2]?.message).toBe('ch1.a -> ch1.c: ch1.a also served ch1.a, so two keys\' rows would meet; restore the record from git');
});

test('story: a retire after a release is refused', () => {
  // Before the first release nothing can exist under a key; after one, a retire needs the compensation step (OQ5),
  // which `RETIRE_COMPENSATED` switches on - flipping it is the only thing that lifts this finding.
  const record = recordOf(['add ch1.gate', 'add ch1.old', 'release r1', 'retire ch1.old']);
  expect(lintPuzzleKeys({ record, chapters: [chapter('ch1', ['gate'])], sha256 })).toEqual([
    at('puzzle-key/retire-after-release', 'line 4: retire ch1.old after release r1: refused until the compensation step for bought hints exists'),
  ]);
});

test('story: the key lint codes are registered once', () => {
  // The entry sits in MECHANIC_LINTS once, with its own table's codes: a registration that typed nothing cannot pass
  // vacuously, and the entry registers codes only - its rules run from lintPuzzleKeys, never from the world runner.
  const ids = MECHANIC_LINTS.map((l) => l.id);
  expect(ids.filter((id) => id === 'keys')).toHaveLength(1);
  const entry = MECHANIC_LINTS.find((l) => l.id === 'keys');
  expect(entry === undefined ? [] : Object.keys(entry.codes).sort()).toEqual(Object.keys(KEY_CODES).sort());
  expect(entry !== undefined && 'runsFrom' in entry ? entry.runsFrom : null).toBe('story');
});

test('keys: keys.ts imports no node module', () => {
  // keys.ts is compiled by the app program too (mechanics/index.ts registers KEY_LINT), where a `node:` import turns
  // `npm run check` red (§3.8). The regex reads both quote styles and the `import(...)` form, and the count proves the
  // guard read the file's imports instead of matching nothing.
  const IMPORT_RE = /\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g;
  const specifiers = [...readRepo('client/scripts/story/keys.ts').matchAll(IMPORT_RE)].map((m) => m[1] ?? '');
  expect(specifiers.length).toBeGreaterThan(0);
  expect(specifiers.filter((s) => s.startsWith('node:'))).toEqual([]);
});

test('story: an absent record leaves every live puzzle unrecorded', () => {
  // K1: an absent record is the EMPTY LOG (chain c0), never "skip". Deleting story/puzzle-keys.json must not switch the
  // six rules off - it is the cheapest edit of the file, and the one the chain exists to catch.
  expect(lintPuzzleKeys({ record: null, chapters: [chapter('ch1', ['gate', 'drawer']), chapter('ch2', ['cabinet'])], sha256 })).toEqual([
    at('puzzle-key/unrecorded', 'ch1.gate: no key serves it; run --fix-ids'),
    at('puzzle-key/unrecorded', 'ch1.drawer: no key serves it; run --fix-ids'),
    at('puzzle-key/unrecorded', 'ch2.cabinet: no key serves it; run --fix-ids'),
  ]);
});

test('story: two keys serving one live puzzle are refused', () => {
  // §3.8:426's other half: exactly one key. Two keys serving one live id would make emit's id -> key inversion
  // multi-valued, and picking one arbitrarily orphans a paid unlock stored under the other.
  const record = recordOf(['add ch1.a', 'add ch1.b', 'serve ch1.a ch1.b']);
  expect(lintPuzzleKeys({ record, chapters: [chapter('ch1', ['b'])], sha256 })).toEqual([
    at('puzzle-key/unrecorded', 'ch1.b: served by 2 keys (ch1.a, ch1.b); restore the record from git'),
  ]);
});
