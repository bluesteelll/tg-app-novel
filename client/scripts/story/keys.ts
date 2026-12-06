// The key record's build half (per-player §3.8): `story/puzzle-keys.json` is an append-only, hash-chained event log,
// and the key map every rule reads is replayed from it - it exists nowhere as editable data. Build only and
// node-free: mechanics/index.ts registers KEY_LINT, so the app program compiles this file through lint.ts, where a
// `node:` import turns `npm run check` red; the chain's SHA-256 is therefore a parameter of every function that reads
// or extends it, bound to node:crypto's createHash by story.ts and by keys.test.ts (as fix.ts takes its suffixes).
import type { ChapterId, PuzzleLocalId } from '../../src/story/staging.ts';
import { finalTarget } from '../../src/world/decode.ts';
import type { WorldSource } from '../../src/world/types.ts';
import type { Finding, Severity } from './lint.ts';
import type { WorldLint } from './mechanics/index.ts';

/** The six codes of §3.8's table: every one a refusal. */
export const KEY_CODES = {
  'puzzle-key/chain': 'E',
  'puzzle-key/unrecorded': 'E',
  'puzzle-key/dropped': 'E',
  'puzzle-key/retired-reused': 'E',
  'puzzle-key/rename-agrees': 'E',
  'puzzle-key/retire-after-release': 'E',
} as const satisfies Readonly<Record<string, Severity>>;
type KeyCode = keyof typeof KEY_CODES;

/** One line of MECHANIC_LINTS whose rules run from `lintPuzzleKeys` in scripts/story.ts, never from the world runner. */
export const KEY_LINT: WorldLint<KeyCode> = { id: 'keys', codes: KEY_CODES, runsFrom: 'story' };

/**
 * False until the lane that builds the compensation step for bought hints (OQ5) flips it: a `retire` after a
 * `release` line would orphan a shipped unlock, so the rule below refuses it while this is false.
 */
export const RETIRE_COMPENSATED = false;

/** One line of the log, parsed: the four kinds §3.8's table lists, each written by one tool. */
export type KeyLine =
  | { readonly kind: 'add'; readonly id: string }
  | { readonly kind: 'serve'; readonly key: string; readonly id: string }
  | { readonly kind: 'retire'; readonly key: string }
  | { readonly kind: 'release'; readonly label: string };

/** The record as the file holds it: the log's lines and the hex of the chain's last link. */
export type KeyRecord = { readonly format: 1; readonly log: readonly string[]; readonly chain: string };

/** The replayed key map: the id each key serves now (null once retired), and every id it has served, in order. */
export type KeyMap = {
  readonly current: ReadonlyMap<string, string | null>;
  readonly history: ReadonlyMap<string, readonly string[]>;
};

/** The chain's first link, hashed from a fixed string: a constant, so an absent record needs no log to derive it. */
const C0_TEXT = 'tg-novel puzzle-keys 1';
const CHAIN_RE = /^[0-9a-f]{64}$/;
/** Every finding of these rules names the record itself: it is build-only, and none of its lines is an author's. */
export const RECORD_FILE = 'story/puzzle-keys.json';

function isObject(v: unknown): v is Readonly<Record<string, unknown>> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isLines(v: unknown): v is readonly string[] {
  return Array.isArray(v) && v.every((line: unknown) => typeof line === 'string');
}

/** One log line, parsed; null when it is none of the four kinds (the chain rule refuses a line that does not parse). */
function parseLine(line: string): KeyLine | null {
  const [kind, a, b, ...rest] = line.split(' ');
  if (rest.length > 0 || a === undefined || a === '') {
    return null;
  }
  switch (kind) {
    case 'add':
      return b === undefined ? { kind: 'add', id: a } : null;
    case 'serve':
      return b === undefined || b === '' ? null : { kind: 'serve', key: a, id: b };
    case 'retire':
      return b === undefined ? { kind: 'retire', key: a } : null;
    case 'release':
      return b === undefined ? { kind: 'release', label: a } : null;
    default:
      return null;
  }
}

/**
 * The record's text as a record, its chain verified: a removed, edited, inserted or reordered line changes the last
 * link, and a broken chain is refused, never repaired. An absent file (null) is the EMPTY LOG whose chain is c0, never
 * "skip": deleting the record must not switch the six rules off.
 */
export function parseRecord(text: string | null, sha256: (text: string) => string): { ok: true; record: KeyRecord } | { ok: false; error: string } {
  if (text === null) {
    return { ok: true, record: { format: 1, log: [], chain: sha256(C0_TEXT) } };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: `the record is not JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (!isObject(raw)) {
    return { ok: false, error: 'the record is not an object' };
  }
  if (raw['format'] !== 1) {
    return { ok: false, error: `the record's format is ${JSON.stringify(raw['format'] ?? null)}, not 1` };
  }
  const log = raw['log'];
  if (!isLines(log)) {
    return { ok: false, error: "the record's log is not a list of lines" };
  }
  const chain = raw['chain'];
  if (typeof chain !== 'string' || !CHAIN_RE.test(chain)) {
    return { ok: false, error: 'the record has no chain: it is not a 64-character lower-case hex digest' };
  }
  // The file stores only the last link, so a mismatch cannot be localized: it is reported at the log's first line.
  let at = sha256(C0_TEXT);
  for (const line of log) {
    at = sha256(`${at}\n${line}`);
  }
  if (at !== chain) {
    return { ok: false, error: 'chain mismatch at line 1: a line was removed or edited; restore the file from git' };
  }
  return { ok: true, record: { format: 1, log, chain } };
}

/** The exact file text of a record. */
export function encodeRecord(record: KeyRecord): string {
  return `${JSON.stringify({ format: record.format, log: [...record.log], chain: record.chain }, null, 2)}\n`;
}

/**
 * The record with `lines` appended, its chain extended from the stored link - never recomputed from c0, so a record
 * whose chain is wrong cannot be "fixed" by appending. No lines: the same record and the same text.
 */
export function appendLines(record: KeyRecord, lines: readonly string[], sha256: (text: string) => string): { record: KeyRecord; text: string } {
  let chain = record.chain;
  for (const line of lines) {
    chain = sha256(`${chain}\n${line}`);
  }
  const next: KeyRecord = { format: 1, log: [...record.log, ...lines], chain };
  return { record: next, text: encodeRecord(next) };
}

/**
 * The key map, replayed: `add k` -> k serves k (refused if k exists); `serve k i` -> k serves i (k exists, not
 * retired); `retire k` -> nothing serves k; `release` changes no map. A line that does not parse, or a step the log
 * cannot follow, is an error the chain rule reports - the log is never repaired.
 */
export function replay(record: KeyRecord): { ok: true; map: KeyMap } | { ok: false; error: string } {
  const rows = new Map<string, { current: string | null; history: string[] }>();
  for (const [i, line] of record.log.entries()) {
    const at = `line ${i + 1}`;
    const entry = parseLine(line);
    if (entry === null) {
      return { ok: false, error: `${at} is not a key line: ${JSON.stringify(line)}` };
    }
    switch (entry.kind) {
      case 'add': {
        if (rows.has(entry.id)) {
          return { ok: false, error: `${at}: add ${entry.id}: the key already exists` };
        }
        rows.set(entry.id, { current: entry.id, history: [entry.id] });
        break;
      }
      case 'serve': {
        const row = rows.get(entry.key);
        if (row === undefined) {
          return { ok: false, error: `${at}: serve ${entry.key} ${entry.id}: no such key` };
        }
        if (row.current === null) {
          return { ok: false, error: `${at}: serve ${entry.key} ${entry.id}: the key is retired` };
        }
        row.current = entry.id;
        row.history.push(entry.id);
        break;
      }
      case 'retire': {
        const row = rows.get(entry.key);
        if (row === undefined) {
          return { ok: false, error: `${at}: retire ${entry.key}: no such key` };
        }
        row.current = null;
        break;
      }
      case 'release':
        break;
      default: {
        const _never: never = entry;
        return { ok: false, error: `${at}: ${JSON.stringify(_never)}` };
      }
    }
  }
  const current = new Map<string, string | null>();
  const history = new Map<string, readonly string[]>();
  for (const [key, row] of rows) {
    current.set(key, row.current);
    history.set(key, row.history);
  }
  return { ok: true, map: { current, history } };
}

/** Every live puzzle's full id, in chapter order and then in the world's own key order. */
function liveIds(chapters: readonly { readonly id: ChapterId; readonly world: WorldSource }[]): string[] {
  const out: string[] = [];
  for (const { id, world } of chapters) {
    for (const local of Object.keys(world.puzzles)) {
      out.push(`${id}.${local}`);
    }
  }
  return out;
}

/**
 * The six rules over one record and the chapters it must cover, every finding reported. The chain is verified before
 * anything reads the log, and a record it refuses ends the pass: no other rule may judge a log whose lines are not
 * the ones the chain covers.
 */
export function lintPuzzleKeys(input: {
  readonly record: string | null;
  readonly chapters: readonly { readonly id: ChapterId; readonly world: WorldSource }[];
  readonly sha256: (text: string) => string;
}): Finding[] {
  const out: Finding[] = [];
  const report = (code: KeyCode, message: string): void => {
    out.push({ code, severity: KEY_CODES[code], file: RECORD_FILE, line: 0, message });
  };
  const parsed = parseRecord(input.record, input.sha256);
  if (!parsed.ok) {
    report('puzzle-key/chain', parsed.error);
    return out;
  }
  const replayed = replay(parsed.record);
  if (!replayed.ok) {
    report('puzzle-key/chain', replayed.error);
    return out;
  }
  const { current, history } = replayed.map;
  const live = liveIds(input.chapters);
  const liveSet = new Set(live);
  /** Every id a key serves now -> the keys serving it, in log order. */
  const servers = new Map<string, string[]>();
  for (const [key, id] of current) {
    if (id === null) {
      continue;
    }
    const keys = servers.get(id);
    if (keys === undefined) {
      servers.set(id, [key]);
    } else {
      keys.push(key);
    }
  }

  // Every live puzzle is served by exactly one key (§3.8:426), both halves: none, and more than one.
  for (const id of live) {
    const keys = servers.get(id) ?? [];
    if (keys.length === 1) {
      continue;
    }
    if (keys.length === 0) {
      // A live id that is itself a key is `retired-reused` below: no writer can serve it, so --fix-ids is no fix.
      if (!current.has(id)) {
        report('puzzle-key/unrecorded', `${id}: no key serves it; run --fix-ids`);
      }
      continue;
    }
    report('puzzle-key/unrecorded', `${id}: served by ${keys.length} keys (${keys.join(', ')}); restore the record from git`);
  }

  // Every key that is not retired serves a live puzzle; the only fixes are the three named here, never removing a line.
  for (const [key, id] of current) {
    if (id === null || liveSet.has(id)) {
      continue;
    }
    report('puzzle-key/dropped', `${key} serves ${id}, which no chapter has: restore the puzzle, rename it (renamed.puzzles, then --fix-ids) or run --retire-puzzle ${id} (refused after a release)`);
  }

  // No live puzzle's id is a key that is retired or serves another id: its rows would sit under a name the load refuses.
  for (const id of live) {
    const served = current.get(id);
    if (served === undefined) {
      continue;
    }
    if (served === null) {
      report('puzzle-key/retired-reused', `${id} is a live puzzle and a retired key; restore the record from git`);
    } else if (served !== id) {
      report('puzzle-key/retired-reused', `${id} is a live puzzle and a key that now serves ${served}; restore the record from git`);
    }
  }

  // Over each chapter's RESOLVED renamed.puzzles (a chain ends at its final target): the key serving `ch.t` served
  // `ch.src`, and no other key did - a merge would meet two keys' rows in one puzzle.
  for (const { id: chapter, world } of input.chapters) {
    const map: Readonly<Record<string, string>> = world.renamed?.puzzles ?? {};
    for (const src of Object.keys(map)) {
      const target = finalTarget(map, src);
      if (target === null) {
        continue; // a cycle: `world/renamed-cycle` refuses it
      }
      const from = `${chapter}.${src}`;
      const to = `${chapter}.${target}`;
      const owners = servers.get(to) ?? [];
      const owner = owners[0];
      if (owner === undefined) {
        report('puzzle-key/rename-agrees', `${from} -> ${to}: no key serves ${to}; run --fix-ids`);
        continue;
      }
      if (!(history.get(owner) ?? []).includes(from)) {
        report('puzzle-key/rename-agrees', `${from} -> ${to}: the key serving it (${owner}) never served ${from}; run --fix-ids`);
      }
      for (const [key, ids] of history) {
        if (key !== owner && ids.includes(from)) {
          report('puzzle-key/rename-agrees', `${from} -> ${to}: ${key} also served ${from}, so two keys' rows would meet; restore the record from git`);
        }
      }
    }
  }

  // A `retire` after any `release` line is refused while the compensation step for bought hints does not exist.
  let released: string | null = null;
  for (const [i, line] of parsed.record.log.entries()) {
    const entry = parseLine(line);
    if (entry === null) {
      continue; // the replay above already refused the log
    }
    if (entry.kind === 'release') {
      released ??= entry.label;
      continue;
    }
    if (entry.kind === 'retire' && released !== null && !RETIRE_COMPENSATED) {
      report('puzzle-key/retire-after-release', `line ${i + 1}: retire ${entry.key} after release ${released}: refused until the compensation step for bought hints exists`);
    }
  }
  return out;
}

/**
 * `--check-extends`: whether the current record extends a previously released one. Both chains are verified first, then
 * every line of the released log must be the same line at the same index of the current log. A prefix, never a length
 * comparison: a restored pre-release copy with one line appended is exactly as long as the log it must not extend.
 */
export function checkExtends(current: string | null, previous: string | null, sha256: (text: string) => string): { ok: true } | { ok: false; index: number; reason: string } {
  const now = parseRecord(current, sha256);
  if (!now.ok) {
    return { ok: false, index: 0, reason: `the current record is refused: ${now.error}` };
  }
  const was = parseRecord(previous, sha256);
  if (!was.ok) {
    return { ok: false, index: 0, reason: `the released record is refused: ${was.error}` };
  }
  for (const [i, line] of was.record.log.entries()) {
    const at = now.record.log[i];
    if (at !== line) {
      return { ok: false, index: i, reason: `line ${i + 1} of the released log is ${JSON.stringify(line)}, the current log has ${JSON.stringify(at ?? null)}` };
    }
  }
  return { ok: true };
}

/**
 * The key of every live puzzle of one chapter, by its local id. Total and single-valued, or it throws: emit may never
 * pick a key arbitrarily, because the server's rows live under the key and the other one would orphan a paid unlock.
 */
export function invertKeys(map: KeyMap, chapter: ChapterId, live: readonly PuzzleLocalId[]): ReadonlyMap<PuzzleLocalId, string> {
  const out = new Map<PuzzleLocalId, string>();
  for (const local of live) {
    const id = `${chapter}.${local}`;
    const keys = [...map.current].filter(([, served]) => served === id).map(([key]) => key);
    const [key, ...rest] = keys;
    if (key === undefined || rest.length > 0) {
      throw new Error(`invariant: ${id} is served by ${keys.length} keys, so no key can be emitted for it`);
    }
    out.set(local, key);
  }
  return out;
}
