// LP2 puzzle sessions (PUZZLES-PLAN "Module API", X5, X8, F6, F8; META-PLAN M21, M27, F24): attempts against a fake
// server, the attempt limit, the deferred close, give up, and the hint ladder over `getPuzzle` and a fake hint port.
// Every request is a fake that the test settles by hand, so each ordering (double tap, close or dispose before the
// answer) is exact.
import { afterEach, expect, test, vi } from 'vitest';
import type { Mock } from 'vitest';

import type { Endpoints } from '../api/endpoints.ts';
import type { AttemptResponse, PlayerValue, PuzzleStatus } from '../api/generated/api.ts';
import type { ApiError } from '../api/http.ts';
import type { ExploreAction } from '../explore/reduce.ts';
import type { PuzzleRun } from '../explore/state.ts';
import type { Lang } from '../i18n/index.ts';
import type { Result } from '../story/catalog.ts';
import type { ChapterId, PuzzleLocalId } from '../story/staging.ts';
import { decodeWorldPublic } from '../world/decode.ts';
import type { ItemId, WorldPublic } from '../world/types.ts';
import { PUZZLE_TYPES, puzzleInstance } from './rules/index.ts';
import type { ParamsOf, PuzzleType, PuzzleTypeData, PuzzleTypes } from './rules/index.ts';
import { createPuzzleSession } from './session.ts';
import type { HintPort, HintPortError, PuzzleEnd, PuzzleMode, PuzzleSession, ValuePort } from './session.ts';

// The Telegram facade with recording storage: a session that reached for CloudStorage or DeviceStorage would write
// here (`hints: texts never written to storage`). session.ts imports nothing from it at runtime.
const storage = vi.hoisted(() => ({ writes: [] as string[] }));
vi.mock('../telegram/index.ts', () => ({
  getTelegram: () => ({
    cloud: {
      get: () => Promise.resolve({ ok: true, value: null }),
      set: (_k: string, v: string) => {
        storage.writes.push(`cloud ${v}`);
        return Promise.resolve({ ok: true, value: undefined });
      },
    },
    device: {
      get: () => Promise.resolve({ ok: true, value: null }),
      set: (_k: string, v: string | null) => {
        storage.writes.push(`device ${String(v)}`);
        return Promise.resolve({ ok: true, value: undefined });
      },
    },
  }),
}));

afterEach(() => {
  storage.writes.length = 0;
  vi.unstubAllGlobals();
});

const CHAPTER = 'ch1' as ChapterId;
const pz = (s: string) => s as PuzzleLocalId;

type RawPuzzle = {
  type: PuzzleType;
  params: Record<string, unknown>;
  maxAttempts: number | null;
  giveUp: boolean;
  hintTiers: 0 | 1 | 2 | 3;
};

/** A public world with the puzzle `gate`, decoded by the real decoder. */
function worldWith(over: Partial<RawPuzzle> = {}): WorldPublic {
  const puzzle: RawPuzzle = { type: 'code', params: { dials: 4 }, maxAttempts: null, giveUp: false, hintTiers: 3, ...over };
  const r = decodeWorldPublic({
    format: 1,
    version: '0123456789abcdef',
    items: {},
    docs: {},
    sections: {},
    puzzles: {
      gate: { ...puzzle, title: { id: 'ch1.gate.0001', ru: 'Замок' }, prompt: { id: 'ch1.gate.0002', ru: 'Код' }, closeup: null },
    },
  });
  if (!r.ok) {
    throw new Error(`invariant: the fixture world decodes: ${JSON.stringify(r.error)}`);
  }
  return r.value;
}

const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
const err = <E>(error: E): Result<never, E> => ({ ok: false, error });

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
function deferred<T>(): Deferred<T> {
  let resolve: (v: T) => void = () => {
    throw new Error('invariant: the executor runs synchronously');
  };
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

type Api = {
  getPuzzle: Mock<Endpoints['getPuzzle']>;
  postAttempt: Mock<Endpoints['postAttempt']>;
};
type FakePort = {
  balance: Mock<HintPort['balance']>;
  tierCost: Mock<HintPort['tierCost']>;
  use: Mock<HintPort['use']>;
  getMore: Mock<HintPort['getMore']>;
};
/** The per-player store's port for one puzzle (per-player §5.5). */
type FakeValue = {
  run: Mock<ValuePort['run']>;
  answered: Mock<ValuePort['answered']>;
  learn: Mock<ValuePort['learn']>;
  stale: Mock<ValuePort['stale']>;
  ready: Mock<ValuePort['ready']>;
};
type Rig = { s: PuzzleSession; api: Api; dispatch: Mock<(a: ExploreAction) => void>; ends: PuzzleEnd[]; port: FakePort; value: FakeValue | null };

/** The server's status: tier n unlocked iff `texts` names it; `valueRun` is the run its texts were rendered with. */
function status(solved: boolean, texts: Readonly<Record<number, string>> = {}, tiers = 3, valueRun: number | null = null): PuzzleStatus {
  return {
    puzzleId: 'ch1.gate',
    solved,
    hints: Array.from({ length: tiers }, (_, i) => ({ tier: i + 1, unlocked: (i + 1) in texts, text: texts[i + 1] ?? null })),
    valueRun,
  };
}

/**
 * The store as one session sees it: `run()` is the newest run the store knows, and a 409's value moves it (the store
 * merges what it is told); `stale` only raises the floor, so it leaves the run alone.
 */
function fakeValue(run: number | null = 7): FakeValue {
  let now = run;
  return {
    run: vi.fn<ValuePort['run']>(() => now).mockName('value.run'),
    answered: vi.fn<ValuePort['answered']>().mockName('value.answered'),
    learn: vi.fn<ValuePort['learn']>((v) => {
      now = v.run;
    }).mockName('value.learn'),
    stale: vi.fn<ValuePort['stale']>().mockName('value.stale'),
    ready: vi.fn<ValuePort['ready']>(() => Promise.resolve()).mockName('value.ready'),
  };
}

function fakePort(balance: number | null = 2, cost: number | null = 1): FakePort {
  return {
    balance: vi.fn(() => balance).mockName('balance'),
    tierCost: vi.fn(() => cost).mockName('tierCost'),
    use: vi.fn<HintPort['use']>(() => Promise.resolve(ok({ text: 'PORT-HINT', balance: 1 }))).mockName('use'),
    getMore: vi.fn().mockName('getMore'),
  };
}

type RigOptions = {
  puzzle?: Partial<RawPuzzle>;
  /** A world built by hand instead of `worldWith(puzzle)`. */
  world?: WorldPublic;
  types?: PuzzleTypes;
  mode?: PuzzleMode;
  run?: Partial<PuzzleRun>;
  port?: 'none' | FakePort;
  /** The per-player store's port; none = a static puzzle. */
  value?: FakeValue;
  lang?: Lang;
};

function rig(o: RigOptions = {}): Rig {
  const api: Api = {
    getPuzzle: vi.fn<Endpoints['getPuzzle']>(() => Promise.resolve(ok(status(false)))).mockName('getPuzzle'),
    postAttempt: vi.fn<Endpoints['postAttempt']>(() => Promise.resolve(ok({ correct: false, solved: false, attemptsLeft: null, spent: false }))).mockName('postAttempt'),
  };
  const port = o.port === undefined || o.port === 'none' ? fakePort() : o.port;
  const value = o.value ?? null;
  const dispatch = vi.fn<(a: ExploreAction) => void>().mockName('dispatch');
  const r = createPuzzleSession({
    api,
    hints: o.port === 'none' ? null : port,
    world: o.world ?? worldWith(o.puzzle),
    types: o.types,
    chapter: CHAPTER,
    puzzle: pz('gate'),
    mode: o.mode ?? 'explore',
    run: { outcome: null, attempts: 0, hintsOpened: 0, ...o.run },
    lang: () => o.lang ?? 'ru',
    dispatch,
    value,
  });
  if (!r.ok) {
    throw new Error(`invariant: the fixture puzzle exists: ${JSON.stringify(r.error)}`);
  }
  const ends: PuzzleEnd[] = [];
  r.value.onEnd((e) => ends.push(e));
  return { s: r.value, api, dispatch, ends, port, value };
}

const WRONG: Result<AttemptResponse, ApiError> = ok({ correct: false, solved: false, attemptsLeft: null, spent: false });
const CORRECT: Result<AttemptResponse, ApiError> = ok({ correct: true, solved: true, attemptsLeft: null, spent: false });
const FAILED_ATTEMPT = { kind: 'attempt-failed', puzzle: 'gate' };

// ---------------------------------------------------------------------------------------------------------------
// Attempts

test('session: double try sends one attempt', async () => {
  const { s, api } = rig();
  const answer = deferred<Result<AttemptResponse, ApiError>>();
  api.postAttempt.mockReturnValueOnce(answer.promise);
  s.setAnswer([1, 2, 3, 4]);
  const first = s.attempt();
  const second = s.attempt();
  expect(api.postAttempt).toHaveBeenCalledTimes(1);
  expect(await second).toEqual(err({ kind: 'busy' }));
  answer.resolve(WRONG);
  expect(await first).toEqual(ok({ kind: 'wrong', attemptsLeft: null }));
  expect(api.postAttempt.mock.calls).toEqual([['ch1.gate', [1, 2, 3, 4], { signal: expect.any(AbortSignal) }]]);
  // Settled: the next Try goes out.
  await s.attempt();
  expect(api.postAttempt).toHaveBeenCalledTimes(2);
});

test('session: max attempts yields failed', async () => {
  // The saved run already used one of two attempts (X8: the counter survives a reload).
  const { s, dispatch, ends } = rig({ puzzle: { maxAttempts: 2 }, run: { attempts: 1 } });
  const result = await s.attempt();
  expect(ends).toEqual([{ outcome: 'failed', hintsOpened: 0 }]);
  expect(result).toEqual(ok({ kind: 'failed' }));
  expect(dispatch.mock.calls).toEqual([[FAILED_ATTEMPT]]);
  // One end per session: nothing after it is answered or ends it again.
  expect(await s.attempt()).toEqual(err({ kind: 'closed' }));
  expect(s.close()).toBe(true);
  expect(ends).toHaveLength(1);
  // Control: below the limit a wrong answer says how many are left and ends nothing.
  const fresh = rig({ puzzle: { maxAttempts: 2 } });
  expect(await fresh.s.attempt()).toEqual(ok({ kind: 'wrong', attemptsLeft: 1 }));
  expect(fresh.ends).toEqual([]);
});

test('session: stale attempt response after dispose is dropped', async () => {
  const { s, api, dispatch, ends } = rig({ puzzle: { maxAttempts: 1 } });
  const answer = deferred<Result<AttemptResponse, ApiError>>();
  api.postAttempt.mockReturnValueOnce(answer.promise);
  const pending = s.attempt();
  s.dispose();
  // The fake answers anyway: a response already on its way when the abort came.
  answer.resolve(WRONG);
  const result = await pending;
  expect(dispatch).not.toHaveBeenCalled();
  expect(ends).toEqual([]);
  expect(result).toEqual(err({ kind: 'closed' }));
  // A correct answer after dispose ends nothing either (the server's `solved_at` is harmless, PZ:1575).
  const other = rig();
  const late = deferred<Result<AttemptResponse, ApiError>>();
  other.api.postAttempt.mockReturnValueOnce(late.promise);
  const lateResult = other.s.attempt();
  other.s.dispose();
  late.resolve(CORRECT);
  expect(await lateResult).toEqual(err({ kind: 'closed' }));
  expect(other.ends).toEqual([]);
});

test('session: dispose aborts the attempt', async () => {
  const { s, api } = rig();
  let attemptSignal: AbortSignal | undefined;
  api.postAttempt.mockImplementationOnce((_id, _answer, o) => {
    attemptSignal = o?.signal;
    return new Promise(() => {});
  });
  let statusSignal: AbortSignal | undefined;
  api.getPuzzle.mockImplementationOnce((_id, _lang, o) => {
    statusSignal = o?.signal;
    return new Promise(() => {});
  });
  void s.attempt(); // never settles: the fake ignores the abort
  void s.hints();
  expect(attemptSignal?.aborted).toBe(false);
  s.dispose();
  expect(attemptSignal?.aborted).toBe(true);
  expect(statusSignal?.aborted).toBe(true);
  // Idempotent, and everything after it answers closed.
  s.dispose();
  expect(await s.attempt()).toEqual(err({ kind: 'closed' }));
  expect(await s.hints()).toEqual(err({ kind: 'closed' }));
  expect(await s.useHint(1)).toEqual(err({ kind: 'closed' }));
  expect(api.postAttempt).toHaveBeenCalledTimes(1);
});

test('session: wrong answer dispatches attempt-failed, a network error counts nothing', async () => {
  const { s, api, dispatch, ends } = rig({ puzzle: { maxAttempts: 3 } });
  const failures: ReadonlyArray<readonly [ApiError, string]> = [
    [{ kind: 'network', detail: 'offline' }, 'network'],
    [{ kind: 'decode', detail: 'bad body' }, 'network'],
    [{ kind: 'session-expired' }, 'network'],
    [{ kind: 'http', status: 502, code: null, body: null, retryAfter: null }, 'network'],
    [{ kind: 'http', status: 403, code: 'not_entitled', body: { error: 'not_entitled' }, retryAfter: null }, 'not-entitled'],
  ];
  for (const [error, kind] of failures) {
    api.postAttempt.mockResolvedValueOnce(err(error));
    expect(await s.attempt(), error.kind).toEqual(err({ kind }));
  }
  api.postAttempt.mockResolvedValueOnce(WRONG);
  expect(await s.attempt()).toEqual(ok({ kind: 'wrong', attemptsLeft: 2 }));
  expect(dispatch.mock.calls).toEqual([[FAILED_ATTEMPT]]);
  // The client's shape pre-check: an answer of the wrong length is refused before any request.
  s.setAnswer([1, 2]);
  expect(await s.attempt()).toEqual(err({ kind: 'invalid' }));
  expect(api.postAttempt).toHaveBeenCalledTimes(failures.length + 1);
  expect(dispatch.mock.calls).toEqual([[FAILED_ATTEMPT]]);
  expect(ends).toEqual([]);
  // The answer starts at the type's initial state.
  expect(rig().s.answer()).toEqual([0, 0, 0, 0]);
  expect(rig({ puzzle: { type: 'order', params: { pieces: ['sun', 'moon', 'star'] } } }).s.answer()).toEqual([0, 1, 2]);
});

test('session: close waits for the attempt in flight', async () => {
  // A decisive answer wins over the close (PZ:1575): solved, not closed.
  const solved = rig();
  const a1 = deferred<Result<AttemptResponse, ApiError>>();
  solved.api.postAttempt.mockReturnValueOnce(a1.promise);
  const p1 = solved.s.attempt();
  expect(solved.s.close()).toBe(true);
  expect(solved.ends).toEqual([]);
  a1.resolve(CORRECT);
  expect(await p1).toEqual(ok({ kind: 'correct' }));
  expect(solved.ends).toEqual([{ outcome: 'solved', hintsOpened: 0 }]);
  // The last attempt's wrong answer fails the puzzle: failed, not closed.
  const failed = rig({ puzzle: { maxAttempts: 1 } });
  const a2 = deferred<Result<AttemptResponse, ApiError>>();
  failed.api.postAttempt.mockReturnValueOnce(a2.promise);
  const p2 = failed.s.attempt();
  failed.s.close();
  a2.resolve(WRONG);
  await p2;
  expect(failed.ends).toEqual([{ outcome: 'failed', hintsOpened: 0 }]);
  expect(failed.dispatch.mock.calls).toEqual([[FAILED_ATTEMPT]]);
  // A wrong answer with attempts left, or a network error, lets the close through once the answer is in.
  for (const answer of [WRONG, err<ApiError>({ kind: 'network', detail: 'x' })]) {
    const closed = rig();
    const a3 = deferred<Result<AttemptResponse, ApiError>>();
    closed.api.postAttempt.mockReturnValueOnce(a3.promise);
    const p3 = closed.s.attempt();
    closed.s.close();
    expect(closed.ends).toEqual([]);
    a3.resolve(answer);
    await p3;
    expect(closed.ends).toEqual([{ outcome: 'closed', hintsOpened: 0 }]);
  }
  // Nothing in flight: the close ends the session at once.
  const idle = rig();
  expect(idle.s.close()).toBe(true);
  expect(idle.ends).toEqual([{ outcome: 'closed', hintsOpened: 0 }]);
  // A linear puzzle is a mode, not an overlay: it does not close (X8).
  const linear = rig({ mode: 'linear' });
  expect(linear.s.close()).toBe(false);
  expect(linear.ends).toEqual([]);
});

test('session: give up only in a linear puzzle that allows it', async () => {
  const explore = rig({ puzzle: { giveUp: true } });
  explore.s.giveUp();
  const refused = rig({ mode: 'linear', puzzle: { giveUp: false } });
  refused.s.giveUp();
  expect([...explore.ends, ...refused.ends]).toEqual([]);
  const linear = rig({ mode: 'linear', puzzle: { giveUp: true }, run: { attempts: 2, hintsOpened: 1 } });
  linear.s.giveUp();
  expect(linear.ends).toEqual([{ outcome: 'abandoned', hintsOpened: 1 }]);
  // One end per session: a second Yes, or a Try after it, does nothing.
  linear.s.giveUp();
  expect(await linear.s.attempt()).toEqual(err({ kind: 'closed' }));
  expect(linear.ends).toHaveLength(1);
  // A give up while an attempt is in flight waits for its answer, which wins when decisive.
  const racing = rig({ mode: 'linear', puzzle: { giveUp: true } });
  const answer = deferred<Result<AttemptResponse, ApiError>>();
  racing.api.postAttempt.mockReturnValueOnce(answer.promise);
  const pending = racing.s.attempt();
  racing.s.giveUp();
  expect(racing.ends).toEqual([]);
  answer.resolve(CORRECT);
  await pending;
  expect(racing.ends).toEqual([{ outcome: 'solved', hintsOpened: 0 }]);
});

test('session: rate limit carries retry after', async () => {
  const { s, api, dispatch } = rig();
  api.postAttempt.mockResolvedValueOnce(err({ kind: 'http', status: 429, code: 'rate_limited', body: { error: 'rate_limited' }, retryAfter: 17 }));
  expect(await s.attempt()).toEqual(err({ kind: 'rate-limited', retryAfterSecs: 17 }));
  // A 429 without Retry-After (a proxy's) waits the fallback.
  api.postAttempt.mockResolvedValueOnce(err({ kind: 'http', status: 429, code: null, body: null, retryAfter: null }));
  expect(await s.attempt()).toEqual(err({ kind: 'rate-limited', retryAfterSecs: 30 }));
  // The status fetch maps its errors the same way; an abort that is not ours is closed.
  api.getPuzzle.mockResolvedValueOnce(err({ kind: 'http', status: 429, code: 'rate_limited', body: null, retryAfter: 5 }));
  expect(await s.hints()).toEqual(err({ kind: 'rate-limited', retryAfterSecs: 5 }));
  api.postAttempt.mockResolvedValueOnce(err({ kind: 'aborted' }));
  expect(await s.attempt()).toEqual(err({ kind: 'closed' }));
  expect(dispatch).not.toHaveBeenCalled();
});

test('session: unknown puzzle is an error value', () => {
  const api = { getPuzzle: vi.fn<Endpoints['getPuzzle']>(), postAttempt: vi.fn<Endpoints['postAttempt']>() };
  for (const id of ['nope', 'constructor', '__proto__']) {
    const r = createPuzzleSession({
      api,
      hints: null,
      world: worldWith(),
      chapter: CHAPTER,
      puzzle: pz(id),
      mode: 'linear',
      run: { outcome: null, attempts: 0, hintsOpened: 0 },
      lang: () => 'ru',
      dispatch: () => {},
      value: null,
    });
    expect(r, id).toEqual({ ok: false, error: { kind: 'unknown-puzzle', puzzle: id } });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Instances (engine plan §7.1): the session reads its puzzle's type only through the instance its type's data half
// builds, from the registry the deps name.

/** Sample params per type: a type added to PUZZLE_TYPES without a sample fails tsc here. */
const SAMPLE_PARAMS: { readonly [T in PuzzleType]: ParamsOf<T> } = {
  code: { dials: 4 },
  order: { pieces: ['sun', 'moon', 'star'] as ItemId[] }, // a fixture's ids, as decoded
  path: { cols: 3, rows: 2, ends: [0, 3], blocked: [] },
  grid: { rows: 2, cols: 2, symbols: 2, given: [1, 0, 0, 0] },
  levers: { parts: 2, positions: 3, couples: [[1], []], target: [2, 1], rects: [[100, 800, 200, 300], [600, 800, 150, 150]] },
  setting: { parts: 3, positions: 10, rects: [[80, 800, 150, 150], [310, 800, 150, 150], [540, 800, 150, 150]], pull: [400, 1500, 300, 150] },
  // The order 0 2 1 is no palindrome: a reversed demonstration differs from it (D2).
  sequence: { parts: 3, order: [0, 2, 1], rects: [[80, 760, 150, 150], [270, 760, 150, 150], [460, 760, 150, 150]], replay: [650, 760, 150, 150] },
  ritual: { parts: 3, length: 5, rects: [[80, 760, 150, 150], [270, 760, 150, 150], [460, 760, 150, 150]] },
};

test('session: an instance answers initial and shape for every type', () => {
  for (const type of PUZZLE_TYPES) {
    const params = SAMPLE_PARAMS[type.type];
    // Widened as the decoder holds it: `params` is this type's own sample.
    const data: PuzzleTypeData<string, unknown> = type;
    const instance = puzzleInstance({ type: type.type, params });
    if (instance === null) {
      throw new Error(`expected an instance of ${type.type}`);
    }
    const { shape, check, goal, presentation, wrong, commit } = instance;
    expect({ type: instance.type, shape, check, goal, presentation, wrong, commit, initial: instance.initial(), demo: instance.demo() }, type.type).toEqual({
      type: data.type,
      shape: data.answerShape(params),
      check: data.check,
      goal: data.goal,
      presentation: data.presentation,
      wrong: data.wrong,
      commit: data.commit,
      initial: data.initial(params),
      // Written from the params, never from the data half's `demo`: a demonstrating type plays its order.
      demo: type.type === 'sequence' ? SAMPLE_PARAMS.sequence.order : null,
    });
  }
});

test("session: a session starts from the instance's start answer", () => {
  // A run with attempts and an opened hint: every type starts from its initial answer (no saved work yet).
  const run: PuzzleRun = { outcome: null, attempts: 2, hintsOpened: 1 };
  const cases: ReadonlyArray<readonly [Partial<RawPuzzle>, readonly number[]]> = [
    [{}, [0, 0, 0, 0]],
    [{ type: 'order', params: { pieces: ['sun', 'moon', 'star'] } }, [0, 1, 2]],
  ];
  for (const [puzzle, start] of cases) {
    const gate = worldWith(puzzle).puzzles[pz('gate')];
    expect(gate === undefined ? null : puzzleInstance(gate)?.start(run)).toEqual(start);
    expect(rig({ puzzle, run }).s.answer()).toEqual(start);
  }
});

/** A fixture type outside PUZZLE_TYPES: three pins, each down (0) or up (1), all up at the start. */
const TUMBLER: PuzzleTypeData<'tumbler', { readonly pins: number }> = {
  type: 'tumbler',
  check: 'commit',
  goal: 'secret',
  presentation: 'overlay',
  wrong: 'posted',
  commit: 'control',
  decodeParams: () => ({ ok: true, value: { pins: 3 } }),
  answerShape: () => ({ len: 3, max: 1 }),
  initial: () => [1, 1, 1],
  startShown: () => [1, 1, 1],
};

test('session: a fixture type passed as types opens a session', async () => {
  // The decoded code world with its gate re-typed by hand, not through the decoder, so only the session's seam is
  // under test. The cast: a fixture's type lies outside PuzzleType, and only a test builds such a world.
  const base = worldWith();
  const world = { ...base, puzzles: { gate: { ...base.puzzles[pz('gate')], type: 'tumbler', params: { pins: 3 } } } } as unknown as WorldPublic;
  const types: PuzzleTypes = [...PUZZLE_TYPES, TUMBLER];
  const { s, api } = rig({ world, types });
  expect(s.answer()).toEqual([1, 1, 1]);
  s.setAnswer([1, 0, 1]);
  expect(await s.attempt()).toEqual(ok({ kind: 'wrong', attemptsLeft: null }));
  expect(api.postAttempt.mock.calls).toEqual([['ch1.gate', [1, 0, 1], { signal: expect.any(AbortSignal) }]]);
  // The fixture's own shape refuses a pin out of its range before any request.
  s.setAnswer([2, 0, 1]);
  expect(await s.attempt()).toEqual(err({ kind: 'invalid' }));
  expect(api.postAttempt).toHaveBeenCalledTimes(1);
  // Without `types` the registry is PUZZLE_TYPES: no instance, so no session.
  expect(puzzleInstance({ type: 'tumbler', params: { pins: 3 } })).toBeNull();
  const r = createPuzzleSession({
    api,
    hints: null,
    world,
    chapter: CHAPTER,
    puzzle: pz('gate'),
    mode: 'explore',
    run: { outcome: null, attempts: 0, hintsOpened: 0 },
    lang: () => 'ru',
    dispatch: () => {},
    value: null,
  });
  expect(r).toEqual({ ok: false, error: { kind: 'unknown-puzzle', puzzle: 'gate' } });
});

/** A fixture reach type outside PUZZLE_TYPES (engine plan §7.4): three cells of 0..3, all 0 at the start. */
const TRACE: PuzzleTypeData<'trace', { readonly cells: number }> = {
  type: 'trace',
  check: 'reach',
  goal: 'shown',
  presentation: 'overlay',
  wrong: 'none',
  commit: 'control',
  decodeParams: () => ({ ok: true, value: { cells: 3 } }),
  answerShape: () => ({ len: 3, max: 3 }),
  initial: () => [0, 0, 0],
  startShown: () => null,
};

test('session: a wrong reply to a reach post is a mismatch and counts no attempt', async () => {
  // A reach type has no posted wrong (engine plan §7.4): a server `correct: false` on its post means the content changed
  // under a stale client, `{ correct: false, solved: true }` included (N3). The answer resets to the start answer, no
  // attempt is counted and nothing is dispatched, so even a limit of one never ends the session `failed`. The cast: a
  // fixture's type lies outside PuzzleType, and only a test builds such a world (the TUMBLER re-type above).
  const base = worldWith({ maxAttempts: 1 });
  const world = { ...base, puzzles: { gate: { ...base.puzzles[pz('gate')], type: 'trace', params: { cells: 3 } } } } as unknown as WorldPublic;
  const { s, api, dispatch, ends } = rig({ world, types: [...PUZZLE_TYPES, TRACE] });
  expect(s.check).toBe('reach');
  s.setAnswer([3, 2, 1]);
  expect(await s.attempt()).toEqual(ok({ kind: 'mismatch' }));
  expect(s.answer()).toEqual([0, 0, 0]);
  s.setAnswer([3, 2, 1]);
  api.postAttempt.mockResolvedValueOnce(ok({ correct: false, solved: true, attemptsLeft: null, spent: false }));
  expect(await s.attempt()).toEqual(ok({ kind: 'mismatch' }));
  expect(s.answer()).toEqual([0, 0, 0]);
  expect(dispatch).not.toHaveBeenCalled();
  expect(ends).toEqual([]);
  expect(api.postAttempt.mock.calls.map(([, answer]) => answer)).toEqual([
    [3, 2, 1],
    [3, 2, 1],
  ]);
  // The server holds it solved: after a status, the ladder's tiers that are not unlocked read unavailable.
  await s.hints();
  expect(s.ladder().tiers.map((t) => t.state)).toEqual(['unavailable', 'unavailable', 'unavailable']);
});

/**
 * A fixture view type outside PUZZLE_TYPES (engine plan §7.5): three knobs of 0..2, all 0 at the start, a wrong input its
 * device sees itself (as the registered `sequence` has, on a reach type; this one is a commit type), and a saved work
 * that fits while it holds three knobs in range.
 */
const KNOBS: PuzzleTypeData<'knobs', { readonly knobs: number }> = {
  type: 'knobs',
  check: 'commit',
  goal: 'secret',
  presentation: 'view',
  wrong: 'local',
  commit: 'control',
  decodeParams: () => ({ ok: true, value: { knobs: 3 } }),
  answerShape: () => ({ len: 3, max: 2 }),
  initial: () => [0, 0, 0],
  startShown: () => [0, 0, 0],
  workFits: (_p, work) => work.length === 3 && work.every((v) => Number.isInteger(v) && v >= 0 && v <= 2),
};
const VIEW_TYPES: PuzzleTypes = [...PUZZLE_TYPES, KNOBS];

/** The code world with its gate re-typed as the knobs device (the cast: as the TUMBLER re-type above). */
function knobsWorld(maxAttempts: number | null = null): WorldPublic {
  const base = worldWith({ maxAttempts });
  return { ...base, puzzles: { gate: { ...base.puzzles[pz('gate')], type: 'knobs', params: { knobs: 3 } } } } as unknown as WorldPublic;
}

test("session: a session's instance is its type's, from the types it was given", () => {
  // D1 (RULINGS 363): the session exposes the one instance it was built with, from its deps' `types`, so a frame's
  // presentation, commit, shape and demonstration can never disagree with the start and the check the session uses.
  const { s } = rig({ world: knobsWorld(), types: VIEW_TYPES });
  const { type, shape, check, goal, presentation, wrong, commit } = s.instance;
  expect({ type, shape, check, goal, presentation, wrong, commit, initial: s.instance.initial(), demo: s.instance.demo() }).toEqual({
    type: 'knobs',
    shape: { len: 3, max: 2 },
    check: 'commit',
    goal: 'secret',
    presentation: 'view',
    wrong: 'local',
    commit: 'control',
    initial: [0, 0, 0],
    demo: null,
  });
  expect(s.check).toBe(s.instance.check);
  // Without the fixture in `types` the same world opens no session; a code puzzle's session holds the code instance.
  expect(puzzleInstance({ type: 'knobs', params: { knobs: 3 } })).toBeNull();
  expect([rig().s.instance.type, rig().s.instance.presentation]).toEqual(['code', 'overlay']);
});

test('session: a 25-cell answer posts', async () => {
  // No client cap (engine plan §7.4): the session checks the instance's shape only, so a 5 x 5 grid's fill posts whole;
  // the build's answer bound (the server's) is the one cap. The grid: the cyclic square with its diagonal blank.
  const fill = Array.from({ length: 25 }, (_, c) => ((Math.floor(c / 5) + (c % 5)) % 5) + 1);
  const given = fill.map((v, c) => (Math.floor(c / 5) === c % 5 ? 0 : v));
  const puzzle: Partial<RawPuzzle> = { type: 'grid', params: { rows: 5, cols: 5, symbols: 5, given } };
  // The control: a 24-entry answer is refused by the shape before any request, so the pre-check is live.
  const short = rig({ puzzle });
  short.s.setAnswer(fill.slice(0, 24));
  expect(await short.s.attempt()).toEqual(err({ kind: 'invalid' }));
  expect(short.api.postAttempt).not.toHaveBeenCalled();
  const { s, api } = rig({ puzzle });
  api.postAttempt.mockResolvedValueOnce(CORRECT);
  s.setAnswer(fill);
  expect(await s.attempt()).toEqual(ok({ kind: 'correct' }));
  expect(api.postAttempt.mock.calls).toEqual([['ch1.gate', fill, { signal: expect.any(AbortSignal) }]]);
});

// ---------------------------------------------------------------------------------------------------------------
// Hints

/** A Storage that records every write. */
function recordingStorage(name: string): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => {
      storage.writes.push(`${name} clear`);
      data.clear();
    },
    getItem: (k: string) => data.get(k) ?? null,
    key: (i: number) => [...data.keys()][i] ?? null,
    removeItem: (k: string) => {
      storage.writes.push(`${name} remove ${k}`);
      data.delete(k);
    },
    setItem: (k: string, v: string) => {
      storage.writes.push(`${name} ${v}`);
      data.set(k, v);
    },
  };
}

test('hints: texts never written to storage', async () => {
  vi.stubGlobal('localStorage', recordingStorage('local'));
  vi.stubGlobal('sessionStorage', recordingStorage('session'));
  const SERVER_TEXT = 'SERVER-HINT-ONE';
  const PORT_TEXT = 'PORT-HINT-TWO';
  const port = fakePort();
  port.use.mockResolvedValueOnce(ok({ text: PORT_TEXT, balance: 1 }));
  const { s, api, dispatch, ends } = rig({ port });
  api.getPuzzle.mockResolvedValueOnce(ok(status(false, { 1: SERVER_TEXT })));
  const ladder = await s.hints();
  expect(ladder.ok && ladder.value.tiers[0]).toEqual({ tier: 1, text: SERVER_TEXT, state: 'unlocked' });
  s.openHint(1);
  const used = await s.useHint(2);
  expect(used.ok && used.value.tiers[1]).toEqual({ tier: 2, text: PORT_TEXT, state: 'unlocked' });
  await s.attempt();
  expect(s.close()).toBe(true);
  s.dispose();
  // The texts are in memory only: nothing was written, and no action, end or request carries one.
  expect(storage.writes).toEqual([]);
  const carried = JSON.stringify([dispatch.mock.calls, ends, api.postAttempt.mock.calls, api.getPuzzle.mock.calls, port.use.mock.calls]);
  expect(carried).not.toContain(SERVER_TEXT);
  expect(carried).not.toContain(PORT_TEXT);
  // Non-vacuous: the run counted both tiers, and the requests did go out.
  expect(dispatch.mock.calls).toEqual([
    [{ kind: 'hint-opened', puzzle: 'gate', tier: 1 }],
    [{ kind: 'hint-opened', puzzle: 'gate', tier: 2 }],
    [FAILED_ATTEMPT],
  ]);
  expect(ends).toEqual([{ outcome: 'closed', hintsOpened: 2 }]);
  expect(port.use.mock.calls).toEqual([['ch1.gate', 2, 'ru']]);
});

test('hints: next tier usable only after previous unlocked', async () => {
  const { s, api, port, dispatch } = rig();
  const fresh = await s.hints();
  if (!fresh.ok) {
    throw new Error('expected a ladder');
  }
  expect(fresh.value.tiers[1]?.state).toBe('locked');
  expect(fresh.value.tiers.map((t) => t.state)).toEqual(['usable', 'locked', 'locked']);
  expect(await s.useHint(2)).toEqual(err({ kind: 'locked' }));
  expect(port.use).not.toHaveBeenCalled();
  // Tier 1 unlocked on the server (another device): tier 2 is next.
  api.getPuzzle.mockResolvedValueOnce(ok(status(false, { 1: 'one' })));
  const next = await s.hints();
  expect(next.ok && next.value.tiers.map((t) => [t.state, t.text])).toEqual([
    ['unlocked', 'one'],
    ['usable', null],
    ['locked', null],
  ]);
  const used = await s.useHint(2);
  expect(used.ok && used.value.tiers.map((t) => t.state)).toEqual(['unlocked', 'unlocked', 'usable']);
  expect(port.use.mock.calls).toEqual([['ch1.gate', 2, 'ru']]);
  expect(dispatch.mock.calls).toEqual([[{ kind: 'hint-opened', puzzle: 'gate', tier: 2 }]]);
  // A solved puzzle offers nothing more: every tier not unlocked is unavailable.
  api.getPuzzle.mockResolvedValueOnce(ok(status(true, { 1: 'one' })));
  const done = await s.hints();
  expect(done.ok && done.value.tiers.map((t) => t.state)).toEqual(['unlocked', 'unlocked', 'unavailable']);
  expect(await s.useHint(3)).toEqual(err({ kind: 'unavailable' }));
  // An unlocked tier needs no port call; the ladder carries the port's wallet.
  const again = await s.useHint(1);
  expect(again.ok && again.value.wallet).toEqual({ cost: 1, balance: 2 });
  expect(port.use).toHaveBeenCalledTimes(1);
  // Without a port nothing is usable through it, and the ladder has no wallet.
  const bare = rig({ port: 'none' });
  const plain = await bare.s.hints();
  expect(plain.ok && plain.value.wallet).toBeNull();
  expect(await bare.s.useHint(1)).toEqual(err({ kind: 'no-port' }));
});

test('hints: use without balance offers get more', async () => {
  const port = fakePort(0, 1);
  port.use.mockResolvedValueOnce(err<HintPortError>({ kind: 'insufficient' }));
  const { s, dispatch } = rig({ port });
  await s.hints();
  const r = await s.useHint(1);
  expect(port.getMore).toHaveBeenCalledTimes(1);
  expect(r).toEqual(err({ kind: 'insufficient' }));
  expect(s.ladder().tiers.map((t) => t.state)).toEqual(['usable', 'locked', 'locked']);
  expect(dispatch).not.toHaveBeenCalled();
  // Every other refusal of the port is a failure to show (hint.failed), not an offer.
  for (const kind of ['network', 'auth', 'limit', 'rate-limited', 'not-found'] as const) {
    port.use.mockResolvedValueOnce(err<HintPortError>({ kind }));
    expect(await s.useHint(1), kind).toEqual(err({ kind: 'failed' }));
  }
  expect(port.getMore).toHaveBeenCalledTimes(1);
});

test('hints: double use calls the port once', async () => {
  const port = fakePort();
  const answer = deferred<Awaited<ReturnType<HintPort['use']>>>();
  port.use.mockReturnValueOnce(answer.promise);
  const { s } = rig({ port });
  await s.hints();
  const first = s.useHint(1);
  const second = s.useHint(1);
  expect(port.use).toHaveBeenCalledTimes(1);
  expect(await second).toEqual(err({ kind: 'busy' }));
  answer.resolve(ok({ text: 'one', balance: 1 }));
  const r = await first;
  expect(r.ok && r.value.tiers[0]).toEqual({ tier: 1, text: 'one', state: 'unlocked' });
  // A use answered after dispose is dropped: the server's unlock stands (a repeat is free, M21), nothing is counted.
  const late = rig({ port: fakePort() });
  const lateAnswer = deferred<Awaited<ReturnType<HintPort['use']>>>();
  late.port.use.mockReturnValueOnce(lateAnswer.promise);
  await late.s.hints();
  const pending = late.s.useHint(1);
  late.s.dispose();
  lateAnswer.resolve(ok({ text: 'one', balance: 1 }));
  expect(await pending).toEqual(err({ kind: 'closed' }));
  expect(late.dispatch).not.toHaveBeenCalled();
});

test('hints: a saved hint count unlocks nothing', async () => {
  // The save says three hints were opened; the server says none is unlocked: the server wins (principle 1).
  const { s, dispatch, ends } = rig({ run: { hintsOpened: 3 } });
  const r = await s.hints();
  expect(r.ok && r.value.tiers.map((t) => [t.state, t.text])).toEqual([
    ['usable', null],
    ['locked', null],
    ['locked', null],
  ]);
  s.openHint(1);
  expect(dispatch).not.toHaveBeenCalled();
  // The count itself is kept: it is the story's `pz_<id>_hints`, not an unlock.
  s.close();
  expect(ends).toEqual([{ outcome: 'closed', hintsOpened: 3 }]);
});

test('hints: unavailable refreshes the ladder from the server', async () => {
  const port = fakePort();
  port.use.mockResolvedValueOnce(err<HintPortError>({ kind: 'unavailable' }));
  const { s, api } = rig({ port });
  await s.hints();
  // Solved on another device in between: the server refuses the tier (409 hint_unavailable).
  api.getPuzzle.mockResolvedValueOnce(ok(status(true)));
  expect(await s.useHint(1)).toEqual(err({ kind: 'unavailable' }));
  expect(api.getPuzzle).toHaveBeenCalledTimes(2);
  expect(s.ladder().tiers.map((t) => t.state)).toEqual(['unavailable', 'unavailable', 'unavailable']);
  expect(api.getPuzzle.mock.calls[1]).toEqual(['ch1.gate', 'ru', { signal: expect.any(AbortSignal) }]);
});

test('session: a local wrong input counts one attempt and the limit ends the session failed', async () => {
  // GM8h (engine plan §7.5 "Attempts"): a `wrong: 'local'` device's wrong press counts as a posted wrong does, with no
  // POST: one attempt and `attempt-failed`; the saved run's attempts count toward the limit, which ends it `failed`.
  const { s, api, dispatch, ends } = rig({ world: knobsWorld(3), types: VIEW_TYPES, run: { attempts: 1 } });
  expect(s.failLocal()).toEqual(ok({ kind: 'wrong', attemptsLeft: 1 }));
  expect([dispatch.mock.calls, api.postAttempt.mock.calls.length, ends]).toEqual([[[FAILED_ATTEMPT]], 0, []]);
  expect(s.failLocal()).toEqual(ok({ kind: 'failed' }));
  expect([dispatch.mock.calls.length, ends]).toEqual([2, [{ outcome: 'failed', hintsOpened: 0 }]]);
  // Over: closed, and nothing more is counted.
  expect(s.failLocal()).toEqual(err({ kind: 'closed' }));
  expect(dispatch).toHaveBeenCalledTimes(2);
  // With an attempt in flight: busy (its reply counts); a type whose wrong is posted: invalid, nothing counted.
  const b = rig({ world: knobsWorld(), types: VIEW_TYPES });
  const answer = deferred<Result<AttemptResponse, ApiError>>();
  b.api.postAttempt.mockReturnValueOnce(answer.promise);
  const first = b.s.attempt();
  expect(b.s.failLocal()).toEqual(err({ kind: 'busy' }));
  answer.resolve(WRONG);
  expect(await first).toEqual(ok({ kind: 'wrong', attemptsLeft: null }));
  expect(b.dispatch).toHaveBeenCalledTimes(1);
  const c = rig();
  expect(c.s.failLocal()).toEqual(err({ kind: 'invalid' }));
  expect(c.dispatch).not.toHaveBeenCalled();
});

test('sequence: three wrong rings jam the bell', () => {
  // c2 (D2), the session half on the registered type: a `sequence` world decoded by the real decoder, three attempts.
  // Each wrong ring is a local wrong (the device reset its presses), counted with no POST; the third ends it failed.
  const { s, api, dispatch, ends } = rig({ puzzle: { type: 'sequence', params: SAMPLE_PARAMS.sequence, maxAttempts: 3, hintTiers: 0 } });
  expect(s.instance.wrong).toBe('local');
  expect(s.failLocal()).toEqual(ok({ kind: 'wrong', attemptsLeft: 2 }));
  expect(s.failLocal()).toEqual(ok({ kind: 'wrong', attemptsLeft: 1 }));
  expect(s.failLocal()).toEqual(ok({ kind: 'failed' }));
  expect(dispatch.mock.calls).toEqual([[FAILED_ATTEMPT], [FAILED_ATTEMPT], [FAILED_ATTEMPT]]);
  expect(ends).toEqual([{ outcome: 'failed', hintsOpened: 0 }]);
  expect(api.postAttempt).not.toHaveBeenCalled();
});

test('session: a view session starts from its saved work when it fits', () => {
  // §7.5 "Working state" (GM8h): a device's session starts from its run's `work` while its type's `workFits` holds.
  const { s } = rig({ world: knobsWorld(), types: VIEW_TYPES, run: { work: [2, 1, 0] } });
  expect([s.answer(), Object.isFrozen(s.answer())]).toEqual([[2, 1, 0], true]);
  // A type with no `workFits` saves no work: the code gate starts from its initial answer whatever the run holds.
  const c = rig({ run: { work: [1, 2, 3, 4] } });
  expect(c.s.answer()).toEqual(c.s.instance.initial());
  expect(c.s.answer()).not.toEqual([1, 2, 3, 4]);
});

test('session: a view session ignores a saved work that does not fit', () => {
  // A work the type refuses (a value out of range, a wrong length) starts the device from `initial()`.
  for (const work of [[3, 0, 0], [1, 1], [0, 0, 0, 0]]) {
    const { s } = rig({ world: knobsWorld(), types: VIEW_TYPES, run: { work } });
    expect([work, s.answer()]).toEqual([work, [0, 0, 0]]);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Per-player values (per-player §5.5): the run an attempt names, what the server counted, the run-tagged texts

test('session: a per-player attempt sends its run', async () => {
  // The answer names the newest run the store knows, and the server counts it, so the count comes from the answer.
  const value = fakeValue(7);
  const { s, api, dispatch, ends } = rig({ value });
  const answer: AttemptResponse = { correct: false, solved: false, attemptsLeft: 2, spent: false };
  api.postAttempt.mockResolvedValueOnce(ok(answer));
  s.setAnswer([1, 2, 3, 4]);
  const result = await s.attempt();
  expect(api.postAttempt.mock.calls).toEqual([['ch1.gate', [1, 2, 3, 4], { signal: expect.any(AbortSignal), run: 7 }]]);
  expect(result).toEqual(ok({ kind: 'wrong', attemptsLeft: 2 }));
  expect(value.answered.mock.calls).toEqual([[7, answer]]);
  // No local count: nothing dispatched and nothing ended (the limit is the server's).
  expect([dispatch.mock.calls, ends]).toEqual([[], []]);
});

test('session: a try while superseded sends the last known run', async () => {
  // M-P8a: a status named a newer run (the store is fetching it), and a Try still names the run the store shows.
  const value = fakeValue(7);
  const { s, api } = rig({ value });
  api.getPuzzle.mockResolvedValueOnce(ok(status(false, { 1: 'one' }, 3, 9)));
  await s.hints();
  s.setAnswer([1, 2, 3, 4]);
  await s.attempt();
  expect(api.postAttempt.mock.calls).toEqual([['ch1.gate', [1, 2, 3, 4], { signal: expect.any(AbortSignal), run: 7 }]]);
  // The status named its newer run to the store; the Try still names the run the store shows.
  expect(value.stale.mock.calls).toEqual([[9]]);
});

test('session: a spent answer ends the run failed', async () => {
  // The server's final wrong answer spent the run: the session ends `failed`, with nothing counted here.
  const value = fakeValue(7);
  const { s, api, dispatch, ends } = rig({ value });
  const spent: AttemptResponse = { correct: false, solved: false, attemptsLeft: 0, spent: true };
  api.postAttempt.mockResolvedValueOnce(ok(spent));
  expect(await s.attempt()).toEqual(ok({ kind: 'failed' }));
  expect(ends).toEqual([{ outcome: 'failed', hintsOpened: 0 }]);
  expect(value.answered.mock.calls).toEqual([[7, spent]]);
  expect(dispatch).not.toHaveBeenCalled();
  expect(await s.attempt()).toEqual(err({ kind: 'closed' }));
});

test('session: value_changed counts nothing and learns the value', async () => {
  const value = fakeValue(7);
  const { s, api, dispatch, ends } = rig({ value });
  const current: PlayerValue = { value: [4, 3, 2, 1], run: 8, attemptsLeft: 3, spent: false };
  const changed = err<ApiError>({ kind: 'http', status: 409, code: 'value_changed', body: { error: 'value_changed', value: current }, retryAfter: null });
  api.postAttempt.mockResolvedValueOnce(changed);
  expect(await s.attempt()).toEqual(err({ kind: 'value-changed' }));
  expect(value.learn.mock.calls).toEqual([[current]]);
  expect([value.answered.mock.calls, dispatch.mock.calls, ends]).toEqual([[], [], []]);
  // A static session meets the same 409 with nothing to learn and nothing counted.
  const still = rig();
  still.api.postAttempt.mockResolvedValueOnce(changed);
  expect(await still.s.attempt()).toEqual(err({ kind: 'value-changed' }));
  expect([still.dispatch.mock.calls, still.ends]).toEqual([[], []]);
});

test('session: value_changed on a spent run restarts and keeps the frame open', async () => {
  // The 409's value is a spent run: the store learns it (and owes its restart), the session is not over, and the next
  // Try names the run the store now knows.
  const value = fakeValue(7);
  const { s, api, ends } = rig({ value });
  const spent: PlayerValue = { value: [4, 3, 2, 1], run: 8, attemptsLeft: 0, spent: true };
  api.postAttempt.mockResolvedValueOnce(err<ApiError>({ kind: 'http', status: 409, code: 'value_changed', body: { error: 'value_changed', value: spent }, retryAfter: null }));
  expect(await s.attempt()).toEqual(err({ kind: 'value-changed' }));
  expect([value.learn.mock.calls, ends]).toEqual([[[spent]], []]);
  s.setAnswer([4, 3, 2, 1]);
  expect(await s.attempt()).toEqual(ok({ kind: 'wrong', attemptsLeft: null }));
  expect(api.postAttempt.mock.calls[1]).toEqual(['ch1.gate', [4, 3, 2, 1], { signal: expect.any(AbortSignal), run: 8 }]);
  expect(ends).toEqual([]);
});

test('session: a stale-run hint text is fetched again', async () => {
  // W3: a text rendered for another run is dropped, and the next status brings the run's own text.
  const value = fakeValue(3);
  const { s, api } = rig({ value });
  api.getPuzzle.mockResolvedValueOnce(ok(status(false, { 1: 'OLD' }, 3, 3)));
  const first = await s.hints();
  expect(first.ok && first.value.tiers[0]).toEqual({ tier: 1, text: 'OLD', state: 'unlocked' });
  expect(s.valueChanged(4)).toEqual([1]);
  expect(s.ladder().tiers[0]).toEqual({ tier: 1, text: null, state: 'unlocked' });
  api.getPuzzle.mockResolvedValueOnce(ok(status(false, { 1: 'NEW' }, 3, 4)));
  const again = await s.hints();
  expect(again.ok && again.value.tiers[0]).toEqual({ tier: 1, text: 'NEW', state: 'unlocked' });
});

test('session: a value change drops the tier texts of another run', async () => {
  // A status's texts carry the run they came with; a hint-use text's run is unknown, so a change drops it too.
  const value = fakeValue(3);
  const { s, api, port } = rig({ value });
  api.getPuzzle.mockResolvedValueOnce(ok(status(false, { 1: 'ONE' }, 3, 3)));
  await s.hints();
  port.use.mockResolvedValueOnce(ok({ text: 'TWO', balance: 1 }));
  await s.useHint(2);
  expect(s.ladder().tiers.map((t) => [t.state, t.text])).toEqual([
    ['unlocked', 'ONE'],
    ['unlocked', 'TWO'],
    ['usable', null],
  ]);
  expect(s.valueChanged(3)).toEqual([2]);
  // The tier stays unlocked (this session used it) with no text: the next status brings the new run's.
  expect(s.ladder().tiers.map((t) => [t.state, t.text])).toEqual([
    ['unlocked', 'ONE'],
    ['unlocked', null],
    ['usable', null],
  ]);
});
