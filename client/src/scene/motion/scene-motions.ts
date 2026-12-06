// The scene's named cue motions (lane SH10, engine plan 8.4): one builder per `SceneMotionId` over the executor's
// `SceneTargets`, and the pure id derivation a live `CueEvent` is mapped by (the event carries no scene id, D1). Data
// only: no gsap, no DOM, no stage - the executor turns each `MotionCommand` into a tween on a plain proxy (K7).
import type { CueEvent } from '../../cues/types.ts';
import type { SceneMotionId } from '../../cues/stage/motions.ts';
import type { CharId } from '../../story/staging.ts';

/** An anchor's `motion` node (stage px): the one node SH10 tweens, under the executor's `anchor` and SH8's `depth`. */
export type MotionNode = { x: number; y: number; scale: number; alpha: number };
/** The camera term `pushWorld` composes with the camera, the drive's drift and the shake (stage px). */
export type WorldTerm = { x: number; y: number };
/** The head term `motionOf` adds to a cast member's plateau affine. */
export type FaceTerm = { nod: number; shake: number };

/**
 * The stage's cue targets (D2); each returns null when its target is not on stage, and the executor then defers the cue
 * to the next build (D8). `face(null)`: the first cast member on stage - a `move:*` cue names no one.
 */
export type SceneTargets = {
  world(): WorldTerm | null;
  bg(): MotionNode | null;
  closeup(): MotionNode | null;
  prop(at: string): MotionNode | null;
  face(char: CharId | null): FaceTerm | null;
};

/** Which `SceneTargets` member a command writes, under the key it was requested with (`prop:<at>`, `face:<char>`). */
export type MotionTarget = 'world' | 'bg' | 'closeup' | 'face' | `prop:${string}` | `face:${string}`;
export type MotionProp = 'x' | 'y' | 'scale' | 'alpha' | 'nod' | 'shake';

/** One executor tween command (engine plan 8.4, `08c:403`): `from` -> `to` over `ms`. */
export type MotionCommand = {
  readonly target: MotionTarget;
  readonly prop: MotionProp;
  readonly from: number;
  readonly to: number;
  readonly ms: number;
  readonly ease: string;
};

/** Builds the executor commands of one named scene motion for one cue (engine plan 8.4). */
export interface SceneMotion {
  build(e: CueEvent, targets: SceneTargets): readonly MotionCommand[];
}

/** One term out and back, so every scene motion ends at rest (CH D23); 300 ms each, so a cue never holds the loop for
 *  longer than 600 ms (D5). */
const HALF_MS = 300;
const EASE = 'sine.inOut';
/** The camera push into the event's box: a bounded share of the way to its centre, in the only frame a pure builder has. */
const PUSH_SHARE = 0.06;
const PUSH_MAX_PX = 24;
/** The dissolve (`scene:leave`, `scene:push`) and the breath (`scene:stage`) of a root's `motion` node. */
const DISSOLVE_ALPHA = 0.55;
const BREATH_ALPHA = 0.88;
/** The anchor's lift (stage px) and the first cast member's nod (plate px). */
const LIFT_PX = 10;
const NOD_PX = 4;

const outBack = (target: MotionTarget, prop: MotionProp, rest: number, peak: number): readonly MotionCommand[] => [
  { target, prop, from: rest, to: peak, ms: HALF_MS, ease: EASE },
  { target, prop, from: peak, to: rest, ms: HALF_MS, ease: EASE },
];

/** The root on stage: the bg's `motion` node, else the close-up's. Neither on stage: the command still names the
 *  close-up's key, so the executor defers the cue to the next build instead of playing half a motion (D8). */
const rootOf = (targets: SceneTargets): { readonly key: MotionTarget; readonly node: MotionNode | null } => {
  const bgNode = targets.bg();
  if (bgNode !== null) {
    return { key: 'bg', node: bgNode };
  }
  return { key: 'closeup', node: targets.closeup() };
};

/** `move:*` into a room: the camera pushes toward the event's box, the root dips, the first face on stage nods. */
const push: SceneMotion = {
  build(e, targets) {
    const out: MotionCommand[] = [];
    const box = e.box;
    const world = targets.world();
    if (world !== null && box !== null) {
      // The event's box is the destination the player is pulled to (M4: not always the `via` hotspot's own box).
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      const bounded = (v: number): number => Math.max(-PUSH_MAX_PX, Math.min(PUSH_MAX_PX, v));
      out.push(...outBack('world', 'x', world.x, world.x + bounded(-cx * PUSH_SHARE)));
      out.push(...outBack('world', 'y', world.y, world.y + bounded(-cy * PUSH_SHARE)));
    }
    const root = rootOf(targets);
    out.push(...outBack(root.key, 'alpha', root.node?.alpha ?? 1, (root.node?.alpha ?? 1) * DISSOLVE_ALPHA));
    const face = targets.face(null);
    out.push(...outBack('face', 'nod', face?.nod ?? 0, (face?.nod ?? 0) + NOD_PX));
    return out;
  },
};

/** `move:leave`: the dissolve alone - the leave's `via` is the hotspot that caused it, not a destination to push into. */
const leave: SceneMotion = {
  build(_e, targets) {
    const root = rootOf(targets);
    return outBack(root.key, 'alpha', root.node?.alpha ?? 1, (root.node?.alpha ?? 1) * DISSOLVE_ALPHA);
  },
};

/** A fact, a module cue or a puzzle cue: the anchor its dispatch's diff names lifts and dips on its own `motion` node. */
const anchor: SceneMotion = {
  build(e, targets) {
    const at = e.diff[0]?.at;
    if (at === undefined) {
      // No dispatch's diff names an anchor (`puzzle:solved` carries `diff: []`), so the cue names no scene target.
      return [];
    }
    const node = targets.prop(at);
    const key: MotionTarget = `prop:${at}`;
    return [
      ...outBack(key, 'y', node?.y ?? 0, (node?.y ?? 0) - LIFT_PX),
      ...outBack(key, 'alpha', node?.alpha ?? 1, (node?.alpha ?? 1) * DISSOLVE_ALPHA),
    ];
  },
};

/** A `ui-state:*` cue or a control: the stage breathes once; no geometry, no camera. */
const stage: SceneMotion = {
  build(_e, targets) {
    const root = rootOf(targets);
    return outBack(root.key, 'alpha', root.node?.alpha ?? 1, (root.node?.alpha ?? 1) * BREATH_ALPHA);
  },
};

/** Every named id's motion; the gate closes this table against the union (`scene-motions.test.ts`). */
export const SCENE_MOTIONS: { readonly [I in SceneMotionId]: SceneMotion } = {
  'scene:push': push,
  'scene:leave': leave,
  'scene:anchor': anchor,
  'scene:stage': stage,
};

/** The scene motion a live cue plays (D1): a `move` out of the room dissolves alone, a `ui` / `ui-state` cue breathes
 *  the stage, every other cue settles the anchor its diff names. */
export function sceneMotionIdOf(e: CueEvent): SceneMotionId {
  const cue = e.cue;
  switch (cue.kind) {
    case 'move':
      return cue.how === 'leave' ? 'scene:leave' : 'scene:push';
    case 'ui':
    case 'ui-state':
      return 'scene:stage';
    case 'fact':
    case 'module':
    case 'puzzle':
      return 'scene:anchor';
    default: {
      const never: never = cue;
      return never;
    }
  }
}

/** The commands of `e`'s scene motion on `targets` (the executor's entry point, D8). */
export function buildSceneMotion(e: CueEvent, targets: SceneTargets): readonly MotionCommand[] {
  return SCENE_MOTIONS[sceneMotionIdOf(e)].build(e, targets);
}