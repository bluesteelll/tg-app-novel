// The per-player values store (per-player §5.2) over fakes: a scripted `getValues` / `restartPuzzle` whose answers the
// test lands by hand, a world and a chapter the test replaces, and the store's own change reports.
import { expect, test } from 'vitest';

import type { PlayerValue, ValuesResponse } from '../api/generated/api.ts';
import type { PuzzleId } from '../api/endpoints.ts';
import type { ApiError, Clock } from '../api/http.ts';
import { EMPTY_WORLD_STATE } from '../explore/state.ts';
import type { PuzzleOutcome, WorldState } from '../explore/state.ts';
import { valuesEn, valuesRu, vt } from '../i18n/values.ts';
import { decodeChapterMeta } from '../story/catalog.ts';
import type { LoadedChapter, Result } from '../story/catalog.ts';
import type { ChapterId, PuzzleLocalId } from '../story/staging.ts';
import { decodeWorldPublic, decodeWorldSource, toPublic } from '../world/decode.ts';
import type { WorldPublic } from '../world/types.ts';
import { createHeldOf, createValues } from './values.ts';
import type { HeldChapter, ValuesChange, ValuesDeps, ValuesStore } from './values.ts';

// ---------------------------------------------------------------------------------------------------------------
// The fakes

const CH1 = 'ch1' as ChapterId;
const CH2 = 'ch2' as ChapterId;
const DRAWER = 'drawer' as PuzzleLocalId;
const SAFE = 'safe' as PuzzleLocalId;
const OLD_DRAWER = 'desk_drawer' as PuzzleLocalId;
const MASK = '\u00B7'.repeat(4);

const CLOCK: Clock = { now: () => 0, setTimeout: () => 0, clearTimeout: () => {} };

/** A chapter as the store needs it: `puzzles` per-player, each a four-digit code, and its resolved puzzle renames. */
function held(id: ChapterId, puzzles: readonly PuzzleLocalId[] = [DRAWER], renames: readonly (readonly [PuzzleLocalId, PuzzleLocalId])[] = []): HeldChapter {
  const renamed: Record<PuzzleLocalId, PuzzleLocalId> = {};
  for (const [from, to] of renames) {
    renamed[from] = to;
  }
  return { id, perPlayer: new Map(puzzles.map((p) => [p, { len: 4, max: 9 }])), renamed };
}

/** The server's body of one value: `1847` unless `over` says otherwise. */
const body = (run: number, over: Partial<PlayerValue> = {}): PlayerValue => ({ value: [1, 8, 4, 7], run, attemptsLeft: null, spent: false, ...over });

/** A world whose puzzles hold the given outcomes; an absent puzzle has none. */
const worldOf = (puzzles: Readonly<Record<string, PuzzleOutcome>> = {}): WorldState => ({
  ...EMPTY_WORLD_STATE,
  puzzles: Object.fromEntries(Object.entries(puzzles).map(([k, outcome]) => [k, { outcome, attempts: 0, hintsOpened: 0 }])),
});

const values = (v: Readonly<Record<string, PlayerValue>>): Result<ValuesResponse, ApiError> => ({ ok: true, value: { values: v } });
const ok = <T,>(value: T): Result<T, ApiError> => ({ ok: true, value });
const net: Result<never, ApiError> = { ok: false, error: { kind: 'network', detail: 'offline' } };

type Fetch = { readonly chapter: ChapterId; readonly signal: AbortSignal | undefined; readonly answer: (r: Result<ValuesResponse, ApiError>) => void };
type Restart = { readonly id: PuzzleId; readonly from: number; readonly answer: (r: Result<PlayerValue, ApiError>) => void };

function harness(o: { chapter?: HeldChapter | null; world?: WorldState } = {}) {
  const fetches: Fetch[] = [];
  const restarts: Restart[] = [];
  const changes: ValuesChange[] = [];
  let chapter = o.chapter === undefined ? held(CH1) : o.chapter;
  let world = o.world ?? EMPTY_WORLD_STATE;
  let playing: PuzzleLocalId | null = null;
  const deps: ValuesDeps = {
    api: {
      getValues: (ch, opt) =>
        new Promise<Result<ValuesResponse, ApiError>>((resolve) => {
          fetches.push({ chapter: ch, signal: opt?.signal, answer: resolve });
        }),
      restartPuzzle: (id, from) =>
        new Promise<Result<PlayerValue, ApiError>>((resolve) => {
          restarts.push({ id, from, answer: resolve });
        }),
    },
    world: () => world,
    playing: () => playing,
    chapter: () => chapter,
    clock: CLOCK,
  };
  const store = createValues(deps);
  store.onChange((c) => changes.push(c));
  return {
    store,
    fetches,
    restarts,
    changes,
    setChapter: (c: HeldChapter | null): void => {
      chapter = c;
    },
    setWorld: (w: WorldState): void => {
      world = w;
    },
    setPlaying: (p: PuzzleLocalId | null): void => {
      playing = p;
    },
  };
}
type Harness = ReturnType<typeof harness>;

/** Lets the promise callbacks queued so far run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
}

/** The placeholder of `p` as a surface renders it. */
function rendered(store: ValuesStore, p: PuzzleLocalId, origin: ChapterId | null = null): { readonly text: string; readonly state: string } {
  const run = store.render(`$code(${p})`, origin).runs?.find((r) => r.kind === 'value');
  if (run === undefined || run.kind !== 'value') {
    throw new Error(`invariant: the placeholder of ${p} renders a value run`);
  }
  return { text: run.text, state: run.state };
}

const entryKind = (store: ValuesStore, p: PuzzleLocalId): string => store.entry(p).kind;

// ---------------------------------------------------------------------------------------------------------------
// The store (per-player §5.2)

test('values: a chapter without per-player puzzles makes no request', async () => {
  const h = harness({ chapter: held(CH1, []) });
  h.store.load();
  await settle();
  expect(h.fetches).toEqual([]);
  expect(h.store.held()).toBe(CH1);
  expect(h.store.failing()).toBe(false);
  expect(rendered(h.store, DRAWER)).toEqual({ text: '\u00B7'.repeat(3), state: 'still' });
  expect(h.changes).toEqual([]);
});

test('values: a load renders the value and masks before it', async () => {
  const h = harness();
  h.store.load();
  expect(h.fetches.map((f) => f.chapter)).toEqual([CH1]);
  expect(rendered(h.store, DRAWER)).toEqual({ text: MASK, state: 'pending' });
  expect(entryKind(h.store, DRAWER)).toBe('loading');
  h.fetches[0]?.answer(values({ drawer: body(1) }));
  await settle();
  expect(rendered(h.store, DRAWER)).toEqual({ text: '1847', state: 'shown' });
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'ready', v: { value: [1, 8, 4, 7], run: 1, attemptsLeft: null, spent: false, max: 9 } });
  expect(h.changes.at(-1)?.shown).toEqual([DRAWER]);
  expect(h.store.failing()).toBe(false);
});

test('values: a failed load masks and offers Retry', async () => {
  const h = harness();
  h.store.load();
  h.fetches[0]?.answer(net);
  await settle();
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'failed', last: null, cause: 'fetch' });
  expect(rendered(h.store, DRAWER)).toEqual({ text: MASK, state: 'pending' });
  expect(h.store.failing()).toBe(true);
  expect(h.changes.at(-1)?.failing).toBe(true);
  h.store.retry();
  expect(h.fetches.length).toBe(2);
  expect(h.restarts).toEqual([]);
  expect(h.store.failing()).toBe(false); // the prompt leaves at the tap
  h.fetches[1]?.answer(values({ drawer: body(1) }));
  await settle();
  expect(h.store.failing()).toBe(false);
  expect(rendered(h.store, DRAWER)).toEqual({ text: '1847', state: 'shown' });
});

test('values: dispose aborts the fetch and drops its response', async () => {
  const h = harness();
  h.store.load();
  const first = h.fetches[0];
  expect(first?.signal?.aborted).toBe(false);
  h.store.dispose();
  expect(first?.signal?.aborted).toBe(true);
  const before = h.changes.length;
  first?.answer(values({ drawer: body(1, { spent: true }) }));
  await settle();
  expect(h.store.held()).toBeNull();
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'failed', last: null, cause: 'unheld' });
  expect(h.restarts).toEqual([]);
  expect(h.changes.length).toBe(before);
  expect(h.store.lastShown(DRAWER)).toBeNull();
  h.store.dispose(); // a second call is a no-op
  expect(h.fetches.length).toBe(1);
});

test('values: another chapter\'s template renders still', async () => {
  const h = harness();
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(1) }));
  await settle();
  expect(rendered(h.store, DRAWER, CH2)).toEqual({ text: '\u00B7'.repeat(3), state: 'still' });
  expect(rendered(h.store, DRAWER, CH1)).toEqual({ text: '1847', state: 'shown' });
  expect(rendered(h.store, DRAWER, null)).toEqual({ text: '1847', state: 'shown' });
  h.setChapter(null);
  expect(rendered(h.store, DRAWER, null)).toEqual({ text: '\u00B7'.repeat(3), state: 'still' });
});

test('values: a template naming a renamed puzzle renders the new puzzle value', async () => {
  const h = harness({ chapter: held(CH1, [DRAWER], [[OLD_DRAWER, DRAWER]]) });
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(1) }));
  await settle();
  expect(rendered(h.store, OLD_DRAWER)).toEqual({ text: '1847', state: 'shown' });
  // The rename maps the template's id, not the store's entries: the old id holds nothing of its own.
  expect(h.store.entry(OLD_DRAWER)).toEqual({ kind: 'failed', last: null, cause: 'unheld' });
  expect(h.store.run(DRAWER)).toBe(1);
});

test('values: a failed activated refresh keeps the shown code', async () => {
  const h = harness();
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(1) }));
  await settle();
  const before = h.changes.length;
  h.store.refresh();
  expect(rendered(h.store, DRAWER)).toEqual({ text: '1847', state: 'shown' });
  expect(h.store.failing()).toBe(false);
  h.fetches[1]?.answer(net);
  await settle();
  expect(rendered(h.store, DRAWER)).toEqual({ text: '1847', state: 'shown' });
  expect(h.store.failing()).toBe(false);
  expect(entryKind(h.store, DRAWER)).toBe('ready');
  expect(h.changes.length).toBe(before); // no change reported
});

test('values: a refresh in flight keeps the code and ready resolves at once', async () => {
  const h = harness();
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(1) }));
  await settle();
  h.store.refresh();
  expect(h.fetches.length).toBe(2);
  let resolved = false;
  void h.store.ready(DRAWER).then(() => {
    resolved = true;
  });
  await settle();
  expect(resolved).toBe(true);
  expect(rendered(h.store, DRAWER)).toEqual({ text: '1847', state: 'shown' });
  expect(entryKind(h.store, DRAWER)).toBe('ready');
});

test('values: a failed refresh fails only the entries that hold no value', async () => {
  const h = harness({ chapter: held(CH1, [DRAWER, SAFE]) });
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(1), safe: body(1, { spent: true }) }));
  await settle();
  expect(h.restarts.map((r) => [r.id, r.from])).toEqual([['ch1.safe', 1]]);
  h.restarts[0]?.answer(net);
  await settle();
  expect(h.store.entry(SAFE)).toEqual({ kind: 'failed', last: expect.objectContaining({ run: 1 }), cause: 'restart' });
  expect(h.changes.filter((c) => c.failing).length).toBe(1);
  h.store.refresh();
  h.fetches[1]?.answer(net);
  await settle();
  expect(rendered(h.store, DRAWER)).toEqual({ text: '1847', state: 'shown' });
  expect(h.store.entry(SAFE)).toEqual({ kind: 'failed', last: expect.objectContaining({ run: 1 }), cause: 'restart' });
  expect(h.store.failing()).toBe(true);
  expect(h.changes.filter((c) => c.failing).length).toBe(1); // no second edge
});

test('values: a status naming a newer run masks that value until its refetch', async () => {
  const h = harness({ chapter: held(CH1, [DRAWER, SAFE]) });
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(3), safe: body(3) }));
  await settle();
  h.store.stale(DRAWER, 4);
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'superseded', v: expect.objectContaining({ run: 3 }), newer: 4 });
  expect(rendered(h.store, DRAWER)).toEqual({ text: MASK, state: 'pending' });
  expect(rendered(h.store, SAFE)).toEqual({ text: '1847', state: 'shown' });
  expect(h.fetches.length).toBe(2);
  h.fetches[1]?.answer(net);
  await settle();
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'failed', last: expect.objectContaining({ run: 3 }), cause: 'fetch' });
  expect(h.changes.at(-1)?.failing).toBe(true);
  expect(rendered(h.store, SAFE)).toEqual({ text: '1847', state: 'shown' });
  // At or below what the store knows: nothing.
  const before = h.changes.length;
  h.store.stale(DRAWER, 2);
  await settle();
  expect(h.fetches.length).toBe(2);
  expect(h.changes.length).toBe(before);
});

test('values: a late response never rolls the run back', async () => {
  const h = harness();
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(3, { spent: true }) }));
  await settle();
  expect(h.restarts.map((r) => r.from)).toEqual([3]);
  h.store.refresh(); // read before the restart commits
  h.restarts[0]?.answer(ok(body(4)));
  await settle();
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'ready', v: expect.objectContaining({ run: 4 }) });
  const mark = h.changes.length;
  h.fetches[1]?.answer(values({ drawer: body(3, { spent: true }) }));
  await settle();
  expect(h.store.run(DRAWER)).toBe(4);
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'ready', v: expect.objectContaining({ run: 4, spent: false }) });
  expect(h.changes.slice(mark).flatMap((c) => c.shown)).toEqual([]);
  expect(h.restarts.length).toBe(1);
});

test('values: attempts left only fall within a run', async () => {
  const h = harness();
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(3, { attemptsLeft: 3 }) }));
  await settle();
  h.store.answered(DRAWER, 3, { correct: false, solved: false, attemptsLeft: 1, spent: false });
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'ready', v: expect.objectContaining({ run: 3, attemptsLeft: 1 }) });
  h.store.refresh();
  h.fetches[1]?.answer(values({ drawer: body(3, { attemptsLeft: 2 }) }));
  await settle();
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'ready', v: expect.objectContaining({ run: 3, attemptsLeft: 1 }) });
  // An answer for another run is not this run's.
  h.store.answered(DRAWER, 2, { correct: false, solved: false, attemptsLeft: 0, spent: false });
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'ready', v: expect.objectContaining({ run: 3, attemptsLeft: 1 }) });
  // A spent own answer only turns `spent` on.
  h.store.answered(DRAWER, 3, { correct: false, solved: false, attemptsLeft: 0, spent: true });
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'ready', v: expect.objectContaining({ run: 3, attemptsLeft: 0, spent: true }) });
});

test('values: an older refetch failure leaves the newer one entry pending', async () => {
  const h = harness();
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(3) }));
  await settle();
  h.store.stale(DRAWER, 4);
  h.store.stale(DRAWER, 5);
  expect(h.fetches.length).toBe(3);
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'superseded', v: expect.objectContaining({ run: 3 }), newer: 5 });
  const mark = h.changes.length;
  h.fetches[1]?.answer(net);
  await settle();
  expect(entryKind(h.store, DRAWER)).toBe('superseded');
  expect(h.store.failing()).toBe(false);
  expect(h.changes.slice(mark)).toEqual([]);
  h.fetches[2]?.answer(values({ drawer: body(5) }));
  await settle();
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'ready', v: expect.objectContaining({ run: 5 }) });
});

test('values: a status during the first fetch refetches after it', async () => {
  const h = harness();
  h.store.load();
  h.store.stale(DRAWER, 4);
  expect(h.fetches.length).toBe(2);
  expect(entryKind(h.store, DRAWER)).toBe('loading');
  h.fetches[0]?.answer(values({ drawer: body(3) }));
  await settle();
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'superseded', v: expect.objectContaining({ run: 3 }), newer: 4 });
  expect(h.store.run(DRAWER)).toBe(3);
  expect(rendered(h.store, DRAWER)).toEqual({ text: MASK, state: 'pending' });
  h.fetches[1]?.answer(values({ drawer: body(4) }));
  await settle();
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'ready', v: expect.objectContaining({ run: 4 }) });
});

test('values: sync loads a chapter the store does not hold and keeps one it does', async () => {
  const h = harness();
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(1) }));
  await settle();
  expect(rendered(h.store, DRAWER)).toEqual({ text: '1847', state: 'shown' });
  h.store.sync(); // the chapter it holds: no request, the code stays
  await settle();
  expect(h.fetches.length).toBe(1);
  expect(rendered(h.store, DRAWER)).toEqual({ text: '1847', state: 'shown' });
  // A refresh in flight, then the chapter leaves: the generation is dropped and nothing reconciles.
  h.store.refresh();
  const held1 = h.fetches[1];
  h.setChapter(null);
  h.store.sync();
  await settle();
  expect(h.store.held()).toBeNull();
  expect(held1?.signal?.aborted).toBe(true);
  const mark = h.changes.length;
  held1?.answer(values({ drawer: body(1, { spent: true }) })); // its late body changes nothing
  await settle();
  expect(h.restarts).toEqual([]);
  expect(h.changes.length).toBe(mark);
  // The chapter comes back: one fetch, loading, then ready.
  h.setChapter(held(CH1));
  h.store.sync();
  await settle();
  expect(h.fetches.map((f) => f.chapter)).toEqual([CH1, CH1, CH1]);
  expect(entryKind(h.store, DRAWER)).toBe('loading');
  h.fetches[2]?.answer(values({ drawer: body(1) }));
  await settle();
  expect(entryKind(h.store, DRAWER)).toBe('ready');
  expect(h.changes.at(-1)?.shown).toEqual([DRAWER]);
  // Another chapter over this generation: one fetch for it, and nothing of ch1 stays.
  h.setChapter(held(CH2));
  h.store.sync();
  await settle();
  expect(h.fetches.at(-1)?.chapter).toBe(CH2);
  expect(h.store.held()).toBe(CH2);
  expect(h.store.run(DRAWER)).toBeNull();
  expect(entryKind(h.store, DRAWER)).toBe('loading');
});

test('values: a new object of the held chapter keeps every code', async () => {
  const first = held(CH1);
  const h = harness({ chapter: first });
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(1) }));
  await settle();
  h.setChapter({ id: CH1, perPlayer: new Map(first.perPlayer), renamed: {} }); // the language switch's new object
  expect(rendered(h.store, DRAWER)).toEqual({ text: '1847', state: 'shown' });
  expect(entryKind(h.store, DRAWER)).toBe('ready');
  expect(h.store.failing()).toBe(false);
  let resolved = false;
  void h.store.ready(DRAWER).then(() => {
    resolved = true;
  });
  await settle();
  expect(resolved).toBe(true);
  const mark = h.changes.length;
  h.store.sync();
  await settle();
  expect(h.fetches.length).toBe(1);
  expect(rendered(h.store, DRAWER)).toEqual({ text: '1847', state: 'shown' });
  expect(h.changes.slice(mark)).toEqual([]);
});

test('values: the last shown digits survive a reload of the same chapter', async () => {
  const h = harness();
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(1) }));
  await settle();
  expect(h.store.lastShown(DRAWER)).toEqual([1, 8, 4, 7]);
  h.setChapter(null);
  h.store.sync();
  h.setChapter(held(CH1));
  h.store.sync();
  await settle();
  expect(entryKind(h.store, DRAWER)).toBe('loading');
  expect(h.store.lastShown(DRAWER)).toEqual([1, 8, 4, 7]);
  h.setChapter(held(CH2)); // a chapter with its own drawer
  h.store.sync();
  await settle();
  expect(h.store.lastShown(DRAWER)).toBeNull();
});

/** One masking (or must-stay-shown) state of the store, and the request whose success resolves it. */
type MaskingRow = {
  readonly name: string;
  readonly kind: 'inflight' | 'failed' | 'unheld' | 'shown';
  readonly p: PuzzleLocalId;
  readonly make: () => Promise<Harness>;
  readonly resolve: (h: Harness) => void;
};

const MASKING_ROWS: readonly MaskingRow[] = [
  {
    name: 'loading',
    kind: 'inflight',
    p: DRAWER,
    make: async () => {
      const h = harness();
      h.store.load();
      return h;
    },
    resolve: (h) => h.fetches.at(-1)?.answer(values({ drawer: body(1) })),
  },
  {
    name: 'failed by fetch',
    kind: 'failed',
    p: DRAWER,
    make: async () => {
      const h = harness();
      h.store.load();
      h.fetches[0]?.answer(net);
      await settle();
      return h;
    },
    resolve: (h) => h.fetches.at(-1)?.answer(values({ drawer: body(1) })),
  },
  {
    name: 'restarting',
    kind: 'inflight',
    p: DRAWER,
    make: async () => {
      const h = harness();
      h.store.load();
      h.fetches[0]?.answer(values({ drawer: body(1, { spent: true }) }));
      await settle();
      return h;
    },
    resolve: (h) => h.restarts.at(-1)?.answer(ok(body(2))),
  },
  {
    name: 'failed by restart',
    kind: 'failed',
    p: DRAWER,
    make: async () => {
      const h = harness();
      h.store.load();
      h.fetches[0]?.answer(values({ drawer: body(1, { spent: true }) }));
      await settle();
      h.restarts[0]?.answer(net);
      await settle();
      return h;
    },
    resolve: (h) => h.restarts.at(-1)?.answer(ok(body(2))),
  },
  {
    name: 'superseded',
    kind: 'inflight',
    p: DRAWER,
    make: async () => {
      const h = harness();
      h.store.load();
      h.fetches[0]?.answer(values({ drawer: body(3) }));
      await settle();
      h.store.stale(DRAWER, 4);
      return h;
    },
    resolve: (h) => h.fetches.at(-1)?.answer(values({ drawer: body(4) })),
  },
  {
    name: 'superseded under an older refetch failure',
    kind: 'inflight',
    p: DRAWER,
    make: async () => {
      const h = harness();
      h.store.load();
      h.fetches[0]?.answer(values({ drawer: body(3) }));
      await settle();
      h.store.stale(DRAWER, 4);
      h.store.stale(DRAWER, 5);
      h.fetches[1]?.answer(net);
      await settle();
      return h;
    },
    resolve: (h) => h.fetches.at(-1)?.answer(values({ drawer: body(5) })),
  },
  {
    name: 'unheld after a drop',
    kind: 'unheld',
    p: DRAWER,
    make: async () => {
      const h = harness();
      h.store.load();
      h.fetches[0]?.answer(values({ drawer: body(1) }));
      await settle();
      h.setChapter(null);
      h.store.sync();
      h.setChapter(held(CH1)); // no sync: the defect class
      return h;
    },
    resolve: (h) => h.fetches.at(-1)?.answer(values({ drawer: body(1) })),
  },
  {
    name: 'unheld by another chapter',
    kind: 'unheld',
    p: DRAWER,
    make: async () => {
      const h = harness();
      h.store.load();
      h.fetches[0]?.answer(values({ drawer: body(1) }));
      await settle();
      h.setChapter(held(CH2));
      return h;
    },
    resolve: (h) => h.fetches.at(-1)?.answer(values({ drawer: body(1) })),
  },
  {
    name: 'unheld per puzzle',
    kind: 'unheld',
    p: SAFE,
    make: async () => {
      const h = harness();
      h.store.load();
      h.fetches[0]?.answer(values({ drawer: body(1) }));
      await settle();
      h.setChapter(held(CH1, [DRAWER, SAFE])); // a per-player puzzle the generation has no entry for
      return h;
    },
    resolve: (h) => h.fetches.at(-1)?.answer(values({ drawer: body(1), safe: body(1) })),
  },
  {
    name: 'shown: a 409 settled under its refetch failure',
    kind: 'shown',
    p: DRAWER,
    make: async () => {
      const h = harness();
      h.store.load();
      h.fetches[0]?.answer(values({ drawer: body(3) }));
      await settle();
      h.store.stale(DRAWER, 4);
      h.store.learn(DRAWER, body(4, { value: [2, 2, 2, 2] }));
      h.fetches[1]?.answer(net);
      await settle();
      return h;
    },
    resolve: () => {},
  },
  {
    name: 'shown: the held chapter under a new object',
    kind: 'shown',
    p: DRAWER,
    make: async () => {
      const h = harness();
      h.store.load();
      h.fetches[0]?.answer(values({ drawer: body(1) }));
      await settle();
      h.setChapter(held(CH1));
      return h;
    },
    resolve: () => {},
  },
];

test('values: every masking state has an action that resolves it', async () => {
  for (const row of MASKING_ROWS) {
    const h = await row.make();
    await settle();
    const shown = rendered(h.store, row.p);
    expect(['shown', 'pending'], row.name).toContain(shown.state);
    let resolved = false;
    void h.store.ready(row.p).then(() => {
      resolved = true;
    });
    await settle();
    if (row.kind === 'shown') {
      expect(shown.state, row.name).toBe('shown');
      expect(resolved, row.name).toBe(true);
      expect(h.store.failing(), row.name).toBe(false);
      continue;
    }
    expect(shown.state, row.name).toBe('pending');
    if (row.kind === 'inflight') {
      // Only the request in flight holds `ready`, and its success derives `ready` / `restarting`.
      expect(resolved, row.name).toBe(false);
      row.resolve(h);
      await settle();
      expect(['ready', 'restarting'], row.name).toContain(entryKind(h.store, row.p));
      expect(resolved, row.name).toBe(true);
      expect(h.store.failing(), row.name).toBe(false);
      continue;
    }
    // `failed` / `unheld`: `ready` resolves at once, the prompt is up, and its action issues exactly one request.
    expect(resolved, row.name).toBe(true);
    expect(h.store.failing(), row.name).toBe(true);
    const before = h.fetches.length + h.restarts.length;
    h.store.retry();
    await settle();
    expect(h.fetches.length + h.restarts.length, row.name).toBe(before + 1);
    row.resolve(h);
    await settle();
    expect(['ready', 'restarting'], row.name).toContain(entryKind(h.store, row.p));
    expect(h.store.failing(), row.name).toBe(false);
    if (row.kind !== 'unheld') {
      continue;
    }
    // An unheld puzzle: `activated` and a Try's 409 load the chapter too.
    const b = await row.make();
    await settle();
    expect(b.store.run(row.p), row.name).toBeNull();
    const fetchesBefore = b.fetches.length;
    b.store.refresh();
    await settle();
    expect(b.fetches.length, row.name).toBe(fetchesBefore + 1);
    row.resolve(b);
    await settle();
    expect(['ready', 'restarting'], row.name).toContain(entryKind(b.store, row.p));
    const c = await row.make();
    await settle();
    const learnedBefore = c.fetches.length;
    c.store.learn(row.p, body(7, { value: [3, 1, 4, 1] }));
    await settle();
    expect(c.fetches.length, row.name).toBe(learnedBefore + 1);
    expect(rendered(c.store, row.p).text, row.name).toBe('3141');
  }
});

test('values: a 409 that settles a superseded entry survives its refetch failure', async () => {
  const h = harness();
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(3) }));
  await settle();
  h.store.stale(DRAWER, 4);
  expect(h.fetches.length).toBe(2);
  h.store.learn(DRAWER, body(4, { value: [2, 2, 2, 2] }));
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'ready', v: expect.objectContaining({ run: 4 }) });
  const mark = h.changes.length;
  h.fetches[1]?.answer(net);
  await settle();
  expect(rendered(h.store, DRAWER)).toEqual({ text: '2222', state: 'shown' });
  expect(h.store.failing()).toBe(false);
  expect(h.changes.slice(mark)).toEqual([]);
});

test('values: heldOf takes the id from the chapter, not the world cache', () => {
  const heldOf = createHeldOf();
  expect(heldOf(chapterOf(CH1, null)).id).toBe(CH1);
  expect(heldOf(chapterOf(CH2, null)).id).toBe(CH2); // two world-less chapters share the key `null`
  expect(heldOf(chapterOf(CH2, null)).perPlayer.size).toBe(0);
  const world = perPlayerWorld();
  const ru = chapterOf(CH1, world);
  const en = { ...ru, en: {} }; // the language switch's spread shares the world
  expect(heldOf(ru).perPlayer.get(DRAWER)).toEqual({ len: 4, max: 9 });
  expect(heldOf(en).perPlayer).toBe(heldOf(ru).perPlayer);
  expect(heldOf(en).id).toBe(CH1);
});

// ---------------------------------------------------------------------------------------------------------------
// Reconcile and restart (per-player §5.2 "Restarts")

test('values: a spent puzzle held fresh is restarted once', async () => {
  const h = harness();
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(1, { spent: true }) }));
  await settle();
  expect(h.restarts.map((r) => [r.id, r.from])).toEqual([['ch1.drawer', 1]]);
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'restarting', from: expect.objectContaining({ run: 1 }) });
  expect(rendered(h.store, DRAWER)).toEqual({ text: MASK, state: 'pending' });
  h.store.refresh(); // a second body naming the same spent run posts nothing more
  h.fetches[1]?.answer(values({ drawer: body(1, { spent: true }) }));
  await settle();
  expect(h.restarts.length).toBe(1);
  h.restarts[0]?.answer(ok(body(2)));
  await settle();
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'ready', v: expect.objectContaining({ run: 2 }) });
  expect(h.restarts.length).toBe(1);
});

test('values: a failed world keeps its spent run', async () => {
  const h = harness({ world: worldOf({ drawer: 'failed' }) });
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(1, { spent: true }) }));
  await settle();
  expect(h.restarts).toEqual([]);
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'ready', v: expect.objectContaining({ run: 1, spent: true }) });
  expect(rendered(h.store, DRAWER)).toEqual({ text: '1847', state: 'shown' });
  expect(h.store.failing()).toBe(false);
});

test('values: two reconciles post one restart', async () => {
  const h = harness();
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(1, { spent: true }) }));
  await settle();
  h.store.reconcile();
  h.store.reconcile();
  await settle();
  expect(h.restarts.length).toBe(1);
});

test('values: an activated refresh reconciles a spent fresh puzzle', async () => {
  const h = harness({ world: worldOf({ drawer: 'solved' }) });
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(1, { spent: true }) }));
  await settle();
  expect(h.restarts).toEqual([]); // a solved world that does not play it owes nothing
  h.setWorld(worldOf()); // a fresh world
  h.store.refresh();
  h.fetches[1]?.answer(values({ drawer: body(1, { spent: true }) }));
  await settle();
  expect(h.restarts.map((r) => r.from)).toEqual([1]);
  expect(entryKind(h.store, DRAWER)).toBe('restarting');
});

test('values: the own final answer never restarts before the world records it', async () => {
  const h = harness();
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(3) }));
  await settle();
  h.store.answered(DRAWER, 3, { correct: false, solved: false, attemptsLeft: 0, spent: true });
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'ready', v: expect.objectContaining({ run: 3, spent: true }) });
  h.store.refresh(); // a body naming the spent run while the world holds no outcome
  h.fetches[1]?.answer(values({ drawer: body(3, { spent: true, attemptsLeft: 0 }) }));
  await settle();
  expect(h.restarts).toEqual([]);
  h.setWorld(worldOf()); // a world from before the failure
  h.store.sync();
  await settle();
  expect(h.restarts.map((r) => r.from)).toEqual([3]);
});

test('values: a 409 for a failed restart run posts it again', async () => {
  const h = harness();
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(3, { spent: true }) }));
  await settle();
  h.restarts[0]?.answer(net);
  await settle();
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'failed', last: expect.objectContaining({ run: 3 }), cause: 'restart' });
  expect(rendered(h.store, DRAWER)).toEqual({ text: MASK, state: 'pending' });
  expect(h.store.failing()).toBe(true);
  h.store.learn(DRAWER, body(3, { spent: true })); // the player's Try
  await settle();
  expect(h.restarts.map((r) => r.from)).toEqual([3, 3]);
  expect(entryKind(h.store, DRAWER)).toBe('restarting');
  expect(h.store.failing()).toBe(false); // the prompt leaves at the tap
  expect(rendered(h.store, DRAWER)).toEqual({ text: MASK, state: 'pending' });
});

test('values: a spent run in a solved world keeps its code and shows no prompt', async () => {
  for (const outcome of ['solved', 'abandoned'] as const) {
    const h = harness({ world: worldOf({ drawer: outcome }) });
    h.store.load();
    h.fetches[0]?.answer(values({ drawer: body(3) }));
    await settle();
    const mark = h.changes.length;
    h.store.refresh();
    h.fetches[1]?.answer(values({ drawer: body(3, { spent: true }) }));
    await settle();
    expect(rendered(h.store, DRAWER), outcome).toEqual({ text: '1847', state: 'shown' });
    expect(h.changes.slice(mark).flatMap((c) => c.shown), outcome).toEqual([]);
    expect(h.store.failing(), outcome).toBe(false);
    expect(h.restarts, outcome).toEqual([]);
    expect(h.store.entry(DRAWER), outcome).toEqual({ kind: 'ready', v: expect.objectContaining({ run: 3, spent: true }) });
  }
});

test('values: retry re-issues only the request that failed', async () => {
  {
    const h = harness(); // a failed restart
    h.store.load();
    h.fetches[0]?.answer(values({ drawer: body(3, { spent: true }) }));
    await settle();
    h.restarts[0]?.answer(net);
    await settle();
    h.store.retry();
    await settle();
    expect(h.restarts.map((r) => r.from)).toEqual([3, 3]);
    expect(h.fetches.length).toBe(1);
  }
  {
    const h = harness(); // a failed first fetch
    h.store.load();
    h.fetches[0]?.answer(net);
    await settle();
    h.store.retry();
    await settle();
    expect(h.fetches.length).toBe(2);
    expect(h.restarts).toEqual([]);
  }
  {
    const h = harness(); // a failed restart whose world meanwhile records `failed`
    h.store.load();
    h.fetches[0]?.answer(values({ drawer: body(3, { spent: true }) }));
    await settle();
    h.restarts[0]?.answer(net);
    await settle();
    h.setWorld(worldOf({ drawer: 'failed' }));
    h.store.retry();
    await settle();
    expect(h.restarts.length).toBe(1);
    expect(h.fetches.length).toBe(1);
    expect(h.store.entry(DRAWER)).toEqual({ kind: 'ready', v: expect.objectContaining({ run: 3 }) });
    expect(h.store.failing()).toBe(false);
  }
});

test('values: an automatic re-post of a failed restart keeps the prompt', async () => {
  const h = harness();
  h.store.load();
  h.fetches[0]?.answer(values({ drawer: body(3, { spent: true }) }));
  await settle();
  h.restarts[0]?.answer(net);
  await settle();
  expect(h.store.failing()).toBe(true);
  const mark = h.changes.length;
  h.store.refresh(); // an activated body naming the spent run
  h.fetches[1]?.answer(values({ drawer: body(3, { spent: true }) }));
  await settle();
  expect(h.restarts.map((r) => r.from)).toEqual([3, 3]);
  expect(entryKind(h.store, DRAWER)).toBe('failed');
  expect(h.store.failing()).toBe(true);
  expect(h.changes.slice(mark).some((c) => !c.failing)).toBe(false);
  h.restarts[1]?.answer(ok(body(4)));
  await settle();
  expect(h.store.entry(DRAWER)).toEqual({ kind: 'ready', v: expect.objectContaining({ run: 4 }) });
  expect(h.store.failing()).toBe(false);
  expect(h.changes.at(-1)?.failing).toBe(false);
});

test('values: the toasts read the values table in both languages', () => {
  const keys = Object.keys(valuesRu) as (keyof typeof valuesRu)[];
  expect(keys).toEqual(['values.failed', 'values.retry', 'values.changed']);
  for (const key of keys) {
    expect(vt('ru', key)).toBe(valuesRu[key]);
    expect(vt('en', key)).toBe(valuesEn[key]);
    expect(vt('ru', key)).not.toBe(vt('en', key));
    expect(vt('ru', key).length).toBeGreaterThan(0);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Fixtures of the chapter and the world `createHeldOf` reads

/** A loaded chapter; `createHeldOf` reads only its `id` and its `world`, the rest is the catalog's shape. */
function chapterOf(id: ChapterId, world: WorldPublic | null): LoadedChapter {
  const meta = decodeChapterMeta({
    chapterId: id,
    storyVersion: '0111111111111111',
    firstKnot: 'start',
    globals: [],
    vars: [],
    knots: { start: { assets: [], next: [], ending: false } },
    endings: {},
  });
  if (!meta.ok) {
    throw new Error(`invariant: the fixture meta decodes: ${JSON.stringify(meta.error)}`);
  }
  return { id, story: {}, meta: meta.value, assets: { chapterId: id, assets: {} }, en: null, world };
}

/** A world with one per-player code puzzle, as the decoder emits it. */
function perPlayerWorld(): WorldPublic {
  const raw = {
    format: 1,
    items: {},
    docs: {},
    puzzles: {
      drawer: {
        type: 'code',
        title: { id: 'ch1.w.0001', ru: 'Код' },
        prompt: { id: 'ch1.w.0002', ru: 'Введите код' },
        closeup: null,
        params: { dials: 4 },
        maxAttempts: null,
        giveUp: false,
        perPlayer: { positions: null, distinct: false, exclude: [] },
        hints: [],
        clues: [],
      },
    },
    sections: {},
  };
  const r = decodeWorldSource(raw);
  if (!r.ok) {
    throw new Error(`invariant: the per-player fixture world decodes: ${JSON.stringify(r.error)}`);
  }
  // The runtime loads a DECODED public world (story/chapters.ts:138), which is where the decoder computes a per-player
  // puzzle's answer shape; `toPublic`'s emitted body carries none.
  const pub = decodeWorldPublic({ ...toPublic(r.value), version: '1111111111111111' });
  if (!pub.ok) {
    throw new Error(`invariant: the per-player fixture world decodes as public: ${JSON.stringify(pub.error)}`);
  }
  return pub.value;
}
