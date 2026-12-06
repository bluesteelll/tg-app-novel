// The key record's build half (per-player §3.8): the six rules over fixture records, the registry entry and the
// node-free pin. Every fixture record is written by `appendLines` over the empty log, so no chain is ever hand-written.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import type { ChapterId } from '../../src/story/staging.ts';
import type { WorldSource } from '../../src/world/types.ts';
import { fixKeyIds, moveKey, releaseKey, retireKey } from './fix.ts';
import { KEY_CODES, appendLines, checkExtends, encodeRecord, lintPuzzleKeys, parseRecord } from './keys.ts';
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

/** The lines a writer appended, or [] when it refused. */
function linesOf(r: { ok: true; appended: readonly string[] } | { ok: false; error: string }): readonly string[] {
  return r.ok ? r.appended : [];
}

/** The text a writer would write, or null when it refused or appended nothing. */
function textOf(r: { ok: true; text: string | null } | { ok: false; error: string }): string | null {
  return r.ok ? r.text : null;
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

test('fix-ids: a broken chain is refused, not rewritten', () => {
  // The record the tool wrote, its first line removed by hand. Every writer verifies the chain before it extends it,
  // so it refuses and writes nothing: a writer that recomputed cN from the log would repair the file, which the
  // design forbids (§3.8:404-410).
  const text = recordOf(['add ch1.gate', 'add ch1.drawer']);
  const written = parseRecord(text, sha256);
  if (!written.ok) {
    throw new Error('invariant: the tool wrote this record');
  }
  const broken = encodeRecord({ ...written.record, log: written.record.log.slice(1) });
  expect(fixKeyIds({ record: broken, chapters: [chapter('ch1', ['gate', 'drawer'])], sha256 })).toEqual({
    ok: false,
    error: 'chain mismatch at line 1: a line was removed or edited; restore the file from git',
  });
});

test('fix-ids: a rename moves its key to the new id', () => {
  // The world's renamed.puzzles says old_drawer is now drawer: the key that served ch1.old_drawer follows it, so the
  // rows a player paid for stay under the key. An add line for the new id would orphan them.
  const worlds = [chapter('ch1', ['gate', 'drawer'], { old_drawer: 'drawer' })];
  const r = fixKeyIds({ record: recordOf(['add ch1.gate', 'add ch1.old_drawer']), chapters: worlds, sha256 });
  expect(linesOf(r)).toEqual(['serve ch1.old_drawer ch1.drawer']);
  expect(textOf(r)).toBe(recordOf(['add ch1.gate', 'add ch1.old_drawer', 'serve ch1.old_drawer ch1.drawer']));
  // The six rules over the written record: the key serves the live id and its history holds the source.
  expect(lintPuzzleKeys({ record: textOf(r), chapters: worlds, sha256 })).toEqual([]);
});

test('fix-ids: a new puzzle gets its own key', () => {
  // A puzzle added to a world: no key serves it, so step (2) appends add <id> and the chain extends from cN.
  const worlds = [chapter('ch1', ['gate', 'drawer'])];
  const r = fixKeyIds({ record: recordOf(['add ch1.gate']), chapters: worlds, sha256 });
  expect(linesOf(r)).toEqual(['add ch1.drawer']);
  expect(textOf(r)).toBe(recordOf(['add ch1.gate', 'add ch1.drawer']));
  expect(lintPuzzleKeys({ record: textOf(r), chapters: worlds, sha256 })).toEqual([]);
  // An id that is already a key in the log is refused, never written: its rows would answer another puzzle.
  const refused = fixKeyIds({ record: recordOf(['add ch1.gate', 'add ch1.old', 'retire ch1.old']), chapters: [chapter('ch1', ['gate', 'old'])], sha256 });
  expect(refused).toEqual({ ok: false, error: 'ch1.old is a live puzzle and already a key in the log: no writer can serve it; restore the record from git' });
});

test('fix-ids: a second run appends nothing', () => {
  // Idempotence: the second run sees the target already served by the key that moved, so it writes no byte at all -
  // not even the same file again.
  const worlds = [chapter('ch1', ['gate', 'drawer'], { old_drawer: 'drawer' })];
  const first = fixKeyIds({ record: recordOf(['add ch1.gate', 'add ch1.old_drawer']), chapters: worlds, sha256 });
  expect(linesOf(first)).toEqual(['serve ch1.old_drawer ch1.drawer']);
  expect(fixKeyIds({ record: textOf(first), chapters: worlds, sha256 })).toEqual({ ok: true, text: null, appended: [] });
});

test('fix-ids: a cross-chapter move serves the new id', () => {
  // A cross-chapter move renamed cannot express: the key follows the puzzle into ch2 under its new full id.
  const record = recordOf(['add ch1.gate']);
  const moved = moveKey({ record, from: 'ch1.gate', to: 'ch2.moved', sha256 });
  expect(linesOf(moved)).toEqual(['serve ch1.gate ch2.moved']);
  expect(textOf(moved)).toBe(recordOf(['add ch1.gate', 'serve ch1.gate ch2.moved']));
  // Every refusal writes nothing: a move onto itself, a keyless source, a doubly-served source, an occupied target and
  // a target that is a key in the log; an absent record has no key to move.
  expect(moveKey({ record, from: 'ch1.gate', to: 'ch1.gate', sha256 })).toEqual({ ok: false, error: 'ch1.gate is its own target: nothing to move' });
  expect(moveKey({ record, from: 'ch1.gone', to: 'ch2.moved', sha256 })).toEqual({ ok: false, error: 'no key serves ch1.gone: nothing to move' });
  const two = recordOf(['add ch1.a', 'add ch1.b', 'serve ch1.a ch1.b']);
  expect(moveKey({ record: two, from: 'ch1.b', to: 'ch2.moved', sha256 })).toEqual({ ok: false, error: 'ch1.b is served by 2 keys (ch1.a, ch1.b); restore the record from git' });
  const occupied = recordOf(['add ch1.gate', 'add ch2.cabinet']);
  expect(moveKey({ record: occupied, from: 'ch1.gate', to: 'ch2.cabinet', sha256 })).toEqual({
    ok: false,
    error: "ch2.cabinet is already served by ch2.cabinet: a move cannot merge two keys' rows",
  });
  const keyTarget = recordOf(['add ch1.gate', 'add ch1.old', 'retire ch1.old']);
  expect(moveKey({ record: keyTarget, from: 'ch1.gate', to: 'ch1.old', sha256 })).toEqual({
    ok: false,
    error: 'ch1.old is already a key in the log (retired or serving another id); restore the record from git',
  });
  expect(moveKey({ record: null, from: 'ch1.gate', to: 'ch2.moved', sha256 })).toEqual({
    ok: false,
    error: 'story/puzzle-keys.json does not exist, so no key serves ch1.gate: nothing to move',
  });
  // The written move is what the next gate run judges, and it names the source: the key that served ch1.gate now names
  // ch2.moved while ch1.gate is still live. No writer can unserve an id, so this is the restore-from-git case.
  expect(lintPuzzleKeys({ record: textOf(moved), chapters: [chapter('ch1', ['gate']), chapter('ch2', ['moved'])], sha256 })).toEqual([
    at('puzzle-key/retired-reused', 'ch1.gate is a live puzzle and a key that now serves ch2.moved; restore the record from git'),
  ]);
});

test('keys: a log that does not extend the last released log is refused', () => {
  // The released log, and a restored pre-release copy with a retire line: exactly as long, and not a prefix. A check
  // that compared lengths would pass it, and the restore-from-git hole would stay open.
  const released = recordOf(['add ch1.gate', 'add ch1.drawer', 'release r1']);
  const restored = recordOf(['add ch1.gate', 'add ch1.drawer', 'retire ch1.drawer']);
  expect(checkExtends(released, released, sha256)).toEqual({ ok: true });
  expect(checkExtends(recordOf(['add ch1.gate', 'add ch1.drawer', 'release r1', 'retire ch1.gate']), released, sha256)).toEqual({ ok: true });
  const refused = checkExtends(restored, released, sha256);
  expect(refused.ok).toBe(false);
  expect(refused.ok ? null : { index: refused.index, reason: refused.reason }).toEqual({
    index: 2,
    reason: 'line 3 of the released log is "release r1", the current log has "retire ch1.drawer"',
  });
  // A log that lost a line is refused, and so is a released record whose chain does not verify.
  expect(checkExtends(recordOf(['add ch1.gate', 'release r1']), released, sha256).ok).toBe(false);
  const written = parseRecord(released, sha256);
  if (!written.ok) {
    throw new Error('invariant: the tool wrote this record');
  }
  expect(checkExtends(released, encodeRecord({ ...written.record, log: written.record.log.slice(1) }), sha256).ok).toBe(false);
});

test('fix-ids: an absent record is seeded with a key per live puzzle', () => {
  // K1: an absent record is the empty log, so step (2) applies to every live puzzle and the file is created - the only
  // tool that can create it. A key step that refused an absent record would leave the lane permanently red.
  const worlds = [chapter('ch1', ['gate', 'drawer']), chapter('ch2', ['cabinet'])];
  const r = fixKeyIds({ record: null, chapters: worlds, sha256 });
  expect(linesOf(r)).toEqual(['add ch1.gate', 'add ch1.drawer', 'add ch2.cabinet']);
  expect(textOf(r)).toBe(recordOf(['add ch1.gate', 'add ch1.drawer', 'add ch2.cabinet']));
  expect(lintPuzzleKeys({ record: textOf(r), chapters: worlds, sha256 })).toEqual([]);
  // A repo with no live puzzle and no record stays record-less: nothing to write is not an empty file.
  expect(fixKeyIds({ record: null, chapters: [chapter('ch1', [])], sha256 })).toEqual({ ok: true, text: null, appended: [] });
});

test('fix-ids: a retire before a release appends its line', () => {
  const record = recordOf(['add ch1.gate', 'add ch1.old']);
  const r = retireKey({ record, id: 'ch1.old', sha256 });
  expect(linesOf(r)).toEqual(['retire ch1.old']);
  expect(textOf(r)).toBe(recordOf(['add ch1.gate', 'add ch1.old', 'retire ch1.old']));
  expect(lintPuzzleKeys({ record: textOf(r), chapters: [chapter('ch1', ['gate'])], sha256 })).toEqual([]);
  // A retire after a release is the lint's refusal, not the writer's: the writer only extends the log, and the same run
  // reports puzzle-key/retire-after-release.
  const after = retireKey({ record: recordOf(['add ch1.gate', 'add ch1.old', 'release r1']), id: 'ch1.old', sha256 });
  expect(linesOf(after)).toEqual(['retire ch1.old']);
  expect(lintPuzzleKeys({ record: textOf(after), chapters: [chapter('ch1', ['gate'])], sha256 })).toEqual([
    at('puzzle-key/retire-after-release', 'line 4: retire ch1.old after release r1: refused until the compensation step for bought hints exists'),
  ]);
  // Nothing to retire: an absent record and a puzzle no key serves.
  expect(retireKey({ record: null, id: 'ch1.old', sha256 })).toEqual({
    ok: false,
    error: 'story/puzzle-keys.json does not exist, so no key serves ch1.old: nothing to retire',
  });
  expect(retireKey({ record, id: 'ch1.gone', sha256 })).toEqual({ ok: false, error: 'no key serves ch1.gone: nothing to retire' });
});

test('fix-ids: a release line is appended and the chain extends', () => {
  const record = recordOf(['add ch1.gate']);
  const r = releaseKey({ record, label: 'r1', sha256 });
  expect(linesOf(r)).toEqual(['release r1']);
  expect(textOf(r)).toBe(recordOf(['add ch1.gate', 'release r1']));
  // The chain was extended from the stored link, not recomputed: the written text is what the tool's own primitive
  // produces, and it verifies.
  expect(parseRecord(textOf(r), sha256).ok).toBe(true);
  // An absent record and a label that is not one word are refused.
  expect(releaseKey({ record: null, label: 'r1', sha256 })).toEqual({
    ok: false,
    error: 'story/puzzle-keys.json does not exist: a release line over an empty log would serve nothing',
  });
  expect(releaseKey({ record, label: 'r 1', sha256 })).toEqual({ ok: false, error: 'the release label must be one word, got "r 1"' });
});
