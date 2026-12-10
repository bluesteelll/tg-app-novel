// The yields (PUZZLES-PLAN F6, F7, X8, X12, X14; the L15 cut D4, D13, D18, D20, K47-K54) over a fake GameSession:
// a fixture world the decoder accepts, the real explore controller (a fake ResizeObserver), the real puzzle session
// over a fake API, the real view stores, screens stack and view model, and a stage log of every batch the yields
// apply. The runner is a recorder of `enter`, so the projection each knot is entered with is visible.
import type { Component } from 'svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { AttemptResponse, PlayerValue, PuzzleStatus, ValuesResponse } from '../api/generated/api.ts';
import type { ApiError, Clock } from '../api/http.ts';
import type { AudioCommand } from '../audio/manager.ts';
import { CUE_MOTIONS, motionOf } from '../cues/stage/motions.ts';
import type { Cue, CueEvent } from '../cues/types.ts';
import { MIN_TARGET_PX, createExploreController } from '../explore/controller.ts';
import type { ExploreController } from '../explore/controller.ts';
import type { ExploreEffect } from '../explore/reduce.ts';
import { EMPTY_WORLD_STATE } from '../explore/state.ts';
import type { PuzzleRun, WorldState } from '../explore/state.ts';
import { ROOM_SOURCE, cover, minTarget, toStage } from '../geom/cover.ts';
import { mechT } from '../i18n/mechanics.ts';
import type { AnchorKey, CauseVerb, FactKind, MechanicId } from '../mechanics/contract.ts';
import type { ChunkError, PuzzleUiProps } from '../puzzles/registry.ts';
import { PUZZLE_TYPES } from '../puzzles/rules/index.ts';
import type { PuzzleTypeData, PuzzleTypes } from '../puzzles/rules/index.ts';
import type { HintPort, HintPortError } from '../puzzles/session.ts';
import type { SceneStats } from '../scene/controller.ts';
import type { LabelPlacement, LabelsCommand, VisualCommand } from '../scene/executor.ts';
import type { StatEvent } from '../stats/reporter.ts';
import { decodeChapterMeta } from '../story/catalog.ts';
import type { AssetEntry, AssetManifest, LoadedChapter, Result } from '../story/catalog.ts';
import type { AssetId, BgId, CgId, ChapterId, KnotName, PropId, PuzzleLocalId, Rect, SectionId, StagingSnapshot } from '../story/staging.ts';
import { createExploreView } from '../ui/explore-view.svelte.ts';
import type { ExploreLayerProps } from '../ui/explore-view.svelte.ts';
import { createPuzzleView } from '../ui/puzzle-view.svelte.ts';
import type { HintLadderUiView, PuzzleFrameView, PuzzleHostProps } from '../ui/puzzle-view.svelte.ts';
import { createScreens } from '../ui/screens.ts';
import { createViewModel } from '../ui/state.svelte.ts';
import type { CueStageProps } from '../ui/state.svelte.ts';
import { decodeWorldPublic, decodeWorldSource, toPublic } from '../world/decode.ts';
import type { DecodeOptions } from '../world/decode.ts';
import type { DocId, HotspotKey, ItemId, RoomId, WorldPublic } from '../world/types.ts';
import type { UnheldRow, WaitRow } from '../requests.test.ts';
import { VALUE_MASK } from '../world/values.ts';
import { imageIds, withRoomProps } from './stage-route.ts';
import type { ValuesStore } from './values.ts';
import { DEMO_PAUSE_MS, DEMO_STEP_MS, DIRTY_DEBOUNCE_MS, ROOM_FADE_MS, TAKE_FADE_MS, VIEW_FADE_MS, createYields, heldBy } from './yields.ts';
import type { ExploreChunk, LazyChunks, RuntimeYields, Yields, YieldsHost } from './yields.ts';
import { coreCue } from './yield-runtime.ts';
import * as runtimeModule from './yield-runtime.ts';
import runtimeSource from './yield-runtime.ts?raw';

/**
 * The runtime chunk's factory: the real one, or a test's stand-in (lever Y: the facade's contract is what it answers
 * before the chunk lands and what it delegates once it has, so a few cases read the delegation on a recorder). `load`
 * holds the chunk's own request pending (RULING 144's proof case) and `loads` counts the requests that reached it.
 */
const runtimeGate = vi.hoisted(() => ({
  create: null as null | ((h: YieldsHost, seed: WorldState, values: ValuesStore) => RuntimeYields),
  /** The derived host the facade made its runtime with (GM6d2): a test applies a batch of its own through seam B. */
  host: null as null | YieldsHost,
  load: null as null | Promise<void>,
  loads: 0,
}));
/** The chunk's own request: counted, and held while `runtimeGate.load` is set. */
async function chunkRequest(): Promise<void> {
  runtimeGate.loads += 1;
  if (runtimeGate.load !== null) {
    await runtimeGate.load;
  }
}
/** The chunk's exports as the facade's `import()` receives them: the real ones, its factory through the gate. */
function gatedRuntime(real: typeof import('./yield-runtime.ts')): typeof import('./yield-runtime.ts') {
  return {
    ...real,
    createYieldRuntime: (h: YieldsHost, seed: WorldState, values: ValuesStore): RuntimeYields => {
      runtimeGate.host = h;
      return (runtimeGate.create ?? real.createYieldRuntime)(h, seed, values);
    },
  };
}
vi.mock('./yield-runtime.ts', async (importOriginal) => {
  await chunkRequest();
  return gatedRuntime(await importOriginal<typeof import('./yield-runtime.ts')>());
});

// ---------------------------------------------------------------------------------------------------------------
// Fixtures: a world in the source format (decoded and stamped, as controller.test.ts does) and its chapter

type Json = Record<string, unknown>;
let lineCounter = 0;
const txt = (ru: string): Json => ({ id: `ch1.yx.${(lineCounter++).toString(36).padStart(4, '0')}`, ru });
const RECT = [100, 200, 200, 200];
const exit = (id: string, to: string): Json => ({ id, kind: 'exit', rect: RECT, label: txt(`exit ${id}`), to: { room: to }, lock: null, sfx: null });
const take = (id: string, item: string, prop: string | null): Json => ({ id, kind: 'take', rect: RECT, label: txt(id), gives: { item }, prop, then: [] });
const lockOf = (accepts: string[], puzzle: string): Json => ({ slots: accepts.map((a) => ({ accepts: a })), puzzle, locked: txt('locked'), onOpen: [], onFail: [] });
const box = (id: string, lock: Json): Json => ({ id, kind: 'object', rect: RECT, label: txt(id), lock, then: [], look: null, prop: null });
const look = (id: string): Json => ({ id, kind: 'look', rect: RECT, label: txt(id), look: txt(`seen ${id}`), then: [] });
const code = (closeup: string | null, maxAttempts: number | null): Json => ({
  type: 'code',
  title: txt('code'),
  prompt: txt('prompt'),
  closeup,
  params: { dials: 4 },
  maxAttempts,
  giveUp: false,
  solution: [1, 1, 1, 1],
  hints: [txt('hint')],
});

/** hall (an exit to study, a medal with its prop, a key, a box locked by the medal and the gate puzzle); study runs an event. */
function manorWorld(extraHall: Json[] = []): WorldPublic {
  const raw = {
    format: 1,
    items: { medal: { name: txt('Медаль'), desc: txt('d'), glyph: 'sun' }, key: { name: txt('Ключ'), desc: txt('d'), glyph: 'key' } },
    docs: {},
    puzzles: { drawer: code('drawer_close', 2), gate: code(null, null) },
    sections: {
      manor: {
        start: 'hall',
        bgm: null,
        rooms: {
          hall: { bg: 'hall', title: txt('Hall'), onEnter: [], hotspots: [exit('to_study', 'study'), take('medal', 'medal', 'medal'), take('key', 'key', null), box('box', lockOf(['medal'], 'gate')), ...extraHall] },
          study: { bg: 'study', title: txt('Study'), onEnter: [{ story: 'study_event' }], hotspots: [exit('to_hall', 'hall'), look('desk')] },
        },
      },
    },
  };
  const r = decodeWorldSource(raw);
  if (!r.ok) {
    throw new Error(`invariant: the fixture world decodes: ${JSON.stringify(r.error)}`);
  }
  return { ...toPublic(r.value), mods: r.value.mods, version: '1111111111111111' };
}

/**
 * The cue fixture (engine plan GM3s): the hall holds one hotspot per effect the yields map to a cue (a look, a take with
 * a prop, a document, a lock, the exits) and an exit out of the section; the cellar's onEnter gives a coin; the
 * study's runs an event knot. `extra` adds puzzles that no hotspot opens (a yield opens them); `o` is the decoder's
 * (a fixture puzzle type passes its registry, N6).
 */
function cueWorld(extra: Json = {}, o: DecodeOptions = {}): WorldPublic {
  const raw = {
    format: 1,
    items: {
      medal: { name: txt('Медаль'), desc: txt('d'), glyph: 'sun' },
      key: { name: txt('Ключ'), desc: txt('d'), glyph: 'key' },
      coin: { name: txt('Монета'), desc: txt('d'), glyph: 'sun' },
    },
    docs: { letter: { title: txt('Письмо'), body: [txt('текст')] } },
    puzzles: { gate: code(null, null), drawer: code('drawer_close', 2), ...extra },
    sections: {
      manor: {
        start: 'hall',
        bgm: null,
        rooms: {
          hall: {
            bg: 'hall',
            title: txt('Hall'),
            onEnter: [],
            hotspots: [
              exit('to_cellar', 'cellar'),
              exit('to_study', 'study'),
              take('medal', 'medal', 'medal'),
              take('key', 'key', null),
              { id: 'letter', kind: 'take', rect: RECT, label: txt('letter'), gives: { doc: 'letter' }, prop: null, then: [] },
              box('box', lockOf(['medal'], 'gate')),
              look('desk'),
              box('chest', lockOf([], 'drawer')),
              { id: 'out', kind: 'exit', rect: RECT, label: txt('out'), to: { story: 'after' }, lock: null, sfx: null },
            ],
          },
          cellar: { bg: 'cellar', title: txt('Cellar'), onEnter: [{ give: 'coin' }], hotspots: [exit('to_hall', 'hall')] },
          study: { bg: 'study', title: txt('Study'), onEnter: [{ story: 'study_event' }], hotspots: [exit('to_hall', 'hall')] },
        },
      },
    },
  };
  const r = decodeWorldSource(raw, o);
  if (!r.ok) {
    throw new Error(`invariant: the cue fixture world decodes: ${JSON.stringify(r.error)}`);
  }
  return { ...toPublic(r.value), mods: r.value.mods, version: '2222222222222222' };
}

const VARS = ['g_x', 'pz_drawer', 'pz_drawer_hints', 'pz_gate', 'pz_gate_hints', 'it_medal', 'it_key'];

function image(name: string): AssetEntry {
  const ref = (ext: string) => ({ url: `/assets/${name}.${ext}`, bytes: 1000 });
  return { kind: 'image', w: 1080, h: 2048, decodedBytes: 8_847_360, avif: ref('avif'), webp: ref('webp') };
}

function manorChapter(world: WorldPublic = manorWorld()): LoadedChapter {
  const meta = decodeChapterMeta({
    chapterId: 'ch1',
    storyVersion: '0111111111111111',
    firstKnot: 'start',
    globals: ['g_x'],
    vars: VARS,
    knots: Object.fromEntries(['start', 'after', 'study_event'].map((k) => [k, { assets: [], next: [], ending: false }])),
    endings: {},
  });
  if (!meta.ok) {
    throw new Error(`invariant: the fixture meta decodes: ${JSON.stringify(meta.error)}`);
  }
  const ids = ['bg/hall', 'bg/study', 'bg/cellar', 'prop/medal', 'cg/drawer_close'];
  const assets: AssetManifest = { chapterId: 'ch1' as ChapterId, assets: Object.fromEntries(ids.map((id) => [id, image(id)])) as Record<AssetId, AssetEntry> };
  return { id: 'ch1' as ChapterId, story: {}, meta: meta.value, assets, en: null, world };
}

const MANOR = 'manor' as SectionId;
const DRAWER = 'drawer' as PuzzleLocalId;
const AFTER = 'after' as KnotName;
const key = (k: string): HotspotKey => k as HotspotKey;

// ---------------------------------------------------------------------------------------------------------------
// The fake GameSession

/** Stand-ins: the unit never renders a component. */
const LAYER = (() => ({})) as unknown as Component<ExploreLayerProps>;
const HOST = (() => ({})) as unknown as Component<PuzzleHostProps>;
const TYPE_UI = (() => ({})) as unknown as Component<PuzzleUiProps>;
const STAGE = (() => ({})) as unknown as Component<CueStageProps>;

let observers = 0;
let disconnected = 0;
beforeEach(() => {
  observers = 0;
  disconnected = 0;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor() {
        observers += 1;
      }
      observe(): void {}
      disconnect(): void {
        disconnected += 1;
      }
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

class FakeClock implements Clock {
  #now = 0;
  #next = 1;
  readonly #timers = new Map<number, { at: number; fn: () => void; ms: number }>();
  now(): number {
    return this.#now;
  }
  setTimeout(fn: () => void, ms: number): number {
    const id = this.#next++;
    this.#timers.set(id, { at: this.#now + ms, fn, ms });
    return id;
  }
  /**
   * The timers set with delay `ms` that have neither run nor been cleared (D8, A16): a pin counts only the timers it
   * means, by their delay, never the debounce's or a toast's.
   */
  pending(ms: number): number {
    return [...this.#timers.values()].filter((t) => t.ms === ms).length;
  }
  clearTimeout(id: number): void {
    this.#timers.delete(id);
  }
  /** Runs every timer that falls due within `ms`, in time order (one a callback sets included), then moves the clock. */
  advance(ms: number): void {
    const end = this.#now + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void; ms: number }] | undefined;
      for (const e of this.#timers) {
        if (e[1].at <= end && (next === undefined || e[1].at < next[1].at)) {
          next = e;
        }
      }
      if (next === undefined) {
        break;
      }
      this.#timers.delete(next[0]);
      this.#now = next[1].at;
      next[1].fn();
    }
    this.#now = end;
  }
}

type Rig = ReturnType<typeof rig>;

type RigOptions = {
  create?: ExploreChunk['create'];
  attempts?: Array<Result<AttemptResponse, ApiError>>;
  /** `getPuzzle`'s answer; none = a network error. */
  status?: PuzzleStatus;
  /** `getPuzzle` answers only after it (a status request in flight). */
  statusGate?: Promise<void>;
  /** The hint spend; none = no port. */
  hints?: HintPort;
  /** The chapter's world; the manor by default. */
  world?: WorldPublic;
  /** The explore loader settles only after it. */
  exploreGate?: Promise<void>;
  /** Each batch starts only when the test releases it (`release`): its loads are slow. */
  late?: boolean;
  /** Every attempt's answer waits for it (an attempt in flight). */
  attemptGate?: Promise<void>;
  /** Loaders in place of the counting ones (a deferred or failing chunk). */
  loaders?: Partial<LazyChunks>;
  /** The puzzle type registry the sessions take (`h.puzzleTypes`); none = `PUZZLE_TYPES`. */
  puzzleTypes?: PuzzleTypes;
  /** The host's intents wait for the batch in flight, as the real `tap` and `queue` do. */
  intents?: 'serial';
  /** A batch that adds an image starts only when the test releases it; a batch that adds none starts at once. */
  holdLoads?: boolean;
};

/** The views as they stood when a cue reached the bus. */
type ViewsAt = { readonly frame: PuzzleFrameView | null; readonly host: Component<PuzzleHostProps> | null; readonly ladder: HintLadderUiView | null };

/** A scene's counters with every field idle but the two the batch hold reads. */
function sceneStats(s: { stale: number; reviving: boolean }): SceneStats {
  return {
    liveTextures: 0,
    liveBytes: 0,
    pendingLoads: 0,
    activeTimelines: 0,
    overCap: 0,
    rebuilds: 0,
    gen: 1,
    openBitmaps: 0,
    stale: s.stale,
    staleFrames: 0,
    reviveFailed: 0,
    reviving: s.reviving,
    visibleReviveMs: null,
  };
}

function rig(o: RigOptions = {}) {
  const clock = new FakeClock();
  const vm = createViewModel({ timers: clock, lang: 'ru' });
  let y: Yields | null = null;
  const screens = createScreens({
    back: { setVisible() {}, onPress: () => () => {} },
    onView: (v) => {
      vm.screens = v;
      y?.screensChanged(v);
    },
  });
  screens.setRoot({ kind: 'game' });
  const explore = createExploreView();
  const puzzle = createPuzzleView();
  const log: string[] = [];
  /** Every visual batch the yields apply, whole and in order. */
  const batches: VisualCommand[][] = [];
  const events: StatEvent[] = [];
  const haptics: string[] = [];
  const holders = new Map<string, Set<string>>();
  let stage: StagingSnapshot = { bg: null, cg: null, chars: [], bgm: null, props: [] };
  const calls = { explore: 0, host: 0, ui: 0, attempts: 0, stage: 0, status: 0 };
  /** Every answer an attempt posted, in order (N5). */
  const posted: number[][] = [];
  /** Every values request the store issued, oldest first; each lands when the test answers it. */
  const values: Array<{ readonly chapter: ChapterId; readonly answer: (r: Result<ValuesResponse, ApiError>) => void }> = [];
  /** Every restart the store posted, oldest first; each lands when the test answers it. */
  const restarts: Array<{ readonly id: string; readonly from: number; readonly answer: (r: Result<PlayerValue, ApiError>) => void }> = [];
  /** Every cue the session's bus carries, through the scene role's subscription. */
  const cues: CueEvent[] = [];
  /** The puzzle views at each of those cues. */
  const views: ViewsAt[] = [];
  let sceneCalls = 0;
  /** The puzzle frame's type UI at each call of the stage loader. */
  const frameUi: unknown[] = [];
  /** The scene's revive state, which the batch hold reads. */
  const revive = { stale: 0, reviving: false };
  /** The starts of the late batches, oldest first. */
  const starts: Array<() => void> = [];
  /** Every batch that started, in apply order (`batches` keeps the order they were called in). */
  const applied: Array<{ readonly visual: readonly VisualCommand[]; readonly audio: readonly AudioCommand[]; readonly started: string }> = [];
  /** The batch in flight, which a serial intent waits for. */
  let inflight: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = inflight.then(fn);
    inflight = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const answers = [...(o.attempts ?? [])];
  const ch = manorChapter(o.world);
  const chunks: LazyChunks = {
    explore: async () => {
      calls.explore += 1;
      await o.exploreGate;
      return { ok: true, value: { create: o.create ?? createExploreController, layer: LAYER } };
    },
    puzzleHost: async () => {
      calls.host += 1;
      return { ok: true, value: HOST };
    },
    puzzleUi: async () => {
      calls.ui += 1;
      return { ok: true, value: TYPE_UI };
    },
    cueStage: async () => {
      calls.stage += 1;
      log.push('stage');
      frameUi.push(puzzle.frame?.ui ?? null);
      return { ok: true, value: STAGE };
    },
    ...o.loaders,
  };
  const host: YieldsHost = {
    vm,
    screens,
    tg: { haptic: { impact: () => {}, selection: () => {}, notify: (t) => haptics.push(`notify:${t}`) } },
    api: {
      getPuzzle: async () => {
        calls.status += 1;
        await o.statusGate;
        return o.status === undefined ? { ok: false, error: { kind: 'network', detail: 'none' } } : { ok: true, value: o.status };
      },
      postAttempt: async (_id, answer) => {
        calls.attempts += 1;
        posted.push([...answer]);
        await o.attemptGate;
        return answers.shift() ?? { ok: true, value: { correct: false, solved: false, attemptsLeft: null, spent: false } };
      },
      getValues: (chapter) => new Promise((resolve) => values.push({ chapter, answer: resolve })),
      restartPuzzle: (id, from) => new Promise((resolve) => restarts.push({ id, from, answer: resolve })),
    },
    scene: {
      preload: (tag, ids) => {
        log.push(`preload:${tag}`);
        holders.set(tag, new Set(ids));
      },
      releasePreload: (tag) => {
        log.push(`release:${tag}`);
        for (const t of [...holders.keys()]) {
          if (tag.endsWith(':') ? t.startsWith(tag) : t === tag) {
            holders.delete(t);
          }
        }
      },
      snapshot: () => stage,
      stats: () => sceneStats(revive),
    },
    explore,
    puzzle,
    reporter: { record: (e) => events.push(e) },
    clock,
    chunks,
    hints: () => o.hints ?? null,
    puzzleTypes: o.puzzleTypes,
    // A stand-in: the controller reads only the two sizes of its box.
    // D-P (GM3p): the frame's points move from the frame root's px to the host's by their rects' offset.
    stageHost: () =>
      ({
        clientWidth: 360,
        clientHeight: 640,
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 360, bottom: 640, width: 360, height: 640, x: 0, y: 0 }),
      }) as unknown as HTMLElement,
    chapter: () => ch,
    runner: () => ({
      enter: (knot, projection) => {
        log.push(`enter:${knot}`);
        entered.push({ knot, projection });
        return { ok: true, value: undefined };
      },
    }),
    text: (w) => w.ru,
    apply: (visual: readonly VisualCommand[], audio: readonly AudioCommand[], started?: () => void) => {
      log.push(`apply:${visual.map((c) => c.kind).join(',')}|${audio.map((c) => c.kind).join(',')}`);
      batches.push([...visual]);
      for (const c of visual) {
        if (c.kind === 'bg') {
          stage = { ...stage, bg: c.bg, props: [] };
        } else if (c.kind === 'props') {
          stage = { ...stage, props: [...c.props] };
        } else if (c.kind === 'cg') {
          stage = { ...stage, cg: c.cg };
        }
      }
      const hold = o.holdLoads === true ? imageIds(visual).length > 0 : o.late === true;
      const run = (async (): Promise<void> => {
        if (hold) {
          await new Promise<void>((resolve) => starts.push(resolve));
        }
        applied.push({ visual: [...visual], audio: [...audio], started: typeof started });
        started?.();
      })();
      inflight = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    bgm: () => null,
    continueStory: async () => {
      log.push('continue');
    },
    storyError: (e) => log.push(`storyError:${e.kind}`),
    autosave: () => log.push('autosave'),
    notice: () => log.push('notice'),
    tap: (fn) => (o.intents === 'serial' ? serial(fn) : fn()),
    queue: (fn) => (o.intents === 'serial' ? serial(fn) : fn()),
    sceneCues: (subscribe) => {
      sceneCalls += 1;
      subscribe('scene', (e) => {
        cues.push(e);
        views.push({ frame: puzzle.frame, host: puzzle.host, ladder: puzzle.ladder });
      });
    },
  };
  const yields = createYields(host);
  y = yields;
  const entered: Array<{ knot: string; projection: Readonly<Record<string, unknown>> }> = [];
  return {
    yields,
    host,
    vm,
    screens,
    explore,
    puzzle,
    log,
    batches,
    applied,
    events,
    haptics,
    holders,
    calls,
    posted,
    values,
    restarts,
    entered,
    cues,
    views,
    clock,
    frameUi,
    sceneCalls: () => sceneCalls,
    revive,
    /** Starts the oldest late batch. */
    release: (): void => starts.shift()?.(),
    stage: () => stage,
  };
}

/**
 * How many microtask turns `settle()` lets the queued callbacks take on each side of the chunk import. A fixed count is
 * all this helper can wait on, and 30 turns was not always enough for the chunk to land and the yield to run (a loaded
 * machine reorders the module load against the queue): `yields: every unheld request of the views holds no motion` then
 * saw no hold at all - 1 run in 60 here, 1 in 15 on the trunk (RULING 150 (e)).
 */
const SETTLE_TURNS = 300;

/** Lets the promise callbacks queued so far run, the facade's chunk import (lever Y) with them. */
async function settle(): Promise<void> {
  for (let i = 0; i < SETTLE_TURNS; i += 1) {
    await Promise.resolve();
  }
  await import('./yield-runtime.ts'); // a facade request in flight lands with this one; its queue drains below
  for (let i = 0; i < SETTLE_TURNS; i += 1) {
    await Promise.resolve();
  }
}

/** The facade's chunk import has landed and its queue has drained. */
async function runtimeLive(): Promise<void> {
  await import('./yield-runtime.ts');
  await settle();
}

/** The rooms of the manor section, entered from its yield. */
async function inHall(r: Rig): Promise<void> {
  await r.yields.onYield({ kind: 'explore', section: MANOR });
  expect(r.explore.layer).not.toBeNull();
}

const roomOf = (r: Rig): string | null => r.yields.world().room;

// ---------------------------------------------------------------------------------------------------------------
// Linear puzzles (F6, X8, D18)

test('yields: puzzle end projects then enters', async () => {
  const r = rig({ attempts: [{ ok: true, value: { correct: true, solved: true, attemptsLeft: null, spent: false } }] });
  await r.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  expect(r.puzzle.frame?.mode).toBe('linear');
  r.yields.host.ontry();
  await settle();
  // F6 step 6: the outcome reaches the world, then the projection, then the knot, then the story goes on.
  expect(r.entered).toEqual([{ knot: 'after', projection: expect.objectContaining({ pz_drawer: 1, pz_gate: 0 }) }]);
  expect(r.log.slice(r.log.indexOf('enter:after'))).toEqual(['enter:after', 'continue']);
  expect(r.events).toEqual([{ kind: 'puzzle_ended', chapterId: 'ch1', storyVersion: '0111111111111111', puzzle: 'drawer', outcome: 'solved' }]);
  expect(r.puzzle.frame).toBeNull();
  r.yields.dispose();
});

test('yields: puzzle end clears the close-up', async () => {
  const r = rig({ attempts: [{ ok: true, value: { correct: true, solved: true, attemptsLeft: null, spent: false } }] });
  await r.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  expect(r.stage().cg).toBe('drawer_close');
  r.yields.host.ontry();
  await settle();
  expect(r.stage().cg).toBeNull();
  expect(r.log.filter((l) => l.startsWith('apply:cg'))).toEqual(['apply:cg|', 'apply:cg|']);
  r.yields.dispose();
});

test('yields: leaving a room for a linear puzzle preserves attempts, hints and the solved continuation', async () => {
  const world = manorWorld([{ id: 'out', kind: 'exit', rect: RECT, label: txt('out'), to: { story: 'start' }, lock: null, sfx: null }]);
  const r = rig({
    world,
    attempts: [
      { ok: true, value: { correct: false, solved: false, attemptsLeft: 1, spent: false } },
      { ok: true, value: { correct: true, solved: true, attemptsLeft: 1, spent: false } },
    ],
    status: { puzzleId: 'ch1.drawer', solved: false, hints: [{ tier: 1, unlocked: false, text: null }], valueRun: null },
    hints: {
      balance: () => 1,
      tierCost: () => 1,
      use: async () => ({ ok: true, value: { text: 'hint', balance: 0 } }),
      getMore: () => {},
    },
  });
  await inHall(r);
  r.yields.layer.ontap(key('hall.out'));
  await settle();
  expect(r.yields.world().section).toBeNull();
  expect(r.entered.at(-1)?.knot).toBe('start');
  await r.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  r.yields.host.ontry();
  await settle();
  expect(r.yields.world().puzzles[DRAWER]?.attempts).toBe(1);
  r.yields.host.onhint();
  await settle();
  r.yields.host.onusehint(1);
  await settle();
  expect(r.yields.world().puzzles[DRAWER]?.hintsOpened).toBe(1);
  r.yields.host.ontry();
  await settle();
  expect(r.yields.world().puzzles[DRAWER]).toEqual({ outcome: 'solved', attempts: 1, hintsOpened: 1 });
  expect(r.entered.at(-1)).toEqual({ knot: AFTER, projection: expect.objectContaining({ pz_drawer: 1, pz_drawer_hints: 1 }) });
  r.yields.dispose();
});

test('yields: a run at max attempts ends failed without a session', async () => {
  const r = rig();
  const spent: WorldState = { ...EMPTY_WORLD_STATE, puzzles: { [DRAWER]: { outcome: null, attempts: 2, hintsOpened: 0 } } };
  r.yields.restore(spent, null, null);
  await r.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  // D18: no session, no frame, no attempt; the run ends failed and the story goes on with pz_drawer = 2.
  expect([r.puzzle.frame, r.calls.host, r.calls.attempts]).toEqual([null, 0, 0]);
  expect(r.events.map((e) => (e.kind === 'puzzle_ended' ? e.outcome : e.kind))).toEqual(['failed']);
  expect(r.entered).toEqual([{ knot: 'after', projection: expect.objectContaining({ pz_drawer: 2 }) }]);
  r.yields.dispose();
});

test('yields: a linear wrong answer counts in the world', async () => {
  const r = rig();
  await r.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  r.yields.host.ontry();
  await settle();
  // The rig's default answer is wrong: the run stays open, and its count is the one a reload's D18 limit reads.
  expect(r.calls.attempts).toBe(1);
  expect(r.yields.world().puzzles[DRAWER]).toEqual({ outcome: null, attempts: 1, hintsOpened: 0 });
  r.yields.dispose();
});

test('yields: a linear hint use counts in the world', async () => {
  const used: number[] = [];
  const port: HintPort = {
    balance: () => 3,
    tierCost: () => 1,
    use: async (_puzzle, tier) => {
      used.push(tier);
      return { ok: true, value: { text: 'hint', balance: 2 } };
    },
    getMore: () => {},
  };
  const r = rig({ status: { puzzleId: 'ch1.drawer', solved: false, hints: [{ tier: 1, unlocked: false, text: null }], valueRun: null }, hints: port });
  await r.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  r.yields.host.onhint();
  await settle();
  r.yields.host.onusehint(1);
  await settle();
  // The spend went through, and the tier counts in the world (pz_drawer_hints projects it).
  expect(used).toEqual([1]);
  expect(r.yields.world().puzzles[DRAWER]).toEqual({ outcome: null, attempts: 0, hintsOpened: 1 });
  r.yields.dispose();
});

// ---------------------------------------------------------------------------------------------------------------
// Exploration (F7, X12, X13, D20, K47-K51)

test('yields: event return restores the room', async () => {
  const r = rig();
  await inHall(r);
  expect(r.stage().bg).toBe('hall');
  expect(r.stage().props.map((p) => p.prop)).toEqual(['medal']);
  // K51: a take is a success haptic and an item that does not fit the box's slot an error haptic, both the cue stage's
  // on top of their cues' motions ("stage: a haptic plays only on top of a motion"): yields plays none of its own.
  r.yields.layer.ontap(key('hall.key'));
  await settle();
  r.yields.layer.ontap(key('hall.box'));
  await settle();
  expect(r.explore.panel).toEqual({ kind: 'lock' });
  r.yields.layer.oninsert(key('hall.box'), 'key' as ItemId);
  await settle();
  expect(r.haptics).toEqual([]);
  r.screens.back(); // the lock panel closes with Back
  expect(r.explore.panel).toBeNull();
  // Into the study: its onEnter runs an event knot; the rooms hide for it.
  r.yields.layer.ontap(key('hall.to_study'));
  await settle();
  expect(r.entered.map((e) => e.knot)).toEqual(['study_event']);
  expect(r.explore.layer).toBeNull();
  const mark = r.log.length;
  // The event knot's own explore yield: the room returns, the root-back with it, then the neighbours (K47).
  await r.yields.onYield({ kind: 'explore', section: MANOR });
  expect(roomOf(r)).toBe('study');
  expect(r.explore.layer).not.toBeNull();
  expect(r.vm.screens.backVisible).toBe(true);
  const since = r.log.slice(mark);
  expect(since.indexOf('preload:room:study')).toBeGreaterThan(since.findIndex((l) => l.startsWith('apply:')));
  r.yields.dispose();
});

test('yields: a take removes its prop from the stage', async () => {
  const r = rig();
  await inHall(r);
  expect(r.stage().props.map((p) => p.prop)).toEqual(['medal']);
  const mark = r.batches.length;
  r.yields.layer.ontap(key('hall.medal'));
  await settle();
  // B-001: the taken medal leaves the room on screen at once, faded over the bg already shown (Q53), not at re-entry.
  expect(r.stage().props).toEqual([]);
  expect(r.batches.slice(mark)).toEqual([[{ kind: 'bg', bg: 'hall', t: 'crossfade', ms: TAKE_FADE_MS }, { kind: 'props', props: [] }]]);
  // A take without a prop changes no picture: no batch.
  r.yields.layer.ontap(key('hall.key'));
  await settle();
  expect(r.batches.length - mark).toBe(1);
  expect(r.yields.world().taken).toEqual(['hall.medal', 'hall.key']);
  r.yields.dispose();
});

test("yields: a room batch's props carry their anchor key", async () => {
  const r = rig();
  await inHall(r);
  // Engine plan §5.2 / R-A4: a prop's anchor is its hotspot key, `<room>.<hotspot>`, so the saved stage keeps it.
  const medal = [{ prop: 'medal', rect: [100, 200, 200, 200], at: 'hall.medal' }];
  expect(r.stage().props).toEqual(medal);
  expect(r.batches.flat().filter((c) => c.kind === 'props')).toEqual([{ kind: 'props', props: medal }]);
  r.yields.dispose();
});

/** hall and den over one background, each with the medal's prop at the same rect on its own hotspot. */
function twinWorld(): WorldPublic {
  const raw = {
    format: 1,
    items: { medal: { name: txt('Медаль'), desc: txt('d'), glyph: 'sun' }, coin: { name: txt('Монета'), desc: txt('d'), glyph: 'sun' } },
    docs: {},
    puzzles: {},
    sections: {
      manor: {
        start: 'hall',
        bgm: null,
        rooms: {
          hall: { bg: 'hall', title: txt('Hall'), onEnter: [], hotspots: [exit('to_den', 'den'), take('medal', 'medal', 'medal')] },
          den: { bg: 'hall', title: txt('Den'), onEnter: [], hotspots: [exit('to_hall', 'hall'), take('twin', 'coin', 'medal')] },
        },
      },
    },
  };
  const r = decodeWorldSource(raw);
  if (!r.ok) {
    throw new Error(`invariant: the fixture world decodes: ${JSON.stringify(r.error)}`);
  }
  return { ...toPublic(r.value), mods: r.value.mods, version: '3333333333333333' };
}

test('yields: a room batch redraws props whose anchor changed', async () => {
  const r = rig({ world: twinWorld() });
  await inHall(r);
  expect(r.stage().props).toEqual([{ prop: 'medal', rect: RECT, at: 'hall.medal' }]);
  const mark = r.batches.length;
  r.yields.layer.ontap(key('hall.to_den'));
  await settle();
  // The same prop at the same rect over the same background, on another hotspot: the batch redraws it there.
  const den = [{ prop: 'medal', rect: RECT, at: 'den.twin' }];
  expect([roomOf(r), r.stage().props]).toEqual(['den', den]);
  expect(r.batches.slice(mark).flat().filter((c) => c.kind === 'props')).toEqual([{ kind: 'props', props: den }]);
  r.yields.dispose();
});

test('yields: an at-less stage prop equals its anchored placement', async () => {
  const r = rig({ world: twinWorld() });
  await inHall(r);
  // A format-1 save's stage: the same prop and rect with no anchor (`PropPlacementV1`).
  await r.host.apply([{ kind: 'props', props: [{ prop: 'medal' as PropId, rect: [100, 200, 200, 200] as const }] }], []); // RECT, at no anchor
  const mark = r.batches.length;
  r.yields.layer.ontap(key('hall.to_den'));
  await settle();
  // The den's anchored placement is that picture: the room batch draws no props.
  expect(roomOf(r)).toBe('den');
  expect(r.batches.slice(mark).flat().filter((c) => c.kind === 'props')).toEqual([]);
  r.yields.dispose();
});

test('yields: back during an event knot does not move rooms', async () => {
  const r = rig();
  await inHall(r);
  r.yields.layer.ontap(key('hall.to_study'));
  await settle();
  // The event knot runs: the root-back is cleared, and a press moves nothing.
  expect(r.vm.screens.backVisible).toBe(false);
  const mark = r.log.length;
  r.screens.back();
  await settle();
  expect(roomOf(r)).toBe('study');
  expect(r.log.slice(mark).filter((l) => l.startsWith('apply:'))).toEqual([]);
  r.yields.dispose();
});

test('yields: the root-back returns after a notice', async () => {
  const r = rig();
  await inHall(r);
  r.yields.layer.ontap(key('hall.to_study'));
  await settle();
  await r.yields.onYield({ kind: 'explore', section: MANOR }); // the event returned: a path of one room
  expect(r.vm.screens.backVisible).toBe(true);
  r.screens.setRoot({ kind: 'notice' });
  r.screens.setRoot({ kind: 'game' }); // setRoot clears the root-back (screens.ts)
  expect(r.vm.screens.backVisible).toBe(false);
  r.yields.rootShown();
  expect(r.vm.screens.backVisible).toBe(true);
  r.screens.back(); // and it walks the path
  await settle();
  expect(roomOf(r)).toBe('hall');
  r.yields.dispose();
});

test('yields: lazy chunks are prefetched after the first line', async () => {
  // Lever Y: the facade requests its own chunk at `lineShown` and replays the body's prefetch once it lands, so the
  // families are warmed one import later than before - never before the runtime, and still once per chapter.
  const r = rig();
  expect([r.calls.explore, r.calls.host]).toEqual([0, 0]);
  r.yields.lineShown();
  await settle();
  expect([r.calls.explore, r.calls.host]).toEqual([1, 1]);
  r.yields.lineShown(); // once per chapter
  await settle();
  expect([r.calls.explore, r.calls.host]).toEqual([1, 1]);
  r.yields.dispose();
});

// ---------------------------------------------------------------------------------------------------------------
// W2 (b): the area-reset toast (PP:5301-5302, X9)

const AREA_RESET = 'Этот раздел начался заново';
const resetShown = (r: Rig): boolean => r.vm.toasts.some((e) => e.kind === 'note' && e.message === AREA_RESET);

test('yields: a resume reset shows the area reset toast', () => {
  const r = rig();
  r.yields.restore(EMPTY_WORLD_STATE, null, null);
  expect(resetShown(r)).toBe(false);
  r.yields.restore(EMPTY_WORLD_STATE, MANOR, null);
  expect(resetShown(r)).toBe(true);
  r.yields.dispose();
});

test('yields: a controller reset effect shows the area reset toast', async () => {
  // admitSection restarting an unproved section is the controller's (controller.test.ts); here it says so.
  const create: ExploreChunk['create'] = (deps) => {
    const real: ExploreController = createExploreController(deps);
    return {
      ...real,
      enter: (section, state) => {
        real.enter(section, state);
        emit({ kind: 'reset', section });
      },
      onEffect: (fn) => {
        listeners.push(fn);
        return real.onEffect(fn);
      },
    };
  };
  const listeners: Array<Parameters<ExploreController['onEffect']>[0]> = [];
  const emit: Parameters<ExploreController['onEffect']>[0] = (e) => {
    for (const fn of listeners) {
      fn(e);
    }
  };
  const r = rig({ create });
  await inHall(r);
  expect(resetShown(r)).toBe(true);
  r.yields.dispose();
  expect([observers, disconnected]).toEqual([1, 1]);
});

// ---------------------------------------------------------------------------------------------------------------
// The cue channel (engine plan §8.1, GM3s): the session's bus, the effects mapped to cues, the stage's slot

/** The world, module and panel cues the bus carried (the waits and moves have their own tests), with their boxes. */
const worldCues = (r: Rig): Array<Pick<CueEvent, 'cue' | 'box'>> =>
  r.cues
    .filter((e) => e.cue.kind === 'fact' || e.cue.kind === 'module' || (e.cue.kind === 'ui-state' && e.cue.name === 'panel-open'))
    .map((e) => ({ cue: e.cue, box: e.box }));

/** The stage box of a hotspot's button now (the controller's cover-mapped box). */
const boxOf = (r: Rig, k: string): CueEvent['box'] => r.explore.hotspots.find((h) => h.key === k)?.css ?? null;

const tapCause = (at: string): Record<string, unknown> => ({ verb: 'tap', at, item: null, via: null });

test("yields: today's effects reach the cue bus", async () => {
  const r = rig({ world: cueWorld() });
  await inHall(r);
  const step = async (run: () => void): Promise<Array<Pick<CueEvent, 'cue' | 'box'>>> => {
    const mark = worldCues(r).length;
    run();
    await settle();
    return worldCues(r).slice(mark);
  };
  const fact = (kind: string, id: string, at: string, via: string | null = null): Record<string, unknown> => ({
    kind: 'fact',
    fact: { kind, id },
    change: 'added',
    cause: { ...tapCause(at), via },
  });
  // A look is core's `look` at its hotspot, then the writer's `examined`, on its box.
  const desk = boxOf(r, 'hall.desk');
  expect(await step(() => r.yields.layer.ontap(key('hall.desk')))).toEqual([
    { cue: { kind: 'module', module: 'core', name: 'look', at: 'hall.desk', item: null }, box: desk },
    { cue: fact('examined', 'hall.desk', 'hall.desk'), box: desk },
  ]);
  // A take: the item is held and the hotspot taken, by a tap at its hotspot; a document gift likewise.
  const medal = boxOf(r, 'hall.medal');
  expect(await step(() => r.yields.layer.ontap(key('hall.medal')))).toEqual([
    { cue: fact('held', 'medal', 'hall.medal'), box: medal },
    { cue: fact('taken', 'hall.medal', 'hall.medal'), box: medal },
  ]);
  const letter = boxOf(r, 'hall.letter');
  expect(await step(() => r.yields.layer.ontap(key('hall.letter')))).toEqual([
    { cue: fact('doc', 'letter', 'hall.letter'), box: letter },
    { cue: fact('taken', 'hall.letter', 'hall.letter'), box: letter },
  ]);
  // A tap on a locked hotspot opens its panel: the panel's own cue, at the write that opens it.
  expect(await step(() => r.yields.layer.ontap(key('hall.box')))).toEqual([
    { cue: { kind: 'ui-state', name: 'panel-open', panel: 'lock', item: null }, box: null },
  ]);
  // An item that does not fit: core's `refused` at the lock, with the item.
  const lock = boxOf(r, 'hall.box');
  r.yields.layer.ontap(key('hall.key'));
  await settle();
  expect(await step(() => r.yields.layer.oninsert(key('hall.box'), 'key' as ItemId))).toEqual([
    { cue: { kind: 'module', module: 'core', name: 'refused', at: 'hall.box', item: 'key' }, box: lock },
  ]);
  r.screens.back();
  // A room whose onEnter runs an event knot: the visit, then its trigger and the story fact (`via` the trigger), by the
  // tap on the exit.
  const door = boxOf(r, 'hall.to_study');
  expect(await step(() => r.yields.layer.ontap(key('hall.to_study')))).toEqual([
    { cue: fact('visited', 'study', 'hall.to_study'), box: door },
    { cue: fact('fired', 'enter:study', 'hall.to_study', 'enter:study'), box: door },
    { cue: fact('story', 'study_event', 'hall.to_study', 'enter:study'), box: door },
  ]);
  r.yields.dispose();

  // A section that restarted (admitSection's `reset`, never emitted by reduce): core's `reset`, over the stage.
  const create: ExploreChunk['create'] = (deps) => {
    const real = createExploreController(deps);
    let emit: Parameters<ExploreController['onEffect']>[0] | null = null;
    return {
      ...real,
      enter: (section, state) => {
        real.enter(section, state);
        emit?.({ kind: 'reset', section });
      },
      onEffect: (fn) => {
        emit = fn;
        return real.onEffect(fn);
      },
    };
  };
  const reset = rig({ create });
  await inHall(reset);
  // The section's entry first: its visit, caused by the entry (no hotspot, no box).
  expect(worldCues(reset)).toEqual([
    { cue: { kind: 'fact', fact: { kind: 'visited', id: 'hall' }, change: 'added', cause: { verb: 'enter', at: null, item: null, via: null } }, box: null },
    { cue: { kind: 'module', module: 'core', name: 'reset', at: null, item: null }, box: null },
  ]);
  reset.yields.dispose();
});

test('yields: the cue stage loads before a section or a puzzle opens', async () => {
  // A section: the stage's chunk is requested with the explore chunk, before the first room batch.
  const r = rig();
  expect(r.vm.cueStage).toBeNull();
  await inHall(r);
  expect(r.calls.stage).toBe(1);
  expect(r.log.indexOf('stage')).toBeLessThan(r.log.findIndex((l) => l.startsWith('apply:')));
  expect(r.vm.cueStage?.component).toBe(STAGE);
  r.yields.dispose();
  // The slot is written when the stage's own chunk settles, not after the explore chunk's: the stage is mounted while
  // the explore import runs, so the import's hold can show (critique W2).
  let open = (): void => {};
  const gated = rig({ exploreGate: new Promise<void>((resolve) => (open = resolve)) });
  const entering = gated.yields.onYield({ kind: 'explore', section: MANOR });
  await settle();
  expect(gated.explore.layer).toBeNull();
  expect(gated.vm.cueStage?.component).toBe(STAGE);
  open();
  await entering;
  expect(gated.explore.layer).not.toBeNull();
  gated.yields.dispose();
  // A puzzle: requested with the host and type chunks, before the frame's type UI is written.
  const p = rig();
  await p.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  expect(p.frameUi).toEqual([null]);
  expect(p.puzzle.frame?.ui).toBe(TYPE_UI);
  expect(p.vm.cueStage?.component).toBe(STAGE);
  p.yields.dispose();
});

test("yields: the scene role gets the session's cue subscription once", async () => {
  const r = rig({ world: cueWorld() });
  // Right after the bus exists: before any step of the session (lever Y: the bus is made when the runtime's chunk
  // lands, so the first trigger's chunk is all it takes).
  r.yields.lineShown();
  await settle();
  expect(r.sceneCalls()).toBe(1);
  await inHall(r);
  r.yields.layer.ontap(key('hall.medal')); // a take: a cue and a batch
  await settle();
  await r.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  expect(r.sceneCalls()).toBe(1);
  // The subscription carries the session's cues: the hall's visit, then the take's held and taken, then the drawer
  // frame's appearance (GM3p: yields' own `panel-open` at the write that shows it).
  expect(worldCues(r).map((e) => e.cue.kind)).toEqual(['fact', 'fact', 'fact', 'ui-state']);
  r.yields.dispose();
});

test('yields: dispose leaves no cue subscriber', async () => {
  // A late effect: the controller's listener called after the session ended.
  const listener: { fn: Parameters<ExploreController['onEffect']>[0] | null } = { fn: null };
  const create: ExploreChunk['create'] = (deps) => {
    const real = createExploreController(deps);
    return {
      ...real,
      onEffect: (fn) => {
        listener.fn = fn;
        return real.onEffect(fn);
      },
    };
  };
  const r = rig({ create });
  await inHall(r);
  // A late look cue (the writer's record; a `look` effect itself plays no cue), at a hotspot of the hall, the room shown
  // (GM8h2 D1: a late cue at another room's hotspot plays nothing).
  const looked: ExploreEffect = { kind: 'cue', cue: coreCue('look', 'hall.box' as HotspotKey, null) };
  // Control: while the session lives, such an effect reaches the scene role.
  const before = r.cues.length;
  listener.fn?.(looked);
  expect(r.cues.length).toBe(before + 1);
  // D1: the explore root's emit is this session's bus, and the session clears its own at dispose.
  const tapped: CueEvent = { cue: { kind: 'ui', control: 'hotspot', item: null, index: null }, box: null, point: null, diff: [], el: null };
  r.explore.oncue?.(tapped);
  expect(r.cues.at(-1)).toBe(tapped);
  r.yields.dispose();
  listener.fn?.(looked);
  expect(r.cues.length).toBe(before + 2);
  expect(r.explore.oncue).toBeUndefined();
});

test('yields: a disposed session clears the cue stage slot', async () => {
  const r = rig();
  await inHall(r);
  const first = r.vm.cueStage;
  expect(first?.component).toBe(STAGE);
  // A second session on the same view model writes its own slot.
  const second = createYields(r.host);
  await second.onYield({ kind: 'explore', section: MANOR });
  const own = r.vm.cueStage;
  expect(own).not.toBeNull();
  expect(own).not.toBe(first);
  // The first session's late dispose leaves the second's slot; the second's own dispose clears it.
  r.yields.dispose();
  expect(r.vm.cueStage).toBe(own);
  second.dispose();
  expect(r.vm.cueStage).toBeNull();
});

test("yields: a module cue's name is one its rules half declares", () => {
  // GM3m review M2: a module cue whose name its rules half lacks has no motion row, and the stage would throw in the
  // bus emit. The yields' one builder takes core's declared names only.
  expect(coreCue('look', key('hall.desk'), null)).toEqual({ kind: 'module', module: 'core', name: 'look', at: 'hall.desk', item: null });
  // @ts-expect-error -- `opened` is no cue of core's rules half (a puzzle key): refused by type.
  expect(coreCue('opened', null, null).name).toBe('opened');
});

// ---------------------------------------------------------------------------------------------------------------
// The batch site and the moves (engine plan §8.1 "The frame's flags and its ends", point 11; rounds 4, 5, 12-14)

/** A cue's key, as the cue stage keys its motion. */
function keyOf(c: Cue): string {
  switch (c.kind) {
    case 'fact':
      return `fact:${c.fact.kind}:${c.change}`;
    case 'move':
      return `move:${c.how}`;
    case 'module':
      return `module:${c.module}:${c.name}`;
    case 'ui':
      return `ui:${c.control}`;
    case 'ui-state':
      return `ui-state:${c.name}`;
    case 'puzzle':
      return `puzzle:${c.name}`;
    default: {
      const never: never = c;
      return never;
    }
  }
}

/** The keys the bus carried from the `from`-th cue on. */
const keysOf = (r: Rig, from = 0): string[] => r.cues.slice(from).map((e) => keyOf(e.cue));

/** The rooms of the cue world, entered with a late batch released. */
async function inLateHall(r: Rig): Promise<void> {
  const entering = r.yields.onYield({ kind: 'explore', section: MANOR });
  await settle();
  r.release();
  await entering;
  expect(r.explore.layer).not.toBeNull();
}

test('yields: a batch that waits on a load emits waiting, then waited', async () => {
  const r = rig({ world: cueWorld(), late: true });
  await inLateHall(r);
  // The take's state batch: the medal's anchor draws nothing after it, so the batch adds no image and holds nothing
  // (engine plan §6.4 round 13, `'no-load'`); a state batch that does hold has its own tests.
  let mark = r.cues.length;
  r.yields.layer.ontap(key('hall.medal'));
  await settle();
  expect(keysOf(r, mark)).toEqual(['fact:held:added', 'fact:taken:added']);
  r.release();
  await settle();
  expect(keysOf(r, mark)).toEqual(['fact:held:added', 'fact:taken:added']);
  // The room batch: at the exit's box (the move cues have their own tests).
  const door = boxOf(r, 'hall.to_cellar');
  mark = r.cues.length;
  r.yields.layer.ontap(key('hall.to_cellar'));
  await settle();
  expect(keysOf(r, mark)).toEqual(['ui-state:waiting']);
  expect(r.cues.at(-1)?.box).toEqual(door);
  r.release();
  await settle();
  expect(keysOf(r, mark).slice(0, 2)).toEqual(['ui-state:waiting', 'ui-state:waited']);
  r.yields.layer.ontap(key('cellar.to_hall'));
  await settle();
  r.release();
  await settle();
  // The close-up in (an exploration puzzle's), then out at its X8 Back (`onEnd`'s closed branch): at the centre.
  mark = r.cues.length;
  r.yields.layer.ontap(key('hall.chest'));
  await settle();
  expect(keysOf(r, mark)).toEqual(['ui-state:waiting']);
  expect(r.cues.at(-1)?.box).toBeNull();
  r.release();
  await settle();
  // GM3p: then the frame's own load hold (its write, its chunk write), its appearance and its type UI.
  expect(keysOf(r, mark)).toEqual(['ui-state:waiting', 'ui-state:waited', 'ui-state:waiting', 'ui-state:waited', 'ui-state:panel-open', 'puzzle:opened']);
  expect(r.puzzle.frame?.mode).toBe('explore');
  mark = r.cues.length;
  r.screens.back();
  await settle();
  // GM3p: the X8 Back hides the frame (its end cue), then the close-up's hold.
  expect(keysOf(r, mark)).toEqual(['puzzle:closed', 'ui-state:waiting']);
  expect(r.cues.at(-1)?.box).toBeNull();
  r.release();
  await settle();
  expect(keysOf(r, mark)).toEqual(['puzzle:closed', 'ui-state:waiting', 'ui-state:waited']);
  expect(r.stage().cg).toBeNull();
  r.yields.dispose();

  // The close-up out at a run's end (`ended`): a linear puzzle solved.
  const p = rig({ late: true, attempts: [{ ok: true, value: { correct: true, solved: true, attemptsLeft: null, spent: false } }] });
  const opening = p.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  await settle();
  p.release();
  await opening;
  mark = p.cues.length;
  p.yields.host.ontry();
  await settle();
  // GM3p: the attempt's check and the frame's end cue come first.
  expect(keysOf(p, mark)).toEqual(['puzzle:checking', 'puzzle:solved', 'ui-state:waiting']);
  expect(p.cues.at(-1)?.box).toBeNull();
  p.release();
  await settle();
  expect(keysOf(p, mark)).toEqual(['puzzle:checking', 'puzzle:solved', 'ui-state:waiting', 'ui-state:waited']);
  expect(p.entered.map((e) => e.knot)).toEqual(['after']);
  p.yields.dispose();

  // `'no-load'`: a batch that adds no image holds nothing, unless a revive runs or a texture is stale (the stage's
  // `ensure` then waits on it): then it holds at the centre.
  const emitted: CueEvent[] = [];
  const revive = { stale: 0, reviving: false };
  const held = heldBy(
    {
      apply: async (_visual, _audio, started) => {
        started?.();
      },
      scene: { preload: () => {}, releasePreload: () => {}, snapshot: () => ({ bg: null, cg: null, chars: [], bgm: null, props: [] }), stats: () => sceneStats(revive) },
    },
    (e) => emitted.push(e),
  );
  const noLoad = async (s: { stale: number; reviving: boolean }): Promise<Array<Pick<CueEvent, 'cue' | 'box'>>> => {
    Object.assign(revive, s);
    emitted.length = 0;
    await held([], [], 'no-load');
    return emitted.map((e) => ({ cue: e.cue, box: e.box }));
  };
  const pair = [
    { cue: { kind: 'ui-state', name: 'waiting', panel: null, item: null }, box: null },
    { cue: { kind: 'ui-state', name: 'waited', panel: null, item: null }, box: null },
  ];
  expect(await noLoad({ stale: 0, reviving: false })).toEqual([]);
  expect(await noLoad({ stale: 0, reviving: true })).toEqual(pair);
  expect(await noLoad({ stale: 1, reviving: false })).toEqual(pair);
  expect(await noLoad({ stale: 0, reviving: false })).toEqual([]);
});

test('yields: a move cue plays when its batch starts', async () => {
  const r = rig({ world: cueWorld(), late: true });
  await inLateHall(r);
  const door = boxOf(r, 'hall.to_cellar');
  let mark = r.cues.length;
  r.yields.layer.ontap(key('hall.to_cellar'));
  await settle();
  // Built at the effect, while the hall is current; nothing of it plays while the batch loads.
  expect(keysOf(r, mark).filter((k) => k.startsWith('move:'))).toEqual([]);
  r.release();
  await settle();
  const move = r.cues.slice(mark).find((e) => e.cue.kind === 'move');
  expect(move).toEqual({ cue: { kind: 'move', from: 'hall', to: 'cellar', via: 'hall.to_cellar', how: 'walk' }, box: door, point: null, diff: [], el: null });
  // Back to the hall, then out of the section: `move:leave` at the exit's box, at once (no batch).
  r.yields.layer.ontap(key('cellar.to_hall'));
  await settle();
  r.release();
  await settle();
  const out = boxOf(r, 'hall.out');
  mark = r.cues.length;
  r.yields.layer.ontap(key('hall.out'));
  await settle();
  expect(r.cues.slice(mark).map((e) => ({ cue: e.cue, box: e.box }))).toEqual([
    { cue: { kind: 'move', from: 'hall', to: null, via: 'hall.out', how: 'leave' }, box: out },
  ]);
  expect(r.explore.layer).toBeNull();
  r.yields.dispose();
});

/** The hall (an exit into the desk, the medal with its prop) and the desk, a zoom view of the hall with no exit back. */
function zoomWorld(): WorldPublic {
  const raw = {
    format: 1,
    items: { medal: { name: txt('Медаль'), desc: txt('d'), glyph: 'sun' } },
    docs: {},
    puzzles: {},
    sections: {
      manor: {
        start: 'hall',
        bgm: null,
        rooms: {
          hall: { bg: 'hall', title: txt('Hall'), onEnter: [], hotspots: [exit('to_desk', 'desk'), take('medal', 'medal', 'medal')] },
          desk: { bg: 'cellar', title: txt('Desk'), onEnter: [], hotspots: [look('blotter')], view: { of: 'hall' } },
        },
      },
    },
  };
  const r = decodeWorldSource(raw);
  if (!r.ok) {
    throw new Error(`invariant: the zoom fixture world decodes: ${JSON.stringify(r.error)}`);
  }
  return { ...toPublic(r.value), mods: r.value.mods, version: '6666666666666666' };
}

test('yields: a zoom move crossfades the bg', async () => {
  const r = rig({ world: zoomWorld() });
  await inHall(r);
  const moves = (from: number): Array<Pick<CueEvent, 'cue' | 'box'>> =>
    r.cues
      .slice(from)
      .filter((e) => e.cue.kind === 'move')
      .map((e) => ({ cue: e.cue, box: e.box }));
  // The zoom-in: the desk crossfades over the hall (engine plan §6.3), its move cue at the exit's box.
  const door = boxOf(r, 'hall.to_desk');
  let at = r.batches.length;
  let mark = r.cues.length;
  r.yields.layer.ontap(key('hall.to_desk'));
  await settle();
  expect(roomOf(r)).toBe('desk');
  expect(r.batches.slice(at)).toEqual([[{ kind: 'bg', bg: 'cellar', t: 'crossfade', ms: VIEW_FADE_MS }, { kind: 'props', props: [] }]]);
  expect(moves(mark)).toEqual([{ cue: { kind: 'move', from: 'hall', to: 'desk', via: 'hall.to_desk', how: 'zoom-in' }, box: door }]);
  // The root back leaves the view by `leave-view`: a zoom-out by no exit, whose cue lands on the hall's exit into the
  // desk (W1, RULINGS 298: the zoom-in's box read backwards).
  expect(r.vm.screens.backVisible).toBe(true);
  at = r.batches.length;
  mark = r.cues.length;
  r.screens.back();
  await settle();
  expect(roomOf(r)).toBe('hall');
  expect(r.batches.slice(at)).toEqual([[{ kind: 'bg', bg: 'hall', t: 'crossfade', ms: VIEW_FADE_MS }, { kind: 'props', props: [{ prop: 'medal', rect: RECT, at: 'hall.medal' }] }]]);
  expect(moves(mark)).toEqual([{ cue: { kind: 'move', from: 'desk', to: 'hall', via: null, how: 'zoom-out' }, box: door }]);
  r.yields.dispose();
});

// ---------------------------------------------------------------------------------------------------------------
// GM4u: the view bar (engine plan §6.3; the leave control, `inView`, the box of a zoom-out by no exit)

const DESK_RECT: Rect = [500, 900, 300, 300];
const SHELF_RECT: Rect = [150, 1300, 250, 250];
const NOOK_RECT: Rect = [600, 400, 200, 200];
const BACK_RECT: Rect = [400, 1500, 300, 200];
const exitAt = (id: string, to: string, rect: Rect): Json => ({ ...exit(id, to), rect });

/**
 * hall <-> study; the study zooms into `desk` (bg cellar) by two exits, and the desk has no exit back (the demo's
 * shape: `leave-view` is its way out); the hall zooms into `nook`, which has an exit back and an onEnter event. Every
 * rect but the plain walk's differs, so each hotspot's drawn box differs. Without `entry` no hall exit enters the
 * nook: a synthetic world for the null box. At runtime a save standing in such a view restarts its section on load
 * (`reconcile` -> `unproved` -> `admitSection` from the start room); the rig's `restore` takes the state directly.
 */
function viewWorld(entry = true): WorldPublic {
  const raw = {
    format: 1,
    items: {},
    docs: {},
    puzzles: {},
    sections: {
      manor: {
        start: 'hall',
        bgm: null,
        rooms: {
          hall: { bg: 'hall', title: txt('Hall'), onEnter: [], hotspots: [exit('to_study', 'study'), ...(entry ? [exitAt('to_nook', 'nook', NOOK_RECT)] : [])] },
          study: {
            bg: 'study',
            title: txt('Study'),
            onEnter: [],
            hotspots: [exit('to_hall', 'hall'), exitAt('to_desk', 'desk', DESK_RECT), exitAt('to_desk_too', 'desk', SHELF_RECT)],
          },
          desk: { bg: 'cellar', title: txt('Desk'), onEnter: [], hotspots: [], view: { of: 'study' } },
          nook: { bg: 'cellar', title: txt('Nook'), onEnter: [{ story: 'study_event' }], hotspots: [exitAt('to_hall', 'hall', BACK_RECT)], view: { of: 'hall' } },
        },
      },
    },
  };
  const r = decodeWorldSource(raw);
  if (!r.ok) {
    throw new Error(`invariant: the view fixture world decodes: ${JSON.stringify(r.error)}`);
  }
  return { ...toPublic(r.value), mods: r.value.mods, version: '7777777777777777' };
}

test('yields: the explore view is in a view exactly while the room is one', async () => {
  const r = rig({ world: viewWorld() });
  await inHall(r);
  expect(r.explore.inView).toBe(false);
  r.yields.layer.ontap(key('hall.to_study'));
  await settle();
  // A walked plain room has a Back target, and is no view.
  expect([roomOf(r), r.vm.screens.backVisible, r.explore.inView]).toEqual(['study', true, false]);
  r.yields.layer.ontap(key('study.to_desk'));
  // The flag is written with the layer, in the batch's synchronous run, before the batch is held (G2).
  expect([roomOf(r), r.explore.layer !== null, r.explore.inView]).toEqual(['desk', true, true]);
  await settle();
  expect([roomOf(r), r.explore.inView]).toEqual(['desk', true]);
  const inDesk = r.yields.world();
  r.screens.back(); // a zoom-out by `leave-view`
  expect([roomOf(r), r.explore.layer !== null, r.explore.inView]).toEqual(['study', true, false]);
  await settle();
  expect([roomOf(r), r.explore.inView]).toEqual(['study', false]);
  r.yields.layer.ontap(key('study.to_desk'));
  await settle();
  expect(r.explore.inView).toBe(true);
  r.yields.dispose();
  expect(r.explore.inView).toBe(false);
  // A resume inside the view: the room effect is a resume, and the flag is written with its batch.
  const x = rig({ world: viewWorld() });
  x.yields.restore(inDesk, null, { kind: 'explore', section: MANOR });
  expect(x.explore.inView).toBe(false);
  await x.yields.onYield({ kind: 'explore', section: MANOR });
  expect([roomOf(x), x.explore.inView, x.vm.screens.backVisible]).toEqual(['desk', true, true]);
  x.yields.dispose();
  // An event return into a view, in a fresh session (a reload inside the nook's knot): in one session the zoom-in's
  // batch has already written the flag, so a return there could not tell a rewrite from a stale value.
  const y = rig({ world: viewWorld() });
  await inHall(y);
  y.yields.layer.ontap(key('hall.to_nook'));
  await settle();
  expect([roomOf(y), y.explore.layer, y.vm.screens.backVisible]).toEqual(['nook', null, false]);
  const mid = y.yields.world();
  expect(mid.pendingStory).toEqual(['study_event']);
  y.yields.dispose();
  const e = rig({ world: viewWorld() });
  e.yields.restore(mid, null, null);
  expect(e.explore.inView).toBe(false);
  await e.yields.onYield({ kind: 'explore', section: MANOR }); // the knot's own yield: an event return
  expect([roomOf(e), e.explore.inView, e.vm.screens.backVisible]).toEqual(['nook', true, true]);
  e.yields.dispose();
});

/** The move cues the bus carried since `from`, with their boxes. */
const movesOf = (r: Rig, from: number): Array<Pick<CueEvent, 'cue' | 'box'>> =>
  r.cues
    .slice(from)
    .filter((e) => e.cue.kind === 'move')
    .map((e) => ({ cue: e.cue, box: e.box }));

test("yields: a zoom-out by no exit lands on the parent's exit into the view", async () => {
  const r = rig({ world: viewWorld() });
  await inHall(r);
  r.yields.layer.ontap(key('hall.to_study'));
  await settle();
  const desk = boxOf(r, 'study.to_desk');
  const shelf = boxOf(r, 'study.to_desk_too');
  const door = boxOf(r, 'study.to_hall');
  // Non-vacuity: the stage has a size, so each hotspot is drawn, and the three boxes differ.
  expect([desk, shelf, door].every((b) => b !== null)).toBe(true);
  expect(new Set([desk, shelf, door].map((b) => JSON.stringify(b))).size).toBe(3);
  // Into the desk by the study's second exit into it, then Back: the iris closes onto the first exit into the view
  // (W1, RULINGS 298), not the one taken; the batch's hold breathes on the same box.
  r.yields.layer.ontap(key('study.to_desk_too'));
  await settle();
  expect(roomOf(r)).toBe('desk');
  const inDesk = r.yields.world();
  let mark = r.cues.length;
  r.screens.back();
  await settle();
  expect(roomOf(r)).toBe('study');
  expect(movesOf(r, mark)).toEqual([{ cue: { kind: 'move', from: 'desk', to: 'study', via: null, how: 'zoom-out' }, box: desk }]);
  expect(waitsOf(r, mark)).toEqual([waitAt('waiting', desk), waitAt('waited', desk)]);
  // A zoom-out by an exit keeps its own box: the nook's exit back, not the hall's exit into the nook.
  r.screens.back(); // a walk to the hall
  await settle();
  expect(roomOf(r)).toBe('hall');
  const into = boxOf(r, 'hall.to_nook');
  r.yields.layer.ontap(key('hall.to_nook'));
  await settle(); // the nook's knot runs
  await r.yields.onYield({ kind: 'explore', section: MANOR }); // and returns
  expect(roomOf(r)).toBe('nook');
  const inNook = r.yields.world();
  const out = boxOf(r, 'nook.to_hall');
  expect(out).not.toBeNull();
  expect(out).not.toEqual(into);
  mark = r.cues.length;
  r.yields.layer.ontap(key('nook.to_hall'));
  await settle();
  expect(movesOf(r, mark)).toEqual([{ cue: { kind: 'move', from: 'nook', to: 'hall', via: 'nook.to_hall', how: 'zoom-out' }, box: out }]);
  r.yields.dispose();
  // In a session that never zoomed in (a resume inside the desk): the box is read at the leave.
  const x = rig({ world: viewWorld() });
  x.yields.restore(inDesk, null, { kind: 'explore', section: MANOR });
  await x.yields.onYield({ kind: 'explore', section: MANOR });
  expect(roomOf(x)).toBe('desk');
  mark = x.cues.length;
  x.screens.back();
  await settle();
  expect(roomOf(x)).toBe('study');
  expect(movesOf(x, mark)).toEqual([{ cue: { kind: 'move', from: 'desk', to: 'study', via: null, how: 'zoom-out' }, box: boxOf(x, 'study.to_desk') }]);
  x.yields.dispose();
  // No exit of the parent enters the view: the cue has no box (the stage's counted centre fallback). A defensive pin
  // on a synthetic state: at runtime such a save restarts its section on load (`admitSection`, `admitEvent`).
  const z = rig({ world: viewWorld(false) });
  z.yields.restore(inNook, null, { kind: 'explore', section: MANOR });
  await z.yields.onYield({ kind: 'explore', section: MANOR });
  expect(roomOf(z)).toBe('nook');
  mark = z.cues.length;
  z.screens.back();
  await settle();
  expect(roomOf(z)).toBe('hall');
  expect(movesOf(z, mark)).toEqual([{ cue: { kind: 'move', from: 'nook', to: 'hall', via: null, how: 'zoom-out' }, box: null }]);
  z.yields.dispose();
});

test("yields: the leave control is Back's own press, with the root back gone", async () => {
  const r = rig({ world: viewWorld() });
  expect(typeof r.yields.layer.onleaveview).toBe('function');
  await inHall(r);
  r.yields.layer.ontap(key('hall.to_study'));
  await settle();
  const desk = boxOf(r, 'study.to_desk');
  r.yields.layer.ontap(key('study.to_desk'));
  await settle();
  expect(roomOf(r)).toBe('desk');
  // A regression in the root-back registration: the leave control is still a way out (engine plan §6.3).
  r.screens.setRootBack(null);
  expect(r.vm.screens.backVisible).toBe(false);
  const at = r.batches.length;
  const mark = r.cues.length;
  r.yields.layer.onleaveview();
  await settle();
  expect(roomOf(r)).toBe('study');
  expect(r.batches.slice(at)).toEqual([[{ kind: 'bg', bg: 'study', t: 'crossfade', ms: VIEW_FADE_MS }, { kind: 'props', props: [] }]]);
  // The BackButton's move, and its landing: the study's exit into the desk (W1).
  expect(movesOf(r, mark)).toEqual([{ cue: { kind: 'move', from: 'desk', to: 'study', via: null, how: 'zoom-out' }, box: desk }]);
  // In a plain room with a path (the hall) the action is Back's walk too.
  r.yields.layer.onleaveview();
  await settle();
  expect(roomOf(r)).toBe('hall');
  r.yields.dispose();
});

test('yields: a take emits exactly one held cue', async () => {
  // The writer's `held` alone: the `got` effect keeps its toast and batch, and no cue of its own.
  const r = rig({ world: cueWorld() });
  await inHall(r);
  const mark = r.cues.length;
  r.yields.layer.ontap(key('hall.medal'));
  await settle();
  expect(keysOf(r, mark).filter((k) => k.startsWith('fact:'))).toEqual(['fact:held:added', 'fact:taken:added']);
  r.yields.dispose();
});

// ---------------------------------------------------------------------------------------------------------------
// State visuals (engine plan §6.4, GM3b): the state batch and its hold, the placements, `roomFor`, the diff on the bus

const LAMP: Rect = [100, 300, 200, 200];
const VASE: Rect = [300, 300, 200, 200];
const DRAWER_AT: Rect = [500, 300, 200, 200];
const BUST: Rect = [700, 300, 200, 200];
const URN_L: Rect = [100, 600, 200, 200];
const URN_R: Rect = [300, 600, 200, 200];
const RUG: Rect = [0, 1500, 1080, 400];
const SHADE: Rect = [400, 100, 300, 200];
const MIRROR: Rect = [200, 400, 400, 600];
const CRACK: Rect = [250, 500, 100, 100];
const object = (id: string, prop: string | null, rect: Rect, visual: Json = {}): Json => ({ id, kind: 'object', rect, label: txt(id), lock: null, then: [], look: null, prop, ...visual });
/** A visual rule: `state` once hotspot `k` was examined. */
const onceSeen = (k: string, state: string): Json[] => [{ when: { examined: k }, state }];

/**
 * The visual fixture: in the hall, a look at the switch lights the lamp, a look at the desk takes the vase's picture away
 * and opens the drawer (drawn after the vase), a look at the shelf takes the bust's away, two urns share one image, and
 * decor sits behind the hotspots (the rug, z -1) and in front (the shade, z 2, declared first). The den shares the
 * hall's bg; its mirror shows a crack patch once the hall's desk is examined. The attic has a bg of its own and an exit
 * out of the section.
 */
function visualWorld(): WorldPublic {
  const raw = {
    format: 1,
    items: {},
    docs: {},
    puzzles: {},
    sections: {
      manor: {
        start: 'hall',
        bgm: null,
        rooms: {
          hall: {
            bg: 'hall',
            title: txt('Hall'),
            onEnter: [],
            hotspots: [
              exit('to_den', 'den'),
              exit('to_attic', 'attic'),
              look('switch'),
              look('desk'),
              look('shelf'),
              object('lamp', 'lamp', LAMP, { states: { lit: { prop: 'lamp_lit' } }, is: onceSeen('hall.switch', 'lit') }),
              object('vase', 'vase', VASE, { states: { gone: { prop: null } }, is: onceSeen('hall.desk', 'gone') }),
              object('drawer', null, DRAWER_AT, { states: { open: { prop: 'drawer_open' } }, is: onceSeen('hall.desk', 'open') }),
              object('bust', 'bust', BUST, { states: { gone: { prop: null } }, is: onceSeen('hall.shelf', 'gone') }),
              object('urn_l', 'urn', URN_L),
              object('urn_r', 'urn', URN_R),
            ],
            decor: [
              { id: 'shade', prop: 'shade', rect: SHADE, z: 2 },
              { id: 'rug', prop: 'rug', rect: RUG, z: -1 },
            ],
          },
          den: {
            bg: 'hall',
            title: txt('Den'),
            onEnter: [],
            hotspots: [exit('to_hall', 'hall'), object('mirror', 'mirror', MIRROR, { states: { cracked: { patch: 'crack', rect: CRACK } }, is: onceSeen('hall.desk', 'cracked') })],
          },
          attic: {
            bg: 'attic',
            title: txt('Attic'),
            onEnter: [],
            hotspots: [exit('to_hall', 'hall'), { id: 'out', kind: 'exit', rect: RECT, label: txt('out'), to: { story: 'after' }, lock: null, sfx: null }],
          },
        },
      },
    },
  };
  const r = decodeWorldSource(raw);
  if (!r.ok) {
    throw new Error(`invariant: the visual fixture world decodes: ${JSON.stringify(r.error)}`);
  }
  return { ...toPublic(r.value), mods: r.value.mods, version: '4444444444444444' };
}

/** A placement as the props command carries it: a base has no `part`, a patch has `part: 'patch'`. */
const placed = (prop: string, rect: Rect, at: string, part?: 'patch'): Json => ({ prop, rect, at, ...(part === undefined ? {} : { part }) });
/** The hall's props at its entry, back to front: the rug, the hotspots in their order (the drawer draws nothing yet), the shade. */
const HALL_PROPS = [
  placed('rug', RUG, 'hall~rug'),
  placed('lamp', LAMP, 'hall.lamp'),
  placed('vase', VASE, 'hall.vase'),
  placed('bust', BUST, 'hall.bust'),
  placed('urn', URN_L, 'hall.urn_l'),
  placed('urn', URN_R, 'hall.urn_r'),
  placed('shade', SHADE, 'hall~shade'),
];
const CROSSFADE = { kind: 'bg', bg: 'hall', t: 'crossfade', ms: TAKE_FADE_MS };
/** An anchor's box on the rig's 360×640 stage host: the cover mapping, with no minimum tap target. */
const anchorAt = (rect: Rect): CueEvent['box'] => toStage(rect, cover({ w: 360, h: 640 }, ROOM_SOURCE));
const propsCommands = (batches: readonly VisualCommand[][]): VisualCommand[] => batches.flat().filter((c) => c.kind === 'props');
const waitsOf = (r: Rig, from: number): Array<Pick<CueEvent, 'cue' | 'box'>> =>
  r.cues
    .slice(from)
    .filter((e) => e.cue.kind === 'ui-state' && (e.cue.name === 'waiting' || e.cue.name === 'waited'))
    .map((e) => ({ cue: e.cue, box: e.box }));
const waitAt = (name: 'waiting' | 'waited', box: CueEvent['box']): Pick<CueEvent, 'cue' | 'box'> => ({ cue: { kind: 'ui-state', name, panel: null, item: null }, box });

test('yields: a state change crossfades the props on screen', async () => {
  const r = rig({ world: visualWorld() });
  await inHall(r);
  const mark = r.batches.length;
  r.yields.layer.ontap(key('hall.switch'));
  await settle();
  // The look lit the lamp: the room on screen crossfades to its new picture over the bg already shown (owner Q53).
  const lit = HALL_PROPS.map((p) => (p['at'] === 'hall.lamp' ? placed('lamp_lit', LAMP, 'hall.lamp') : p));
  expect(r.batches.slice(mark)).toEqual([[CROSSFADE, { kind: 'props', props: lit }]]);
  expect(r.stage().props).toEqual(lit);
  // A second look changes no state: no batch.
  r.yields.layer.ontap(key('hall.switch'));
  await settle();
  expect(r.batches.length - mark).toBe(1);
  r.yields.dispose();
});

test('yields: two placements of one image keep two anchors', async () => {
  const r = rig({ world: visualWorld() });
  await inHall(r);
  // Engine plan §6.4 W7: one image at two anchors is two placements, each keyed by its own anchor.
  const urns = propsCommands(r.batches).flatMap((c) => (c.kind === 'props' ? c.props.filter((p) => p.prop === 'urn') : []));
  expect(urns).toEqual([placed('urn', URN_L, 'hall.urn_l'), placed('urn', URN_R, 'hall.urn_r')]);
  r.yields.dispose();
});

test('yields: the props command lists placements back to front', async () => {
  const r = rig({ world: visualWorld() });
  await inHall(r);
  // The draw order: decor by `z` around the hotspots' 0, the hotspots in world order (§6.4 "Anchors and order").
  expect(propsCommands(r.batches)).toEqual([{ kind: 'props', props: HALL_PROPS }]);
  r.yields.dispose();
});

test('yields: a state change that waits on its picture holds a motion at its anchor', async () => {
  const r = rig({ world: visualWorld(), late: true });
  await inLateHall(r);
  const mark = r.cues.length;
  r.yields.layer.ontap(key('hall.switch'));
  await settle();
  // The lit lamp's picture loads: the batch holds at the lamp's anchor until it starts.
  expect(waitsOf(r, mark)).toEqual([waitAt('waiting', anchorAt(LAMP))]);
  r.release();
  await settle();
  expect(waitsOf(r, mark)).toEqual([waitAt('waiting', anchorAt(LAMP)), waitAt('waited', anchorAt(LAMP))]);
  expect(r.stage().props).toContainEqual(placed('lamp_lit', LAMP, 'hall.lamp'));
  r.yields.dispose();
});

test('yields: a state change holds at the first changed anchor that draws an image', async () => {
  const r = rig({ world: visualWorld(), late: true });
  await inLateHall(r);
  const mark = r.cues.length;
  r.yields.layer.ontap(key('hall.desk'));
  await settle();
  // The vase, drawn first, turns to a state with no picture; the drawer turns to one: the hold is the drawer's.
  expect(waitsOf(r, mark)).toEqual([waitAt('waiting', anchorAt(DRAWER_AT))]);
  r.release();
  await settle();
  expect(waitsOf(r, mark)).toEqual([waitAt('waiting', anchorAt(DRAWER_AT)), waitAt('waited', anchorAt(DRAWER_AT))]);
  r.yields.dispose();
});

test('yields: a state change that draws no image opens no hold', async () => {
  const r = rig({ world: visualWorld(), late: true });
  await inLateHall(r);
  const mark = r.cues.length;
  const at = r.batches.length;
  r.yields.layer.ontap(key('hall.shelf'));
  await settle();
  // The bust's picture goes and nothing new is drawn: the batch adds no image, so it holds nothing (`'no-load'`).
  expect(r.batches.slice(at)).toEqual([[CROSSFADE, { kind: 'props', props: HALL_PROPS.filter((p) => p['at'] !== 'hall.bust') }]]);
  r.release();
  await settle();
  expect(waitsOf(r, mark)).toEqual([]);
  r.yields.dispose();
});

test("yields: roomFor gives a room's state commands by its bg", async () => {
  const r = rig({ world: visualWorld() });
  const bg = (b: string): BgId => b as BgId;
  // No section open (and no controller yet): null.
  expect(r.yields.roomFor(bg('hall'))).toBeNull();
  await inHall(r);
  expect(r.yields.roomFor(bg('hall'))).toEqual([{ kind: 'props', props: HALL_PROPS }]);
  r.yields.layer.ontap(key('hall.to_den'));
  await settle();
  // Two rooms on the hall's bg: the current one first.
  expect(r.yields.roomFor(bg('hall'))).toEqual([{ kind: 'props', props: [placed('mirror', MIRROR, 'den.mirror')] }]);
  r.yields.layer.ontap(key('den.to_hall'));
  await settle();
  r.yields.layer.ontap(key('hall.to_attic'));
  await settle();
  // From the attic: the first room on that bg in declaration order; its own bg gives its own (empty) picture.
  expect(r.yields.roomFor(bg('hall'))).toEqual([{ kind: 'props', props: HALL_PROPS }]);
  expect(r.yields.roomFor(bg('attic'))).toEqual([{ kind: 'props', props: [] }]);
  // No room of the section on that bg: null, not an empty command.
  expect(r.yields.roomFor(bg('cellar'))).toBeNull();
  r.yields.layer.ontap(key('attic.out'));
  await settle();
  // Out of the section: null.
  expect(r.yields.roomFor(bg('hall'))).toBeNull();
  r.yields.dispose();
});

test("yields: roomFor equals the room batch's state commands", async () => {
  // GM6d2: on a labelled room - the batch carries the room's labels after its props, and roomFor answers the same.
  const r = rig({ world: labelsWorld() });
  await inHall(r);
  r.yields.layer.ontap(key('hall.desk'));
  await settle();
  const mark = r.batches.length;
  r.yields.layer.ontap(key('hall.to_den'));
  await settle();
  // The den is entered with its mirror cracked: the base, then its patch over it, then the room's own labels.
  const batch = stateCommands(r.batches.slice(mark));
  expect(batch).toEqual([{ kind: 'props', props: [placed('mirror', MIRROR, 'den.mirror'), placed('crack', CRACK, 'den.mirror', 'patch')] }, denCommand()]);
  expect(r.yields.roomFor('hall' as BgId)).toEqual(batch);
  r.yields.dispose();
});

test("yields: a dispatch's cues carry its visual diff", async () => {
  const r = rig({ world: cueWorld() });
  await inHall(r);
  let mark = r.cues.length;
  r.yields.layer.ontap(key('hall.medal'));
  await settle();
  // A take: the medal's anchor leaves the room's picture, and each cue of the dispatch carries that diff (§6.4, 08c).
  const taken = [{ at: 'hall.medal', from: 'default', to: null }];
  expect(r.cues.slice(mark).map((e) => [keyOf(e.cue), e.diff])).toEqual([
    ['fact:held:added', taken],
    ['fact:taken:added', taken],
  ]);
  // A move changes the room: no diff, on its move cue and on the cues of its arrival.
  mark = r.cues.length;
  r.yields.layer.ontap(key('hall.to_cellar'));
  await settle();
  const moved = r.cues.slice(mark);
  expect(moved.map((e) => keyOf(e.cue))).toContain('move:walk');
  expect(moved.filter((e) => e.diff.length > 0)).toEqual([]);
  r.yields.dispose();
});

/**
 * The state batch's edges (§6.4), on a world of their own so `visualWorld` and its `roomFor` expectations stay as they
 * are: in the hall, a look at the bell lights the bulb and runs a knot, a look at the switch lights the lamp, and the
 * door stands ajar once the den was visited. The den shares the hall's bg.
 */
function edgeWorld(): WorldPublic {
  const raw = {
    format: 1,
    items: {},
    docs: {},
    puzzles: {},
    sections: {
      manor: {
        start: 'hall',
        bgm: null,
        rooms: {
          hall: {
            bg: 'hall',
            title: txt('Hall'),
            onEnter: [],
            hotspots: [
              exit('to_den', 'den'),
              look('switch'),
              { id: 'bell', kind: 'look', rect: RECT, label: txt('bell'), look: txt('seen bell'), then: [{ story: 'after' }] },
              object('lamp', 'lamp', LAMP, { states: { lit: { prop: 'lamp_lit' } }, is: onceSeen('hall.switch', 'lit') }),
              object('bulb', 'bulb', BUST, { states: { lit: { prop: 'bulb_lit' } }, is: onceSeen('hall.bell', 'lit') }),
              object('door', 'door', VASE, { states: { ajar: { prop: 'door_ajar' } }, is: [{ when: { visited: 'den' }, state: 'ajar' }] }),
            ],
          },
          den: { bg: 'hall', title: txt('Den'), onEnter: [], hotspots: [exit('to_hall', 'hall'), object('mirror', 'mirror', MIRROR)] },
        },
      },
    },
  };
  const r = decodeWorldSource(raw);
  if (!r.ok) {
    throw new Error(`invariant: the edge fixture world decodes: ${JSON.stringify(r.error)}`);
  }
  return { ...toPublic(r.value), mods: r.value.mods, version: '5555555555555555' };
}

test("yields: a dispatch's state change shows before its knot job", async () => {
  const r = rig({ world: edgeWorld() });
  await inHall(r);
  const mark = r.log.length;
  r.yields.layer.ontap(key('hall.bell'));
  await settle();
  // The look lit the bulb and queued its knot: the state batch runs ahead of the dispatch's own jobs, so the knot
  // starts over the changed picture (B-001).
  expect(r.log.slice(mark).filter((l) => l.startsWith('apply:') || l.startsWith('enter:'))).toEqual(['apply:bg,props|', 'enter:after']);
  expect(r.stage().props).toContainEqual(placed('bulb_lit', BUST, 'hall.bulb'));
  r.yields.dispose();
});

test('yields: a state change under a close-up applies no batch', async () => {
  const r = rig({ world: edgeWorld() });
  await inHall(r);
  // No shipped path changes a room's picture under a close-up (a puzzle's end awaits the close-up's fade-out before it
  // dispatches), so the stage is put there directly: the guard leaves the props to the room batch that shows the room.
  await r.host.apply([{ kind: 'cg', cg: 'drawer_close' as CgId, t: 'cut', ms: 0 }], []);
  const mark = r.batches.length;
  r.yields.layer.ontap(key('hall.switch'));
  await settle();
  // The look changed the hall's picture (the lamp is lit), so the empty batch list is the guard, not an empty diff.
  expect(r.yields.world().examined).toContain('hall.switch');
  expect((r.yields.roomFor('hall' as BgId) ?? []).flatMap((c) => (c.kind === 'props' ? c.props : []))).toContainEqual(placed('lamp_lit', LAMP, 'hall.lamp'));
  expect(r.batches.slice(mark)).toEqual([]);
  r.yields.dispose();
});

test('yields: a state change while another bg is up applies no batch', async () => {
  const r = rig({ world: edgeWorld() });
  await inHall(r);
  // No shipped path changes a room's picture while another bg is up (taps come only from the explore layer, which a
  // room batch shows over the room's own bg), so the stage is put there directly, on a bg no room of the world has:
  // the guard leaves the props to the room batch that shows the room again.
  await r.host.apply([{ kind: 'bg', bg: 'cellar' as BgId, t: 'cut', ms: 0 }], []);
  const lamp = placed('lamp_lit', LAMP, 'hall.lamp');
  const hallProps = () => (r.yields.roomFor('hall' as BgId) ?? []).flatMap((c) => (c.kind === 'props' ? c.props : []));
  expect(hallProps()).not.toContainEqual(lamp);
  const mark = r.batches.length;
  r.yields.layer.ontap(key('hall.switch'));
  await settle();
  // The look changed the hall's picture (the lamp is lit), so the empty batch list is the guard, not an empty diff.
  expect(r.yields.world().examined).toContain('hall.switch');
  expect(hallProps()).toContainEqual(lamp);
  expect(r.batches.slice(mark)).toEqual([]);
  expect(r.stage().bg).toBe('cellar');
  r.yields.dispose();
});

test('yields: a state change the stage already shows applies no batch', async () => {
  const r = rig({ world: edgeWorld() });
  await inHall(r);
  // No shipped state change keeps a room's placements (ch1's one `is`, the drawer, changes its prop), so the stage is
  // put there directly: the hall's props with the lamp already lit, the picture the look below leads to. The guard
  // leaves a picture the stage already shows alone: no crossfade onto the same props, no hold at the anchor.
  const lamp = placed('lamp_lit', LAMP, 'hall.lamp');
  const lit = r.stage().props.map((p) => (p.at === 'hall.lamp' ? { ...p, prop: 'lamp_lit' as PropId } : p));
  await r.host.apply([{ kind: 'props', props: lit }], []);
  expect(r.stage().props).toContainEqual(lamp);
  const hallProps = () => (r.yields.roomFor('hall' as BgId) ?? []).flatMap((c) => (c.kind === 'props' ? c.props : []));
  expect(hallProps()).not.toContainEqual(lamp);
  const mark = r.batches.length;
  const cm = r.cues.length;
  r.yields.layer.ontap(key('hall.switch'));
  await settle();
  // The look changed the lamp's state (its cue carries the diff) to the picture already up, so the empty batch list is
  // the guard, not an empty diff.
  expect(r.yields.world().examined).toContain('hall.switch');
  expect(r.cues.slice(cm).map((e) => e.diff)).toContainEqual([{ at: 'hall.lamp', from: 'default', to: 'lit' }]);
  expect(r.stage().props).toEqual(hallProps());
  expect(r.batches.slice(mark)).toEqual([]);
  r.yields.dispose();
});

test("yields: a move that changes the left room's picture stays a room fade", async () => {
  const r = rig({ world: edgeWorld() });
  await inHall(r);
  const mark = r.cues.length;
  const at = r.batches.length;
  r.yields.layer.ontap(key('hall.to_den'));
  await settle();
  // The arrival marks the den visited, which sets the hall's door ajar: a change to the room left, not to the one on
  // screen. No cue of the move carries it, and no state batch runs ahead of the move: the den fades in on the same bg.
  expect(roomOf(r)).toBe('den');
  const moved = r.cues.slice(mark);
  expect(moved.map((e) => keyOf(e.cue))).toContain('move:walk');
  expect(moved.filter((e) => e.diff.length > 0)).toEqual([]);
  expect(r.batches.slice(at)).toEqual([[{ kind: 'bg', bg: 'hall', t: 'fade', ms: ROOM_FADE_MS }, { kind: 'props', props: [placed('mirror', MIRROR, 'den.mirror')] }]]);
  // Back in the hall, the door stands ajar: the move did change the picture of the room it left.
  r.yields.layer.ontap(key('den.to_hall'));
  await settle();
  expect(r.stage().props).toContainEqual(placed('door_ajar', VASE, 'hall.door'));
  r.yields.dispose();
});

test("yields: a room batch applies when a prop's rect or the prop count differs", async () => {
  // `sameProps` (the room batch's "the stage already shows the room" guard) compares each placement's rect and the two
  // lists' lengths. No shipped path leaves the stage on a room's bg with its props almost drawn, so the stage is put
  // there directly from the den, which shares the hall's bg, and the hall is entered again.
  const r = rig({ world: visualWorld() });
  await inHall(r);
  const hallShown = r.stage().props;
  expect(hallShown).toEqual(HALL_PROPS);
  const fade = [{ kind: 'bg', bg: 'hall', t: 'fade', ms: ROOM_FADE_MS }, { kind: 'props', props: HALL_PROPS }];
  const backToHall = async (shown: typeof hallShown): Promise<VisualCommand[][]> => {
    r.yields.layer.ontap(key('hall.to_den'));
    await settle();
    await r.host.apply([{ kind: 'props', props: shown }], []);
    expect(r.stage().bg).toBe('hall');
    const at = r.batches.length;
    r.yields.layer.ontap(key('den.to_hall'));
    await settle();
    expect(roomOf(r)).toBe('hall');
    return r.batches.slice(at);
  };
  // The lamp's image on its own anchor, at another rect.
  const moved = hallShown.map((p) => (p.at === 'hall.lamp' ? { ...p, rect: [LAMP[0] + 50, LAMP[1], LAMP[2], LAMP[3]] as const } : p));
  expect(await backToHall(moved)).toEqual([fade]);
  // One placement more on the room's side: the stage shows a strict prefix of the room's placements.
  expect(await backToHall(hallShown.slice(0, -1))).toEqual([fade]);
  r.yields.dispose();
});

test('yields: a room batch over a close-up applies its fade', async () => {
  // The room's own bg and props are on the stage, but a close-up stands over them: the batch applies, so the room
  // comes back over the close-up (no shipped move starts under one; the stage is put there directly).
  const r = rig({ world: visualWorld() });
  await inHall(r);
  const hallShown = r.stage().props;
  r.yields.layer.ontap(key('hall.to_den'));
  await settle();
  await r.host.apply([{ kind: 'props', props: hallShown }, { kind: 'cg', cg: 'drawer_close' as CgId, t: 'cut', ms: 0 }], []);
  expect([r.stage().bg, r.stage().cg, r.stage().props]).toEqual(['hall', 'drawer_close', HALL_PROPS]);
  const at = r.batches.length;
  r.yields.layer.ontap(key('den.to_hall'));
  await settle();
  expect(r.batches.slice(at)).toEqual([[{ kind: 'bg', bg: 'hall', t: 'fade', ms: ROOM_FADE_MS }, { kind: 'props', props: HALL_PROPS }]]);
  r.yields.dispose();
});

test("yields: a lock puzzle's end plays its fact cues at the lock", async () => {
  const r = rig({ world: cueWorld(), attempts: [{ ok: true, value: { correct: true, solved: true, attemptsLeft: null, spent: false } }] });
  await inHall(r);
  const lock = boxOf(r, 'hall.box');
  r.yields.layer.ontap(key('hall.medal'));
  await settle();
  // The medal fills the box's one slot: its puzzle opens; solved, the lock opens.
  r.yields.layer.oninsert(key('hall.box'), 'medal' as ItemId);
  await settle();
  expect(r.puzzle.frame?.mode).toBe('explore');
  const mark = r.cues.length;
  r.yields.host.ontry();
  await settle();
  const facts = r.cues.slice(mark).filter((e) => e.cue.kind === 'fact');
  expect(lock).not.toBeNull();
  expect(facts.map((e) => [keyOf(e.cue), e.box])).toEqual([
    ['fact:solved:added', lock],
    ['fact:open:added', lock],
  ]);
  r.yields.dispose();
});

test("yields: a moving dispatch's cues play after its move cue", async () => {
  // The cellar's onEnter gives a coin: the gift's cue rides the move's batch and plays after its move cue.
  const r = rig({ world: cueWorld(), late: true });
  await inLateHall(r);
  const mark = r.cues.length;
  r.yields.layer.ontap(key('hall.to_cellar'));
  await settle();
  expect(keysOf(r, mark)).toEqual(['ui-state:waiting']);
  r.release();
  await settle();
  expect(keysOf(r, mark)).toEqual(['ui-state:waiting', 'ui-state:waited', 'move:walk', 'fact:visited:added', 'fact:fired:added', 'fact:held:added']);
  r.yields.dispose();
});

test("yields: an arrival's fact cues play with its move at the batch start", async () => {
  // The cellar walk, its batch late: nothing but the hold before it starts; then the move, and the arrival's facts
  // (the visit, the cellar's onEnter trigger and its gift) with it.
  const r = rig({ world: cueWorld(), late: true });
  await inLateHall(r);
  let mark = r.cues.length;
  r.yields.layer.ontap(key('hall.to_cellar'));
  await settle();
  expect(keysOf(r, mark)).toEqual(['ui-state:waiting']);
  r.release();
  await settle();
  expect(keysOf(r, mark)).toEqual(['ui-state:waiting', 'ui-state:waited', 'move:walk', 'fact:visited:added', 'fact:fired:added', 'fact:held:added']);
  const fired = r.cues.slice(mark).find((e) => keyOf(e.cue) === 'fact:fired:added')?.cue;
  expect(fired?.kind === 'fact' ? [fired.fact.id, fired.cause.verb, fired.cause.at, fired.cause.via] : null).toEqual(['enter:cellar', 'tap', 'hall.to_cellar', 'enter:cellar']);
  r.yields.dispose();

  // A controller that delivers a cue effect before the room effect of the same dispatch: it still plays after the move.
  const create: ExploreChunk['create'] = (deps) => {
    const real = createExploreController(deps);
    return {
      ...real,
      onEffect: (fn) =>
        real.onEffect((e) => {
          if (e.kind === 'room' && e.how === 'walk') {
            fn({ kind: 'cue', cue: coreCue('look', 'hall.to_cellar' as HotspotKey, null) });
          }
          fn(e);
        }),
    };
  };
  const early = rig({ world: cueWorld(), late: true, create });
  await inLateHall(early);
  mark = early.cues.length;
  early.yields.layer.ontap(key('hall.to_cellar'));
  await settle();
  expect(keysOf(early, mark)).toEqual(['ui-state:waiting']);
  early.release();
  await settle();
  expect(keysOf(early, mark)).toEqual(['ui-state:waiting', 'ui-state:waited', 'move:walk', 'module:core:look', 'fact:visited:added', 'fact:fired:added', 'fact:held:added']);
  early.yields.dispose();
});

test("yields: a section's first entry holds a motion while its chunk loads", async () => {
  let open = (): void => {};
  const r = rig({ exploreGate: new Promise<void>((resolve) => (open = resolve)) });
  const entering = r.yields.onYield({ kind: 'explore', section: MANOR });
  await settle();
  // The explore chunk loads: one hold, at the centre.
  expect(keysOf(r)).toEqual(['ui-state:waiting']);
  expect(r.cues[0]?.box).toBeNull();
  open();
  await entering;
  // It ends when the import settles, before the section's first room batch holds its own.
  expect(keysOf(r).slice(0, 3)).toEqual(['ui-state:waiting', 'ui-state:waited', 'ui-state:waiting']);
  r.yields.dispose();
});

// ---------------------------------------------------------------------------------------------------------------
// Loading the lazy chunks ahead (engine plan §8.1 "Loading"; D13)

test('yields: a resume onto a yield prefetches its chunks', async () => {
  const r = rig();
  // A resume onto a story line: its first line prefetches, as a fresh start's does.
  r.yields.restore(EMPTY_WORLD_STATE, null, null);
  expect([r.calls.explore, r.calls.host, r.calls.stage]).toEqual([0, 0, 0]);
  // A resume onto a yield shows no line first: the yield's chunks and the stage are requested at once. Lever Y: the
  // facade requests its own chunk and queues the restore; the replay's `prefetch` warms the families.
  r.yields.restore(EMPTY_WORLD_STATE, null, { kind: 'explore', section: MANOR });
  expect([r.calls.explore, r.calls.host, r.calls.stage]).toEqual([0, 0, 0]);
  await settle();
  expect([r.calls.explore, r.calls.host, r.calls.stage]).toEqual([1, 1, 1]);
  expect(r.vm.cueStage?.component).toBe(STAGE);
  r.yields.dispose();
});

test('yields: a yield step prefetches its chunks ahead of its transition', async () => {
  const r = rig();
  r.yields.ahead({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  expect([r.calls.explore, r.calls.host, r.calls.stage]).toEqual([0, 0, 0]); // lever Y: the facade warms no family itself
  await settle();
  expect([r.calls.explore, r.calls.host, r.calls.stage]).toEqual([1, 1, 1]); // the replay's `prefetch`
  // Once per chapter; the stage, once in, stays for the session.
  r.yields.ahead({ kind: 'explore', section: MANOR });
  r.yields.lineShown();
  expect([r.calls.explore, r.calls.host, r.calls.stage]).toEqual([1, 1, 1]);
  r.yields.chapterChanged(EMPTY_WORLD_STATE);
  r.yields.ahead({ kind: 'explore', section: MANOR });
  expect([r.calls.explore, r.calls.host, r.calls.stage]).toEqual([2, 2, 1]);
  r.yields.dispose();
});

// ---------------------------------------------------------------------------------------------------------------
// The ribbon (engine plan §6.1 UI, §8.1 point 9; GM3u): the selection, the use from the ribbon, a refusal's default text

/**
 * The use fixture: the hall's desk runs a rule for the key (it gives a coin and keeps nothing), its shelf has no rule
 * and no lock, its chest is a lock for the map; neither the key nor the hall has a refusal text, the den has one.
 */
function useWorld(): WorldPublic {
  const raw = {
    format: 1,
    items: {
      key: { name: txt('Ключ'), desc: txt('d'), glyph: 'key' },
      map: { name: txt('Карта'), desc: txt('d'), glyph: 'letter' },
      coin: { name: txt('Монета'), desc: txt('d'), glyph: 'coin' },
    },
    docs: {},
    puzzles: {},
    sections: {
      manor: {
        start: 'hall',
        bgm: null,
        rooms: {
          hall: {
            bg: 'hall',
            title: txt('Hall'),
            onEnter: [],
            hotspots: [
              take('key', 'key', null),
              take('map', 'map', null),
              { ...look('desk'), uses: [{ item: 'key', do: [{ give: 'coin' }] }] },
              look('shelf'),
              { id: 'chest', kind: 'object', rect: RECT, label: txt('chest'), lock: { slots: [{ accepts: 'map' }], puzzle: null, locked: txt('locked'), onOpen: [], onFail: [] }, then: [], look: null, prop: null },
              exit('to_den', 'den'),
            ],
          },
          den: { bg: 'study', title: txt('Den'), onEnter: [], refuse: txt('den refuse'), hotspots: [exit('to_hall', 'hall'), look('crate')] },
        },
      },
    },
  };
  const r = decodeWorldSource(raw);
  if (!r.ok) {
    throw new Error(`invariant: the use fixture world decodes: ${JSON.stringify(r.error)}`);
  }
  return { ...toPublic(r.value), mods: r.value.mods, version: '3333333333333333' };
}

/** The hall gives the shard, the glue and the coin; the shard and the glue make the vase, with a say. */
function combineWorld(): WorldPublic {
  const raw = {
    format: 1,
    items: {
      shard: { name: txt('Осколок'), desc: txt('d'), glyph: 'key' },
      glue: { name: txt('Клей'), desc: txt('d'), glyph: 'key' },
      coin: { name: txt('Монета'), desc: txt('d'), glyph: 'coin' },
      vase: { name: txt('Ваза'), desc: txt('d'), glyph: 'key' },
    },
    docs: {},
    puzzles: {},
    sections: {
      manor: {
        start: 'hall',
        bgm: null,
        rooms: { hall: { bg: 'hall', title: txt('Hall'), onEnter: [], hotspots: [take('shard', 'shard', null), take('glue', 'glue', null), take('coin', 'coin', null)] } },
      },
    },
    recipes: [{ a: 'shard', b: 'glue', gives: 'vase', say: txt('Ваза склеена.') }],
  };
  const r = decodeWorldSource(raw);
  if (!r.ok) {
    throw new Error(`invariant: the combine fixture world decodes: ${JSON.stringify(r.error)}`);
  }
  return { ...toPublic(r.value), mods: r.value.mods, version: '4444444444444444' };
}

/** The hall of `combineWorld` with each of `takes` taken. */
async function holding(r: Rig, ...takes: string[]): Promise<void> {
  await inHall(r);
  for (const t of takes) {
    r.yields.layer.ontap(key(`hall.${t}`));
    await settle();
  }
}

/** The note toasts a look or a gift shows, as [key, message]. */
const notes = (r: Rig): Array<[string, string]> => r.vm.toasts.flatMap((e): Array<[string, string]> => (e.kind === 'note' && (e.key === 'got' || e.key === 'look') ? [[e.key, e.message]] : []));

test('yields: a ribbon item tapped onto another combines them', async () => {
  const r = rig({ world: combineWorld() });
  await holding(r, 'shard', 'glue');
  const shard = 'shard' as ItemId;
  r.yields.layer.onselect(shard);
  const mark = r.cues.length;
  r.yields.layer.oncombine(shard, 'glue' as ItemId);
  await settle();
  // The inputs leave the hands for the product, the selection with them.
  expect([r.yields.world().held, r.yields.world().used, r.explore.selected]).toEqual([['vase'], ['shard', 'glue'], null]);
  // Its toasts: the product's name, then the say.
  expect(notes(r)).toEqual([
    ['got', 'Ваза'],
    ['look', 'Ваза склеена.'],
  ]);
  // One block: the selection settles, then the writes' fact cues (no module cue: a run has none, 08b).
  expect(keysOf(r, mark)).toEqual(['ui-state:deselect', 'fact:held:removed', 'fact:held:removed', 'fact:used:added', 'fact:used:added', 'fact:held:added']);
  r.yields.dispose();
});

test('yields: a refused combine shakes both items and writes nothing', async () => {
  const r = rig({ world: combineWorld() });
  await holding(r, 'shard', 'coin');
  const before = r.yields.world();
  const toasts = r.vm.toasts;
  r.yields.layer.onselect('shard' as ItemId);
  const mark = r.cues.length;
  r.yields.layer.oncombine('shard' as ItemId, 'coin' as ItemId);
  await settle();
  // Nothing written, no toast; the selection settles, then the selected item shakes and the tapped one with it.
  expect([r.yields.world(), r.explore.selected, r.vm.toasts]).toEqual([before, null, toasts]);
  expect(r.cues.slice(mark).map((e) => [keyOf(e.cue), e.cue.kind === 'module' || e.cue.kind === 'ui-state' ? e.cue.item : null, e.box])).toEqual([
    ['ui-state:deselect', 'shard', null],
    ['module:combine:refused', 'shard', null],
    ['module:combine:refused-with', 'coin', null],
  ]);
  r.yields.dispose();
});

/** The ribbon's selection cues the bus carried from the `from`-th cue on: [name, item]. */
const selections = (r: Rig, from: number): Array<[string, string | null]> =>
  r.cues.slice(from).flatMap((e): Array<[string, string | null]> => (e.cue.kind === 'ui-state' && (e.cue.name === 'select' || e.cue.name === 'deselect') ? [[e.cue.name, e.cue.item]] : []));

test('yields: a ribbon selection writes the view and plays select and deselect', async () => {
  const r = rig({ world: cueWorld() });
  await inHall(r);
  r.yields.layer.ontap(key('hall.medal'));
  await settle();
  r.yields.layer.ontap(key('hall.key'));
  await settle();
  const medal = 'medal' as ItemId;
  const held = 'key' as ItemId;
  let mark = r.cues.length;
  r.yields.layer.onselect(medal);
  expect([r.explore.selected, selections(r, mark)]).toEqual([medal, [['select', 'medal']]]);
  // The ribbon's cue: no panel, no box (the stage finds the slot by its item).
  expect(r.cues.at(-1)).toEqual({ cue: { kind: 'ui-state', name: 'select', panel: null, item: 'medal' }, box: null, point: null, diff: [], el: null });
  // Another item: the old one settles back, then the new one lifts.
  mark = r.cues.length;
  r.yields.layer.onselect(held);
  expect([r.explore.selected, selections(r, mark)]).toEqual([held, [['deselect', 'medal'], ['select', 'key']]]);
  // The selected item again toggles it off; a deselect with nothing selected plays nothing.
  mark = r.cues.length;
  r.yields.layer.onselect(held);
  r.yields.layer.ondeselect();
  expect([r.explore.selected, selections(r, mark)]).toEqual([null, [['deselect', 'key']]]);
  r.yields.layer.onselect(medal);
  mark = r.cues.length;
  r.yields.layer.ondeselect();
  expect([r.explore.selected, selections(r, mark)]).toEqual([null, [['deselect', 'medal']]]);
  // An item that leaves the hands another way (the lock panel's insert) takes the selection with it, silently.
  r.yields.layer.onselect(medal);
  mark = r.cues.length;
  r.yields.layer.oninsert(key('hall.box'), medal);
  await settle();
  expect([r.yields.world().used, r.explore.selected, selections(r, mark)]).toEqual([['medal'], null, []]);
  // A resume drops the rooms and the selection with them, silently.
  r.yields.layer.onselect(held);
  mark = r.cues.length;
  r.yields.restore(r.yields.world(), null, null);
  expect([r.explore.selected, selections(r, mark)]).toEqual([null, []]);
  // A resume into the rooms keeps the controller (no dispose), so the resume's own clear is the one that takes it.
  r.yields.layer.onselect(held);
  mark = r.cues.length;
  r.yields.restore(r.yields.world(), null, { kind: 'explore', section: MANOR });
  expect([r.explore.selected, selections(r, mark)]).toEqual([null, []]);
  // A chapter change disposes the controller, whose clear takes it (no resume follows to clear it).
  r.yields.layer.onselect(held);
  mark = r.cues.length;
  r.yields.chapterChanged(EMPTY_WORLD_STATE);
  expect([r.explore.selected, selections(r, mark)]).toEqual([null, []]);
  r.yields.dispose();
  // The rooms left for a knot: the selection goes with them, silently.
  const out = rig({ world: cueWorld() });
  await inHall(out);
  out.yields.layer.ontap(key('hall.key'));
  await settle();
  out.yields.layer.onselect(held);
  mark = out.cues.length;
  out.yields.layer.ontap(key('hall.out'));
  await settle();
  expect([out.explore.layer, out.explore.selected, selections(out, mark)]).toEqual([null, null, []]);
  out.yields.dispose();
});

test('yields: a use from the ribbon deselects and runs the rule', async () => {
  const r = rig({ world: useWorld() });
  await inHall(r);
  r.yields.layer.ontap(key('hall.key'));
  await settle();
  const held = 'key' as ItemId;
  r.yields.layer.onselect(held);
  const mark = r.cues.length;
  r.yields.layer.onuse(held, key('hall.desk'));
  await settle();
  // One block: the selection settles, then the rule's writes and its `said`, each on the desk's box.
  expect(r.explore.selected).toBeNull();
  expect(keysOf(r, mark)).toEqual(['ui-state:deselect', 'fact:held:removed', 'fact:used:added', 'fact:fired:added', 'fact:held:added', 'module:use:said']);
  expect(r.cues.slice(mark + 1).map((e) => e.box)).toEqual(Array.from({ length: 5 }, () => boxOf(r, 'hall.desk')));
  expect([r.yields.world().held, r.yields.world().used]).toEqual([['coin'], ['key']]);
  r.yields.dispose();
});

test('yields: a refused use with no text shows the mechanics default', async () => {
  const r = rig({ world: useWorld() });
  await inHall(r);
  r.yields.layer.ontap(key('hall.key'));
  await settle();
  const held = 'key' as ItemId;
  /** The texts of the toast a look shows (`key: 'look'`, one at a time). */
  const looks = (): string[] => r.vm.toasts.flatMap((e) => (e.key === 'look' && e.kind === 'note' ? [e.message] : []));
  // The shelf: no rule for the key and no lock; neither the key nor the hall says why: the UI's default.
  r.yields.layer.onselect(held);
  r.yields.layer.onuse(held, key('hall.shelf'));
  await settle();
  const { mechT } = await import('../i18n/mechanics.ts');
  expect(looks()).toEqual([mechT('ru', 'mech.use_refused')]);
  expect(r.yields.world().held).toEqual(['key']);
  // Core's refusal (an insert that does not fit) shows no default: the lock panel says it there.
  r.vm.dismissToast('look');
  r.yields.layer.oninsert(key('hall.chest'), held);
  await settle();
  expect(looks()).toEqual([]);
  // A refusal with a text of its own: the den's replaces the default (its `look` follows `refused` in the same block).
  r.yields.layer.ontap(key('hall.to_den'));
  await settle();
  r.yields.layer.onuse(held, key('den.crate'));
  await settle();
  expect(looks()).toEqual(['den refuse']);
  r.yields.dispose();
});

// ---------------------------------------------------------------------------------------------------------------
// The screens diff (engine plan §8.1 point 10; GM3u): a panel's cues follow the screens stack, whoever pushed it

/** A panel cue of the screens diff. */
const isPanelCue = (e: CueEvent): boolean => e.cue.kind === 'ui-state' && (e.cue.name === 'panel-open' || e.cue.name === 'panel-close');
/** The panel cues the bus carried from the `from`-th cue on, as `name:panel`. */
const panelCues = (r: Rig, from: number): string[] =>
  r.cues.slice(from).flatMap((e) => (e.cue.kind === 'ui-state' && isPanelCue(e) ? [`${e.cue.name}:${e.cue.panel}`] : []));

test('yields: the screens diff emits panel-open and panel-close', async () => {
  const r = rig({ world: cueWorld() });
  await inHall(r);
  const step = async (run: () => void): Promise<string[]> => {
    const mark = r.cues.length;
    run();
    await settle();
    return panelCues(r, mark);
  };
  // The lock: one open at the tap that pushes its panel (the opener adds none of its own), one close at Back.
  expect(await step(() => r.yields.layer.ontap(key('hall.box')))).toEqual(['panel-open:lock']);
  expect(await step(() => r.screens.back())).toEqual(['panel-close:lock']);
  // The inventory and the reader over it: each its own; the reader's close leaves the inventory open.
  expect(await step(() => r.yields.layer.ontap(key('hall.letter')))).toEqual([]);
  expect(await step(() => r.yields.layer.oninventory())).toEqual(['panel-open:inventory']);
  expect(await step(() => r.yields.layer.onread('letter' as DocId))).toEqual(['panel-open:document']);
  expect(await step(() => r.yields.layer.onclose())).toEqual(['panel-close:document']);
  expect(await step(() => r.screens.back())).toEqual(['panel-close:inventory']);
  // An exploration puzzle is no screens-diff panel: its frame's appearance is yields' own `panel-open` (GM3p, from
  // the write that shows it), and its X8 Back adds none (its leave is its end cue). The hint ladder over it is one (its
  // live target is HintLadder's marker).
  expect(await step(() => r.yields.layer.ontap(key('hall.chest')))).toEqual(['panel-open:puzzle']);
  expect(r.puzzle.frame?.mode).toBe('explore');
  expect(await step(() => r.yields.host.onhint())).toEqual(['panel-open:hints']);
  expect(await step(() => r.screens.back())).toEqual(['panel-close:hints']);
  expect(await step(() => r.screens.back())).toEqual([]);
  expect(r.vm.screens.overlays).toEqual([]);
  // Every panel cue is the panel's own: no box (the stage finds the panel by its marker).
  expect(r.cues.filter(isPanelCue).map((e) => e.box)).toEqual(Array.from({ length: 9 }, () => null));
  r.yields.dispose();
});

// ---------------------------------------------------------------------------------------------------------------
// The bar's taps during a batch (RULINGS 307, 308): through `h.tap` only while a batch moves the bar

/**
 * Game's `tap` as D7 has it (`game.ts`), installed on the rig's host: with an intent in flight a tap completes its
 * batch (here: releases the held one) and returns it; otherwise it runs `fn` as the intent, from a microtask, until it
 * settles. Counts the completions.
 */
function d7Tap(r: Rig): () => number {
  let busy: Promise<void> | null = null;
  let completions = 0;
  r.host.tap = (fn) => {
    if (busy !== null) {
      completions += 1;
      r.release();
      return busy;
    }
    const p = Promise.resolve().then(fn);
    const clear = (): void => {
      if (busy === tracked) {
        busy = null;
      }
    };
    const tracked: Promise<void> = p.then(clear, clear);
    busy = tracked;
    return p;
  };
  return () => completions;
}

/** Releases every held batch, one at a time, until the scene is at rest. */
async function atRest(r: Rig): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    r.release();
    await settle();
  }
}

/** What the bar's taps left: the room, the flag, the panel, the overlays, the panel and reveal cues since `mark`. */
const barState = (r: Rig, mark: number): unknown[] => [
  roomOf(r),
  r.explore.inView,
  r.explore.panel,
  r.vm.screens.overlays.map((s) => s.kind),
  r.cues.slice(mark).flatMap((e) => (e.cue.kind !== 'ui-state' ? [] : e.cue.name === 'reveal' ? ['ui-state:reveal'] : e.cue.name === 'panel-open' ? [`panel-open:${e.cue.panel}`] : [])),
];

test('yields: a bar tap during a view change completes it and opens nothing', async () => {
  const r = rig({ world: viewWorld(), late: true });
  const completions = d7Tap(r);
  await inLateHall(r);
  r.yields.layer.ontap(key('hall.to_study'));
  await atRest(r);
  expect([roomOf(r), r.explore.inView, completions()]).toEqual(['study', false, 0]);
  // The zoom into the desk, held: the leave control has just come under the finger, so Inventory and Reveal only
  // complete the zoom (D7).
  let mark = r.cues.length;
  r.yields.layer.ontap(key('study.to_desk'));
  await settle();
  r.yields.layer.oninventory();
  r.yields.layer.onreveal();
  await settle();
  expect([...barState(r, mark), completions()]).toEqual(['desk', true, null, [], [], 2]);
  // The zoom-out by Back, held: the control has just gone.
  mark = r.cues.length;
  r.screens.back();
  await settle();
  r.yields.layer.oninventory();
  await settle();
  expect([...barState(r, mark), completions()]).toEqual(['study', false, null, [], [], 3]);
  // At rest the bar opens at once.
  mark = r.cues.length;
  r.yields.layer.oninventory();
  expect([...barState(r, mark), completions()]).toEqual(['study', false, { kind: 'inventory' }, ['inventory'], ['panel-open:inventory'], 3]);
  r.yields.dispose();
});

test('yields: a bar tap during an ordinary walk opens at once', async () => {
  const r = rig({ world: viewWorld(), late: true });
  const completions = d7Tap(r);
  await inLateHall(r);
  // The walk into the study, held on its load: the bar did not move, so a slow load never swallows the tap.
  const mark = r.cues.length;
  r.yields.layer.ontap(key('hall.to_study'));
  await settle();
  r.yields.layer.oninventory();
  expect([...barState(r, mark), completions()]).toEqual(['study', false, { kind: 'inventory' }, ['inventory'], ['panel-open:inventory'], 0]);
  // The batch was still running (waiting on its load, its move not yet played); released, it ends as usual.
  expect(keysOf(r, mark).filter((k) => k === 'ui-state:waiting' || k === 'ui-state:waited' || k.startsWith('move:'))).toEqual(['ui-state:waiting']);
  await atRest(r);
  expect(keysOf(r, mark).filter((k) => k === 'ui-state:waited' || k.startsWith('move:'))).toEqual(['ui-state:waited', 'move:walk']);
  r.yields.dispose();
});

// RULINGS 308's "while the layer was already shown": a batch that flips `inView` under a hidden layer had no bar on
// screen, so nothing slid under the finger and its bar taps open at once, its load-wait included.

test('yields: a bar tap during a resume into a view opens at once', async () => {
  const r = rig({ world: viewWorld() });
  await inHall(r);
  r.yields.layer.ontap(key('hall.to_study'));
  await settle();
  r.yields.layer.ontap(key('study.to_desk'));
  await settle();
  const inDesk = r.yields.world();
  r.yields.dispose();
  // A fresh session resumes into the desk: its room batch flips `inView` to true with no layer shown before it.
  const x = rig({ world: viewWorld(), late: true });
  const completions = d7Tap(x);
  x.yields.restore(inDesk, null, { kind: 'explore', section: MANOR });
  let resumed = false;
  const resuming = x.host.tap(() => x.yields.onYield({ kind: 'explore', section: MANOR })).then(() => {
    resumed = true;
  });
  await settle();
  const mark = x.cues.length;
  x.yields.layer.oninventory();
  expect([...barState(x, mark), completions(), resumed]).toEqual(['desk', true, { kind: 'inventory' }, ['inventory'], ['panel-open:inventory'], 0, false]);
  await atRest(x);
  await resuming;
  x.yields.dispose();
});

test('yields: a bar tap during a resume out of a view opens at once', async () => {
  const r = rig({ world: viewWorld(), late: true });
  const completions = d7Tap(r);
  await inLateHall(r);
  r.yields.layer.ontap(key('hall.to_study'));
  await atRest(r);
  const inStudy = r.yields.world();
  r.yields.layer.ontap(key('study.to_desk'));
  await atRest(r);
  expect([roomOf(r), r.explore.inView, completions()]).toEqual(['desk', true, 0]);
  // A live-session resume (a return to a save) into the study: `restore` hides the layer and keeps `inView` true, so
  // the resume's room batch flips it to false under a hidden layer.
  r.yields.restore(inStudy, null, { kind: 'explore', section: MANOR });
  let resumed = false;
  const resuming = r.host.tap(() => r.yields.onYield({ kind: 'explore', section: MANOR })).then(() => {
    resumed = true;
  });
  await settle();
  const mark = r.cues.length;
  r.yields.layer.oninventory();
  expect([...barState(r, mark), completions(), resumed]).toEqual(['study', false, { kind: 'inventory' }, ['inventory'], ['panel-open:inventory'], 0, false]);
  await atRest(r);
  await resuming;
  r.yields.dispose();
});

test('yields: a room batch that throws leaves the bar tap at once', async () => {
  const r = rig({ world: viewWorld(), late: true });
  const completions = d7Tap(r);
  const tap = r.host.tap;
  const errors: string[] = [];
  r.host.tap = (fn) =>
    tap(fn).catch((e: unknown) => {
      errors.push(String(e));
    });
  await inLateHall(r);
  r.yields.layer.ontap(key('hall.to_study'));
  await atRest(r);
  // The zoom into the desk, whose apply throws once (a bug in the scene): the batch that moved the bar rejects.
  const apply = r.host.apply;
  let fail = true;
  r.host.apply = async (visual, audio, started) => {
    if (fail) {
      fail = false;
      throw new Error('apply threw');
    }
    return apply(visual, audio, started);
  };
  r.yields.layer.ontap(key('study.to_desk'));
  await atRest(r);
  expect([roomOf(r), r.explore.inView, errors, completions()]).toEqual(['desk', true, ['Error: apply threw'], 0]);
  // Another intent in flight (a hint, a puzzle's open) and a bar tap meanwhile: no batch moves the bar now, so the tap
  // opens at once.
  let release: () => void = () => {};
  void r.host.tap(() => new Promise<void>((resolve) => (release = resolve)));
  await settle();
  const mark = r.cues.length;
  r.yields.layer.oninventory();
  expect([...barState(r, mark), completions()]).toEqual(['desk', true, { kind: 'inventory' }, ['inventory'], ['panel-open:inventory'], 0]);
  release();
  await settle();
  r.yields.dispose();
});

// ---------------------------------------------------------------------------------------------------------------
// GM3p: the puzzle cues (engine plan §8.1 "The frame's flags and its ends", point 11; §8.6 `frameShown`)

const PIECES = 'pieces' as PuzzleLocalId;
const CABINET = 'cabinet' as PuzzleLocalId;
/** A linear `order` puzzle over the cue world's three items, `maxAttempts` tries. */
const orderPuzzle = (maxAttempts: number | null): Json => ({
  type: 'order',
  title: txt('order'),
  prompt: txt('prompt'),
  closeup: null,
  params: { pieces: ['medal', 'key', 'coin'] },
  maxAttempts,
  giveUp: false,
  solution: [2, 0, 1],
  hints: [txt('hint')],
});
/** The cue world with an `order` puzzle of three tries and a code puzzle with no close-up that allows Give up. */
const puzzleWorld = (): WorldPublic => cueWorld({ pieces: orderPuzzle(3), cabinet: { ...code(null, null), giveUp: true } });

const WRONG: Result<AttemptResponse, ApiError> = { ok: true, value: { correct: false, solved: false, attemptsLeft: null, spent: false } };
const RIGHT: Result<AttemptResponse, ApiError> = { ok: true, value: { correct: true, solved: true, attemptsLeft: null, spent: false } };
const httpError = (status: number, retryAfter: number | null = null): Result<AttemptResponse, ApiError> => ({
  ok: false,
  error: { kind: 'http', status, code: null, body: null, retryAfter },
});

/** A promise the test settles. */
function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve: (v: T) => void = () => {};
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** A per-player `code` puzzle: the server draws its answer, so the source carries no solution of its own. */
const perPlayerCode = (closeup: string | null): Json => ({
  type: 'code',
  title: txt('code'),
  prompt: txt('prompt'),
  closeup,
  params: { dials: 4 },
  maxAttempts: null,
  giveUp: false,
  perPlayer: { positions: null, distinct: false, exclude: [] },
  hints: [txt('hint')],
});

const SAFE = 'safe' as PuzzleLocalId;

/** The manor with one per-player puzzle, `safe`, behind the hall's chest. */
function valuesWorld(): WorldPublic {
  const raw = {
    format: 1,
    items: { medal: { name: txt('Медаль'), desc: txt('d'), glyph: 'sun' } },
    docs: {},
    puzzles: { safe: perPlayerCode(null) },
    sections: {
      manor: {
        start: 'hall',
        bgm: null,
        rooms: {
          hall: { bg: 'hall', title: txt('Hall'), onEnter: [], hotspots: [box('chest', lockOf([], 'safe'))] },
        },
      },
    },
  };
  const r = decodeWorldSource(raw);
  if (!r.ok) {
    throw new Error(`invariant: the per-player fixture world decodes: ${JSON.stringify(r.error)}`);
  }
  // The runtime loads a DECODED public world (story/chapters.ts:138), which is where the decoder computes a per-player
  // puzzle's answer shape; `toPublic`'s emitted body carries none.
  const pub = decodeWorldPublic({ ...toPublic(r.value), version: '3333333333333333' });
  if (!pub.ok) {
    throw new Error(`invariant: the per-player fixture world decodes as public: ${JSON.stringify(pub.error)}`);
  }
  return pub.value;
}

/** The manor whose item description and document paragraph name the per-player puzzle `safe` (GM6c4 C1). */
function worldTextValuesWorld(): WorldPublic {
  const raw = {
    format: 1,
    items: { medal: { name: txt('Медаль'), desc: txt('Код: $code(safe).'), glyph: 'sun' } },
    docs: { diary: { title: txt('Дневник'), body: [txt('Код: $code(safe).'), txt('Без значения.')] } },
    puzzles: { safe: perPlayerCode(null) },
    sections: {
      manor: {
        start: 'hall',
        bgm: null,
        rooms: {
          hall: {
            bg: 'hall',
            title: txt('Hall'),
            onEnter: [],
            hotspots: [
              take('medal', 'medal', null),
              { id: 'diary', kind: 'take', rect: RECT, label: txt('diary'), gives: { doc: 'diary' }, prop: null, then: [] },
            ],
          },
        },
      },
    },
  };
  const r = decodeWorldSource(raw);
  if (!r.ok) {
    throw new Error(`invariant: the world-text fixture decodes: ${JSON.stringify(r.error)}`);
  }
  // As `valuesWorld`: the runtime loads a DECODED public world, which is where a per-player answer shape is computed.
  const pub = decodeWorldPublic({ ...toPublic(r.value), version: '4444444444444444' });
  if (!pub.ok) {
    throw new Error(`invariant: the world-text fixture decodes as public: ${JSON.stringify(pub.error)}`);
  }
  return pub.value;
}

/** The server's body of one per-player value: `1847` unless `over` says otherwise. */
const body = (run: number, over: Partial<PlayerValue> = {}): PlayerValue => ({ value: [1, 8, 4, 7], run, attemptsLeft: null, spent: false, ...over });
/** A `getValues` answer. */
const valuesOf = (v: Readonly<Record<string, PlayerValue>>): Result<ValuesResponse, ApiError> => ({ ok: true, value: { values: v } });
/** A `restartPuzzle` answer. */
const restarted = (v: PlayerValue): Result<PlayerValue, ApiError> => ({ ok: true, value: v });
/** The frame's own `puzzle:` cues from `from` on (the load hold's and the panel's `ui-state` cues aside). */
const puzzleKeys = (r: Rig, from = 0): string[] => frameKeys(r, from).filter((k) => k.startsWith('puzzle:'));
/** The server's status of `safe`: tier 1 unlocked with `text`, rendered for the run `run`. */
const safeStatus = (run: number, text: string): PuzzleStatus => ({
  puzzleId: 'ch1.safe',
  solved: false,
  hints: [
    { tier: 1, unlocked: true, text },
    { tier: 2, unlocked: false, text: null },
    { tier: 3, unlocked: false, text: null },
  ],
  valueRun: run,
});

/** The host chunk, deferred until the test lands it. */
const deferredHost = (): { loader: LazyChunks['puzzleHost']; land: () => void } => {
  const d = deferred<void>();
  return {
    loader: async () => {
      await d.promise;
      return { ok: true, value: HOST };
    },
    land: () => d.resolve(),
  };
};

/** The puzzle keys (and the frame's `ui-state` keys with their panel) the bus carried from `from` on. */
const frameKeys = (r: Rig, from = 0): string[] =>
  r.cues
    .slice(from)
    .flatMap((e) =>
      e.cue.kind === 'puzzle'
        ? [`puzzle:${e.cue.name}${e.cue.index === null ? '' : `@${e.cue.index}`}`]
        : e.cue.kind === 'ui-state' && e.cue.panel === 'puzzle'
          ? [`ui-state:${e.cue.name}@puzzle`]
          : [],
    );
/** App's frame layer shows the frame (§8.1 point 8): the host component, or the failed-host block. */
const shownIn = (v: ViewsAt): boolean => v.frame !== null && (v.host !== null || v.frame.loadFailed);

test('yields: a dial change emits puzzle input with its index', async () => {
  const r = rig();
  await r.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  const mark = r.cues.length;
  r.yields.host.onchange([0, 1, 0, 0]);
  r.yields.host.onchange([0, 1, 0, 0]); // the same answer: no change, no cue
  r.yields.host.onchange([2, 1, 0, 3]);
  expect(frameKeys(r, mark)).toEqual(['puzzle:input@1', 'puzzle:input@0', 'puzzle:input@3']);
  expect(r.cues.slice(mark).every((e) => e.cue.kind === 'puzzle' && e.cue.puzzle === DRAWER && e.box === null)).toBe(true);
  r.yields.dispose();
});

test('yields: a wrong attempt emits puzzle wrong and a solve emits puzzle solved', async () => {
  const r = rig({ attempts: [WRONG, RIGHT] });
  await r.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  let mark = r.cues.length;
  r.yields.host.ontry();
  await settle();
  expect(frameKeys(r, mark)).toEqual(['puzzle:checking', 'puzzle:wrong']);
  mark = r.cues.length;
  r.yields.host.ontry();
  await settle();
  // The end cue comes from the drop that ends the frame (`onEnd`), not from `attempted`, which never sees an ending answer.
  expect(frameKeys(r, mark)).toEqual(['puzzle:checking', 'puzzle:solved']);
  expect(r.puzzle.frame).toBeNull();
  r.yields.dispose();
});

test('yields: a last wrong attempt emits puzzle failed', async () => {
  const r = rig({ world: puzzleWorld(), attempts: [WRONG, WRONG, WRONG] });
  await r.yields.onYield({ kind: 'puzzle', puzzle: PIECES, then: AFTER });
  const id = r.puzzle.frame?.id;
  const mark = r.cues.length;
  for (let i = 0; i < 3; i += 1) {
    r.yields.host.ontry();
    await settle();
  }
  expect(frameKeys(r, mark)).toEqual(['puzzle:checking', 'puzzle:wrong', 'puzzle:checking', 'puzzle:wrong', 'puzzle:checking', 'puzzle:failed']);
  // Emitted while its frame was still on screen (the stage captures the wrapper inside the emit), then the frame goes.
  const at = r.cues.findIndex((e) => e.cue.kind === 'puzzle' && e.cue.name === 'failed');
  const v = r.views[at];
  expect([v?.frame?.id, v !== undefined && shownIn(v)]).toEqual([id, true]);
  expect(r.puzzle.frame).toBeNull();
  r.yields.dispose();
});

test('yields: a solve emits puzzle solved while its frame is shown', async () => {
  const r = rig({ world: puzzleWorld(), attempts: [RIGHT] });
  await r.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER });
  const id = r.puzzle.frame?.id;
  r.yields.host.ontry();
  await settle();
  const solved = r.cues.flatMap((e, i) => (e.cue.kind === 'puzzle' && e.cue.name === 'solved' ? [i] : []));
  expect(solved).toHaveLength(1);
  const v = r.views[solved[0] ?? -1];
  expect([v?.frame?.id, v !== undefined && shownIn(v)]).toEqual([id, true]);
  expect(r.puzzle.frame).toBeNull();
  r.yields.dispose();
});

test('yields: a give-up and an X8 close emit puzzle closed', async () => {
  // A linear give-up (the session ends `abandoned`; its drop's cue is `closed`).
  const r = rig({ world: puzzleWorld() });
  await r.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER });
  let mark = r.cues.length;
  r.yields.host.ongiveup();
  await settle();
  expect(frameKeys(r, mark)).toEqual(['puzzle:closed']);
  expect(r.puzzle.frame).toBeNull();
  r.yields.dispose();
  // An exploration puzzle's X8 Back with nothing in flight: one close, one motion.
  const x = rig({ world: cueWorld() });
  await inHall(x);
  x.yields.layer.ontap(key('hall.chest'));
  await settle();
  expect(x.puzzle.frame?.mode).toBe('explore');
  mark = x.cues.length;
  x.screens.back();
  await settle();
  expect(frameKeys(x, mark)).toEqual(['puzzle:closed']);
  expect(x.puzzle.frame).toBeNull();
  x.yields.dispose();
});

test("yields: every frame's appearance plays one panel-open", async () => {
  const opens = (r: Rig, from: number): number =>
    r.cues.slice(from).filter((e) => e.cue.kind === 'ui-state' && e.cue.name === 'panel-open' && e.cue.panel === 'puzzle').length;
  // A linear frame whose type chunk is still loading (the host already in): it shows at its write, once.
  const ui = deferred<void>();
  const r = rig({
    loaders: {
      puzzleUi: async () => {
        await ui.promise;
        return { ok: true, value: TYPE_UI };
      },
    },
  });
  r.puzzle.host = HOST;
  const opening = r.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  await settle();
  expect(opens(r, 0)).toBe(1);
  ui.resolve();
  await opening;
  expect(opens(r, 0)).toBe(1);
  r.yields.dispose();
  // An exploration frame: one, from the write that shows it (the screens diff does not speak for `puzzle`).
  const x = rig({ world: cueWorld() });
  await inHall(x);
  const mark = x.cues.length;
  x.yields.layer.ontap(key('hall.chest'));
  await settle();
  expect(x.puzzle.frame?.mode).toBe('explore');
  expect(opens(x, mark)).toBe(1);
  x.yields.dispose();
  // GM8h (C-16): a device's arrival in its room, one too (its bar is a panel), from the chunk write that shows it.
  const d = deviceRig('dials');
  await inHall(d);
  const arriving = d.cues.length;
  d.yields.layer.ontap(key('hall.to_panel'));
  await settle();
  expect([d.puzzle.frame?.presentation, opens(d, arriving)]).toEqual(['view', 1]);
  d.yields.dispose();
});

test('yields: an X8 Back hides the frame at once and a late correct answer still opens the lock', async () => {
  const answer = deferred<void>();
  const r = rig({ world: cueWorld(), attempts: [RIGHT], attemptGate: answer.promise });
  await inHall(r);
  r.yields.layer.ontap(key('hall.chest'));
  await settle();
  expect([r.puzzle.frame?.mode, r.stage().cg]).toEqual(['explore', 'drawer_close']);
  r.yields.host.ontry(); // the attempt is in flight
  await settle();
  const mark = r.cues.length;
  r.screens.back();
  await settle();
  // At the Back: the frame is gone, it irises out once, and the close-up fades out.
  expect(r.puzzle.frame).toBeNull();
  expect(frameKeys(r, mark)).toEqual(['puzzle:closed']);
  expect(r.stage().cg).toBeNull();
  const back = r.cues.length;
  answer.resolve();
  await settle();
  // The late answer opens the lock in the room, with no second frame motion.
  expect(r.yields.world().puzzles[DRAWER]?.outcome).toBe('solved');
  expect(frameKeys(r, back)).toEqual([]);
  expect(r.cues.slice(back).filter(isPanelCue)).toEqual([]);
  r.yields.dispose();
});

test("yields: a frame's appearance is emitted by the write that shows it", async () => {
  const host = deferredHost();
  const r = rig({ world: puzzleWorld(), loaders: { puzzleHost: host.loader } });
  // The first frame of the page: its write shows nothing (no host), the chunk write shows it.
  const opening = r.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER });
  await settle();
  expect(frameKeys(r)).toEqual(['ui-state:waiting@puzzle']);
  let mark = r.cues.length;
  host.land();
  await opening;
  expect(frameKeys(r, mark)).toEqual(['ui-state:waited@puzzle', 'ui-state:panel-open@puzzle', 'puzzle:opened']);
  // A second open with the host in: the frame write shows it.
  r.yields.disposePuzzle();
  const ui = deferred<void>();
  r.host.chunks.puzzleUi = async () => {
    await ui.promise;
    return { ok: true, value: TYPE_UI };
  };
  mark = r.cues.length;
  const second = r.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER });
  await settle();
  expect(frameKeys(r, mark)).toEqual(['ui-state:panel-open@puzzle', 'ui-state:waiting@puzzle']);
  ui.resolve();
  await second;
  expect(frameKeys(r, mark)).toEqual(['ui-state:panel-open@puzzle', 'ui-state:waiting@puzzle', 'ui-state:waited@puzzle', 'puzzle:opened']);
  r.yields.dispose();
  // A frame that opens waiting (its `busy` set through the store before the chunk lands, as per-player's values wait
  // does): its appearance breathes at once.
  const waitHost = deferredHost();
  const w = rig({ world: puzzleWorld(), loaders: { puzzleHost: waitHost.loader } });
  const waiting = w.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER });
  await settle();
  const f = w.puzzle.frame;
  w.puzzle.frame = f === null ? null : { ...f, busy: true, line: 'checking' };
  mark = w.cues.length;
  waitHost.land();
  await waiting;
  expect(frameKeys(w, mark)).toEqual(['ui-state:waited@puzzle', 'ui-state:panel-open@puzzle', 'puzzle:checking', 'puzzle:opened']);
  w.yields.dispose();
  // A host that fails: the failed-host block shows, then its notice wobbles.
  const failed = rig({ world: puzzleWorld(), loaders: { puzzleHost: async () => ({ ok: false, error: { kind: 'chunk', detail: 'offline' } }) } });
  await failed.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER });
  expect(frameKeys(failed)).toEqual(['ui-state:waiting@puzzle', 'ui-state:waited@puzzle', 'ui-state:panel-open@puzzle', 'puzzle:load-failed']);
  expect([failed.puzzle.host, failed.puzzle.frame?.loadFailed]).toEqual([null, true]);
  failed.yields.dispose();
  // GM8h: the session's first device, at its room's arrival: its write shows nothing (no host), the chunk write shows its
  // bar.
  const deviceHost = deferredHost();
  const v = deviceRig('dials', { loaders: { puzzleHost: deviceHost.loader } });
  await inHall(v);
  mark = v.cues.length;
  v.yields.layer.ontap(key('hall.to_panel'));
  await settle();
  expect([v.puzzle.frame?.presentation, frameKeys(v, mark)]).toEqual(['view', ['ui-state:waiting@puzzle']]);
  mark = v.cues.length;
  deviceHost.land();
  await settle();
  expect(frameKeys(v, mark)).toEqual(['ui-state:waited@puzzle', 'ui-state:panel-open@puzzle', 'puzzle:opened']);
  v.yields.dispose();
  // Every frame cue of the five opens was emitted with its frame on screen.
  for (const x of [r, w, failed, v]) {
    const unshown = x.cues.flatMap((e, i) => {
      const v = x.views[i];
      const frameCue = e.cue.kind === 'puzzle' || (e.cue.kind === 'ui-state' && e.cue.panel === 'puzzle' && e.cue.name === 'panel-open');
      return frameCue && v !== undefined && !shownIn(v) ? [keyOf(e.cue)] : [];
    });
    expect(unshown).toEqual([]);
  }
});

test('yields: a frame that never showed plays no cue', async () => {
  // An X8 Back, a restore and a chapter change, each before the first host chunk lands: only the load hold ends.
  const drops: ReadonlyArray<readonly [string, (r: Rig) => void]> = [
    ['an X8 Back', (r) => r.screens.back()],
    ['a restore', (r) => r.yields.restore(EMPTY_WORLD_STATE, null, null)],
    ['a chapter change', (r) => r.yields.chapterChanged(EMPTY_WORLD_STATE)],
  ];
  for (const [name, drop] of drops) {
    const host = deferredHost();
    const r = rig({ world: cueWorld(), loaders: { puzzleHost: host.loader } });
    await inHall(r);
    const mark = r.cues.length;
    r.yields.layer.ontap(key('hall.chest'));
    await settle();
    expect(r.puzzle.frame?.mode, name).toBe('explore');
    drop(r);
    await settle();
    host.land();
    await settle();
    expect(frameKeys(r, mark), name).toEqual(['ui-state:waiting@puzzle', 'ui-state:waited@puzzle']);
    // The dropped open's late chunk result writes nothing.
    expect([r.puzzle.frame, r.puzzle.host], name).toEqual([null, null]);
    r.yields.dispose();
  }
});

test('yields: the host hears every change of the shown frame', async () => {
  const host = deferredHost();
  const r = rig({ world: puzzleWorld(), loaders: { puzzleHost: host.loader } });
  const heard: Array<{ id: number } | null> = [];
  r.host.frameShown = (f) => heard.push(f === null ? null : { id: f.id });
  await inHall(r);
  // Nothing until the frame is on screen.
  r.yields.layer.ontap(key('hall.chest'));
  await settle();
  const first = r.puzzle.frame?.id ?? -1;
  expect(heard).toEqual([]);
  host.land();
  await settle();
  expect(heard).toEqual([{ id: first }]);
  // An X8 Back takes it off; a reopen (the host now in) shows the next at its write; a restore takes it off.
  r.screens.back();
  await settle();
  r.yields.layer.ontap(key('hall.chest'));
  await settle();
  const second = r.puzzle.frame?.id ?? -1;
  r.yields.restore(EMPTY_WORLD_STATE, null, null);
  await settle();
  await r.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER });
  const third = r.puzzle.frame?.id ?? -1;
  r.yields.dispose();
  expect(heard).toEqual([{ id: first }, null, { id: second }, null, { id: third }, null]);
  // A frame that never appeared reports nothing.
  const late = deferredHost();
  const x = rig({ world: cueWorld(), loaders: { puzzleHost: late.loader } });
  const none: unknown[] = [];
  x.host.frameShown = (f) => none.push(f);
  await inHall(x);
  x.yields.layer.ontap(key('hall.chest'));
  await settle();
  x.screens.back();
  late.land();
  await settle();
  x.yields.dispose();
  expect(none).toEqual([]);
  // An X8 Back over an attempt in flight: the session ends with the late answer, the frame left at the Back.
  const answer = deferred<void>();
  const y = rig({ world: cueWorld(), attempts: [RIGHT], attemptGate: answer.promise });
  const atBack: Array<{ id: number } | null> = [];
  y.host.frameShown = (f) => atBack.push(f === null ? null : { id: f.id });
  await inHall(y);
  y.yields.layer.ontap(key('hall.chest'));
  await settle();
  const shown = y.puzzle.frame?.id ?? -1;
  y.yields.host.ontry();
  await settle();
  y.screens.back();
  await settle();
  expect(atBack).toEqual([{ id: shown }, null]);
  answer.resolve();
  await settle();
  y.yields.dispose();
  expect(atBack).toEqual([{ id: shown }, null]);
  // GM8h: a device view's bar never reports (it covers nothing; only a frame that covers the stage does), from its
  // arrival through its session's end.
  const d = deviceRig('dials');
  const device: unknown[] = [];
  d.host.frameShown = (f) => device.push(f);
  await atDevice(d);
  expect(device).toEqual([]);
  // Non-vacuous: the device is on screen in its room, its host in.
  expect([d.puzzle.frame?.presentation, d.puzzle.host]).toEqual(['view', HOST]);
  d.yields.dispose();
  expect(device).toEqual([]);
});

test('yields: every attempt starts through post', () => {
  // The one attempt starter (per-player R-E28): `session.attempt(` occurs once in the runtime, inside `const post`.
  const sites = [...runtimeSource.matchAll(/\.session\.attempt\(/g)].map((m) => m.index);
  expect(sites).toHaveLength(1);
  const start = runtimeSource.indexOf('  const post = ');
  const end = runtimeSource.indexOf('\n  };\n', start);
  expect(start).toBeGreaterThan(-1);
  expect(sites[0]).toBeGreaterThan(start);
  expect(sites[0]).toBeLessThan(end);
});

test('yields: an offline reply and each countdown second emit their cues', async () => {
  const r = rig({ world: puzzleWorld(), attempts: [{ ok: false, error: { kind: 'network', detail: 'down' } }, httpError(403), httpError(429, 3)] });
  await r.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER });
  const mark = r.cues.length;
  r.yields.host.ontry();
  await settle();
  r.yields.host.ontry();
  await settle();
  expect(frameKeys(r, mark)).toEqual(['puzzle:checking', 'puzzle:offline', 'puzzle:checking', 'puzzle:offline']);
  const limit = r.cues.length;
  r.yields.host.ontry();
  await settle();
  // One cue per second, its index the seconds left.
  expect(frameKeys(r, limit)).toEqual(['puzzle:checking', 'puzzle:rate-limited@3']);
  r.clock.advance(1000);
  expect(frameKeys(r, limit)).toEqual(['puzzle:checking', 'puzzle:rate-limited@3', 'puzzle:rate-limited@2']);
  r.clock.advance(1000);
  expect(frameKeys(r, limit).slice(-1)).toEqual(['puzzle:rate-limited@1']);
  expect(r.puzzle.frame?.retryAfter).toBe(1);
  r.yields.dispose();
});

test('yields: a countdown that ends with nothing to post emits puzzle ready', async () => {
  const r = rig({ world: puzzleWorld(), attempts: [httpError(429, 3)] });
  await r.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER });
  r.yields.host.ontry();
  await settle();
  const mark = r.cues.length;
  r.clock.advance(3000);
  await settle();
  expect(frameKeys(r, mark)).toEqual(['puzzle:rate-limited@2', 'puzzle:rate-limited@1', 'puzzle:ready']);
  expect([r.puzzle.frame?.line, r.puzzle.frame?.retryAfter, r.calls.attempts]).toEqual(['idle', null, 1]);
  r.clock.advance(5000);
  expect(frameKeys(r, mark)).toHaveLength(3);
  r.yields.dispose();
  // Per-player (C3): the zero branch takes the frame's values patch with the one cue.
  const p = rig({ world: valuesWorld(), attempts: [httpError(429, 2)] });
  p.yields.chapterEntered();
  p.values[0]?.answer(valuesOf({ safe: body(3, { attemptsLeft: 3 }) }));
  await settle();
  void p.yields.onYield({ kind: 'puzzle', puzzle: SAFE, then: AFTER });
  await settle();
  p.yields.host.ontry(); // the 429 starts the countdown
  await settle();
  p.yields.activated(); // a refetch while the countdown owns the frame
  p.values[1]?.answer(valuesOf({ safe: body(3, { attemptsLeft: 2 }) }));
  await settle();
  const at = p.cues.length;
  p.clock.advance(2000);
  await settle();
  expect(puzzleKeys(p, at)).toEqual(['puzzle:rate-limited@1', 'puzzle:ready@2']);
  expect([p.puzzle.frame?.line, p.puzzle.frame?.attemptsLeft, p.puzzle.frame?.retryAfter, p.calls.attempts]).toEqual(['idle', 2, null, 1]);
  p.yields.dispose();
});

test('yields: a countdown that ends on a frame showing its attempts plays ready with them', async () => {
  // 08a: `index` = the attempts left when the frame shows them (`frame.attemptsLeft`); a 429 keeps them.
  const r = rig({ world: puzzleWorld(), attempts: [httpError(429, 1)] });
  await r.yields.onYield({ kind: 'puzzle', puzzle: PIECES, then: AFTER });
  expect(r.puzzle.frame?.attemptsLeft, 'the frame shows its attempts').toBe(3);
  r.yields.host.ontry();
  await settle();
  expect([r.calls.attempts, r.puzzle.frame?.line, r.puzzle.frame?.attemptsLeft]).toEqual([1, 'rate-limited', 3]);
  const mark = r.cues.length;
  r.clock.advance(1000);
  await settle();
  expect(frameKeys(r, mark)).toEqual(['puzzle:ready@3']);
  expect([r.puzzle.frame?.line, r.puzzle.frame?.attemptsLeft]).toEqual(['idle', 3]);
  r.yields.dispose();
});

test('yields: a check that ends with no outcome returns the frame to idle with puzzle ready', async () => {
  // `attempt()` refuses an answer of the wrong shape (`invalid`) before any request: an order of one piece of three.
  const r = rig({ world: puzzleWorld() });
  await r.yields.onYield({ kind: 'puzzle', puzzle: PIECES, then: AFTER });
  r.yields.host.onchange([0]);
  const mark = r.cues.length;
  r.yields.host.ontry();
  await settle();
  expect(frameKeys(r, mark)).toEqual(['puzzle:checking', 'puzzle:ready@3']);
  expect([r.puzzle.frame?.line, r.puzzle.frame?.busy, r.calls.attempts]).toEqual(['idle', false, 0]);
  r.yields.dispose();
});

test('yields: a busy reply leaves the frame to the attempt in flight', async () => {
  const answer = deferred<void>();
  const r = rig({ world: puzzleWorld(), attempts: [WRONG], attemptGate: answer.promise });
  await r.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER });
  r.yields.host.ontry(); // in flight
  await settle();
  // The frame shown as idle again (a write this lane does not make), so a second Try reaches the session: `busy`.
  const f = r.puzzle.frame;
  r.puzzle.frame = f === null ? null : { ...f, busy: false, line: 'idle' };
  r.yields.host.ontry();
  const checking = r.puzzle.frame;
  const mark = r.cues.length;
  await settle();
  expect([r.calls.attempts, r.puzzle.frame === checking, r.puzzle.frame?.busy]).toEqual([1, true, true]);
  expect(frameKeys(r, mark)).toEqual([]);
  // The attempt in flight settles it.
  answer.resolve();
  await settle();
  expect([r.puzzle.frame?.line, r.puzzle.frame?.busy]).toEqual(['wrong', false]);
  r.yields.dispose();
  // Per-player (C3, M-P8f): the attempt in flight owns the frame - a store change while it runs writes nothing, and
  // that attempt's own reply settles the frame once.
  const held = deferred<void>();
  const p = rig({ world: valuesWorld(), attempts: [{ ok: true, value: { correct: false, solved: false, attemptsLeft: 2, spent: false } }], attemptGate: held.promise });
  p.yields.chapterEntered();
  p.values[0]?.answer(valuesOf({ safe: body(3, { attemptsLeft: 3 }) }));
  await settle();
  void p.yields.onYield({ kind: 'puzzle', puzzle: SAFE, then: AFTER });
  await settle();
  p.yields.host.ontry(); // in flight
  await settle();
  const pf = p.puzzle.frame;
  p.puzzle.frame = pf === null ? null : { ...pf, busy: false, line: 'idle' };
  p.yields.host.ontry(); // reaches the session: busy
  await settle();
  const at = p.cues.length;
  p.yields.activated(); // a store change while the attempt in flight owns the frame
  p.values[1]?.answer(valuesOf({ safe: body(3, { attemptsLeft: 2 }) }));
  await settle();
  expect(puzzleKeys(p, at)).toEqual([]);
  held.resolve();
  await settle();
  expect([p.calls.attempts, p.puzzle.frame?.line, p.puzzle.frame?.attemptsLeft]).toEqual([1, 'wrong', 2]);
  expect(puzzleKeys(p, at)).toEqual(['puzzle:wrong']);
  p.yields.dispose();
});

// ---------------------------------------------------------------------------------------------------------------
// GM7r: a reach type posts its reported canonical answer (engine plan §7.4, §7.5 "Posting per reply kind")

/**
 * A fixture overlay reach type outside PUZZLE_TYPES (the registry pins of §7.1 kept: a reach type has no posted wrong):
 * three cells of 0..3, all 0 at the start. The type UI draws an answer and reports its canonical form.
 */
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
/** The registry the reach rigs pass as `h.puzzleTypes` (and decode their world with). */
const REACH_TYPES: PuzzleTypes = [...PUZZLE_TYPES, TRACE];
const TRACE_PZ = 'trace' as PuzzleLocalId;
const GATE = 'gate' as PuzzleLocalId;
/** The drawn answer that reaches, and its canonical form (distinct, so a post of the drawn answer is seen). */
const DRAWN: readonly number[] = [1, 2, 3];
const CANONICAL: readonly number[] = [3, 2, 1];
/** The cue world with the puzzle `trace` of the fixture reach type, `maxAttempts` tries. */
const reachWorld = (maxAttempts: number | null = null): WorldPublic =>
  cueWorld(
    {
      trace: {
        type: 'trace',
        title: txt('trace'),
        prompt: txt('prompt'),
        closeup: null,
        params: { cells: 3 },
        maxAttempts,
        giveUp: false,
        solution: [...CANONICAL],
        hints: [txt('hint')],
      },
    },
    { types: REACH_TYPES },
  );

test('session: a reach puzzle posts once per solve and none per stroke', async () => {
  // The fixture reach type opens through `h.puzzleTypes`. Its strokes post nothing; the type UI's report posts its
  // canonical answer, not the drawn one, once; a report while that post is in flight posts nothing more.
  const answer = deferred<void>();
  const r = rig({ world: reachWorld(), puzzleTypes: REACH_TYPES, attempts: [RIGHT], attemptGate: answer.promise });
  await r.yields.onYield({ kind: 'puzzle', puzzle: TRACE_PZ, then: AFTER });
  expect(r.puzzle.frame?.type).toBe('trace');
  expect(r.puzzle.frame?.awaiting, 'a reach frame opens with nothing reached: Try off').toBe(false);
  r.yields.host.onchange([1, 0, 0]);
  r.yields.host.onchange([1, 2, 0]);
  r.yields.host.onchange([...DRAWN]);
  await settle();
  expect(r.posted).toEqual([]);
  r.yields.host.onreach?.(CANONICAL);
  r.yields.host.onreach?.(CANONICAL);
  await settle();
  expect(r.posted).toEqual([CANONICAL]);
  answer.resolve();
  await settle();
  expect([r.puzzle.frame, r.yields.world().puzzles[TRACE_PZ]?.outcome]).toEqual([null, 'solved']);
  // A commit frame ignores a report: nothing posts and the frame does not wait.
  await r.yields.onYield({ kind: 'puzzle', puzzle: GATE, then: AFTER });
  expect(r.puzzle.frame?.type).toBe('code');
  expect(r.puzzle.frame?.awaiting, 'a commit frame keeps Try as built').toBeNull();
  r.yields.host.onreach?.([1, 1, 1, 1]);
  await settle();
  expect([r.posted, r.puzzle.frame?.busy]).toEqual([[CANONICAL], false]);
  r.yields.dispose();
});

/** A reach rig whose frame is open, drawn to its reaching answer and reported: its post is the one in flight. */
async function reachedAndPosted(attempts: Array<Result<AttemptResponse, ApiError>>): Promise<Rig> {
  const r = rig({ world: reachWorld(), puzzleTypes: REACH_TYPES, attempts });
  await r.yields.onYield({ kind: 'puzzle', puzzle: TRACE_PZ, then: AFTER });
  r.yields.host.onchange([...DRAWN]);
  r.yields.host.onreach?.(CANONICAL);
  return r;
}

test('yields: a reached answer answered offline posts again on Try', async () => {
  // `network` leaves the reached answer awaiting (engine plan §7.5): the frame's Try re-posts it.
  const r = await reachedAndPosted([NETWORK, NETWORK]);
  await settle();
  const f = r.puzzle.frame;
  expect([f?.line, f?.awaiting, f?.busy, f?.retryAfter]).toEqual(['offline', true, false, null]);
  r.yields.host.ontry();
  await settle();
  expect(r.posted).toEqual([CANONICAL, CANONICAL]);
  r.yields.dispose();
});

test('yields: a rate-limited reach post posts again when the countdown ends', async () => {
  const r = await reachedAndPosted([httpError(429, 2), NETWORK]);
  await settle();
  expect([r.puzzle.frame?.line, r.puzzle.frame?.retryAfter]).toEqual(['rate-limited', 2]);
  r.clock.advance(1000);
  expect(r.posted).toEqual([CANONICAL]);
  // The zero posts the reached answer once more.
  r.clock.advance(1000);
  expect([r.posted, r.puzzle.frame?.line]).toEqual([[CANONICAL, CANONICAL], 'checking']);
  r.yields.dispose();
});

test("yields: a countdown's end emits puzzle checking when it re-posts and puzzle ready when it does not", async () => {
  // Exactly one cue at each zero (engine plan §7.5 round 6), read synchronously after the tick, before any reply.
  const r = await reachedAndPosted([httpError(429, 1), httpError(429, 1)]);
  await settle();
  let mark = r.cues.length;
  r.clock.advance(1000);
  expect(frameKeys(r, mark), 'the reached answer awaits: the zero re-posts it').toEqual(['puzzle:checking']);
  expect(r.posted).toEqual([CANONICAL, CANONICAL]);
  await settle(); // the re-post is answered 429 again
  r.yields.host.onchange([1, 2, 0]); // a move away during the wait
  mark = r.cues.length;
  r.clock.advance(1000);
  expect(frameKeys(r, mark), 'nothing awaits: the zero posts nothing').toEqual(['puzzle:ready']);
  expect(r.posted).toEqual([CANONICAL, CANONICAL]);
  r.yields.dispose();
});

test('yields: a move away from a reached answer cancels its pending post', async () => {
  const r = await reachedAndPosted([NETWORK]);
  await settle();
  expect(r.puzzle.frame?.line).toBe('offline');
  const mark = r.cues.length;
  r.yields.host.onchange([1, 2, 0]);
  // Diffed against the drawn answer the frame shows, not the canonical one the session posted (Q6).
  expect(frameKeys(r, mark)).toEqual(['puzzle:input@2']);
  expect(r.puzzle.frame?.awaiting).toBe(false);
  // Try posts nothing until the answer is reached again.
  r.yields.host.ontry();
  await settle();
  expect(r.posted).toEqual([CANONICAL]);
  r.yields.dispose();
});

test('yields: a dial change on a commit frame is no move away - awaiting stays null', async () => {
  // Only a reach frame moves away (D8); a commit frame keeps `awaiting: null` (D10), so its Try stays as built.
  const r = rig();
  await r.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  expect(r.puzzle.frame?.awaiting).toBeNull();
  r.yields.host.onchange([2, 1, 0, 3]);
  expect(r.puzzle.frame?.awaiting).toBeNull();
  r.yields.dispose();
});

test('yields: a second report while the reached answer posts plays no second reached', async () => {
  // `puzzle:reached` marks the edge into reached (D3): a report while already reached and in flight re-plays nothing,
  // keeps the frame awaiting and posts nothing more.
  const answer = deferred<void>();
  const r = rig({ world: reachWorld(), puzzleTypes: REACH_TYPES, attempts: [RIGHT], attemptGate: answer.promise });
  await r.yields.onYield({ kind: 'puzzle', puzzle: TRACE_PZ, then: AFTER });
  r.yields.host.onchange([...DRAWN]);
  r.yields.host.onreach?.(CANONICAL);
  const mark = r.cues.length;
  r.yields.host.onreach?.(CANONICAL);
  await settle();
  expect(frameKeys(r, mark)).toEqual([]);
  expect(r.puzzle.frame?.awaiting).toBe(true);
  expect(r.posted).toEqual([CANONICAL]);
  answer.resolve();
  await settle();
  r.yields.dispose();
});

test('yields: a mismatch resets the device and shows the update toast', async () => {
  // A wrong reply to a reach post (engine plan §7.4): the device returns to its start answer with its one cue,
  // `puzzle:reset`, which ends the answer hold; the sticky update toast and a console line follow. Nothing was counted:
  // no attempt in the world, no autosave, no report, and a Try afterwards posts nothing.
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const answer = deferred<void>();
    const r = rig({ world: reachWorld(2), puzzleTypes: REACH_TYPES, attempts: [WRONG], attemptGate: answer.promise });
    await r.yields.onYield({ kind: 'puzzle', puzzle: TRACE_PZ, then: AFTER });
    const saves = (): number => r.log.filter((l) => l === 'autosave').length;
    const before = { saves: saves(), events: r.events.length };
    let mark = r.cues.length;
    await script('a mismatch', r, [
      ['the stroke that reaches', () => r.yields.host.onchange([...DRAWN]), []],
      ['onreach posts', () => r.yields.host.onreach?.(CANONICAL), ['+answer']],
      [
        'the reply',
        () => {
          mark = r.cues.length;
          answer.resolve();
        },
        ['-answer'],
      ],
    ]);
    expect(frameKeys(r, mark)).toEqual(['puzzle:reset']);
    const f = r.puzzle.frame;
    expect(f === null ? null : { answer: f.answer, awaiting: f.awaiting, busy: f.busy, line: f.line, attemptsLeft: f.attemptsLeft }).toEqual({
      answer: [0, 0, 0],
      awaiting: false,
      busy: false,
      line: 'idle',
      attemptsLeft: 2,
    });
    expect(r.vm.toasts).toEqual([{ kind: 'note', key: 'mech.content_updated', message: mechT('ru', 'mech.content_updated'), sticky: true }]);
    expect(errors.mock.calls).toEqual([['yields: reach-mismatch', 'trace']]);
    expect([saves(), r.events.length, r.yields.world().puzzles[TRACE_PZ]?.attempts ?? 0]).toEqual([before.saves, before.events, 0]);
    r.yields.host.ontry();
    await settle();
    expect(r.posted).toEqual([CANONICAL]);
    r.yields.dispose();
  } finally {
    errors.mockRestore();
  }
});

// ---------------------------------------------------------------------------------------------------------------
// GM3p: the hint ladder has one writer, and every answer plays its cue (engine plan §8.1 "The hint ladder")

/** The drawer's status: tier 1 unlocked, tiers 2 and 3 to spend on. */
const LADDER_STATUS: PuzzleStatus = {
  puzzleId: 'ch1.drawer',
  solved: false,
  hints: [
    { tier: 1, unlocked: true, text: 'one' },
    { tier: 2, unlocked: false, text: null },
    { tier: 3, unlocked: false, text: null },
  ],
  valueRun: null,
};

/** A hint port whose `use` answers with the next queued result (a spend by default), after its gate. */
function ladderPort(balance: number) {
  const state = { balance, gate: Promise.resolve() as Promise<void> };
  const results: Array<Result<{ text: string; balance: number }, HintPortError>> = [];
  const port: HintPort = {
    balance: () => state.balance,
    tierCost: () => 1,
    use: async () => {
      await state.gate;
      return results.shift() ?? { ok: true, value: { text: 'spent', balance: state.balance } };
    },
    getMore: () => {},
  };
  return { port, results, state };
}

/** The ladder's own cues after `from`: its hold's edges (`panel: 'hints'`) and its puzzle cues, with their index. */
const ladderKeys = (r: Rig, from: number): string[] =>
  r.cues.slice(from).flatMap((e) =>
    e.cue.kind === 'ui-state' && e.cue.panel === 'hints' && (e.cue.name === 'waiting' || e.cue.name === 'waited')
      ? [`ui-state:${e.cue.name}@hints`]
      : e.cue.kind === 'puzzle' && ['ladder', 'hint-shown', 'hint-failed', 'hint-renewing'].includes(e.cue.name)
        ? [`puzzle:${e.cue.name}${e.cue.index === null ? '' : `@${e.cue.index}`}`]
        : [],
  );

/** One step: what it runs (synchronously, or awaited when it answers a promise), the ladder after it, its cues. */
type LadderStep = readonly [name: string, run: () => unknown, ladder: { busy: boolean; failed: boolean } | null, cues: readonly string[]];

async function ladderSteps(r: Rig, steps: readonly LadderStep[]): Promise<void> {
  for (const [name, run, ladder, cues] of steps) {
    const mark = r.cues.length;
    const p = run();
    if (p instanceof Promise) {
      await p;
    }
    const l = r.puzzle.ladder;
    expect(l === null ? null : { busy: l.busy, failed: l.failed }, `${name}: the ladder`).toEqual(ladder);
    expect(ladderKeys(r, mark), `${name}: its cues`).toEqual(cues);
  }
}

test('yields: every hint-ladder answer plays its cue', async () => {
  // A ladder with a port: the status, a re-read, the uses and their answers, a wallet re-read, the sheet's close.
  const status = deferred<void>();
  const w = ladderPort(5);
  const r = rig({ status: LADDER_STATUS, statusGate: status.promise, hints: w.port });
  await r.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  const use = deferred<void>();
  const failedUse: Result<{ text: string; balance: number }, HintPortError> = { ok: false, error: { kind: 'network' } };
  await ladderSteps(r, [
    ['Hint', () => r.yields.host.onhint(), { busy: true, failed: false }, ['ui-state:waiting@hints']],
    ['the status answered', () => (status.resolve(), settle()), { busy: false, failed: false }, ['ui-state:waited@hints', 'puzzle:ladder']],
    ['a re-read of tier 1', () => r.yields.host.onusehint(1), { busy: false, failed: false }, ['puzzle:hint-shown@1']],
    ['a use of tier 2 starts', () => ((w.state.gate = use.promise), r.yields.host.onusehint(2)), { busy: true, failed: false }, ['ui-state:waiting@hints']],
    ['a second use while it runs (busy)', () => (r.yields.host.onusehint(2), settle()), { busy: true, failed: false }, []],
    ['the use answered', () => (use.resolve(), settle()), { busy: false, failed: false }, ['ui-state:waited@hints', 'puzzle:hint-shown@2', 'puzzle:ladder']],
    ['a use of tier 3 failed', () => (w.results.push(failedUse), r.yields.host.onusehint(3), settle()), { busy: false, failed: true }, ['ui-state:waiting@hints', 'ui-state:waited@hints', 'puzzle:hint-failed@3']],
    ['a re-read over the failed ladder', () => r.yields.host.onusehint(1), { busy: false, failed: false }, ['puzzle:hint-shown@1', 'puzzle:ladder']],
    ['tier 3 failed again', () => (w.results.push(failedUse), r.yields.host.onusehint(3), settle()), { busy: false, failed: true }, ['ui-state:waiting@hints', 'ui-state:waited@hints', 'puzzle:hint-failed@3']],
    ['a use starts over the failed ladder', () => ((w.state.gate = new Promise<void>(() => undefined)), r.yields.host.onusehint(3)), { busy: true, failed: true }, ['ui-state:waiting@hints']],
  ]);
  r.yields.dispose();
  // The no-text answers: each a waited and the ladder re-read, the alert cleared.
  for (const kind of ['insufficient', 'unavailable'] as const) {
    const n = ladderPort(5);
    const x = rig({ status: LADDER_STATUS, hints: n.port });
    await x.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
    x.yields.host.onhint();
    await settle();
    n.results.push({ ok: false, error: { kind } });
    await ladderSteps(x, [
      [`a use answered ${kind}`, () => (x.yields.host.onusehint(2), settle()), { busy: false, failed: false }, ['ui-state:waiting@hints', 'ui-state:waited@hints', 'puzzle:ladder']],
    ]);
    x.yields.dispose();
  }
  // The wallet re-read on a screens change: the balance moved (a pack bought over the ladder), then it did not.
  const m = ladderPort(5);
  const y = rig({ status: LADDER_STATUS, hints: m.port });
  await y.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  y.yields.host.onhint();
  await settle();
  await ladderSteps(y, [
    ['the wallet opens over the ladder', () => y.screens.push({ kind: 'wallet' }), { busy: false, failed: false }, []],
    ['the wallet closes with a new balance', () => ((m.state.balance = 9), y.screens.back()), { busy: false, failed: false }, ['puzzle:ladder']],
    ['the sheet closes, idle', () => y.screens.back(), null, []],
  ]);
  y.yields.dispose();
  // A status that fails, a Hint again over the failed ladder (the alert kept), and the sheet closed while it is busy.
  const again = deferred<void>();
  const f = rig({ statusGate: again.promise, hints: ladderPort(5).port });
  await f.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  await ladderSteps(f, [
    ['Hint', () => f.yields.host.onhint(), { busy: true, failed: false }, ['ui-state:waiting@hints']],
    ['the status failed', () => (again.resolve(), settle()), { busy: false, failed: true }, ['ui-state:waited@hints', 'puzzle:hint-failed']],
    ['Hint again over the failed ladder', () => f.yields.host.onhint(), { busy: true, failed: true }, ['ui-state:waiting@hints']],
    ['its status failed again', () => settle(), { busy: false, failed: true }, ['ui-state:waited@hints', 'puzzle:hint-failed']],
  ]);
  f.yields.dispose();
  const busyClose = rig({ statusGate: new Promise<void>(() => undefined), hints: ladderPort(5).port });
  await busyClose.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  await ladderSteps(busyClose, [
    ['Hint', () => busyClose.yields.host.onhint(), { busy: true, failed: false }, ['ui-state:waiting@hints']],
    ['the sheet closes while the status runs', () => busyClose.screens.back(), null, ['ui-state:waited@hints']],
  ]);
  busyClose.yields.dispose();
  // A drop of the frame over a busy ladder ends its hold.
  const dropped = rig({ statusGate: new Promise<void>(() => undefined), hints: ladderPort(5).port });
  await dropped.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  await ladderSteps(dropped, [
    ['Hint', () => dropped.yields.host.onhint(), { busy: true, failed: false }, ['ui-state:waiting@hints']],
    ['the frame dropped', () => dropped.yields.disposePuzzle(), null, ['ui-state:waited@hints']],
  ]);
  dropped.yields.dispose();
});

test('yields: a status that answers after Back leaves the ladder closed', async () => {
  const status = deferred<void>();
  const r = rig({ status: LADDER_STATUS, statusGate: status.promise, hints: ladderPort(5).port });
  await r.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  r.yields.host.onhint();
  r.screens.back(); // the sheet closes before the status answers
  expect(r.puzzle.ladder).toBeNull();
  const mark = r.cues.length;
  status.resolve();
  await settle();
  expect(r.puzzle.ladder).toBeNull();
  expect(ladderKeys(r, mark)).toEqual([]);
  r.yields.dispose();
});

test('yields: two Hint taps that share one status play its answer once', async () => {
  // The session's status is single-flight, and the Hint button stays enabled while it runs: a repeat tap shares the
  // request, takes only its hold's edge, and the one answer writes the ladder and plays its cue once (08a's table).
  const status = deferred<void>();
  const r = rig({ status: LADDER_STATUS, statusGate: status.promise, hints: ladderPort(5).port });
  await r.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  await ladderSteps(r, [
    ['Hint', () => r.yields.host.onhint(), { busy: true, failed: false }, ['ui-state:waiting@hints']],
    ['Hint again while the status runs', () => r.yields.host.onhint(), { busy: true, failed: false }, []],
    ['the status answered', () => (status.resolve(), settle()), { busy: false, failed: false }, ['ui-state:waited@hints', 'puzzle:ladder']],
  ]);
  expect(r.calls.status, 'one status request').toBe(1);
  r.yields.dispose();
  // Back, then Hint again while the same status still runs: its answer still plays once.
  const late = deferred<void>();
  const b = rig({ status: LADDER_STATUS, statusGate: late.promise, hints: ladderPort(5).port });
  await b.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  await ladderSteps(b, [
    ['Hint', () => b.yields.host.onhint(), { busy: true, failed: false }, ['ui-state:waiting@hints']],
    ['the sheet closes while the status runs', () => b.screens.back(), null, ['ui-state:waited@hints']],
    ['Hint again while it still runs', () => b.yields.host.onhint(), { busy: true, failed: false }, ['ui-state:waiting@hints']],
    ['the status answered', () => (late.resolve(), settle()), { busy: false, failed: false }, ['ui-state:waited@hints', 'puzzle:ladder']],
  ]);
  expect(b.calls.status, 'one status request').toBe(1);
  b.yields.dispose();
});

test('yields: two Hint taps that share one failed status play its failure once', async () => {
  // The failed answer likewise; a tap after it starts a new request with its own answer, and a repeat tap during
  // that one keeps the alert up (08a: a repeat Hint keeps `failed`).
  const again = deferred<void>();
  const f = rig({ statusGate: again.promise, hints: ladderPort(5).port });
  await f.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  await ladderSteps(f, [
    ['Hint', () => f.yields.host.onhint(), { busy: true, failed: false }, ['ui-state:waiting@hints']],
    ['Hint again while the status runs', () => f.yields.host.onhint(), { busy: true, failed: false }, []],
    ['the status failed', () => (again.resolve(), settle()), { busy: false, failed: true }, ['ui-state:waited@hints', 'puzzle:hint-failed']],
    ['Hint again over the failed ladder', () => f.yields.host.onhint(), { busy: true, failed: true }, ['ui-state:waiting@hints']],
    ['and once more while its status runs', () => f.yields.host.onhint(), { busy: true, failed: true }, []],
    ['its status failed again', () => settle(), { busy: false, failed: true }, ['ui-state:waited@hints', 'puzzle:hint-failed']],
  ]);
  expect(f.calls.status, 'one status request per answer').toBe(2);
  f.yields.dispose();
});

test('yields: a Hint tap while the ladder is busy only shows the ladder', async () => {
  // Q68: a Hint tap while a hint use is in flight starts no status request: the use's answer is the ladder's, with its
  // one cue (GM3p's I1 rule), and the tap only shows the sheet.
  const w = ladderPort(5);
  const r = rig({ status: LADDER_STATUS, hints: w.port });
  await r.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  r.yields.host.onhint();
  await settle();
  const asked = r.calls.status;
  const use = deferred<void>();
  await ladderSteps(r, [
    ['a use of tier 2 starts', () => ((w.state.gate = use.promise), r.yields.host.onusehint(2)), { busy: true, failed: false }, ['ui-state:waiting@hints']],
    ['Hint while the use runs', () => (r.yields.host.onhint(), settle()), { busy: true, failed: false }, []],
    ['the use answered', () => (use.resolve(), settle()), { busy: false, failed: false }, ['ui-state:waited@hints', 'puzzle:hint-shown@2', 'puzzle:ladder']],
  ]);
  expect(r.calls.status, 'no status request while the use runs').toBe(asked);
  expect(r.vm.screens.overlays.filter((s) => s.kind === 'hints'), 'the sheet shows once').toHaveLength(1);
  r.yields.dispose();
});

test('yields: the ladder has one writer', () => {
  // Engine plan §8.1: every write of `puzzle.ladder` goes through `setLadder`, which emits its hold's edges.
  const writes = [...runtimeSource.matchAll(/\bpuzzle\.ladder = /g)].map((m) => m.index);
  expect(writes).toHaveLength(1);
  const start = runtimeSource.indexOf('  const setLadder = ');
  const end = runtimeSource.indexOf('\n  };\n', start);
  expect([start > -1, writes.every((i) => i > start && i < end)]).toEqual([true, true]);
});

// ---------------------------------------------------------------------------------------------------------------
// GM3p: a chunk Retry keeps its notice (engine plan §8.1 "The frame's flags and its ends"; 00-decision-table W1)

/** The frame's chunk fields: the only ones a chunk's result writes. */
const chunkFlags = (r: Rig): { loadFailed: boolean; retrying: boolean; ui: unknown } | null => {
  const f = r.puzzle.frame;
  return f === null ? null : { loadFailed: f.loadFailed, retrying: f.retrying, ui: f.ui };
};
const CHUNK_OFFLINE = { ok: false, error: { kind: 'chunk', detail: 'offline' } } as const;

test('yields: a failed type chunk plays load-failed and a retry keeps the notice until it answers', async () => {
  const host = chunkQueue<Result<Component<PuzzleHostProps>, ChunkError>>();
  const ui = chunkQueue<Result<Component<PuzzleUiProps>, ChunkError>>();
  const r = rig({ world: puzzleWorld(), loaders: { puzzleHost: host.loader, puzzleUi: ui.loader } });
  const opening = r.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER });
  await settle();
  host.land({ ok: true, value: HOST });
  ui.land(CHUNK_OFFLINE);
  await opening;
  expect(chunkFlags(r), 'the type chunk failed').toEqual({ loadFailed: true, retrying: false, ui: null });
  expect(frameKeys(r)).toEqual(['ui-state:waiting@puzzle', 'ui-state:waited@puzzle', 'ui-state:panel-open@puzzle', 'puzzle:load-failed']);
  // Retry: the notice stays, its Retry disabled, and the load hold opens again; a second tap meanwhile does nothing.
  let mark = r.cues.length;
  r.yields.host.onretry();
  expect(chunkFlags(r), 'Retry').toEqual({ loadFailed: true, retrying: true, ui: null });
  r.yields.host.onretry();
  await settle();
  expect([host.waiting(), ui.waiting()], 'one reload').toEqual([1, 1]);
  expect(frameKeys(r, mark), 'Retry').toEqual(['ui-state:waiting@puzzle']);
  // The reload fails: the notice again, Retry enabled, its wobble.
  mark = r.cues.length;
  host.land({ ok: true, value: HOST });
  ui.land(CHUNK_OFFLINE);
  await settle();
  expect(chunkFlags(r), 'the reload failed').toEqual({ loadFailed: true, retrying: false, ui: null });
  expect(frameKeys(r, mark), 'the reload failed').toEqual(['ui-state:waited@puzzle', 'puzzle:load-failed']);
  // Retry again, and the reload loads: the type UI opens.
  mark = r.cues.length;
  r.yields.host.onretry();
  expect(chunkFlags(r), 'Retry again').toEqual({ loadFailed: true, retrying: true, ui: null });
  await settle();
  host.land({ ok: true, value: HOST });
  ui.land({ ok: true, value: TYPE_UI });
  await settle();
  expect(chunkFlags(r), 'the reload loaded').toEqual({ loadFailed: false, retrying: false, ui: TYPE_UI });
  expect(frameKeys(r, mark), 'the reload loaded').toEqual(['ui-state:waiting@puzzle', 'ui-state:waited@puzzle', 'puzzle:opened']);
  // Retry over a loaded frame does nothing.
  mark = r.cues.length;
  r.yields.host.onretry();
  await settle();
  expect([chunkFlags(r)?.retrying, frameKeys(r, mark), host.waiting(), ui.waiting()]).toEqual([false, [], 0, 0]);
  r.yields.dispose();
});

test('yields: a chunk result writes only the chunk fields', async () => {
  // A frame waiting for a settling answer (per-player's values wait, set through the store) when its chunks land: the
  // result moves `ui`, `loadFailed` and `retrying` only, whether it loads or fails (W1: round 7's `busy: false`).
  for (const result of [{ ok: true, value: TYPE_UI }, CHUNK_OFFLINE] as const) {
    const ui = chunkQueue<Result<Component<PuzzleUiProps>, ChunkError>>();
    const r = rig({ world: puzzleWorld(), loaders: { puzzleUi: ui.loader } });
    const opening = r.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER });
    await settle();
    const f = r.puzzle.frame;
    if (f === null) {
      throw new Error('expected the open frame');
    }
    const before: PuzzleFrameView = { ...f, busy: true, line: 'checking' };
    r.puzzle.frame = before;
    ui.land(result);
    await opening;
    const after = r.puzzle.frame;
    if (after === null) {
      throw new Error('expected the frame after its chunk');
    }
    const moved = (Object.keys(after) as (keyof PuzzleFrameView)[]).filter((k) => !Object.is(after[k], before[k]));
    expect(moved.filter((k) => k !== 'ui' && k !== 'loadFailed' && k !== 'retrying'), `${result.ok}: moved`).toEqual([]);
    r.yields.dispose();
  }
  // A failed chunk, Retry, and the reload's result: `retrying` ends with it, loaded or failed.
  for (const reload of [{ ok: true, value: TYPE_UI }, CHUNK_OFFLINE] as const) {
    const ui = chunkQueue<Result<Component<PuzzleUiProps>, ChunkError>>();
    const r = rig({ world: puzzleWorld(), loaders: { puzzleUi: ui.loader } });
    const opening = r.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER });
    await settle();
    ui.land(CHUNK_OFFLINE);
    await opening;
    r.yields.host.onretry();
    await settle();
    ui.land(reload);
    await settle();
    expect([r.puzzle.frame?.retrying, r.puzzle.frame?.busy], `${reload.ok}: after the reload`).toEqual([false, false]);
    r.yields.dispose();
  }
});

test("yields: App's host-chunk Retry emits its control cue", async () => {
  /** The `ui:puzzle-retry` cues from `from` on, with their element, point and box. */
  const retries = (r: Rig, from: number): unknown[] =>
    r.cues.slice(from).flatMap((e) => (e.cue.kind === 'ui' && e.cue.control === 'puzzle-retry' ? [[keyOf(e.cue), e.el, e.point, e.box]] : []));
  // The host chunk failed: App's failed-host block shows outside every cue root, so yields emits its Retry's cue (the
  // stage finds the control by its name); the block stays while the reload runs.
  const host = chunkQueue<Result<Component<PuzzleHostProps>, ChunkError>>();
  const r = rig({ world: puzzleWorld(), loaders: { puzzleHost: host.loader } });
  const opening = r.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER });
  await settle();
  host.land(CHUNK_OFFLINE);
  await opening;
  expect([r.puzzle.host, r.puzzle.frame?.loadFailed]).toEqual([null, true]);
  let mark = r.cues.length;
  r.yields.host.onretry();
  r.yields.host.onretry(); // a second tap while it reloads (its button disabled): nothing
  expect(retries(r, mark), 'the failed-host Retry').toEqual([['ui:puzzle-retry', null, null, null]]);
  expect([r.puzzle.host, r.puzzle.frame?.loadFailed, r.puzzle.frame?.retrying], 'the block stays').toEqual([null, true, true]);
  host.land({ ok: true, value: HOST });
  await settle();
  expect([r.puzzle.host, chunkFlags(r)], 'the reload loaded').toEqual([HOST, { loadFailed: false, retrying: false, ui: TYPE_UI }]);
  r.yields.dispose();
  // The host loaded and the type chunk failed: PuzzleHost's own Retry emits through its frame root, so yields does not.
  const typeFailed = rig({ world: puzzleWorld(), loaders: { puzzleUi: async () => CHUNK_OFFLINE } });
  await typeFailed.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER });
  expect([typeFailed.puzzle.host, typeFailed.puzzle.frame?.loadFailed]).toEqual([HOST, true]);
  mark = typeFailed.cues.length;
  typeFailed.yields.host.onretry();
  expect(retries(typeFailed, mark), "the frame's Retry").toEqual([]);
  typeFailed.yields.dispose();
});

// ---------------------------------------------------------------------------------------------------------------
// GM3p: the state gate (engine plan §8.5; 08c "yields: every visible change of the puzzle view plays a cue")

/** The keys that settle a wait: the only ones that cover `busy` turning false or `attemptsLeft` moving (round 8). */
const SETTLE_KEYS = ['puzzle:wrong', 'puzzle:failed', 'puzzle:solved', 'puzzle:offline', 'puzzle:rate-limited', 'puzzle:ready', 'puzzle:renewed', 'puzzle:reset'];
/** A field's covering keys, from its new value, or why it never moves in a frame (`FRAME_FIELD_CUES`, `LADDER_FIELD_CUES`). */
type Covering = { readonly keys: (now: unknown) => readonly string[] } | { readonly silent: string };
const FIXED: Covering = { silent: 'fixed for the frame: its session opened it with this value' };
const CHUNK_KEYS: Covering = { keys: () => ['puzzle:opened', 'puzzle:load-failed'] };
const RUNG_KEYS: Covering = { keys: () => ['puzzle:ladder', 'puzzle:hint-shown', 'puzzle:hint-renewing'] };

/** Both tables in one: tsc holds every field of the view to exactly one entry (a new field fails the check). */
const FRAME_FIELD_CUES: { readonly [K in keyof PuzzleFrameView]-?: Covering } = {
  id: { silent: 'the frame itself: a new id is a new frame, its panel-open and the old frame end' },
  mode: FIXED,
  type: FIXED,
  title: FIXED,
  prompt: FIXED,
  params: FIXED,
  answer: { keys: () => ['puzzle:input', 'puzzle:reset', 'puzzle:demo'] },
  busy: { keys: (v) => (v === true ? ['puzzle:checking'] : SETTLE_KEYS) },
  // GM7r: a mismatch returns the frame to input through its reset (one cue per return to input).
  line: { keys: (v) => (v === 'checking' ? ['puzzle:checking'] : v === 'idle' ? ['puzzle:ready', 'puzzle:renewed', 'puzzle:reset'] : [`puzzle:${String(v)}`]) },
  attemptsLeft: { keys: () => SETTLE_KEYS },
  retryAfter: { keys: () => ['puzzle:rate-limited', 'puzzle:ready', 'puzzle:checking'] },
  // GM7r: a reach report sets it; only a move away (its input) and a mismatch (its reset) clear it.
  awaiting: { keys: (v) => (v === true ? ['puzzle:reached'] : ['puzzle:input', 'puzzle:reset']) },
  giveUp: FIXED,
  hintTiers: FIXED,
  ui: CHUNK_KEYS,
  loadFailed: CHUNK_KEYS,
  retrying: { keys: (v) => [v === true ? 'ui-state:waiting@puzzle' : 'ui-state:waited@puzzle'] },
  // GM8h: where the frame shows (in App's frame layer, or in its device's room) is its open's, never a later write's.
  presentation: FIXED,
};
const LADDER_FIELD_CUES: { readonly [K in keyof HintLadderUiView]-?: Covering } = {
  tiers: RUNG_KEYS,
  wallet: RUNG_KEYS,
  busy: { keys: (v) => [v === true ? 'ui-state:waiting@hints' : 'ui-state:waited@hints'] },
  failed: { keys: (v) => [v === true ? 'puzzle:hint-failed' : 'puzzle:ladder'] },
};

/** By value, as `isDeepStrictEqual` compares (08c): the rebuilt `tiers` / `wallet` count when their content moves; a function (the type UI) by identity. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
    return false;
  }
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && sameValue(Reflect.get(a, k), Reflect.get(b, k)));
}

/** A cue's key for the gate: a panel cue with its panel, a puzzle cue without its index. */
const gateKey = (c: Cue): string => (c.kind === 'ui-state' && c.panel !== null ? `ui-state:${c.name}@${c.panel}` : keyOf(c));
/** The frame's load hold is owed while its chunks load or a Retry reloads them (round 11), read on the raw frame. */
const loadingFrame = (f: PuzzleFrameView | null): boolean => f !== null && ((f.ui === null && !f.loadFailed) || f.retrying);
/** The open holds of `panel`: the `waiting` the bus carried for it minus its `waited`. */
const holdsOf = (r: Rig, panel: 'puzzle' | 'hints'): number =>
  r.cues.reduce((n, e) => (e.cue.kind === 'ui-state' && e.cue.panel === panel ? n + (e.cue.name === 'waiting' ? 1 : e.cue.name === 'waited' ? -1 : 0) : n), 0);

type GateStep = readonly [name: string, run: () => unknown];
/** What the gate saw: its problems, every field that moved, and the fields of the views it met (the non-vacuity). */
type GateLog = { readonly problems: string[]; readonly moved: Set<string>; readonly fields: Set<string>; steps: number };

/**
 * The state gate: each step (one host callback, one answered fixture request or chunk, one clock tick, then a microtask
 * flush) is compared on the shown view before and after it. A moved field needs one of its covering keys in the step;
 * a silent field may not move; a frame cue may not play while its frame is unshown (the load hold aside); after the
 * step, the open holds per panel equal the views' waits.
 */
async function gate(r: Rig, log: GateLog, steps: readonly GateStep[]): Promise<void> {
  const shown = (): PuzzleFrameView | null => (shownIn({ frame: r.puzzle.frame, host: r.puzzle.host, ladder: r.puzzle.ladder }) ? r.puzzle.frame : null);
  const firstOf = new Map<number, PuzzleFrameView>();
  for (const [name, run] of steps) {
    const b = shown();
    const bl = r.puzzle.ladder;
    const mark = r.cues.length;
    await run();
    await settle();
    log.steps += 1;
    const a = shown();
    const al = r.puzzle.ladder;
    const step = r.cues.slice(mark);
    const keys = new Set(step.map((e) => gateKey(e.cue)));
    const need = (what: string, cover: readonly string[]): void => {
      if (!cover.some((k) => keys.has(k))) {
        log.problems.push(`${what}: none of ${cover.join(' ')} at ${name}`);
      }
    };
    for (const f of [r.puzzle.frame, al]) {
      for (const k of Object.keys(f ?? {})) {
        log.fields.add(`${f === al ? 'ladder' : 'frame'}.${k}`);
      }
    }
    // The frame: its appearance, its end, then each field of the same frame.
    if (a !== null && (b === null || b.id !== a.id)) {
      need('frame', ['ui-state:panel-open@puzzle']);
    }
    if (b !== null && (a === null || a.id !== b.id)) {
      need('frame', ['puzzle:closed', 'puzzle:solved', 'puzzle:failed']);
    }
    const frameFields = Object.keys(FRAME_FIELD_CUES) as (keyof PuzzleFrameView)[];
    if (a !== null && b !== null && a.id === b.id) {
      for (const f of frameFields) {
        const c = FRAME_FIELD_CUES[f];
        if ('keys' in c && !sameValue(b[f], a[f])) {
          log.moved.add(`frame.${f}`);
          need(`frame ${f}`, c.keys(a[f]));
        }
      }
    }
    if (a !== null) {
      const first = firstOf.get(a.id) ?? a;
      firstOf.set(a.id, first);
      for (const f of frameFields) {
        if ('silent' in FRAME_FIELD_CUES[f] && !sameValue(first[f], a[f])) {
          log.problems.push(`silent field ${f} moved at ${name}`);
        }
      }
    }
    // The ladder: its sheet's open and close, then each field.
    if (bl === null && al !== null) {
      need('ladder', ['ui-state:panel-open@hints']);
    }
    if (bl !== null && al === null) {
      need('ladder', ['ui-state:panel-close@hints']);
    }
    if (bl !== null && al !== null) {
      for (const f of Object.keys(LADDER_FIELD_CUES) as (keyof HintLadderUiView)[]) {
        const c = LADDER_FIELD_CUES[f];
        if ('keys' in c && !sameValue(bl[f], al[f])) {
          log.moved.add(`ladder.${f}`);
          need(`ladder ${f}`, c.keys(al[f]));
        }
      }
    }
    // A frame cue plays only on a shown frame (round 10), the load hold's edges aside (round 11).
    step.forEach((e, i) => {
      const c = e.cue;
      const v = r.views[mark + i];
      const frameCue = c.kind === 'puzzle' || (c.kind === 'ui-state' && (c.panel === 'puzzle' || c.panel === 'hints'));
      const loadHold = c.kind === 'ui-state' && c.panel === 'puzzle' && (c.name === 'waiting' || c.name === 'waited');
      if (frameCue && !loadHold && v !== undefined && !shownIn(v)) {
        log.problems.push(`frame cue while unshown ${gateKey(c)} at ${name}`);
      }
    });
    // The hold balance (round 9, 11): one `puzzle` hold iff the frame loads, one `hints` hold iff the ladder waits.
    for (const [panel, owed] of [
      ['puzzle', loadingFrame(r.puzzle.frame)],
      ['hints', r.puzzle.ladder?.busy === true],
    ] as const) {
      const open = holdsOf(r, panel);
      if (open < Number(owed)) {
        log.problems.push(`hold ${panel} missing after ${name}`);
      }
      if (open > Number(owed)) {
        log.problems.push(`hold ${panel} open after ${name}`);
      }
    }
  }
}

/** The fixture's requests held: each step answers the oldest attempt or status. */
function heldRequests(r: Rig): { attempt: (v: Result<AttemptResponse, ApiError>) => void; status: (v: Result<PuzzleStatus, ApiError>) => void } {
  const attempts: Array<(v: Result<AttemptResponse, ApiError>) => void> = [];
  const statuses: Array<(v: Result<PuzzleStatus, ApiError>) => void> = [];
  r.host.api.postAttempt = () => new Promise((resolve) => attempts.push(resolve));
  r.host.api.getPuzzle = () => new Promise((resolve) => statuses.push(resolve));
  return { attempt: (v) => attempts.shift()?.(v), status: (v) => statuses.shift()?.(v) };
}

/** A hint port whose uses are held: each step answers the oldest. */
function heldPort(balance: number) {
  const state = { balance };
  const uses: Array<(v: Result<{ text: string; balance: number }, HintPortError>) => void> = [];
  const port: HintPort = {
    balance: () => state.balance,
    tierCost: () => 1,
    use: () => new Promise((resolve) => uses.push(resolve)),
    getMore: () => {},
  };
  return { port, state, use: (v: Result<{ text: string; balance: number }, HintPortError>): void => uses.shift()?.(v) };
}

/** The cue world with an unlimited three-tier drawer (the hall's chest), a Give-up cabinet and a three-try order. */
const gateWorld = (): WorldPublic =>
  cueWorld({
    drawer: { ...code('drawer_close', null), hints: [txt('a'), txt('b'), txt('c')] },
    cabinet: { ...code(null, null), giveUp: true },
    pieces: orderPuzzle(3),
  });
const STATUS_OK: Result<PuzzleStatus, ApiError> = { ok: true, value: LADDER_STATUS };
const NETWORK: Result<never, ApiError> = { ok: false, error: { kind: 'network', detail: 'offline' } };
const spent = (balance: number): Result<{ text: string; balance: number }, HintPortError> => ({ ok: true, value: { text: 'spent', balance } });
const usedFailed = (kind: HintPortError['kind']): Result<{ text: string; balance: number }, HintPortError> => ({ ok: false, error: { kind } });

test('yields: every visible change of the puzzle view plays a cue', async () => {
  const log: GateLog = { problems: [], moved: new Set(), fields: new Set(), steps: 0 };
  const linear = (r: Rig, puzzle: PuzzleLocalId) => (): void => void r.yields.onYield({ kind: 'puzzle', puzzle, then: AFTER });

  // An exploration frame in a hall where the engine already opened one (the host in), its type chunk pending: the
  // attempts' every answer, the countdown, the hint ladder's every answer, the wallet, Back over a request, the X8 close.
  {
    const ui = chunkQueue<Result<Component<PuzzleUiProps>, ChunkError>>();
    const w = heldPort(5);
    const r = rig({ world: gateWorld(), loaders: { puzzleUi: ui.loader }, hints: w.port });
    const q = heldRequests(r);
    await inHall(r);
    r.puzzle.host = HOST;
    const tier3 = (): void => r.yields.host.onusehint(3);
    await gate(r, log, [
      ['open (explore)', () => r.yields.layer.ontap(key('hall.chest'))],
      ['the type chunk', () => ui.land({ ok: true, value: TYPE_UI })],
      ['a dial change', () => r.yields.host.onchange([1, 0, 0, 0])],
      ['Try', () => r.yields.host.ontry()],
      ['answered wrong', () => q.attempt(WRONG)],
      ['Try', () => r.yields.host.ontry()],
      ['answered network', () => q.attempt(NETWORK)],
      ['Try', () => r.yields.host.ontry()],
      ['answered not-entitled', () => q.attempt(httpError(403))],
      ['Try', () => r.yields.host.ontry()],
      ['answered rate-limited', () => q.attempt(httpError(429, 2))],
      ['a countdown tick', () => r.clock.advance(1000)],
      ['the last countdown tick', () => r.clock.advance(1000)],
      ['Try', () => r.yields.host.ontry()],
      ['answered closed', () => q.attempt({ ok: false, error: { kind: 'aborted' } })],
      ['an answer of the wrong shape', () => r.yields.host.onchange([1])],
      ['Try answered invalid', () => r.yields.host.ontry()],
      ['the dials again', () => r.yields.host.onchange([1, 0, 0, 0])],
      ['Hint', () => r.yields.host.onhint()],
      ['the status answered', () => q.status(STATUS_OK)],
      ['a re-read of tier 1', () => r.yields.host.onusehint(1)],
      ['a use of tier 2', () => r.yields.host.onusehint(2)],
      ['a second use while it runs (busy)', () => r.yields.host.onusehint(2)],
      ['the use answered', () => w.use(spent(4))],
      ['a use of tier 3', tier3],
      ['the use failed', () => w.use(usedFailed('network'))],
      ['a re-read of an unlocked tier over the failed ladder', () => r.yields.host.onusehint(1)],
      ['a use of tier 3 again', tier3],
      ['the use answered insufficient', () => w.use(usedFailed('insufficient'))],
      ['a use of tier 3 again', tier3],
      // `unavailable` re-reads the status before it answers: the use's answer, then the status's.
      [
        'the use answered unavailable',
        async () => {
          w.use(usedFailed('unavailable'));
          await settle();
          q.status(STATUS_OK);
        },
      ],
      ['the wallet opens over the ladder', () => r.screens.push({ kind: 'wallet' })],
      ['the wallet closes with a new balance', () => ((w.state.balance = 9), r.screens.back())],
      ['a use of tier 3 again', tier3],
      ['Back with the use in flight', () => r.screens.back()],
      ['its late answer', () => w.use(spent(8))],
      ['Hint again', () => r.yields.host.onhint()],
      ['the status failed', () => q.status(NETWORK)],
      ['Hint again over the failed ladder', () => r.yields.host.onhint()],
      ['its status answered', () => q.status(STATUS_OK)],
      ['Back closes the sheet', () => r.screens.back()],
      ['an X8 Back closes the explore frame', () => r.screens.back()],
    ]);
    r.yields.dispose();
  }

  // A type chunk failed, Retry failed, Retry loaded; and Back during a Retry.
  for (const end of ['loaded', 'Back'] as const) {
    const ui = chunkQueue<Result<Component<PuzzleUiProps>, ChunkError>>();
    const r = rig({ world: gateWorld(), loaders: { puzzleUi: ui.loader } });
    await inHall(r);
    r.puzzle.host = HOST;
    await gate(r, log, [
      ['open (explore)', () => r.yields.layer.ontap(key('hall.chest'))],
      ['the type chunk failed', () => ui.land(CHUNK_OFFLINE)],
      ['Retry', () => r.yields.host.onretry()],
      ...(end === 'loaded'
        ? ([
            ['Retry failed', () => ui.land(CHUNK_OFFLINE)],
            ['Retry again', () => r.yields.host.onretry()],
            ['Retry loaded', () => ui.land({ ok: true, value: TYPE_UI })],
          ] as const)
        : ([
            ['Back during the Retry', () => r.screens.back()],
            ['the late reload', () => ui.land({ ok: true, value: TYPE_UI })],
          ] as const)),
    ]);
    r.yields.dispose();
  }

  // Linear frames (the host in): Give up; an order run to its last wrong try; a restore's drop with no outcome; a chunk
  // result over a frame waiting for a settling answer (per-player's values wait, set through the store).
  {
    const ui = chunkQueue<Result<Component<PuzzleUiProps>, ChunkError>>();
    const r = rig({ world: gateWorld(), loaders: { puzzleUi: ui.loader } });
    const q = heldRequests(r);
    r.puzzle.host = HOST;
    const chunk = (): void => ui.land({ ok: true, value: TYPE_UI });
    await gate(r, log, [
      ['a linear frame opened with its type chunk pending', linear(r, CABINET)],
      ['its chunk', chunk],
      ['Give up (yes)', () => r.yields.host.ongiveup()],
      ['an order frame', linear(r, PIECES)],
      ['its chunk', chunk],
      ['Try', () => r.yields.host.ontry()],
      ['answered wrong', () => q.attempt(WRONG)],
      ['Try', () => r.yields.host.ontry()],
      ['answered wrong', () => q.attempt(WRONG)],
      ['Try', () => r.yields.host.ontry()],
      ['answered with the last try wrong', () => q.attempt(WRONG)],
      ['a linear frame', linear(r, CABINET)],
      ['its chunk', chunk],
      ['a restore drops it with no outcome', () => r.yields.restore(EMPTY_WORLD_STATE, null, null)],
      ['a linear frame', linear(r, CABINET)],
    ]);
    const f = r.puzzle.frame;
    if (f === null) {
      throw new Error('expected the open frame');
    }
    r.puzzle.frame = { ...f, busy: true, line: 'checking' };
    await gate(r, log, [['a chunk result over a waiting frame', chunk]]);
    r.yields.dispose();
  }

  // A linear frame dropped during a Retry.
  {
    const ui = chunkQueue<Result<Component<PuzzleUiProps>, ChunkError>>();
    const r = rig({ world: gateWorld(), loaders: { puzzleUi: ui.loader } });
    r.puzzle.host = HOST;
    await gate(r, log, [
      ['a linear frame', linear(r, CABINET)],
      ['its chunk failed', () => ui.land(CHUNK_OFFLINE)],
      ['Retry', () => r.yields.host.onretry()],
      ['a restore during the Retry', () => r.yields.restore(EMPTY_WORLD_STATE, null, null)],
      ['the late reload', () => ui.land({ ok: true, value: TYPE_UI })],
    ]);
    r.yields.dispose();
  }

  // An X8 Back during an attempt in flight, then that attempt answered correct: the frame went with the Back.
  {
    const r = rig({ world: gateWorld() });
    const q = heldRequests(r);
    await inHall(r);
    r.puzzle.host = HOST;
    await gate(r, log, [
      ['open (explore), its chunks in', () => r.yields.layer.ontap(key('hall.chest'))],
      ['Try', () => r.yields.host.ontry()],
      ['an X8 Back during the attempt', () => r.screens.back()],
      ['the attempt answered correct', () => q.attempt(RIGHT)],
    ]);
    r.yields.dispose();
  }

  // The engine's first open, its host chunk pending (a fresh view): the chunk; an X8 Back, a restore and a chapter
  // change before it lands.
  for (const leave of ['the host chunk', 'an X8 Back before the host lands', 'a restore before the host lands', 'a chapter change before the host lands'] as const) {
    const host = chunkQueue<Result<Component<PuzzleHostProps>, ChunkError>>();
    const r = rig({ world: gateWorld(), loaders: { puzzleHost: host.loader } });
    const land = (): void => host.land({ ok: true, value: HOST });
    const explore = leave === 'an X8 Back before the host lands';
    if (explore) {
      await inHall(r);
    }
    const steps: GateStep[] = [
      ['the first open with the host chunk pending', explore ? () => r.yields.layer.ontap(key('hall.chest')) : linear(r, CABINET)],
    ];
    if (leave === 'the host chunk') {
      steps.push([leave, land]);
    } else {
      const go = explore ? () => r.screens.back() : leave === 'a restore before the host lands' ? () => r.yields.restore(EMPTY_WORLD_STATE, null, null) : () => r.yields.chapterChanged(EMPTY_WORLD_STATE);
      steps.push([leave, go], ['the late host chunk', land]);
    }
    await gate(r, log, steps);
    r.yields.dispose();
  }

  // A Try answered correct while the ladder is open with its status in flight: the end cue, the ladder's waited and the
  // sheet's close all play on the shown frame, and both holds end.
  {
    const r = rig({ world: gateWorld(), hints: heldPort(5).port });
    const q = heldRequests(r);
    r.puzzle.host = HOST;
    await gate(r, log, [
      ['a linear frame, its chunks in', linear(r, CABINET)],
      ['Hint', () => r.yields.host.onhint()],
      ['Try', () => r.yields.host.ontry()],
      ['the attempt answered correct while the status runs', () => q.attempt(RIGHT)],
    ]);
    r.yields.dispose();
  }

  // GM7r: a reach frame (the fixture reach type through `h.puzzleTypes`): strokes, the report and its post, an offline
  // reply and Try's re-post, a 429 whose zero re-posts, a 429 whose wait a move away empties, a report answered with a
  // mismatch (its reset), then a report answered correct.
  {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {}); // the mismatch's console line
    try {
      const r = rig({ world: reachWorld(), puzzleTypes: REACH_TYPES });
      const q = heldRequests(r);
      r.puzzle.host = HOST;
      await gate(r, log, [
        ['a reach frame, its chunks in', linear(r, TRACE_PZ)],
        ['a stroke', () => r.yields.host.onchange([1, 2, 0])],
        ['the stroke that reaches', () => r.yields.host.onchange([...DRAWN])],
        ['onreach posts its canonical answer', () => r.yields.host.onreach?.(CANONICAL)],
        ['answered network', () => q.attempt(NETWORK)],
        ['Try re-posts the reached answer', () => r.yields.host.ontry()],
        ['answered rate-limited', () => q.attempt(httpError(429, 1))],
        ['the countdown ends with a re-post', () => r.clock.advance(1000)],
        ['answered rate-limited again', () => q.attempt(httpError(429, 1))],
        ['a move away during the countdown', () => r.yields.host.onchange([1, 2, 0])],
        ['the countdown ends with nothing to post', () => r.clock.advance(1000)],
        ['the stroke that reaches again', () => r.yields.host.onchange([...DRAWN])],
        ['onreach posts again', () => r.yields.host.onreach?.(CANONICAL)],
        ['answered wrong: a mismatch', () => q.attempt(WRONG)],
        ['the stroke that reaches once more', () => r.yields.host.onchange([...DRAWN])],
        ['onreach posts once more', () => r.yields.host.onreach?.(CANONICAL)],
        ['answered correct', () => q.attempt(RIGHT)],
      ]);
      r.yields.dispose();
    } finally {
      errors.mockRestore();
    }
  }

  // GM8h: a device in its room (the full sequence `rite`), its chunks in: its arrival, a part move, Hint over it and
  // Back closing the hints, the press that completes the sequence and posts it, the wrong reply with its restart, and
  // the zoom-out that hides it. The part is the position for a position-indexed answer, the value for a value-indexed
  // one (RULINGS 366 B2; GM8h2 D9): a sequence's "a part move" step (and the restart's) cues the part pressed.
  {
    const r = deviceRig('rite', { parts: 2 });
    const q = heldRequests(r);
    r.puzzle.host = HOST;
    await inHall(r);
    await gate(r, log, [
      ['the device view with its chunks in', () => r.yields.layer.ontap(key('hall.to_panel'))],
      ['a part move', () => r.yields.host.onwork?.([1], false)],
      ['Hint over the device', () => r.yields.host.onhint()],
      ['Back closes the hints', () => r.screens.back()],
      ["the full sequence's last press posts", () => r.yields.host.onwork?.([1, 0], false)],
      ['answered wrong, the restart', () => q.attempt(WRONG)],
      ['the zoom-out hides the device', () => r.yields.layer.onleaveview()],
    ]);
    expect([r.puzzle.frame, r.yields.world().puzzles[DEV]?.attempts, r.yields.world().puzzles[DEV]?.work]).toEqual([null, 1, []]);
    r.yields.dispose();
  }

  // GM6c2: a per-player frame: the values wait, the values that land, a run change at a refresh, another device's
  // wrong answer seen at a refresh.
  {
    const r = rig({ world: valuesWorld() });
    r.yields.chapterEntered();
    r.puzzle.host = HOST;
    const answer = (run: number, over: Partial<PlayerValue> = {}): void => r.values.at(-1)?.answer(valuesOf({ safe: body(run, over) }));
    await gate(r, log, [
      ['a per-player frame while its values load', linear(r, SAFE)],
      ['the values', () => answer(1, { attemptsLeft: 2 })],
      ['a refresh', () => r.yields.activated()],
      ['a new run', () => answer(2, { attemptsLeft: 1 })],
      ['a refresh', () => r.yields.activated()],
      ["another device's wrong answer", () => answer(2, { attemptsLeft: 0 })],
    ]);
    r.yields.dispose();
  }

  // GM6c2 C3: a per-player frame's ladder across a run change (the drop and its re-fetch), a 409 value_changed, and a
  // countdown that ends with nothing to post.
  {
    const r = rig({ world: valuesWorld(), hints: heldPort(5).port });
    const q = heldRequests(r);
    r.yields.chapterEntered();
    r.puzzle.host = HOST;
    const answer = (run: number, over: Partial<PlayerValue> = {}): void => r.values.at(-1)?.answer(valuesOf({ safe: body(run, over) }));
    await gate(r, log, [
      ['a per-player frame while its values load', linear(r, SAFE)],
      ['the values', () => answer(3, { attemptsLeft: 2 })],
      ['Hint', () => r.yields.host.onhint()],
      ['the status of run 3', () => q.status({ ok: true, value: safeStatus(3, 'OLD') })],
      ['a refresh', () => r.yields.activated()],
      ['a new run drops the ladder', () => answer(4, { attemptsLeft: 2 })],
      ['the re-fetch answers', () => q.status({ ok: true, value: safeStatus(4, 'NEW') })],
      ['Try', () => r.yields.host.ontry()],
      ['answered value_changed', () => q.attempt({ ok: false, error: { kind: 'http', status: 409, code: 'value_changed', body: { error: 'value_changed', value: body(5, { attemptsLeft: 2 }) }, retryAfter: null } })],
      ['Try', () => r.yields.host.ontry()],
      ['answered rate-limited', () => q.attempt(httpError(429, 1))],
      ['the countdown ends with nothing to post', () => r.clock.advance(1000)],
    ]);
    r.yields.dispose();
  }

  expect(log.problems).toEqual([]);
  // Non-vacuous: the views the gate met hold exactly the tables' fields, and every field with covering keys moved.
  const frameFields = Object.keys(FRAME_FIELD_CUES) as (keyof PuzzleFrameView)[];
  const ladderFields = Object.keys(LADDER_FIELD_CUES) as (keyof HintLadderUiView)[];
  const tables = [...frameFields.map((f) => `frame.${f}`), ...ladderFields.map((f) => `ladder.${f}`)].sort();
  expect([...log.fields].sort()).toEqual(tables);
  const covered = [
    ...frameFields.filter((f) => 'keys' in FRAME_FIELD_CUES[f]).map((f) => `frame.${f}`),
    ...ladderFields.filter((f) => 'keys' in LADDER_FIELD_CUES[f]).map((f) => `ladder.${f}`),
  ].sort();
  expect([...log.moved].sort()).toEqual(covered);
  expect(log.steps).toBe(135);
});

test('yields: a screens change closes a panel before it opens the next', async () => {
  // GM3u F1: a view that swaps the inventory for the lock closes the inventory first, then opens the lock.
  const r = rig({ world: cueWorld() });
  await inHall(r);
  const root = r.vm.screens.root;
  r.yields.screensChanged({ root, overlays: [{ kind: 'inventory' }], backVisible: true });
  const mark = r.cues.length;
  r.yields.screensChanged({ root, overlays: [{ kind: 'lock' }], backVisible: true });
  expect(panelCues(r, mark)).toEqual(['panel-close:inventory', 'panel-open:lock']);
  r.yields.dispose();
});

test('yields: the reveal emits its cue', async () => {
  // No section entered: no controller, so the reveal shows nothing and plays nothing.
  const none = rig({ world: cueWorld() });
  const before = none.cues.length;
  none.yields.layer.onreveal();
  await settle();
  expect(none.cues.slice(before).map((e) => keyOf(e.cue))).toEqual([]);
  none.yields.dispose();
  // In a room: one `ui-state:reveal`, no box (the stage plays it over the stage).
  const r = rig({ world: cueWorld() });
  await inHall(r);
  const mark = r.cues.length;
  r.yields.layer.onreveal();
  await settle();
  const played = r.cues.slice(mark);
  expect(played.map((e) => keyOf(e.cue))).toEqual(['ui-state:reveal']);
  expect(played.map((e) => e.box)).toEqual([null]);
  r.yields.dispose();
});

test("yields: a frame control's point reaches the bus in stage-host px", async () => {
  // The frame root emits points in its own px (`cues/root.ts`); the stage plays in the stage host's (§8.3, D-P).
  const r = rig({ world: puzzleWorld() });
  await r.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER });
  const rect = (left: number, top: number): DOMRect => ({ left, top, right: left + 360, bottom: top + 584, width: 360, height: 584, x: left, y: top }) as DOMRect;
  const root = { getBoundingClientRect: () => rect(4, 56) };
  const el = { closest: (sel: string) => (sel === '[data-cue-root]' ? root : null) } as unknown as HTMLElement;
  const tapAt = (point: { x: number; y: number } | null): CueEvent => ({
    cue: { kind: 'ui', control: 'puzzle-try', item: null, index: null },
    box: null,
    point,
    diff: [],
    el,
  });
  const mark = r.cues.length;
  r.yields.host.oncue?.(tapAt({ x: 10, y: 20 }));
  r.yields.host.oncue?.(tapAt(null));
  const played = r.cues.slice(mark);
  expect(played.map((e) => [keyOf(e.cue), e.point])).toEqual([
    ['ui:puzzle-try', { x: 14, y: 76 }],
    ['ui:puzzle-try', null],
  ]);
  // A host off the page's origin: the offset is the two rects' difference.
  r.host.stageHost = () => ({ getBoundingClientRect: () => rect(2, 6) }) as unknown as HTMLElement;
  const moved = r.cues.length;
  r.yields.host.oncue?.(tapAt({ x: 10, y: 20 }));
  expect(r.cues.slice(moved).map((e) => e.point)).toEqual([{ x: 12, y: 70 }]);
  r.yields.dispose();
});

test("yields: an explore root control's point reaches the bus in stage-host px", async () => {
  // Q69: the explore root emits points in its own box (`cues/root.ts`), which its 300 ms entrance (a 0.98 scale about
  // its centre) moves off the host's; the stage plays in the host's px, as for the frame family.
  const r = rig({ world: cueWorld() });
  await inHall(r);
  // The root mid-entrance: offset and scaled from the host's 360 x 640 (its entrance scales 0.98 -> 1).
  const root = { getBoundingClientRect: () => ({ left: 10, top: 20, right: 361, bottom: 644, width: 351, height: 624, x: 10, y: 20 }) as DOMRect };
  const el = { closest: (sel: string) => (sel === '[data-cue-root]' ? root : null) } as unknown as HTMLElement;
  const tapAt = (point: { x: number; y: number } | null): CueEvent => ({
    cue: { kind: 'ui', control: 'bare-art', item: null, index: null },
    box: null,
    point,
    diff: [],
    el,
  });
  const mark = r.cues.length;
  r.explore.oncue?.(tapAt({ x: 30, y: 40 }));
  r.explore.oncue?.(tapAt(null));
  expect(r.cues.slice(mark).map((e) => [keyOf(e.cue), e.point])).toEqual([
    ['ui:bare-art', { x: 40, y: 60 }],
    ['ui:bare-art', null],
  ]);
  // A host off the page's origin: the offset is the two rects' difference.
  r.host.stageHost = () =>
    ({ getBoundingClientRect: () => ({ left: 2, top: 6, right: 362, bottom: 646, width: 360, height: 640, x: 2, y: 6 }) as DOMRect }) as unknown as HTMLElement;
  const moved = r.cues.length;
  r.explore.oncue?.(tapAt({ x: 30, y: 40 }));
  expect(r.cues.slice(moved).map((e) => e.point)).toEqual([{ x: 38, y: 54 }]);
  r.yields.dispose();
  expect(r.explore.oncue).toBeUndefined();
});

// ---------------------------------------------------------------------------------------------------------------
// GM6c2: the per-player values (per-player §5.2 / §5.5): the frame's wait, its ends and the Retry prompt

test('yields: a per-player puzzle whose world failed ends failed without a session', async () => {
  const r = rig({ world: valuesWorld() });
  const failed: WorldState = { ...EMPTY_WORLD_STATE, puzzles: { [SAFE]: { outcome: 'failed', attempts: 0, hintsOpened: 0 } } };
  r.yields.restore(failed, null, null);
  await r.yields.onYield({ kind: 'puzzle', puzzle: SAFE, then: AFTER });
  // No session, no frame, no attempt: the run ends failed again and the story goes on.
  expect([r.puzzle.frame, r.calls.host, r.calls.attempts]).toEqual([null, 0, 0]);
  expect(r.events.map((e) => (e.kind === 'puzzle_ended' ? e.outcome : e.kind))).toEqual(['failed']);
  expect(r.entered.map((e) => e.knot)).toEqual(['after']);
  r.yields.dispose();
});

test('yields: a spent run in a fresh world restarts before Try opens', async () => {
  const r = rig({ world: valuesWorld() });
  r.yields.chapterEntered();
  r.values[0]?.answer(valuesOf({ safe: body(3, { spent: true }) }));
  await settle();
  // The body named a spent run in a world that plays it with no outcome of its own: the restart is posted at once.
  expect(r.restarts.map((x) => [x.id, x.from])).toEqual([['ch1.safe', 3]]);
  void r.yields.onYield({ kind: 'puzzle', puzzle: SAFE, then: AFTER });
  await settle();
  expect(r.restarts.length).toBe(1);
  expect(r.puzzle.frame).toMatchObject({ busy: true, line: 'checking' });
  expect(puzzleKeys(r)).toEqual(['puzzle:checking', 'puzzle:opened']);
  r.restarts[0]?.answer(restarted(body(4)));
  await settle();
  expect(r.puzzle.frame).toMatchObject({ busy: false, line: 'idle' });
  expect(puzzleKeys(r)).toEqual(['puzzle:checking', 'puzzle:opened', 'puzzle:renewed']);
  r.yields.dispose();
});

test('yields: a lock tap while values load opens the frame checking', async () => {
  const r = rig({ world: valuesWorld() });
  r.yields.chapterEntered();
  await inHall(r);
  const mark = r.cues.length;
  r.yields.layer.ontap(key('hall.chest'));
  await settle();
  expect(r.puzzle.frame).toMatchObject({ busy: true, line: 'checking' });
  expect(puzzleKeys(r, mark)).toEqual(['puzzle:checking', 'puzzle:opened']);
  r.values[0]?.answer(valuesOf({ safe: body(1) }));
  await settle();
  expect(r.puzzle.frame).toMatchObject({ busy: false, line: 'idle' });
  expect(puzzleKeys(r, mark)).toEqual(['puzzle:checking', 'puzzle:opened', 'puzzle:ready']);
  r.yields.dispose();
});

test('yields: values that land in an open frame play ready', async () => {
  const r = rig({ world: valuesWorld() });
  r.yields.chapterEntered();
  void r.yields.onYield({ kind: 'puzzle', puzzle: SAFE, then: AFTER });
  await settle();
  expect(r.puzzle.frame).toMatchObject({ busy: true, line: 'checking' });
  const mark = r.cues.length;
  r.values[0]?.answer(valuesOf({ safe: body(1, { attemptsLeft: 2 }) }));
  await settle();
  // The `ready` cue carries the attempts left the frame now shows (the base's two `ready` sites do the same).
  expect(puzzleKeys(r, mark)).toEqual(['puzzle:ready@2']);
  expect(r.puzzle.frame).toMatchObject({ busy: false, line: 'idle', attemptsLeft: 2 });
  r.yields.dispose();
});

test("yields: a values failure ends the frame's wait with ready", async () => {
  // M-P7c: a waiting frame ends its wait the same way whether the values land or the load rejects - `idle` with
  // `puzzle:ready`, never the attempt's own `offline` row (nothing was posted yet, so nothing is offline). The
  // failure's own surface is the Retry prompt.
  const r = rig({ world: valuesWorld() });
  r.yields.chapterEntered();
  void r.yields.onYield({ kind: 'puzzle', puzzle: SAFE, then: AFTER });
  await settle();
  expect(r.puzzle.frame).toMatchObject({ busy: true, line: 'checking' });
  const mark = r.cues.length;
  r.values[0]?.answer(NETWORK); // the chapter's values load rejects under the waiting frame
  await settle();
  expect(puzzleKeys(r, mark)).toEqual(['puzzle:ready']);
  expect(r.puzzle.frame).toMatchObject({ busy: false, line: 'idle' });
  expect(r.vm.toasts.map((t) => t.key)).toEqual(['values_failed']);
  r.yields.dispose();
});

test('yields: a refresh during a try plays only the outcome', async () => {
  // M-P8c: the attempt in flight owns the frame - a same-run count change the store learns during the try writes
  // nothing, and that attempt's own reply settles the frame with its outcome alone (no values cue after it).
  const held = deferred<void>();
  const r = rig({
    world: valuesWorld(),
    attempts: [{ ok: true, value: { correct: false, solved: false, attemptsLeft: 2, spent: false } }],
    attemptGate: held.promise,
  });
  r.yields.chapterEntered();
  r.values[0]?.answer(valuesOf({ safe: body(3, { attemptsLeft: 3 }) }));
  await settle();
  void r.yields.onYield({ kind: 'puzzle', puzzle: SAFE, then: AFTER });
  await settle();
  expect(r.puzzle.frame?.attemptsLeft).toBe(3);
  const mark = r.cues.length;
  r.yields.host.ontry(); // the attempt is in flight
  await settle();
  r.yields.activated(); // another device's wrong answer reaches the store during the try
  r.values[1]?.answer(valuesOf({ safe: body(3, { attemptsLeft: 2 }) }));
  await settle();
  expect(puzzleKeys(r, mark)).toEqual(['puzzle:checking']);
  held.resolve();
  await settle();
  expect(puzzleKeys(r, mark)).toEqual(['puzzle:checking', 'puzzle:wrong']);
  expect([r.puzzle.frame?.line, r.puzzle.frame?.attemptsLeft]).toEqual(['wrong', 2]);
  r.yields.dispose();
});

test('yields: a store change during a countdown waits for its zero', async () => {
  // M-P7e: a 429's countdown owns the frame - a store change mid-countdown patches nothing and cues nothing, and the
  // zero's one pass takes the store's patch with the one cue.
  const r = rig({ world: valuesWorld(), attempts: [httpError(429, 2)] });
  r.yields.chapterEntered();
  r.values[0]?.answer(valuesOf({ safe: body(3, { attemptsLeft: 3 }) }));
  await settle();
  void r.yields.onYield({ kind: 'puzzle', puzzle: SAFE, then: AFTER });
  await settle();
  r.yields.host.ontry(); // the 429 starts the countdown
  await settle();
  expect([r.puzzle.frame?.line, r.puzzle.frame?.retryAfter, r.puzzle.frame?.attemptsLeft]).toEqual(['rate-limited', 2, 3]);
  const at = r.cues.length;
  r.yields.activated(); // another device's answer reaches the store while the countdown runs
  r.values[1]?.answer(valuesOf({ safe: body(3, { attemptsLeft: 2 }) }));
  await settle();
  expect(puzzleKeys(r, at)).toEqual([]);
  expect([r.puzzle.frame?.line, r.puzzle.frame?.retryAfter, r.puzzle.frame?.attemptsLeft]).toEqual(['rate-limited', 2, 3]);
  r.clock.advance(2000);
  await settle();
  expect(puzzleKeys(r, at)).toEqual(['puzzle:rate-limited@1', 'puzzle:ready@2']);
  expect([r.puzzle.frame?.line, r.puzzle.frame?.attemptsLeft, r.puzzle.frame?.retryAfter]).toEqual(['idle', 2, null]);
  r.yields.dispose();
});

test('yields: a run change in an open frame plays renewed', async () => {
  const r = rig({ world: valuesWorld() });
  r.yields.chapterEntered();
  r.values[0]?.answer(valuesOf({ safe: body(3) }));
  await settle();
  void r.yields.onYield({ kind: 'puzzle', puzzle: SAFE, then: AFTER });
  await settle();
  expect(r.puzzle.frame).toMatchObject({ busy: false, line: 'idle' }); // a ready entry opens as built
  const mark = r.cues.length;
  r.yields.activated();
  r.values[1]?.answer(valuesOf({ safe: body(4) }));
  await settle();
  expect(puzzleKeys(r, mark)).toEqual(['puzzle:renewed']);
  expect(r.vm.toasts.map((t) => t.key)).toEqual([]); // the same digits: no code-changed note
  r.yields.dispose();
});

test('yields: values that land before the host chunk play no frame cue', async () => {
  const host = deferredHost();
  const r = rig({ world: valuesWorld(), loaders: { puzzleHost: host.loader } });
  r.yields.chapterEntered();
  void r.yields.onYield({ kind: 'puzzle', puzzle: SAFE, then: AFTER });
  await settle();
  expect(r.puzzle.frame).toMatchObject({ busy: true, line: 'checking' });
  expect(r.puzzle.host).toBeNull();
  const mark = r.cues.length;
  r.values[0]?.answer(valuesOf({ safe: body(1) }));
  await settle();
  // The patch lands on a frame that is not shown yet, so the wait's end plays nothing.
  expect(r.puzzle.frame).toMatchObject({ busy: false, line: 'idle' });
  expect(puzzleKeys(r, mark)).toEqual([]);
  host.land();
  await settle();
  expect(r.puzzle.host).toBe(HOST);
  // The chunk write shows the frame in its settled state: no `checking`, no `ready`.
  expect(puzzleKeys(r, mark)).toEqual(['puzzle:opened']);
  r.yields.dispose();
});

test('yields: dispose dismisses the values prompt and a queued prompt stays down', async () => {
  const r = rig({ world: valuesWorld() });
  r.yields.chapterEntered();
  r.values[0]?.answer(NETWORK);
  await settle();
  expect(r.vm.toasts.map((t) => t.key)).toEqual(['values_failed']);
  r.yields.dispose();
  expect(r.vm.toasts.map((t) => t.key)).toEqual([]); // dismissed at the teardown
  r.yields.dispose(); // a second call is a no-op
  expect(r.vm.toasts.map((t) => t.key)).toEqual([]);
  // A prompt scheduled before a teardown stays down: an unheld chapter's render queues one, and the teardown wins.
  const q = rig({ world: valuesWorld() });
  q.yields.render('$code(safe)', null);
  q.yields.dispose();
  await settle();
  expect(q.vm.toasts.map((t) => t.key)).toEqual([]);
});

test('yields: a chapter change restarts nothing of the chapter left', async () => {
  const r = rig({ world: valuesWorld() });
  r.yields.chapterEntered();
  r.values[0]?.answer(valuesOf({ safe: body(3, { spent: true }) }));
  await settle();
  expect(r.restarts.map((x) => x.from)).toEqual([3]);
  r.restarts[0]?.answer(NETWORK); // its restart failed: the spent run stays owed
  await settle();
  expect(r.vm.toasts.map((t) => t.key)).toEqual(['values_failed']);
  const posted = r.restarts.length;
  r.yields.chapterChanged(EMPTY_WORLD_STATE); // nothing of the chapter left is reconciled
  r.yields.chapterEntered(); // the new generation fetches its own values
  await settle();
  expect(r.restarts.length).toBe(posted);
  expect(r.values.length).toBe(2);
  expect(r.vm.toasts.map((t) => t.key)).toEqual([]);
  r.yields.dispose();
});

test('yields: a render that meets a puzzle the store does not hold shows the Retry prompt', async () => {
  const r = rig({ world: valuesWorld() });
  // No generation: the chapter's per-player puzzle is unheld, so the render masks it and brings the Retry prompt.
  expect(r.yields.render('$code(safe)', null).text).toBe('····');
  await settle();
  expect(r.vm.toasts.map((t) => t.key)).toEqual(['values_failed']);
  const toast = r.vm.toasts[0];
  if (toast?.kind === 'prompt') {
    toast.actions[0].run();
  }
  await settle();
  expect(r.values.length).toBe(1); // Retry loads the chapter
  r.values[0]?.answer(valuesOf({ safe: body(1) }));
  await settle();
  expect(r.yields.render('$code(safe)', null).text).toBe('1847');
  expect(r.vm.toasts.map((t) => t.key)).toEqual([]);
  r.yields.dispose();
});

test('yields: a document that meets a puzzle the store does not hold shows the Retry prompt', async () => {
  const r = rig({ world: worldTextValuesWorld() });
  // No generation: `safe` is unheld, so the diary's paragraph masks it - and the Retry prompt comes up through the
  // same `render` the facade wraps the explore chunk's `shownText` with (GM6c4 C1).
  await inHall(r);
  r.yields.layer.ontap(key('hall.diary'));
  await settle();
  expect(r.explore.docs[0]?.body[0]?.text).toBe('Код: ····.');
  // The take's own note aside, the one prompt on screen is the Retry one.
  expect(r.vm.toasts.filter((t) => t.kind === 'prompt').map((t) => t.key)).toEqual(['values_failed']);
  r.yields.dispose();
});

test('yields: an item description that meets a puzzle the store does not hold shows the Retry prompt', async () => {
  const r = rig({ world: worldTextValuesWorld() });
  // The second world surface: a held item's description routes through the same wrapper.
  await inHall(r);
  r.yields.layer.ontap(key('hall.medal'));
  await settle();
  expect(r.explore.items[0]?.desc.text).toBe('Код: ····.');
  expect(r.vm.toasts.filter((t) => t.kind === 'prompt').map((t) => t.key)).toEqual(['values_failed']);
  r.yields.dispose();
});

test('yields: a value change re-renders the open document only where it holds the value', async () => {
  const r = rig({ world: worldTextValuesWorld() });
  r.yields.chapterEntered();
  r.values[0]?.answer(valuesOf({ safe: body(1) }));
  await settle();
  await inHall(r);
  r.yields.layer.ontap(key('hall.diary'));
  await settle();
  r.yields.layer.onread('diary' as DocId);
  expect(r.explore.panel).toEqual({ kind: 'doc', doc: 'diary' });
  expect(r.explore.docs.map((d) => d.body.map((p) => p.text))).toEqual([['Код: 1847.', 'Без значения.']]);
  // A refetch brings another run's value: the facade's own store listener relabels the views, so the paragraph that
  // holds the value re-renders and the one that does not is untouched.
  r.yields.activated();
  r.values[1]?.answer(valuesOf({ safe: body(2, { value: [2, 0, 2, 4] }) }));
  await settle();
  expect(r.explore.docs.map((d) => d.body.map((p) => p.text))).toEqual([['Код: 2024.', 'Без значения.']]);
  r.yields.dispose();
});

test('yields: chapterLeft installs the empty stage and drops the chapter left', async () => {
  // GM6c2 C5 (RULING 159 (b)): the paywall's `restore(EMPTY_WORLD_STATE, null, null)` is the facade's own. `left` is
  // set before any host write, so the store's generation of the chapter left is dropped and no reconcile restarts its
  // spent run against the empty world; the rooms and their holders, the panel and the overlays go with the stage. Both
  // branches: the runtime's once its chunk has landed, the facade's before it.
  const spent: WorldState = { ...EMPTY_WORLD_STATE, puzzles: { [SAFE]: { outcome: 'failed', attempts: 3, hintsOpened: 0 } } };
  const rooms = (r: Rig): string[] => [...r.holders.keys()].filter((k) => k.startsWith('room:'));
  // 1. The runtime's branch, over a chapter whose rooms are on stage.
  const r = rig({ world: valuesWorld() });
  r.yields.chapterEntered();
  r.yields.restore(spent, null, null); // `safe` ended failed: its spent run owes no restart in this world
  expect(r.yields.world()).toBe(spent);
  r.values[0]?.answer(valuesOf({ safe: body(3, { spent: true }) }));
  await inHall(r);
  expect([r.explore.layer !== null, rooms(r).length > 0, r.restarts.length]).toEqual([true, true, 0]);
  r.yields.chapterLeft();
  await settle();
  expect([r.yields.world(), r.explore.layer, r.explore.panel, r.explore.selected, rooms(r), r.vm.screens.overlays.map((o) => o.kind)]).toEqual([EMPTY_WORLD_STATE, null, null, null, [], []]);
  // No restart of the chapter left and no fetch under the paywall: its generation is gone.
  expect([r.restarts.length, r.values.length]).toEqual([0, 1]);
  r.yields.dispose();
  // 2. The facade's branch: the paywall as the session's first screen, no chunk landed.
  const x = rig({ world: valuesWorld() });
  x.yields.chapterEntered();
  x.yields.restore(spent, null, null);
  x.values[0]?.answer(valuesOf({ safe: body(3, { spent: true }) }));
  x.screens.push({ kind: 'inventory' });
  x.screens.push({ kind: 'lock' });
  x.screens.setRootBack(() => undefined);
  expect([x.yields.world(), x.vm.screens.overlays.map((o) => o.kind), x.vm.screens.backVisible]).toEqual([spent, ['inventory', 'lock'], true]);
  x.yields.chapterLeft();
  expect([x.yields.world(), x.vm.screens.overlays.map((o) => o.kind), x.vm.screens.backVisible, x.restarts.length, x.values.length]).toEqual([EMPTY_WORLD_STATE, [], false, 0, 1]);
  x.yields.dispose();
});

test('yields: a value_changed reply plays renewed, never offline', async () => {
  // Per-player §5.5: a 409 `value_changed` compared nothing. The store learns the server's value, and its change
  // settles the frame with `renewed` - never the offline branch, and never a second cue from the reply itself.
  const r = rig({
    world: valuesWorld(),
    attempts: [{ ok: false, error: { kind: 'http', status: 409, code: 'value_changed', body: { error: 'value_changed', value: body(4) }, retryAfter: null } }],
  });
  r.yields.chapterEntered();
  r.values[0]?.answer(valuesOf({ safe: body(3) }));
  await settle();
  void r.yields.onYield({ kind: 'puzzle', puzzle: SAFE, then: AFTER });
  await settle();
  expect(r.puzzle.frame).toMatchObject({ busy: false, line: 'idle' });
  const mark = r.cues.length;
  r.yields.host.ontry();
  await settle();
  expect(puzzleKeys(r, mark)).toEqual(['puzzle:checking', 'puzzle:renewed']);
  expect(r.puzzle.frame).toMatchObject({ busy: false, line: 'idle' });
  r.yields.dispose();
});

test('yields: a post refused during a countdown leaves trying false', async () => {
  // E2: `o.trying = true` sits immediately after post's refusal guard and before its frame write, so a refused post
  // never owns the frame - and a store change after the countdown still settles it.
  const start = runtimeSource.indexOf('  const post = ');
  const src = runtimeSource.slice(start, runtimeSource.indexOf('\n  };\n', start));
  expect([src.indexOf('return false;') < src.indexOf('o.trying = true;'), src.indexOf('o.trying = true;') < src.indexOf('setFrame(o, { busy: true')]).toEqual([true, true]);
  const r = rig({ world: valuesWorld(), attempts: [httpError(429, 2)] });
  r.yields.chapterEntered();
  r.values[0]?.answer(valuesOf({ safe: body(3) }));
  await settle();
  void r.yields.onYield({ kind: 'puzzle', puzzle: SAFE, then: AFTER });
  await settle();
  r.yields.host.ontry(); // the 429 starts the countdown
  await settle();
  r.yields.host.ontry(); // refused: a countdown runs
  await settle();
  expect(r.calls.attempts).toBe(1);
  r.clock.advance(2000); // it ends with nothing to post
  await settle();
  const mark = r.cues.length;
  r.yields.activated(); // a refetch: the store's change still settles the frame
  r.values[1]?.answer(valuesOf({ safe: body(4) }));
  await settle();
  expect(puzzleKeys(r, mark)).toEqual(['puzzle:renewed']);
  r.yields.dispose();
});

test("yields: a value change drops the other run's tier texts from the ladder", async () => {
  const r = rig({ world: valuesWorld(), hints: ladderPort(5).port });
  const q = heldRequests(r);
  r.yields.chapterEntered();
  r.values[0]?.answer(valuesOf({ safe: body(3) }));
  await settle();
  void r.yields.onYield({ kind: 'puzzle', puzzle: SAFE, then: AFTER });
  await settle();
  r.yields.host.onhint();
  q.status({ ok: true, value: safeStatus(3, 'OLD') });
  await settle();
  expect(r.puzzle.ladder?.tiers[0]).toMatchObject({ tier: 1, text: 'OLD', state: 'unlocked' });
  r.yields.activated(); // a refetch: the run changed
  r.values[1]?.answer(valuesOf({ safe: body(4) }));
  await settle();
  // The run-3 text is gone; the tier stays unlocked with no text while the server's next status is fetched.
  expect(r.puzzle.ladder).toMatchObject({ busy: true });
  expect(r.puzzle.ladder?.tiers[0]).toMatchObject({ tier: 1, text: null, state: 'unlocked' });
  q.status({ ok: true, value: safeStatus(4, 'NEW') });
  await settle();
  expect(r.puzzle.ladder?.tiers[0]).toMatchObject({ tier: 1, text: 'NEW', state: 'unlocked' });
  r.yields.dispose();
});

test('yields: a drop plays hint-renewing and the re-fetch plays hint-shown', async () => {
  const r = rig({ world: valuesWorld(), hints: ladderPort(5).port });
  const q = heldRequests(r);
  r.yields.chapterEntered();
  r.values[0]?.answer(valuesOf({ safe: body(3) }));
  await settle();
  void r.yields.onYield({ kind: 'puzzle', puzzle: SAFE, then: AFTER });
  await settle();
  r.yields.host.onhint();
  q.status({ ok: true, value: safeStatus(3, 'OLD') });
  await settle();
  const mark = r.cues.length;
  r.yields.activated();
  r.values[1]?.answer(valuesOf({ safe: body(4) }));
  await settle();
  // The drop: the hold and one `hint-renewing` per dropped tier, and nothing else until the status answers.
  expect(ladderKeys(r, mark)).toEqual(['ui-state:waiting@hints', 'puzzle:hint-renewing@1']);
  const after = r.cues.length;
  q.status({ ok: true, value: safeStatus(4, 'NEW') });
  await settle();
  expect(ladderKeys(r, after)).toEqual(['ui-state:waited@hints', 'puzzle:hint-shown']);
  r.yields.dispose();
});

// The class guard of §8.1 point 11: every wait of the views has exactly one hold from the block that starts it to every
// block that ends it. A hold's edges as the stage keys them: `ui-state:waiting` / `waited` per panel (`room` for a
// box-less or `via` hold), and the answer in flight, opened by `puzzle:checking` and ended by the same puzzle's next
// `CHECKING_ENDS` key.

const CHECKING_ENDS_KEYS = ['wrong', 'failed', 'solved', 'offline', 'rate-limited', 'ready', 'renewed', 'reset', 'closed'];

/** The hold edges of `cues`, given the answer holds already open; the panels' open counts after them. */
function holdEdges(cues: readonly CueEvent[], open: Map<string, number>): string[] {
  const edges: string[] = [];
  for (const e of cues) {
    const c = e.cue;
    let edge: string | null = null;
    if (c.kind === 'ui-state' && (c.name === 'waiting' || c.name === 'waited')) {
      edge = `${c.name === 'waiting' ? '+' : '-'}${c.panel ?? 'room'}`;
    } else if (c.kind === 'puzzle' && c.name === 'checking') {
      edge = '+answer';
    } else if (c.kind === 'puzzle' && CHECKING_ENDS_KEYS.includes(c.name) && (open.get('answer') ?? 0) > 0) {
      edge = '-answer';
    }
    if (edge !== null) {
      const panel = edge.slice(1);
      open.set(panel, (open.get(panel) ?? 0) + (edge.startsWith('+') ? 1 : -1));
      edges.push(edge);
    }
  }
  return edges;
}

/** One block of a row's script: what it runs, and the hold edges it declares, in order. */
type Block = readonly [name: string, run: () => unknown, edges: readonly string[]];

/** Runs `blocks` on `r`, checking each block's edges and that no panel ever holds two holds, or a negative one. */
async function script(row: string, r: Rig, blocks: readonly Block[]): Promise<void> {
  const open = new Map<string, number>();
  holdEdges(r.cues, open);
  for (const [name, run, edges] of blocks) {
    const mark = r.cues.length;
    await run();
    await settle();
    const seen = holdEdges(r.cues.slice(mark), open);
    expect(seen, `${row}: ${name}`).toEqual(edges);
    expect(
      [...open].filter(([, n]) => n < 0 || n > 1),
      `${row}: ${name}: one hold per panel`,
    ).toEqual([]);
  }
  expect(
    [...open].filter(([, n]) => n !== 0),
    `${row}: every hold ended`,
  ).toEqual([]);
}

/** Deferred chunk results, landed one at a time in call order. */
function chunkQueue<T>(): { loader: () => Promise<T>; land: (v: T) => void; waiting: () => number } {
  const pending: Array<(v: T) => void> = [];
  return {
    loader: () => new Promise<T>((resolve) => pending.push(resolve)),
    land: (v) => pending.shift()?.(v),
    waiting: () => pending.length,
  };
}

type WaitCase = (row: string) => Promise<void>;

/** One case per `WaitRow` (tsc keeps the table and the rows equal). */
const WAIT_CASES: { readonly [R in WaitRow]: WaitCase } = {
  // A visual batch's loads, through `held`: the room, the take and the close-up in and out, each with a late start.
  batch: async (row) => {
    const r = rig({ world: cueWorld(), late: true });
    await inLateHall(r);
    await script(row, r, [
      ['an exit', () => r.yields.layer.ontap(key('hall.to_cellar')), ['+room']],
      ['its start', () => r.release(), ['-room']],
      ['the way back', () => r.yields.layer.ontap(key('cellar.to_hall')), ['+room']],
      ['its start', () => r.release(), ['-room']],
      ['a take', () => r.yields.layer.ontap(key('hall.medal')), []], // its picture leaves, no image loads: no hold
      ['its start', () => r.release(), []],
      ['the close-up in', () => r.yields.layer.ontap(key('hall.chest')), ['+room']],
      ['its start, the frame write and the chunk write', () => r.release(), ['-room', '+puzzle', '-puzzle']],
      ['the close-up out at an X8 Back', () => r.screens.back(), ['+room']],
      ['its start', () => r.release(), ['-room']],
    ]);
    r.yields.dispose();
    // A state change whose new picture loads (engine plan §6.4): its batch holds at the anchor.
    const v = rig({ world: visualWorld(), late: true });
    await inLateHall(v);
    await script(row, v, [
      ['a state change', () => v.yields.layer.ontap(key('hall.switch')), ['+room']],
      ['its start', () => v.release(), ['-room']],
    ]);
    v.yields.dispose();
    // The close-up out at a run's end (`ended`).
    const p = rig({ late: true, attempts: [RIGHT] });
    await script(row, p, [
      ['the close-up in', () => void p.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER }), ['+room']],
      ['its start, the frame write and the chunk write', () => p.release(), ['-room', '+puzzle', '-puzzle']],
      ['a solve, then the close-up out', () => p.yields.host.ontry(), ['+answer', '-answer', '+room']],
      ['its start', () => p.release(), ['-room']],
    ]);
    p.yields.dispose();
  },
  // A section's first explore-chunk import: it ends when the import settles, ok or failed.
  'explore-import': async (row) => {
    const chunks = chunkQueue<Result<ExploreChunk, ChunkError>>();
    const r = rig({ world: cueWorld(), loaders: { explore: chunks.loader } });
    await script(row, r, [
      ['the yield', () => void r.yields.onYield({ kind: 'explore', section: MANOR }), ['+room']],
      ['the chunk, then the first room batch', () => chunks.land({ ok: true, value: { create: createExploreController, layer: LAYER } }), ['-room', '+room', '-room']],
    ]);
    r.yields.dispose();
    const failing = chunkQueue<Result<ExploreChunk, ChunkError>>();
    const f = rig({ world: cueWorld(), loaders: { explore: failing.loader } });
    await script(row, f, [
      ['the yield', () => void f.yields.onYield({ kind: 'explore', section: MANOR }), ['+room']],
      ['the chunk failed', () => failing.land({ ok: false, error: { kind: 'chunk', detail: 'offline' } }), ['-room']],
    ]);
    expect(f.log.at(-1), `${row}: the D13 notice`).toBe('notice');
    f.yields.dispose();
    // The ninth view row (RULINGS 233 Q1): only the cue stage pending; the hold waits for it too.
    const stage = chunkQueue<Result<Component<CueStageProps>, ChunkError>>();
    const s = rig({ world: cueWorld(), loaders: { cueStage: stage.loader } });
    await script(row, s, [
      ['the yield', () => void s.yields.onYield({ kind: 'explore', section: MANOR }), ['+room']],
      ['the stage chunk, then the first room batch', () => stage.land({ ok: true, value: STAGE }), ['-room', '+room', '-room']],
    ]);
    s.yields.dispose();
  },
  // A frame's chunk imports (the host and the type) and a chunk Retry, unshown (no host yet) and shown.
  'frame-chunks': async (row) => {
    const host = chunkQueue<Result<Component<PuzzleHostProps>, ChunkError>>();
    const ui = chunkQueue<Result<Component<PuzzleUiProps>, ChunkError>>();
    const r = rig({ world: puzzleWorld(), loaders: { puzzleHost: host.loader, puzzleUi: ui.loader } });
    await script(row, r, [
      ['the frame write (unshown)', () => void r.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER }), ['+puzzle']],
      ['the host chunk', () => host.land({ ok: true, value: HOST }), []],
      ['the type chunk failed: the chunk write', () => ui.land({ ok: false, error: { kind: 'chunk', detail: 'offline' } }), ['-puzzle']],
      ['Retry', () => r.yields.host.onretry(), ['+puzzle']],
      ['the reload: the chunk write', () => (host.land({ ok: true, value: HOST }), ui.land({ ok: true, value: TYPE_UI })), ['-puzzle']],
      ['a second open (shown at its write)', () => void r.yields.onYield({ kind: 'puzzle', puzzle: PIECES, then: AFTER }), ['+puzzle']],
      ['its chunk write', () => (host.land({ ok: true, value: HOST }), ui.land({ ok: true, value: TYPE_UI })), ['-puzzle']],
    ]);
    r.yields.dispose();
    // `endFrame`: an X8 Back before the chunks land ends the hold; their late result writes nothing.
    const xHost = chunkQueue<Result<Component<PuzzleHostProps>, ChunkError>>();
    const x = rig({ world: cueWorld(), loaders: { puzzleHost: xHost.loader } });
    await inHall(x);
    await script(row, x, [
      ['a lock tap: the close-up in, the frame write', () => x.yields.layer.ontap(key('hall.chest')), ['+room', '-room', '+puzzle']],
      ['an X8 Back: endFrame, the close-up out', () => x.screens.back(), ['-puzzle', '+room', '-room']],
      [
        'the late chunks',
        () => {
          while (xHost.waiting() > 0) {
            xHost.land({ ok: true, value: HOST });
          }
        },
        [],
      ],
    ]);
    expect([x.puzzle.frame, x.puzzle.host], `${row}: the dropped open writes nothing`).toEqual([null, null]);
    x.yields.dispose();
    // The ninth view row (RULINGS 233 Q1): only the cue stage pending (a fresh session has no stage slot yet).
    const stage = chunkQueue<Result<Component<CueStageProps>, ChunkError>>();
    const s = rig({ world: puzzleWorld(), loaders: { cueStage: stage.loader } });
    await script(row, s, [
      ['the frame write', () => void s.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER }), ['+puzzle']],
      ['the stage chunk: the chunk write', () => stage.land({ ok: true, value: STAGE }), ['-puzzle']],
    ]);
    s.yields.dispose();
  },
  // An answer in flight: `post`'s `puzzle:checking` to the reply's key, the countdown's first tick or the end cue.
  answer: async (row) => {
    const gate = deferred<void>();
    const r = rig({ world: puzzleWorld(), attempts: [WRONG, httpError(429, 2), RIGHT], attemptGate: gate.promise });
    await r.yields.onYield({ kind: 'puzzle', puzzle: CABINET, then: AFTER });
    await script(row, r, [
      ['Try', () => r.yields.host.ontry(), ['+answer']],
      ['the wrong reply', () => gate.resolve(), ['-answer']],
      ['Try', () => r.yields.host.ontry(), ['+answer', '-answer']],
      ['the countdown', () => r.clock.advance(2000), []],
      ['Try: solved', () => r.yields.host.ontry(), ['+answer', '-answer']],
    ]);
    r.yields.dispose();
  },
  // A ladder request (the status, a use): `setLadder`'s busy edges, and Back over a request in flight.
  ladder: async (row) => {
    const status = deferred<void>();
    const use = deferred<void>();
    const w = ladderPort(5);
    const r = rig({ status: LADDER_STATUS, statusGate: status.promise, hints: w.port });
    await r.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
    await script(row, r, [
      ['Hint', () => r.yields.host.onhint(), ['+hints']],
      ['the status', () => status.resolve(), ['-hints']],
      ['a use', () => ((w.state.gate = use.promise), r.yields.host.onusehint(2)), ['+hints']],
      ['its answer', () => use.resolve(), ['-hints']],
    ]);
    r.yields.dispose();
    const b = rig({ statusGate: new Promise<void>(() => undefined), hints: ladderPort(5).port });
    await b.yields.onYield({ kind: 'puzzle', puzzle: DRAWER, then: AFTER });
    await script(row, b, [
      ['Hint', () => b.yields.host.onhint(), ['+hints']],
      ['Back over the request', () => b.screens.back(), ['-hints']],
    ]);
    b.yields.dispose();
  },
  // A per-player frame's values wait (GM6c2): the frame write's `puzzle:checking` to the values' `puzzle:ready`.
  values: async (row) => {
    const host = chunkQueue<Result<Component<PuzzleHostProps>, ChunkError>>();
    const r = rig({ world: valuesWorld(), loaders: { puzzleHost: host.loader } });
    r.yields.chapterEntered();
    r.puzzle.host = HOST; // shown at its write, so the wait opens there
    await script(row, r, [
      ['the frame write', () => void r.yields.onYield({ kind: 'puzzle', puzzle: SAFE, then: AFTER }), ['+answer', '+puzzle']],
      ['the chunk write', () => host.land({ ok: true, value: HOST }), ['-puzzle']],
      ['the values', () => r.values[0]?.answer(valuesOf({ safe: body(1) })), ['-answer']],
    ]);
    r.yields.dispose();
  },
  // A per-player frame over a restart in flight: the frame write's `puzzle:checking` to the restart's `puzzle:renewed`.
  restart: async (row) => {
    const host = chunkQueue<Result<Component<PuzzleHostProps>, ChunkError>>();
    const r = rig({ world: valuesWorld(), loaders: { puzzleHost: host.loader } });
    r.yields.chapterEntered();
    r.values[0]?.answer(valuesOf({ safe: body(3, { spent: true }) }));
    await settle();
    r.puzzle.host = HOST;
    await script(row, r, [
      ['the frame write over the restart in flight', () => void r.yields.onYield({ kind: 'puzzle', puzzle: SAFE, then: AFTER }), ['+answer', '+puzzle']],
      ['the chunk write', () => host.land({ ok: true, value: HOST }), ['-puzzle']],
      ['the restart', () => r.restarts[0]?.answer(restarted(body(4))), ['-answer']],
    ]);
    r.yields.dispose();
  },
};

test('yields: every wait of the views holds a motion', async () => {
  for (const [row, run] of Object.entries(WAIT_CASES)) {
    await run(row);
  }
});

type UnheldCase = (row: string) => Promise<void>;

/** Lets the facade's chunk request reach its loader, which stays pending: nothing can land while it waits. */
async function chunkRequested(): Promise<void> {
  for (let i = 0; i < 100 && runtimeGate.loads === 0; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

/** One case per `UnheldRow` (tsc keeps the table and the rows equal): no wait-cue while the request runs. */
const UNHELD_CASES: { readonly [R in UnheldRow]: UnheldCase } = {
  // The facade's own chunk request (lever Y, RULING 144): the step transition covers it, and the session's bus is
  // created inside the runtime, so no cue of any kind can exist between the trigger and the landing; the yield's holds
  // begin only once the runtime has landed. A hold emitted in that window fails this case.
  'app/yields.ts loadRuntime import()': async (row) => {
    const chunks = chunkQueue<Result<ExploreChunk, ChunkError>>();
    const gate = deferred<void>();
    runtimeGate.load = gate.promise;
    runtimeGate.loads = 0;
    // The registered factory again: it invalidates the chunk's cached module, so the facade's request runs the loader.
    vi.doMock('./yield-runtime.ts', async (importOriginal) => {
      await chunkRequest();
      return gatedRuntime(await importOriginal<typeof import('./yield-runtime.ts')>());
    });
    try {
      const r = rig({ world: cueWorld(), loaders: { explore: chunks.loader } });
      void r.yields.onYield({ kind: 'explore', section: MANOR }); // the trigger: the facade requests its chunk
      await chunkRequested();
      // (i) the request happened inside this window, and its loader is still pending.
      expect(runtimeGate.loads, `${row}: the chunk request ran the loader`).toBe(1);
      // (ii) no wait-cue of any kind from the trigger to the landing: no bus exists, so nothing can carry one.
      expect([r.sceneCalls(), r.cues], `${row}: no cue while the chunk is pending`).toEqual([0, []]);
      expect(
        [r.calls.explore, r.calls.host, r.log.filter((l) => l.startsWith('apply:')), r.explore.layer],
        `${row}: the yield has not run`,
      ).toEqual([0, 0, [], null]);
      // (iii) the landing: the holds appear as before, which proves the observation itself works.
      await script(row, r, [
        ['the runtime chunk lands: the yield\'s hold', () => gate.resolve(), ['+room']],
        ['the explore chunk, then the first room batch', () => chunks.land({ ok: true, value: { create: createExploreController, layer: LAYER } }), ['-room', '+room', '-room']],
      ]);
      r.yields.dispose();
    } finally {
      runtimeGate.load = null;
    }
  },
};

test('yields: every unheld request of the views holds no motion', async () => {
  for (const [row, run] of Object.entries(UNHELD_CASES)) {
    await run(row);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// GM8h: a device drawn inside its view room (engine plan §7.5 "Host", "Lifecycle", "Working state", "Full commit",
// "Posting per reply kind", "Demonstration", "Attempts"). No registered type is a view before GM8a
// (`puzzles/rules/index.ts`), so every device here is a fixture view type: the world is decoded with `DEVICE_TYPES` and
// the sessions take them as `h.puzzleTypes` (D1's non-vacuity: a world decoded without them refuses the device).

type PartsParams = { readonly parts: number };

/** A fixture view type's data half: `parts` parts of 0..2, all 0 at the start; a saved work fits while it holds them. */
function viewType<T extends string>(type: T, over: Partial<PuzzleTypeData<T, PartsParams>> = {}): PuzzleTypeData<T, PartsParams> {
  return {
    type,
    check: 'commit',
    goal: 'secret',
    presentation: 'view',
    wrong: 'posted',
    commit: 'control',
    decodeParams: (raw) => (typeof raw === 'object' && raw !== null && 'parts' in raw && typeof raw.parts === 'number' ? { ok: true, value: { parts: raw.parts } } : { ok: false, error: 'parts' }),
    answerShape: (p) => ({ len: p.parts, max: 2 }),
    initial: (p) => new Array<number>(p.parts).fill(0),
    startShown: (p) => new Array<number>(p.parts).fill(0),
    workFits: (p, work) => work.length === p.parts && work.every((v) => Number.isInteger(v) && v >= 0 && v <= 2),
    ...over,
  };
}

/** A configuration device posted by its commit part (`commit: 'control'`), its wrong posted: a `setting`. */
const DIALS = viewType('dials');
/** A configuration device that knows a wrong press itself (`wrong: 'local'`): no POST checks it. */
const BELLS = viewType('bells', { wrong: 'local' });
/**
 * A sequence device (`commit: 'full'`): it starts empty, each press adds a position, and the press that holds every
 * position posts; a saved work fits while it is no longer than the sequence.
 */
const RITE = viewType('rite', {
  commit: 'full',
  initial: () => [],
  startShown: () => null,
  workFits: (p, work) => work.length <= p.parts && work.every((v) => Number.isInteger(v) && v >= 0 && v <= 2),
});
/** A reach device with its goal shown and no wrong state: its UI reports a reached configuration (`onreach`). */
const LATCH = viewType('latch', { check: 'reach', goal: 'shown', wrong: 'none' });
/** A shown-goal reach device that demonstrates its goal (the parts 2, 0, 1) and knows a wrong press itself. */
const CHIMES = viewType('chimes', { check: 'reach', goal: 'shown', wrong: 'local', demo: () => [2, 0, 1] });
const DEVICE_TYPES: PuzzleTypes = [...PUZZLE_TYPES, DIALS, BELLS, RITE, LATCH, CHIMES];
/**
 * A reach press list (GM8h2 D11): it starts empty, each press adds the part pressed (a value below `parts`, so every
 * value is a part a composed pin can resolve), it demonstrates its goal (the parts 2, 0, 1) and knows a wrong press
 * itself. Passed by `types` beside `DEVICE_TYPES` (BOOM's form), so no rig on them changes. No composed pin reuses RITE
 * at `parts: 2`, whose values reach 2.
 */
const CHANT = viewType('chant', {
  check: 'reach',
  goal: 'shown',
  wrong: 'local',
  initial: () => [],
  startShown: () => null,
  demo: () => [2, 0, 1],
  answerShape: (p) => ({ len: p.parts, max: p.parts - 1 }),
  workFits: (p, w) => w.length <= p.parts && w.every((v) => Number.isInteger(v) && v >= 0 && v < p.parts),
});
const CHANT_TYPES: PuzzleTypes = [...DEVICE_TYPES, CHANT];
/** The device world's knobs: its device's parts, attempt limit and hint tiers, the type registry, its part decor, and whether the server draws its answer. */
type DeviceWorldOptions = { parts?: number; maxAttempts?: number | null; hintTiers?: number; types?: PuzzleTypes; decor?: boolean; perPlayer?: boolean };
const DEV = 'dev' as PuzzleLocalId;
/** The device hotspot's own rect (GM8h2 D5): apart from every other hotspot's `RECT`, so a box read off the exit taken or
 *  any other button can never pass for the device's. */
const DIAL_RECT = [300, 700, 240, 300] as const;
/** The device's box on the rig's 360 x 640 stage host, in the hotspots' form (cover, then the minimum tap target). */
const DIAL_BOX = minTarget(toStage(DIAL_RECT, cover({ w: 360, h: 640 }, ROOM_SOURCE)), MIN_TARGET_PX);

/**
 * hall -> panel, a view of the hall whose `device` is `dial`: a zero-slot lock of the puzzle `dev`, of the fixture type
 * `type` (its onFail gives the coin, so a failed run fires `fail:panel.dial`). The hall holds the code lock `chest` (the
 * puzzle `gate`) and an exit to the knot `after`; the panel holds `safe`, a lock of the view-type puzzle `loose` that is
 * not the room's device (a site the story gate refuses, `world/view-type-site`: here only to prove the runtime's own
 * narrowing), and an exit to the knot `after`. `types` decodes it (default `DEVICE_TYPES`); with `decor`, the panel draws
 * one lever per part, up while its part is 1 (GM8i's `part` atom, as a real device's parts are drawn).
 */
function deviceWorld(type: string, o: DeviceWorldOptions = {}): WorldPublic {
  const parts = o.parts ?? 3;
  const puzzle = (t: string, title: string, maxAttempts: number | null): Json => ({
    type: t,
    title: txt(title),
    prompt: txt('prompt'),
    closeup: null,
    params: { parts },
    maxAttempts,
    giveUp: false,
    // Exactly one of `solution` / `perPlayer` (the decoder's own rule): the server draws a per-player device's answer.
    ...(o.perPlayer === true && t === type ? { perPlayer: { positions: null, distinct: false, exclude: [] } } : { solution: new Array<number>(parts).fill(1) }),
    hints: Array.from({ length: o.hintTiers ?? 1 }, (_, i) => txt(`hint ${i + 1}`)),
  });
  const toKnot = (id: string): Json => ({ id, kind: 'exit', rect: RECT, label: txt(id), to: { story: 'after' }, lock: null, sfx: null });
  const lever = (index: number): Json => ({
    id: `lever${index}`,
    prop: 'lever',
    rect: [100 + 220 * index, 900, 160, 320],
    z: 1,
    states: { up: { prop: 'lever_up' } },
    is: [{ when: { part: { puzzle: 'dev', index, is: 1 } }, state: 'up' }],
  });
  const raw = {
    format: 1,
    items: { coin: { name: txt('Монета'), desc: txt('d'), glyph: 'sun' } },
    docs: {},
    puzzles: { dev: puzzle(type, 'device', o.maxAttempts ?? null), loose: puzzle('dials', 'loose', null), gate: code(null, null) },
    sections: {
      manor: {
        start: 'hall',
        bgm: null,
        rooms: {
          hall: { bg: 'hall', title: txt('Hall'), onEnter: [], hotspots: [exit('to_panel', 'panel'), box('chest', lockOf([], 'gate')), toKnot('out')] },
          panel: {
            bg: 'cellar',
            title: txt('Panel'),
            onEnter: [],
            hotspots: [{ ...box('dial', { ...lockOf([], 'dev'), onFail: [{ give: 'coin' }] }), rect: DIAL_RECT }, box('safe', lockOf([], 'loose')), toKnot('leave')],
            ...(o.decor === true ? { decor: Array.from({ length: parts }, (_, i) => lever(i)) } : {}),
            view: { of: 'hall' },
            device: 'dial',
          },
        },
      },
    },
  };
  const r = decodeWorldSource(raw, { types: o.types ?? DEVICE_TYPES });
  if (!r.ok) {
    throw new Error(`invariant: the device fixture world decodes: ${JSON.stringify(r.error)}`);
  }
  if (o.perPlayer !== true) {
    return { ...toPublic(r.value), mods: r.value.mods, version: '8888888888888888' };
  }
  // A per-player puzzle's answer shape is the DECODER's (world/decode.ts `publicPuzzle`), never the emitted body's.
  const pub = decodeWorldPublic({ ...toPublic(r.value), version: '8888888888888888' }, { types: o.types ?? DEVICE_TYPES });
  if (!pub.ok) {
    throw new Error(`invariant: the per-player device fixture world decodes as public: ${JSON.stringify(pub.error)}`);
  }
  return pub.value;
}

/** A rig over the device world of `type`, its sessions given `types` (default `DEVICE_TYPES`). */
const deviceRig = (type: string, o: RigOptions & DeviceWorldOptions = {}): Rig =>
  rig({ ...o, world: deviceWorld(type, o), puzzleTypes: o.types ?? DEVICE_TYPES });

/** In the hall, then into the panel: the arrival opens the device. */
async function atDevice(r: Rig): Promise<void> {
  await inHall(r);
  r.yields.layer.ontap(key('hall.to_panel'));
  await settle();
  expect(roomOf(r)).toBe('panel');
}

test("yields: a frame is a view only for the shown room's device of a view type", async () => {
  // D2 (RULINGS 363): a frame is `view` when its type's presentation is `view` and its open is the explore-mode open of
  // the shown room's device, read when the open runs; every other open of a view type is an overlay, so a view instance
  // never renders nowhere (both are sites the story gate refuses: `world/view-type-site`).
  const r = deviceRig('dials');
  await atDevice(r);
  // The arrival's open: the shown room's device, of a view type; it pushes no `puzzle` overlay.
  expect([r.puzzle.frame?.mode, r.puzzle.frame?.type, r.puzzle.frame?.title, r.puzzle.frame?.presentation]).toEqual(['explore', 'dials', 'device', 'view']);
  expect(r.vm.screens.overlays.map((v) => v.kind)).toEqual([]);
  // A view-type puzzle behind a lock that is not the room's device: an overlay, with its overlay pushed.
  r.yields.layer.ontap(key('panel.safe'));
  await settle();
  expect([r.puzzle.frame?.title, r.puzzle.frame?.presentation]).toEqual(['loose', 'overlay']);
  expect(r.vm.screens.overlays.map((v) => v.kind)).toEqual(['puzzle']);
  r.yields.dispose();
  // The device's own puzzle opened by a linear yield: an overlay.
  const x = deviceRig('dials');
  await x.yields.onYield({ kind: 'puzzle', puzzle: DEV, then: AFTER });
  expect([x.puzzle.frame?.mode, x.puzzle.frame?.title, x.puzzle.frame?.presentation]).toEqual(['linear', 'device', 'overlay']);
  x.yields.dispose();
});

/** The kinds on the screens stack, bottom first. */
const overlaysOf = (r: Rig): string[] => r.vm.screens.overlays.map((v) => v.kind);

/** The shown frame's id, which the test then holds the frame to. */
function frameId(r: Rig): number {
  const f = r.puzzle.frame;
  if (f === null) {
    throw new Error('expected a shown frame');
  }
  return f.id;
}

test('yields: hints opened in a device view keep the session and show the ladder', async () => {
  // D3 (RULINGS 363): X8 closes an overlay frame whose `puzzle` overlay left the stack; a device pushes none, so the
  // hints sheet over it is no Back and the frame stays with its session.
  const r = deviceRig('dials');
  await atDevice(r);
  const id = frameId(r);
  r.yields.host.onhint();
  await settle();
  expect(overlaysOf(r)).toEqual(['hints']);
  expect([r.puzzle.frame?.id, r.puzzle.frame?.presentation]).toEqual([id, 'view']);
  expect(r.puzzle.ladder).not.toBeNull();
  r.yields.dispose();
});

test('yields: closing hints leaves the device open', async () => {
  const r = deviceRig('dials');
  await atDevice(r);
  const id = frameId(r);
  r.yields.host.onhint();
  await settle();
  r.screens.back(); // Back closes the sheet, never the device under it
  await settle();
  expect(overlaysOf(r)).toEqual([]);
  expect([roomOf(r), r.puzzle.frame?.id, r.puzzle.ladder]).toEqual(['panel', id, null]);
  // The session is still open: Try posts.
  r.yields.host.ontry();
  await settle();
  expect(r.calls.attempts).toBe(1);
  r.yields.dispose();
});

test('yields: the inventory over a device keeps the session', async () => {
  const r = deviceRig('dials');
  await atDevice(r);
  const id = frameId(r);
  r.yields.layer.oninventory();
  await settle();
  expect([overlaysOf(r), r.explore.panel, r.puzzle.frame?.id]).toEqual([['inventory'], { kind: 'inventory' }, id]);
  r.screens.back();
  await settle();
  expect([overlaysOf(r), r.explore.panel, roomOf(r), r.puzzle.frame?.id]).toEqual([[], null, 'panel', id]);
  r.yields.dispose();
});

test('yields: an overlay puzzle still closes when its overlay leaves the stack', async () => {
  // X8 as built, for an overlay frame in the same world as a device: Back pops its `puzzle` overlay and closes it with
  // no outcome.
  const r = deviceRig('dials');
  await inHall(r);
  r.yields.layer.ontap(key('hall.chest'));
  await settle();
  expect([r.puzzle.frame?.presentation, overlaysOf(r)]).toEqual(['overlay', ['puzzle']]);
  const mark = r.cues.length;
  r.screens.back();
  await settle();
  expect([r.puzzle.frame, overlaysOf(r), roomOf(r)]).toEqual([null, [], 'hall']);
  expect(keysOf(r, mark).filter((k) => k.startsWith('puzzle:'))).toEqual(['puzzle:closed']);
  r.yields.host.ontry(); // no session answers
  await settle();
  expect([r.calls.attempts, r.events]).toEqual([0, []]);
  r.yields.dispose();
});

/** A device's run with a saved work (GM8i's part moves), seeded so a leave that lost it would show. */
const SEEDED_RUN: PuzzleRun = { outcome: null, attempts: 1, hintsOpened: 0, work: [1, 0, 2] };

test('yields: leaving a device view closes its session with no outcome and keeps its work', async () => {
  // D3 (RULINGS 363): a zoom-out from the device's room hides the frame and closes its session (§7.5 "Lifecycle"); the
  // close records no outcome and writes nothing, so the run keeps its work.
  const r = deviceRig('dials');
  await inHall(r);
  r.yields.restore({ ...r.yields.world(), puzzles: { [DEV]: SEEDED_RUN } }, null, { kind: 'explore', section: MANOR });
  await r.yields.onYield({ kind: 'explore', section: MANOR });
  r.yields.layer.ontap(key('hall.to_panel'));
  await settle();
  expect([roomOf(r), r.puzzle.frame?.presentation, r.yields.world().puzzles[DEV]]).toEqual(['panel', 'view', SEEDED_RUN]);
  const mark = r.cues.length;
  r.yields.layer.onleaveview();
  await settle();
  expect([roomOf(r), r.explore.inView, r.puzzle.frame]).toEqual(['hall', false, null]);
  // The zoom-out's own room effect hides it: the frame is gone at the move's cue, and its end cue comes before it.
  const move = r.cues.findIndex((e, i) => i >= mark && e.cue.kind === 'move');
  expect([move > mark, r.views[move]?.frame]).toEqual([true, null]);
  expect(keysOf(r, mark).filter((k) => k.startsWith('puzzle:') || k.startsWith('move:'))).toEqual(['puzzle:closed', 'move:zoom-out']);
  expect([r.events, r.yields.world().puzzles[DEV]]).toEqual([[], SEEDED_RUN]);
  r.yields.host.ontry(); // the session is closed: no attempt
  await settle();
  expect(r.calls.attempts).toBe(0);
  r.yields.dispose();
});

test('yields: Back from a device view leaves it in one press', async () => {
  // The device pushes no overlay (`backScreen`), so the first Back is the view's own: one level up, the device closed.
  const r = deviceRig('dials');
  await atDevice(r);
  expect([overlaysOf(r), r.vm.screens.backVisible]).toEqual([[], true]);
  r.screens.back();
  await settle();
  expect([roomOf(r), r.puzzle.frame, overlaysOf(r)]).toEqual(['hall', null, []]);
  r.yields.dispose();
});

test('yields: a zoom-out during a device POST hides the device at once and still applies a correct answer', async () => {
  // D3: the zoom-out hides the frame at once (`hideFrame`: its one `puzzle:closed`) and the close waits for the POST,
  // whose correct answer still reaches the world (X8's deferred close): the device's lock opens, with no cue of the
  // hidden frame at the answer.
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const r = deviceRig('dials', { attemptGate: gate, attempts: [{ ok: true, value: { correct: true, solved: true, attemptsLeft: null, spent: false } }] });
  await atDevice(r);
  r.yields.host.ontry();
  await settle();
  expect([r.calls.attempts, r.puzzle.frame?.busy]).toEqual([1, true]);
  const mark = r.cues.length;
  r.yields.layer.onleaveview();
  await settle();
  expect([roomOf(r), r.puzzle.frame]).toEqual(['hall', null]);
  expect(keysOf(r, mark).filter((k) => k.startsWith('puzzle:') || k.startsWith('move:'))).toEqual(['puzzle:closed', 'move:zoom-out']);
  const answered = r.cues.length;
  release();
  await settle();
  expect(keysOf(r, answered).filter((k) => k.startsWith('puzzle:'))).toEqual([]);
  expect([r.yields.world().puzzles[DEV]?.outcome, r.yields.world().open.includes(key('panel.dial'))]).toEqual(['solved', true]);
  expect(r.events.map((e) => (e.kind === 'puzzle_ended' ? e.outcome : e.kind))).toEqual(['solved']);
  r.yields.dispose();
});

test("yields: a room effect into a device's own room does not zoom it out", async () => {
  // D3 (A8): the zoom-out keys on a `room` effect into another room. Driven through core's same-section entry, which
  // pushes `room` into the room already shown and then its arrival: at that entry's `move` cue the device's frame is
  // still the one shown; the arrival's own `puzzle` job then reopens the device after the move.
  const r = deviceRig('dials');
  await atDevice(r);
  const id = frameId(r);
  const mark = r.cues.length;
  await r.yields.onYield({ kind: 'explore', section: MANOR });
  await settle();
  const at = r.cues.findIndex((e, i) => i >= mark && e.cue.kind === 'move');
  expect(at).toBeGreaterThanOrEqual(0);
  expect(r.views[at]?.frame?.id).toBe(id);
  expect([roomOf(r), r.puzzle.frame?.presentation]).toEqual(['panel', 'view']);
  r.yields.dispose();
});

/** An attempt's decisive answers. */
const SOLVED: Result<AttemptResponse, ApiError> = { ok: true, value: { correct: true, solved: true, attemptsLeft: null, spent: false } };
const POSTED_WRONG: Result<AttemptResponse, ApiError> = { ok: true, value: { correct: false, solved: false, attemptsLeft: null, spent: true } };

/**
 * The attempts held, each with the signal its POST was given (RULINGS 366 B9): a dropped session aborts its POST, so a
 * test reads the abort itself, not only the answer's fate.
 */
function heldPosts(r: Rig): { signals: AbortSignal[]; answer: (v: Result<AttemptResponse, ApiError>) => void } {
  const signals: AbortSignal[] = [];
  const held: Array<(v: Result<AttemptResponse, ApiError>) => void> = [];
  r.host.api.postAttempt = (_id, answer, o) => {
    r.posted.push([...answer]);
    if (o?.signal !== undefined) {
      signals.push(o.signal);
    }
    return new Promise((resolve) => held.push(resolve));
  };
  return { signals, answer: (v) => held.shift()?.(v) };
}

test("yields: a correct answer landing after a zoom-out opens the device's lock", async () => {
  // D3 defers the close (X8's): the zoom-out hides the device and its POST still answers; a correct answer reaches the
  // world, the device's lock opens, and back in the room the device is done (its arrival opens no session).
  const r = deviceRig('dials');
  const q = heldPosts(r);
  await atDevice(r);
  r.yields.host.ontry();
  await settle();
  r.yields.layer.onleaveview();
  await settle();
  expect([roomOf(r), r.puzzle.frame, q.signals.map((s) => s.aborted)]).toEqual(['hall', null, [false]]);
  q.answer(SOLVED);
  await settle();
  expect([r.yields.world().puzzles[DEV]?.outcome, r.yields.world().open.includes(key('panel.dial'))]).toEqual(['solved', true]);
  const mark = r.cues.length;
  r.yields.layer.ontap(key('hall.to_panel'));
  await settle();
  expect([roomOf(r), r.puzzle.frame]).toEqual(['panel', null]);
  expect(keysOf(r, mark)).toContain('module:devices:done');
  // GM8h2 D5: the arrival's cue plays on the device it names, not on the exit the zoom-in took.
  expect(r.cues.slice(mark).find((e) => keyOf(e.cue) === 'module:devices:done')?.box).toEqual(DIAL_BOX);
  r.yields.dispose();
});

/** The device world's state with its device ended `outcome` (a solved device's lock open), in `room`. */
const endedAt = (r: Rig, outcome: 'solved' | 'failed', room: string, pendingStory: readonly KnotName[] = []): WorldState => ({
  ...r.yields.world(),
  room: room as RoomId,
  pendingStory,
  puzzles: { [DEV]: { outcome, attempts: 1, hintsOpened: 0 } },
  open: outcome === 'solved' ? [key('panel.dial')] : [],
});

/** The `devices` module cues after `mark`, with their boxes. */
const deviceCuesOf = (r: Rig, mark: number): Array<[string, CueEvent['box']]> =>
  r.cues.slice(mark).flatMap((e): Array<[string, CueEvent['box']]> => (e.cue.kind === 'module' && e.cue.module === 'devices' ? [[keyOf(e.cue), e.box]] : []));

test("yields: a device's module cue lands on the device box", async () => {
  // GM8h2 D5: the arrival at an ended device plays `module:devices:done` / `:jammed` at the device's key, caused by the
  // move (the zoom-in's exit; a resume's or an event return's nothing). A device draws no button, so the cue reads the
  // device's own box, however the room was reached.
  for (const [outcome, name] of [
    ['solved', 'module:devices:done'],
    ['failed', 'module:devices:jammed'],
  ] as const) {
    // A zoom-in from the hall.
    const z = deviceRig('dials');
    await inHall(z);
    z.yields.restore(endedAt(z, outcome, 'hall'), null, { kind: 'explore', section: MANOR });
    await z.yields.onYield({ kind: 'explore', section: MANOR });
    let mark = z.cues.length;
    z.yields.layer.ontap(key('hall.to_panel'));
    await settle();
    expect([outcome, 'zoom-in', roomOf(z), deviceCuesOf(z, mark)]).toEqual([outcome, 'zoom-in', 'panel', [[name, DIAL_BOX]]]);
    z.yields.dispose();
    // A resume onto the device's room.
    const s = deviceRig('dials');
    await inHall(s);
    const returning = { ...endedAt(s, outcome, 'panel'), pendingStory: [AFTER] };
    s.yields.restore(endedAt(s, outcome, 'panel'), null, { kind: 'explore', section: MANOR });
    mark = s.cues.length;
    await s.yields.onYield({ kind: 'explore', section: MANOR });
    await settle();
    expect([outcome, 'resume', roomOf(s), deviceCuesOf(s, mark)]).toEqual([outcome, 'resume', 'panel', [[name, DIAL_BOX]]]);
    s.yields.dispose();
    // An event return into it, in a fresh session (a reload inside a knot the room ran): the knot's own yield.
    const e = deviceRig('dials');
    e.yields.restore(returning, null, null);
    await e.yields.onYield({ kind: 'explore', section: MANOR });
    await settle();
    expect([outcome, 'return', roomOf(e), e.yields.world().pendingStory, deviceCuesOf(e, 0)]).toEqual([outcome, 'return', 'panel', [], [[name, DIAL_BOX]]]);
    e.yields.dispose();
  }
});

/** The keys of the fact and module cues after `mark` caused at (a fact) or naming (a module cue) hotspot `k`. */
const atHotspot = (r: Rig, mark: number, k: string): string[] =>
  r.cues.slice(mark).flatMap((e) => ((e.cue.kind === 'fact' ? e.cue.cause.at : e.cue.kind === 'module' ? e.cue.at : null) === k ? [keyOf(e.cue)] : []));

test("yields: the cue subject table is motions.ts's box rows", () => {
  // GM8h2 D2 (RULINGS 377 A4): yields drops a world cue whose subject is off screen (D1); its subject is the hotspot of a
  // `box` row of the stage's motion table, which the engine may not import. Read through the namespace, so a missing
  // export fails here by assertion. Every fact and module key, under the default cause and each `byCause` variant: the
  // subject is the cue's hotspot exactly when its motion lands on `box`. No other kind of cue has one.
  expect(typeof runtimeModule.cueSubject).toBe('function');
  const at = key('hall.box');
  const drift: string[] = [];
  let subjects = 0;
  let variants = 0;
  for (const [k, spec] of Object.entries(CUE_MOTIONS)) {
    const [kind, a = '', b = ''] = k.split(':');
    const verbs: CauseVerb[] = ['tap', ...(Object.keys(spec.byCause ?? {}) as CauseVerb[])];
    const cues: Array<[string, Cue]> =
      kind === 'fact'
        ? verbs.map((verb) => [`${k}@${verb}`, { kind: 'fact', fact: { kind: a as FactKind, id: 'x' }, change: b === 'added' ? 'added' : 'removed', cause: { verb, at, item: null, via: null } }])
        : kind === 'module'
          ? [[k, { kind: 'module', module: a as MechanicId, name: b, at, item: null }]]
          : [];
    variants += Math.max(0, cues.length - 1);
    cues.forEach(([name, c], i) => {
      const box = motionOf(c).target === 'box';
      subjects += box && i === 0 ? 1 : 0; // the default row (`tap`), not a variant
      if (runtimeModule.cueSubject(c) !== (box ? at : null)) {
        drift.push(name);
      }
    });
  }
  const others: Cue[] = [
    { kind: 'move', from: null, to: null, via: at, how: 'zoom-in' },
    { kind: 'ui', control: 'hotspot', item: null, index: null },
    { kind: 'ui-state', name: 'waiting', panel: null, item: null },
    { kind: 'puzzle', puzzle: DRAWER, name: 'input', index: 0 },
  ];
  expect([drift, others.map((c) => runtimeModule.cueSubject(c))]).toEqual([[], [null, null, null, null]]);
  // The floor: the table's 24 box rows were seen, and its three `byCause` variants.
  expect([subjects, variants]).toEqual([24, 3]);
});

test("yields: a hidden device's late answer emits no cue at its device", async () => {
  // GM8h2 D1 (Q65), T14's case: the zoom-out hides the device with its POST in flight, and the correct answer lands
  // while the hall is shown. The device's lock opens, and no cue plays at the device, which is not on screen.
  const r = deviceRig('dials');
  const q = heldPosts(r);
  await atDevice(r);
  r.yields.host.ontry();
  await settle();
  r.yields.layer.onleaveview();
  await settle();
  expect([roomOf(r), r.puzzle.frame]).toEqual(['hall', null]);
  const mark = r.cues.length;
  q.answer(SOLVED);
  await settle();
  expect([r.yields.world().puzzles[DEV]?.outcome, r.yields.world().open.includes(key('panel.dial'))]).toEqual(['solved', true]);
  expect(atHotspot(r, mark, 'panel.dial')).toEqual([]);
  r.yields.dispose();
});

test('yields: a late answer for a lock in a room left emits no cue at the lock', async () => {
  // GM8h2 D1, RULINGS 377 A2 (Q65's own case): an X8 Back hides the drawer's frame with its POST in flight, the player
  // walks to the cellar, and the correct answer lands there. The chest's lock opens, and no cue plays at the chest,
  // which is not on screen.
  const answer = deferred<void>();
  const r = rig({ world: cueWorld(), attempts: [RIGHT], attemptGate: answer.promise });
  await inHall(r);
  r.yields.layer.ontap(key('hall.chest'));
  await settle();
  r.yields.host.ontry();
  await settle();
  r.screens.back();
  await settle();
  r.yields.layer.ontap(key('hall.to_cellar'));
  await settle();
  expect([roomOf(r), r.puzzle.frame, r.calls.attempts]).toEqual(['cellar', null, 1]);
  const mark = r.cues.length;
  answer.resolve();
  await settle();
  expect([r.yields.world().puzzles[DRAWER]?.outcome, r.yields.world().open.includes(key('hall.chest'))]).toEqual(['solved', true]);
  expect(atHotspot(r, mark, 'hall.chest')).toEqual([]);
  r.yields.dispose();
});

test('yields: a late cue outside an entry plays only at a hotspot of the room shown', async () => {
  // GM8h2 D1 (Q65), RULINGS 384 D3: a world cue outside every entry (the controller's listener called late) takes
  // `send`'s direct path, which emits it only when its hotspot's room is the room shown. In the hall the hall's desk
  // plays and the cellar's exit does not; after the walk to the cellar, the other way round.
  const listener: { fn: Parameters<ExploreController['onEffect']>[0] | null } = { fn: null };
  const create: ExploreChunk['create'] = (deps) => {
    const real = createExploreController(deps);
    return {
      ...real,
      onEffect: (fn) => {
        listener.fn = fn;
        return real.onEffect(fn);
      },
    };
  };
  const r = rig({ world: cueWorld(), create });
  await inHall(r);
  const late = (at: string): string[] => {
    const mark = r.cues.length;
    listener.fn?.({ kind: 'cue', cue: coreCue('look', key(at), null) });
    return atHotspot(r, mark, at);
  };
  expect([roomOf(r), late('hall.desk'), late('cellar.to_hall')]).toEqual(['hall', ['module:core:look'], []]);
  r.yields.layer.ontap(key('hall.to_cellar'));
  await settle();
  expect([roomOf(r), late('cellar.to_hall'), late('hall.desk')]).toEqual(['cellar', ['module:core:look'], []]);
  r.yields.dispose();
});

test('yields: an at-less box cue is still emitted', async () => {
  // GM8h2 D2 / D3: a box cue at no hotspot (a linear puzzle's end: `puzzle-ended`'s cause has no lock) has no subject,
  // so D1 never drops it; it plays as today (G-2, carried to SH10). Delivered as the early cue of a walk from the hall,
  // the form of `an arrival's fact cues play with its move at the batch start`.
  const solved: Cue = { kind: 'fact', fact: { kind: 'solved', id: 'drawer' }, change: 'added', cause: { verb: 'solve', at: null, item: null, via: null } };
  const create: ExploreChunk['create'] = (deps) => {
    const real = createExploreController(deps);
    return {
      ...real,
      onEffect: (fn) =>
        real.onEffect((e) => {
          if (e.kind === 'room' && e.how === 'walk') {
            fn({ kind: 'cue', cue: solved });
          }
          fn(e);
        }),
    };
  };
  const r = rig({ world: cueWorld(), create });
  await inHall(r);
  const mark = r.cues.length;
  r.yields.layer.ontap(key('hall.to_cellar'));
  await settle();
  expect([roomOf(r), r.cues.slice(mark).filter((e) => e.cue === solved).length]).toEqual(['cellar', 1]);
  r.yields.dispose();
});

test("yields: a resumed section's held device cue plays although no room was shown", async () => {
  // GM8h2 D1 (RULINGS 380 B2): `restore` leaves no room shown, so a resume's held cues play by their job's room alone:
  // the solved device's arrival cue at its key is emitted.
  const r = deviceRig('dials');
  await inHall(r);
  r.yields.restore(endedAt(r, 'solved', 'panel'), null, { kind: 'explore', section: MANOR });
  const mark = r.cues.length;
  await r.yields.onYield({ kind: 'explore', section: MANOR });
  await settle();
  expect([roomOf(r), atHotspot(r, mark, 'panel.dial')]).toEqual(['panel', ['module:devices:done']]);
  r.yields.dispose();
});

test('yields: a fact cue at the shown device lands on the device box', async () => {
  // GM8h2 D5: a device's own facts (a local wrong's attempt, a posted solve, a failed limit's end and its onFail's fire)
  // are caused at its lock, the device hotspot, which draws no button: they land on the device's box.
  const atDial = (r: Rig, mark: number): Array<[string, CueEvent['box']]> =>
    r.cues
      .slice(mark)
      .flatMap((e): Array<[string, CueEvent['box']]> => (e.cue.kind === 'fact' && e.cue.cause.at === 'panel.dial' && e.cue.fact.kind !== 'held' ? [[keyOf(e.cue), e.box]] : []));
  const r = deviceRig('bells', { maxAttempts: 3, attempts: [SOLVED] });
  await atDevice(r);
  let mark = r.cues.length;
  r.yields.host.onwork?.([1, 0, 0], true);
  await settle();
  expect(['a local wrong', atDial(r, mark)]).toEqual(['a local wrong', [['fact:attempt:added', DIAL_BOX]]]);
  mark = r.cues.length;
  r.yields.host.oncommit?.();
  await settle();
  expect(['a posted solve', r.yields.world().puzzles[DEV]?.outcome, atDial(r, mark)]).toEqual([
    'a posted solve',
    'solved',
    [
      ['fact:solved:added', DIAL_BOX],
      ['fact:open:added', DIAL_BOX],
    ],
  ]);
  r.yields.dispose();
  const f = deviceRig('bells', { maxAttempts: 1 });
  await atDevice(f);
  mark = f.cues.length;
  f.yields.host.onwork?.([1, 0, 0], true);
  await settle();
  expect(['a failed limit', f.yields.world().puzzles[DEV]?.outcome, atDial(f, mark)]).toEqual([
    'a failed limit',
    'failed',
    [
      ['fact:attempt:added', DIAL_BOX],
      ['fact:failed:added', DIAL_BOX],
      ['fact:fired:added', DIAL_BOX],
    ],
  ]);
  f.yields.dispose();
});

test('yields: a story effect during a device POST drops the answer', async () => {
  // D4 (C-2): `toStory` drops the open session first, so the knot never meets a late answer: the device's frame ends
  // with its one `puzzle:closed`, its POST is aborted, and the correct answer changes nothing.
  const r = deviceRig('dials');
  const q = heldPosts(r);
  await atDevice(r);
  r.yields.host.ontry();
  await settle();
  const mark = r.cues.length;
  r.yields.layer.ontap(key('panel.leave'));
  await settle();
  expect([r.entered.map((e) => e.knot), r.puzzle.frame, q.signals.map((s) => s.aborted)]).toEqual([['after'], null, [true]]);
  q.answer(SOLVED);
  await settle();
  expect(keysOf(r, mark).filter((k) => k.startsWith('puzzle:'))).toEqual(['puzzle:closed']);
  expect([r.events, r.yields.world().puzzles[DEV], r.yields.world().open.includes(key('panel.dial'))]).toEqual([[], undefined, false]);
  r.yields.dispose();
});

test("yields: a story effect drops a hidden overlay puzzle's late answer", async () => {
  // D4 for every frame: an X8 Back hides an overlay frame with its POST in flight (its session stays open), then a story
  // exit runs the knot; the drop aborts the POST, so the late answer never lands after the knot started.
  const r = deviceRig('dials');
  const q = heldPosts(r);
  await inHall(r);
  r.yields.layer.ontap(key('hall.chest'));
  await settle();
  r.yields.host.ontry();
  await settle();
  r.screens.back(); // X8: the overlay frame hides, its session waits for the POST
  await settle();
  expect([r.puzzle.frame, q.signals.map((s) => s.aborted)]).toEqual([null, [false]]);
  const mark = r.cues.length;
  r.yields.layer.ontap(key('hall.out'));
  await settle();
  expect([r.entered.map((e) => e.knot), q.signals.map((s) => s.aborted)]).toEqual([['after'], [true]]);
  q.answer(SOLVED);
  await settle();
  // A hidden frame's drop plays no second end cue (its `puzzle:closed` played at the Back).
  expect(keysOf(r, mark).filter((k) => k.startsWith('puzzle:'))).toEqual([]);
  expect([r.events, r.yields.world().puzzles['gate' as PuzzleLocalId]]).toEqual([[], undefined]);
  r.yields.dispose();
});

test("yields: opening another puzzle during a hidden device's POST drops the device's late answer", async () => {
  // H3 race 2: the zoom-out hides the device with its POST in flight; the chest's code lock opened in the parent room
  // drops it (`openPuzzle`'s `dropPuzzle`): the POST is aborted and its late wrong answer counts no attempt.
  const r = deviceRig('dials');
  const q = heldPosts(r);
  await atDevice(r);
  r.yields.host.ontry();
  await settle();
  r.yields.layer.onleaveview();
  await settle();
  expect([roomOf(r), r.puzzle.frame, q.signals.map((s) => s.aborted)]).toEqual(['hall', null, [false]]);
  r.yields.layer.ontap(key('hall.chest'));
  await settle();
  expect([r.puzzle.frame?.title, q.signals.map((s) => s.aborted)]).toEqual(['code', [true]]);
  q.answer(POSTED_WRONG);
  await settle();
  expect([r.yields.world().puzzles[DEV], r.events]).toEqual([undefined, []]);
  r.yields.dispose();
});

/** The puzzle cues after `mark`, as `name@index`. */
const puzzleCuesOf = (r: Rig, mark: number): string[] =>
  r.cues.slice(mark).flatMap((e) => (e.cue.kind === 'puzzle' ? [`${e.cue.name}@${String(e.cue.index)}`] : []));

test('yields: the third local wrong input ends the device failed and fires its onFail', async () => {
  // §7.5 "Attempts": a `wrong: 'local'` device's wrong press counts one attempt with no POST (`failLocal`, then
  // `attempted`); the third of three ends it failed, and its lock's onFail runs (the coin; `fail:panel.dial`).
  const r = deviceRig('bells', { maxAttempts: 3 });
  await atDevice(r);
  const mark = r.cues.length;
  r.yields.host.onwork?.([1, 0, 0], true);
  await settle();
  expect([r.puzzle.frame?.answer, r.puzzle.frame?.line, r.puzzle.frame?.attemptsLeft, r.puzzle.frame?.busy]).toEqual([[1, 0, 0], 'wrong', 2, false]);
  expect(puzzleCuesOf(r, mark)).toEqual(['input@0', 'wrong@null']);
  r.yields.host.onwork?.([1, 1, 0], true);
  await settle();
  expect(r.puzzle.frame?.attemptsLeft).toBe(1);
  r.yields.host.onwork?.([1, 1, 1], true);
  await settle();
  expect([r.puzzle.frame, r.calls.attempts]).toEqual([null, 0]);
  expect(r.events.map((e) => (e.kind === 'puzzle_ended' ? e.outcome : e.kind))).toEqual(['failed']);
  const w = r.yields.world();
  expect([w.puzzles[DEV]?.outcome, w.puzzles[DEV]?.attempts, w.fired.includes('fail:panel.dial'), w.held]).toEqual(['failed', 3, true, ['coin']]);
  r.yields.dispose();
});

test("yields: a device's commit part posts through Try", async () => {
  // §7.5 "Commit" (C-17): a `commit: 'control'` device's commit part posts its working answer through `post`, Try's
  // own path: `checking`, one POST, and none while it is in flight.
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const r = deviceRig('dials', { attemptGate: gate, attempts: [SOLVED] });
  await atDevice(r);
  r.yields.host.onwork?.([1, 0, 2], false);
  const mark = r.cues.length;
  r.yields.host.oncommit?.();
  r.yields.host.oncommit?.(); // a second press while the first is in flight
  await settle();
  expect([r.posted, r.puzzle.frame?.busy, r.puzzle.frame?.line]).toEqual([[[1, 0, 2]], true, 'checking']);
  expect(puzzleCuesOf(r, mark)).toEqual(['checking@null']);
  release();
  await settle();
  expect([r.puzzle.frame, r.yields.world().puzzles[DEV]?.outcome]).toEqual([null, 'solved']);
  r.yields.dispose();
});

test('yields: a wrong flag counts only for a local-wrong device', async () => {
  // Saved-work F3a (RULINGS 368): `onwork`'s wrong flag is a `wrong: 'local'` device's own verdict (§7.5 "Attempts").
  // (i) Such a device's wrong press counts one; one pressed while its reach POST is in flight counts nothing (the
  // session is busy). (ii) A posted-wrong device's flag is ignored: the press is a move and nothing more. (iii) A full
  // sequence's flag is ignored too, so its completing press still posts.
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const r = deviceRig('chimes', { maxAttempts: 3, attempts: [SOLVED], attemptGate: gate });
  await atDevice(r);
  const att = (x: Rig): number | undefined => x.yields.world().puzzles[DEV]?.attempts;
  r.yields.host.onwork?.([1, 0, 0], true);
  expect(['(i)', att(r), r.puzzle.frame?.attemptsLeft]).toEqual(['(i)', 1, 2]);
  r.yields.host.onwork?.([2, 0, 1], false);
  r.yields.host.onreach?.([2, 0, 1]);
  r.yields.host.onwork?.([2, 2, 1], true); // a wrong press while the POST is in flight
  expect(['(i)', r.posted, att(r), r.puzzle.frame?.attemptsLeft, r.yields.world().puzzles[DEV]?.work]).toEqual(['(i)', [[2, 0, 1]], 1, 2, [2, 2, 1]]);
  release();
  await settle();
  expect(['(i)', att(r), r.yields.world().puzzles[DEV]?.outcome]).toEqual(['(i)', 1, 'solved']);
  r.yields.dispose();
  const d = deviceRig('dials', { maxAttempts: 3 });
  await atDevice(d);
  let mark = d.cues.length;
  d.yields.host.onwork?.([1, 0, 0], true);
  await settle();
  expect(['(ii)', att(d), d.puzzle.frame?.line, d.puzzle.frame?.attemptsLeft, d.posted, puzzleCuesOf(d, mark)]).toEqual(['(ii)', 0, 'idle', 3, [], ['input@0']]);
  d.yields.dispose();
  const f = deviceRig('rite', { parts: 2, maxAttempts: 3, attempts: [SOLVED] });
  await atDevice(f);
  f.yields.host.onwork?.([1], false);
  mark = f.cues.length;
  f.yields.host.onwork?.([1, 0], true);
  expect(['(iii)', att(f), f.posted, f.puzzle.frame?.line, puzzleCuesOf(f, mark)]).toEqual(['(iii)', 0, [[1, 0]], 'checking', ['input@0', 'checking@null']]);
  await settle();
  expect(['(iii)', f.puzzle.frame, f.yields.world().puzzles[DEV]?.outcome]).toEqual(['(iii)', null, 'solved']);
  f.yields.dispose();
});

test("yields: a reach device's commit part posts only its reached work", async () => {
  // Saved-work F3b (RULINGS 368): a device's commit part is its Try (§7.5 "Commit"), so it routes as Try does: a reach
  // device posts its reached answer (`postReach`) and nothing while none is reached; a drawn, unreached work never
  // posts (its wrong reply would be a mismatch that wipes the saved work).
  const r = deviceRig('latch', { attempts: [NETWORK, SOLVED] });
  await atDevice(r);
  r.yields.host.onwork?.([1, 2, 0], false);
  r.yields.host.oncommit?.();
  await settle();
  expect([r.posted, r.yields.world().puzzles[DEV]?.work, r.puzzle.frame?.line, r.vm.toasts]).toEqual([[], [1, 2, 0], 'idle', []]);
  r.yields.host.onreach?.([1, 2, 0]);
  await settle();
  expect([r.posted, r.puzzle.frame?.line, r.puzzle.frame?.awaiting]).toEqual([[[1, 2, 0]], 'offline', true]);
  r.yields.host.oncommit?.(); // the reached work, posted again
  await settle();
  expect([r.posted, r.puzzle.frame, r.yields.world().puzzles[DEV]?.outcome]).toEqual([
    [
      [1, 2, 0],
      [1, 2, 0],
    ],
    null,
    'solved',
  ]);
  r.yields.dispose();
});

test("yields: a type UI's refused input plays puzzle blocked on its part", async () => {
  // D7 (Q4): a refused input changes nothing and plays `puzzle:blocked` on its part, through the host's `onblocked`.
  const r = deviceRig('dials');
  await atDevice(r);
  const mark = r.cues.length;
  r.yields.host.onblocked?.(2);
  expect(puzzleCuesOf(r, mark)).toEqual(['blocked@2']);
  expect([r.puzzle.frame?.answer, r.yields.world().puzzles[DEV]]).toEqual([[0, 0, 0], undefined]);
  r.yields.dispose();
});

test('yields: re-entering a device view continues from its saved work', async () => {
  // §7.5 "Working state": each press is the run's work, and a new session of the device starts from it (`start`,
  // while the type says it fits): a leave and a return lose nothing.
  const r = deviceRig('dials');
  await atDevice(r);
  r.yields.host.onwork?.([1, 0, 0], false);
  r.yields.host.onwork?.([1, 2, 0], false);
  await settle();
  r.yields.layer.onleaveview();
  await settle();
  expect([roomOf(r), r.puzzle.frame]).toEqual(['hall', null]);
  r.yields.layer.ontap(key('hall.to_panel'));
  await settle();
  expect([roomOf(r), r.puzzle.frame?.answer, r.yields.world().puzzles[DEV]?.work]).toEqual(['panel', [1, 2, 0], [1, 2, 0]]);
  r.yields.dispose();
});

test("yields: a device's saved work always equals its session's answer", async () => {
  // Q-a: the one write path dispatches inside the press, so `run.work` equals the session's answer when the press
  // returns (never one press behind), whichever callback carried it.
  const r = deviceRig('dials');
  await atDevice(r);
  const saved = (): unknown => r.yields.world().puzzles[DEV]?.work;
  r.yields.host.onwork?.([1, 0, 0], false);
  expect([saved(), r.puzzle.frame?.answer]).toEqual([[1, 0, 0], [1, 0, 0]]);
  r.yields.host.onwork?.([1, 2, 0], false);
  expect([saved(), r.puzzle.frame?.answer]).toEqual([[1, 2, 0], [1, 2, 0]]);
  r.yields.host.onchange([0, 2, 0]);
  expect([saved(), r.puzzle.frame?.answer]).toEqual([[0, 2, 0], [0, 2, 0]]);
  await settle();
  expect(saved()).toEqual([0, 2, 0]);
  r.yields.dispose();
});

/**
 * The part-target cues after `mark` (L3's `part` target): each `puzzle:input` with its index and each `work` fact with
 * its id (`<puzzle>.<index>=<value>`). For an input, the part is the position for a position-indexed answer, the value
 * for a value-indexed one (RULINGS 366 B2; GM8h2 D9).
 */
const partCuesOf = (r: Rig, mark: number): string[] =>
  r.cues.slice(mark).flatMap((e) => {
    const c = e.cue;
    if (c.kind === 'puzzle' && c.name === 'input') {
      return [`puzzle:input@${String(c.index)}`];
    }
    return c.kind === 'fact' && c.fact.kind === 'work' ? [`fact:work:${c.change}@${c.fact.id}`] : [];
  });

test('yields: a device move redraws its part decor', async () => {
  // Gates F2 (RULINGS 368): a device's parts are decor states over the `part` atom (GM8i), so a move redraws them:
  // `moveWork` writes the run's work and queues the state batch (`drain`), whose `props` draw the moved lever up.
  const r = deviceRig('dials', { decor: true });
  await atDevice(r);
  const up = (): boolean => JSON.stringify(r.stage().props).includes('lever_up');
  expect([r.puzzle.frame?.presentation, up()]).toEqual(['view', false]);
  const mark = r.batches.length;
  r.yields.host.onwork?.([1, 0, 0], false);
  await settle();
  const drawn = r.batches.slice(mark).flat().filter((c) => c.kind === 'props');
  expect([r.yields.world().puzzles[DEV]?.work, drawn.length > 0, up()]).toEqual([[1, 0, 0], true, true]);
  r.yields.dispose();
});

test('yields: a device move during an intent draws its decor after the intent', async () => {
  // Gates F2 (RULINGS 368; cut Q-a): a move's state batch drains through `h.queue`, which in GameSession waits for the
  // intent in progress (`app/game.ts` `after`). Started directly, it would run a second `drain` loop over the one job
  // list beside the intent's, and its `props` would draw inside that intent.
  const r = deviceRig('dials', { decor: true });
  await atDevice(r);
  intentQueue(r);
  let release: () => void = () => undefined;
  const hold = new Promise<void>((res) => {
    release = res;
  });
  const intent = r.host.tap(async () => {
    await hold;
  });
  const mark = r.batches.length;
  r.yields.host.onwork?.([1, 0, 0], false);
  await settle();
  const props = (): boolean => r.batches.slice(mark).flat().some((c) => c.kind === 'props');
  const during = props();
  release();
  await intent;
  await flushLate(r);
  expect([during, props()]).toEqual([false, true]);
  r.yields.dispose();
});

test("yields: a second device press during the first press's state batch draws after it", async () => {
  // Gates F2, the reachable shape: nothing refuses a press while an intent runs (the explore layer's `inert` reads no
  // intent), so a second press can land while the first press's state batch is still on screen (its load held). Its
  // batch queues behind the first one: one scene batch at a time, both drawn, the run's work the second press's.
  const r = deviceRig('dials', { decor: true, late: true });
  const entered = r.yields.onYield({ kind: 'explore', section: MANOR });
  await flushLate(r);
  await entered;
  r.yields.layer.ontap(key('hall.to_panel'));
  await flushLate(r);
  expect([roomOf(r), r.puzzle.frame?.presentation]).toEqual(['panel', 'view']);
  intentQueue(r);
  const mark = r.batches.length;
  const drawn = (): number => r.batches.slice(mark).filter((b) => b.some((c) => c.kind === 'props')).length;
  r.yields.host.onwork?.([1, 0, 0], false);
  await settle();
  const first = drawn();
  r.yields.host.onwork?.([1, 1, 0], false);
  await settle();
  const during = drawn();
  await flushLate(r);
  expect([first, during, drawn(), r.yields.world().puzzles[DEV]?.work]).toEqual([1, 1, 2, [1, 1, 0]]);
  r.yields.dispose();
});

test("yields: a device's first move of one part plays one press on that part", async () => {
  // D5 (A7, Q6 option (b)): a device move's `work` facts play no cue (the writer diffs a first move against no saved
  // work, an `added` for every position); its one press per moved part is `puzzle:input`. The part is the position for
  // a position-indexed answer, the value for a value-indexed one (RULINGS 366 B2; GM8h2 D9): a configuration's is its
  // position.
  const r = deviceRig('dials');
  await atDevice(r);
  // Case 1: the first move of position 1, with no saved work.
  let mark = r.cues.length;
  r.yields.host.onwork?.([0, 1, 0], false);
  await settle();
  expect(partCuesOf(r, mark)).toEqual(['puzzle:input@1']);
  // Case 2: a second move, of position 2, from the saved work.
  mark = r.cues.length;
  r.yields.host.onwork?.([0, 1, 2], false);
  await settle();
  expect(partCuesOf(r, mark)).toEqual(['puzzle:input@2']);
  expect(r.yields.world().puzzles[DEV]?.work).toEqual([0, 1, 2]);
  r.yields.dispose();
});

test("yields: a press list's press cues the pressed part", async () => {
  // GM8h2 D9: a sequence starts empty (`initial()` is []), so its answer's values are its parts: each press cues the
  // part pressed, not the position it filled.
  const r = deviceRig('rite', { parts: 2, attempts: [SOLVED] });
  await atDevice(r);
  let mark = r.cues.length;
  r.yields.host.onwork?.([1], false);
  expect(['[] -> [1]', partCuesOf(r, mark)]).toEqual(['[] -> [1]', ['puzzle:input@1']]);
  mark = r.cues.length;
  r.yields.host.onwork?.([1, 0], false);
  expect(['[1] -> [1, 0]', partCuesOf(r, mark)]).toEqual(['[1] -> [1, 0]', ['puzzle:input@0']]);
  await settle();
  r.yields.dispose();
});

test("yields: a path's drawn cells are the parts its input cues", async () => {
  // GM8h2 D9 / D10: a path starts empty, so its answer's values are its parts, the cells drawn. Drawn from the cell 3
  // end (RULINGS 380 B9 O1), every cell differs from its position, so each step tells a part from a position. A retrace
  // cues the cell it leaves; an end-touch restart cues each changed position's old cell, then its new one, once each.
  const trail: Json = {
    type: 'path',
    title: txt('trail'),
    prompt: txt('prompt'),
    closeup: null,
    params: { cols: 2, rows: 2, ends: [3, 1], blocked: [] },
    maxAttempts: null,
    giveUp: false,
    solution: [3, 2, 0, 1],
    hints: [txt('hint')],
  };
  const r = rig({ world: cueWorld({ trail }) });
  await r.yields.onYield({ kind: 'puzzle', puzzle: 'trail' as PuzzleLocalId, then: AFTER });
  expect(r.puzzle.frame?.type).toBe('path');
  const step = (a: number[]): string[] => {
    const mark = r.cues.length;
    r.yields.host.onchange(a);
    return partCuesOf(r, mark);
  };
  // A one-step extension cues exactly one part (D18's yields half).
  expect(['steps', step([3]), step([3, 2]), step([3, 2, 0])]).toEqual(['steps', ['puzzle:input@3'], ['puzzle:input@2'], ['puzzle:input@0']]);
  expect(['retrace', step([3, 2])]).toEqual(['retrace', ['puzzle:input@0']]);
  step([3, 2, 0]);
  expect(['end-touch', step([1])]).toEqual(['end-touch', ['puzzle:input@3', 'puzzle:input@1', 'puzzle:input@2', 'puzzle:input@0']]);
  r.yields.dispose();
});

test('yields: a restart cues each part that went dark once', async () => {
  // GM8h2 D10: a full sequence's wrong reply starts it over; a part pressed twice went dark once, so it cues once.
  const r = deviceRig('rite', { parts: 2, attempts: [POSTED_WRONG] });
  await atDevice(r);
  r.yields.host.onwork?.([1], false);
  r.yields.host.onwork?.([1, 1], false);
  const mark = r.cues.length;
  await settle();
  expect([r.puzzle.frame?.answer, puzzleCuesOf(r, mark)]).toEqual([[], ['wrong@null', 'input@1']]);
  r.yields.dispose();
});

test("yields: a reach press list's press cues the pressed part", async () => {
  // GM8h2 D9 / D11: a reach press list starts empty too, so its press cues the part pressed.
  const r = deviceRig('chant', { types: CHANT_TYPES });
  await atDevice(r);
  const mark = r.cues.length;
  r.yields.host.onwork?.([2], false);
  expect(partCuesOf(r, mark)).toEqual(['puzzle:input@2']);
  r.yields.dispose();
});

test("yields: a reach press list's press cue and its demo name the same part", async () => {
  // GM8h2 D11: the demonstration lights the goal's parts in order (`puzzle:demo`); pressing the same parts in the same
  // order cues each press on the part the demonstration lit.
  const r = deviceRig('chant', { types: CHANT_TYPES });
  await inHall(r);
  const mark = r.cues.length;
  r.yields.layer.ontap(key('hall.to_panel'));
  await settle();
  r.clock.advance(DEMO_STEP_MS * 3);
  const lit = demoOf(r, mark).map((k) => k.slice('demo@'.length));
  const pressed: string[] = [];
  for (const work of [[2], [2, 0], [2, 0, 1]]) {
    const at = r.cues.length;
    r.yields.host.onwork?.(work, false);
    pressed.push(...puzzleCuesOf(r, at).flatMap((k) => (k.startsWith('input@') ? [k.slice('input@'.length)] : [])));
  }
  expect([lit, pressed]).toEqual([
    ['2', '0', '1'],
    ['2', '0', '1'],
  ]);
  r.yields.dispose();
});

test("yields: a reach press list's restart cues the parts that went dark", async () => {
  // GM8h2 D10 / D11: a local wrong press that resets the list (the type UI's work back to []) cues each part that went
  // dark, the parts pressed, not the positions; the press itself is `puzzle:wrong` (GM8b's ButtonDevice shows it).
  const r = deviceRig('chant', { types: CHANT_TYPES });
  await atDevice(r);
  r.yields.host.onwork?.([2], false);
  r.yields.host.onwork?.([2, 0], false);
  const mark = r.cues.length;
  r.yields.host.onwork?.([], true);
  expect([partCuesOf(r, mark), puzzleCuesOf(r, mark).includes('wrong@null')]).toEqual([['puzzle:input@2', 'puzzle:input@0'], true]);
  r.yields.dispose();
});

test('yields: an equal answer is no move away on a reach frame', async () => {
  // V2 (D12): `moveWork`'s move away needs a moved part: the answer the frame already shows keeps the reached answer
  // awaiting, and Try re-posts it.
  const r = await reachedAndPosted([NETWORK, NETWORK]);
  await settle();
  expect([r.puzzle.frame?.line, r.puzzle.frame?.awaiting]).toEqual(['offline', true]);
  r.yields.host.onchange([...DRAWN]);
  expect(r.puzzle.frame?.awaiting).toBe(true);
  r.yields.host.ontry();
  await settle();
  expect(r.posted).toEqual([CANONICAL, CANONICAL]);
  r.yields.dispose();
});

test('yields: zooming back into a device during its POST opens a new session at the saved work', async () => {
  // H3 race 1 (RULINGS 366 B9, 368 L1): the zoom-out hides the device with its POST in flight; the zoom back in's `room`
  // effect drops the hidden session at its dispatch (the POST aborted, its late answer dropped), and the arrival's open
  // job opens a new one at the saved work.
  const r = deviceRig('dials');
  const q = heldPosts(r);
  await atDevice(r);
  r.yields.host.onwork?.([1, 0, 2], false);
  r.yields.host.oncommit?.();
  await settle();
  r.yields.layer.onleaveview();
  await settle();
  expect([roomOf(r), r.puzzle.frame, q.signals.map((s) => s.aborted)]).toEqual(['hall', null, [false]]);
  r.yields.layer.ontap(key('hall.to_panel'));
  await settle();
  expect([roomOf(r), r.puzzle.frame?.answer, r.puzzle.frame?.busy]).toEqual(['panel', [1, 0, 2], false]);
  expect(q.signals.map((s) => s.aborted)).toEqual([true]);
  q.answer(SOLVED);
  await settle();
  expect([r.yields.world().puzzles[DEV]?.outcome, r.puzzle.frame?.answer, r.puzzle.frame?.line]).toEqual([null, [1, 0, 2], 'idle']);
  r.yields.dispose();
});

/** Runs every late batch the rig holds, until none is waiting. */
async function flushLate(r: Rig): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await settle();
    r.release();
  }
  await settle();
}

/**
 * GameSession's intent queue in place of the rig's (`app/game.ts` `run` / `after`, its `tap` and `queue`): an intent
 * starts in a microtask, a tap while one runs is refused, and `queue` waits for the whole intent in progress (a tap's
 * open job included) before it runs.
 */
function intentQueue(r: Rig): void {
  let busy: Promise<void> | null = null;
  const run = (fn: () => Promise<void>): Promise<void> => {
    const p = Promise.resolve().then(fn);
    const clear = (): void => {
      if (busy === tracked) {
        busy = null;
      }
    };
    const tracked: Promise<void> = p.then(clear, clear);
    busy = tracked;
    return p;
  };
  r.host.tap = (fn) => busy ?? run(fn);
  r.host.queue = async (fn) => {
    while (busy !== null) {
      await busy;
    }
    return run(fn);
  };
}

/** The outcomes of the `puzzle_ended` reports, in order. */
const endedOf = (r: Rig): string[] => r.events.flatMap((e) => (e.kind === 'puzzle_ended' ? [e.outcome] : []));

/**
 * The device's arrival with every batch late (the zoom's transition and the room's loads held until released), the
 * moves of `work` when given, a POST held by its commit part, then the zoom-out: the frame hidden, its session waiting
 * for the POST.
 */
async function hiddenWithPost(r: Rig, q: ReturnType<typeof heldPosts>, order: string, work: readonly number[] | null = null): Promise<void> {
  const entered = r.yields.onYield({ kind: 'explore', section: MANOR });
  await flushLate(r);
  await entered;
  r.yields.layer.ontap(key('hall.to_panel'));
  await flushLate(r);
  expect([roomOf(r), r.puzzle.frame?.presentation], order).toEqual(['panel', 'view']);
  if (work !== null) {
    r.yields.host.onwork?.(work, false);
    await flushLate(r);
  }
  r.yields.host.oncommit?.();
  await flushLate(r);
  r.yields.layer.onleaveview();
  await flushLate(r);
  expect([roomOf(r), r.puzzle.frame, q.signals.map((s) => s.aborted)], order).toEqual(['hall', null, [false]]);
}

test("yields: a hidden device's late answer in the zoom-back-in window is dropped, in both intent orders", async () => {
  // RULINGS 368 L1, option (B): the zoom back in's `room` effect drops the hidden session at its dispatch, so its POST is
  // aborted before the zoom's room batch (the crossfade and the loads) and the arrival's open job run; a reply landing
  // in that window is dropped (A8, P5), the job opens one idle session at the saved work, and the device ends once, by
  // its own re-post. Both intent orders: the rig's (a queued job runs at once) and GameSession's.
  for (const order of ['the rig', 'GameSession'] as const) {
    const r = deviceRig('dials', { late: true });
    if (order === 'GameSession') {
      intentQueue(r);
    }
    const q = heldPosts(r);
    await hiddenWithPost(r, q, order, [1, 0, 2]);
    // The zoom back in, its room batch held: at its dispatch the hidden session is gone, its POST aborted.
    r.yields.layer.ontap(key('hall.to_panel'));
    await settle();
    expect([roomOf(r), r.puzzle.frame, q.signals.map((s) => s.aborted)], order).toEqual(['panel', null, [true]]);
    q.answer(SOLVED); // the old POST answers inside the window
    await flushLate(r);
    const run = r.yields.world().puzzles[DEV];
    expect([run?.outcome, r.yields.world().open.includes(key('panel.dial')), endedOf(r)], order).toEqual([null, false, []]);
    const f = r.puzzle.frame;
    expect([f?.presentation, f?.line, f?.busy, f?.answer, r.yields.presence().puzzle], order).toEqual(['view', 'idle', false, [1, 0, 2], true]);
    // The new session's own post ends the device, once.
    r.yields.host.oncommit?.();
    await settle();
    q.answer(SOLVED);
    await flushLate(r);
    expect([r.posted, endedOf(r), r.yields.world().open.includes(key('panel.dial')), r.puzzle.frame], order).toEqual([[[1, 0, 2], [1, 0, 2]], ['solved'], true, null]);
    r.yields.dispose();
  }
});

test('yields: a late wrong at the limit in the zoom-back-in window is dropped and the device ends once', async () => {
  // RULINGS 368 L1 (lifecycle M1): the same window with a posted wrong at the attempt limit. The dropped session's reply
  // counts nothing; the open job's new session is idle, and its own wrong ends the device failed, reported once, its
  // onFail's coin given once.
  for (const order of ['the rig', 'GameSession'] as const) {
    const r = deviceRig('dials', { late: true, maxAttempts: 1 });
    if (order === 'GameSession') {
      intentQueue(r);
    }
    const q = heldPosts(r);
    await hiddenWithPost(r, q, order);
    r.yields.layer.ontap(key('hall.to_panel'));
    await settle();
    expect([roomOf(r), r.puzzle.frame, q.signals.map((s) => s.aborted)], order).toEqual(['panel', null, [true]]);
    q.answer(POSTED_WRONG);
    await flushLate(r);
    const w = r.yields.world();
    expect([w.puzzles[DEV]?.attempts ?? 0, w.puzzles[DEV]?.outcome ?? null, endedOf(r), r.puzzle.frame?.line, w.held], order).toEqual([0, null, [], 'idle', []]);
    r.yields.host.oncommit?.();
    await settle();
    q.answer(POSTED_WRONG);
    await flushLate(r);
    const x = r.yields.world();
    expect([x.puzzles[DEV]?.outcome, endedOf(r), r.puzzle.frame, x.held], order).toEqual(['failed', ['failed'], null, ['coin']]);
    r.yields.dispose();
  }
});

test('yields: a posted wrong landing after a zoom-out counts once and is saved', async () => {
  // Lifecycle M3 (RULINGS 368; 07's "session closed with the POST in flight" row): the zoom-out hides the device and its
  // close waits for the POST (X8's deferred close). L1 keys on the device's own room: a `room` effect into another room
  // (the hall's same-section entry) keeps the hidden session and its POST. Its posted wrong then counts one attempt with
  // no frame cue, ends the session and is saved by the dirty debounce; at the limit it ends the device failed in the
  // parent room, reported once, its onFail giving the coin there.
  const r = deviceRig('dials', { maxAttempts: 3 });
  const q = heldPosts(r);
  await atDevice(r);
  r.yields.host.oncommit?.();
  await settle();
  r.yields.layer.onleaveview();
  await settle();
  await r.yields.onYield({ kind: 'explore', section: MANOR });
  await settle();
  expect([roomOf(r), r.puzzle.frame, q.signals.map((s) => s.aborted)]).toEqual(['hall', null, [false]]);
  const mark = r.cues.length;
  const saves = (): number => r.log.filter((l) => l === 'autosave').length;
  q.answer(POSTED_WRONG);
  await settle();
  const before = saves();
  r.clock.advance(DIRTY_DEBOUNCE_MS);
  const run = r.yields.world().puzzles[DEV];
  expect([run?.attempts, run?.outcome, endedOf(r), puzzleCuesOf(r, mark), r.yields.presence().puzzle, saves() - before]).toEqual([1, null, [], [], false, 1]);
  r.yields.dispose();
  const x = deviceRig('dials', { maxAttempts: 1 });
  const qx = heldPosts(x);
  await atDevice(x);
  x.yields.host.oncommit?.();
  await settle();
  x.yields.layer.onleaveview();
  await settle();
  const markx = x.cues.length;
  qx.answer(POSTED_WRONG);
  await settle();
  const wx = x.yields.world();
  expect([wx.room, wx.puzzles[DEV]?.outcome, endedOf(x), wx.held, puzzleCuesOf(x, markx), x.puzzle.frame]).toEqual(['hall', 'failed', ['failed'], ['coin'], [], null]);
  // GM8h2 D1, D2, D4: the device is not on screen, so its own facts play nothing; the coin's gift plays on the ribbon
  // (no subject), so it still flies; its `got` toast is an effect, never dropped.
  const fromDial = atHotspot(x, markx, 'panel.dial');
  expect(fromDial).toContain('fact:held:added');
  expect(fromDial.filter((k) => k !== 'fact:held:added')).toEqual([]);
  expect(notes(x)).toContainEqual(['got', 'Монета']);
  x.yields.dispose();
});

test('yields: a mismatch landing after a zoom-out keeps the reached work for the re-entry', async () => {
  // Lifecycle M3 (07's "session closed with the POST in flight" row): a reach post's wrong reply is a mismatch; landing
  // after the zoom-out it meets a closed session (`attempted` returns at `open !== o`): no reset cue, no restart, nothing
  // counted, and the reached work stays saved, so the re-entry opens at it.
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const r = deviceRig('latch');
    const q = heldPosts(r);
    await atDevice(r);
    r.yields.host.onwork?.([2, 1, 0], false);
    r.yields.host.onreach?.([2, 1, 0]);
    await settle();
    r.yields.layer.onleaveview();
    await settle();
    expect([r.posted, q.signals.map((s) => s.aborted)]).toEqual([[[2, 1, 0]], [false]]);
    const mark = r.cues.length;
    q.answer(WRONG);
    await settle();
    const run = r.yields.world().puzzles[DEV];
    expect([run?.work, run?.attempts, run?.outcome, puzzleCuesOf(r, mark), r.yields.presence().puzzle]).toEqual([[2, 1, 0], 0, null, [], false]);
    r.yields.layer.ontap(key('hall.to_panel'));
    await settle();
    expect([roomOf(r), r.puzzle.frame?.answer, r.yields.world().puzzles[DEV]?.work]).toEqual(['panel', [2, 1, 0], [2, 1, 0]]);
    r.yields.dispose();
  } finally {
    errors.mockRestore();
  }
});

test('yields: a full-length press sequence posts once', async () => {
  // §7.5 "Full commit": the press that completes a `commit: 'full'` sequence posts it, through `post` (`checking`); a
  // shorter sequence posts nothing, and a report while the post is in flight posts nothing more.
  const r = deviceRig('rite', { parts: 2, attempts: [SOLVED] });
  await atDevice(r);
  expect(r.puzzle.frame?.answer).toEqual([]);
  r.yields.host.onwork?.([1], false);
  await settle();
  expect(r.posted).toEqual([]);
  const mark = r.cues.length;
  r.yields.host.onwork?.([1, 0], false);
  r.yields.host.onwork?.([1, 0], false);
  expect([r.posted, r.puzzle.frame?.busy, r.puzzle.frame?.line]).toEqual([[[1, 0]], true, 'checking']);
  expect(puzzleCuesOf(r, mark)).toEqual(['input@0', 'checking@null']);
  await settle();
  expect([r.posted, r.puzzle.frame, r.yields.world().puzzles[DEV]?.outcome]).toEqual([[[1, 0]], null, 'solved']);
  r.yields.dispose();
});

test('yields: a full sequence rate-limited posts when the countdown ends', async () => {
  // A 429 keeps the sequence whole; the countdown's zero posts it again through `ready` (`postFull`): one
  // `puzzle:checking` at the zero, never `puzzle:ready`.
  const r = deviceRig('rite', { parts: 2, attempts: [httpError(429, 2), SOLVED] });
  await atDevice(r);
  r.yields.host.onwork?.([1], false);
  r.yields.host.onwork?.([1, 0], false);
  await settle();
  expect([r.posted, r.puzzle.frame?.line, r.puzzle.frame?.retryAfter, r.puzzle.frame?.answer]).toEqual([[[1, 0]], 'rate-limited', 2, [1, 0]]);
  r.clock.advance(1000);
  expect(r.posted).toEqual([[1, 0]]);
  const mark = r.cues.length;
  r.clock.advance(1000);
  expect(r.posted).toEqual([
    [1, 0],
    [1, 0],
  ]);
  expect(puzzleCuesOf(r, mark)).toEqual(['checking@null']);
  await settle();
  expect([r.puzzle.frame, r.yields.world().puzzles[DEV]?.outcome]).toEqual([null, 'solved']);
  r.yields.dispose();
});

test('yields: a wrong or offline full sequence restarts from initial', async () => {
  // §7.5 "Full commit" and D15: a wrong or an offline reply to a full sequence plays its own cue, then the sequence
  // starts over through the one write path: one light `puzzle:input` per part that went dark, once each (D10), never
  // `puzzle:reset`, and the saved work follows. The part is the position for a position-indexed answer, the value for a
  // value-indexed one (RULINGS 366 B2; GM8h2 D9): a sequence's is the part pressed.
  const r = deviceRig('rite', { parts: 2, attempts: [POSTED_WRONG, NETWORK] });
  await atDevice(r);
  r.yields.host.onwork?.([1], false);
  let mark = r.cues.length;
  r.yields.host.onwork?.([1, 2], false);
  await settle();
  expect([r.posted, r.puzzle.frame?.line, r.puzzle.frame?.answer, r.yields.world().puzzles[DEV]?.work]).toEqual([[[1, 2]], 'wrong', [], []]);
  expect(puzzleCuesOf(r, mark)).toEqual(['input@2', 'checking@null', 'wrong@null', 'input@1', 'input@2']);
  r.yields.host.onwork?.([2], false);
  mark = r.cues.length;
  r.yields.host.onwork?.([2, 2], false);
  await settle();
  expect([r.posted.length, r.puzzle.frame?.line, r.puzzle.frame?.answer, r.yields.world().puzzles[DEV]?.work]).toEqual([2, 'offline', [], []]);
  expect(puzzleCuesOf(r, mark)).toEqual(['input@2', 'checking@null', 'offline@null', 'input@2']);
  r.yields.dispose();
});

test('yields: a re-drawn value restarts a full sequence', async () => {
  // E-P12 (per-player §5.5; engine plan §7.5 "Full commit"): a 409 `value_changed` compared nothing and the server
  // drew a new value. A full-commit device's whole press sequence is no answer to the new value, so it starts over
  // through the one write path - each part that went dark presses once - instead of staying on the device with
  // nothing to post it.
  const r = deviceRig('rite', {
    parts: 2,
    perPlayer: true,
    attempts: [{ ok: false, error: { kind: 'http', status: 409, code: 'value_changed', body: { error: 'value_changed', value: body(4, { value: [0, 1] }) }, retryAfter: null } }],
  });
  r.yields.chapterEntered();
  r.values[0]?.answer(valuesOf({ dev: body(3, { value: [1, 0] }) }));
  await settle();
  await atDevice(r);
  expect([r.puzzle.frame?.presentation, r.puzzle.frame?.answer]).toEqual(['view', []]);
  r.yields.host.onwork?.([1], false);
  r.yields.host.onwork?.([1, 0], false); // the press that completes the sequence posts it
  const mark = r.cues.length;
  await settle();
  expect([r.posted, r.puzzle.frame?.answer, r.yields.world().puzzles[DEV]?.work, partCuesOf(r, mark)]).toEqual([[[1, 0]], [], [], ['puzzle:input@1', 'puzzle:input@0']]);
  r.yields.dispose();
});

test('yields: a full-length work seeded at open restarts without a post', async () => {
  // A full sequence saved whole (its reply never came) is no answer: the open starts it over before any frame shows
  // it, so with no POST and no part cue, and the saved work follows.
  const r = deviceRig('rite', { parts: 2 });
  await inHall(r);
  r.yields.restore({ ...r.yields.world(), puzzles: { [DEV]: { outcome: null, attempts: 0, hintsOpened: 0, work: [1, 2] } } }, null, { kind: 'explore', section: MANOR });
  await r.yields.onYield({ kind: 'explore', section: MANOR });
  const mark = r.cues.length;
  r.yields.layer.ontap(key('hall.to_panel'));
  await settle();
  expect([roomOf(r), r.puzzle.frame?.answer, r.yields.world().puzzles[DEV]?.work, r.posted]).toEqual(['panel', [], [], []]);
  expect(partCuesOf(r, mark)).toEqual([]);
  r.yields.dispose();
});

test('yields: a device whose workFits throws on its saved work opens at initial', async () => {
  // Saved-work F2 (RULINGS 368): `instanceOf.start` treats a type's `workFits` that throws as a misfit, so a saved work
  // the type cannot read opens the device at `initial()`, with no unhandled rejection and no story error (GM8a makes
  // every `workFits` total; a throw here never fails the open).
  const BOOM = viewType('boom', {
    workFits: (p, work) => {
      if (work.length !== p.parts) {
        throw new Error('boom: misfit');
      }
      return true;
    },
  });
  const r = deviceRig('boom', { types: [...DEVICE_TYPES, BOOM] });
  await inHall(r);
  r.yields.restore({ ...r.yields.world(), puzzles: { [DEV]: { outcome: null, attempts: 0, hintsOpened: 0, work: [1, 2] } } }, null, { kind: 'explore', section: MANOR });
  await r.yields.onYield({ kind: 'explore', section: MANOR });
  r.yields.layer.ontap(key('hall.to_panel'));
  await settle();
  expect([roomOf(r), r.puzzle.frame?.type, r.puzzle.frame?.presentation, r.puzzle.frame?.answer, r.log.filter((l) => l.startsWith('storyError'))]).toEqual([
    'panel',
    'boom',
    'view',
    [0, 0, 0],
    [],
  ]);
  r.yields.dispose();
});

test('yields: a 429 with Retry-After 0 re-posts once after a second', async () => {
  // D6 (V3): a Retry-After of 0 counts down from one second (the clamp in `puzzleError`), so the zero never re-posts
  // at once; a reach device's reached answer posts again exactly once, at 1,000 ms.
  const r = deviceRig('latch', { attempts: [httpError(429, 0), SOLVED] });
  await atDevice(r);
  r.yields.host.onreach?.([2, 1, 0]);
  await settle();
  expect([r.posted, r.puzzle.frame?.line, r.puzzle.frame?.retryAfter]).toEqual([[[2, 1, 0]], 'rate-limited', 1]);
  r.clock.advance(999);
  expect(r.posted.length).toBe(1);
  r.clock.advance(1);
  expect(r.posted).toEqual([
    [2, 1, 0],
    [2, 1, 0],
  ]);
  await settle();
  expect([r.posted.length, r.puzzle.frame, r.yields.world().puzzles[DEV]?.outcome]).toEqual([2, null, 'solved']);
  r.yields.dispose();
});

/** The demonstration steps after `mark`, as `demo@<part>`. */
const demoOf = (r: Rig, mark: number): string[] => puzzleCuesOf(r, mark).filter((k) => k.startsWith('demo@'));

test('yields: a demonstrating device plays its order once at open', async () => {
  // §7.5 "Demonstration" (Q15h): a shown-goal device plays its type's order once, its first step `DEMO_STEP_MS` after
  // its frame appeared (its `panel-open`), each step a `puzzle:demo` on its part, `DEMO_STEP_MS` apart.
  const r = deviceRig('chimes');
  await inHall(r);
  const mark = r.cues.length;
  r.yields.layer.ontap(key('hall.to_panel'));
  await settle();
  expect([roomOf(r), demoOf(r, mark), r.clock.pending(DEMO_STEP_MS)]).toEqual(['panel', [], 1]);
  r.clock.advance(DEMO_STEP_MS - 1);
  expect(demoOf(r, mark)).toEqual([]);
  r.clock.advance(1);
  expect(demoOf(r, mark)).toEqual(['demo@2']);
  r.clock.advance(DEMO_STEP_MS * 2);
  expect([demoOf(r, mark), r.clock.pending(DEMO_STEP_MS)]).toEqual([['demo@2', 'demo@0', 'demo@1'], 0]);
  const keys = keysOf(r, mark);
  expect(keys.indexOf('ui-state:panel-open')).toBeGreaterThanOrEqual(0);
  expect(keys.indexOf('ui-state:panel-open')).toBeLessThan(keys.indexOf('puzzle:demo'));
  r.clock.advance(DEMO_STEP_MS * 5); // once: nothing more
  expect(demoOf(r, mark)).toHaveLength(3);
  r.yields.dispose();
});

test('yields: the first input stops the demonstration and a wrong one replays it', async () => {
  // The player's own press ends the demonstration; a wrong press that leaves the device open plays it again from its
  // first step, `DEMO_PAUSE_MS` after the press.
  const r = deviceRig('chimes', { maxAttempts: 3 });
  await atDevice(r);
  r.clock.advance(DEMO_STEP_MS);
  let mark = r.cues.length;
  expect(r.clock.pending(DEMO_STEP_MS)).toBe(1);
  r.yields.host.onwork?.([2, 0, 0], false);
  expect(r.clock.pending(DEMO_STEP_MS)).toBe(0);
  r.clock.advance(DEMO_STEP_MS * 4);
  expect(demoOf(r, mark)).toEqual([]);
  mark = r.cues.length;
  r.yields.host.onwork?.([2, 1, 0], true);
  expect([r.puzzle.frame?.line, r.clock.pending(DEMO_PAUSE_MS)]).toEqual(['wrong', 1]);
  r.clock.advance(DEMO_PAUSE_MS - 1);
  expect(demoOf(r, mark)).toEqual([]);
  r.clock.advance(1);
  expect(demoOf(r, mark)).toEqual(['demo@2']);
  r.clock.advance(DEMO_STEP_MS * 2);
  expect(demoOf(r, mark)).toEqual(['demo@2', 'demo@0', 'demo@1']);
  r.yields.dispose();
});

// ---------------------------------------------------------------------------------------------------------------
// Lever Y: the facade's pre-load contract (cut_r2.md §1.5). `createYields` is a deferred delegate: until the runtime
// chunk lands it answers from a world mirror and an order-preserving queue, and it requests that chunk only at the
// four triggers (the first `ahead`, `onYield`, `lineShown`, `restore(at !== null)`). A dynamic `import()` never
// settles in the caller's turn, so every assertion made right after a trigger is made before the runtime resolves.

/** A recorder standing in for the runtime chunk: every call it takes, in order, and the world it was seeded with. */
function fakeRuntime(): { calls: string[]; seeded: () => WorldState | null; create: (h: YieldsHost, seed: WorldState, values: ValuesStore) => RuntimeYields } {
  const calls: string[] = [];
  let seeded: WorldState | null = null;
  const yields: RuntimeYields = {
    ahead: (y) => calls.push(`ahead:${y.kind}`),
    onYield: async (y) => {
      calls.push(`onYield:${y.kind}`);
    },
    lineShown: () => calls.push('lineShown'),
    world: () => EMPTY_WORLD_STATE,
    roomFor: () => null,
    restore: (_w, reset, at) => calls.push(`restore:${reset ?? '-'}:${at?.kind ?? '-'}`),
    chapterChanged: () => calls.push('chapterChanged'),
    rootShown: () => calls.push('rootShown'),
    screensChanged: () => calls.push('screensChanged'),
    relabel: () => calls.push('relabel'),
    disposePuzzle: () => calls.push('disposePuzzle'),
    dispose: () => calls.push('dispose'),
    presence: () => ({ explore: false, puzzle: false }),
    playing: () => null,
    layer: {
      ontap: (k) => calls.push(`ontap:${k}`),
      oninventory: () => calls.push('oninventory'),
      onreveal: () => calls.push('onreveal'),
      onread: (doc) => calls.push(`onread:${doc}`),
      oninsert: (k, item) => calls.push(`oninsert:${k}:${item}`),
      onclose: () => calls.push('onclose'),
      onselect: (item) => calls.push(`onselect:${item}`),
      ondeselect: () => calls.push('ondeselect'),
      onuse: (item, target) => calls.push(`onuse:${item}:${target}`),
      oncombine: (a, b) => calls.push(`oncombine:${a}:${b}`),
      onleaveview: () => calls.push('onleaveview'),
    },
    host: {
      item: (id) => {
        calls.push(`item:${id}`);
        return null;
      },
      onchange: () => calls.push('onchange'),
      ontry: () => calls.push('ontry'),
      ongiveup: () => calls.push('ongiveup'),
      onhint: () => calls.push('onhint'),
      onretry: () => calls.push('onretry'),
      onusehint: (tier) => calls.push(`onusehint:${tier}`),
      ongetmore: () => calls.push('ongetmore'),
      oncue: () => calls.push('oncue'),
      onreach: () => calls.push('onreach'),
      onwork: () => calls.push('onwork'),
      oncommit: () => calls.push('oncommit'),
      ondemo: () => calls.push('ondemo'),
      onblocked: () => calls.push('onblocked'),
    },
  };
  return {
    calls,
    seeded: () => seeded,
    create: (_h, seed, _values) => {
      seeded = seed;
      return yields;
    },
  };
}

/** The panel cues the session's bus carried, as `name:panel`. */
const panelCuesOf = (r: Rig): string[] => r.cues.flatMap((e) => (e.cue.kind === 'ui-state' && e.cue.panel !== null ? [`${e.cue.name}:${e.cue.panel}`] : []));

test('the facade requests the runtime chunk at the first ahead and replays its prefetch', async () => {
  const r = rig();
  r.yields.ahead({ kind: 'explore', section: MANOR });
  expect([r.calls.explore, r.calls.host]).toEqual([0, 0]); // pre-load: the facade warms no family itself
  await runtimeLive();
  expect([r.calls.explore, r.calls.host]).toEqual([1, 1]); // the replay: the body's prefetch
  r.yields.dispose();
});

test('the facade requests the runtime chunk at lineShown', async () => {
  const r = rig();
  r.yields.lineShown();
  expect([r.calls.explore, r.calls.host]).toEqual([0, 0]);
  await runtimeLive();
  expect([r.calls.explore, r.calls.host]).toEqual([1, 1]);
  r.yields.dispose();
});

test('the facade answers world() with the restored world before the runtime resolves', async () => {
  const f = fakeRuntime();
  runtimeGate.create = f.create;
  try {
    const r = rig();
    const w: WorldState = { ...EMPTY_WORLD_STATE, room: 'hall' as RoomId };
    r.yields.restore(w, null, { kind: 'explore', section: MANOR });
    expect(r.yields.world()).toBe(w); // the mirror: the very object the resume handed over
    await runtimeLive();
    expect(f.seeded()).toBe(w); // and the runtime is seeded with it
    r.yields.dispose();
  } finally {
    runtimeGate.create = null;
  }
});

test('roomFor answers null before the runtime resolves, as it does before the explore controller exists', async () => {
  const r = rig({ world: cueWorld() });
  r.yields.ahead({ kind: 'explore', section: MANOR });
  expect(r.yields.roomFor('hall' as BgId)).toBeNull();
  await runtimeLive();
  expect(r.yields.roomFor('hall' as BgId)).toBeNull(); // the runtime agrees: no controller until a section opens
  r.yields.dispose();
});

test('a resume before the chunk resolves keeps the world, the root-back and the area-reset toast', async () => {
  const r = rig();
  const w: WorldState = { ...EMPTY_WORLD_STATE, room: 'hall' as RoomId };
  r.screens.setRootBack(() => undefined);
  r.explore.inView = true;
  r.yields.restore(w, MANOR, { kind: 'puzzle', puzzle: DRAWER, then: AFTER });
  // Today's host writes, at once: the mirror, the cleared root-back, the area-reset toast, and `disposeController`'s
  // unconditional `explore.inView = false` (the `at?.kind !== 'explore'` path).
  expect([r.yields.world(), r.vm.screens.backVisible, resetShown(r), r.explore.inView]).toEqual([w, false, true, false]);
  await runtimeLive();
  expect(r.vm.toasts.filter((e) => e.key === 'area_reset')).toHaveLength(1); // the replay passes `reset` as null
  r.yields.dispose();
});

test('the facade answers world() with the empty world after chapterChanged before the runtime resolves', async () => {
  const r = rig();
  const w: WorldState = { ...EMPTY_WORLD_STATE, room: 'hall' as RoomId };
  r.yields.restore(w, null, null);
  r.explore.inView = true;
  r.yields.chapterChanged(EMPTY_WORLD_STATE);
  expect([r.yields.world(), r.explore.inView, r.explore.layer]).toEqual([EMPTY_WORLD_STATE, false, null]);
  await runtimeLive();
  r.yields.dispose();
});

test('rootShown before the runtime resolves clears the root-back and is not replayed', async () => {
  const f = fakeRuntime();
  runtimeGate.create = f.create;
  try {
    const r = rig();
    r.screens.setRootBack(() => undefined);
    expect(r.vm.screens.backVisible).toBe(true);
    r.yields.rootShown();
    expect(r.vm.screens.backVisible).toBe(false); // today's answer: no controller can exist before the runtime
    r.yields.ahead({ kind: 'explore', section: MANOR });
    await runtimeLive();
    // The rig's own screens changes replay in order; `rootShown` is dropped: a replay would re-derive it from a later state.
    expect(f.calls.filter((c) => c !== 'screensChanged')).toEqual(['ahead:explore']);
    r.yields.dispose();
  } finally {
    runtimeGate.create = null;
  }
});

test('a screens change before the runtime resolves emits no panel cue', async () => {
  const r = rig({ world: cueWorld() });
  const v = r.screens.view();
  r.yields.ahead({ kind: 'explore', section: MANOR });
  r.yields.screensChanged({ ...v, overlays: [{ kind: 'inventory' }] });
  expect(panelCuesOf(r)).toEqual([]); // pre-load: the facade has no bus and emits nothing
  await runtimeLive();
  expect(panelCuesOf(r)).toEqual(['panel-open:inventory']); // the replay: the same diff, in queue order
  r.yields.dispose();
});

test('relabel before the runtime resolves is a no-op', async () => {
  const f = fakeRuntime();
  runtimeGate.create = f.create;
  try {
    const r = rig();
    r.yields.ahead({ kind: 'explore', section: MANOR });
    r.yields.relabel();
    await runtimeLive();
    expect(f.calls).toEqual(['ahead:explore']); // dropped: it could relabel a controller that did not exist at call time
    r.yields.dispose();
  } finally {
    runtimeGate.create = null;
  }
});

test('disposePuzzle before the runtime resolves leaves nothing queued', async () => {
  const f = fakeRuntime();
  runtimeGate.create = f.create;
  try {
    const r = rig();
    r.yields.ahead({ kind: 'explore', section: MANOR });
    r.yields.disposePuzzle();
    await runtimeLive();
    expect(f.calls).toEqual(['ahead:explore']);
    r.yields.dispose();
  } finally {
    runtimeGate.create = null;
  }
});

test('a session disposed before the chunk resolves leaves no bus, no cue stage slot and no explore oncue', async () => {
  const r = rig();
  r.yields.ahead({ kind: 'explore', section: MANOR }); // the chunk is in flight
  r.yields.dispose(); // the session ends first
  expect([r.explore.oncue, r.vm.cueStage]).toEqual([undefined, null]);
  await runtimeLive(); // the chunk lands afterwards: created and disposed at once
  expect([r.explore.oncue, r.vm.cueStage, r.cues.length, r.explore.layer]).toEqual([undefined, null, 0, null]);
});

test('presence answers false/false before the runtime resolves', async () => {
  const r = rig();
  r.yields.ahead({ kind: 'explore', section: MANOR });
  expect(r.yields.presence()).toEqual({ explore: false, puzzle: false });
  await runtimeLive();
  expect(r.yields.presence()).toEqual({ explore: false, puzzle: false }); // no section and no puzzle is open yet
  r.yields.dispose();
});

test('a layer action before the runtime resolves is replayed in order once the chunk is live', async () => {
  const f = fakeRuntime();
  runtimeGate.create = f.create;
  try {
    const r = rig();
    r.yields.layer.oninventory();
    r.yields.layer.onread('letter' as DocId);
    expect(f.calls).toEqual([]);
    r.yields.ahead({ kind: 'explore', section: MANOR });
    await runtimeLive();
    expect(f.calls).toEqual(['oninventory', 'onread:letter', 'ahead:explore']);
    r.yields.dispose();
  } finally {
    runtimeGate.create = null;
  }
});

test('the facade answers host.item before the runtime resolves and drops its other callbacks', async () => {
  const f = fakeRuntime();
  runtimeGate.create = f.create;
  try {
    const r = rig({ world: manorWorld() });
    r.yields.ahead({ kind: 'explore', section: MANOR });
    expect(r.yields.host.item('medal' as ItemId)).toEqual({ name: 'Медаль', glyph: 'sun' });
    r.yields.host.onchange([1]);
    r.yields.host.ontry();
    await runtimeLive();
    expect(f.calls).toEqual(['ahead:explore']); // the other callbacks were dropped, not queued
    r.yields.dispose();
  } finally {
    runtimeGate.create = null;
  }
});

test('yields: the demo control plays its first step at once', async () => {
  // §7.5 "Demonstration": the device's own replay control (the UI's `ondemo()`) plays the order from its first step at
  // the tap, with no `DEMO_STEP_MS` lead-in (the open's delay is the frame's appearance, not the control's).
  const r = deviceRig('chimes');
  await atDevice(r);
  r.yields.host.onwork?.([2, 0, 0], false); // the first input stops the opening demonstration
  r.clock.advance(DEMO_STEP_MS * 4);
  const mark = r.cues.length;
  r.yields.host.ondemo?.();
  expect([demoOf(r, mark), r.clock.pending(DEMO_STEP_MS)]).toEqual([['demo@2'], 1]); // step 0 now, step 1 pending
  r.clock.advance(DEMO_STEP_MS * 2);
  expect([demoOf(r, mark), r.clock.pending(DEMO_STEP_MS)]).toEqual([['demo@2', 'demo@0', 'demo@1'], 0]);
  r.yields.dispose();
});

test('yields: the demo control replaces a running demonstration', async () => {
  // One demonstration runner per `Open` (cut "one runner per `Open`"): `ondemo()` tapped mid-demonstration restarts the
  // order from its first step and drops the running chain, so the order plays once more, not twice interleaved.
  const r = deviceRig('chimes');
  await atDevice(r);
  const mark = r.cues.length;
  r.clock.advance(DEMO_STEP_MS); // the opening demonstration's step 0
  expect(demoOf(r, mark)).toEqual(['demo@2']);
  r.yields.host.ondemo?.(); // replay tapped mid-demonstration: restarts the order, no second chain
  expect(demoOf(r, mark)).toEqual(['demo@2', 'demo@2']);
  r.clock.advance(DEMO_STEP_MS * 3);
  expect(demoOf(r, mark)).toEqual(['demo@2', 'demo@2', 'demo@0', 'demo@1']);
  expect(r.clock.pending(DEMO_STEP_MS)).toBe(0);
  r.yields.dispose();
});

test('yields: a dropped device leaves no demo timer', async () => {
  // D8: no demonstration step outlives its device. The drop sites `restore`, `chapterChanged` and `dispose` prove the
  // drop's own stop (RULINGS 366 B10, O2); a zoom-out with no attempt in flight stops it at `hideFrame`, and the third
  // local wrong at the press's first line, so those two do not prove the drop.
  const sites: Array<[string, (r: Rig) => void]> = [
    ['a restore', (r) => r.yields.restore(EMPTY_WORLD_STATE, null, null)],
    ['a chapter change', (r) => r.yields.chapterChanged(EMPTY_WORLD_STATE)],
    ['dispose', (r) => r.yields.dispose()],
    ['a zoom-out with no attempt in flight', (r) => r.yields.layer.onleaveview()],
    [
      'the third local wrong',
      (r) => {
        r.yields.host.onwork?.([1, 0, 0], true);
        r.yields.host.onwork?.([1, 1, 0], true);
        r.yields.host.onwork?.([1, 1, 1], true);
      },
    ],
  ];
  for (const [site, leave] of sites) {
    const r = deviceRig('chimes', { maxAttempts: 3 });
    await atDevice(r);
    const pending = (): number => r.clock.pending(DEMO_STEP_MS) + r.clock.pending(DEMO_PAUSE_MS);
    expect([site, pending()]).toEqual([site, 1]);
    leave(r);
    await settle();
    expect([site, r.puzzle.frame, pending()]).toEqual([site, null, 0]);
    r.yields.dispose();
  }
});

test('yields: onreach stops the demonstration', async () => {
  // A reached answer ends the demonstration (C-11: one step plays first, so the stop is seen).
  const r = deviceRig('chimes');
  await atDevice(r);
  const mark = r.cues.length;
  r.clock.advance(DEMO_STEP_MS);
  expect(demoOf(r, mark)).toEqual(['demo@2']);
  r.yields.host.onreach?.([2, 0, 1]);
  expect(r.clock.pending(DEMO_STEP_MS)).toBe(0);
  r.clock.advance(DEMO_STEP_MS * 4);
  expect(demoOf(r, mark)).toEqual(['demo@2']);
  r.yields.dispose();
});

test('yields: a zoom-out during a countdown ends the device and its countdown', async () => {
  // D8: a 429 settled the attempt, so the zoom-out's close ends the session at once and its drop clears the countdown;
  // nothing posts after it.
  const r = deviceRig('latch', { attempts: [httpError(429, 3)] });
  await atDevice(r);
  r.yields.host.onreach?.([2, 1, 0]);
  await settle();
  expect([r.puzzle.frame?.line, r.clock.pending(1000)]).toEqual(['rate-limited', 1]);
  r.yields.layer.onleaveview();
  await settle();
  expect([roomOf(r), r.puzzle.frame, r.clock.pending(1000)]).toEqual(['hall', null, 0]);
  r.clock.advance(5000);
  expect([r.posted.length, r.events]).toEqual([1, []]);
  r.yields.dispose();
});

test('yields: a device hidden at a zoom-out leaves no demo timer', async () => {
  // D8: a zoom-out with the reached answer's POST in flight hides the device while its session waits for the reply;
  // the hide stops the demonstration, so no step is left pending for a hidden device.
  const r = deviceRig('chimes');
  const q = heldPosts(r);
  await atDevice(r);
  r.yields.host.onreach?.([2, 0, 1]);
  r.yields.host.ondemo?.();
  expect([q.signals.length, r.clock.pending(DEMO_STEP_MS)]).toEqual([1, 1]);
  r.yields.layer.onleaveview();
  await settle();
  expect([roomOf(r), r.puzzle.frame, q.signals.map((s) => s.aborted), r.clock.pending(DEMO_STEP_MS)]).toEqual(['hall', null, [false], 0]);
  r.yields.dispose();
});

test('yields: a callback of a hidden device posts nothing, plays no cue and leaves no timer', async () => {
  // Lifecycle M2 (RULINGS 368): a device hidden with its POST in flight keeps its session, so the host's callbacks still
  // find it `open`; none of them posts, cues or schedules: `startDemo` does nothing for a hidden device, so a stale
  // wrong press of its unmounted UI leaves no demonstration timer. (Such a press still writes the run's work through
  // `moveWork`: a type UI never calls back after its destroy, lifecycle M2's rule for GM8a / GM8b.)
  const r = deviceRig('chimes', { maxAttempts: 3 });
  const q = heldPosts(r);
  await atDevice(r);
  r.yields.host.onreach?.([2, 0, 1]);
  await settle();
  r.yields.layer.onleaveview();
  await settle();
  expect([r.puzzle.frame, r.yields.presence().puzzle, q.signals.map((s) => s.aborted)]).toEqual([null, true, [false]]);
  const mark = r.cues.length;
  const pending = (): number => r.clock.pending(DEMO_STEP_MS) + r.clock.pending(DEMO_PAUSE_MS);
  const calls: Array<[string, () => void]> = [
    ['ondemo', () => r.yields.host.ondemo?.()],
    ['oncommit', () => r.yields.host.oncommit?.()],
    ['onblocked', () => r.yields.host.onblocked?.(1)],
    ['a stale wrong press', () => r.yields.host.onwork?.([1, 1, 1], true)],
  ];
  for (const [name, call] of calls) {
    call();
    expect(pending(), name).toBe(0);
  }
  r.clock.advance(DEMO_PAUSE_MS + DEMO_STEP_MS * 4);
  await settle();
  expect([r.posted.length, puzzleCuesOf(r, mark)]).toEqual([1, []]);
  r.yields.dispose();
});

test('yields: a sheet over a device view stops its demonstration until the demo control replays it', async () => {
  // Places F4 (RULINGS 368): a screen on the stack lies over the device's room (a view frame pushes none), so it covers
  // the device: its opening stops the demonstration, no `puzzle:demo` plays while it covers, and the demo control does
  // nothing then. Its close restarts nothing by itself; the demo control then replays the order from its first step.
  const covers: Array<[string, (r: Rig) => void]> = [
    ['the inventory', (r) => r.yields.layer.oninventory()],
    ['the hint ladder', (r) => r.yields.host.onhint()],
  ];
  for (const [cover, open] of covers) {
    const r = deviceRig('chimes');
    await atDevice(r);
    expect([cover, r.clock.pending(DEMO_STEP_MS)]).toEqual([cover, 1]);
    const mark = r.cues.length;
    open(r);
    await settle();
    expect([cover, overlaysOf(r).length, r.clock.pending(DEMO_STEP_MS)]).toEqual([cover, 1, 0]);
    r.clock.advance(DEMO_STEP_MS * 3);
    expect([cover, demoOf(r, mark)]).toEqual([cover, []]);
    r.yields.host.ondemo?.();
    expect([cover, demoOf(r, mark), r.clock.pending(DEMO_STEP_MS)]).toEqual([cover, [], 0]);
    r.screens.back();
    await settle();
    r.clock.advance(DEMO_STEP_MS * 3);
    expect([cover, overlaysOf(r), demoOf(r, mark)]).toEqual([cover, [], []]);
    r.yields.host.ondemo?.();
    expect([cover, demoOf(r, mark)]).toEqual([cover, ['demo@2']]);
    r.clock.advance(DEMO_STEP_MS * 2);
    expect([cover, demoOf(r, mark)]).toEqual([cover, ['demo@2', 'demo@0', 'demo@1']]);
    r.yields.dispose();
  }
});

test("yields: a full sequence's reply under a sheet restarts it with no part cue", async () => {
  // Places F4, Q-C1 (RULINGS 368, 369): a part cue plays on a painted ghost of its part above every sheet (§8.5 "Hit
  // areas"), so none plays while a sheet covers the device. A full sequence's wrong or offline reply landing under the
  // inventory starts the sequence over (the saved work follows) with the reply's own frame cue and no `puzzle:input`;
  // a refused input plays no `puzzle:blocked` then. Once the sheet closes, a press plays its part again.
  const r = deviceRig('rite', { parts: 2 });
  const q = heldPosts(r);
  await atDevice(r);
  const replies: Array<[string, Result<AttemptResponse, ApiError>]> = [
    ['wrong', POSTED_WRONG],
    ['offline', NETWORK],
  ];
  for (const [line, reply] of replies) {
    r.yields.host.onwork?.([1], false);
    r.yields.host.onwork?.([1, 2], false);
    r.yields.layer.oninventory();
    await settle();
    expect([line, r.posted.at(-1), r.puzzle.frame?.busy, overlaysOf(r)]).toEqual([line, [1, 2], true, ['inventory']]);
    const mark = r.cues.length;
    q.answer(reply);
    await settle();
    expect([line, r.puzzle.frame?.line, r.puzzle.frame?.answer, r.yields.world().puzzles[DEV]?.work, puzzleCuesOf(r, mark)]).toEqual([
      line,
      line,
      [],
      [],
      [`${line}@null`],
    ]);
    r.yields.host.onblocked?.(0);
    expect([line, puzzleCuesOf(r, mark)]).toEqual([line, [`${line}@null`]]);
    r.screens.back();
    await settle();
  }
  const mark = r.cues.length;
  r.yields.host.onwork?.([2], false);
  r.yields.host.onblocked?.(1);
  expect([overlaysOf(r), puzzleCuesOf(r, mark)]).toEqual([[], ['input@2', 'blocked@1']]);
  r.yields.dispose();
});

test('yields: a device whose chunk failed plays no demonstration', async () => {
  // Gates F3 (RULINGS 368): the demonstration starts only after a successful load; a failed type chunk or host chunk
  // shows its Retry and plays nothing.
  const failures: Array<[string, Partial<LazyChunks>]> = [
    ['the type chunk', { puzzleUi: async () => CHUNK_OFFLINE }],
    ['the host chunk', { puzzleHost: async () => CHUNK_OFFLINE }],
  ];
  for (const [chunk, loaders] of failures) {
    const r = deviceRig('chimes', { loaders });
    await inHall(r);
    const mark = r.cues.length;
    r.yields.layer.ontap(key('hall.to_panel'));
    await settle();
    expect([chunk, roomOf(r), r.puzzle.frame?.loadFailed]).toEqual([chunk, 'panel', true]);
    r.clock.advance(DEMO_STEP_MS * 4);
    expect([chunk, demoOf(r, mark), r.clock.pending(DEMO_STEP_MS)]).toEqual([chunk, [], 0]);
    r.yields.dispose();
  }
});

test("yields: a view frame's host Retry plays no yields control cue", async () => {
  // C-18: a device whose host chunk failed shows its Retry in the room (ExploreView's notice, inside the explore root),
  // and that root emits the control's cue; yields emits App's failed-host Retry cue for an overlay frame only.
  const r = deviceRig('dials', { loaders: { puzzleHost: async () => CHUNK_OFFLINE } });
  await atDevice(r);
  expect([r.puzzle.host, r.puzzle.frame?.presentation, r.puzzle.frame?.loadFailed]).toEqual([null, 'view', true]);
  const mark = r.cues.length;
  // The in-room Retry's tap: the explore root emits its cue, then the control calls onretry.
  r.explore.oncue?.({ cue: { kind: 'ui', control: 'puzzle-retry', item: null, index: null }, box: null, point: null, diff: [], el: null });
  r.yields.host.onretry();
  expect(r.puzzle.frame?.retrying, 'the reload runs').toBe(true);
  await settle();
  expect(r.cues.slice(mark).filter((e) => e.cue.kind === 'ui' && e.cue.control === 'puzzle-retry')).toHaveLength(1);
  r.yields.dispose();
});

test("yields: a device's bar Try re-posts its reached work", async () => {
  // An offline reply leaves a device's reached answer awaiting (§7.5 "Posting per reply kind"): its bar's Try posts it
  // again through `postReach`, and a correct answer solves it.
  const r = deviceRig('latch', { attempts: [NETWORK, SOLVED] });
  await atDevice(r);
  r.yields.host.onwork?.([2, 1, 0], false);
  r.yields.host.onreach?.([2, 1, 0]);
  await settle();
  expect([r.posted, r.puzzle.frame?.line, r.puzzle.frame?.awaiting]).toEqual([[[2, 1, 0]], 'offline', true]);
  r.yields.host.ontry();
  await settle();
  expect([r.posted, r.puzzle.frame, r.yields.world().puzzles[DEV]?.outcome]).toEqual([
    [
      [2, 1, 0],
      [2, 1, 0],
    ],
    null,
    'solved',
  ]);
  r.yields.dispose();
});

test('yields: a mismatch on a device restarts its work', async () => {
  // A reach device's wrong reply is a mismatch (the content changed under this client): the frame returns to `initial()`
  // with its one `puzzle:reset`, and the saved work follows it (D15: no part moves on screen, so no `puzzle:input`);
  // the sticky toast asks for a restart in the UI language (V1).
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const r = deviceRig('latch', { attempts: [WRONG] });
    r.vm.lang = 'en';
    await atDevice(r);
    r.yields.host.onwork?.([2, 1, 0], false);
    expect(r.yields.world().puzzles[DEV]?.work).toEqual([2, 1, 0]);
    const mark = r.cues.length;
    r.yields.host.onreach?.([2, 1, 0]);
    await settle();
    expect(puzzleCuesOf(r, mark)).toEqual(['reached@null', 'checking@null', 'reset@null']);
    expect([r.puzzle.frame?.answer, r.puzzle.frame?.awaiting, r.yields.world().puzzles[DEV]?.work]).toEqual([[0, 0, 0], false, [0, 0, 0]]);
    expect(r.vm.toasts).toEqual([{ kind: 'note', key: 'mech.content_updated', message: 'The game was updated. Close it and open it again.', sticky: true }]);
    expect(errors.mock.calls).toEqual([['yields: reach-mismatch', 'dev']]);
    r.yields.dispose();
  } finally {
    errors.mockRestore();
  }
});

test('a failed yield-runtime chunk is never cached and the next trigger imports again', async () => {
  // RULING 134 (c): the sticky e2e cannot see a second request, so the property is pinned here. The chunk's factory
  // throws on the first load and stands in on the second: a rejection of `loadRuntime()` either way, which is all the
  // facade's `request()` and `onYield` see. A facade that cached the failed promise would surface the failure twice
  // and never land a runtime; one that imports again lands it on the next trigger.
  const f = fakeRuntime();
  let loads = 0;
  runtimeGate.create = (h, seed, values) => {
    loads += 1;
    if (loads === 1) {
      throw new Error('chunk failed');
    }
    return f.create(h, seed, values);
  };
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const r = rig();
    await r.yields.onYield({ kind: 'explore', section: MANOR }); // trigger 1: the chunk fails
    expect([loads, f.calls, r.log.filter((l) => l === 'notice'), errors.mock.calls.map((c) => c[0])]).toEqual([
      1,
      [],
      ['notice'],
      ['yields: the yield-runtime chunk did not load'],
    ]);
    await r.yields.onYield({ kind: 'explore', section: MANOR }); // trigger 2: it imports again and lands
    expect([loads, f.calls, r.log.filter((l) => l === 'notice'), errors.mock.calls.length]).toEqual([2, ['onYield:explore'], ['notice'], 1]);
    r.yields.dispose();
  } finally {
    errors.mockRestore();
    runtimeGate.create = null;
  }
});

test("yields: the chapter's first room batch flies the carried items in", async () => {
  // §6.6: the items a chapter start holds fly in on its first room batch, each with the carry's own cause and after the
  // move cue; a later batch flies nothing, a resume nothing, and a batch with no room to show keeps them for the first
  // one that has.
  const world = twinWorld();
  const start: WorldState = { ...EMPTY_WORLD_STATE, held: ['medal' as ItemId, 'coin' as ItemId] };
  const carries = (r: Rig, from: number): string[] =>
    r.cues.slice(from).flatMap((e) => (e.cue.kind === 'fact' && e.cue.fact.kind === 'held' ? [`${e.cue.fact.id}:${e.cue.change}:${e.cue.cause.verb}`] : []));
  const r = rig({ world });
  r.yields.chapterChanged(start);
  let mark = r.cues.length;
  await inHall(r);
  const keys = keysOf(r, mark);
  const move = keys.findIndex((k) => k.startsWith('move:'));
  expect(carries(r, mark)).toEqual(['medal:added:carry', 'coin:added:carry']);
  expect([move >= 0, keys.indexOf('fact:held:added') > move]).toEqual([true, true]);
  // (b) The second batch: nothing is left to fly.
  mark = r.cues.length;
  r.yields.layer.ontap(key('hall.to_den'));
  await settle();
  expect(carries(r, mark)).toEqual([]);
  // (c) A resume: the next chapter start holds them again, and the restore drops them before any batch shows them.
  r.yields.chapterChanged(start);
  r.yields.restore(EMPTY_WORLD_STATE, null, null);
  mark = r.cues.length;
  await inHall(r);
  expect(carries(r, mark)).toEqual([]);
  r.yields.dispose();
  // (d) A batch with no room to show: no ribbon over an empty stage, and the carry survives it.
  const gate = deferred<void>();
  const n = rig({ world, exploreGate: gate.promise });
  n.yields.chapterChanged(start);
  const entering = n.yields.onYield({ kind: 'explore', section: MANOR });
  await settle();
  const chapter = n.host.chapter();
  if (chapter === null) {
    throw new Error('invariant: the rig holds its chapter');
  }
  chapter.world = null; // the world leaves while the controller's chunk is still loading: the batch has no room to show
  gate.resolve();
  await entering;
  expect(carries(n, 0)).toEqual([]);
  chapter.world = world; // the room comes back
  n.yields.layer.ontap(key('hall.to_den'));
  await settle();
  expect(carries(n, 0)).toEqual(['medal:added:carry', 'coin:added:carry']);
  n.yields.dispose();
});

// ---------------------------------------------------------------------------------------------------------------
// Labels (per-player §6.2, GM6d2): a room's labels travel with the batch that leaves the room on stage, and a rendered
// value change re-sends them through the job.

const LABEL_HALL: Rect = [40, 40, 300, 80];
const LABEL_CODE: Rect = [40, 140, 300, 80];
const LABEL_DRAWER: Rect = [520, 320, 160, 60];
const LABEL_URN_L: Rect = [120, 620, 160, 60];
const LABEL_URN_R: Rect = [320, 620, 160, 60];
const LABEL_MIRROR: Rect = [220, 420, 200, 60];
const anchor = (k: string): AnchorKey => k as AnchorKey;
const MASK = VALUE_MASK.repeat(4);

/**
 * The visual world with labels: the hall's title and its per-player code on the bg, a brass code on the drawer (which
 * draws nothing until the desk is examined), a note on each urn; the den's own note on its mirror. `safe` is
 * per-player, so both codes mask until its value lands.
 */
function labelsWorld(): WorldPublic {
  const raw = {
    format: 1,
    items: {},
    docs: {},
    puzzles: { safe: perPlayerCode(null) },
    sections: {
      manor: {
        start: 'hall',
        bgm: null,
        rooms: {
          hall: {
            bg: 'hall',
            title: txt('Hall'),
            onEnter: [],
            hotspots: [
              exit('to_den', 'den'),
              exit('to_attic', 'attic'),
              look('switch'),
              look('desk'),
              look('shelf'),
              object('lamp', 'lamp', LAMP, { states: { lit: { prop: 'lamp_lit' } }, is: onceSeen('hall.switch', 'lit') }),
              object('vase', 'vase', VASE, { states: { gone: { prop: null } }, is: onceSeen('hall.desk', 'gone') }),
              object('drawer', null, DRAWER_AT, { states: { open: { prop: 'drawer_open' } }, is: onceSeen('hall.desk', 'open') }),
              object('bust', 'bust', BUST, { states: { gone: { prop: null } }, is: onceSeen('hall.shelf', 'gone') }),
              object('urn_l', 'urn', URN_L),
              object('urn_r', 'urn', URN_R),
            ],
            decor: [
              { id: 'shade', prop: 'shade', rect: SHADE, z: 2 },
              { id: 'rug', prop: 'rug', rect: RUG, z: -1 },
            ],
            labels: [
              { id: 'hall_title', on: 'bg', rect: LABEL_HALL, text: txt('Зал'), style: 'brass' },
              { id: 'hall_code', on: 'bg', rect: LABEL_CODE, text: txt('Код: $code(safe)'), style: 'ink' },
              { id: 'drawer_code', on: 'hall.drawer', rect: LABEL_DRAWER, text: txt('Ящик: $code(safe)'), style: 'brass' },
              { id: 'urn_note', on: 'hall.urn_l', rect: LABEL_URN_L, text: txt('Урна'), style: 'ink' },
              { id: 'urn_tag', on: 'hall.urn_r', rect: LABEL_URN_R, text: txt('Метка'), style: 'chalk' },
            ],
          },
          den: {
            bg: 'hall',
            title: txt('Den'),
            onEnter: [],
            hotspots: [
              exit('to_hall', 'hall'),
              object('mirror', 'mirror', MIRROR, { states: { cracked: { patch: 'crack', rect: CRACK } }, is: onceSeen('hall.desk', 'cracked') }),
            ],
            labels: [{ id: 'den_note', on: 'den.mirror', rect: LABEL_MIRROR, text: txt('Ден'), style: 'ink' }],
          },
          attic: { bg: 'attic', title: txt('Attic'), onEnter: [], hotspots: [exit('to_hall', 'hall')] },
        },
      },
    },
  };
  const r = decodeWorldSource(raw);
  if (!r.ok) {
    throw new Error('invariant: the labels fixture world decodes: ' + JSON.stringify(r.error));
  }
  // The runtime loads a DECODED public world (story/chapters.ts:138), which is where a per-player answer shape is computed.
  const pub = decodeWorldPublic({ ...toPublic(r.value), version: '9999999999999999' });
  if (!pub.ok) {
    throw new Error('invariant: the labels fixture world decodes as public: ' + JSON.stringify(pub.error));
  }
  return pub.value;
}

/**
 * The hall's labels as a batch carries them: `code` is what the room's per-player value renders, `drawer` says
 * whether the drawer's anchor is on stage.
 */
const HALL_TITLE: LabelPlacement = { id: 'hall_title', on: 'bg', rect: LABEL_HALL, text: 'Зал', masked: false, style: 'brass' };
const hallCode = (code: string, masked: boolean): LabelPlacement => ({ id: 'hall_code', on: 'bg', rect: LABEL_CODE, text: 'Код: ' + code, masked, style: 'ink' });
const hallLabels = (code: string, masked: boolean, drawer: boolean): LabelPlacement[] => {
  const out: LabelPlacement[] = [HALL_TITLE, hallCode(code, masked)];
  if (drawer) {
    out.push({ id: 'drawer_code', on: anchor('hall.drawer'), rect: LABEL_DRAWER, text: 'Ящик: ' + code, masked, style: 'brass' });
  }
  out.push(
    { id: 'urn_note', on: anchor('hall.urn_l'), rect: LABEL_URN_L, text: 'Урна', masked: false, style: 'ink' },
    { id: 'urn_tag', on: anchor('hall.urn_r'), rect: LABEL_URN_R, text: 'Метка', masked: false, style: 'chalk' },
  );
  return out;
};
/** What a batch carries at the hall's entry: the drawer draws nothing yet and the room's code is pending. */
const HALL_AT_ENTRY = hallLabels(MASK, true, false);
const DEN_NOTE: LabelPlacement = { id: 'den_note', on: anchor('den.mirror'), rect: LABEL_MIRROR, text: 'Ден', masked: false, style: 'ink' };
const hallCommand = (labels: readonly LabelPlacement[]): LabelsCommand => ({ kind: 'labels', room: 'hall' as RoomId, bg: 'hall' as BgId, labels });
/** A cut to another bg, and a cg over the stage, as the caller applies them. */
const cutTo = (bg: string): VisualCommand => ({ kind: 'bg', bg: bg as BgId, t: 'cut', ms: 0 });
const cgOf = (cg: string): VisualCommand => ({ kind: 'cg', cg: cg as CgId, t: 'fade', ms: 0 });
const denCommand = (): LabelsCommand => ({ kind: 'labels', room: 'den' as RoomId, bg: 'hall' as BgId, labels: [DEN_NOTE] });

const labelsOf = (batches: readonly VisualCommand[][]): LabelsCommand[] => batches.flat().filter((c): c is LabelsCommand => c.kind === 'labels');
/** The state commands of a batch: its props and its labels. */
const stateCommands = (batches: readonly VisualCommand[][]): VisualCommand[] => batches.flat().filter((c) => c.kind === 'props' || c.kind === 'labels');
const idsOf = (c: LabelsCommand | undefined): string[] => (c?.labels ?? []).map((l) => l.id);
/** The derived host the facade made its runtime with: a test applies a batch of its own through seam B. */
const derivedHost = (): YieldsHost => {
  const h = runtimeGate.host;
  if (h === null) {
    throw new Error('invariant: the facade made its runtime with a derived host');
  }
  return h;
};
/** The room batch of an explore yield that is held on its loads: started by `release()`. */
const enteringHeld = (r: Rig): Promise<void> => {
  const entering = r.yields.onYield({ kind: 'explore', section: MANOR });
  return entering;
};

test('yields: a room batch sends its labels after its props', async () => {
  const r = rig({ world: labelsWorld() });
  await inHall(r);
  const batch = r.batches.at(-1) ?? [];
  const kinds = batch.map((c) => c.kind);
  // The batch leaves the hall on stage, so the room's labels ride at its end - after the props they sit on.
  expect(kinds.filter((k) => k === 'labels')).toEqual(['labels']);
  expect(kinds.indexOf('labels')).toBe(kinds.lastIndexOf('props') + 1);
  expect(labelsOf([batch])).toEqual([hallCommand(HALL_AT_ENTRY)]);
  r.yields.dispose();
});

test("yields: a value change re-sends the room's labels", async () => {
  const r = rig({ world: labelsWorld() });
  r.yields.chapterEntered();
  await inHall(r);
  // K3: the room's code is pending, so its label masks (and the scene shimmers it); the style travels with it.
  expect(labelsOf(r.batches).at(-1)?.labels).toEqual(HALL_AT_ENTRY);
  const mark = r.batches.length;
  r.values.at(-1)?.answer(valuesOf({ safe: body(1) }));
  await settle();
  // The value landed: the job re-sends the room's labels alone, unmasked, with the digits.
  expect(labelsOf(r.batches.slice(mark))).toEqual([hallCommand(hallLabels('1847', false, false))]);
  r.yields.dispose();
});

test('yields: two labels on two placements of one image keep their anchors', async () => {
  const r = rig({ world: labelsWorld() });
  await inHall(r);
  // One image at two anchors is two placements, and a label on each keeps its own anchor.
  const urns = labelsOf(r.batches).flatMap((c) => c.labels).filter((l) => l.id.startsWith('urn_'));
  expect(urns.map((l) => [l.id, l.on])).toEqual([
    ['urn_note', 'hall.urn_l'],
    ['urn_tag', 'hall.urn_r'],
  ]);
  r.yields.dispose();
});

test('yields: the labels job applies exactly one labels-only batch to the host', async () => {
  const r = rig({ world: labelsWorld(), intents: 'serial' });
  r.yields.chapterEntered();
  await inHall(r);
  const mark = r.applied.length;
  r.values.at(-1)?.answer(valuesOf({ safe: body(1) }));
  await settle();
  // K1: one apply, one labels command for the room and nothing else; the route is `heldBy`, which always passes
  // `started`.
  expect(r.applied.slice(mark)).toEqual([{ visual: [hallCommand(hallLabels('1847', false, false))], audio: [], started: 'function' }]);
  r.yields.dispose();
});

test('yields: a value change during a cut-away sends no labels', async () => {
  const r = rig({ world: labelsWorld() });
  r.yields.chapterEntered();
  await inHall(r);
  await r.host.apply([cutTo('study_cu_a')], []);
  let mark = r.batches.length;
  r.values.at(-1)?.answer(valuesOf({ safe: body(1) }));
  await settle();
  // The stage shows a close-up, not the room: nothing of the room's labels goes out.
  expect(labelsOf(r.batches.slice(mark))).toEqual([]);
  await r.host.apply([cutTo('hall')], []);
  mark = r.batches.length;
  r.yields.activated();
  r.values.at(-1)?.answer(valuesOf({ safe: body(2, { value: [2, 0, 2, 4] }) }));
  await settle();
  // Back on the room's bg: one labels-only batch, carrying what the stage still anchors (the cut-away took the
  // props, so only the two labels on the bg travel).
  expect(labelsOf(r.batches.slice(mark))).toEqual([hallCommand([HALL_TITLE, hallCode('2024', false)])]);
  r.yields.dispose();
});

test('yields: a value change under a CG over the room updates its labels', async () => {
  const r = rig({ world: labelsWorld() });
  r.yields.chapterEntered();
  await inHall(r);
  await r.host.apply([cgOf('letter')], []);
  expect(r.stage()).toMatchObject({ bg: 'hall', cg: 'letter' });
  const mark = r.batches.length;
  r.values.at(-1)?.answer(valuesOf({ safe: body(1) }));
  await settle();
  // A cg over the room does not hide the room: its labels still update.
  expect(labelsOf(r.batches.slice(mark))).toEqual([hallCommand(hallLabels('1847', false, false))]);
  r.yields.dispose();
});

test("yields: a value that lands while a room batch loads reaches the room's labels after it", async () => {
  const r = rig({ world: labelsWorld(), holdLoads: true, intents: 'serial' });
  r.yields.chapterEntered();
  const entering = enteringHeld(r);
  await settle();
  // The room batch is in flight on its loads; the value lands and its job waits behind it.
  expect(r.applied.length).toBe(0);
  r.values.at(-1)?.answer(valuesOf({ safe: body(1) }));
  await settle();
  expect(r.applied.length).toBe(0);
  r.release();
  await entering;
  await settle();
  expect(r.applied.map((a) => a.visual.map((c) => c.kind).join(','))).toEqual(['bg,props,labels', 'labels']);
  r.yields.dispose();
});

test('yields: a value that lands while a batch for the room on stage loads is not undone by it', async () => {
  const r = rig({ world: labelsWorld(), holdLoads: true, intents: 'serial' });
  r.yields.chapterEntered();
  const entering = enteringHeld(r);
  await settle();
  r.release();
  await entering;
  await settle();
  // The desk's state batch (the drawer opens) is in flight; the value lands while it loads.
  r.yields.layer.ontap(key('hall.desk'));
  await settle();
  const mark = r.applied.length;
  r.values.at(-1)?.answer(valuesOf({ safe: body(1) }));
  await settle();
  expect(r.applied.length - mark).toBe(0);
  r.release();
  await settle();
  // The state batch's own labels carry the old mask; the job's, after it, the digits - the newest stays on the art.
  const sent = labelsOf(r.applied.slice(mark).map((a) => [...a.visual]));
  expect(sent.map((c) => c.labels.find((l) => l.id === 'hall_code')?.text)).toEqual(['Код: ' + MASK, 'Код: 1847']);
  r.yields.dispose();
});

test('yields: two values that land during one load leave the newest on the art', async () => {
  const r = rig({ world: labelsWorld(), holdLoads: true, intents: 'serial' });
  r.yields.chapterEntered();
  const entering = enteringHeld(r);
  await settle();
  r.values.at(-1)?.answer(valuesOf({ safe: body(1) }));
  await settle();
  r.yields.activated();
  r.values.at(-1)?.answer(valuesOf({ safe: body(2, { value: [2, 0, 2, 4] }) }));
  await settle();
  r.release();
  await entering;
  await settle();
  // One job for both changes, rendered when it runs: the newest value is the one that reaches the art.
  expect(r.applied.slice(1).map((a) => a.visual.map((c) => c.kind).join(','))).toEqual(['labels']);
  expect(labelsOf(r.applied.slice(1).map((a) => [...a.visual]))).toEqual([hallCommand(hallLabels('2024', false, false))]);
  r.yields.dispose();
});

test("yields: a value that lands while a story cut back to the room loads reaches its labels after it", async () => {
  const r = rig({ world: labelsWorld(), holdLoads: true, intents: 'serial' });
  r.yields.chapterEntered();
  const entering = enteringHeld(r);
  await settle();
  r.release();
  await entering;
  await settle();
  // A story cut back to the room: its props come from `roomFor`, so the room's labels ride with them (seam A).
  const cut = withRoomProps([cutTo('hall')], (bg) => r.yields.roomFor(bg));
  const mark = r.applied.length;
  const applying = r.host.apply(cut, []);
  await settle();
  r.values.at(-1)?.answer(valuesOf({ safe: body(1) }));
  await settle();
  expect(r.applied.length - mark).toBe(0);
  r.release();
  await applying;
  await settle();
  const sent = labelsOf(r.applied.slice(mark).map((a) => [...a.visual]));
  expect(sent.map((c) => c.labels.map((l) => l.id))).toEqual([
    ['hall_title', 'hall_code', 'drawer_code', 'urn_note', 'urn_tag'],
    ['hall_title', 'hall_code', 'urn_note', 'urn_tag'],
  ]);
  expect(sent.at(-1)?.labels.find((l) => l.id === 'hall_code')?.text).toBe('Код: 1847');
  r.yields.dispose();
});

test('yields: a labels job queued before dispose applies nothing', async () => {
  const r = rig({ world: labelsWorld(), holdLoads: true, intents: 'serial' });
  r.yields.chapterEntered();
  const entering = enteringHeld(r);
  void entering.catch(() => undefined);
  await settle();
  r.values.at(-1)?.answer(valuesOf({ safe: body(1) }));
  await settle();
  r.yields.dispose();
  r.release();
  await settle();
  // The job was queued behind the batch in flight and the session ended before it ran: it applies nothing.
  expect(r.applied.filter((a) => a.visual.length === 1 && a.visual[0]?.kind === 'labels')).toEqual([]);
});

test('yields: a label on a drawer is sent only while the drawer prop is on stage', async () => {
  const r = rig({ world: labelsWorld() });
  await inHall(r);
  // The drawer draws nothing at the room's entry: its label is not sent.
  expect(idsOf(labelsOf(r.batches).at(-1))).toEqual(['hall_title', 'hall_code', 'urn_note', 'urn_tag']);
  const mark = r.batches.length;
  r.yields.layer.ontap(key('hall.desk'));
  await settle();
  // The desk opens the drawer: the anchor is on stage, so the label travels with the state batch.
  expect(idsOf(labelsOf(r.batches.slice(mark)).at(-1))).toEqual(['hall_title', 'hall_code', 'drawer_code', 'urn_note', 'urn_tag']);
  r.yields.dispose();
});

test("yields: a props-less runtime batch keeps the room's anchored labels", async () => {
  const r = rig({ world: labelsWorld() });
  await inHall(r);
  r.yields.layer.ontap(key('hall.desk'));
  await settle();
  // The stage shows the room and its drawer; a batch that adds no image (the runtime's "the stage already shows the
  // room" branch) still carries the room's labels: the anchors are read from the stage as well as from the batch.
  const mark = r.applied.length;
  await derivedHost().apply([], []);
  expect(labelsOf(r.applied.slice(mark).map((a) => [...a.visual]))).toEqual([hallCommand(hallLabels(MASK, true, true))]);
  r.yields.dispose();
});

test('yields: seam B sends no labels for a batch that leaves another bg on stage', async () => {
  const r = rig({ world: labelsWorld() });
  await inHall(r);
  const mark = r.applied.length;
  await derivedHost().apply([cutTo('study_cu_a')], []);
  // No room of the section has that bg: the executor would ignore the command, so none is sent.
  expect(labelsOf(r.applied.slice(mark).map((a) => [...a.visual]))).toEqual([]);
  r.yields.dispose();
});

test('yields: seam B refuses a second labels command for one room', async () => {
  const r = rig({ world: labelsWorld() });
  await inHall(r);
  const mark = r.applied.length;
  const own = hallCommand(HALL_AT_ENTRY);
  await derivedHost().apply([own], []);
  // The batch already carries the hall's labels: seam B adds none, so the model and the textures never disagree.
  expect(r.applied.slice(mark).map((a) => a.visual)).toEqual([[own]]);
  r.yields.dispose();
});

