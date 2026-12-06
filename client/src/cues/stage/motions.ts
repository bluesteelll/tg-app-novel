// The presenter table (engine plan §8.4, §8.5): every cue key's default overlay motion, the control defaults and the
// targets they play on. Cue-stage chunk code: the stage reads it, the gates' tests check it (`motions.test.ts`).
import type { Haptic, Cue, CueKey, ControlCue, ControlDecl } from '../types.ts';
import { CORE_CONTROLS } from '../types.ts';
import type { CauseVerb } from '../../mechanics/contract.ts';
import { MECHANIC_DATA } from '../../mechanics/data/index.ts';
import { PUZZLE_TYPES } from '../../puzzles/rules/index.ts';
import type { PuzzleTypes } from '../../puzzles/rules/index.ts';
import type { PresetId } from './presets.ts';

/** Where a motion plays; the DOM targets are found by `CUE_TARGET_ATTRS` (§8.5 "Cue targets"). */
export type CueTarget =
  | 'control'
  | 'box'
  | 'point'
  | 'ribbon'
  | 'stage'
  | 'frame'
  | 'panel'
  | 'edge'
  // The bar's Inventory control, where documents are kept.
  | 'inventory'
  // `[data-cue-status]` inside the frame or the device bar; fallback 'frame'.
  | 'status'
  | 'attempts'
  | 'part'
  | 'tier'
  | 'ladder'
  | 'alert'
  | 'notice';

/** The named scene motions (SH10, I3), as data so the gate can close the table against the union it defines. */
export const SCENE_MOTION_IDS = ['scene:push', 'scene:leave', 'scene:anchor', 'scene:stage'] as const;
export type SceneMotionId = (typeof SCENE_MOTION_IDS)[number];

/** A second motion of a row, played with the first; skipped when its target does not resolve. */
export type WithMotion = {
  readonly preset: PresetId;
  readonly ms: number;
  readonly target: CueTarget;
  readonly reduced: PresetId;
  readonly resolveAt?: 'emit';
};

export type MotionSpec = {
  readonly preset: PresetId;
  readonly ms: number;
  readonly target: CueTarget;
  readonly reduced: PresetId;
  readonly haptic: Haptic | null;
  readonly scene: SceneMotionId | null;
  /** `'emit'` when the target exists before the emitting block and may leave with it; absent = `'flush'` (§8.1 "When
   *  a cue's DOM target is found"). A `control` target is `'emit'` by kind. */
  readonly resolveAt?: 'emit';
  /** The target leaves with its family root's outro (exactly the element-site motions of the end rows
   *  `puzzle:solved` / `failed` / `closed`, on the frame wrapper): played with `fill: 'forwards'`, so the target keeps
   *  its last frame until the outro removes it; every other motion keeps `fill: 'none'` (§8.6). If the target leaves
   *  the document mid-motion, the motion moves to its ghost as any `'emit'` motion does. */
  readonly holdEnd?: true;
  /** A held motion: the player loops the first motion on its target until a cue of the same puzzle with a key in
   *  `until` runs, and cancels the loop where it stands in that run, in the step that starts the key's first motion. */
  readonly until?: readonly CueKey[];
  /** A variant per cause (`fact:held:added` with cause `carry` flies in from the stage `edge`). */
  readonly byCause?: { readonly [V in CauseVerb]?: Omit<MotionSpec, 'byCause'> & { readonly scene: SceneMotionId } };
  /** The row's second motions, played with the first; each is checked by the gate as its own spec. */
  readonly with?: readonly WithMotion[];
};

/** The attribute each DOM target is found by: one table for the resolver (GM3s) and the resolve tests. In the stage
 *  chunk, not in `cues/types.ts`, so no engine closure keeps it. */
export const CUE_TARGET_ATTRS: {
  readonly [T in Exclude<CueTarget, 'control' | 'box' | 'point' | 'stage' | 'edge'>]: string;
} = {
  // `[data-cue-item="<item>"]` inside a live `[data-cue-ribbon]`.
  ribbon: 'data-cue-item',
  // `[data-cue="bar-inventory"]`.
  inventory: 'data-cue',
  frame: 'data-cue-frame',
  panel: 'data-cue-panel',
  status: 'data-cue-status',
  attempts: 'data-cue-attempts',
  part: 'data-cue-part',
  tier: 'data-cue-tier',
  // `[data-cue-panel="hints"]`.
  ladder: 'data-cue-panel',
  alert: 'data-cue-alert',
  notice: 'data-cue-notice',
};

/** Every key's scene motion is owed by MR1 (lane SH10): `never` makes tsc require a non-null `scene` on every entry,
 *  every `byCause` variant and every control default. No partial narrowing, no exemption list. */
export type ScenePending = never;
type ControlKey = `ui:${ControlCue}`;
type Owed<K> = K extends ScenePending ? object : { readonly scene: SceneMotionId };

/** The keys that end `busy` or the frame (the state gate's `SETTLE_KEYS` + `puzzle:closed`): a `puzzle:checking`
 *  loop of the same puzzle ends at their run. */
export const CHECKING_ENDS = [
  'puzzle:wrong',
  'puzzle:failed',
  'puzzle:solved',
  'puzzle:offline',
  'puzzle:rate-limited',
  'puzzle:ready',
  'puzzle:renewed',
  'puzzle:reset',
  'puzzle:closed',
] as const satisfies readonly CueKey[];

type Row = MotionSpec;
/** A row's spec with the scene id it names: `ScenePending` is `never`, so tsc requires a non-null `scene` on every row,
 *  every `byCause` variant and every control default. */
type SceneRow = Omit<Row, 'scene'> & { readonly scene: SceneMotionId };
/** A row's spec with the fields every row shares by default; the scene id is required, and `rest` cannot override it. */
function row(preset: PresetId, ms: number, target: CueTarget, scene: SceneMotionId, rest: Omit<Partial<Row>, 'scene'> = {}): SceneRow {
  return { preset, ms, target, reduced: 'fade', haptic: null, scene, ...rest };
}

const SLOT_PULSE: WithMotion = { preset: 'pulse', ms: 420, target: 'ribbon', reduced: 'fade' };

/** Every non-control key, exhaustive (tsc). Five lanes add entries: GM3m, GM3, GM5, GM5f, GM8i. */
export const CUE_MOTIONS: { readonly [K in Exclude<CueKey, ControlKey>]: MotionSpec & Owed<K> } = {
  'fact:held:added': row('fly', 480, 'ribbon', 'scene:anchor', {
    haptic: 'success',
    with: [SLOT_PULSE],
    byCause: { carry: row('fly', 480, 'edge', 'scene:anchor', { haptic: 'success', with: [SLOT_PULSE] }) },
  }),
  'fact:held:removed': row('settle', 240, 'ribbon', 'scene:anchor', {
    resolveAt: 'emit',
    with: [{ preset: 'fly-back', ms: 480, target: 'ribbon', reduced: 'fade', resolveAt: 'emit' }],
  }),
  'fact:used:added': row('drop', 420, 'ribbon', 'scene:anchor', { resolveAt: 'emit', haptic: 'light' }),
  'fact:used:removed': row('fly', 480, 'ribbon', 'scene:anchor', { with: [SLOT_PULSE] }),
  'fact:doc:added': row('fly', 480, 'inventory', 'scene:anchor', {
    haptic: 'success',
    with: [{ preset: 'pulse', ms: 420, target: 'inventory', reduced: 'fade' }],
  }),
  'fact:doc:removed': row('glint', 420, 'inventory', 'scene:anchor', {
    resolveAt: 'emit',
    with: [{ preset: 'settle', ms: 240, target: 'inventory', reduced: 'fade', resolveAt: 'emit' }],
  }),
  'fact:taken:added': row('glint', 420, 'box', 'scene:anchor'),
  'fact:taken:removed': row('glint', 420, 'box', 'scene:anchor'),
  'fact:examined:added': row('tick', 360, 'box', 'scene:anchor'),
  'fact:examined:removed': row('tick-back', 360, 'box', 'scene:anchor'),
  // An `onEnter` unlock at a section entry (the `enter` cause; a walk carries the tap's cause and plays the default row)
  // opens a lock with no hotspot of its cause: it sweeps the stage, as the trigger's `fired` does, with no haptic.
  'fact:open:added': row('burst', 480, 'box', 'scene:anchor', { haptic: 'success', byCause: { enter: row('sweep', 600, 'stage', 'scene:anchor') } }),
  'fact:open:removed': row('iris-back', 360, 'box', 'scene:anchor'),
  'fact:slot:added': row('drop', 420, 'ribbon', 'scene:anchor', { resolveAt: 'emit', haptic: 'light' }),
  'fact:slot:removed': row('fly', 480, 'ribbon', 'scene:anchor', { with: [SLOT_PULSE] }),
  // A room's `onEnter` at a section entry (the `enter` cause) fires with no hotspot: its trigger sweeps the stage (08b). A
  // walk's carries the tap's cause and plays the default row.
  'fact:fired:added': row('pulse', 420, 'box', 'scene:anchor', { byCause: { enter: row('sweep', 600, 'stage', 'scene:anchor') } }),
  'fact:fired:removed': row('pulse-back', 420, 'box', 'scene:anchor'),
  'fact:visited:added': row('vignette', 600, 'stage', 'scene:anchor', {
    with: [{ preset: 'caption', ms: 1200, target: 'stage', reduced: 'fade' }],
  }),
  'fact:visited:removed': row('caption-back', 600, 'stage', 'scene:anchor'),
  'fact:solved:added': row('flourish', 480, 'box', 'scene:anchor', { haptic: 'success' }),
  'fact:solved:removed': row('sweep-back', 600, 'box', 'scene:anchor'),
  'fact:failed:added': row('jam', 480, 'box', 'scene:anchor', { haptic: 'error' }),
  'fact:failed:removed': row('sweep-back', 600, 'box', 'scene:anchor'),
  'fact:abandoned:added': row('iris-back', 360, 'box', 'scene:anchor'),
  'fact:abandoned:removed': row('sweep-back', 600, 'box', 'scene:anchor'),
  'fact:attempt:added': row('shake', 360, 'box', 'scene:anchor', { haptic: 'error' }),
  'fact:attempt:removed': row('roll-back', 300, 'box', 'scene:anchor'),
  'fact:hint:added': row('pulse', 420, 'ladder', 'scene:anchor'),
  'fact:hint:removed': row('pulse', 420, 'box', 'scene:anchor'),
  'fact:story:added': row('dim', 600, 'stage', 'scene:anchor'),
  'fact:story:removed': row('vignette', 600, 'stage', 'scene:anchor'),
  // Module `flags`' fact (08b): a flag names no hotspot, so its set sweeps the stage; only a section reset removes one.
  'fact:flag:added': row('sweep', 600, 'stage', 'scene:anchor'),
  'fact:flag:removed': row('sweep-back', 600, 'stage', 'scene:anchor'),
  // Module `devices`' fact (08b): a part's new or old position presses the part. No haptic: the part's own press, its
  // control cue, already carries the light one (RULINGS 353 Q4).
  'fact:work:added': row('press', 240, 'part', 'scene:anchor'),
  'fact:work:removed': row('press', 240, 'part', 'scene:anchor'),
  'move:walk': row('sweep', 600, 'stage', 'scene:push'),
  'move:zoom-in': row('iris', 360, 'box', 'scene:push'),
  'move:zoom-out': row('iris-back', 360, 'box', 'scene:push'),
  'move:enter': row('vignette', 600, 'stage', 'scene:push'),
  'move:return': row('vignette', 600, 'stage', 'scene:push'),
  'move:resume': row('vignette', 600, 'stage', 'scene:push'),
  'move:leave': row('vignette-back', 600, 'stage', 'scene:leave'),
  'ui-state:select': row('lift', 240, 'ribbon', 'scene:stage', { haptic: 'light' }),
  'ui-state:deselect': row('settle', 240, 'ribbon', 'scene:stage', { resolveAt: 'emit', haptic: 'light' }),
  // The panel slides in; a `dim` pulse darkens the stage onto the sheet's own backdrop.
  'ui-state:panel-open': row('lift', 300, 'panel', 'scene:stage', { with: [{ preset: 'dim', ms: 300, target: 'stage', reduced: 'fade' }] }),
  'ui-state:panel-close': row('settle', 300, 'panel', 'scene:stage', { resolveAt: 'emit' }),
  'ui-state:reveal': row('glint', 600, 'stage', 'scene:stage'),
  'ui-state:tab': row('glint', 300, 'panel', 'scene:stage'),
  // A hold: looped from `WAIT_DELAY_MS` until the `waited` of the same panel (the player's wait hold).
  'ui-state:waiting': row('breathe', 900, 'box', 'scene:stage'),
  // The hold releases on the element (or box) its own `waiting` played on, captured at the emit.
  'ui-state:waited': row('settle', 240, 'box', 'scene:stage', { resolveAt: 'emit' }),
  'puzzle:opened': row('iris', 360, 'frame', 'scene:anchor'),
  'puzzle:input': row('roll', 300, 'part', 'scene:anchor', { haptic: 'light' }),
  'puzzle:blocked': row('shake', 360, 'part', 'scene:anchor', { haptic: 'error' }),
  'puzzle:checking': row('breathe', 900, 'frame', 'scene:anchor', { until: CHECKING_ENDS }),
  'puzzle:wrong': row('shake', 360, 'frame', 'scene:anchor', { haptic: 'error' }),
  'puzzle:failed': row('jam', 480, 'frame', 'scene:anchor', { resolveAt: 'emit', holdEnd: true, haptic: 'error' }),
  'puzzle:solved': row('flourish', 480, 'frame', 'scene:anchor', { resolveAt: 'emit', holdEnd: true, haptic: 'success' }),
  'puzzle:reached': row('pulse', 420, 'frame', 'scene:anchor'),
  'puzzle:reset': row('jam', 480, 'frame', 'scene:anchor', { haptic: 'error' }),
  'puzzle:hint-shown': row('unfold', 300, 'tier', 'scene:anchor'),
  'puzzle:closed': row('iris-back', 360, 'frame', 'scene:anchor', { resolveAt: 'emit' }),
  'puzzle:renewed': row('breathe', 900, 'frame', 'scene:anchor', {
    with: [{ preset: 'roll', ms: 300, target: 'attempts', reduced: 'fade' }],
  }),
  'puzzle:demo': row('pulse', 420, 'part', 'scene:anchor'),
  'puzzle:hint-renewing': row('unfold-back', 300, 'tier', 'scene:anchor'),
  'puzzle:offline': row('wobble', 360, 'status', 'scene:anchor', { haptic: 'error' }),
  'puzzle:rate-limited': row('roll', 300, 'status', 'scene:anchor'),
  'puzzle:ready': row('glint', 420, 'frame', 'scene:anchor', {
    with: [{ preset: 'roll', ms: 300, target: 'attempts', reduced: 'fade' }],
  }),
  'puzzle:ladder': row('glint', 420, 'ladder', 'scene:anchor'),
  'puzzle:hint-failed': row('wobble', 360, 'alert', 'scene:anchor', { haptic: 'error' }),
  'puzzle:load-failed': row('wobble', 360, 'notice', 'scene:anchor', { haptic: 'error' }),
  // Core's module cues (RULINGS 194): a look, a lock that refuses a tap, an item that does not fit, a section reset.
  'module:core:look': row('glint', 420, 'box', 'scene:anchor'),
  'module:core:locked': row('shake', 360, 'box', 'scene:anchor', { haptic: 'error' }),
  'module:core:refused': row('wobble', 360, 'box', 'scene:anchor', { haptic: 'error' }),
  'module:core:reset': row('sweep-back', 600, 'stage', 'scene:anchor'),
  // `use`'s (08b): a refused item wobbles at its target and flies back to the ribbon; a rule's run glints (its text, if
  // any, is the `look` effect's toast).
  'module:use:refused': row('wobble', 360, 'box', 'scene:anchor', { haptic: 'error', with: [{ preset: 'fly', ms: 480, target: 'ribbon', reduced: 'fade' }] }),
  'module:use:said': row('glint', 420, 'box', 'scene:anchor'),
  // `combine`'s refusal (08b): both ribbon items shake, one error haptic (RULINGS 306): the selected item's cue carries
  // it, the tapped item's companion cue none.
  'module:combine:refused': row('shake', 360, 'ribbon', 'scene:anchor', { haptic: 'error' }),
  'module:combine:refused-with': row('shake', 360, 'ribbon', 'scene:anchor'),
  // `devices`' arrival cues (08b): a solved device glints at its box; a failed one jams there with the error haptic, the
  // `fact:failed:added` form.
  'module:devices:done': row('glint', 420, 'box', 'scene:anchor'),
  'module:devices:jammed': row('jam', 480, 'box', 'scene:anchor', { haptic: 'error' }),
};

/** Control keys: a default per trigger kind and overrides for the core controls; a type or module control takes its
 *  `ControlDecl.motion` (and `haptic`) instead, so a type lane never edits this file for its controls. */
export const UI_MOTIONS: {
  readonly control: MotionSpec & Owed<ControlKey>;
  readonly gesture: MotionSpec & Owed<ControlKey>;
  readonly overrides: { readonly [C in (typeof CORE_CONTROLS)[number]]?: MotionSpec & Owed<ControlKey> };
} = {
  control: row('press', 180, 'control', 'scene:stage', { resolveAt: 'emit' }),
  // A gesture step: a `pulse` at the step's cell (the control element the step's cue carries).
  gesture: row('pulse', 240, 'control', 'scene:stage', { resolveAt: 'emit' }),
  overrides: {
    'bare-art': row('ripple', 420, 'point', 'scene:stage'),
    'ribbon-item': row('lift', 240, 'control', 'scene:stage', { resolveAt: 'emit', haptic: 'light' }),
  },
};

function isCoreControl(control: ControlCue): control is (typeof CORE_CONTROLS)[number] {
  return (CORE_CONTROLS as readonly string[]).includes(control);
}

/** Every control the registries declare: the puzzle types' data halves and the modules' (both engine). */
export function declaredControls(): readonly ControlDecl[] {
  const types: PuzzleTypes = PUZZLE_TYPES;
  // `core` is a literal `satisfies` type without `controls`; the widening names `id`, so its target is no weak type.
  const modules: readonly { readonly id: string; readonly controls?: readonly ControlDecl[] }[] = MECHANIC_DATA;
  return [...types, ...modules].flatMap((m) => m.controls ?? []);
}

/** The one resolver the player and the gate share: declaration (`declared`, the registries' by default) -> override ->
 *  default by trigger kind. A declared control plays its own preset and haptic over its trigger kind's default. */
export function uiMotion(control: ControlCue, declared: readonly ControlDecl[] = declaredControls()): MotionSpec {
  const decl = declared.find((d) => d.name === control);
  if (decl !== undefined) {
    const base = decl.on === 'gesture' ? UI_MOTIONS.gesture : UI_MOTIONS.control;
    return { ...base, preset: decl.motion ?? base.preset, haptic: decl.haptic ?? base.haptic };
  }
  return (isCoreControl(control) ? UI_MOTIONS.overrides[control] : undefined) ?? UI_MOTIONS.control;
}

/** A cue's key: `CUE_MOTIONS`' index for every kind but `ui`, whose motion is `uiMotion`'s. */
export function cueKey(cue: Cue): CueKey {
  switch (cue.kind) {
    case 'fact':
      return `fact:${cue.fact.kind}:${cue.change}`;
    case 'move':
      return `move:${cue.how}`;
    case 'module':
      // A module's names are its rules half's `cues`; the emitter (the writer's `cue`) takes them as strings.
      return `module:${cue.module}:${cue.name}` as CueKey;
    case 'ui':
      return `ui:${cue.control}`;
    case 'ui-state':
      return `ui-state:${cue.name}`;
    case 'puzzle':
      return `puzzle:${cue.name}`;
    default: {
      const never: never = cue;
      return never;
    }
  }
}

/** The motion a cue plays: a control's through `uiMotion`, every other key's row, its cause's variant when it has one. */
export function motionOf(cue: Cue): Omit<MotionSpec, 'byCause'> {
  if (cue.kind === 'ui') {
    return uiMotion(cue.control);
  }
  // Not a `ui` cue, so its key is no control key; tsc does not narrow a template union by the cue's kind.
  const spec: MotionSpec = CUE_MOTIONS[cueKey(cue) as Exclude<CueKey, ControlKey>];
  return (cue.kind === 'fact' ? spec.byCause?.[cue.cause.verb] : undefined) ?? spec;
}
