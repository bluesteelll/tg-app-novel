// The yields' facade (PUZZLES-PLAN F6, F7, F9, F10, X8, X12, X13, X14 and "Modules"; the L15 cut D4, D13, D18, D20,
// K47-K54; lever Y): GameSession's half that runs what a `yield` step hands over, one per session. This file holds
// the types, the constants, the lazy families' loaders and the one batch hold (`heldBy`); the body that runs a
// yield - the world state, the room batches, the puzzle sessions, the session's cue bus and the one `runner.enter`
// (the `runner-enter` arch rule) - lives in `yield-runtime.ts` and is requested by `import()` at the first `ahead`,
// `onYield`, `lineShown` or `restore(at !== null)`, never at session creation, so its bytes stay out of the engine
// closure until a yield needs them. Until that chunk lands `createYields` answers from a world mirror and queues what
// it must replay, in order; a chunk that fails is never cached, so the next trigger imports again.
import type { Component } from 'svelte';

import type { Endpoints } from '../api/endpoints.ts';
import type { Clock } from '../api/http.ts';
import type { AudioCommand } from '../audio/manager.ts';
import type { CueBus } from '../cues/bus.ts';
import type { Cue, CueEvent } from '../cues/types.ts';
import type { createExploreController } from '../explore/controller.ts';
import { EMPTY_WORLD_STATE } from '../explore/state.ts';
import type { WorldState } from '../explore/state.ts';
import type { Box } from '../geom/cover.ts';
import { t } from '../i18n/index.ts';
import { vt } from '../i18n/values.ts';
import { loadPuzzleUi } from '../puzzles/registry.ts';
import type { ChunkError } from '../puzzles/registry.ts';
import type { PuzzleTypes } from '../puzzles/rules/index.ts';
import type { HintPort } from '../puzzles/session.ts';
import type { SceneController } from '../scene/controller.ts';
import type { LabelPlacement, LabelsCommand, VisualCommand } from '../scene/executor.ts';
import type { StatsReporter } from '../stats/reporter.ts';
import type { LoadedChapter, Result } from '../story/catalog.ts';
import type { RunnerError, StoryRunner } from '../story/runner.ts';
import type { BgId, ChapterId, PropPlacement, PuzzleLocalId, SectionId, StagingSnapshot, YieldCommand } from '../story/staging.ts';
import type { TelegramClient } from '../telegram/index.ts';
import type { ExploreLayerActions, ExploreLayerProps, ExploreViewStore } from '../ui/explore-view.svelte.ts';
import type { PuzzleHostCallbacks, PuzzleHostProps, PuzzleView } from '../ui/puzzle-view.svelte.ts';
import type { Screens, ScreensView } from '../ui/screens.ts';
import type { CueStageProps, ViewModel } from '../ui/state.svelte.ts';
import type { RoomId, WorldPublic, WorldText } from '../world/types.ts';
import type { ShownText } from '../world/values.ts';
import type { ValuesChange } from './values.ts';
import { createHeldOf, createValues } from './values.ts';

/** X12: the door fade of a room batch. */
export const ROOM_FADE_MS = 400;
/** Engine plan §6.3 "Transition": a zoom into or out of a view crossfades the bg (reconcile r1 I-5). */
export const VIEW_FADE_MS = 400;
/** B-001 / X11 / §6.4: a state batch (a taken prop leaving included) crossfades the props over this long; the bg stays. */
export const TAKE_FADE_MS = 300;
/** The close-up's fade in and out (a puzzle with a `closeup`). */
export const CLOSEUP_FADE_MS = 300;
/** PZ F9: a `dirty` effect autosaves after this quiet time; a newer one restarts it. */
export const DIRTY_DEBOUNCE_MS = 2000;
/** Engine plan §7.5 "Demonstration" (owner Q15h): one step of a device's demonstration, then the next after this long. */
export const DEMO_STEP_MS = 600;
/** The pause after a wrong press before the demonstration plays again (Q15h). */
export const DEMO_PAUSE_MS = 800;

/** The explore-ui chunk: the controller's factory and the layer component (one family, X14). */
export type ExploreChunk = { create: typeof createExploreController; layer: Component<ExploreLayerProps> };

/** The lazy families' loaders; a failed `import()` is an error value, and a later call imports again. */
export type LazyChunks = {
  explore(): Promise<Result<ExploreChunk, ChunkError>>;
  puzzleHost(): Promise<Result<Component<PuzzleHostProps>, ChunkError>>;
  puzzleUi: typeof loadPuzzleUi;
  /** The cue stage (engine plan §8.1): optional, so a host without it loads none and gets no slot. */
  cueStage?(): Promise<Result<Component<CueStageProps>, ChunkError>>;
};

const chunkError = (e: unknown): { ok: false; error: ChunkError } => ({
  ok: false,
  error: { kind: 'chunk', detail: e instanceof Error ? e.message || e.name : String(e) },
});

/** Every `import()` of the lazy families (X14): each literal is its own dynamic chunk, never in a static closure. */
export const LAZY_CHUNKS: LazyChunks = {
  explore: async () => {
    try {
      const [c, v] = await Promise.all([import('../explore/controller.ts'), import('../ui/explore/ExploreView.svelte')]);
      return { ok: true, value: { create: c.createExploreController, layer: v.default } };
    } catch (e) {
      return chunkError(e);
    }
  },
  puzzleHost: async () => {
    try {
      return { ok: true, value: (await import('../ui/puzzles/PuzzleHost.svelte')).default };
    } catch (e) {
      return chunkError(e);
    }
  },
  puzzleUi: loadPuzzleUi,
  cueStage: async () => {
    try {
      return { ok: true, value: (await import('../cues/stage/index.ts')).CueStage };
    } catch (e) {
      return chunkError(e);
    }
  },
};

/** A frame on screen in App's frame layer (the opaque frame overlay); `id` is `PuzzleFrameView.id` (engine plan §8.6). */
export type ShownFrame = { readonly id: number };

/** What GameSession gives its yields: the views, the ports, and its own steps. */
export type YieldsHost = {
  vm: ViewModel;
  screens: Screens;
  tg: Pick<TelegramClient, 'haptic'>;
  api: Pick<Endpoints, 'getPuzzle' | 'postAttempt' | 'getValues' | 'restartPuzzle'>;
  scene: Pick<SceneController, 'preload' | 'releasePreload' | 'snapshot' | 'stats'>;
  explore: ExploreViewStore;
  puzzle: PuzzleView;
  reporter: Pick<StatsReporter, 'record'>;
  clock: Clock;
  chunks: LazyChunks;
  /** The hint port a new puzzle session takes (META-PLAN M21: the wallet's), or null; none given is null. */
  hints?: () => HintPort | null;
  /** The puzzle type registry a session takes; `PUZZLE_TYPES` when absent: a test passes a fixture type beside them. */
  puzzleTypes?: PuzzleTypes;
  /** The Stage element the scene mounted into (X10: the controller's box); null before the first mount. */
  stageHost(): HTMLElement | null;
  chapter(): LoadedChapter | null;
  runner(): Pick<StoryRunner, 'enter'> | null;
  /** A world line in the UI language (the chapter's tables). */
  text(w: WorldText): string;
  /**
   * A batch the yields built (a room, a close-up) through `ensure`, the scene and the audio; resolves at its end.
   * `started` runs once when the batch starts, after its loads and before its audio, an empty batch included: where a
   * cue that goes with the batch's transition is emitted (engine plan GM3w). A batch whose session ended during its
   * loads never starts, so its `started` never runs.
   */
  apply(visual: readonly VisualCommand[], audio: readonly AudioCommand[], started?: () => void): Promise<void>;
  bgm(): StagingSnapshot['bgm'];
  /** After `runner.enter`: the story's next step, shown (and its own yield, if it stops at one). */
  continueStory(): Promise<void>;
  storyError(e: RunnerError): void;
  autosave(): void;
  /** The error notice; its action returns to the game root and runs `retry`. */
  notice(retry: () => Promise<void>): void;
  /** A player intent (D7): while a batch is in flight it completes the transition instead of running. */
  tap(fn: () => Promise<void>): Promise<void>;
  /** An intent that must run: after the batch in flight. */
  queue(fn: () => Promise<void>): Promise<void>;
  /** The scene role's seam (engine plan §8.6, design-shots I-4): called once, with the session's bus subscription. */
  sceneCues?: (subscribe: CueBus['subscribe']) => void;
  /**
   * The frame on screen changed (engine plan §8.6): `f` once the frame has appeared (`appear`, after the write that
   * shows it), `null` at the step that takes a shown frame off screen (its clear, an X8 Back's `hideFrame`, a drop by
   * another open, `restore`, a chapter change or `dispose`). Never two equal values in a row; a frame that never
   * appeared reports nothing; only a frame that covers the stage (`coversStage`) reports. Void: no host wait.
   */
  frameShown?: (f: ShownFrame | null) => void;
};

/** The optional members of `YieldsHost`: a caller's host may not hold one yet, so a derived host forwards them by name. */
type OptionalHostKey = { [K in keyof YieldsHost]-?: undefined extends YieldsHost[K] ? K : never }[keyof YieldsHost];

export interface Yields {
  /** A yield step's pictures are loaded and its transition starts; `onYield` follows once the step is on screen. */
  ahead(y: YieldCommand): void;
  /** A `yield` step is on screen, after its batch and its autosave. */
  onYield(y: YieldCommand): Promise<void>;
  /** D13: the chapter's first line is shown: the lazy chunks its world needs are prefetched (not awaited). */
  lineShown(): void;
  /** The world a save body carries now. */
  world(): WorldState;
  /**
   * Engine plan §8.7: the state commands of the room of the current section that `bg` shows, built as its room batch
   * builds them: the current room when its bg is `bg`, else the first such room in declaration order. Null when no room
   * of the section has that bg, when no section is open, or before the explore chunk's controller exists (Q5).
   */
  roomFor(bg: BgId): readonly VisualCommand[] | null;
  /**
   * A resume's world; a non-null `reset` is a section that restarted (X9: the area-reset toast). `at` is the yield
   * of the resumed step, if it is one. The rooms leave the screen with the step they belonged to: the layer, its
   * panels and the root-back. An explore yield re-enters them with this controller; any other step drops the
   * controller with its `room:*` holders, and a later explore yield makes a new one.
   */
  restore(world: WorldState, reset: SectionId | null, at: YieldCommand | null): void;
  /** The chapter's per-player values: a new generation of the store, fetched (per-player §5.2). */
  chapterEntered(): void;
  /**
   * A paywall took the chapter off screen: it installs the empty world the paywall's `restore(EMPTY_WORLD_STATE, null,
   * null)` used to install - no rooms, no panel, no inventory or lock overlay, no root-back - and the store holds no
   * chapter, so nothing of the chapter left is restarted against that empty world.
   */
  chapterLeft(): void;
  /** `activated`: a background refetch that keeps every shown code. */
  activated(): void;
  /** The one wrapper every value surface renders through (per-player §5.2). */
  render(text: string, origin: ChapterId | null): ShownText;
  /** The store's own change signal (per-player §5.2): the puzzles whose rendered value changed, for the views holding one. */
  onValuesChange(cb: (c: ValuesChange) => void): () => void;
  /** The puzzle yields' open session runs, or null: the store's `playing` dep, answered before the chunk lands too. */
  playing(): PuzzleLocalId | null;
  /** PZ F10: the puzzle session, then the controller; the chapter starts with `start`, the world its start items hold. */
  chapterChanged(start: WorldState): void;
  /** D4: the game root is set again (`setRoot` cleared the root-back): it returns from the cached path state. */
  rootShown(): void;
  /** The screens stack changed: the panels and an exploration puzzle follow its overlays (Back closes them). */
  screensChanged(v: ScreensView): void;
  /** K49: the views again in the UI language. */
  relabel(): void;
  /** Exit order step 1 (SP "Module API"): the open puzzle session, aborting an attempt in flight. */
  disposePuzzle(): void;
  /** The session ends: the puzzle session, the controller, the timers. */
  dispose(): void;
  presence(): { explore: boolean; puzzle: boolean };
  readonly layer: ExploreLayerActions;
  readonly host: PuzzleHostCallbacks;
}

/**
 * What the runtime chunk answers: every `Yields` member the facade delegates to it. The per-player values store lives in
 * the facade (decision A), so the four members that only drive it and `render` - which must answer before the chunk
 * lands - are not the runtime's.
 */
export type RuntimeYields = Omit<Yields, 'chapterEntered' | 'chapterLeft' | 'activated' | 'render' | 'onValuesChange'>;

/** The chapter a rendered text belongs to (per-player §5.2): null for the current chapter's own text. */
export type RenderOrigin = ChapterId | null;

/** A cue as the yields emit it: no pointer, no visual diff, no element (no control cue is theirs). */
export const cueEvent = (cue: Cue, box: Box | null): CueEvent => ({ cue, box, point: null, diff: [], el: null });

/** A wait of the views (engine plan §8.1 point 11): the room batch's hold, `panel: null`. */
export const waitCue = (name: 'waiting' | 'waited', box: Box | null): CueEvent => cueEvent({ kind: 'ui-state', name, panel: null, item: null }, box);

/** Where a batch's load hold plays (its `via` box; null: the stage centre) and what plays when the batch starts. */
export type HeldAt = { readonly box: Box | null; readonly atStart?: () => void };

/**
 * The one site that applies a visual batch for the views (engine plan §8.1 "The frame's flags and its ends"):
 * `ui-state:waiting` before `h.apply`, and from that apply's `started` (called once per apply, an empty batch included)
 * `waited`, then `at.atStart` (a room batch's move cue and its entry's cues). `'no-load'` (a batch that adds no image)
 * holds nothing while no texture is stale and no revive runs; otherwise `ensure` may wait, so it holds at the centre.
 * A batch whose session ended never starts: the bus is gone with it.
 */
export function heldBy(
  h: Pick<YieldsHost, 'apply' | 'scene'>,
  emit: (e: CueEvent) => void,
): (visual: readonly VisualCommand[], audio: readonly AudioCommand[], at: HeldAt | 'no-load') => Promise<void> {
  // `at` names `HeldAt` on the declaration with a body: the request walk binds the batch site by it.
  return (visual, audio, at: HeldAt | 'no-load') => {
    const hold: HeldAt | null = at !== 'no-load' ? at : h.scene.stats().stale === 0 && !h.scene.stats().reviving ? null : { box: null };
    if (hold !== null) {
      emit(waitCue('waiting', hold.box));
    }
    return h.apply(visual, audio, () => {
      if (hold !== null) {
        emit(waitCue('waited', hold.box));
        hold.atStart?.();
      }
    });
  };
}

export function createYields(h: YieldsHost): Yields {
  const { vm, screens, explore } = h;
  /** The world `world()` answers with until the runtime owns it, and the seed the runtime is made with. */
  let mirror: WorldState = EMPTY_WORLD_STATE;
  /** The runtime, once its chunk has landed and the queue has drained. */
  let runtime: RuntimeYields | null = null;
  /** The chunk request in flight; a rejection is never cached, so the next trigger imports again. */
  let loading: Promise<void> | null = null;
  /** What was called before the runtime existed, replayed in order when it lands. */
  let queue: Array<(r: RuntimeYields) => void> = [];
  let dead = false;
  /** The world the facade answers with: the runtime's once its chunk has landed, the mirror until then. */
  const world = (): WorldState => runtime?.world() ?? mirror;

  // The per-player values store (per-player §5.2): one per session, owned here; `left` is a paywall's chapter off screen.
  let left = false;
  const heldOf = createHeldOf();
  const values = createValues({
    api: h.api,
    world,
    playing: () => runtime?.playing() ?? null,
    chapter: () => {
      const ch = h.chapter();
      return left || ch === null ? null : heldOf(ch);
    },
    clock: h.clock,
  });
  /** The `values_failed` prompt is up (level-triggered); `disposed` makes every later `syncPrompt` a no-op. */
  let promptUp = false;
  let disposed = false;
  const syncPrompt = (): void => {
    if (disposed) {
      return;
    }
    const failing = values.failing();
    if (failing === promptUp) {
      return;
    }
    promptUp = failing;
    if (!failing) {
      vm.dismissToast('values_failed');
      return;
    }
    vm.showToast({
      kind: 'prompt',
      key: 'values_failed',
      message: vt(vm.lang, 'values.failed'),
      actions: [
        {
          label: vt(vm.lang, 'values.retry'),
          run: () => {
            vm.dismissToast('values_failed');
            values.retry();
          },
        },
      ],
    });
  };
  // The frame half of a store change is the runtime's: it registers its own listener when its chunk lands.
  values.onChange(() => {
    syncPrompt();
  });
  /**
   * The views again in the UI language, and after a store change (K49; GM6c4 C1): the runtime's, so none before it.
   * The world surfaces' half of a store change is this: an open document and the inventory re-render through the
   * controller's own `relabel()`, the one writer of those views. The store's teardown clears its listeners
   * (`values.dispose()`), so this second registration needs no unsubscribe of its own.
   */
  const relabelViews = (): void => {
    runtime?.relabel(); // no controller to relabel before the runtime, and a replay could relabel a later one
  };
  values.onChange(() => {
    relabelViews();
  });
  /**
   * The one wrapper every value surface renders through (per-player §5.2): the store's render, and the Retry prompt's
   * scheduling when a text of the current chapter names a placeholder over a failing state. A microtask, never a call:
   * a view may render while Svelte evaluates a `$derived`, where a state write is refused.
   */
  let promptScheduled = false;
  const render = (text: string, origin: RenderOrigin): ShownText => {
    const out = values.render(text, origin);
    const now = left ? null : (h.chapter()?.id ?? null);
    if ((origin === null || origin === now) && out.puzzles.length > 0 && values.failing() !== promptUp && !promptScheduled) {
      promptScheduled = true;
      queueMicrotask(() => {
        promptScheduled = false;
        syncPrompt();
      });
    }
    return out;
  };

  // The room's labels (GM6d2, per-player §6.2): the scene draws them, so every batch that leaves a labelled room on
  // stage carries that room's set, and a rendered value change re-sends it.

  /**
   * The room of the current section whose bg is `bg`: the current room when its bg is `bg`, else the first such room
   * in declaration order - the runtime's own rule (`yield-runtime.ts` `roomFor`), over the world's own sections so no
   * room index is imported into the engine closure.
   */
  const roomOnBg = (w: WorldPublic | null, bg: BgId): RoomId | null => {
    const at = world();
    const rooms = w === null || at.section === null ? null : (w.sections[at.section]?.rooms ?? null);
    if (rooms === null) {
      return null;
    }
    const ids = Object.keys(rooms).filter((id) => rooms[id as RoomId]?.bg === bg);
    const room = ids.find((id) => id === at.room) ?? ids[0];
    return room === undefined ? null : (room as RoomId);
  };

  /**
   * The room's labels as the scene draws them: the line in the UI language through the facade's own `render`, so a
   * pending per-player value masks and shimmers (`masked`) and a `still` one does not.
   */
  const placementsOf = (room: RoomId): readonly LabelPlacement[] => {
    const w = h.chapter()?.world ?? null;
    const sources = w === null ? [] : (w.mods.labels.rooms[room] ?? []);
    return sources.map((s) => {
      const out = render(h.text(s.text), null);
      return {
        id: s.id,
        on: s.on,
        rect: s.rect,
        text: out.text,
        masked: out.runs?.some((r) => r.kind === 'value' && r.state === 'pending') === true,
        style: s.style,
      };
    });
  };

  /** A label on the bg always travels; one on an anchor only while that anchor is on stage. */
  const anchored = (labels: readonly LabelPlacement[], props: readonly PropPlacement[]): readonly LabelPlacement[] => {
    const at = new Set<string>(props.flatMap((p) => (p.at === undefined ? [] : [p.at])));
    return labels.filter((l) => l.on === 'bg' || at.has(l.on));
  };

  /**
   * The labels command a runtime batch carries (seam B): none for a batch that cuts away (a cg), none when no room of
   * the section has the bg the batch leaves on stage, none when the batch already carries that room's labels, none
   * when the room has no label the batch's props - with the stage's - anchor.
   */
  const labelsFor = (visual: readonly VisualCommand[]): LabelsCommand | null => {
    if (visual.some((c) => c.kind === 'cg' && c.cg !== null)) {
      return null;
    }
    const cut = visual.findLast((c): c is Extract<VisualCommand, { kind: 'bg' | 'scene' }> => c.kind === 'bg' || c.kind === 'scene');
    const bg = cut !== undefined ? cut.bg : h.scene.snapshot().bg;
    const room = bg === null ? null : roomOnBg(h.chapter()?.world ?? null, bg);
    if (bg === null || room === null || visual.some((c) => c.kind === 'labels' && c.room === room)) {
      return null;
    }
    const props = [...visual.flatMap((c) => (c.kind === 'props' ? c.props : [])), ...h.scene.snapshot().props];
    const labels = anchored(placementsOf(room), props);
    return labels.length === 0 ? null : { kind: 'labels', room, bg, labels };
  };

  /**
   * The rooms whose labels a rendered value change made stale; one job, queued behind the batch in flight, re-sends
   * them - rendered when it runs, so the newest value is the one that reaches the art.
   */
  const labelsDue = new Set<RoomId>();
  let labelsQueued = false;
  const runLabels = async (): Promise<void> => {
    labelsQueued = false;
    if (dead) {
      return;
    }
    const due = [...labelsDue];
    labelsDue.clear();
    const w = h.chapter()?.world ?? null;
    const at = world();
    const rooms = w === null || at.section === null ? null : (w.sections[at.section]?.rooms ?? null);
    for (const room of due) {
      const bg = rooms?.[room]?.bg ?? null;
      const stage = h.scene.snapshot();
      if (bg === null || stage.bg !== bg) {
        continue; // a cut-away, or another room on the stage: this room's labels are not on screen
      }
      const labels = anchored(placementsOf(room), stage.props);
      if (labels.length > 0) {
        await heldBy(h, () => {})([{ kind: 'labels', room, bg, labels }], [], { box: null });
      }
    }
  };
  values.onChange((c) => {
    const room = world().room;
    if (c.shown.length === 0 || room === null) {
      return;
    }
    labelsDue.add(room);
    if (!labelsQueued) {
      labelsQueued = true;
      void h.queue(runLabels);
    }
  });

  /**
   * The explore chunk the runtime gets (GM6c4 C1): its `create` injects the facade's `render` as the controller's
   * `shownText`, so a document paragraph and an item description show per-player values and a value change
   * re-renders them. `shownText` is optional, so the wrapped factory is type-identical to the one it wraps, and the
   * module-level `LAZY_CHUNKS` is never touched.
   */
  const wrap = (create: ExploreChunk['create']): ExploreChunk['create'] => (deps) =>
    create({ ...deps, shownText: (t) => render(deps.text(t), null) });
  const wrappedExplore: LazyChunks['explore'] = async () => {
    const chunk = await h.chunks.explore();
    return chunk.ok ? { ok: true, value: { ...chunk.value, create: wrap(chunk.value.create) } } : chunk;
  };
  /**
   * The host the runtime is made with (GM6c4 C1): the caller's own, every member read through to it at call time - a
   * caller replaces members once the session exists (`apply`, `tap`, `queue`, `stageHost`) and adds `frameShown` when
   * its frame layer mounts - so only `chunks.explore` is the wrapped loader. Every read is a named one: a copy would
   * freeze those members, and a `Proxy`, a prototype chain or a computed key would reach a port or the batch member
   * where the request walk cannot see it (`requests.test.ts`). `Record<OptionalHostKey, unknown>` makes an optional
   * member without a getter here a type error.
   */
  const derived: YieldsHost & Record<OptionalHostKey, unknown> = {
    get vm() {
      return h.vm;
    },
    get screens() {
      return h.screens;
    },
    get tg() {
      return h.tg;
    },
    get api() {
      return h.api;
    },
    get scene() {
      return h.scene;
    },
    get explore() {
      return h.explore;
    },
    get puzzle() {
      return h.puzzle;
    },
    get reporter() {
      return h.reporter;
    },
    get clock() {
      return h.clock;
    },
    get chunks() {
      return { ...h.chunks, explore: wrappedExplore };
    },
    get hints() {
      return h.hints;
    },
    get puzzleTypes() {
      return h.puzzleTypes;
    },
    get stageHost() {
      return h.stageHost;
    },
    get chapter() {
      return h.chapter;
    },
    get runner() {
      return h.runner;
    },
    get text() {
      return h.text;
    },
    // The batch member stays behind its one site: `heldBy`'s `held` reads the caller's own at call time, and the hold
    // here is a cue pair nobody hears, with `started` run from `h.apply`'s own `started`.
    apply: (visual, audio, started) => {
      // Seam B (GM6d2): a runtime batch that leaves a labelled room on stage carries that room's labels.
      const labels = labelsFor(visual);
      return heldBy(h, () => {})(labels === null ? visual : [...visual, labels], audio, { box: null, atStart: started });
    },
    get bgm() {
      return h.bgm;
    },
    get continueStory() {
      return h.continueStory;
    },
    get storyError() {
      return h.storyError;
    },
    get autosave() {
      return h.autosave;
    },
    get notice() {
      return h.notice;
    },
    get tap() {
      return h.tap;
    },
    get queue() {
      return h.queue;
    },
    get sceneCues() {
      return h.sceneCues;
    },
    get frameShown() {
      return h.frameShown;
    },
  };

  const loadRuntime = (): Promise<void> =>
    import('./yield-runtime.ts').then((m) => {
      const r = m.createYieldRuntime(derived, mirror, values);
      if (dead) {
        r.dispose(); // the session ended while the chunk was in flight: nothing of it survives
        return;
      }
      runtime = r;
      const calls = queue;
      queue = [];
      for (const call of calls) {
        call(r);
      }
    });

  /** One of the four triggers: request the chunk, once; a failure leaves the next trigger free to import again. */
  const request = (): void => {
    if (runtime !== null || dead || loading !== null) {
      return;
    }
    loading = loadRuntime().catch((e: unknown) => {
      loading = null;
      throw e;
    });
    void loading.catch(() => undefined); // a trigger has no caller to await: the failure surfaces at the yield
  };

  /** Runs `run` on the runtime, or queues it until the chunk has landed; a dead session drops it. */
  const call = (run: (r: RuntimeYields) => void): void => {
    if (runtime !== null) {
      run(runtime);
    } else if (!dead) {
      queue.push(run);
    }
  };

  /** The host writes `disposeController()` makes at once, which the facade makes before a runtime can exist. */
  const dropRooms = (): void => {
    explore.layer = null;
    explore.panel = null;
    explore.selected = null;
    explore.inView = false;
  };

  const onYield = async (y: YieldCommand): Promise<void> => {
    if (dead) {
      return;
    }
    request();
    if (loading !== null) {
      try {
        await loading;
      } catch (e) {
        console.error('yields: the yield-runtime chunk did not load', e);
        h.notice(() => onYield(y)); // D13: Retry imports again; the yield stays where it is
        return;
      }
    }
    if (dead || runtime === null) {
      return;
    }
    return runtime.onYield(y);
  };

  const layer: ExploreLayerActions = {
    ontap: (key) => call((r) => r.layer.ontap(key)),
    oninventory: () => call((r) => r.layer.oninventory()),
    onreveal: () => call((r) => r.layer.onreveal()),
    onread: (doc) => call((r) => r.layer.onread(doc)),
    oninsert: (key, item) => call((r) => r.layer.oninsert(key, item)),
    onclose: () => call((r) => r.layer.onclose()),
    onselect: (item) => call((r) => r.layer.onselect(item)),
    ondeselect: () => call((r) => r.layer.ondeselect()),
    onuse: (item, target) => call((r) => r.layer.onuse(item, target)),
    oncombine: (a, b) => call((r) => r.layer.oncombine(a, b)),
    onleaveview: () => call((r) => r.layer.onleaveview()),
  };

  const host: PuzzleHostCallbacks = {
    item: (id) => {
      if (runtime !== null) {
        return runtime.host.item(id);
      }
      const w = h.chapter()?.world ?? null;
      const item = w !== null && Object.hasOwn(w.items, id) ? w.items[id] : undefined;
      return item === undefined ? null : { name: h.text(item.name), glyph: item.glyph };
    },
    onchange: (a) => runtime?.host.onchange(a),
    ontry: () => runtime?.host.ontry(),
    ongiveup: () => runtime?.host.ongiveup(),
    onhint: () => runtime?.host.onhint(),
    onretry: () => runtime?.host.onretry(),
    onusehint: (tier) => runtime?.host.onusehint(tier),
    ongetmore: () => runtime?.host.ongetmore(),
    oncue: (e) => runtime?.host.oncue?.(e),
    onreach: (c) => runtime?.host.onreach?.(c),
    onwork: (work, wrong) => runtime?.host.onwork?.(work, wrong),
    oncommit: () => runtime?.host.oncommit?.(),
    ondemo: () => runtime?.host.ondemo?.(),
    onblocked: (part) => runtime?.host.onblocked?.(part),
  };

  return {
    // The step's pictures are loaded: the yield's chunks download while its transition runs (§8.1 "Loading").
    ahead(y) {
      request();
      call((r) => r.ahead(y));
    },
    onYield,
    lineShown() {
      request();
      call((r) => r.lineShown());
    },
    world,
    roomFor: (bg) => {
      const cmds = runtime?.roomFor(bg) ?? null;
      if (cmds === null) {
        return null;
      }
      // Seam A (GM6d2): the story-cut path takes the room's whole set; the executor holds an anchored label until its
      // anchor is on stage. Never an empty command: a room without labels answers the runtime's own commands.
      const room = roomOnBg(h.chapter()?.world ?? null, bg);
      if (room === null) {
        return cmds;
      }
      const labels = placementsOf(room);
      return labels.length === 0 ? cmds : [...cmds, { kind: 'labels', room, bg, labels }];
    },
    restore(next, reset, at) {
      if (runtime !== null) {
        runtime.restore(next, reset, at);
        left = false;
        values.sync();
        syncPrompt();
        return;
      }
      if (at?.kind !== 'explore') {
        dropRooms();
      }
      explore.panel = null; // closePanel()
      screens.close('inventory');
      screens.close('lock');
      explore.layer = null;
      explore.selected = null;
      screens.setRootBack(null);
      mirror = next;
      if (reset !== null) {
        vm.showToast({ kind: 'note', key: 'area_reset', message: t(vm.lang, 'explore.area_reset'), sticky: false });
      }
      if (at !== null) {
        request(); // no line shows before the resumed yield
      }
      call((r) => r.restore(next, null, at)); // the host writes are done; `reset` replays as null, so no second toast
      left = false;
      values.sync();
      syncPrompt();
    },
    chapterChanged(start) {
      if (runtime !== null) {
        runtime.chapterChanged(start);
        return;
      }
      dropRooms();
      mirror = start; // F7: the facade answers `world()` with the start world before the runtime lands
      call((r) => r.chapterChanged(start));
    },
    chapterEntered() {
      left = false;
      values.load();
      syncPrompt();
    },
    chapterLeft() {
      // `left` first: the runtime's restore syncs the store, and only a null `chapter()` keeps it from reconciling
      // the chapter left against the empty world.
      left = true;
      if (runtime !== null) {
        runtime.restore(EMPTY_WORLD_STATE, null, null);
      } else {
        dropRooms();
        explore.panel = null;
        screens.close('inventory');
        screens.close('lock');
        explore.layer = null;
        explore.selected = null;
        screens.setRootBack(null);
        mirror = EMPTY_WORLD_STATE;
        call((r) => r.restore(EMPTY_WORLD_STATE, null, null));
      }
      values.sync();
      syncPrompt();
    },
    activated() {
      values.refresh();
    },
    render,
    onValuesChange: (cb) => values.onChange(cb),
    playing: () => runtime?.playing() ?? null,
    rootShown() {
      if (runtime !== null) {
        runtime.rootShown();
        return;
      }
      screens.setRootBack(null); // no controller can exist yet; a replay would re-derive it from a later state
    },
    screensChanged(v) {
      call((r) => r.screensChanged(v));
    },
    relabel() {
      relabelViews();
    },
    disposePuzzle() {
      runtime?.disposePuzzle(); // `dropPuzzle('closed')` with no open puzzle returns after its retry timer
    },
    dispose() {
      if (dead) {
        return;
      }
      dead = true;
      queue = [];
      if (promptUp) {
        vm.dismissToast('values_failed');
        promptUp = false;
      }
      disposed = true; // a prompt scheduled before the teardown never shows over the story list
      values.dispose();
      if (runtime !== null) {
        runtime.dispose();
        return;
      }
      dropRooms(); // the bus, the stage slot and `explore.oncue` do not exist yet; a chunk that lands later is disposed at once
    },
    presence: () => runtime?.presence() ?? { explore: false, puzzle: false },
    layer,
    host,
  };
}
