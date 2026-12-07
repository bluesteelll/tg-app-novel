// The exploration overlay's view store (docs/PUZZLES-PLAN.md X10, X14, X16; LX cut D1): what the explore-ui chunk's
// layer renders. One writer per field: GameSession (app/yields.ts, L15) writes `layer` and `panel`, in step with the
// screens stack, the ribbon's `selected` (engine plan §6.1 UI, GM3u) and `inView` with the layer (§6.3, GM4u); the
// explore controller writes every other field. It holds views and the loaded layer component,
// never a controller, a world or a Pixi object (principle 7). Every field is `$state.raw` and is replaced, never
// mutated. Statically importable: the lazy component appears here as a type only (the `lazy-ui` arch rule).
import type { Component } from 'svelte';

import type { CueEvent } from '../cues/types.ts';
import type { Box } from '../geom/cover.ts';
import type { Lang } from '../i18n/index.ts';
import type { DocId, Glyph, Hotspot, HotspotKey, ItemId } from '../world/types.ts';
import type { ShownText } from '../world/values.ts';
import type { PuzzleHostCallbacks, PuzzleView } from './puzzle-view.svelte.ts';

/** One hotspot button: `css` is its box in stage-host px, already cover-mapped and grown to the minimum target. */
export type HotspotView = {
  key: HotspotKey;
  kind: Hotspot['kind'];
  label: string;
  css: Box;
  /** A `look` already examined. */
  done: boolean;
  /** An `exit` or `object` whose lock is not open yet. */
  locked: boolean;
};

/** A held item, in the UI language; `desc` is what the values store shows of its description (GM6c4 C1). */
export type ItemView = { id: ItemId; name: string; desc: ShownText; glyph: Glyph };

/** A found document, in the UI language: one shown text per paragraph. */
export type DocView = { id: DocId; title: string; body: readonly ShownText[] };

/** The lock panel of one locked hotspot: a filled slot shows its item, an empty one is null. */
export type LockView = {
  key: HotspotKey;
  title: string;
  locked: string;
  slots: ReadonlyArray<ItemView | null>;
  /** The last insert on this lock was refused ("doesn't fit"). */
  refused: boolean;
};

/** The panel open over the rooms; `doc` names the document the reader shows. */
export type ExplorePanel = { kind: 'inventory' } | { kind: 'doc'; doc: DocId } | { kind: 'lock' } | null;

/**
 * The props of the explore-ui chunk's root component (`ui/explore/ExploreView.svelte`): the view store itself, so a
 * later view field needs no App edit, and the layer's callbacks. `puzzle` and `puzzleActions` are the puzzle
 * overlay's store and callbacks, for a device drawn inside the room; nothing reads them yet (engine plan GM3w).
 */
export type ExploreLayerProps = {
  lang: Lang;
  view: ExploreViewStore;
  actions: ExploreLayerActions;
  puzzle: PuzzleView;
  puzzleActions: PuzzleHostCallbacks;
};

/** The explore layer's callbacks (App renders the layer with them). */
export type ExploreLayerActions = {
  ontap: (key: HotspotKey) => void;
  oninventory: () => void;
  onreveal: () => void;
  onread: (doc: DocId) => void;
  oninsert: (key: HotspotKey, item: ItemId) => void;
  onclose: () => void;
  /** A ribbon slot tapped (engine plan §6.1 UI): selects its item; the selected one again deselects it. */
  onselect: (item: ItemId) => void;
  /** The selected slot tapped again, or bare art (§8.3 "The catcher"): the selection clears. */
  ondeselect: () => void;
  /** A hotspot tapped while an item is selected: `use {item, target}` (§6.1 "Action"), instead of a tap. */
  onuse: (item: ItemId, target: HotspotKey) => void;
  /** Another ribbon slot tapped while an item is selected: `combine {a: the selected, b: the tapped}` (§6.2 UI). */
  oncombine: (a: ItemId, b: ItemId) => void;
  /**
   * The view bar's leave control (engine plan §6.3, GM4u): the root back's own press, so in a view it zooms out one
   * level. Required: it is the second way out of a view if the root-back registration regresses.
   */
  onleaveview: () => void;
};

/**
 * The layer's callbacks over whichever yields `get` names at each call (engine plan GM3w): Game's are these over its
 * current session's, so a later session's layer is reached and none once the session has ended. One explicit
 * forwarder per action, so a lane adding an action edits this file only.
 */
export function forwardLayer(get: () => ExploreLayerActions | undefined): ExploreLayerActions {
  return {
    ontap: (key) => get()?.ontap(key),
    oninsert: (key, item) => get()?.oninsert(key, item),
    oninventory: () => get()?.oninventory(),
    onread: (doc) => get()?.onread(doc),
    onreveal: () => get()?.onreveal(),
    onclose: () => get()?.onclose(),
    onselect: (item) => get()?.onselect(item),
    ondeselect: () => get()?.ondeselect(),
    onuse: (item, target) => get()?.onuse(item, target),
    oncombine: (a, b) => get()?.oncombine(a, b),
    onleaveview: () => get()?.onleaveview(),
  };
}

/** The store; App.svelte renders `layer` with these fields once `yields.ts` has loaded it. */
export interface ExploreViewStore {
  /** The explore-ui chunk's root component once `yields.ts` has loaded it. */
  layer: Component<ExploreLayerProps> | null;
  panel: ExplorePanel;
  hotspots: readonly HotspotView[];
  /** The "show spots" outline is on. */
  reveal: boolean;
  items: readonly ItemView[];
  docs: readonly DocView[];
  lock: LockView | null;
  /** The ribbon's selected item, written by `app/yields.ts`; optional: a store built as a literal (a test's) has none. */
  selected?: ItemId | null;
  /**
   * The room shown is a view (engine plan §6.3, GM4u): the bar's leave control shows. Written by `app/yields.ts` with
   * the layer, by the controller's own rule; optional: a literal store has none, which is "not in a view".
   */
  inView?: boolean;
  /**
   * The layer root's cue emit (engine plan §8.3): the session's bus, written by `app/yields.ts`, which clears its own at
   * dispose; absent, the root emits nothing. Optional: a store built as a literal (a test's) has no cue root.
   */
  oncue?: (e: CueEvent) => void;
}

class ExploreViewState implements ExploreViewStore {
  layer: Component<ExploreLayerProps> | null = $state.raw(null);
  panel: ExplorePanel = $state.raw(null);
  hotspots: readonly HotspotView[] = $state.raw([]);
  reveal: boolean = $state.raw(false);
  items: readonly ItemView[] = $state.raw([]);
  docs: readonly DocView[] = $state.raw([]);
  lock: LockView | null = $state.raw(null);
  selected: ItemId | null = $state.raw(null);
  inView: boolean = $state.raw(false);
  oncue: ((e: CueEvent) => void) | undefined = $state.raw(undefined);
}

/** An empty store: no layer loaded, no panel, no views. */
export function createExploreView(): ExploreViewStore {
  return new ExploreViewState();
}
