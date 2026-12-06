// The per-player values store (per-player §5.2): what this player's per-player puzzles of the held chapter are worth,
// kept in memory only, one store per session, owned by `createYields`. The server decides every value; this store
// merges what it is told, decides which spent run a world owes a restart for, and answers the surfaces' reads. It
// reaches no host type and no view: `ValuesDeps` is its whole world.
import type { AttemptResponse, PlayerValue, ValuesResponse } from '../api/generated/api.ts';
import { puzzleId } from '../api/endpoints.ts';
import type { Endpoints, PuzzleId } from '../api/endpoints.ts';
import type { ApiError, Clock } from '../api/http.ts';
import type { PuzzleOutcome, WorldState } from '../explore/state.ts';
import type { LoadedChapter, Result } from '../story/catalog.ts';
import type { ChapterId, PuzzleLocalId } from '../story/staging.ts';
import { renderText } from '../world/values.ts';
import type { ShownText, ValueLookup } from '../world/values.ts';
import type { WorldPublic } from '../world/types.ts';

/** What a surface sees of one per-player puzzle's value: the server's body plus the answer's largest entry. */
export type PlayerValueView = {
  readonly value: readonly number[];
  readonly run: number;
  readonly attemptsLeft: number | null;
  readonly spent: boolean;
  readonly max: number;
};

/**
 * The state of one per-player puzzle, derived from what the store keeps: what a surface renders and what an open
 * frame waits on. `failed` names the request that failed, which `retry()` re-issues and nothing else re-decides.
 */
export type Entry =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly v: PlayerValueView }
  | { readonly kind: 'restarting'; readonly from: PlayerValueView }
  | { readonly kind: 'superseded'; readonly v: PlayerValueView; readonly newer: number }
  | { readonly kind: 'failed'; readonly last: PlayerValueView | null; readonly cause: 'fetch' | 'restart' | 'unheld' };

/** A request's token: increasing for the store's life, so a body can be told from an older request's. */
type ReqId = number;

/** What the store keeps per per-player puzzle of the held chapter. */
type Known = {
  /** The monotonic merge of every server body. */
  best: PlayerValueView | null;
  /** The highest run any response named, a status's `valueRun` included. */
  floor: number;
  /** The first request issued after `floor` last rose: only its body or a later one settles `superseded`. */
  floorReq: ReqId;
  /** The newest request whose answer can settle p while p shows no value; null once a body settled p. */
  awaiting: ReqId | null;
  /** A restart this store decided (the spent run it leaves), kept until a body names a higher run or it lapses. */
  owed: { readonly from: number; inFlight: boolean } | null;
  /** Set by the failure of the request in `awaiting` or of the owed restart; never by an automatic re-post. */
  fail: 'fetch' | 'restart' | null;
  /** This device's own final answer spent `best.run`; counts only while the world holds no outcome for p. */
  endedHere: boolean;
};

/** The last digits a `ready` entry brought, per chapter and puzzle, for the whole session (never saved). */
type ShownDigits = Map<`${ChapterId}/${PuzzleLocalId}`, readonly number[]>;

/** The chapter whose world yields holds, as the store needs it. */
export type HeldChapter = {
  readonly id: ChapterId;
  readonly perPlayer: ReadonlyMap<PuzzleLocalId, { readonly len: number; readonly max: number }>;
  /**
   * The world's resolved puzzle renames: a current-chapter template's pre-rename id maps through them before the entry
   * decides (W5). The spec's `HeldChapter` names only `id` and `perPlayer`; without this member the render path
   * cannot reach the rename map, and the store reaches no other seam that carries it.
   */
  readonly renamed: Readonly<Record<PuzzleLocalId, PuzzleLocalId>>;
};

/** The per-player puzzles of a world, by local id, with the answer shape their type declares. */
const perPlayerOf = (w: WorldPublic | null): ReadonlyMap<PuzzleLocalId, { readonly len: number; readonly max: number }> => {
  const out = new Map<PuzzleLocalId, { readonly len: number; readonly max: number }>();
  for (const [local, p] of Object.entries(w?.puzzles ?? {})) {
    // The decoder computed the shape for a per-player puzzle (world/decode.ts publicPuzzle); a static one carries none.
    if (p.perPlayer !== true || p.answerShape === undefined) {
      continue;
    }
    out.set(local as PuzzleLocalId, p.answerShape); // the world's key is a local id by the grammar
  }
  return out;
};

/**
 * yields' `heldOf`: the chapter as the store needs it. The `id` is always the one of the chapter passed in; only the
 * maps are cached, per `ch.world` (a world-less chapter shares the key `null` and gets the empty maps).
 */
export const createHeldOf = (): ((ch: LoadedChapter) => HeldChapter) => {
  let seen: WorldPublic | null | undefined;
  let perPlayer: ReadonlyMap<PuzzleLocalId, { readonly len: number; readonly max: number }> = new Map();
  let renamed: Readonly<Record<PuzzleLocalId, PuzzleLocalId>> = {};
  return (ch) => {
    if (seen !== ch.world) {
      seen = ch.world;
      perPlayer = perPlayerOf(ch.world);
      renamed = ch.world?.renamed?.puzzles ?? {};
    }
    return { id: ch.id, perPlayer, renamed };
  };
};

export type ValuesDeps = {
  api: Pick<Endpoints, 'getValues' | 'restartPuzzle'>;
  /** The world yields holds now: what a world owes is decided against it. */
  world(): WorldState;
  /** yields' open session's puzzle (`open?.local ?? null`): a linear re-entry after solved / abandoned plays p again. */
  playing(): PuzzleLocalId | null;
  /** The chapter whose world yields holds now, or null between `chapterLeft()` and the next world installation. */
  chapter(): HeldChapter | null;
  clock: Clock;
};

/** One store event: the puzzles whose rendered value changed, the puzzles whose entry changed, and `failing()`. */
export type ValuesChange = {
  readonly shown: readonly PuzzleLocalId[];
  readonly entries: readonly PuzzleLocalId[];
  readonly failing: boolean;
};

export interface ValuesStore {
  /**
   * A new generation of `chapter()` every time, the same chapter included (a replay drops its entries and
   * `endedHere`): drops the previous entries and aborts their requests, fetches unless `perPlayer` is empty, and
   * treats `chapter()` null as `sync`'s drop.
   */
  load(): void;
  /**
   * A world was installed: `chapter()` null drops the generation and reconciles nothing; a store that does not hold
   * `chapter()` (or misses one of its per-player puzzles) loads it; else the generation stays, `reconcile()` runs,
   * and one refetch is issued when an entry failed by a fetch.
   */
  sync(): void;
  /** The chapter of the current generation, or null. */
  held(): ChapterId | null;
  /**
   * Decides, per puzzle, whether a restart is owed, and posts at most one per (puzzle, run). Never called at a chapter
   * change, and only over the generation of `chapter()`.
   */
  reconcile(): void;
  /**
   * `origin` is the chapter `text` belongs to (null: the current chapter). Another chapter's text, or any text while
   * `chapter()` is null, renders every placeholder `still`; a per-player puzzle the store does not hold renders
   * `pending`. A pure read.
   */
  render(text: string, origin: ChapterId | null): ShownText & { readonly puzzles: readonly PuzzleLocalId[] };
  /** p's derived entry; a puzzle the store does not hold is `failed` with `cause: 'unheld'`. A pure read. */
  entry(p: PuzzleLocalId): Entry;
  /** The newest run the store knows for p, in every entry state; null before any body and for an unheld puzzle. */
  run(p: PuzzleLocalId): number | null;
  /** The digits of the last `ready` entry of p in `chapter()` this session, across masks and generations. */
  lastShown(p: PuzzleLocalId): readonly number[] | null;
  /** A held entry is `failed`, or a per-player puzzle of `chapter()` is unheld. The Retry prompt follows it. */
  failing(): boolean;
  /** An attempt the server compared, for the run it sent; `spent` also marks p `endedHere`. */
  answered(p: PuzzleLocalId, sent: number, r: AttemptResponse): void;
  /** A Try's 409 `value_changed`: the server's current run of p, merged, then reconciled; a user's request. */
  learn(p: PuzzleLocalId, v: PlayerValue): void;
  /** A status of p named `valueRun`: above what the store knows, it raises the floor and refetches. */
  stale(p: PuzzleLocalId, valueRun: number): void;
  /** Resolves when p's entry is `ready` or `failed`; only `loading`, `restarting` and `superseded` hold it. */
  ready(p: PuzzleLocalId): Promise<void>;
  /** `activated`: a background refetch that keeps every shown code, or a load when the store does not hold `chapter()`. */
  refresh(): void;
  /** The Retry prompt's action: clears every `fail` and re-issues exactly the request that failed. */
  retry(): void;
  onChange(cb: (c: ValuesChange) => void): () => void;
  dispose(): void;
}

export function createValues(deps: ValuesDeps): ValuesStore {
  type Gen = {
    readonly id: ChapterId;
    readonly perPlayer: ReadonlyMap<PuzzleLocalId, { readonly len: number; readonly max: number }>;
    readonly known: Map<PuzzleLocalId, Known>;
  };

  let gen: Gen | null = null;
  let reqSeq = 0;
  let disposed = false;
  /** The world the store last reconciled against; a replacement clears `endedHere`. */
  let seenWorld: WorldState | null = null;
  const shownDigits: ShownDigits = new Map();
  const inflight = new Map<ReqId, AbortController>();
  const listeners = new Set<(c: ValuesChange) => void>();
  const waiters: Array<{ readonly p: PuzzleLocalId; readonly resolve: () => void }> = [];

  const fresh = (): Known => ({ best: null, floor: 0, floorReq: 0, awaiting: null, owed: null, fail: null, endedHere: false });

  /** The entry as the surfaces see it: the first matching rule, reading no world outcome (reconcile decides those). */
  const derive = (k: Known): Entry => {
    if (k.fail !== null) {
      return { kind: 'failed', last: k.best, cause: k.fail };
    }
    if (k.owed !== null && k.best !== null) {
      return { kind: 'restarting', from: k.best };
    }
    if (k.best !== null && k.floor > k.best.run) {
      return { kind: 'superseded', v: k.best, newer: k.floor };
    }
    if (k.best !== null) {
      return { kind: 'ready', v: k.best };
    }
    return { kind: 'loading' };
  };

  /** Within one run the smaller count wins; `null` (uncapped) stands above every number. */
  const minLeft = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.min(a, b));

  /**
   * A server body into `k`. Arrival order never matters: a body below `best.run`, or below `floor` from a request
   * issued before `floorReq`, never replaces `best` (it still fills a `best` that is null, so a Try carries its run
   * to the 409); within one run `spent` only turns true and the count only falls.
   */
  const merge = (k: Known, body: PlayerValue, shape: { readonly max: number }, req: ReqId | null): void => {
    const view: PlayerValueView = { value: body.value, run: body.run, attemptsLeft: body.attemptsLeft, spent: body.spent, max: shape.max };
    if (view.run > k.floor) {
      k.floor = view.run;
      k.floorReq = reqSeq + 1;
    } else if (view.run < k.floor && (req === null || req >= k.floorReq)) {
      // A later request's body below the floor: a status named a run the server never drew. Lower the floor, so the
      // entry can settle, and keep the trace.
      console.error('values: a run below the floor a status named', view.run, k.floor);
      k.floor = view.run;
    }
    if (k.best === null || view.run > k.best.run) {
      k.best = view;
    } else if (view.run === k.best.run) {
      k.best = { ...view, spent: k.best.spent || view.spent, attemptsLeft: minLeft(k.best.attemptsLeft, view.attemptsLeft) };
    }
    if (k.owed !== null && k.best.run > k.owed.from) {
      k.owed = null;
    }
  };

  /**
   * A body that settles p: nothing p awaited can fail it any more. A `ready` entry also ends its failure; an entry that
   * still owes a restart or waits for a newer run keeps it, so an automatic re-post holds the prompt up until its own
   * answer lands.
   */
  const settle = (k: Known): void => {
    const fail = k.fail;
    k.fail = null;
    const e = derive(k);
    if (e.kind === 'ready') {
      k.awaiting = null;
      return;
    }
    k.fail = fail;
    if (e.kind === 'restarting') {
      k.awaiting = null;
    }
  };

  const outcomeOf = (p: PuzzleLocalId): PuzzleOutcome | null =>
    Object.hasOwn(deps.world().puzzles, p) ? (deps.world().puzzles[p]?.outcome ?? null) : null;

  /** A spent run the world plays with no failure of its own: a fresh world (`endedHere` aside) or a linear re-entry. */
  const wanted = (k: Known, p: PuzzleLocalId): boolean => {
    if (k.best === null || !k.best.spent) {
      return false;
    }
    const outcome = outcomeOf(p);
    if (outcome === null) {
      return !k.endedHere;
    }
    return outcome !== 'failed' && deps.playing() === p;
  };

  const lookup = (p: PuzzleLocalId): ValueLookup => {
    const ch = deps.chapter();
    if (ch === null) {
      return { state: 'still', len: null };
    }
    const id = ch.renamed[p] ?? p;
    const shape = ch.perPlayer.get(id);
    if (shape === undefined) {
      return { state: 'still', len: null };
    }
    const k = gen !== null && gen.id === ch.id ? gen.known.get(id) : undefined;
    if (k === undefined) {
      return { state: 'pending', len: shape.len };
    }
    const e = derive(k);
    return e.kind === 'ready' ? { state: 'shown', value: e.v.value, max: shape.max } : { state: 'pending', len: shape.len };
  };

  const heldKnown = (p: PuzzleLocalId): Known | undefined => {
    const ch = deps.chapter();
    return gen !== null && ch !== null && gen.id === ch.id ? gen.known.get(p) : undefined;
  };

  const entryOf = (p: PuzzleLocalId): Entry => {
    const k = heldKnown(p);
    return k === undefined ? { kind: 'failed', last: null, cause: 'unheld' } : derive(k);
  };

  const failing = (): boolean => {
    const ch = deps.chapter();
    if (ch === null) {
      return false;
    }
    if (gen === null || gen.id !== ch.id) {
      return ch.perPlayer.size > 0;
    }
    for (const k of gen.known.values()) {
      if (k.fail !== null) {
        return true;
      }
    }
    for (const p of ch.perPlayer.keys()) {
      if (!gen.known.has(p)) {
        return true;
      }
    }
    return false;
  };

  type Snap = Map<PuzzleLocalId, { readonly rendered: string; readonly entry: string }>;

  const keys = (): PuzzleLocalId[] => {
    const out = new Set<PuzzleLocalId>(gen?.known.keys() ?? []);
    for (const p of deps.chapter()?.perPlayer.keys() ?? []) {
      out.add(p);
    }
    return [...out];
  };

  const renderedKey = (p: PuzzleLocalId): string => {
    const l = lookup(p);
    return l.state === 'shown' ? `shown:${l.value.join(',')}` : `${l.state}:${l.len ?? '-'}`;
  };

  const entryKey = (p: PuzzleLocalId): string => {
    const e = entryOf(p);
    switch (e.kind) {
      case 'loading':
        return 'loading';
      case 'ready':
        return `ready:${e.v.run}:${e.v.attemptsLeft ?? '-'}:${e.v.spent}`;
      case 'restarting':
        return `restarting:${e.from.run}:${e.from.attemptsLeft ?? '-'}:${e.from.spent}`;
      case 'superseded':
        return `superseded:${e.v.run}:${e.newer}`;
      case 'failed':
        return `failed:${e.cause}:${e.last?.run ?? '-'}`;
    }
  };

  const snap = (): Snap => new Map(keys().map((p) => [p, { rendered: renderedKey(p), entry: entryKey(p) }]));

  const resolveWaiters = (): void => {
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const w = waiters[i];
      if (w !== undefined && (entryOf(w.p).kind === 'ready' || entryOf(w.p).kind === 'failed')) {
        waiters.splice(i, 1);
        w.resolve();
      }
    }
  };

  /** Reports one event: what changed for the surfaces, after the store's own reconcile. */
  const emit = (before: Snap, failingBefore: boolean): void => {
    const g = gen;
    if (g !== null) {
      for (const [p, k] of g.known) {
        if (k.best !== null && derive(k).kind === 'ready') {
          shownDigits.set(`${g.id}/${p}`, k.best.value);
        }
      }
    }
    const after = snap();
    const shown: PuzzleLocalId[] = [];
    const entries: PuzzleLocalId[] = [];
    for (const [p, a] of after) {
      const b = before.get(p);
      if (b?.rendered !== a.rendered) {
        shown.push(p);
      }
      if (b?.entry !== a.entry) {
        entries.push(p);
      }
    }
    for (const p of before.keys()) {
      if (!after.has(p)) {
        shown.push(p);
        entries.push(p);
      }
    }
    const now = failing();
    if (shown.length > 0 || entries.length > 0 || now !== failingBefore) {
      for (const cb of [...listeners]) {
        cb({ shown, entries, failing: now });
      }
    }
    resolveWaiters();
  };

  /** One store event: the snapshot before, the work, the report after. */
  const event = (run: () => void): void => {
    const before = snap();
    const failingBefore = failing();
    run();
    emit(before, failingBefore);
  };

  // The two request starts of this file: every fetch goes through `issueFetch`, every restart through
  // `issueRestart`, and nowhere else is a port member read.
  const issueFetch = (chapter: ChapterId, done: (r: Result<ValuesResponse, ApiError>, id: ReqId) => void): ReqId => {
    const id = ++reqSeq;
    const ac = new AbortController();
    inflight.set(id, ac);
    void deps.api.getValues(chapter, { signal: ac.signal }).then((r) => {
      inflight.delete(id);
      done(r, id);
    });
    return id;
  };

  const issueRestart = (id: PuzzleId, from: number, done: (r: Result<PlayerValue, ApiError>, id: ReqId) => void): void => {
    const rid = ++reqSeq;
    void deps.api.restartPuzzle(id, from).then((r) => done(r, rid));
  };

  const postRestart = (p: PuzzleLocalId, k: Known): void => {
    const g = gen;
    const from = k.owed?.from;
    if (g === null || from === undefined) {
      return;
    }
    const shape = g.perPlayer.get(p);
    if (shape === undefined) {
      return;
    }
    k.owed = { from, inFlight: true };
    issueRestart(puzzleId(g.id, p), from, (r, rid) => {
      if (disposed || gen !== g) {
        return; // a response of an older generation
      }
      event(() => {
        if (!r.ok) {
          // The restart's own failure applies only while the entry is still restarting from that run.
          if (k.owed !== null && k.owed.from === from) {
            const wasRestarting = derive(k).kind === 'restarting';
            k.owed = { from, inFlight: false };
            if (wasRestarting) {
              k.fail = 'restart';
            }
          }
          return;
        }
        merge(k, r.value, shape, rid);
        settle(k);
        reconcileNow();
      });
    });
  };

  const reconcileNow = (): void => {
    const ch = deps.chapter();
    if (gen === null || ch === null || gen.id !== ch.id) {
      return;
    }
    for (const [p, k] of gen.known) {
      if (wanted(k, p)) {
        if (k.owed === null && k.best !== null) {
          k.owed = { from: k.best.run, inFlight: false };
        }
        if (k.owed !== null && !k.owed.inFlight) {
          postRestart(p, k);
        }
      } else if (k.owed !== null && !k.owed.inFlight) {
        // The world changed under a restart nobody is posting: the decision lapses with its failure.
        k.owed = null;
        k.fail = null;
      }
    }
  };

  /** One request for the whole chapter; every entry that shows no value awaits it, a shown one never does. */
  const startFetch = (): void => {
    const g = gen;
    if (g === null) {
      return;
    }
    const id = issueFetch(g.id, (r, rid) => {
      if (disposed || gen !== g) {
        return; // a response of an older generation
      }
      event(() => {
        if (!r.ok) {
          // Only the entries that awaited this request fail; an entry that already failed keeps its cause (no second
          // edge), and one awaiting a newer request is left to it.
          for (const k of g.known.values()) {
            if (k.awaiting === rid && k.fail === null) {
              k.fail = 'fetch';
            }
          }
          return;
        }
        for (const [local, body] of Object.entries(r.value.values)) {
          const p = local as PuzzleLocalId; // the decoder checked the grammar
          const k = g.known.get(p);
          const shape = g.perPlayer.get(p);
          if (k === undefined || shape === undefined) {
            continue; // a background refetch merges into held entries only
          }
          merge(k, body, shape, rid);
          settle(k);
        }
        reconcileNow();
      });
    });
    for (const k of g.known.values()) {
      const e = derive(k);
      if (e.kind === 'loading' || e.kind === 'superseded' || e.kind === 'failed') {
        k.awaiting = id;
      }
    }
  };

  const dropGen = (): void => {
    for (const ac of inflight.values()) {
      ac.abort();
    }
    inflight.clear();
    gen = null;
  };

  const loadNow = (): void => {
    dropGen();
    const ch = deps.chapter();
    if (ch === null) {
      return;
    }
    const known = new Map<PuzzleLocalId, Known>();
    for (const p of ch.perPlayer.keys()) {
      known.set(p, fresh());
    }
    gen = { id: ch.id, perPlayer: ch.perPlayer, known };
    seenWorld = deps.world();
    if (ch.perPlayer.size > 0) {
      startFetch();
    }
  };

  /** True when the store does not hold `chapter()` at all, or misses one of its per-player puzzles. */
  const unheld = (): boolean => {
    const ch = deps.chapter();
    if (ch === null || gen === null || gen.id !== ch.id) {
      return true;
    }
    for (const p of ch.perPlayer.keys()) {
      if (!gen.known.has(p)) {
        return true;
      }
    }
    return false;
  };

  return {
    load: () => event(loadNow),
    sync: () =>
      event(() => {
        const ch = deps.chapter();
        if (ch === null) {
          dropGen();
          return;
        }
        if (unheld()) {
          loadNow();
          return;
        }
        if (seenWorld !== deps.world()) {
          // A world replaced by an older save is a real restart: this device's own final answer no longer counts.
          seenWorld = deps.world();
          for (const k of gen?.known.values() ?? []) {
            k.endedHere = false;
          }
        }
        reconcileNow();
        if ([...(gen?.known.values() ?? [])].some((k) => k.fail === 'fetch')) {
          startFetch(); // the retry at a restore
        }
      }),
    held: () => gen?.id ?? null,
    reconcile: () => event(reconcileNow),
    render: (text, origin) => {
      const ch = deps.chapter();
      const current = ch !== null && (origin === null || origin === ch.id);
      return renderText(text, (p) => (current ? lookup(p) : { state: 'still', len: null }));
    },
    entry: entryOf,
    run: (p) => heldKnown(p)?.best?.run ?? null,
    lastShown: (p) => {
      const ch = deps.chapter();
      return ch === null ? null : (shownDigits.get(`${ch.id}/${p}`) ?? null);
    },
    failing,
    answered: (p, sent, r) =>
      event(() => {
        const k = heldKnown(p);
        if (k === undefined) {
          console.error('values: an answer for a puzzle the store does not hold', p);
          return;
        }
        if (k.best === null || k.best.run !== sent) {
          return; // the store moved past the run this answer was given for
        }
        k.best = { ...k.best, spent: k.best.spent || r.spent, attemptsLeft: minLeft(k.best.attemptsLeft, r.attemptsLeft) };
        if (r.spent) {
          k.endedHere = true;
        }
        settle(k);
      }),
    learn: (p, v) =>
      event(() => {
        const ch = deps.chapter();
        if (ch === null) {
          return;
        }
        if (unheld() || !gen?.known.has(p)) {
          loadNow(); // the player's Try loads the chapter it does not hold
        }
        const g = gen;
        const k = g?.known.get(p);
        const shape = g?.perPlayer.get(p);
        if (g === null || k === undefined || shape === undefined) {
          return;
        }
        merge(k, v, shape, null);
        k.fail = null; // the player's own request: the prompt leaves at the tap
        settle(k);
        reconcileNow();
      }),
    stale: (p, valueRun) =>
      event(() => {
        const ch = deps.chapter();
        if (ch === null) {
          return;
        }
        if (unheld() || !gen?.known.has(p)) {
          loadNow();
          return;
        }
        const k = gen.known.get(p);
        if (k === undefined || valueRun <= Math.max(k.best?.run ?? 0, k.floor)) {
          return; // the store is already as new, or a refetch for it is awaited
        }
        k.floor = valueRun;
        k.floorReq = reqSeq + 1;
        startFetch();
      }),
    ready: (p) => {
      const e = entryOf(p);
      if (e.kind === 'ready' || e.kind === 'failed') {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => waiters.push({ p, resolve }));
    },
    refresh: () =>
      event(() => {
        if (unheld()) {
          loadNow();
          return;
        }
        startFetch();
      }),
    retry: () =>
      event(() => {
        if (unheld()) {
          loadNow();
          return;
        }
        let refetch = false;
        for (const k of gen?.known.values() ?? []) {
          if (k.fail === null) {
            continue;
          }
          refetch ||= k.fail === 'fetch';
          k.fail = null; // the prompt leaves at the tap
        }
        reconcileNow(); // a failed restart is re-posted, or dropped when the world no longer wants it
        if (refetch) {
          startFetch();
        }
      }),
    onChange: (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      dropGen();
      listeners.clear();
      shownDigits.clear();
      for (const w of waiters.splice(0)) {
        w.resolve();
      }
    },
  };
}
