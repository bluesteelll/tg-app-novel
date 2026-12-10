// The staging executor (PROTOTYPE-PLAN "Executor", STAGING-DSL §7): one GSAP timeline per batch in the fixed order
// (scene, then bg / show / hide / cg / props together, then wait), the logical snapshot updated at batch start,
// complete() = progress(1), timelines killed on completion. It drives a StageAdapter (Pixi in controller.ts, a recording
// fake in tests) and takes textures from the registry under one holder per slot (`scene:bg`, `scene:cg`,
// `scene:char:<id>`, `scene:prop:<id>`). The only importer of gsap (arch rule); GSAP core only, plain proxies (K7).
// Once the motion kit is set (lane SH7, D1), each face of the shot on stage has a motion group: its expression's motion
// members over its part, an animator, and a discrete source on the render loop that shows their states.
import { gsap } from 'gsap/gsap-core';

import type { SceneMotionId } from '../cues/stage/motions.ts';
import type { CueEvent, PuzzleCue } from '../cues/types.ts';
import { ROOM_SOURCE } from '../geom/cover.ts';
import type { Box, Size } from '../geom/cover.ts';
import type { AnchorKey } from '../mechanics/contract.ts';
import type { ImageEntry, Result } from '../story/catalog.ts';
import type { AmbientRig, Box as Box4, LoopRig as PropLoopRig, Member, ShotRig } from '../story/shots.ts';
import type { RoomId } from '../world/types.ts';
import type { AssetId, BgId, CamState, CharId, ExprId, Motion, PropId, PropPlacement, PropsCommand, Rect, Slot, StagingCommand, StagingSnapshot } from '../story/staging.ts';
import { patchPlan, snapshotPlan } from './flatten.ts';
import type { FlatPlan } from './flatten.ts';
import { backdropPlacement, charPlacement, propPlacement } from './layout.ts';
import type { StageWindow } from './preload.ts';
import type { FaceAnimator, FaceState } from './motion/animator.ts';
import type { ShotMotionKit } from './motion/index.ts';
import type { FaceTerm, MotionCommand, MotionNode, MotionProp, MotionTarget, SceneTargets, WorldTerm } from './motion/scene-motions.ts';
import type { Affine } from './motion/warp.ts';
import type { AssetError, AssetRegistry, GeneratedId, LabelSpec, ReservationId, TextureHandle } from './registry.ts';
import type { AmbientSource, RenderLoop, Ticker } from './render-loop.ts';
import { CAM_MS, camFraming, driveWorld, faceLayers, faceMotion, facesOf, hasDetachedHair, motionSlots, restFraming, shotSlots, worldOf } from './shot-view.ts';
import type { MotionPlan, StageXform, WorldDelta } from './shot-view.ts';

/** GSAP's ticker for the render loop: one clock for tweens and frames (K6); tweens update before the frame draws. */
export const gsapTicker: Ticker = {
  add: (fn) => {
    gsap.ticker.add(fn);
  },
  remove: (fn) => {
    gsap.ticker.remove(fn);
  },
};
/** `deactivated` mid-transition: every timeline halts where it is (PP concurrency table). */
export function pauseAll(): void {
  gsap.globalTimeline.pause();
}
/** `activated`: the same timelines continue. */
export function resumeAll(): void {
  gsap.globalTimeline.resume();
}

/**
 * The commands the scene executes; audio, yields and `think` stay with GameSession (§7 steps 1 and 5). `anim` and `fx`
 * are one-shots nothing draws yet (the shots plan's SH8): reduce and compose pass over them.
 */
export type VisualCommand =
  | Extract<StagingCommand, { kind: 'bg' | 'scene' | 'show' | 'hide' | 'cg' | 'wait' | 'face' | 'cam' | 'anim' | 'fx' }>
  | PropsCommand
  | LabelsCommand;
/** The three label styles (per-player §6.2): generic CSS families only, so a label draws with no font to load. */
export type LabelStyleId = 'brass' | 'ink' | 'chalk';
/**
 * One visible label; the producer has already applied `states`, so the executor never reads world state (principle 7).
 * `on` names an anchor (`bg`, or an `AnchorKey` of the room), never an image: two placements of one image are two
 * anchors, and a state swap keeps the anchor.
 */
export type LabelPlacement = {
  readonly id: string;
  readonly on: 'bg' | AnchorKey;
  readonly rect: Rect;
  readonly text: string;
  readonly masked: boolean;
  readonly style: LabelStyleId;
};
/**
 * The labels of one room; `id` is unique within the room. `bg` is the room's bg: a command applies only when `bg` is
 * the bg the batch leaves on stage, so a room's labels never land on another shot's root.
 */
export type LabelsCommand = { readonly kind: 'labels'; readonly room: RoomId; readonly bg: BgId; readonly labels: readonly LabelPlacement[] };
/**
 * alpha(tc) = 0.775 + 0.225 * cos(2 pi (tc - tc0) / SHIMMER_MS), tc0 = the loop's `tc` at the first step after the view
 * became masked (a new view's sprite is created at alpha 1), so a new mask starts at alpha 1; 0.55 <= alpha <= 1.
 * Durations are CLAIM defaults for design-animation (R-A3).
 */
export const SHIMMER_MS = 1_200;
export type SceneSnapshot = Omit<StagingSnapshot, 'bgm'>;

/** An adapter-owned sprite; the executor only hands it back. */
export type SpriteRef = { readonly sprite: number };
/** An adapter-owned container: one character's sprites (≤ 2 during an expression swap), or a node of an anchor. */
export type GroupRef = { readonly group: number };
/**
 * An adapter-owned plate mesh (SH8, shots §5.6): `write` takes every lattice vertex's offset in plate px - x then y, index
 * j x cols + i - on top of the mesh's rest positions.
 */
export type MeshRef = { readonly mesh: number; write(offsets: Float32Array): void };
/**
 * A mesh's lattice over the box it draws, in its parent's px (SH8): `cols` x `rows` vertices, vertex (i, j) at
 * (x + i w / (cols - 1), y + j h / (rows - 1)), index j x cols + i - the plate's 25 x 47 over the plate, a hair lock's
 * 5 x 8 over its member's box.
 */
export type Lattice = { readonly cols: number; readonly rows: number; readonly x: number; readonly y: number; readonly w: number; readonly h: number };
/**
 * One anchor (per-player §6.1, reconcile P2): four nested nodes, each with one writer. `anchor`: the executor
 * (placement, batch fades); `depth`: SH8's parallax; `motion`: SH10's cue tweens (both identity until then); `content`:
 * the art.
 */
export type AnchorRef = { readonly anchor: GroupRef; readonly depth: GroupRef; readonly motion: GroupRef; readonly content: GroupRef };
export type Layer = 'bg' | 'props' | 'chars' | 'cg';
/**
 * Stage px, from the parent's origin. A `chars` sprite is anchored at its bottom centre, every other sprite at its top
 * left; `z` orders a node among its siblings (char groups, prop anchors, the sprites in a `content`).
 */
export type Placement = { x?: number; y?: number; w?: number; h?: number; alpha?: number; z?: number; scale?: number };
/** A transition target's sprite (shots §5.5): `set` writes its alpha; only `dropTarget` frees it, with its target. */
export type FlatRef = SpriteRef & { readonly flat: true };
/**
 * Where a target shows: over the whole stage in the transition layer above the world (`screen`, at 1 / plan.scale), or
 * as a patch in a shot root's `content` at plate px (x, y), scaled by `k` (plate px per target px), at z `z`.
 */
export type FlatPlace =
  | { readonly kind: 'screen' }
  | { readonly kind: 'group'; readonly parent: GroupRef; readonly x: number; readonly y: number; readonly k: number; readonly z: number };

/** The stage the executor drives; GSAP tweens plain proxies and writes them through `set` (K7). */
export interface StageAdapter<T> {
  size(): Size;
  group(char: CharId): GroupRef;
  /** A new anchor on top of its layer; its art goes in `content`. */
  anchor(layer: 'bg' | 'props' | 'cg', label: string): AnchorRef;
  /** A new container on top of `parent` (a part of a shot root: a face's expression group, a figure plane). */
  node(parent: GroupRef, label: string): GroupRef;
  /** Destroys the container (a char group, or an anchor with its three inner nodes); its sprites were destroyed before. */
  dropGroup(g: GroupRef): void;
  /** A new sprite on top of its layer (or of the group: a char group, an anchor's `content`); the texture stays the registry's. */
  sprite(layer: Layer, tex: TextureHandle<T>, g?: GroupRef): SpriteRef;
  destroy(s: SpriteRef): void;
  set(target: SpriteRef | GroupRef, p: Placement): void;
  /** The alpha of the full-stage black rect (fade through black). */
  fx(alpha: number): void;
  /**
   * The camera's delta on the world container (stage px; identity at rest): written only when it changes, and never
   * while it stays at rest (a legacy chapter writes nothing).
   */
  world?(p: { x: number; y: number; scale: number }): void;
  /**
   * One render of the world into a new target (flatten.ts plan), shown at `place`; null when refused (no target left).
   * Absent: a stage that draws no target (every transition falls back).
   */
  flatten?(plan: FlatPlan, place: FlatPlace): FlatRef | null;
  /** The sprite, then the target with its source: the only path that frees a target. */
  dropTarget?(f: FlatRef): void;
  /**
   * A mesh over `tex` on `parent`: the plate's on a shot root's `content` (beside the plate sprite), a hair lock's on its
   * face node; `grid` is the lattice over the box it draws. Null when the stage draws no mesh. Absent: a stage that draws
   * sprites only.
   */
  mesh?(parent: GroupRef, tex: TextureHandle<T>, grid: Lattice): MeshRef | null;
  /**
   * The mesh's only way out (SH8, RULING 81 e): detached from its anchor, then destroyed, then its geometry's buffers
   * freed - the order the GPU ledger counts the mesh family down on.
   */
  dropMesh?(parent: GroupRef, m: MeshRef): void;
  /**
   * A node's affine (SH8, 05a §5.6): a head node takes its group's `M_G` as its matrix, so what it holds moves with the
   * plate under it. Absent: a stage that places nodes by x / y / scale only.
   */
  matrix?(target: SpriteRef | GroupRef, m: Affine): void;
  /**
   * A node's drawn bounds in stage px and its world alpha, read back from the stage (a debug read: `labelRects`).
   * Absent: a stage that reports none - the executor then reports no label rect.
   */
  bounds?(g: GroupRef): { x: number; y: number; w: number; h: number; alpha: number } | null;
}

export interface Executor<T> {
  /**
   * Resolves when the batch's transitions and wait have ended (or it was completed, or the executor destroyed).
   * `window`: the step's preload window, reported once at the batch's swap point (`ExecutorDeps.swapped`).
   */
  apply(b: readonly VisualCommand[], o: { instant: boolean; window?: StageWindow }): Promise<void>;
  /** A tap during a transition: every running batch jumps to its end state. */
  complete(): void;
  /**
   * Sets the stage to `s` instantly (load, chapter change). With a CG it resolves once the CG shows: the covered slots
   * are taken now and drawn by an instant batch chained behind it.
   */
  restore(s: SceneSnapshot): Promise<void>;
  /** The logical stage: the end state of the last batch, from the moment it started. */
  snapshot(): SceneSnapshot;
  /** The stage size changed: a running batch completes, then every visual is placed for the new size. */
  relayout(): void;
  /**
   * A new stage after an unrecoverable context loss: a running batch completes on the old one, whose display objects
   * die with their Application; what the stage showed is re-created instantly on `a`, every holder kept (no load). A
   * view whose record has ended is not re-created: it leaves the stage model, and `reacquire` takes its slot again.
   */
  rebind(a: StageAdapter<T>): void;
  /**
   * After a revive (MEMORY-PLAN M2, section 8 "Identity rule"): takes every shown or retiring view whose record has
   * ended off the stage at once (after complete(), and only when there is one), forgets every hold entry bound to an
   * ended record without a registry release, and takes those slots of the logical stage again in one instant batch.
   * It touches nothing else, so a repeated call is a no-op. Returns void: that batch may queue behind a batch waiting
   * on a fetch, and nothing waits for it.
   */
  reacquire(): void;
  /**
   * Stage px boxes of the live prop sprites in draw order: the props command's anchors, each base then its patches
   * (debugPropRects adds the page offset).
   */
  propRects(): ReadonlyArray<{ prop: PropId } & Box>;
  /**
   * Stage px boxes of the attached label views, in the model's order (debugLabels adds the page offset): the label's
   * drawn box, the drawn box of its anchor's `content`, and the label node's world alpha. A label whose anchor is not
   * on stage is not in it, and neither is a view on a stage that reports no bounds.
   */
  labelRects(): ReadonlyArray<{ id: string; text: string } & Box & { alpha: number; anchor: Box }>;
  /** `flatRefused` (cumulative): dissolves and patches that fell back to the container-alpha crossfade (CH D15). */
  /**
   * `labels`: the label model's entries (a label whose anchor is not on stage waits in it); `labelLoops`: the attached
   * masked label views, which the shimmer source steps (per-player §6.3).
   */
  stats(): { activeTimelines: number; flatRefused: number; cueTweens: number; cueTargets: readonly string[]; labels: number; labelLoops: number };
  /**
   * The motion kit landed (D1): the logical stage's motion slots are taken (unawaited) and each face of the shot on stage
   * gains its motion group, hidden until its source is stepped. Once; nothing waits on it.
   */
  setMotion(kit: ShotMotionKit): void;
  /**
   * A cue arrived on the bus (SH10, D8): its scene motion plays on the stage's targets, resolved now. A target that is
   * not on stage defers the whole cue to the end of the next build's `syncProps`, where it is applied or dropped. A
   * no-op until `setMotion` landed a kit with `sceneMotions`.
   */
  cue(e: CueEvent): void;
  /**
   * A pointer went down on the page (`true`) or came up (`false`) (SH10, D12 (b)): while one is down a cue's
   * prop-anchor geometry is dropped, so a stroke the player is drawing never lands on a surface that moved under it.
   */
  hold(on: boolean): void;
  /**
   * A line's talk (D5, B9): `char`'s face flaps, every other face stops and, unless the line is a thought, hears it (a
   * speaker not in the shot's cast is off-screen: nobody flaps, the faces hear). `char` null: narration, every face stops
   * and nobody is cued; with `offstage`, a named speaker with no face (`radio`, `voice`; B15), whom the faces hear. The
   * talk is held until its deadline (`forMs`, else the kit's max) or a `restore`: a group built meanwhile for its
   * speaker flaps for what is left of it (W1). Counts as activity, as `apply` and `restore` do.
   */
  talk(char: CharId | null, o?: { forMs?: number; think?: boolean; offstage?: boolean }): void;
  /** Blink members (`closed`) shown on a live texture since the executor was made (D8's counter, A13 (c)). */
  blinks?(): number;
  /** Kills every timeline, settles every pending apply, destroys every sprite and releases every `scene:*` holder. */
  destroy(): void;
}

export type ExecutorDeps<T> = {
  adapter: StageAdapter<T>;
  registry: AssetRegistry<T>;
  /** An asset id in the current chapter's manifest. */
  resolve(id: AssetId): Result<ImageEntry, AssetError>;
  /** Frames on demand: begin / end around every timeline, requestRender after every instant change. */
  loop: RenderLoop;
  /** The render resolution (characters are never upscaled above source px). */
  resolution: number;
  /** A visual skipped because its texture could not be had: logged by the caller, the story continues. */
  onSkip(e: AssetError): void;
  /**
   * A shot chapter's rigs (shots §5.1; null: a legacy chapter, drawn on sprites), whether new records load the half
   * tier (the overscan's k_dev) and - SH9, 05a §5.7 - the chapter's ambient rigs by bg, which a legacy chapter has
   * too, and its loop props by prop id. Absent: every chapter is legacy.
   */
  shots?: { rigs(): Rigs; half(): boolean; ambient?(): AmbientMap; loops?(): LoopMap };
  /**
   * A batch's window at its swap point (shots §5.8): the sweep that releases the old shot's holders has run. The swap
   * point is at black for `scene:` and `bg t=fade`, when the old root retires for a container-alpha `bg t=crossfade`,
   * right after the snapshot render for the exact dissolve, right after the build for any other batch, and at the
   * batch's end when it settles first. Once per batch with a window; never at `destroy()`, after which the scheduler
   * is destroyed too.
   */
  swapped?(w: StageWindow): void;
  /**
   * A sweep outside a swap point, or the end of a transition's target, released a holder or a reservation: room a
   * refused preload may now take.
   */
  released?(): void;
  /** The GPU generation (controller.ts): a target rendered under an older one lost its pixels in a context change. */
  gen?(): number;
  /** A shot was built before the motion kit landed: the controller retries a failed kit's import (D1, 05a:102). */
  wantMotion?(): void;
  /**
   * Reduced motion (SH7, D2): a camera move and a held camera's return land at their end; cuts, dissolves and the faces'
   * motion keep their time. Never through `instant`, which would end every transition.
   */
  reduced?: boolean;
  /**
   * Whether the loop is frozen (SH8, H4): read at every drive registration and at every reconcile; absent means not
   * frozen. The executor cannot read the loop's own flag - `addAmbient` adds a source and only then modes it.
   */
  frozen?(): boolean;
};
type Rigs = ReadonlyMap<BgId, ShotRig> | null;
/** A chapter's ambient rigs by bg (SH9, 05a §5.7): only the bgs whose own list is non-empty. */
type AmbientMap = ReadonlyMap<BgId, readonly AmbientRig[]>;
const EMPTY_AMBIENT: AmbientMap = new Map();
/** A chapter's loop props by prop id (SH9, 05a §5.7): the frame boxes of each prop's own atlas and its fps. */
type LoopMap = ReadonlyMap<PropId, PropLoopRig>;
const EMPTY_LOOPS: LoopMap = new Map();
/** The files an ambient rig's members sit in; `sway` is not built and names none. */
function rigFiles(r: AmbientRig): readonly AssetId[] {
  switch (r.kind) {
    case 'flicker':
      return [r.member.file];
    case 'loop':
      return r.frames.map((m) => m.file);
    case 'particles':
      return [r.sprite.file];
    default:
      return [];
  }
}
/** The distinct files of a bg's ambient rigs, in rig order. */
function ambientFiles(rigs: readonly AmbientRig[] | undefined): readonly AssetId[] {
  const out: AssetId[] = [];
  for (const r of rigs ?? []) {
    for (const f of rigFiles(r)) {
      if (!out.includes(f)) {
        out.push(f);
      }
    }
  }
  return out;
}
const ambientSlot = (file: AssetId): string => `ambient:${file}`;
/**
 * The slot under which an ambient member's file is held: the one that already names it where the stage has one (a shot
 * chapter's `sheet`, r1 F1), else the ambient's own. `slotsOf` never maps one file to two slots, so the first hit is
 * the only one and the member is drawn through the slot that holds its file - never through a second take of it.
 */
function slotForFile(want: ReadonlyMap<string, AssetId>, file: AssetId): string {
  for (const [slot, id] of want) {
    if (id === file) {
      return slot;
    }
  }
  return ambientSlot(file);
}

// ---------------------------------------------------------------------------------------------------------------
// The logical stage

const EMPTY: SceneSnapshot = Object.freeze({ bg: null, cg: null, chars: Object.freeze([]), props: Object.freeze([]) });

const charSlot = (c: CharId): string => `char:${c}`;
const propSlot = (p: PropId): string => `prop:${p}`;
const holderOf = (slot: string): string => `scene:${slot}`;
const slotOf = (holder: string): string => holder.slice('scene:'.length);

/**
 * Slot → asset id of a snapshot (STAGING-DSL §8 ids, as scripts/story/graph.ts maps commands). On a shot (its bg has a
 * rig) the plate, sheet and face slots are the shot view's (§5.2) and no character has a sprite slot; with `motion` (the
 * kit is set) its motion-only slots too (D3). With `ambient` (SH9, 05a §5.7) the bg's ambient members get a slot per
 * distinct file, and only where no other slot already maps to it.
 */
function slotsOf(s: SceneSnapshot, rigs: Rigs, motion = false, ambient: AmbientMap = EMPTY_AMBIENT): Map<string, AssetId> {
  // The brands are earned upstream: parseTags and the world decoder accept only ids the catalog lists.
  const rig = s.bg === null ? undefined : rigs?.get(s.bg);
  const out = rig === undefined ? new Map<string, AssetId>() : shotSlots(rig, s);
  if (rig !== undefined && motion) {
    for (const [slot, id] of motionSlots(rig, s)) {
      out.set(slot, id);
    }
  }
  if (rig === undefined && s.bg !== null) {
    out.set('bg', `bg/${s.bg}` as AssetId);
  }
  if (s.cg !== null) {
    out.set('cg', `cg/${s.cg}` as AssetId);
  }
  for (const c of rig === undefined ? s.chars : []) {
    out.set(charSlot(c.char), `char/${c.char}/${c.expr}` as AssetId);
  }
  for (const p of s.props) {
    out.set(propSlot(p.prop), `prop/${p.prop}` as AssetId);
  }
  // An ambient member's file is `sheet/<shot>` (the runtime decoder's own rule): it is held once, under the slot that
  // already names it where one does, else under a slot of its own.
  const held = new Set(out.values());
  for (const file of ambientFiles(s.bg === null ? undefined : ambient.get(s.bg))) {
    if (!held.has(file)) {
      out.set(ambientSlot(file), file);
      held.add(file);
    }
  }
  return out;
}

/** The world at rest: no camera move. */
const REST_WORLD: WorldDelta = Object.freeze({ x: 0, y: 0, scale: 1 });
const REST_CAM: CamState = Object.freeze({ kind: 'rest' });
/** SH10: what a cue tween writes at rest - an anchor's `motion` node, the camera term and a head term are identity. */
const REST_NODE: MotionNode = Object.freeze({ x: 0, y: 0, scale: 1, alpha: 1 });
const REST_TERM: WorldTerm = Object.freeze({ x: 0, y: 0 });
const REST_FACE: FaceTerm = Object.freeze({ nod: 0, shake: 0 });
/**
 * D12 (a): the cues that end a hosted device view - exactly `yields.ts`' `DropCue`. A `puzzle:*` cue is emitted only
 * while its frame is shown, so every other name proves a frame is shown.
 */
const FRAME_END_CUES: readonly PuzzleCue[] = ['solved', 'failed', 'closed'];
const sameWorld = (a: WorldDelta, b: WorldDelta): boolean => a.x === b.x && a.y === b.y && a.scale === b.scale;

/** The smallest box holding both (plate px). */
function unionBox(a: Box4, b: Box4): Box4 {
  const x = Math.min(a[0], b[0]);
  const y = Math.min(a[1], b[1]);
  return [x, y, Math.max(a[0] + a[2], b[0] + b[2]) - x, Math.max(a[1] + a[3], b[1] + b[3]) - y];
}

/**
 * The plate's lattice (05a §5.6): 25 x 47 vertices, vertex (i, j) at (i w / 24, j h / 46). Declared here, not read from
 * the kit's warp module: the mesh is asked for at a drive's registration whatever the kit carries.
 */
const PLATE_COLS = 25;
const PLATE_ROWS = 47;

/**
 * A CG has no rig: its framing and its slack are the room source's, and the world takes the whole drive (05a §5.4).
 */
const CG_RIG = { w: ROOM_SOURCE.w, h: ROOM_SOURCE.h } as ShotRig;

/**
 * A cast member's `anim:` state (05a §5.6, lane SH8): the nod's drop, the shake's rotation, the lean's scale, the
 * breath's gain and the tremble's amplitude. A batch's timelines tween it and the shot's drive reads it on every frame
 * it steps; it is identity at rest, and every motion ends at identity (CH D23).
 */
type Anim = { nod: number; shake: number; lean: number; breath: number; tremble: number };
const REST_ANIM: Anim = { nod: 0, shake: 0, lean: 1, breath: 1, tremble: 0 };
/**
 * `anim:` / `fx:` times and amplitudes (05a §5.6): the nod's 400 ms and the shake's two ±1.2 deg swings are the
 * plan's, the rest are SH8's defaults pending OQ12. Every motion ends at identity.
 */
const MOTION_MS: Readonly<Record<Motion, number>> = { nod: 400, shake: 800, lean_in: 800, lean_back: 800, sigh: 3_800, tremble: 600, hop: 400, bounce: 600 };
const NOD_PX = 6;
const SHAKE_RAD = (1.2 * Math.PI) / 180;
const LEAN_SCALE = 0.02;
const SIGH_GAIN = 3;
const TREMBLE_PX = 1;
const TREMBLE_HZ = 8;
const HOP_PX = 24;
const BOUNCE_PX = 12;
const FX_MS: Readonly<Record<'shake' | 'flash', number>> = { shake: 400, flash: 300 };
/** The `fx: shake` jitter of the world container: a decaying oscillation, in stage px. */
const FX_SHAKE_PX = 6;
const FX_SHAKE_HZ = 12;

/** The same expression for the same characters. */
function sameFaces(a: ReadonlyMap<CharId, ExprId>, b: ReadonlyMap<CharId, ExprId>): boolean {
  return a.size === b.size && [...a].every(([c, x]) => b.get(c) === x);
}

function find<K extends VisualCommand['kind']>(
  cmds: readonly VisualCommand[],
  kind: K,
): Extract<VisualCommand, { kind: K }> | undefined {
  return cmds.find((c): c is Extract<VisualCommand, { kind: K }> => c.kind === kind);
}

/**
 * The end state of a batch (§7 order): scene clears, bg replaces (and clears props), hides, shows, faces, cam, cg,
 * props. The camera holds until the next cut: a scene or a bg resets it to rest, the absent key (a stage without a
 * move stays byte-identical in snapshots and saves); then the batch's cam sets it, a pull back to rest. On a shot
 * chapter (`shot`) `chars` holds the faces: a face sets its character's expression, on stage or not (STAGING-DSL §14.2).
 */
export function reduce(s: SceneSnapshot, cmds: readonly VisualCommand[], shot = false): SceneSnapshot {
  let { bg, cg, cam } = s;
  let chars = [...s.chars];
  let props = [...s.props];
  const scene = find(cmds, 'scene');
  if (scene !== undefined) {
    bg = scene.bg;
    cg = null;
    chars = [];
    props = [];
    cam = undefined;
  }
  const bgCmd = find(cmds, 'bg');
  if (bgCmd !== undefined) {
    bg = bgCmd.bg;
    props = [];
    cam = undefined;
  }
  for (const c of cmds) {
    if (c.kind === 'hide') {
      chars = c.char === 'all' ? [] : chars.filter((x) => x.char !== c.char);
    }
  }
  for (const c of cmds) {
    if (c.kind === 'show') {
      const i = chars.findIndex((x) => x.char === c.char);
      const shown = i >= 0 ? chars[i] : undefined;
      const next = { char: c.char, expr: c.expr, at: c.at ?? shown?.at ?? 'center' };
      if (shown === undefined) {
        chars.push(next);
      } else {
        chars[i] = next;
      }
    }
  }
  // Shots plan §3.1 step 3: a face changes the expression of a character on stage (slot and z-order kept); a face
  // of a character not on stage changes nothing, except on a shot chapter, where it adds the face.
  for (const c of cmds) {
    if (c.kind === 'face') {
      const on = chars.some((x) => x.char === c.char);
      chars = on || !shot ? chars.map((x) => (x.char === c.char ? { ...x, expr: c.expr } : x)) : [...chars, { char: c.char, expr: c.expr, at: 'center' }];
    }
  }
  const camCmd = find(cmds, 'cam');
  if (camCmd !== undefined) {
    cam = camCmd.cam.kind === 'pull' ? undefined : camCmd.cam;
  }
  const cgCmd = find(cmds, 'cg');
  if (cgCmd !== undefined) {
    cg = cgCmd.cg;
  }
  const propsCmd = find(cmds, 'props');
  if (propsCmd !== undefined) {
    // Keyed by anchor and prop (RULINGS 245 Q8): one prop id at two anchors is two placements, and a base and its
    // patches share their anchor's key.
    const byAnchor = new Map(propsCmd.props.map((p) => [`${p.at ?? p.prop}\n${p.prop}`, p]));
    props = [...byAnchor.values()];
  }
  return { bg, cg, chars, props, ...(cam && { cam }) };
}

/** A snapshot's own copy; the camera key only when it is set, so a restore and every snapshot keep it as read. */
const copy = (s: SceneSnapshot): SceneSnapshot => ({
  bg: s.bg,
  cg: s.cg,
  chars: [...s.chars],
  props: [...s.props],
  ...(s.cam && { cam: s.cam }),
});

// ---------------------------------------------------------------------------------------------------------------
// The executor

type Hold<T> = Promise<Result<TextureHandle<T>, AssetError>>;
/**
 * A hold entry: the acquire, and the handle of the record it is bound to (identity rule item 2): the live record `take`
 * joined, read by `registry.current` right after the acquire, else the handle the acquire resolved with; null until
 * then, and for a take that could not acquire. `failed`: the acquire settled with an error (a resolve miss is the
 * manifest's and never is), the only entry a face change may take again (lane SH6 B2).
 */
type Held<T> = { readonly hold: Hold<T>; bound: TextureHandle<T> | null; failed: boolean };
type View<T> = { readonly slot: string; readonly handle: TextureHandle<T>; readonly sprite: SpriteRef };
/**
 * A part of a shot root (shots §5.1): a face's expression group (`expr`), its detached locks or a figure (null), one node
 * over the plate whose sprites draw frames of the records their views hold (the sheet, the face file). `area`: the
 * union of its sprites' plate boxes (a face patch covers it, S15). A plane of the shot is one too (`plane`), so it
 * lives and dies with the root exactly as a part does.
 */
/**
 * A hair lock of a face's part (S18): the sprite that draws it, the frame it draws, its box and its root pivot, and the
 * mesh the drive made for it - null until the drive's first step, so a stage with no drive (a frozen loop) draws the
 * lock as the sprite it is.
 */
type HairLock<T> = { readonly view: View<T>; readonly frame: T; readonly box: Box4; readonly pivot: readonly [number, number]; mesh: MeshRef | null };
type Part<T> = {
  readonly char: CharId;
  readonly expr: ExprId | null;
  readonly group: GroupRef;
  readonly views: readonly View<T>[];
  readonly locks: readonly HairLock<T>[];
  readonly area: Box4;
  /**
   * A plane of the shot (05a §5.1, §5.4): its declared depth, the node its parallax is written on (its own, or the
   * anchor's `depth` node for a front plane), and whether it is a front one.
   */
  readonly plane?: { readonly depth: number; readonly shift: GroupRef; readonly front: boolean };
};
/**
 * One face's change on a shot root (K7, S15): the group it leaves (`out` destroys it, once) and the group it shows (none:
 * back to the rest the plate shows), over `ms`.
 */
type FaceSwap<T> = { readonly old: Part<T> | undefined; readonly next: Part<T> | undefined; readonly out: (() => void) | undefined; readonly ms: number };
/**
 * One motion member of a face's group: its plan role, its index among the group's mouths (talk), the sprite drawing its
 * frame of the record its own slot holds (D3), and whether it shows.
 */
type MotionMember<T> = { readonly role: MotionPlan['role']; readonly index: number; readonly view: View<T>; shown: boolean };
/**
 * A face's motion (D3, D5): the members of its drawn expression's set in one node over the shot root's content, above
 * the face's part; its animator; and `off`, its source's removal from the loop.
 */
type MotionGroup<T> = {
  readonly root: BackdropView<T>;
  readonly char: CharId;
  readonly expr: ExprId;
  readonly node: GroupRef;
  readonly members: readonly MotionMember<T>[];
  readonly animator: FaceAnimator;
  off: () => void;
};
/**
 * A shot's drive (SH8, 05a §5.4): its source's removal from the loop and the plate mesh it writes, for the shot root
 * whose groups keep it alive. `fields`: the rig's warp fields, decoded once on the first step.
 */
type ShotDrive<T> = { readonly root: BackdropView<T>; off: () => void; mesh: MeshRef | null; fields: WarpFields | undefined };
/** The kit's warp fields, without importing the lazy motion directory for a value. */
type WarpFields = ReturnType<NonNullable<ShotMotionKit['warp']>['warpFields']>;
/** A group is built only with its eyes and brows (C3); the joint pair and the mouths are drawn when live. */
const REQUIRED: ReadonlySet<MotionPlan['role']> = new Set(['accent', 'blink.half', 'blink.closed']);
/** A planned motion member whose own slot's record is live, with its frame. */
type LiveMember<T> = { readonly p: MotionPlan; readonly slot: string; readonly h: TextureHandle<T>; readonly frame: T };
/** A bg or a CG in its own anchor (a crossfade holds two); a shot's bg is its root, with its parts by key. */
type BackdropView<T> = View<T> & { readonly node: AnchorRef; readonly shot?: { readonly rig: ShotRig; readonly parts: Map<string, Part<T>>; readonly anims: readonly Anim[] } };
/**
 * A backdrop's ambient members (SH9, 05a §5.7): the node over its content (one per class present) and one entry per rig, with the sprites that
 * rig drew and the removers of the sources that write them (the remover is always called, so `ambientSources` is the
 * leak check). `pending`: a rig was left out because a file it needs was not live at its build, so `syncAmbient`
 * builds it - and only it - when the file lands (r1 F0, r2 G2): a live rig's sprite and source are never destroyed
 * for another rig's wait. `tries`: the sync points that re-attempted it; `stuck`: given up, with one diagnostic
 * (r2 G2's bound for a file that never lands). `live`: every file it needs was live at the previous sync point
 * (SH9f), so the bound is re-armed once on that edge and a build that keeps throwing never loops.
 */
type AmbientRigPart<T> = { readonly rig: AmbientRig; readonly node: GroupRef; views: View<T>[]; offs: Array<() => void>; pending: boolean; tries: number; stuck: boolean; live: boolean };
type AmbientPart<T> = { readonly nodes: readonly GroupRef[]; readonly rigs: readonly AmbientRig[]; readonly built: readonly AmbientRigPart<T>[] };
/**
 * A loop prop's frames (SH9, 05a §5.7): the node in its anchor's `content`, one sprite per frame box of the prop's own
 * atlas, the rig they were cut from and the remover of the source that steps them (null until the kit has landed).
 */
type PropLoop = { readonly node: GroupRef; readonly sprites: readonly SpriteRef[]; readonly rig: PropLoopRig; off: (() => void) | null };
/** The slot's live handle for a shot part, or undefined (its record is not live: the part is not drawn). */
type HandleOf<T> = (slot: string) => TextureHandle<T> | undefined;
type Fade = (on: GroupRef, from: number, to: number, ms: number, onEnd?: () => void) => void;
type CharView<T> = { readonly char: CharId; readonly group: GroupRef; at: Slot; view: View<T> };
/** `box`: where the sprite was last placed, in stage px (propRects). */
type PropView<T> = View<T> & { readonly prop: PropId; readonly part: 'base' | 'patch'; rect: Rect; box: Box };
/**
 * Props at one anchor key (`at`, else the prop: E-P1). `rect`: the rect it was created for, its origin for life;
 * `views`: its art in `content` order, the base under its patches.
 */
type PropAnchor<T> = { readonly node: AnchorRef; readonly rect: Rect; views: PropView<T>[] };
/** A visual on its way out: destroyed when its transition ends, when its batch finishes, or by destroy(). */
type Retiree<T> = { readonly views: readonly View<T>[]; readonly group: GroupRef | null; readonly locks: readonly HairLock<T>[]; readonly content: GroupRef | null };
/** A generated label record the model holds: its id and the handle it is bound to (the registry's identity rule). */
type LabelRec<T> = { readonly id: GeneratedId; readonly handle: TextureHandle<T> };
/**
 * A label view: the node in its anchor's `content`, the sprite in it, and the record it draws. `tc0` is the shimmer's
 * phase origin (the loop's `tc` at the first step after the view became masked; null until then) and `alpha` the
 * sprite's alpha as the shimmer last wrote it.
 */
type LabelView<T> = {
  /** A bg label's own depth node under the anchor's `content` (per-player §6.2 "With shots"); null on a prop anchor. */
  readonly depth: GroupRef | null;
  readonly node: GroupRef;
  readonly sprite: SpriteRef;
  readonly content: GroupRef;
  readonly rec: LabelRec<T>;
  tc0: number | null;
  alpha: number;
};
/**
 * One label of the model, keyed by (room, id): what it draws, the record it holds, and the view it has on stage. A
 * view always draws `rec` (`view.rec === rec` while a view is attached), so a crossfade takes the old view out before
 * the record changes.
 */
type LabelEntry<T> = {
  readonly key: string;
  readonly room: RoomId;
  readonly id: string;
  /** Its own holder (`scene:label:#<n>`), minted per entry: two rooms' labels with one text never share a holder. */
  readonly holder: string;
  /** The bg its command named: a batch that leaves another bg on stage drops the entry (no label waits across a cut). */
  bg: BgId;
  on: 'bg' | AnchorKey;
  rect: Rect;
  style: LabelStyleId;
  text: string;
  masked: boolean;
  /** The record it draws; null while it holds none (its anchor left the stage, or its draw failed). */
  rec: LabelRec<T> | null;
  /** The view on stage; null while its anchor is not on stage - the label then waits in the model. */
  view: LabelView<T> | null;
  /** The fade-in a pending attach uses (a changed text's own crossfade); null: the batch's state crossfade. */
  fadeMs: number | null;
};
/** A label record a batch took at enqueue, before it builds, and whether the model adopted it. */
type LabelTake<T> = { readonly key: string; readonly holder: string; readonly id: GeneratedId; readonly hold: Hold<T>; adopted: boolean };
/**
 * A label view on its way out: a crossfade's old view, a removed label, or a view whose anchor changed. Every leaving
 * view owns one ref of the record it draws - taken over from the entry, or its own when the entry keeps the record -
 * and gives it back when it is dropped, so the executor's count never reaches zero while a view draws.
 */
type Leaving<T> = { readonly view: LabelView<T>; readonly holder: string };
type Timeline = ReturnType<typeof gsap.timeline>;
/**
 * A cue tween in flight (SH10, D10): the group whose drop sweeps it (null for the camera and head terms), its timeline
 * and the write that puts what it animates back at rest.
 */
type CueTween = { readonly owner: GroupRef | null; readonly tl: Timeline; readonly rest: () => void };
/** A resolved cue target: the proxy its tween writes, the write that flushes it and the rest it goes back to. */
type CueSlot = {
  readonly key: string;
  readonly owner: GroupRef | null;
  readonly proxy: MotionNode | WorldTerm | FaceTerm;
  readonly flush: () => void;
  readonly zero: MotionNode | WorldTerm | FaceTerm;
};
/** A live transition target: its sprite, its reservation and the GPU generation it was rendered under. */
type Flat = { readonly ref: FlatRef; readonly rid: ReservationId; readonly gen: number };
type Batch<T> = {
  readonly cmds: readonly VisualCommand[];
  readonly target: SceneSnapshot;
  /** The rigs the batch was reduced under, so it builds with them across a setChapter. */
  readonly rigs: Rigs;
  /** The ambient rigs the batch was reduced under, beside `rigs` (SH9). */
  readonly ambient: AmbientMap;
  /** The textures this batch takes: slots whose asset id differs from the previous logical stage. */
  readonly takes: ReadonlyMap<string, Hold<T>>;
  /** The label records this batch takes (per-player §6.2), awaited with `takes` before it builds. */
  readonly labelTakes: ReadonlyMap<string, LabelTake<T>>;
  instant: boolean;
  tl: Timeline | null;
  finished: boolean;
  /** The window to report at the swap point; null once reported, or for a batch without one. */
  window: StageWindow | null;
  readonly done: Promise<void>;
  readonly settle: () => void;
};

export function createExecutor<T>(deps: ExecutorDeps<T>): Executor<T> {
  const { registry, resolve, loop, resolution, onSkip } = deps;
  let adapter = deps.adapter;
  let logical: SceneSnapshot = EMPTY;
  /** The rigs `logical` was reduced under. */
  let logicalRigs: Rigs = null;
  /** The ambient rigs `logical` was reduced under (SH9, 05a §5.7). */
  let logicalAmbient: AmbientMap = EMPTY_AMBIENT;
  /** holder → asset id → the acquire, for every texture the executor holds (one release per (holder, id)). */
  const holds = new Map<string, Map<AssetId, Held<T>>>();
  /** The ambient members of the backdrops that carry them (SH9, 05a §5.7). */
  const ambients = new Map<BackdropView<T>, AmbientPart<T>>();
  /** The loop props' frames and sources, by the view whose prop they draw (SH9, 05a §5.7). */
  const propLoops = new Map<View<T>, PropLoop>();
  /** A loop prop's source leaves the loop and its frames go with the view (SH9). */
  const dropPropLoop = (v: View<T>): void => {
    const l = propLoops.get(v);
    if (l === undefined) {
      return;
    }
    propLoops.delete(v);
    l.off?.();
    l.sprites.forEach((s) => adapter.destroy(s));
    adapter.dropGroup(l.node);
  };
  const unfinished: Batch<T>[] = [];
  const active = new Set<Timeline>();
  const retiring = new Set<Retiree<T>>();
  let chain: Promise<void> = Promise.resolve();
  let destroyed = false;
  let fxAlpha = 0;
  // What the stage shows (a skipped visual is absent here while the logical stage names it).
  let bg: BackdropView<T> | null = null;
  let cg: BackdropView<T> | null = null;
  const chars = new Map<CharId, CharView<T>>();
  /** Prop anchors by key, in the last props command's order (E-P7): every pass over them walks the draw order. */
  const anchors = new Map<string, PropAnchor<T>>();
  /** The live transition targets (one batch builds at a time, so they are the running batch's). */
  const flats = new Set<Flat>();
  let flatRefused = 0;
  /** B2 (W1): the face slots taken again since the shot on stage was entered; each at most once per entry. */
  const retaken = new Set<string>();
  /** The drawn camera (S20): the world's delta as last written, and the move the last built batch framed. */
  let world: WorldDelta = REST_WORLD;
  /** An `fx: shake` in flight (stage px), drawn on top of the camera's world; zero at rest (CH D23). */
  let shake = { x: 0, y: 0 };
  /** The drive's world part (05a §5.4, stage px), drawn on top of the camera's world; zero while no drive steps. */
  let drift = { x: 0, y: 0 };
  /** SH10 (D8, D10): the camera term a cue writes, drawn on top of the camera's world; zero at rest. */
  const cueWorld: WorldTerm = { x: 0, y: 0 };
  /** The head term a cue writes per cast member (plate px), added to the plateau affine (D4); zero at rest. */
  const cueFaces = new Map<CharId, FaceTerm>();
  /** The cue tweens in flight, keyed by the node they write. */
  const cueTweens = new Map<string, CueTween>();
  /** The cues whose target was not on stage at `cue(e)`: applied or dropped at the end of the next build's `syncProps`. */
  const pendingCues: Array<{ readonly e: CueEvent; readonly id: SceneMotionId }> = [];
  /** `stats()` (RULING 124 b): the tweens started and the distinct keys requested since the executor was made. */
  let cueTweensStarted = 0;
  const cueTargets: MotionTarget[] = [];
  /** D11 / D12: the held-anchor guard's two signals - a device view is hosted, and a pointer is down on the page. */
  let frameOpen = false;
  let pointerHeld = false;
  let drawnCam: CamState = REST_CAM;
  /** The motion kit once it landed (D1): until then faces stay at rest and no motion slot is taken. */
  let kit: ShotMotionKit | null = null;
  /** The motion groups of the shot on stage, by character. */
  const groups = new Map<CharId, MotionGroup<T>>();
  let blinks = 0;
  /** The current talk (W1): its speaker, whether it is a thought, and when it started (loop time) for how long. */
  let talking: { readonly char: CharId; readonly think: boolean; readonly at: number; readonly forMs: number | undefined } | null = null;
  /** The slots of a stage, its motion-only ones included once the kit is set, and its ambient ones (SH9). */
  const slots = (s: SceneSnapshot, rigs: Rigs, ambient: AmbientMap = EMPTY_AMBIENT): Map<string, AssetId> => slotsOf(s, rigs, kit !== null, ambient);

  /** The record behind `h` has ended (failed its revive): the registry no longer names this handle (identity rule). */
  const ended = (h: TextureHandle<T>): boolean => registry.current(h.id) !== h;
  const deadBound = (held: Held<T>): boolean => held.bound !== null && ended(held.bound);

  const take = (slot: string, id: AssetId): Hold<T> => {
    const holder = holderOf(slot);
    let byId = holds.get(holder);
    if (byId === undefined) {
      byId = new Map();
      holds.set(holder, byId);
    }
    const have = byId.get(id);
    if (have !== undefined) {
      return have.hold;
    }
    const entry = resolve(id);
    if (!entry.ok) {
      byId.set(id, { hold: Promise.resolve(entry), bound: null, failed: false });
      return Promise.resolve(entry);
    }
    const hold = registry.acquire(id, holder, { entry: entry.value, priority: 'visible' });
    const held: Held<T> = { hold, bound: registry.current(id), failed: false };
    void hold.then((r) => {
      if (r.ok && held.bound === null) {
        held.bound = r.value;
      }
      held.failed = !r.ok;
    });
    byId.set(id, held);
    return hold;
  };
  /**
   * Takes a slot for a batch. A talk file, a motion-only slot and an ambient file are motion, never awaited (shots §5.2,
   * D3; r1 F0): each is held under its own holder (`scene:talk:<c>`, `scene:motion:<file>`, `scene:ambient:<file>`)
   * from the batch on and kept out of `takes`, so its load never delays a line; its landing builds the motion that
   * waited for it (D5) - the ambient through `syncAmbient`, which rebuilds a part whose file was not live at its build.
   */
  const takeFor = (takes: Map<string, Hold<T>>, slot: string, id: AssetId): void => {
    const hold = take(slot, id);
    if (slot.startsWith('talk:') || slot.startsWith('motion:') || slot.startsWith('ambient:')) {
      landing(slot, id, hold);
    } else {
      takes.set(slot, hold);
    }
  };
  /** An unawaited take's landing: the groups follow, while the entry is still the one taken (no later re-take). */
  const landing = (slot: string, id: AssetId, hold: Hold<T>): void => {
    const held = holds.get(holderOf(slot))?.get(id);
    void hold.then(() => {
      if (held !== undefined && holds.get(holderOf(slot))?.get(id) === held) {
        syncMotion(id);
      }
    });
  };

  /** A shot root's part views (none for a legacy backdrop). */
  const partViews = (v: BackdropView<T>): View<T>[] => [...(v.shot?.parts.values() ?? [])].flatMap((p) => p.views);
  /** A backdrop's ambient sprites (SH9, 05a §5.7). */
  const ambientViews = (v: BackdropView<T>): readonly View<T>[] => ambients.get(v)?.built.flatMap((b) => b.views) ?? [];
  const shownViews = (): View<T>[] => {
    const out: View<T>[] = [];
    if (bg !== null) {
      out.push(bg, ...partViews(bg), ...ambientViews(bg));
    }
    if (cg !== null) {
      out.push(cg);
    }
    for (const cv of chars.values()) {
      out.push(cv.view);
    }
    for (const a of anchors.values()) {
      out.push(...a.views);
    }
    for (const r of retiring) {
      out.push(...r.views);
    }
    for (const g of groups.values()) {
      out.push(...g.members.map((m) => m.view));
    }
    return out;
  };

  /**
   * Releases every held (holder, id) that the stage no longer shows and no batch still targets. A slot whose asset id
   * is unchanged is never released, so a command naming the asset already in its slot keeps its texture (critique W1).
   * True when it released a holder.
   */
  const sweep = (): boolean => {
    let freed = false;
    const keep = new Set<string>();
    const add = (slot: string, id: AssetId): void => {
      keep.add(`${holderOf(slot)}\n${id}`);
    };
    for (const [slot, id] of slots(logical, logicalRigs, logicalAmbient)) {
      add(slot, id);
    }
    for (const b of unfinished) {
      for (const [slot, id] of slots(b.target, b.rigs, b.ambient)) {
        add(slot, id);
      }
    }
    for (const v of shownViews()) {
      add(v.slot, v.handle.id);
    }
    for (const [holder, byId] of holds) {
      for (const [id, held] of [...byId]) {
        if (!keep.has(`${holder}\n${id}`)) {
          byId.delete(id);
          // An entry bound to an ended record holds nothing; a release by id would act on a newer record of the id.
          if (!deadBound(held)) {
            registry.release(id, holder);
            freed = true;
          }
        }
      }
      if (byId.size === 0) {
        holds.delete(holder);
      }
    }
    return freed;
  };
  /**
   * A sweep, then the batch's window reported once (its swap point, D9); without a window to report, a sweep that
   * released a holder reports the release. The swap's own release is not reported: `want` plans the whole window.
   */
  const sweepFor = (b: Batch<T>): void => {
    const w = b.window;
    b.window = null;
    const freed = sweep();
    if (w !== null) {
      deps.swapped?.(w);
    } else if (freed) {
      deps.released?.();
    }
  };
  /** The swap point of a batch whose window is not reported yet. */
  const swap = (b: Batch<T>): void => {
    if (b.window !== null) {
      sweepFor(b);
    }
  };

  /**
   * One transition target (shots §5.5 step 1; CH D14, D15): `plan.bytes` reserved under `holder` in the transient band,
   * then the world rendered once into it; null (the caller falls back, counted) when the stage draws no target, the
   * reservation is refused or the render gate is closed.
   */
  const makeFlat = (holder: string, plan: FlatPlan, place: FlatPlace): Flat | null => {
    if (adapter.flatten !== undefined) {
      const r = registry.reserve(holder, plan.bytes);
      if (r.ok) {
        let ref: FlatRef | null;
        try {
          ref = adapter.flatten(plan, place);
        } catch (e) {
          // SH7 (D9, r1 M2): a stage that throws in its render leaves no reservation behind the failed batch.
          registry.unreserve(r.value);
          throw e;
        }
        if (ref !== null) {
          const f: Flat = { ref, rid: r.value, gen: deps.gen?.() ?? 0 };
          flats.add(f);
          return f;
        }
        registry.unreserve(r.value);
      }
    }
    flatRefused += 1;
    return null;
  };
  /**
   * A target's end, once: its sprite and target freed by the adapter that made it (a rebind completes first), its
   * reservation returned, and the room reported (T6) unless the executor is being destroyed (review O4).
   */
  const dropFlat = (f: Flat, report = true): void => {
    if (!flats.delete(f)) {
      return;
    }
    adapter.dropTarget?.(f.ref);
    registry.unreserve(f.rid);
    if (report) {
      deps.released?.();
    }
  };

  /** The sprite only: its texture stays held until sweep() finds the (holder, id) unused. */
  const destroyView = (v: View<T>): void => {
    dropPropLoop(v);
    adapter.destroy(v.sprite);
  };
  /** A part's lock meshes, off the adapter that made them (the ledger counts the mesh family down on that). */
  const dropLocks = (group: GroupRef, locks: readonly HairLock<T>[]): void => {
    for (const l of locks) {
      if (l.mesh !== null) {
        adapter.dropMesh?.(group, l.mesh);
        l.mesh = null;
      }
    }
  };
  /** A part's sprites, then its lock meshes, then its node. */
  const destroyPart = (p: Part<T>): void => {
    p.views.forEach(destroyView);
    dropLocks(p.group, p.locks);
    adapter.dropGroup(p.group);
  };
  /** A shot root's motion groups and parts first, then the sprite, then its anchor (dropGroup's order). */
  const destroyBackdrop = (v: BackdropView<T>): void => {
    dropMotionOf(v);
    dropAmbientViews(v);
    v.shot?.parts.forEach(destroyPart);
    v.shot?.parts.clear();
    destroyView(v);
    dropLabelViews(v.node.content);
    sweepCues(v.node.anchor);
    adapter.dropGroup(v.node.anchor);
  };
  /** Its sprites and its labels' views, then the anchor. */
  const destroyAnchor = (a: PropAnchor<T>): void => {
    a.views.forEach(destroyView);
    dropLabelViews(a.node.content);
    sweepCues(a.node.anchor);
    adapter.dropGroup(a.node.anchor);
  };
  const retireNow = (r: Retiree<T>): void => {
    if (!retiring.delete(r)) {
      return;
    }
    for (const v of r.views) {
      destroyView(v);
    }
    if (r.group !== null) {
      // A label view is a child of its anchor's `content`: it dies before the anchor is dropped.
      if (r.content !== null) {
        dropLabelViews(r.content);
      }
      sweepCues(r.group);
      dropLocks(r.group, r.locks);
      adapter.dropGroup(r.group);
    }
  };
  /** Moves visuals off the stage model; the returned function destroys them (once). `content`: an anchor's, when it has labels. */
  const retire = (views: readonly View<T>[], group: GroupRef | null, locks: readonly HairLock<T>[] = [], content: GroupRef | null = null): (() => void) => {
    const r: Retiree<T> = { views, group, locks, content };
    retiring.add(r);
    return () => retireNow(r);
  };
  /**
   * A backdrop with its shot's parts (each part before the root, so no node is dropped over a live sprite); its motion
   * groups go now, at the change's start (O2), not with the root's fade.
   */
  const retireBackdrop = (v: BackdropView<T>): (() => void) => {
    dropMotionOf(v);
    const parts = [...(v.shot?.parts.values() ?? [])].map((p) => retire(p.views, p.group, p.locks));
    // The ambient's sprites retire with the root, as its parts do; its sources are already gone.
    const a = ambients.get(v);
    if (a !== undefined) {
      ambients.delete(v);
    }
    const ambient = a === undefined ? [] : a.nodes.map((n) => retire(a.built.filter((b) => b.node === n).flatMap((b) => b.views), n));
    const root = retire([v], v.node.anchor, [], v.node.content);
    return () => {
      parts.forEach((f) => f());
      ambient.forEach((f) => f());
      root();
    };
  };

  // ---------------------------------------------------------------------------------------------------------------
  // Motion groups (lane SH7, D3, D5): one per face of the shot on stage once the kit is set, built hidden at the next
  // point where no batch is unfinished, so no member of one expression shows while another's set does (O2, W5).

  /** The group's sprites, its node and its source; the textures stay held until sweep() finds them unused. */
  const dropMotion = (g: MotionGroup<T>): void => {
    if (groups.get(g.char) !== g) {
      return;
    }
    groups.delete(g.char);
    g.off();
    g.members.forEach((m) => destroyView(m.view));
    adapter.dropGroup(g.node);
    // The shot's drive goes when its last group does.
    reconcileDrive(g.root);
  };
  /** The ambient sources of `v` leave the loop; its sprites and node stay until the view is destroyed or retired. */
  const dropAmbientSources = (v: BackdropView<T>): void => {
    const a = ambients.get(v);
    if (a === undefined) {
      return;
    }
    for (const b of a.built) {
      for (const off of b.offs) {
        off();
      }
      b.offs.length = 0;
    }
  };
  /** The ambient's sprites and node, with the view (its sources are already gone). */
  const dropAmbientViews = (v: BackdropView<T>): void => {
    const a = ambients.get(v);
    if (a === undefined) {
      return;
    }
    ambients.delete(v);
    for (const b of a.built) {
      b.views.forEach(destroyView);
    }
    for (const n of a.nodes) {
      adapter.dropGroup(n);
    }
  };
  const dropMotionOf = (v: BackdropView<T>): void => {
    for (const g of [...groups.values()]) {
      if (g.root === v) {
        dropMotion(g);
      }
    }
    // A detached lock can keep the drive alive after its last expression animator has left.
    dropDrive(v);
    // The backdrop's ambient sources go now, at the change's start, as its motion groups do.
    dropAmbientSources(v);
  };

  // Legacy shots own their drive through the live motion groups. A detached lock keeps it through expression changes.
  const drives = new Map<BackdropView<T>, ShotDrive<T>>();
  const hasLiveGroup = (root: BackdropView<T>): boolean => [...groups.values()].some((g) => g.root === root);
  /**
   * A suspended or removed drive releases its plate mesh (RULING 85 b). With `restore`,
   * the plate sprite draws again and every node only the drive writes goes back to rest - not on a rebuild, whose
   * adapter's display objects are already gone.
   */
  const releaseDriveMesh = (have: ShotDrive<T>, restore: boolean): void => {
    const root = have.root;
    drift = { x: 0, y: 0 };
    pushWorld();
    if (have.mesh !== null) {
      adapter.dropMesh?.(root.node.content, have.mesh);
      have.mesh = null;
      if (restore) {
        adapter.set(root.sprite, { alpha: 1 });
      }
    }
    if (restore) {
      // The drive is the only writer of these nodes (review r1 I1): a head node's affine, a plane's shift node and a
      // prop anchor's depth node go back to the rest their build left, or the layers keep their last offset against
      // an unwarped plate. A kit without the warp math wrote none of them.
      const w = kit?.warp;
      if (w !== undefined) {
        for (const [key, p] of root.shot?.parts ?? []) {
          if (p.plane !== undefined) {
            adapter.set(p.plane.shift, { x: 0, y: 0 });
          }
          if (key.startsWith('hair:')) {
            dropLocks(p.group, p.locks);
            for (const l of p.locks) {
              adapter.set(l.view.sprite, { alpha: 1 });
            }
          }
          if (p.expr !== null || key.startsWith('hair:')) {
            adapter.matrix?.(p.group, w.IDENTITY);
          }
        }
        for (const g of groups.values()) {
          if (g.root === root) {
            adapter.matrix?.(g.node, w.IDENTITY);
          }
        }
        for (const a of anchors.values()) {
          adapter.set(a.node.depth, { x: 0, y: 0 });
        }
      }
    }
  };
  const dropDrive = (root: BackdropView<T>, restore = true): void => {
    const have = drives.get(root);
    if (have !== undefined) {
      drives.delete(root);
      have.off();
      releaseDriveMesh(have, restore);
    }
  };
  /**
   * A frame's motion (05a §5.6): every cast member's idle state at `tc` - breathing 0.006 on 3.8 s, sway 0.35 deg on
   * 7.3 s, SH8's defaults - scaled by its `anim:` state, and that state as the head motion.
   */
  const motionOf = (anims: readonly Anim[], tc: number, faces: readonly FaceTerm[]) => ({
    idle: anims.map((a) => ({
      breath: 1 + 0.006 * a.breath * Math.sin((2 * Math.PI * tc) / 3_800),
      sway: ((0.35 * Math.PI) / 180) * Math.sin((2 * Math.PI * tc) / 7_300),
      dy: a.tremble * Math.sin((2 * Math.PI * TREMBLE_HZ * tc) / 1_000),
      lean: a.lean,
    })),
    head: anims.map((a, i) => ({ nod: a.nod + (faces[i]?.nod ?? 0), shake: a.shake + (faces[i]?.shake ?? 0) })),
  });
  /**
   * Fork 6: the depth list - one entry per `depth` node with the plate px point its depth is read at. Prop anchors
   * today; decor and labels join it here, with no new level in the anchor chain.
   */
  const depthList = (size: Size, f: StageXform): Array<{ readonly node: GroupRef; readonly x: number; readonly y: number }> => [
    ...[...anchors.values()].map((a) => {
      const b = propPlacement(size, a.rect);
      return { node: a.node.depth, x: (b.x + b.w / 2 - f.x) / f.k, y: (b.y + b.h / 2 - f.y) / f.k };
    }),
    // A bg label's own depth node, at the grid depth of its rect centre - the label is placed in plate px, so its
    // centre needs no framing (per-player §6.2 "With shots", R-S1).
    ...[...labels.values()].flatMap((e) => {
      const v = e.view;
      if (v === null || v.depth === null) {
        return [];
      }
      return [{ node: v.depth, x: e.rect[0] + e.rect[2] / 2, y: e.rect[1] + e.rect[3] / 2 }];
    }),
  ];
  /**
   * One frame of the drive (05a §5.4, §5.6): the world's part of the drift, the plate's lattice, every head node's
   * affine, every plane's and prop's depth node, every hair lock's bend.
   */
  const writeDrive = (d: ShotDrive<T>, tc: number): void => {
    const w = kit?.warp;
    const shot = d.root.shot;
    if (w === undefined || shot === undefined) {
      return;
    }
    const motion = motionOf(shot.anims, tc, shot.rig.cast.map((m) => cueFaces.get(m.char) ?? REST_FACE));
    const fields = (d.fields ??= w.warpFields(shot.rig));
    d.mesh?.write(w.latticeOffsets(fields, motion, PLATE_COLS, PLATE_ROWS));
    // The drift: one drive c(t) in CSS px - the world takes its g0 part, every layer the rest by depth.
    const drive = shot.rig.frame === 'room' ? w.DRIVE_ROOM : w.DRIVE_SHOT;
    const c = w.driveCenter(drive, tc);
    const size = adapter.size();
    const f = restFraming(shot.rig, size, resolution, deps.shots?.half() ?? false);
    drift = driveWorld(shot.rig, size, f, c, drive.g0);
    pushWorld();
    for (const [i, m] of shot.rig.cast.entries()) {
      if (m.face === null && !m.detachedHair) {
        continue;
      }
      // The head node takes its group's affine: its part and its motion group, which hold the expression, the blink,
      // talk and accent layers and the hair locks, move exactly with the plate under them.
      const affine = w.groupAffine(fields, fields.groups.findIndex((g) => g.members.includes(i)), motion);
      const part = shot.parts.get(`face:${m.char}`);
      if (part !== undefined) {
        adapter.matrix?.(part.group, affine);
      }
      const locks = shot.parts.get(`hair:${m.char}`);
      if (locks !== undefined) {
        adapter.matrix?.(locks.group, affine);
      }
      const g = groups.get(m.char);
      if (g !== undefined && g.root === d.root) {
        adapter.matrix?.(g.node, affine);
      }
    }
    // A plane takes its declared depth in plate px, a prop the grid depth at its rect centre in stage px.
    const own = (n: number): readonly [number, number] => w.layerPart(drive, c, n);
    for (const p of shot.parts.values()) {
      const plane = p.plane;
      if (plane !== undefined) {
        const s = w.sourceShift(own(plane.depth), f.k * resolution, resolution);
        adapter.set(plane.shift, { x: s[0], y: s[1] });
      }
    }
    const grid = w.depthGrid(shot.rig.depth);
    for (const e of depthList(size, f)) {
      const s = own(w.depthAt(grid, shot.rig, e.x, e.y));
      adapter.set(e.node, { x: s[0], y: s[1] });
    }
    const h = kit?.hair;
    if (h === undefined) {
      return;
    }
    for (const p of shot.parts.values()) {
      for (const l of p.locks) {
        if (l.mesh === null) {
          // Made here, not in the part: a stage with no drive (a frozen loop) draws the lock as its sprite.
          const made = adapter.mesh?.(p.group, { id: l.view.handle.id, texture: l.frame, w: l.box[2], h: l.box[3] }, { cols: h.HAIR_COLS, rows: h.HAIR_ROWS, x: l.box[0], y: l.box[1], w: l.box[2], h: l.box[3] }) ?? null;
          if (made !== null) {
            l.mesh = made;
            adapter.set(l.view.sprite, { alpha: 0 });
          }
        }
        l.mesh?.write(h.hairOffsets(l.box, l.pivot, h.hairBend(tc)));
      }
    }
  };
  /**
   * A continuous source: its next change is never due (no discrete timer, M3) and it reports no pixel change when the
   * loop's mode changes (H8: between a live -> frozen flip and the next sync nothing steps). It asks for a frame only
   * while it has something to write - the kit's vertex math - so a sync that changes no pixel still draws none.
   */
  const continuousSource = (layer: AmbientSource['layer'], step: (tc: number) => void): AmbientSource => ({
    layer,
    continuous: () => kit?.warp !== undefined,
    step: (time) => step(time.tc),
    nextChangeMs: () => null,
    setMode: () => false,
  });
  const mountPlateMesh = (root: BackdropView<T>, rig: ShotRig): MeshRef | null => {
    const mesh = adapter.mesh?.(root.node.content, root.handle, { cols: PLATE_COLS, rows: PLATE_ROWS, x: 0, y: 0, w: rig.w, h: rig.h }) ?? null;
    if (mesh !== null) {
      adapter.set(root.sprite, { alpha: 0 });
    }
    return mesh;
  };
  /** Detached locks own their drive across face fades. While frozen its mode listener remains, with no mesh. */
  const reconcileDrive = (root: BackdropView<T>): void => {
    const rig = root.shot?.rig;
    const detached = hasDetachedHair(rig);
    let frozen = deps.frozen?.() === true;
    if (rig === undefined || (!detached && (!hasLiveGroup(root) || frozen))) {
      dropDrive(root);
      return;
    }
    if (!drives.has(root)) {
      // The mesh is asked for here, under the same frozen read as the drive (RULING 85 f), never in backdrop().
      const mesh = frozen ? null : mountPlateMesh(root, rig);
      const d: ShotDrive<T> = { root, mesh, fields: undefined, off: () => {} };
      const source = continuousSource('stage', (tc) => writeDrive(d, tc));
      if (detached) {
        source.setMode = mode => {
          if (frozen === mode.frozen) {
            return false;
          }
          frozen = mode.frozen;
          if (frozen) {
            releaseDriveMesh(d, true);
          } else {
            d.mesh = mountPlateMesh(root, rig);
          }
          return true;
        };
      }
      try {
        d.off = loop.addAmbient(source);
      } catch (e) {
        releaseDriveMesh(d, true);
        throw e;
      }
      drives.set(root, d);
    }
  };
  /** Every drive, with the stage it was made on (`rebind`): the new stage's sync makes the live shot's own. */
  const dropDrives = (): void => {
    for (const root of [...drives.keys()]) {
      dropDrive(root, false);
    }
  };
  /**
   * One rig of an ambient part: its sprites in the part's node and the source that writes them. A rig whose file is
   * not live draws nothing and is left pending, and whatever it drew on the way is destroyed again, so a pending rig
   * leaves no sprite on the stage (r2 G2). `sway` is not built: no sprite, no source, nothing pending.
   */
  const buildRig = (
    group: GroupRef,
    r: AmbientRig,
    scale: number,
    k: NonNullable<ShotMotionKit['ambient']>,
    handleOf: HandleOf<T>,
    want: ReadonlyMap<string, AssetId>,
  ): { views: View<T>[]; offs: Array<() => void>; pending: boolean } => {
    const views: View<T>[] = [];
    const offs: Array<() => void> = [];
    let pending = false;
    /** A member's sprite, or null when its file is not live. */
    const spriteOf = (m: Member): SpriteRef | null => {
      const slot = slotForFile(want, m.file);
      const h = handleOf(slot);
      const f = h === undefined || h.id !== m.file ? null : registry.frames(h, [m.frame]);
      const frame = f?.ok === true ? f.value[0] : undefined;
      if (h === undefined || frame === undefined) {
        pending = true;
        return null;
      }
      const [x, y, w, ht] = m.at;
      const sprite = adapter.sprite('bg', { id: h.id, texture: frame, w: w * scale, h: ht * scale }, group);
      adapter.set(sprite, { x: x * scale, y: y * scale, w: w * scale, h: ht * scale });
      views.push({ slot, handle: h, sprite });
      return sprite;
    };
    try {
      if (r.kind === 'flicker') {
        const sprite = spriteOf(r.member);
        if (sprite !== null) {
          offs.push(loop.addAmbient(k.flickerSource(r, (alpha) => adapter.set(sprite, { alpha }), deps.reduced === true)));
        }
      } else if (r.kind === 'loop') {
        const sprites = r.frames.map(spriteOf);
        if (sprites.every((s): s is SpriteRef => s !== null)) {
          offs.push(loop.addAmbient(k.loopSource(r, (index) => sprites.forEach((s, i) => adapter.set(s, { alpha: i === index ? 1 : 0 })))));
        }
      } else if (r.kind === 'particles') {
        const slot = slotForFile(want, r.sprite.file);
        const h = handleOf(slot);
        const f = h === undefined || h.id !== r.sprite.file ? null : registry.frames(h, [r.sprite.frame]);
        const frame = f?.ok === true ? f.value[0] : undefined;
        if (h === undefined || frame === undefined) {
          pending = true;
        } else {
          const [, , w, ht] = r.sprite.at;
          const pool: SpriteRef[] = [];
          for (let i = 0; i < Math.min(k.MAX_PARTICLES, Math.max(0, Math.floor(r.count))); i += 1) {
            const sprite = adapter.sprite('bg', { id: h.id, texture: frame, w: w * scale, h: ht * scale }, group);
            adapter.set(sprite, { alpha: 0 });
            views.push({ slot, handle: h, sprite });
            pool.push(sprite);
          }
          offs.push(
            loop.addAmbient(
              k.particlesSource(r, (list) => {
                pool.forEach((sprite, i) => {
                  const at = list[i];
                  if (at === undefined) {
                    adapter.set(sprite, { alpha: 0 });
                    return;
                  }
                  adapter.set(sprite, { x: at.x * scale, y: at.y * scale, w: w * scale * at.scale, h: ht * scale * at.scale, alpha: at.alpha });
                });
              }),
            ),
          );
        }
      }
    } catch (e) {
      for (const off of offs) {
        off();
      }
      views.forEach(destroyView);
      throw e;
    }
    if (pending) {
      views.forEach(destroyView);
      return { views: [], offs: [], pending: true };
    }
    return { views, offs, pending: false };
  };
  /**
   * A backdrop's ambient members (SH9, 05a §5.7): one node over its content per class present, a sprite per member drawn at the member's
   * plate box, and one source per built kind. A shot root's content is in plate px; a legacy backdrop's is in stage px,
   * so its boxes take the backdrop's own placement scale. Nothing is drawn before the kit lands: `syncAmbient` builds
   * it then. `want` is the stage's slot map: a member is drawn through the slot that holds its file (r1 F1), and a
   * member whose file is not live leaves its own rig pending - never the part (r2 G2).
   */
  const drawAmbient = (v: BackdropView<T>, rigs: readonly AmbientRig[], handleOf: HandleOf<T>, want: ReadonlyMap<string, AssetId>): void => {
    const k = kit?.ambient;
    if (k === undefined || rigs.length === 0) {
      return;
    }
    const scale = v.shot === undefined ? backdropPlacement(adapter.size()).scale : 1;
    // One node per class present: a `back` rig over the plate mesh and under the cast, a `front` rig over the cast. The
    // back node's label does not move, so a legacy backdrop's node is the one it always was. A particles or sway rig
    // has no `z` and is back; nothing in the tree emits `front` today (the kit hardcodes it), so the second node is a
    // latent branch, not a path content can take.
    const made = new Map<'back' | 'front', GroupRef>();
    const nodeFor = (r: AmbientRig): GroupRef => {
      const cls = 'z' in r && r.z === 'front' ? 'front' : 'back';
      const have = made.get(cls);
      if (have !== undefined) {
        return have;
      }
      const node = adapter.node(v.node.content, cls === 'front' ? 'ambient:front' : 'ambient');
      if (v.shot !== undefined) {
        // A shot root's `content` is z-sorted and a live drive puts the plate MESH in it (reconcileDrive), so a node left
        // at Pixi's default 0 is painted over by the whole plate: the ambient registers and steps, and never reaches a
        // pixel. A legacy backdrop has no mesh, so its node keeps no z and its order is exactly today's.
        adapter.set(node, { z: cls === 'front' ? AMBIENT_FRONT_Z(v.shot.rig.cast) : AMBIENT_BACK_Z });
      }
      made.set(cls, node);
      return node;
    };
    const built: AmbientRigPart<T>[] = [];
    try {
      for (const r of rigs) {
        const node = nodeFor(r);
        const b = buildRig(node, r, scale, k, handleOf, want);
        built.push({ rig: r, node, views: b.views, offs: b.offs, pending: b.pending, tries: 0, stuck: false, live: false });
      }
    } catch (e) {
      for (const b of built) {
        for (const off of b.offs) {
          off();
        }
        b.views.forEach(destroyView);
      }
      for (const n of made.values()) {
        adapter.dropGroup(n);
      }
      throw e;
    }
    ambients.set(v, { nodes: [...made.values()], rigs, built });
  };
  /** The sync points a rig whose file is not live is re-attempted at before the part gives it up (r2 G2). */
  const AMBIENT_TRIES = 8;
  /**
   * The ambient of the backdrop on stage, built once the kit has landed and no batch is unfinished: the kit's late
   * landing and a re-take come back here, and a chapter whose ambient rigs changed rebuilds it. `landed`: the file a
   * take's landing has just brought in, so a rig the bound gave up is still built when its own file arrives.
   */
  const syncAmbient = (landed?: AssetId): void => {
    const k = kit?.ambient;
    const v = bg;
    if (destroyed || k === undefined || unfinished.length > 0 || v === null || v.slot !== 'bg' || logical.bg === null) {
      return;
    }
    const rigs = logicalAmbient.get(logical.bg);
    if (rigs === undefined || rigs.length === 0) {
      return;
    }
    const want = slots(logical, logicalRigs, logicalAmbient);
    const handleOf: HandleOf<T> = (slot) => {
      const id = want.get(slot);
      const h = id === undefined ? undefined : holds.get(holderOf(slot))?.get(id)?.bound;
      return h === null || h === undefined || ended(h) ? undefined : h;
    };
    const have = ambients.get(v);
    if (have !== undefined && have.rigs === rigs) {
      // The same rigs: only a rig left pending is built again, so a live rig's sprite and source are never destroyed
      // for another rig's wait (r2 G2). A rig whose file never lands is given up once, with a diagnostic - at once
      // when its hold has failed, else after AMBIENT_TRIES sync points; the file's own landing always builds it.
      const scale = v.shot === undefined ? backdropPlacement(adapter.size()).scale : 1;
      for (const b of have.built) {
        if (!b.pending) {
          continue;
        }
        const files = rigFiles(b.rig);
        const failed = files.some((file) => holds.get(holderOf(slotForFile(want, file)))?.get(file)?.failed === true);
        const own = landed !== undefined && files.includes(landed);
        // SH9f: a rig the bound gave up is retried once its files are live again; `b.live` - the same predicate at
        // the previous sync point - keeps a build that keeps throwing to ONE re-armed window, never one per sync.
        const live = files.every((file) => handleOf(slotForFile(want, file)) !== undefined);
        if (live && !failed && !b.live && b.stuck) {
          b.stuck = false;
          b.tries = 0;
        }
        b.live = live && !failed;
        if (failed || (!own && (b.stuck || b.tries >= AMBIENT_TRIES))) {
          if (!b.stuck) {
            b.stuck = true;
            console.error('scene: ambient rig never became live', { kind: b.rig.kind, files, tries: b.tries });
          }
          continue;
        }
        if (!own) {
          b.tries += 1;
        }
        try {
          const next = buildRig(b.node, b.rig, scale, k, handleOf, want);
          if (!next.pending) {
            b.views = next.views;
            b.offs = next.offs;
            b.pending = false;
            b.stuck = false;
          }
        } catch (e) {
          console.error('scene: ambient failed', e);
        }
      }
      return;
    }
    if (have !== undefined) {
      dropAmbientSources(v);
      dropAmbientViews(v);
    }
    try {
      drawAmbient(v, rigs, handleOf, want);
    } catch (e) {
      console.error('scene: ambient failed', e);
    }
  };

  // Loop props (SH9, 05a §5.7): a prop whose manifest entry names frames of its own atlas draws those frames - one
  // sprite each, in a node of its anchor's `content`, stepped by the kit's loop source. The prop's own sprite would
  // draw the atlas whole, so it is hidden while the frames are attached. The frames are cut through the registry, which
  // disposes them with the prop's record.
  /** The chapter's loop props; none without the dep. */
  const loopsOf = (): LoopMap => deps.shots?.loops?.() ?? EMPTY_LOOPS;
  /** A view's frame node at its sprite's place in the anchor, each frame at the node's origin with the view's box. */
  const placePropLoop = (a: PropAnchor<T>, v: PropView<T>): void => {
    const l = propLoops.get(v);
    if (l === undefined) {
      return;
    }
    const o = propPlacement(adapter.size(), a.rect);
    adapter.set(l.node, { x: v.box.x - o.x, y: v.box.y - o.y });
    for (const s of l.sprites) {
      adapter.set(s, { x: 0, y: 0, w: v.box.w, h: v.box.h });
    }
  };
  /** The frames of `v`'s prop in its anchor, frame 0 showing; nothing when the prop is not a loop prop. */
  const attachPropLoop = (a: PropAnchor<T>, v: PropView<T>): void => {
    const rig = loopsOf().get(v.prop);
    if (rig === undefined || rig.frames.length === 0) {
      return;
    }
    const cut = registry.frames(v.handle, rig.frames);
    if (!cut.ok) {
      return;
    }
    const frames = rig.frames.flatMap((box, i) => {
      const texture = cut.value[i];
      return texture === undefined ? [] : [{ box, texture }];
    });
    if (frames.length !== rig.frames.length) {
      return;
    }
    const node = adapter.node(a.node.content, `loop:${v.prop}`);
    const sprites: SpriteRef[] = [];
    try {
      frames.forEach((f, i) => {
        const sprite = adapter.sprite('props', { id: v.handle.id, texture: f.texture, w: f.box[2], h: f.box[3] }, node);
        adapter.set(sprite, { alpha: i === 0 ? 1 : 0 });
        sprites.push(sprite);
      });
    } catch (e) {
      sprites.forEach((s) => adapter.destroy(s));
      adapter.dropGroup(node);
      throw e;
    }
    adapter.set(v.sprite, { alpha: 0 });
    propLoops.set(v, { node, sprites, rig, off: null });
  };
  /**
   * Every loop prop on stage: a view whose frames are missing gains them (a prop built before the kit landed, a
   * re-bound stage, a chapter whose loop rigs changed), and a view whose source is not registered yet registers it.
   */
  const syncPropLoops = (): void => {
    if (destroyed) {
      return;
    }
    const k = kit?.ambient;
    for (const a of anchors.values()) {
      for (const v of a.views) {
        if (propLoops.get(v)?.rig !== loopsOf().get(v.prop)) {
          dropPropLoop(v);
        }
        if (!propLoops.has(v)) {
          attachPropLoop(a, v);
          placePropLoop(a, v);
        }
        const l = propLoops.get(v);
        if (l !== undefined && l.off === null && k !== undefined) {
          const rig: AmbientRig = {
            kind: 'loop',
            frames: l.rig.frames.map((box) => ({ file: v.handle.id, frame: box, at: [0, 0, box[2], box[3]] })),
            fps: l.rig.fps,
            z: 'back',
          };
          l.off = loop.addAmbient(
            k.loopSource(rig, (index) => {
              l.sprites.forEach((s, i) => adapter.set(s, { alpha: i === index ? 1 : 0 }));
            }),
          );
        }
      }
    }
  };

  /**
   * The expression whose motion a face of the shot shows: its rest while it has no part, or its part's own expression,
   * whichever is the logical one; null when the drawn set is another (a part whose file failed leaves the rest drawn).
   */
  const motionExpr = (shot: NonNullable<BackdropView<T>['shot']>, char: CharId): ExprId | null => {
    const face = shot.rig.cast.find((m) => m.char === char)?.face ?? null;
    if (face === null) {
      return null;
    }
    const want = facesOf(logical).get(char);
    const x = want !== undefined && Object.hasOwn(face.exprs, want) ? want : face.rest;
    const drawn = shot.parts.get(`face:${char}`)?.expr ?? face.rest;
    return drawn === x ? x : null;
  };
  /** The members a state shows: the accent, one eyes state (the joint's while the accent shows), one mouth. */
  const showFace = (g: MotionGroup<T>, s: FaceState): void => {
    const joint = s.accent && g.members.some((m) => m.role === 'joint.half');
    const eyes = s.eyes === 'open' ? null : `${joint ? 'joint' : 'blink'}.${s.eyes}`;
    for (const m of g.members) {
      const on = m.role === 'accent' ? s.accent : m.role === 'talk' ? s.mouth === m.index : m.role === eyes;
      // C3: a member over an ended record is never shown (the identity rule; reacquire takes the group off).
      if (on === m.shown || (on && ended(m.view.handle))) {
        continue;
      }
      adapter.set(m.view.sprite, { alpha: on ? 1 : 0 });
      m.shown = on;
      if (on && (m.role === 'blink.closed' || m.role === 'joint.closed')) {
        blinks += 1;
      }
    }
  };
  /** Back to the rest the face's part (or the plate) shows; true when a member was showing. */
  const hideFace = (g: MotionGroup<T>): boolean => {
    let hid = false;
    for (const m of g.members) {
      if (m.shown) {
        adapter.set(m.view.sprite, { alpha: 0 });
        m.shown = false;
        hid = true;
      }
    }
    return hid;
  };
  /**
   * The members of `char`'s set at `x` whose records its own slots hold (D3): a rest member from its `motion:<file>`
   * slot, a member of another expression from the face file's `face:<c>`, a mouth from `talk:<c>`; never from another
   * live record of the same file. Null without the eyes and brows (C3).
   */
  const liveMotion = (shot: NonNullable<BackdropView<T>['shot']>, char: CharId, x: ExprId): LiveMember<T>[] | null => {
    const face = shot.rig.cast.find((m) => m.char === char)?.face ?? null;
    if (face === null) {
      return null;
    }
    const want = slots(logical, logicalRigs, logicalAmbient);
    const held = (slot: string): TextureHandle<T> | undefined => {
      const id = want.get(slot);
      const h = id === undefined ? undefined : holds.get(holderOf(slot))?.get(id)?.bound;
      return h === null || h === undefined || ended(h) ? undefined : h;
    };
    const drawn: LiveMember<T>[] = [];
    for (const p of faceMotion(shot.rig, char, x)) {
      const motionSlot = `motion:${p.file}`;
      const restSlot = want.has(motionSlot) ? motionSlot : 'sheet';
      const slot = p.role === 'talk' ? `talk:${char}` : x === face.rest ? restSlot : `face:${char}`;
      const h = held(slot);
      const f = h === undefined || h.id !== p.file ? null : registry.frames(h, [p.frame]);
      const frame = f?.ok === true ? f.value[0] : undefined;
      if (h !== undefined && frame !== undefined) {
        drawn.push({ p, slot, h, frame });
      } else if (REQUIRED.has(p.role)) {
        return null;
      }
    }
    return drawn;
  };
  /**
   * `char`'s group on the shot root, from its live members (`liveMotion`). Not built without the eyes and brows (C3).
   * Built hidden, asking for no frame (A15). A throw anywhere in the build leaves the face at rest: what was made is
   * dropped and the group is registered only once its source is (triage r4 L2), so every other face is still built.
   */
  const buildMotion = (root: BackdropView<T>, shot: NonNullable<BackdropView<T>['shot']>, char: CharId, k: ShotMotionKit): void => {
    let node: GroupRef | null = null;
    const members: MotionMember<T>[] = [];
    let off = (): void => {};
    let built: MotionGroup<T> | null = null;
    try {
      const x = motionExpr(shot, char);
      const drawn = x === null ? null : liveMotion(shot, char, x);
      if (x === null || drawn === null) {
        return;
      }
      const made = adapter.node(root.node.content, `motion:${char}`);
      node = made;
      let mouths = 0;
      for (const d of drawn) {
        const [mx, my, w, ht] = d.p.at;
        const sprite = adapter.sprite('bg', { id: d.h.id, texture: d.frame, w, h: ht }, made);
        members.push({ role: d.p.role, index: d.p.role === 'talk' ? mouths++ : 0, view: { slot: d.slot, handle: d.h, sprite }, shown: false });
        adapter.set(sprite, { x: mx, y: my, w, h: ht, alpha: 0 });
      }
      // Over its face's part (2i + 2), under the next member's figure plane (2i + 3); a patch (2n + 1) stays above.
      adapter.set(made, { z: 2 * shot.rig.cast.findIndex((m) => m.char === char) + 2.5 });
      const animator = k.face({ talk: members.filter((m) => m.role === 'talk') });
      // W1: the talk outlives its speaker's group; the speaker's group built before its deadline flaps the rest of it.
      const t = talking;
      if (t !== null && t.char === char) {
        const left = (t.forMs ?? k.talkMaxMs) - (loop.time() - t.at);
        if (left > 0) {
          animator.talk(true, { forMs: left, think: t.think });
        }
      }
      const g: MotionGroup<T> = { root, char, expr: x, node: made, members, animator, off: () => {} };
      built = g;
      const source: AmbientSource = {
        layer: 'stage',
        continuous: () => false,
        step: (time) => showFace(g, animator.sample(time.t)),
        nextChangeMs: (time) => animator.nextChangeMs(time.t),
        setMode: (m) => m.frozen && hideFace(g),
      };
      off = loop.addAmbient(source);
      g.off = off;
      groups.set(char, g);
      // The shot's drive comes with its first group, after that group's own face source: a throw here is a second
      // throw point, so the catch takes the group out of `groups` again.
      reconcileDrive(root);
    } catch (e) {
      off();
      if (built !== null && groups.get(char) === built) {
        groups.delete(char);
        // The drive goes only when this leaves the shot with no live group; a catch never makes one.
        if (!hasLiveGroup(root)) {
          dropDrive(root);
        }
      }
      members.forEach((m) => destroyView(m.view));
      if (node !== null) {
        adapter.dropGroup(node);
      }
      // Motion is the face's life, not its picture: the face stays at the rest its part or the plate shows.
      console.error(`scene: ${char}'s motion was not built`, e);
    }
  };
  /**
   * Whether a slot `g`'s expression plans has a live record and no member in `g` (review r1 I1): a mouth whose talk file
   * landed after the group. A take that failed is not live, so its group stays as it is.
   */
  const lacksLive = (shot: NonNullable<BackdropView<T>['shot']>, g: MotionGroup<T>): boolean => {
    const have = new Set(g.members.map((m) => m.view.slot));
    return (liveMotion(shot, g.char, g.expr) ?? []).some((d) => !have.has(d.slot));
  };
  /**
   * The groups to the shot on stage (D5): a group whose root, expression or records no longer hold, or that lacks a
   * member whose record is now live, leaves, and each face without one gains it. Only at a point with no unfinished
   * batch (W5): `finish` runs it after the last one. Guarded (triage r4 L2): a bug in the motion path is logged and the
   * faces stay as they are, so it never strands a batch end, rejects a landing, or throws out of `setMotion`.
   */
  const syncMotion = (landed?: AssetId): void => {
    const k = kit;
    if (destroyed || k === null || unfinished.length > 0) {
      return;
    }
    try {
      syncGroups(k);
    } catch (e) {
      console.error('scene: motion failed', e);
    }
    // The stage's ambient follows its motion: the kit has landed and no batch is unfinished. `landed`: the file a
    // take's landing has just brought in, so a rig the bound gave up is built when its own file arrives (r2 G2).
    syncAmbient(landed);
  };
  const syncGroups = (k: ShotMotionKit): void => {
    const root = bg;
    const shot = root?.shot;
    let shown = false;
    for (const g of [...groups.values()]) {
      // The expression check also takes off a face a throwing build never reached: its O2 drop did not run (triage S1).
      if (
        g.root !== root ||
        shot === undefined ||
        motionExpr(shot, g.char) !== g.expr ||
        g.members.some((m) => ended(m.view.handle)) ||
        lacksLive(shot, g)
      ) {
        shown ||= g.members.some((m) => m.shown);
        dropMotion(g);
      }
    }
    if (shown) {
      // A member that showed leaves the canvas with its group: one frame draws the rest (none when nothing showed).
      loop.requestRender();
    }
    if (root === null || shot === undefined) {
      return;
    }
    for (const m of shot.rig.cast) {
      if (m.face !== null && !groups.has(m.char)) {
        buildMotion(root, shot, m.char, k);
      }
    }
    // The drive against the groups this sync left: a live -> frozen flip drops it here.
    reconcileDrive(root);
  };

  // Placement in the current stage size (layout.ts): backdrops cover ROOM_SOURCE, props take the same transform. An
  // anchor sits at its art's origin and the art at (0, 0) of `content` with its size, so the art's box is unchanged. A
  // shot root's anchor sits at the rest framing, scaled, over its plate and parts in plate px (shots §5.1).
  const placeBackdrop = (v: BackdropView<T>): void => {
    const rig = v.shot?.rig;
    if (rig !== undefined) {
      const f = restFraming(rig, adapter.size(), resolution, deps.shots?.half() ?? false);
      adapter.set(v.node.anchor, { x: f.x, y: f.y, scale: f.k });
      adapter.set(v.sprite, { w: rig.w, h: rig.h });
      // A front plane's anchor carries the shot's framing, so its art sits at plate px in the props layer.
      for (const p of v.shot?.parts.values() ?? []) {
        if (p.plane?.front === true) {
          adapter.set(p.group, { x: f.x, y: f.y, scale: f.k });
        }
      }
      return;
    }
    const c = backdropPlacement(adapter.size());
    adapter.set(v.node.anchor, { x: c.offsetX, y: c.offsetY });
    adapter.set(v.sprite, { w: ROOM_SOURCE.w * c.scale, h: ROOM_SOURCE.h * c.scale });
  };
  /** The world container as drawn: the camera, the drive's world part and an `fx: shake` in flight (stage px). */
  const pushWorld = (): void => adapter.world?.({ x: world.x + cueWorld.x + drift.x + shake.x, y: world.y + cueWorld.y + drift.y + shake.y, scale: world.scale });
  /** The world to `p` (shots §5.4): written only when it changes, with the drift and an `fx: shake` drawn on top. */
  const writeWorld = (p: WorldDelta): void => {
    if (!sameWorld(world, p)) {
      world = { x: p.x, y: p.y, scale: p.scale };
      pushWorld();
    }
  };

  // ---------------------------------------------------------------------------------------------------------------
  // Cue motions (lane SH10, D8 / D10): a cue's `MotionCommand`s become GSAP tweens on plain proxies, written through
  // `set` (K7) on the `motion` node a tween owns, on the camera term `pushWorld` composes and on the head term
  // `motionOf` adds to a cast member's plateau affine (D4: never a tween on a node a per-frame writer owns).

  /** The cast member a face command writes (D2): the named one, else the first on stage with a face. */
  const faceOnStage = (char: CharId | null): CharId | null =>
    bg?.shot?.rig.cast.find((c) => c.face !== null && (char === null || c.char === char))?.char ?? null;
  /** The stage's cue targets; each is null when its target is not on stage, which defers the cue (D8). */
  const cueTargetsOf = (): SceneTargets => ({
    world: () => (adapter.world === undefined ? null : cueWorld),
    bg: () => (bg === null ? null : REST_NODE),
    closeup: () => (cg === null ? null : REST_NODE),
    prop: (at) => (anchors.has(at) ? REST_NODE : null),
    face: (char) => {
      const c = faceOnStage(char);
      return c === null ? null : (cueFaces.get(c) ?? REST_FACE);
    },
  });
  /** What a command's target resolves to on stage; null when it is not (D8). */
  const cueSlot = (key: MotionTarget): CueSlot | null => {
    if (key === 'world') {
      return adapter.world === undefined ? null : { key, owner: null, proxy: cueWorld, flush: pushWorld, zero: REST_TERM };
    }
    if (key === 'face' || key.startsWith('face:')) {
      const char = faceOnStage(key === 'face' ? null : (key.slice(5) as CharId));
      if (char === null) {
        return null;
      }
      let term = cueFaces.get(char);
      if (term === undefined) {
        term = { ...REST_FACE };
        cueFaces.set(char, term);
      }
      return { key: `face:${char}`, owner: null, proxy: term, flush: () => loop.requestRender(), zero: REST_FACE };
    }
    const node = key === 'bg' ? bg?.node : key === 'closeup' ? cg?.node : anchors.get(key.slice(5))?.node;
    if (node === undefined) {
      return null;
    }
    const proxy: MotionNode = { ...REST_NODE };
    // A fresh placement per write: GSAP keeps its own cache on the proxy, which is no part of what the stage draws.
    return { key, owner: node.anchor, proxy, flush: () => adapter.set(node.motion, { x: proxy.x, y: proxy.y, scale: proxy.scale, alpha: proxy.alpha }), zero: REST_NODE };
  };
  /** Ends a cue tween: out of the list and `active`, killed, its loop arm closed; `settle` jumps it to its end first. */
  const endCue = (key: string, mode: 'settle' | 'kill' | 'drop'): void => {
    const c = cueTweens.get(key);
    if (c === undefined) {
      return;
    }
    cueTweens.delete(key);
    if (mode === 'settle') {
      c.tl.progress(1);
    }
    active.delete(c.tl);
    c.tl.kill();
    loop.end();
    // A dropped node is gone: only a live one can be put back at rest.
    if (mode !== 'drop') {
      c.rest();
    }
  };
  /** Starts one tween per target key; false when a target is not on stage, so nothing of the cue plays (D8). */
  const playCue = (cmds: readonly MotionCommand[]): boolean => {
    const kept = unlocked(cmds);
    const slots = new Map<string, { readonly slot: CueSlot; readonly cmds: MotionCommand[] }>();
    for (const c of kept) {
      const slot = cueSlot(c.target);
      if (slot === null) {
        return false;
      }
      const have = slots.get(slot.key);
      if (have === undefined) {
        slots.set(slot.key, { slot, cmds: [c] });
      } else {
        have.cmds.push(c);
      }
    }
    for (const { slot, cmds: list } of slots.values()) {
      // A cue on a target that is still moving ends the older tween first.
      endCue(slot.key, 'kill');
      const tl = gsap.timeline({ paused: true, defaults: { ease: 'none', lazy: false } });
      const ends = new Map<MotionProp, number>();
      for (const c of list) {
        const at = ends.get(c.prop) ?? 0;
        const d = c.ms / 1000;
        if (at === 0) {
          // A `to` renders nothing until it plays: the command's own start value is written before the first frame.
          Object.assign(slot.proxy, { [c.prop]: c.from });
        }
        // The commands of one prop run in order, those of different props together (`MotionCommand` has no offset).
        tl.to(slot.proxy, { [c.prop]: c.to, duration: d, ease: c.ease, onUpdate: slot.flush }, at);
        ends.set(c.prop, at + d);
      }
      slot.flush();
      cueTweens.set(slot.key, { owner: slot.owner, tl, rest: () => { Object.assign(slot.proxy, slot.zero); slot.flush(); } });
      cueTweensStarted += 1;
      active.add(tl);
      loop.begin();
      tl.eventCallback('onComplete', () => endCue(slot.key, 'settle'));
      tl.play();
    }
    return true;
  };
  /** D3: the camera term and the head term are licensed only while an executor batch is in flight. */
  const licensed = (cmds: readonly MotionCommand[]): readonly MotionCommand[] =>
    unfinished.length === 0 ? cmds.filter((c) => c.target !== 'world' && !c.target.startsWith('face')) : cmds;
  /**
   * D11: while a device view is open or a pointer is down, a cue's prop-anchor geometry is dropped - the alpha dip
   * stays, so the cue still starts a tween (`cueTweens`) and still names its target (`cueTargets`). Applied inside
   * `playCue`, so `cue(e)` and `drainCues` cannot diverge; a held command is dropped for that cue, never deferred.
   */
  const unlocked = (cmds: readonly MotionCommand[]): readonly MotionCommand[] =>
    frameOpen || pointerHeld
      ? cmds.filter((c) => !(c.target.startsWith('prop:') && (c.prop === 'x' || c.prop === 'y' || c.prop === 'scale')))
      : cmds;
  /**
   * D10: every pending cue is re-resolved against the anchors this pass made final; one that still has no target is
   * dropped here, so the list is empty after every build that reaches `syncProps`.
   */
  const drainCues = (): void => {
    for (const p of pendingCues.splice(0)) {
      const table = kit?.sceneMotions;
      if (table !== undefined) {
        playCue(licensed(table.SCENE_MOTIONS[p.id].build(p.e, cueTargetsOf())));
      }
    }
  };
  /** D10 (I6): a dropped group takes the cue tweens that write to its nodes with it. */
  const sweepCues = (g: GroupRef): void => {
    for (const [key, c] of [...cueTweens]) {
      if (c.owner === g) {
        endCue(key, 'drop');
      }
    }
  };
  /** A lifecycle site: every cue tween ends and nothing stays pending (D10). */
  const clearCues = (mode: 'settle' | 'kill' | 'drop'): void => {
    for (const key of [...cueTweens.keys()]) {
      endCue(key, mode);
    }
    pendingCues.length = 0;
  };
  /**
   * The CG on stage (05a §5.3-5.4, RULING 66): the `'cg'` cover mirrors `cg !== null` - it holds every `'stage'` source
   * and keeps the CG's own drift, a `'top'` source, running. The CG's drift is its own (g0 = 1): the `cg` layer is a
   * sibling of `world` (controller.ts createLayers), so the CG's anchor takes it and the shot under the cover keeps the
   * world it was held at. Re-derived wherever the CG changes, because `covers` is cleared only by an explicit
   * `setCovered(reason, false)`.
   */
  let cgDrift: { readonly v: BackdropView<T>; readonly off: () => void } | null = null;
  const syncCg = (): void => {
    if (cgDrift !== null && cgDrift.v !== cg) {
      cgDrift.off();
      cgDrift = null;
    }
    if (cgDrift === null && cg !== null) {
      const v = cg;
      cgDrift = {
        v,
        off: loop.addAmbient(
          continuousSource('top', (tc) => {
            const w = kit?.warp;
            // A view that left the stage before this source did (a scene's dip destroys it inside the build) is not written.
            if (w === undefined || cg !== v) {
              return;
            }
            const size = adapter.size();
            const p = backdropPlacement(size);
            const d = driveWorld(CG_RIG, size, { x: p.offsetX, y: p.offsetY, k: p.scale }, w.driveCenter(w.DRIVE_CG, tc), 1);
            adapter.set(v.node.anchor, { x: p.offsetX + d.x, y: p.offsetY + d.y });
          }),
        ),
      };
    }
    loop.setCovered('cg', cg !== null);
  };
  /** The world's delta that frames `cam` on `rig` at the stage's size (rest for no rig: a legacy bg, or none). */
  const framingOf = (rig: ShotRig | undefined, cam: CamState): WorldDelta => {
    if (rig === undefined) {
      return REST_WORLD;
    }
    const half = deps.shots?.half() ?? false;
    return worldOf(restFraming(rig, adapter.size(), resolution, half), camFraming(rig, adapter.size(), resolution, half, cam));
  };
  /**
   * One part of a shot root (shots §5.1): a member's figure, detached locks, or expression (including legacy locks), on top of the
   * root's content at its member's z. Each sprite draws a frame of the record its slot holds, sized to its plate box;
   * the view keeps the record's handle (identity rule). Undefined when the face file is not live (no live record, or
   * the slot's record is another file than the member's) or nothing is drawn.
   */
  const part = (root: BackdropView<T>, rig: ShotRig, m: ShotRig['cast'][number], kind: 'face' | 'hair' | 'figure', expr: ExprId | null, handleOf: HandleOf<T>): Part<T> | undefined => {
    const char = m.char;
    const drawn: Array<{ slot: string; h: TextureHandle<T>; frame: T; at: Box4; pivot: readonly [number, number] | null }> = [];
    for (const p of faceLayers(rig, new Map(expr === null ? [] : [[char, expr]]))) {
      const owner = p.kind === 'layer' || (p.kind === 'hair' && !m.detachedHair) ? 'face' : p.kind;
      if (p.char !== char || owner !== kind) {
        continue;
      }
      const slot = p.kind === 'layer' ? `face:${char}` : 'sheet';
      // The slot resolves for the target's shot; a kept root (its new plate failed) is another shot, whose member
      // file is not the one held, so it is not live here: the face is drawn at rest (review r1 I1).
      const held = handleOf(slot);
      const h = held !== undefined && held.id === p.file ? held : undefined;
      const f = h === undefined ? null : registry.frames(h, [p.frame]);
      const frame = f?.ok === true ? f.value[0] : undefined;
      // A face state whose face file or sheet failed is drawn at rest: a layer without its hair locks is no face.
      if (h === undefined || frame === undefined) {
        return undefined;
      }
      drawn.push({ slot, h, frame, at: p.at, pivot: p.kind === 'hair' ? p.pivot : null });
    }
    if (drawn.length === 0) {
      return undefined;
    }
    const group = adapter.node(root.node.content, `${kind}:${char}`);
    const views: View<T>[] = [];
    const locks: HairLock<T>[] = [];
    try {
      for (const d of drawn) {
        const [x, y, w, ht] = d.at;
        const sprite = adapter.sprite('bg', { id: d.h.id, texture: d.frame, w, h: ht }, group);
        const view: View<T> = { slot: d.slot, handle: d.h, sprite };
        views.push(view);
        adapter.set(sprite, { x, y, w, h: ht });
        // A hair lock bends about its root (S18): the drive makes its mesh on its first step and hides this sprite.
        if (d.pivot !== null) {
          locks.push({ view, frame: d.frame, box: d.at, pivot: d.pivot, mesh: null });
        }
      }
    } catch (e) {
      destroyPart({ char, expr, group, views, locks, area: [0, 0, 0, 0] });
      throw e;
    }
    // Members back to front; a figure plane under its member's face.
    const z = { figure: 1, face: 2, hair: 2.25 };
    adapter.set(group, { z: 2 * rig.cast.indexOf(m) + z[kind] });
    return { char, expr, group, views, locks, area: drawn.map((d) => d.at).reduce(unionBox) };
  };
  /** K7: the new group fades in over the old one, or the old one out to the rest; the old one goes at the end. */
  const crossfadeFace = (fade: Fade, s: FaceSwap<T>): void => {
    if (s.next !== undefined) {
      fade(s.next.group, 0, 1, s.ms, s.out);
    } else if (s.old !== undefined) {
      fade(s.old.group, 1, 0, s.ms, s.out);
    }
  };
  /**
   * A shot root's parts to `faces` (K7): a missing figure plane is drawn; per face whose expression changed, the new
   * group fades in over the old one, which retires whole at the fade's end; a face back to its rest (the plate shows
   * it) or whose file is not live fades its group out. Only a changed face's groups are touched. With `swaps`, each
   * change is built and listed there instead of faded (the batch patches them, S15).
   */
  const drawFaces = (
    v: BackdropView<T>,
    faces: ReadonlyMap<CharId, ExprId>,
    handleOf: HandleOf<T>,
    fade: Fade,
    msOf: (c: CharId) => number,
    swaps?: FaceSwap<T>[],
  ): void => {
    const shot = v.shot;
    if (shot === undefined) {
      return;
    }
    for (const m of shot.rig.cast) {
      const fig = `figure:${m.char}`;
      const plane = m.figure === null || shot.parts.has(fig) ? undefined : part(v, shot.rig, m, 'figure', null, handleOf);
      if (plane !== undefined) {
        shot.parts.set(fig, plane);
      }
      const key = `face:${m.char}`;
      const old = shot.parts.get(key);
      const want = faces.get(m.char);
      const x = m.face !== null && want !== undefined && want !== m.face.rest && Object.hasOwn(m.face.exprs, want) ? want : null;
      const g = groups.get(m.char);
      if (g !== undefined && g.root === v && g.expr !== (x ?? m.face?.rest)) {
        // O2: the face's motion leaves at its expression's change, before a patch or the new part shows.
        dropMotion(g);
      }
      if ((old?.expr ?? null) === x) {
        continue;
      }
      const next = x === null ? undefined : part(v, shot.rig, m, 'face', x, handleOf);
      if (next === undefined && old === undefined) {
        continue;
      }
      const out = old === undefined ? undefined : retire(old.views, old.group, old.locks);
      if (next !== undefined) {
        shot.parts.set(key, next);
      } else {
        shot.parts.delete(key);
      }
      const s: FaceSwap<T> = { old, next, out, ms: msOf(m.char) };
      if (swaps === undefined) {
        crossfadeFace(fade, s);
      } else {
        swaps.push(s);
      }
    }
  };
  const setNow: Fade = (on, _from, to, _ms, onEnd) => {
    adapter.set(on, { alpha: to });
    onEnd?.();
  };
  /**
   * A shot's planes (05a §5.1, fork 3): a back plane is a node over the plate, under every cast part, in depth order; a
   * front plane is a shot-owned anchor in `props`, above every prop anchor. Each draws a frame of the record the
   * `sheet` slot holds at its plate box; a plane whose record is not live is not drawn.
   */
  const drawPlanes = (v: BackdropView<T>, handleOf: HandleOf<T>): void => {
    const shot = v.shot;
    const held = shot === undefined ? undefined : handleOf('sheet');
    if (shot === undefined || held === undefined) {
      return;
    }
    const planes = [...shot.rig.planes].sort((a, b) => (a.front === b.front ? a.depth - b.depth : a.front ? 1 : -1));
    planes.forEach((p, i) => {
      const h = held.id === p.member.file ? held : undefined;
      const f = h === undefined ? null : registry.frames(h, [p.member.frame]);
      const frame = f?.ok === true ? f.value[0] : undefined;
      if (h === undefined || frame === undefined) {
        return;
      }
      const [x, y, w, ht] = p.member.at;
      const a = p.front ? adapter.anchor('props', `plane:${i}`) : null;
      const group = a?.anchor ?? adapter.node(v.node.content, `plane:${i}`);
      let sprite: SpriteRef;
      try {
        sprite = adapter.sprite(p.front ? 'props' : 'bg', { id: h.id, texture: frame, w, h: ht }, a?.content ?? group);
      } catch (e) {
        adapter.dropGroup(group);
        throw e;
      }
      adapter.set(sprite, { x, y, w, h: ht });
      if (a === null) {
        // Over the plate and its mesh (z 0), under every cast part (z >= 1).
        adapter.set(group, { z: 0.5 });
      }
      shot.parts.set(`plane:${i}`, {
        char: '' as CharId,
        expr: null,
        group,
        views: [{ slot: 'sheet', handle: h, sprite }],
        locks: [],
        area: p.member.at,
        plane: { depth: p.depth, shift: a?.depth ?? group, front: p.front },
      });
    });
  };
  /**
   * A bg or a CG: its anchor on top of the layer, at `alpha`, then the art in its `content`; a shot's root also draws its
   * parts for `shot.faces`. A sprite that throws takes its fresh anchor (and the root's parts) with it, so a failed build
   * leaves no anchor in the layer (the shots plan's SH1 item 2 (b)).
   */
  const backdrop = (
    layer: 'bg' | 'cg',
    h: TextureHandle<T>,
    alpha: number,
    shot?: { rig: ShotRig; faces: ReadonlyMap<CharId, ExprId>; handleOf: HandleOf<T> },
    ambient?: { rigs: readonly AmbientRig[]; handleOf: HandleOf<T>; want: ReadonlyMap<string, AssetId> },
  ): BackdropView<T> => {
    if (shot !== undefined && kit === null) {
      deps.wantMotion?.();
    }
    const node = adapter.anchor(layer, h.id);
    let sprite: SpriteRef;
    try {
      sprite = adapter.sprite(layer, h, node.content);
    } catch (e) {
      adapter.dropGroup(node.anchor);
      throw e;
    }
    const v: BackdropView<T> = { slot: layer, handle: h, node, sprite, ...(shot && { shot: { rig: shot.rig, parts: new Map(), anims: shot.rig.cast.map(() => ({ ...REST_ANIM })) } }) };
    try {
      if (shot !== undefined) {
        for (const m of shot.rig.cast.filter(m => m.detachedHair)) {
          const locks = part(v, shot.rig, m, 'hair', null, shot.handleOf);
          if (!locks) {
            throw new Error('invariant: a detached-hair shot has its registered sheet frames');
          }
          v.shot?.parts.set(`hair:${m.char}`, locks);
        }
        drawFaces(v, shot.faces, shot.handleOf, setNow, () => 0);
        drawPlanes(v, shot.handleOf);
      }
      if (ambient !== undefined) {
        drawAmbient(v, ambient.rigs, ambient.handleOf, ambient.want);
      }
    } catch (e) {
      destroyBackdrop(v);
      throw e;
    }
    placeBackdrop(v);
    adapter.set(node.anchor, { alpha });
    return v;
  };
  /** A prop anchor at its rect's box origin; each of its sprites at its own box minus that origin, with its box size. */
  const placeAnchor = (a: PropAnchor<T>): void => {
    const o = propPlacement(adapter.size(), a.rect);
    adapter.set(a.node.anchor, { x: o.x, y: o.y });
    for (const v of a.views) {
      v.box = propPlacement(adapter.size(), v.rect);
      adapter.set(v.sprite, { ...v.box, x: v.box.x - o.x, y: v.box.y - o.y });
      placePropLoop(a, v);
    }
  };
  /**
   * E-P7: prop anchors in the map's (the command's) order; in each `content`, the base at 0 and patch i at 2 + i. A
   * shot's front planes are anchors in the same layer, above every prop anchor (fork 3).
   */
  const orderProps = (): void => {
    [...anchors].forEach(([key, a], z) => {
      adapter.set(a.node.anchor, { z });
      let patch = 2;
      for (const v of a.views) {
        const z = v.part === 'base' ? 0 : patch++;
        adapter.set(v.sprite, { z });
        // A loop prop's frames sit where its sprite would (SH9).
        const l = propLoops.get(v);
        if (l !== undefined) {
          adapter.set(l.node, { z });
        }
      }
      // A label is written on the art: above its anchor's base and every patch (per-player §6.1).
      for (const e of labels.values()) {
        if (e.view !== null && e.on === key) {
          adapter.set(e.view.node, { z: patch });
        }
      }
    });
    for (const p of bg?.shot?.parts.values() ?? []) {
      if (p.plane?.front === true) {
        adapter.set(p.group, { z: anchors.size });
      }
    }
  };
  const groupAt = (at: Slot, v: View<T>): { x: number; y: number } => {
    const p = charPlacement(adapter.size(), at, v.handle, resolution);
    return { x: p.x, y: p.y };
  };
  const placeCharSprite = (v: View<T>): void => {
    const { h } = charPlacement(adapter.size(), 'center', v.handle, resolution);
    adapter.set(v.sprite, { x: 0, y: 0, w: (h * v.handle.w) / v.handle.h, h });
  };
  const destroyChar = (cv: CharView<T>): void => {
    chars.delete(cv.char);
    destroyView(cv.view);
    sweepCues(cv.group);
    adapter.dropGroup(cv.group);
  };
  /** Character groups in the snapshot's z-order (array order). */
  const orderChars = (s: SceneSnapshot): void => {
    s.chars.forEach((c, z) => {
      const cv = chars.get(c.char);
      if (cv !== undefined) {
        adapter.set(cv.group, { z });
      }
    });
  };

  // ---------------------------------------------------------------------------------------------------------------
  // Labels on the art (per-player §6.2, lane GM6d1): a label view is a node in the `content` of the anchor its `on`
  // names, holding one sprite; the node takes every batch motion of the label and the sprite only the shimmer's alpha.
  // The model is keyed by (room, id), keeps its holds in its own map outside `holds` (fork F9) so `sweep()` never
  // releases a texture a live label sprite draws, and releases a hold when the view that draws it is destroyed.

  /**
   * A bg label's depth node sits directly above the plate (z 0) and under a back plane (z 0.5) and every cast part
   * (z >= 1): it is written on the wall, behind the room's layers (per-player §6.1).
   */
  const LABEL_Z = 0.25;
  /**
   * A SHOT ROOT's ambient node draws over the plate and under its cast. The slot is derived from every z written into
   * that `content`: strictly above the plate sprite (0), a bg label's depth node (LABEL_Z), a back plane (0.5) and the
   * plate mesh (`controller.ts` writes its `zIndex` there - the tests read that row, they never mirror it), and
   * strictly below the lowest cast write (`2i + 1 >= 1`).
   *
   * The degenerate `findIndex === -1` values are deliberately NOT a bound here: a part drawn for a char `rig.cast` does
   * not list gets `2i + 1 = -1` (figure), `2i + 2 = 0` (face) or `2i + 2.5 = 0.5` (motion), so such a part now draws
   * UNDER the ambient instead of tying with it at 0. Nothing in this tree draws one: every part is built from
   * `rig.cast`.
   */
  const AMBIENT_BACK_Z = 0.75;
  /**
   * A `front` rig draws over the whole cast: `2n + 2` is the smallest value above every other write into that `content`
   * - the face patch flat at `2n + 1` (patchFaces), the highest motion node at `2n + 0.5` and the highest face part at
   * `2n` - and it leaves the `.5` slots to the motion nodes. `n` is read from the same rig the patch reads
   * (`v.shot.rig`), so the two cannot differ.
   */
  const AMBIENT_FRONT_Z = (cast: readonly unknown[]): number => 2 * cast.length + 2;
  /** A label's own change (a mask revealed, a new value): the old node crossfades out over the new one. CLAIM defaults for design-animation. */
  const LABEL_CHANGE_MS = 250;
  const LABEL_CHANGE_MS_REDUCED = 150;
  /** The label model: one entry per (room, id), and the views on their way out. */
  const labels = new Map<string, LabelEntry<T>>();
  const leaving = new Set<Leaving<T>>();
  /** The model's own holds: holder → generated id → its outstanding refs and the handle it is bound to. */
  const labelHolds = new Map<string, Map<GeneratedId, { refs: number; handle: TextureHandle<T> | null }>>();
  /** One holder per (room, id) for the executor's life, so a take queued behind another batch joins the same record. */
  const labelHolders = new Map<string, string>();
  let labelMinted = 0;

  const labelKey = (room: RoomId, id: string): string => `${room}\n${id}`;
  const holderFor = (key: string): string => {
    const have = labelHolders.get(key);
    if (have !== undefined) {
      return have;
    }
    labelMinted += 1;
    const holder = `scene:label:#${labelMinted}`;
    labelHolders.set(key, holder);
    return holder;
  };
  /**
   * The record a placement draws: by content, so two labels of one text and size share it. `@<res>` is the registry's
   * tier resolution at acquire (fork F4), so a label is exactly as sharp as the art under it.
   */
  const labelIdOf = (p: LabelPlacement): GeneratedId =>
    `gen/label/${p.style}/${p.rect[2]}x${p.rect[3]}@${registry.tier() === 'half' ? 0.5 : 1}/${p.text}` as GeneratedId;
  const labelSpecOf = (p: LabelPlacement): LabelSpec => ({ text: p.text, style: p.style, w: p.rect[2], h: p.rect[3] });
  const refOf = (holder: string, id: GeneratedId): { refs: number; handle: TextureHandle<T> | null } => {
    let byId = labelHolds.get(holder);
    if (byId === undefined) {
      byId = new Map();
      labelHolds.set(holder, byId);
    }
    let rec = byId.get(id);
    if (rec === undefined) {
      rec = { refs: 0, handle: null };
      byId.set(id, rec);
    }
    return rec;
  };
  /** One ref of (holder, id) back; the last one releases the record. An ended record holds nothing to release. */
  const releaseRef = (holder: string, id: GeneratedId): void => {
    const byId = labelHolds.get(holder);
    const rec = byId?.get(id);
    if (byId === undefined || rec === undefined) {
      return;
    }
    rec.refs -= 1;
    if (rec.refs > 0) {
      return;
    }
    byId.delete(id);
    if (byId.size === 0) {
      labelHolds.delete(holder);
    }
    // An entry bound to an ended record holds nothing; a release by id would act on a newer record of the id.
    if (rec.handle === null || registry.current(id) === rec.handle) {
      registry.release(id, holder);
    }
  };
  /** One ref of an ended record forgotten without a registry release (the identity rule; `reacquire`). */
  const forgetRef = (holder: string, id: GeneratedId): void => {
    const byId = labelHolds.get(holder);
    const rec = byId?.get(id);
    if (byId === undefined || rec === undefined) {
      return;
    }
    rec.refs -= 1;
    if (rec.refs > 0) {
      return;
    }
    byId.delete(id);
    if (byId.size === 0) {
      labelHolds.delete(holder);
    }
  };
  /** Starts a label record's draw now (at enqueue, before the batch builds) and counts one ref on it. */
  const labelTake = (key: string, p: LabelPlacement): LabelTake<T> => {
    const holder = holderFor(key);
    const id = labelIdOf(p);
    const hold = registry.acquireGenerated(id, holder, { spec: labelSpecOf(p), priority: 'visible' });
    refOf(holder, id).refs += 1;
    return { key, holder, id, hold, adopted: false };
  };
  /** The `content` node of the anchor a label names, or null while that anchor is not on stage. */
  const labelContent = (on: 'bg' | AnchorKey): GroupRef | null => (on === 'bg' ? (bg?.node.content ?? null) : (anchors.get(on)?.node.content ?? null));

  /** A label view's box in its anchor's `content`: its rect through the stage's transform, minus the anchor's origin. */
  const placeLabel = (e: LabelEntry<T>): void => {
    const v = e.view;
    if (v === null) {
      return;
    }
    const size = adapter.size();
    if (e.on === 'bg') {
      if (bg?.shot?.rig !== undefined) {
        // A shot root's `content` is in plate px: its anchor carries the rest framing's scale.
        adapter.set(v.node, { x: e.rect[0], y: e.rect[1] });
        adapter.set(v.sprite, { x: 0, y: 0, w: e.rect[2], h: e.rect[3] });
        return;
      }
      const c = backdropPlacement(size);
      const b = propPlacement(size, e.rect);
      adapter.set(v.node, { x: b.x - c.offsetX, y: b.y - c.offsetY });
      adapter.set(v.sprite, { x: 0, y: 0, w: b.w, h: b.h });
      return;
    }
    const a = anchors.get(e.on);
    if (a === undefined) {
      return;
    }
    const o = propPlacement(size, a.rect);
    const b = propPlacement(size, e.rect);
    adapter.set(v.node, { x: b.x - o.x, y: b.y - o.y });
    adapter.set(v.sprite, { x: 0, y: 0, w: b.w, h: b.h });
  };
  const destroyLabelView = (v: LabelView<T>): void => {
    adapter.destroy(v.sprite);
    adapter.dropGroup(v.node);
    if (v.depth !== null) {
      adapter.dropGroup(v.depth);
    }
  };
  const dropLeaving = (l: Leaving<T>): void => {
    if (!leaving.delete(l)) {
      return;
    }
    destroyLabelView(l.view);
    releaseRef(l.holder, l.view.rec.id);
  };
  /** The view fades out over `ms`; its sprite, node and record go when the fade ends (or at the batch's end). */
  const leaveWithFade = (v: LabelView<T>, holder: string, fade: Fade, ms: number): void => {
    const l: Leaving<T> = { view: v, holder };
    leaving.add(l);
    fade(v.node, 1, 0, ms, () => dropLeaving(l));
  };
  /** Every label view under an anchor's `content`, on their way out or still attached: they die before it is dropped. */
  const dropLabelViews = (content: GroupRef): void => {
    for (const e of [...labels.values()]) {
      const v = e.view;
      if (v === null || v.content !== content) {
        continue;
      }
      e.view = null;
      destroyLabelView(v);
      releaseRef(e.holder, v.rec.id);
      if (e.rec?.id === v.rec.id) {
        e.rec = null;
      }
    }
    for (const l of [...leaving]) {
      if (l.view.content === content) {
        dropLeaving(l);
      }
    }
  };
  /**
   * An entry leaves the model for good: a view still on stage dies with the content that holds it (a leaving view),
   * and a record no view draws is released now.
   */
  const dropEntry = (e: LabelEntry<T>): void => {
    const v = e.view;
    e.view = null;
    if (v !== null) {
      leaving.add({ view: v, holder: e.holder });
    }
    if (e.rec !== null && e.rec !== v?.rec) {
      releaseRef(e.holder, e.rec.id);
    }
    e.rec = null;
  };
  /** The entry's view on stage: its node in `content`, its sprite in the node, placed and faded in over `ms`. */
  const attachLabel = (e: LabelEntry<T>, content: GroupRef, fade: Fade, ms: number): void => {
    const rec = e.rec;
    if (rec === null || e.view !== null) {
      return;
    }
    // A bg label gets its own depth node under the anchor's `content`, so the shot's drive can shift it by the grid
    // depth at its rect centre; a label on a prop anchor rides that anchor's depth node.
    const depth = e.on === 'bg' ? adapter.node(content, `label-depth:${e.room}:${e.id}`) : null;
    if (depth !== null) {
      adapter.set(depth, { z: LABEL_Z });
    }
    const node = adapter.node(depth ?? content, `label:${e.room}:${e.id}`);
    let sprite: SpriteRef;
    try {
      sprite = adapter.sprite(e.on === 'bg' ? 'bg' : 'props', rec.handle, node);
    } catch (err) {
      // A sprite that throws takes its fresh nodes with it (backdrop's rule; SH1 cut Q5).
      adapter.dropGroup(node);
      if (depth !== null) {
        adapter.dropGroup(depth);
      }
      throw err;
    }
    e.view = { depth, node, sprite, content, rec, tc0: null, alpha: 1 };
    placeLabel(e);
    fade(node, 0, 1, ms);
  };
  /** A label the command no longer lists: its view fades out with the state crossfade, its record goes with the view. */
  const removeLabel = (e: LabelEntry<T>, fade: Fade, ms: number): void => {
    const v = e.view;
    if (v !== null) {
      e.view = null;
      leaveWithFade(v, e.holder, fade, ms);
    }
    if (e.rec !== null && e.rec !== v?.rec) {
      releaseRef(e.holder, e.rec.id);
    }
    e.rec = null;
  };
  /**
   * The batch's labels: a `labels` command replaces its room's set - the same id and text kept, a changed text
   * crossfaded, a removed label faded out, a new one faded in - and every entry is then reconciled with the anchors on
   * stage, so a label whose anchor is not there waits in the model and attaches when it appears.
   */
  const syncLabels = (b: Batch<T>, got: ReadonlyMap<string, TextureHandle<T>>, fade: Fade, ms: number): void => {
    // A command applies only when its `bg` is the bg the batch leaves on stage; any other is ignored - no view, no
    // texture, nothing waits (per-player §6.2, reconcile r2 W2).
    const cmd = b.cmds.find((c): c is LabelsCommand => c.kind === 'labels' && c.bg === b.target.bg);
    if (cmd !== undefined) {
      offShimmer ??= loop.addAmbient(shimmerSource);
      const changeMs = deps.reduced === true ? LABEL_CHANGE_MS_REDUCED : LABEL_CHANGE_MS;
      const want = new Map<string, LabelPlacement>();
      for (const p of cmd.labels) {
        want.set(labelKey(cmd.room, p.id), p);
      }
      // Every label of another room still attached fades out (a prop shown in both rooms keeps its anchor).
      for (const [key, e] of [...labels]) {
        if (e.room !== cmd.room) {
          labels.delete(key);
          removeLabel(e, fade, ms);
        }
      }
      for (const [key, e] of [...labels]) {
        if (!want.has(key)) {
          labels.delete(key);
          removeLabel(e, fade, ms);
        }
      }
      for (const [key, p] of want) {
        const t = b.labelTakes.get(key);
        const handle = got.get(key);
        const id = t?.id ?? labelIdOf(p);
        const e: LabelEntry<T> = labels.get(key) ?? {
          key,
          room: cmd.room,
          id: p.id,
          holder: holderFor(key),
          bg: cmd.bg,
          on: p.on,
          rect: p.rect,
          style: p.style,
          text: p.text,
          masked: p.masked,
          rec: null,
          view: null,
          fadeMs: null,
        };
        labels.set(key, e);
        const changed = e.rec?.id !== id;
        e.bg = cmd.bg;
        e.on = p.on;
        e.rect = p.rect;
        e.style = p.style;
        e.text = p.text;
        e.masked = p.masked;
        e.fadeMs = null;
        if (t !== undefined && handle !== undefined && changed) {
          // The record changes: an attached view crossfades out over the new one and keeps its record until it is gone.
          // A label that was not on stage (a new one, or one waiting for its anchor) has nothing to crossfade from, so
          // it comes in with the batch's own time.
          const old = e.rec;
          const v = e.view;
          if (v !== null) {
            e.view = null;
            leaveWithFade(v, e.holder, fade, changeMs);
            e.fadeMs = changeMs;
          } else if (old !== null) {
            releaseRef(e.holder, old.id);
          }
          e.rec = { id, handle };
          t.adopted = true;
        }
      }
    }
    // A batch that leaves another bg on stage (a cut) drops that room's set: no label waits across a cut, and a view
    // still on stage dies with the root or the anchor that holds it.
    for (const [key, e] of [...labels]) {
      if (e.bg !== b.target.bg) {
        labels.delete(key);
        dropEntry(e);
      }
    }
    for (const e of [...labels.values()]) {
      const content = labelContent(e.on);
      if (e.view !== null && e.view.content !== content) {
        const v = e.view;
        e.view = null;
        if (content === null) {
          // Its anchor left the stage: the view and the record it draws go with it; the entry waits for a command.
          destroyLabelView(v);
          releaseRef(e.holder, v.rec.id);
          if (e.rec?.id === v.rec.id) {
            e.rec = null;
          }
        } else {
          // Its anchor changed (a crossfade's old root): the old view dies with that anchor's content, while the
          // entry's record stays with the view that follows the label - so the leaving view takes a ref of its own and
          // gives it back when it is dropped (the count never reaches zero while a view draws).
          refOf(e.holder, v.rec.id).refs += 1;
          leaving.add({ view: v, holder: e.holder });
        }
      }
      if (e.view === null && content !== null && e.rec !== null && !ended(e.rec.handle)) {
        attachLabel(e, content, fade, e.fadeMs ?? ms);
        e.fadeMs = null;
      } else if (e.view !== null) {
        placeLabel(e);
      }
    }
    orderProps();
  };
  /** Every entry with a live record takes its anchor's `content` on the current adapter, at once (a rebind, a re-acquire). */
  const attachLabelsNow = (): void => {
    for (const e of [...labels.values()]) {
      const content = labelContent(e.on);
      if (e.view === null && content !== null && e.rec !== null && !ended(e.rec.handle)) {
        attachLabel(e, content, setNow, 0);
      } else if (e.view !== null) {
        placeLabel(e);
      }
    }
    orderProps();
  };
  /** The model goes with the stage it described: a restore's snapshot never carries labels (a resume re-derives them). */
  const clearLabels = (): void => {
    for (const e of [...labels.values()]) {
      if (e.view !== null) {
        destroyLabelView(e.view);
        e.view = null;
      }
      if (e.rec !== null) {
        releaseRef(e.holder, e.rec.id);
        e.rec = null;
      }
    }
    labels.clear();
    for (const l of [...leaving]) {
      dropLeaving(l);
    }
  };
  /** A new stage (rebind): the old stage's label nodes and sprites die with its Application; the model keeps its records. */
  const rebindLabels = (): void => {
    for (const l of [...leaving]) {
      leaving.delete(l);
      releaseRef(l.holder, l.view.rec.id);
    }
    for (const e of labels.values()) {
      e.view = null;
    }
  };
  /** After a revive: a label record that ended leaves the stage at once and the model takes it again (a failed revive). */
  const reacquireLabels = (): void => {
    for (const e of [...labels.values()]) {
      const rec = e.rec;
      if (rec === null || !ended(rec.handle)) {
        continue;
      }
      if (e.view !== null) {
        destroyLabelView(e.view);
        e.view = null;
      }
      forgetRef(e.holder, rec.id);
      e.rec = null;
      const t = labelTake(e.key, { id: e.id, on: e.on, rect: e.rect, text: e.text, masked: e.masked, style: e.style });
      void t.hold.then((r) => {
        if (destroyed || labels.get(e.key) !== e) {
          releaseRef(t.holder, t.id);
          return;
        }
        if (!r.ok) {
          releaseRef(t.holder, t.id);
          if (r.error.kind !== 'aborted') {
            onSkip(r.error);
          }
          return;
        }
        e.rec = { id: t.id, handle: r.value };
        attachLabelsNow();
      });
    }
  };

  /**
   * The label model's one source for every masked label view (per-player §6.3): the loop draws a frame for it at the
   * ambient cap while no batch runs. It is never in `active`, so `stats().activeTimelines` does not count it,
   * `complete()` never ends it and `apply` never waits on it.
   */
  let shimmerFrozen = false;
  const shimmerSource: AmbientSource = {
    layer: 'stage',
    continuous: () => !shimmerFrozen && [...labels.values()].some((e) => e.masked && e.view !== null),
    step: (time) => {
      for (const e of labels.values()) {
        const v = e.view;
        if (v === null || !e.masked) {
          continue;
        }
        v.tc0 ??= time.tc;
        const alpha = 0.775 + 0.225 * Math.cos((2 * Math.PI * (time.tc - v.tc0)) / SHIMMER_MS);
        // The sprite only: the node takes the batch's fades and motions (one writer per property).
        adapter.set(v.sprite, { alpha });
        v.alpha = alpha;
      }
    },
    nextChangeMs: () => null,
    setMode: (m) => {
      shimmerFrozen = m.frozen;
      if (!m.frozen) {
        return false;
      }
      // The e2e rest picture: every masked sprite at alpha 1, and one frame to draw it.
      let changed = false;
      for (const e of labels.values()) {
        const v = e.view;
        if (v === null || !e.masked || v.alpha === 1) {
          continue;
        }
        adapter.set(v.sprite, { alpha: 1 });
        v.alpha = 1;
        changed = true;
      }
      if (changed) {
        loop.requestRender();
      }
      return changed;
    },
  };
  /**
   * The source is registered once, when the model first takes a `labels` command, and stays registered for the
   * executor's life (`rebind` registers nothing); the remover runs in `destroy()`. Registering it at construction
   * would add a source to the loop of every executor, including the ones that never show a label.
   */
  let offShimmer: (() => void) | null = null;

  const finish = (b: Batch<T>): void => {
    if (b.finished) {
      return;
    }
    b.finished = true;
    // Every `anim:` / `fx:` motion ends at identity (CH D23): GSAP rounds a tweened value, so the state is set exactly.
    for (const a of bg?.shot?.anims ?? []) {
      Object.assign(a, REST_ANIM);
    }
    if (shake.x !== 0 || shake.y !== 0) {
      shake = { x: 0, y: 0 };
      pushWorld();
    }
    if (b.tl !== null) {
      active.delete(b.tl);
      b.tl.kill();
      b.tl = null;
      loop.end();
    } else {
      loop.requestRender();
    }
    // The label model's own housekeeping, before any anchor is dropped: a take this batch never adopted gives its
    // ref back, and a view still on its way out goes now.
    for (const t of b.labelTakes.values()) {
      if (!t.adopted) {
        releaseRef(t.holder, t.id);
      }
    }
    for (const l of [...leaving]) {
      dropLeaving(l);
    }
    // Batches build one at a time, so whatever still retires, and every live target, belongs to this one.
    for (const f of [...flats]) {
      dropFlat(f);
    }
    for (const r of [...retiring]) {
      retireNow(r);
    }
    const i = unfinished.indexOf(b);
    if (i >= 0) {
      unfinished.splice(i, 1);
    }
    sweepFor(b);
    // The batch settles before its motion sync (triage r4 L2): whatever the motion path does, the story goes on.
    b.settle();
    syncMotion();
  };

  /** Builds the batch's stage changes on `tl` and hands it to the batch (or ends the batch when it has no time). */
  const compose = (b: Batch<T>, got: ReadonlyMap<string, TextureHandle<T>>, gotLabels: ReadonlyMap<string, TextureHandle<T>>, tl: Timeline): void => {
    const target = b.target;
    const want = slots(target, b.rigs, b.ambient);
    const rig = target.bg === null ? undefined : b.rigs?.get(target.bg);
    const detachedEntry = hasDetachedHair(rig) && bg?.handle.id !== want.get('bg');
    const sec = (ms: number): number => (b.instant ? 0 : Math.max(0, ms) / 1000);
    /** The swap point comes later than the build: at black, or when the old root retires. */
    let later = false;
    /** The exact dissolve's target: the swap point is right after its render, whether or not a window is reported. */
    let flat: Flat | null = null;
    /** The face changes the batch patches (S15): listed by a batch whose props change at once, patched at the end. */
    let swaps: FaceSwap<T>[] | null = null;
    /** Q7: when a scene or a bg puts the camera back to rest (s: 0, or at black for a dip); null: the drawn one holds. */
    let camCut: number | null = null;
    /** S1: a take's crossfade onto the shot on stage returns the camera to the target's framing over its time (ms). */
    let camMs = 0;
    /**
     * The batch's handle for a slot only while its record is live, read in the same step as the sprite it makes,
     * also at a fade's midpoint (identity rule item 1). Else the slot is built as a skipped visual.
     */
    const handleFor = (slot: string): TextureHandle<T> | undefined => {
      const id = want.get(slot);
      // On a retry only the failed file was taken again. Its companion plate and the other slots are still held.
      const h = got.get(slot) ?? (detachedEntry && id !== undefined ? holds.get(holderOf(slot))?.get(id)?.bound : null);
      return h == null || ended(h) ? undefined : h;
    };
    /** A shot part's slot: the batch's take, else the live record an earlier batch's take holds for the target's id. */
    const shotHandle: HandleOf<T> = (slot) => {
      const id = want.get(slot);
      const h = handleFor(slot) ?? (id === undefined ? null : holds.get(holderOf(slot))?.get(id)?.bound);
      return h === null || h === undefined || ended(h) ? undefined : h;
    };
    /** The target's ambient rigs, when its bg has any (SH9, 05a §5.7); their sprites read their file through the batch. */
    const ambientOf = (): { rigs: readonly AmbientRig[]; handleOf: HandleOf<T>; want: ReadonlyMap<string, AssetId> } | undefined => {
      const rigs = target.bg === null ? undefined : b.ambient.get(target.bg);
      return rigs === undefined || rigs.length === 0 ? undefined : { rigs, handleOf: shotHandle, want };
    };
    /** The target's shot, when its bg has a rig: the root draws its faces. */
    const shotOf = (): Parameters<typeof backdrop>[3] => {
      return rig && { rig, faces: facesOf(target), handleOf: shotHandle };
    };
    const ready = (): boolean => !detachedEntry || (handleFor('bg') !== undefined && shotHandle('sheet') !== undefined);
    /**
     * The faces of the shot on stage to the target's, over each face command's time (200 ms by default); with `swaps`,
     * built and listed for patchFaces.
     */
    const syncFaces = (now = false, swaps?: FaceSwap<T>[]): void => {
      if (bg !== null) {
        const msOf = (c: CharId): number =>
          now ? 0 : (b.cmds.find((x): x is Extract<VisualCommand, { kind: 'face' }> => x.kind === 'face' && x.char === c)?.ms ?? 200);
        drawFaces(bg, facesOf(target), shotHandle, fade, msOf, swaps);
      }
    };
    /**
     * S15 (shots §5.5, D9, review O1): each timed face change on the shot root as an exact patch, the union of its old
     * and new groups' boxes rendered at the after-state into a target in the root's content above every part. Every
     * changed face is set to its after-state, every patch rendered, then every face back at its before-state; a patch
     * fades in over its face's time, and at its end the new group shows, the old one goes and the target is dropped. A
     * face whose patch is refused (no target member, no room in the band, past the cap, a closed render gate) takes
     * K7, counted in `flatRefused`; one with no time changes at once.
     */
    /**
     * The drawn camera to the target's (S20, shots §5.4, Q7): a scene or a bg puts it back to rest at the cut point (at
     * once, or at black for a dip); then the batch's move tweens from there to the target's framing over its time
     * (power1.inOut, on the batch's timeline, so a tap completes it); a take's crossfade onto the shot on stage returns
     * it over the crossfade's time (S1); any other change (a restore, an instant batch) is set at once. A stage at rest
     * that stays at rest (every legacy chapter) writes nothing.
     */
    const camera = (): void => {
      const rig = target.bg === null ? undefined : b.rigs?.get(target.bg);
      drawnCam = target.cam ?? REST_CAM;
      const end = framingOf(rig, drawnCam);
      const at = camCut ?? 0;
      const from = camCut === null ? world : REST_WORLD;
      if (camCut !== null && !sameWorld(world, REST_WORLD)) {
        if (at === 0) {
          writeWorld(REST_WORLD);
        } else {
          tl.call(() => writeWorld(REST_WORLD), undefined, at);
        }
      }
      if (sameWorld(from, end)) {
        return;
      }
      const move = find(b.cmds, 'cam');
      const d = deps.reduced === true ? 0 : sec(move === undefined ? camMs : (move.ms ?? CAM_MS[move.cam.kind]));
      if (d === 0) {
        if (at === 0) {
          writeWorld(end);
        } else {
          tl.call(() => writeWorld(end), undefined, at);
        }
        return;
      }
      // The eased ratio, not the delta: GSAP rounds a tweened value to 1e-6, and the held framing must be exact.
      const p = { t: 0 };
      const lerp = (t: number): WorldDelta =>
        t >= 1 ? end : { x: from.x + (end.x - from.x) * t, y: from.y + (end.y - from.y) * t, scale: from.scale + (end.scale - from.scale) * t };
      tl.to(p, { t: 1, duration: d, ease: 'power1.inOut', onUpdate: () => writeWorld(lerp(p.t)) }, at);
    };
    const patchFaces = (swaps: readonly FaceSwap<T>[]): void => {
      const root = bg;
      const rig = root?.shot?.rig;
      const show = (p: Part<T> | undefined, alpha: number): void => {
        if (p !== undefined) {
          adapter.set(p.group, { alpha });
        }
      };
      const timed = (s: FaceSwap<T>): boolean => sec(s.ms) > 0;
      if (root === null || rig === undefined || adapter.flatten === undefined || !swaps.some(timed)) {
        for (const s of swaps) {
          flatRefused += timed(s) ? 1 : 0;
          crossfadeFace(fade, s);
        }
        return;
      }
      // Plate px to stage px through the root's rest framing and the world's delta (review O2: the one written last).
      const rest = restFraming(rig, adapter.size(), resolution, deps.shots?.half() ?? false);
      const at = { x: world.x + world.scale * rest.x, y: world.y + world.scale * rest.y, k: world.scale * rest.k };
      for (const s of swaps) {
        show(s.old, 0);
        show(s.next, 1);
      }
      const made = swaps.map((s): Flat | null => {
        const area = [s.old?.area, s.next?.area].filter((x): x is Box4 => x !== undefined).reduce(unionBox);
        const p = timed(s) ? patchPlan(area, at, resolution) : null;
        if (p === null) {
          flatRefused += timed(s) ? 1 : 0;
          return null;
        }
        return makeFlat('flat:patch', p.plan, { kind: 'group', parent: root.node.content, x: p.x, y: p.y, k: p.k, z: 2 * rig.cast.length + 1 });
      });
      swaps.forEach((s, i) => {
        const f = made[i] ?? null;
        show(s.old, 1);
        if (f === null) {
          crossfadeFace(fade, s);
          return;
        }
        show(s.next, 0);
        fade(f.ref, 0, 1, s.ms, () => {
          show(s.next, 1);
          s.out?.();
          dropFlat(f);
        });
      });
    };

    /** Tweens an alpha from → to from t = 0; with no time it is set at once and `onEnd` runs now. */
    const fade = (on: SpriteRef | GroupRef, from: number, to: number, ms: number, onEnd?: () => void): void => {
      const d = sec(ms);
      if (d === 0) {
        adapter.set(on, { alpha: to });
        onEnd?.();
        return;
      }
      adapter.set(on, { alpha: from });
      const p = { a: from };
      tl.to(p, { a: to, duration: d, onUpdate: () => adapter.set(on, { alpha: p.a }), onComplete: onEnd }, 0);
    };
    /** A prop view's art: its own sprite, or - a loop prop (SH9) - the node its frames sit in (its sprite stays hidden). */
    const fadeView = (v: PropView<T>, from: number, to: number, ms: number, onEnd?: () => void): void => {
      const l = propLoops.get(v);
      fade(l === undefined ? v.sprite : l.node, from, to, ms, onEnd);
    };
    const move = (g: GroupRef, from: { x: number; y: number }, to: { x: number; y: number }, ms: number): void => {
      const d = sec(ms);
      if (d === 0) {
        adapter.set(g, to);
        return;
      }
      const p = { ...from };
      tl.to(p, { x: to.x, y: to.y, duration: d, ease: 'power1.inOut', onUpdate: () => adapter.set(g, { x: p.x, y: p.y }) }, 0);
    };
    /** Fade through black: black in over ms / 2, `atBlack` while black, black out over ms / 2. */
    const dip = (ms: number, atBlack: () => void): void => {
      // A context loss can end the sheet's record between the take and black.
      const swapAtBlack = (): void => {
        if (ready()) {
          atBlack();
        }
      };
      const half = sec(ms) / 2;
      if (half === 0) {
        swapAtBlack();
        return;
      }
      const p = { a: fxAlpha };
      const write = (): void => {
        fxAlpha = p.a;
        adapter.fx(p.a);
      };
      tl.to(p, { a: 1, duration: half, onUpdate: write }, 0);
      tl.call(swapAtBlack, undefined, half);
      tl.to(p, { a: 0, duration: half, onUpdate: write }, half);
    };

    /** A sprite that throws takes its fresh group with it (backdrop's rule; SH1 cut Q5). */
    const newChar = (c: CharId, at: Slot, h: TextureHandle<T>, alpha: number): CharView<T> => {
      const group = adapter.group(c);
      let sprite: SpriteRef;
      try {
        sprite = adapter.sprite('chars', h, group);
      } catch (e) {
        adapter.dropGroup(group);
        throw e;
      }
      const view: View<T> = { slot: charSlot(c), handle: h, sprite };
      const cv: CharView<T> = { char: c, group, at, view };
      chars.set(c, cv);
      placeCharSprite(view);
      adapter.set(group, { ...groupAt(at, view), alpha });
      return cv;
    };

    /** The background now: kept when the asset is unchanged, else replaced; a missing texture keeps the old one. */
    const swapBg = (): void => {
      const id = want.get('bg') ?? null;
      if ((bg?.handle.id ?? null) === id) {
        return;
      }
      const h = handleFor('bg');
      if (id !== null && h === undefined) {
        return;
      }
      const incoming = detachedEntry && h !== undefined ? backdrop('bg', h, 1, shotOf(), ambientOf()) : null;
      if (bg !== null) {
        destroyBackdrop(bg);
        bg = null;
      }
      if (h !== undefined) {
        bg = incoming ?? backdrop('bg', h, 1, shotOf(), ambientOf());
      }
    };
    /**
     * Props to the target over `ms` (§6.1, E-P1, E-P7), its placements grouped by anchor key in the command's order.
     * A key with no anchor takes over an anchor that shows one of its props, when the target does not name that
     * anchor's key: re-keyed, not faded (a format-1 save's at-less keys against the room's `at`, either way). An anchor
     * the target does not name, or with nothing it can show, fades out whole; in a kept anchor a view whose prop is gone
     * fades out (an old base over the new one), a new base goes under the old one and a new patch fades in above it; a
     * new anchor fades in with its art.
     */
    const syncProps = (ms: number): void => {
      // A prop shown now keeps its live record wherever it moves: into an anchor the target names, or out of one to its
      // own key, it is drawn at the new key in this batch without a take (RULINGS 245 Q8, GM6a cut deviation 5).
      const shown = new Map<PropId, TextureHandle<T>>();
      for (const a of anchors.values()) {
        for (const v of a.views) {
          if (!ended(v.handle)) {
            shown.set(v.prop, v.handle);
          }
        }
      }
      const propHandle = (p: PropId): TextureHandle<T> | undefined => handleFor(propSlot(p)) ?? shown.get(p);
      const byKey = new Map<string, PropPlacement[]>();
      for (const p of target.props) {
        byKey.set(p.at ?? p.prop, [...(byKey.get(p.at ?? p.prop) ?? []), p]);
      }
      for (const [k, ps] of byKey) {
        for (const [j, a] of [...anchors]) {
          if (!anchors.has(k) && !byKey.has(j) && a.views.some((v) => ps.some((p) => p.prop === v.prop))) {
            anchors.delete(j);
            anchors.set(k, a);
          }
        }
      }
      /** Shown in `a`, or its texture is here. */
      const can = (a: PropAnchor<T> | undefined, p: PropPlacement): boolean =>
        a?.views.some((v) => v.prop === p.prop) === true || propHandle(p.prop) !== undefined;
      for (const [k, a] of [...anchors]) {
        if (!(byKey.get(k) ?? []).some((p) => can(a, p))) {
          anchors.delete(k);
          fade(a.node.anchor, 1, 0, ms, retire(a.views, a.node.anchor, [], a.node.content));
        }
      }
      const next: Array<[string, PropAnchor<T>]> = [];
      // What this pass makes, for the unmake when a sprite throws (the shots plan's SH1 item 2 (b), RULINGS 198 W2).
      const made: PropView<T>[] = [];
      const fresh: AnchorRef[] = [];
      try {
        for (const [k, ps] of byKey) {
          const kept = anchors.get(k);
          const live = ps.filter((p) => can(kept, p));
          const first = live.find((p) => p.part !== 'patch') ?? live[0];
          if (first === undefined) {
            continue;
          }
          const a: PropAnchor<T> = kept ?? { node: adapter.anchor('props', k), rect: first.rect, views: [] };
          if (kept === undefined) {
            fresh.push(a.node);
          }
          let baseLeaves = false;
          const views: PropView<T>[] = [];
          for (const v of a.views) {
            const p = ps.find((x) => x.prop === v.prop);
            if (p === undefined) {
              if (v.part === 'base') {
                baseLeaves = true;
                adapter.set(v.sprite, { z: 1 });
                const l = propLoops.get(v);
                if (l !== undefined) {
                  adapter.set(l.node, { z: 1 });
                }
              }
              fadeView(v, 1, 0, ms, retire([v], null));
            } else {
              v.rect = p.rect;
              views.push(v);
            }
          }
          // A leaving view is retiring now: if a sprite below throws, the anchor must not track it once it is destroyed
          // (critique r2 W1, RULINGS 200).
          a.views = [...views];
          for (const p of live) {
            const h = propHandle(p.prop);
            if (h !== undefined && !views.some((v) => v.prop === p.prop)) {
              const v: PropView<T> = {
                slot: propSlot(p.prop),
                handle: h,
                sprite: adapter.sprite('props', h, a.node.content),
                prop: p.prop,
                part: p.part ?? 'base',
                rect: p.rect,
                box: propPlacement(adapter.size(), p.rect),
              };
              views.push(v);
              made.push(v);
              attachPropLoop(a, v);
              if (kept !== undefined && (v.part === 'patch' || !baseLeaves)) {
                fadeView(v, 0, 1, ms);
              }
            }
          }
          a.views = [...views.filter((v) => v.part === 'base'), ...views.filter((v) => v.part === 'patch')];
          if (kept === undefined) {
            fade(a.node.anchor, 0, 1, ms);
          }
          next.push([k, a]);
        }
      } catch (e) {
        // A sprite this pass made that no anchor still in `anchors` tracks is destroyed, then every anchor it made is
        // dropped; a kept anchor keeps the views assigned to it. The views it retired go at finish().
        const tracked = new Set([...anchors.values()].flatMap((a) => a.views));
        made.filter((v) => !tracked.has(v)).forEach(destroyView);
        fresh.forEach((n) => adapter.dropGroup(n.anchor));
        throw e;
      }
      anchors.clear();
      for (const [k, a] of next) {
        anchors.set(k, a);
        placeAnchor(a);
      }
      syncPropLoops();
      orderProps();
      // D10: the pending cues meet the anchors this pass made final; the list is empty after it.
      drainCues();
    };

    const syncCgView = (): void => {
      const cgId = want.get('cg') ?? null;
      if ((cg?.handle.id ?? null) === cgId) {
        return;
      }
      const cgCmd = find(b.cmds, 'cg');
      const ms = cgCmd === undefined || cgCmd.t === 'cut' ? 0 : cgCmd.ms;
      const old = cg;
      const h = handleFor('cg');
      if (cgId === null && old !== null) {
        cg = null;
        fade(old.node.anchor, 1, 0, ms, retire([old], old.node.anchor, [], old.node.content));
      } else if (h !== undefined) {
        cg = backdrop('cg', h, 0);
        fade(cg.node.anchor, 0, 1, ms, old === null ? undefined : retire([old], old.node.anchor));
      }
    };
    if (!ready()) {
      // A covered restore can publish the CG immediately while its complete shot is still loading underneath.
      if (b.instant && target.cg !== null) {
        syncCgView();
        syncCg();
      }
      tl.kill();
      finish(b);
      return;
    }

    const scene = find(b.cmds, 'scene');
    if (scene !== undefined) {
      camCut = sec(scene.t === 'cut' ? 0 : scene.ms) / 2;
      // §7 step 2: while black, hide every character, remove the CG and the props, set the bg, apply the shows.
      dip(scene.t === 'cut' ? 0 : scene.ms, () => {
        for (const cv of [...chars.values()]) {
          if (want.get(charSlot(cv.char)) !== cv.view.handle.id) {
            destroyChar(cv);
          }
        }
        if (cg !== null) {
          destroyBackdrop(cg);
          cg = null;
          // A timed dip runs this after the batch's own syncCg(): the cover mirrors cg !== null here too (review r1 I2).
          syncCg();
        }
        const keptProps = new Set<string>(target.props.map((p) => p.at ?? p.prop));
        for (const [k, a] of [...anchors]) {
          if (!keptProps.has(k)) {
            anchors.delete(k);
            destroyAnchor(a);
          }
        }
        swapBg();
        syncFaces(true);
        for (const c of target.chars) {
          const cv = chars.get(c.char);
          const h = handleFor(charSlot(c.char));
          if (cv !== undefined) {
            cv.at = c.at;
            adapter.set(cv.group, { ...groupAt(c.at, cv.view), alpha: 1 });
          } else if (h !== undefined) {
            newChar(c.char, c.at, h, 1);
          }
        }
        syncProps(0);
        syncLabels(b, gotLabels, fade, 0);
        orderChars(target);
        swap(b);
      });
      later = true;
    } else {
      // §7 step 3: bg, show, hide, cg (and props) start together.
      const bgCmd = find(b.cmds, 'bg');
      if (bgCmd !== undefined && bgCmd.t === 'fade') {
        camCut = sec(bgCmd.ms) / 2;
        dip(bgCmd.ms, () => {
          swapBg();
          syncFaces(true);
          syncProps(0);
          syncLabels(b, gotLabels, fade, 0);
          swap(b);
        });
        later = true;
      } else if (bgCmd !== undefined && bgCmd.t === 'crossfade') {
        const id = want.get('bg') ?? null;
        const h = handleFor('bg');
        const old = bg;
        // Another root (or a kept one, its plate failed) is a cut at t = 0; the shot on stage is a take (S1).
        if ((old?.handle.id ?? null) !== id) {
          camCut = 0;
        } else {
          camMs = bgCmd.ms;
        }
        if ((old?.handle.id ?? null) !== id && h !== undefined) {
          // D2: another shot of a shot chapter over a root on stage, in time, is the exact dissolve (shots §5.5): the
          // target holds the old stage's pixels, so the old root goes now and the new one is built opaque under it.
          flat = old !== null && b.rigs !== null && sec(bgCmd.ms) > 0 ? makeFlat('flat:dissolve', snapshotPlan(adapter.size(), resolution), { kind: 'screen' }) : null;
          if (flat !== null && old !== null) {
            const f = flat;
            try {
              const incoming = detachedEntry ? backdrop('bg', h, 1, shotOf(), ambientOf()) : null;
              destroyBackdrop(old);
              bg = null;
              bg = incoming ?? backdrop('bg', h, 1, shotOf(), ambientOf());
            } catch (e) {
              dropFlat(f);
              throw e;
            }
            fade(f.ref, 1, 0, bgCmd.ms, () => dropFlat(f));
          } else {
            // New over old, never a symmetric fade (K7); the old one is destroyed when the new one is opaque. The
            // dissolve's fallback (CH D15) and the legacy crossfade: the new root over the old, which retires whole.
            bg = backdrop('bg', h, 0, shotOf(), ambientOf());
            if (old === null) {
              fade(bg.node.anchor, 0, 1, bgCmd.ms);
            } else {
              const retireOld = retireBackdrop(old);
              later = true;
              fade(bg.node.anchor, 0, 1, bgCmd.ms, () => {
                retireOld();
                swap(b);
              });
            }
          }
        }
        // Under a target the faces and props change at once: it covers the old ones, and a fade under it would show late.
        syncFaces(flat !== null);
        syncProps(flat === null ? bgCmd.ms : 0);
        syncLabels(b, gotLabels, fade, flat === null ? bgCmd.ms : 0);
      } else {
        if (bgCmd !== undefined) {
          camCut = 0;
        }
        swapBg();
        // A face change fades no props here: its patch renders once the batch's instant changes are written (S15).
        swaps = [];
        syncFaces(false, swaps);
        syncProps(0);
        syncLabels(b, gotLabels, fade, 0);
      }

      const hides = b.cmds.filter((c) => c.kind === 'hide');
      for (const cv of [...chars.values()]) {
        if (!want.has(charSlot(cv.char))) {
          const h = hides.find((c) => c.char === 'all' || c.char === cv.char);
          chars.delete(cv.char);
          fade(cv.group, 1, 0, h === undefined || h.t === 'cut' ? 0 : h.ms, retire([cv.view], cv.group));
        }
      }
      for (const c of target.chars) {
        // A face is a show without `at` or `t`: the expression crossfade, 200 ms by default. A show of the same
        // character in the batch governs the timing (SH1 review M2); the state keeps §7's order (reduce).
        const of = (kind: 'show' | 'face'): Extract<VisualCommand, { kind: 'show' | 'face' }> | undefined =>
          b.cmds.find((x): x is Extract<VisualCommand, { kind: 'show' | 'face' }> => (x.kind === 'show' || x.kind === 'face') && x.kind === kind && x.char === c.char);
        const show = of('show') ?? of('face');
        const ms = (byDefault: number): number => (show === undefined || (show.kind === 'show' && show.t === 'cut') ? 0 : (show.ms ?? byDefault));
        const cv = chars.get(c.char);
        const id = want.get(charSlot(c.char));
        const h = handleFor(charSlot(c.char));
        if (cv === undefined) {
          if (h !== undefined) {
            fade(newChar(c.char, c.at, h, 0).group, 0, 1, ms(300));
          }
          continue;
        }
        const moved = cv.at !== c.at;
        const changed = cv.view.handle.id !== id && h !== undefined;
        const d = ms(moved ? 400 : changed ? 200 : 300);
        if (changed) {
          const old = cv.view;
          cv.view = { slot: old.slot, handle: h, sprite: adapter.sprite('chars', h, cv.group) };
          placeCharSprite(cv.view);
          fade(cv.view.sprite, 0, 1, d, retire([old], null));
        }
        if (moved) {
          const from = groupAt(cv.at, cv.view);
          cv.at = c.at;
          move(cv.group, from, groupAt(c.at, cv.view), d);
        }
      }
      orderChars(target);

      syncCgView();
    }

    syncCg();
    // The camera first, so a patch renders under the world it shows from t = 0.
    camera();
    if (swaps !== null) {
      patchFaces(swaps);
    }

    if (flat !== null) {
      // The old shot's holders go with the snapshot (§5.5 step 3), reported as the swap or as a release.
      sweepFor(b);
    } else if (!later) {
      swap(b);
    }

    /** `hop` / `bounce` (05a §5.6): the figure plane's group moves; without a plane the motion is skipped and logged. */
    const hop = (char: CharId, motion: 'hop' | 'bounce', ms: number | null, at: number): void => {
      const member = (b.target.bg === null ? undefined : b.rigs?.get(b.target.bg))?.cast.find((m) => m.char === char);
      if (member === undefined || member.figure === null) {
        console.error(`scene: ${char} has no figure plane, so ${motion} was skipped`);
        return;
      }
      const d = sec(ms ?? MOTION_MS[motion]);
      if (d === 0) {
        return;
      }
      // The plane is looked up as the tween runs: a batch that builds the shot has no part before its swap point.
      const p = { y: 0 };
      const write = (): void => {
        const plane = bg?.shot?.parts.get(`figure:${char}`);
        if (plane !== undefined) {
          adapter.set(plane.group, { y: p.y });
        }
      };
      const settle = (): void => {
        const plane = bg?.shot?.parts.get(`figure:${char}`);
        if (plane !== undefined) {
          adapter.set(plane.group, { y: 0 });
        }
      };
      const up = motion === 'hop' ? HOP_PX : BOUNCE_PX;
      const n = motion === 'hop' ? 1 : 2;
      const q = d / (2 * n);
      for (let i = 0; i < n; i += 1) {
        tl.to(p, { y: -up, duration: q, ease: 'sine.out', onUpdate: write }, at + 2 * i * q);
        tl.to(p, { y: 0, duration: q, ease: 'sine.in', onUpdate: write, onComplete: settle }, at + (2 * i + 1) * q);
      }
    };
    /**
     * One `anim:` one-shot (05a §5.6): the head plateau and figure field of `char`, which the shot's drive reads. A
     * batch-local proxy is tweened and copied into the shot on stage's state as it runs, so a batch that swaps the
     * shot writes the root that is on stage then; `hop` / `bounce` move the figure plane instead.
     */
    const animShot = (char: CharId, motion: Motion, ms: number | null): void => {
      const at = tl.duration();
      if (motion === 'hop' || motion === 'bounce') {
        hop(char, motion, ms, at);
        return;
      }
      const d = sec(ms ?? MOTION_MS[motion]);
      if (d === 0) {
        return;
      }
      const p = { ...REST_ANIM };
      const write = (): void => {
        const i = bg?.shot?.rig.cast.findIndex((m) => m.char === char) ?? -1;
        const a = i < 0 ? undefined : bg?.shot?.anims[i];
        if (a !== undefined) {
          Object.assign(a, p);
        }
      };
      const half = d / 2;
      switch (motion) {
        case 'nod':
          tl.to(p, { nod: NOD_PX, duration: half, ease: 'sine.out', onUpdate: write }, at);
          tl.to(p, { nod: 0, duration: half, ease: 'sine.in', onUpdate: write }, at + half);
          break;
        case 'shake': {
          // rot ±1.2 deg x 2: two swings out and back, a quarter of the motion each.
          const q = d / 4;
          tl.to(p, { shake: SHAKE_RAD, duration: q, ease: 'sine.inOut', onUpdate: write }, at);
          tl.to(p, { shake: -SHAKE_RAD, duration: q, ease: 'sine.inOut', onUpdate: write }, at + q);
          tl.to(p, { shake: SHAKE_RAD, duration: q, ease: 'sine.inOut', onUpdate: write }, at + 2 * q);
          tl.to(p, { shake: 0, duration: q, ease: 'sine.inOut', onUpdate: write }, at + 3 * q);
          break;
        }
        case 'lean_in':
        case 'lean_back':
          tl.to(p, { lean: motion === 'lean_in' ? 1 + LEAN_SCALE : 1 - LEAN_SCALE, duration: half, ease: 'sine.inOut', onUpdate: write }, at);
          tl.to(p, { lean: 1, duration: half, ease: 'sine.inOut', onUpdate: write }, at + half);
          break;
        case 'sigh':
          tl.to(p, { breath: SIGH_GAIN, duration: half, ease: 'sine.inOut', onUpdate: write }, at);
          tl.to(p, { breath: 1, duration: half, ease: 'sine.inOut', onUpdate: write }, at + half);
          break;
        case 'tremble':
          // 8 Hz ±1 px for `ms`: the drive turns `tremble` into the figure's drop at 8 Hz, the tween is its envelope.
          tl.to(p, { tremble: TREMBLE_PX, duration: d / 10, ease: 'none', onUpdate: write }, at);
          tl.to(p, { tremble: 0, duration: d / 10, ease: 'none', onUpdate: write }, at + (9 * d) / 10);
          break;
      }
    };
    /** One `fx:` one-shot (05a §5.6): `shake` jitters the world container, `flash` the fx rect's alpha. */
    const fxShot = (name: 'shake' | 'flash', ms: number | null): void => {
      const at = tl.duration();
      const d = sec(ms ?? FX_MS[name]);
      if (d === 0) {
        return;
      }
      if (name === 'flash') {
        const p = { a: fxAlpha };
        const write = (): void => {
          fxAlpha = p.a;
          adapter.fx(p.a);
        };
        tl.to(p, { a: 1, duration: d / 2, onUpdate: write }, at);
        tl.to(
          p,
          {
            a: 0,
            duration: d / 2,
            onUpdate: write,
            onComplete: () => {
              fxAlpha = 0;
              adapter.fx(0);
            },
          },
          at + d / 2,
        );
        return;
      }
      // A decaying jitter of the world container that lands at rest at its end (CH D23).
      const p = { t: 0 };
      const write = (): void => {
        const k = FX_SHAKE_PX * (1 - p.t);
        shake = {
          x: k * Math.sin(2 * Math.PI * FX_SHAKE_HZ * p.t * d),
          y: k * Math.cos(2 * Math.PI * FX_SHAKE_HZ * 1.3 * p.t * d),
        };
        pushWorld();
      };
      tl.to(
        p,
        {
          t: 1,
          duration: d,
          ease: 'none',
          onUpdate: write,
          onComplete: () => {
            shake = { x: 0, y: 0 };
            pushWorld();
          },
        },
        at,
      );
    };
    /**
     * The batch's `anim:` / `fx:` one-shots (SH8, 05a §5.6): tweens on the batch's own timeline, each from where the
     * timeline stands, so they follow its transitions and the `wait` pads them. Reduced motion makes no timeline and
     * moves no pixel (RULING 85 c); an instant batch has no time to run them in.
     */
    const oneShots = (): void => {
      if (deps.reduced === true) {
        return;
      }
      for (const c of b.cmds) {
        if (c.kind === 'anim') {
          animShot(c.char, c.motion, c.ms);
        } else if (c.kind === 'fx') {
          fxShot(c.fx, c.ms);
        }
      }
    };
    oneShots();

    // §7 step 4: the wait pads the same timeline, so complete() ends it too; skip mode and loads ignore it.
    const wait = find(b.cmds, 'wait');
    if (wait !== undefined && !b.instant) {
      tl.to({}, { duration: wait.ms / 1000 }, tl.duration());
    }

    if (tl.duration() === 0) {
      tl.kill();
      finish(b);
      return;
    }
    b.tl = tl;
    active.add(tl);
    loop.begin();
    tl.eventCallback('onComplete', () => finish(b));
    tl.play();
  };
  const build = (b: Batch<T>, got: ReadonlyMap<string, TextureHandle<T>>, gotLabels: ReadonlyMap<string, TextureHandle<T>>): void => {
    const tl = gsap.timeline({ paused: true, defaults: { ease: 'none', lazy: false } });
    try {
      compose(b, got, gotLabels, tl);
    } catch (e) {
      // A paused timeline stays in gsap's root timeline until killed; once the batch holds it, finish() kills it.
      if (b.tl !== tl) {
        tl.kill();
      }
      throw e;
    }
  };

  const run = async (b: Batch<T>): Promise<void> => {
    const got = new Map<string, TextureHandle<T>>();
    for (const [slot, hold] of b.takes) {
      const r = await hold;
      if (r.ok) {
        got.set(slot, r.value);
      } else if (!destroyed && r.error.kind !== 'aborted') {
        onSkip(r.error);
      }
    }
    // A label's record is drawn before the batch builds, so a label on an anchor this batch creates is on stage with
    // it; a take that failed leaves its label out (the story goes on, `onSkip` reports it).
    const gotLabels = new Map<string, TextureHandle<T>>();
    for (const [key, t] of b.labelTakes) {
      const r = await t.hold;
      if (r.ok) {
        gotLabels.set(key, r.value);
        const rec = labelHolds.get(t.holder)?.get(t.id);
        if (rec !== undefined && rec.handle === null) {
          rec.handle = r.value;
        }
      } else if (!destroyed && r.error.kind !== 'aborted') {
        onSkip(r.error);
      }
    }
    if (destroyed || b.finished) {
      return;
    }
    build(b, got, gotLabels);
    await b.done;
  };

  /** Chains a batch with the textures it takes. */
  const queue = (
    cmds: readonly VisualCommand[],
    target: SceneSnapshot,
    instant: boolean,
    takes: ReadonlyMap<string, Hold<T>>,
    labelTakes: ReadonlyMap<string, LabelTake<T>>,
    rigs: Rigs,
    ambient: AmbientMap = EMPTY_AMBIENT,
    window: StageWindow | null = null,
  ): Promise<void> => {
    let settle: () => void = () => {};
    const done = new Promise<void>((r) => {
      settle = r;
    });
    const b: Batch<T> = { cmds, target, rigs, ambient, takes, labelTakes, instant, tl: null, finished: false, window, done, settle };
    unfinished.push(b);
    // One batch builds at a time, after the previous one finished (complete() makes that immediate).
    chain = chain
      .then(() => run(b))
      .catch((e: unknown) => {
        // A bug in a build: the batch still settles, so GameSession never waits forever, and later batches run.
        finish(b);
        // D10: this batch finalised no anchors, so a cue waiting for them is dropped here (the named drop point).
        pendingCues.length = 0;
        console.error('scene: batch failed', e);
      });
    return done;
  };

  /**
   * The logical stage moves to `target`; every slot whose id changes is taken now. `covered`: the slots a CG covers are
   * taken by a second instant batch chained behind this one, which this batch does not wait for (restore with a CG).
   * B2 (W1, E1 lifetime): a batch that changes a face on a shot takes again its sheet or a face file whose take failed,
   * at most once per slot per entry of the shot (a bg to another id, or a restore: `entry`); every other slot, and every
   * legacy chapter, keeps its failed take until its id changes.
   */
  const enqueue = (
    cmds: readonly VisualCommand[],
    target: SceneSnapshot,
    instant: boolean,
    rigs: Rigs,
    ambient: AmbientMap,
    window: StageWindow | null,
    covered = false,
    entry = false,
  ): Promise<void> => {
    const prev = logical;
    const before = slots(prev, logicalRigs, logicalAmbient);
    logical = target;
    logicalRigs = rigs;
    logicalAmbient = ambient;
    if (entry || prev.bg !== target.bg) {
      retaken.clear();
    }
    const faced = target.bg !== null && rigs?.has(target.bg) === true && !sameFaces(facesOf(prev), facesOf(target));
    const detachedEntry = target.bg !== null && bg?.handle.id !== `bg/${target.bg}` && hasDetachedHair(rigs?.get(target.bg));
    const failed = (slot: string, id: AssetId): boolean => holds.get(holderOf(slot))?.get(id)?.failed === true;
    const takes = new Map<string, Hold<T>>();
    const under = new Map<string, Hold<T>>();
    for (const [slot, id] of slots(target, rigs, ambient)) {
      const into = covered && slot !== 'cg' ? under : takes;
      const retryRoot = detachedEntry && (slot === 'sheet' || slot === 'bg') && failed(slot, id);
      if (retryRoot) {
        holds.get(holderOf(slot))?.delete(id);
      }
      if (before.get(slot) !== id || retryRoot) {
        takeFor(into, slot, id);
      } else if (faced && (slot === 'sheet' || slot.startsWith('face:')) && !retaken.has(slot) && failed(slot, id)) {
        // Waited on as a first take is: a face drawn from it needs it.
        retaken.add(slot);
        holds.get(holderOf(slot))?.delete(id);
        takeFor(into, slot, id);
      }
    }
    // The labels commands' records are drawn now, so a label on an anchor this batch creates is on stage with it.
    const labelTakes = new Map<string, LabelTake<T>>();
    for (const c of cmds) {
      // An ignored command (its `bg` is not the bg the batch leaves on stage) acquires no texture.
      if (c.kind !== 'labels' || c.bg !== target.bg) {
        continue;
      }
      for (const p of c.labels) {
        const key = labelKey(c.room, p.id);
        const had = labelTakes.get(key);
        if (had !== undefined) {
          // A second command for one label in a batch: the last wins and the first gives its ref back.
          releaseRef(had.holder, had.id);
        }
        labelTakes.set(key, labelTake(key, p));
      }
    }
    const done = queue(cmds, target, instant, takes, labelTakes, rigs, ambient, window);
    if (under.size > 0) {
      void queue([], target, true, under, new Map(), rigs, ambient);
    }
    return done;
  };

  /** What a tap does to the batches alone: `apply` and `restore` settle through it, so a pending cue lives until the
   *  build that produces its target (D10, RULING 120 d). */
  const settleBatches = (): void => {
    for (const b of [...unfinished]) {
      if (b.tl !== null) {
        b.tl.progress(1);
        finish(b);
      } else {
        b.instant = true;
      }
    }
  };
  /** A tap during a transition: every running batch and every cue tween jumps to its end, and nothing stays pending. */
  const complete = (): void => {
    settleBatches();
    clearCues('settle');
  };

  return {
    apply(cmds, o) {
      if (destroyed) {
        return Promise.resolve();
      }
      loop.activity();
      settleBatches();
      const rigs = deps.shots?.rigs() ?? null;
      return enqueue(cmds, reduce(logical, cmds, rigs !== null), o.instant, rigs, deps.shots?.ambient?.() ?? EMPTY_AMBIENT, o.window ?? null);
    },
    complete,
    restore(s) {
      if (destroyed) {
        return Promise.resolve();
      }
      loop.activity();
      // A restore ends the talk (CH section 6.2): no face flaps for a line of the stage it replaced.
      talking = null;
      for (const g of groups.values()) {
        g.animator.talk(false);
      }
      settleBatches();
      // A snapshot never carries labels (a resume re-derives them): the model goes with the stage it described.
      clearLabels();
      // A CG covers the stage: the restore waits for it alone (a covered plate loading late shows nothing new).
      return enqueue([], copy(s), true, deps.shots?.rigs() ?? null, deps.shots?.ambient?.() ?? EMPTY_AMBIENT, null, s.cg !== null, true);
    },
    snapshot() {
      return copy(logical);
    },
    relayout() {
      if (destroyed) {
        return;
      }
      // A running move tweens toward the old stage's coordinates: end it first.
      complete();
      for (const v of [bg, cg]) {
        if (v !== null) {
          placeBackdrop(v);
        }
      }
      for (const cv of chars.values()) {
        placeCharSprite(cv.view);
        adapter.set(cv.group, groupAt(cv.at, cv.view));
      }
      for (const a of anchors.values()) {
        placeAnchor(a);
      }
      for (const e of labels.values()) {
        placeLabel(e);
      }
      // D4: the held move framed again for the new size, re-clamped inside the plate (never the old stage's delta).
      writeWorld(framingOf(bg?.shot?.rig, drawnCam));
      loop.requestRender();
    },
    rebind(a) {
      if (destroyed) {
        return;
      }
      complete();
      // The old stage's label nodes and sprites die with it too; the model keeps its records and re-creates the views.
      rebindLabels();
      // The old stage's motion groups die with it (their sprites with its Application); their sources go now, and the
      // groups are built again on the new stage from the live handles at the end (a failed revive leaves none).
      for (const g of groups.values()) {
        g.off();
      }
      groups.clear();
      dropDrives();
      // The old stage's ambient goes with it too: its sources now, its sprites with its Application; the new stage's
      // sync builds it again from the live handles.
      for (const a of ambients.values()) {
        for (const b of a.built) {
          for (const off of b.offs) {
            off();
          }
        }
      }
      ambients.clear();
      // The old stage's loop props go with it too: their sources now, their frames with its Application.
      for (const l of propLoops.values()) {
        l.off?.();
      }
      propLoops.clear();
      // The old stage's hair-lock meshes go with it, on the adapter that made them (the ledger outlives a rebuild).
      for (const p of bg?.shot?.parts.values() ?? []) {
        dropLocks(p.group, p.locks);
      }
      adapter = a;
      fxAlpha = 0;
      // The new stage's world is at identity.
      world = REST_WORLD;
      shake = { x: 0, y: 0 };
      drift = { x: 0, y: 0 };
      // After complete() every visual is at its end state: opaque, at its slot. A view whose record ended is not
      // re-created (identity rule item 1); reacquire() takes its slot again.
      const again = <V extends View<T>>(v: V, layer: Layer, group?: GroupRef): V => {
        const sprite = adapter.sprite(layer, v.handle, group);
        adapter.set(sprite, { alpha: 1 });
        return { ...v, sprite };
      };
      // Each view's anchor first, then its art in it.
      if (bg !== null) {
        // A shot root again with its parts, from the frames its records keep (no load); a part whose record ended is not.
        const old = bg;
        const views = partViews(old);
        const handleOf: HandleOf<T> = (slot) => views.find((v) => v.slot === slot && !ended(v.handle))?.handle;
        const faces = new Map([...(old.shot?.parts.values() ?? [])].flatMap((p) => (p.expr === null ? [] : [[p.char, p.expr] as const])));
        const missingSheet = hasDetachedHair(old.shot?.rig) && handleOf('sheet') === undefined;
        bg = ended(old.handle) || missingSheet ? null : backdrop('bg', old.handle, 1, old.shot && { rig: old.shot.rig, faces, handleOf });
      }
      if (cg !== null) {
        cg = ended(cg.handle) ? null : backdrop('cg', cg.handle, 1);
      }
      syncCg();
      for (const cv of [...chars.values()]) {
        if (ended(cv.view.handle)) {
          chars.delete(cv.char);
          continue;
        }
        const group = adapter.group(cv.char);
        // A sprite that throws takes its fresh group with it (newChar's rule; carry E2).
        let view: View<T>;
        try {
          view = again(cv.view, 'chars', group);
        } catch (e) {
          adapter.dropGroup(group);
          throw e;
        }
        chars.set(cv.char, { char: cv.char, group, at: cv.at, view });
        placeCharSprite(view);
        adapter.set(group, { ...groupAt(cv.at, view), alpha: 1 });
      }
      orderChars(logical);
      // In the map's order, the command's: the new stage draws them in the same order, and keeps their z.
      for (const [k, p] of [...anchors]) {
        const views = p.views.filter((v) => !ended(v.handle));
        if (views.length === 0) {
          anchors.delete(k);
          continue;
        }
        const node = adapter.anchor('props', k);
        // A sprite that throws takes the sprites made before it and the fresh anchor with it (SH1 cut Q5).
        const made: PropView<T>[] = [];
        try {
          for (const v of views) {
            made.push({ ...v, sprite: adapter.sprite('props', v.handle, node.content) });
          }
        } catch (e) {
          made.forEach(destroyView);
          adapter.dropGroup(node.anchor);
          throw e;
        }
        const next: PropAnchor<T> = { node, rect: p.rect, views: made };
        anchors.set(k, next);
        placeAnchor(next);
        adapter.set(node.anchor, { alpha: 1 });
      }
      syncPropLoops();
      orderProps();
      attachLabelsNow();
      // D4: the held move on the new stage, framed for its size.
      writeWorld(framingOf(bg?.shot?.rig, drawnCam));
      syncMotion();
      loop.requestRender();
    },
    reacquire() {
      if (destroyed) {
        return;
      }
      // A target rendered under an older GPU generation lost its pixels (revive-flow.ts): its batch ends now. One
      // rendered on the restored context stays (review O3).
      const gen = deps.gen?.();
      if ([...flats].some((f) => gen === undefined || f.gen < gen)) {
        complete();
      }
      // A label view over an ended record goes at once too: no transition may write to a node that is about to go.
      if ([...labels.values()].some((e) => e.view !== null && e.rec !== null && ended(e.rec.handle))) {
        complete();
      }
      if (shownViews().some((v) => ended(v.handle))) {
        // No transition may write to a view after it is gone: every running batch ends first (its retirees with it).
        complete();
        const lostSheet = bg !== null && hasDetachedHair(bg.shot?.rig) && partViews(bg).some(v => v.slot === 'sheet' && ended(v.handle));
        if (bg !== null && (ended(bg.handle) || lostSheet)) {
          destroyBackdrop(bg);
          bg = null;
        }
        // A shot part over an ended record leaves the root; the re-take below draws it again. So does a face's motion
        // group with a member over one, sprites and source both (W2), before the resume frame.
        for (const g of [...groups.values()]) {
          if (g.members.some((m) => ended(m.view.handle))) {
            dropMotion(g);
          }
        }
        for (const [k, p] of [...(bg?.shot?.parts ?? [])]) {
          if (p.views.some((v) => ended(v.handle))) {
            destroyPart(p);
            bg?.shot?.parts.delete(k);
          }
        }
        if (cg !== null && ended(cg.handle)) {
          destroyBackdrop(cg);
          cg = null;
        }
        syncCg();
        for (const cv of [...chars.values()]) {
          if (ended(cv.view.handle)) {
            destroyChar(cv);
          }
        }
        // An ended view leaves its anchor; an anchor left empty is dropped.
        for (const [k, a] of [...anchors]) {
          a.views.filter((v) => ended(v.handle)).forEach(destroyView);
          a.views = a.views.filter((v) => !ended(v.handle));
          if (a.views.length === 0) {
            anchors.delete(k);
            sweepCues(a.node.anchor);
            adapter.dropGroup(a.node.anchor);
          }
        }
        loop.requestRender();
      }
      // The label model's own re-acquire: a record that ended leaves the stage and is drawn again (a failed revive).
      reacquireLabels();
      // D10: whatever the loops above did not sweep ends here, and no cue waits for a stage that is being re-taken.
      clearCues('kill');
      const want = slots(logical, logicalRigs, logicalAmbient);
      const takes = new Map<string, Hold<T>>();
      const again: Array<[string, AssetId]> = [];
      for (const [holder, byId] of holds) {
        for (const [id, held] of [...byId]) {
          if (deadBound(held)) {
            // No registry release: the record has ended, and a release by id would act on a newer one.
            byId.delete(id);
            if (want.get(slotOf(holder)) === id) {
              again.push([slotOf(holder), id]);
            }
          }
        }
        if (byId.size === 0) {
          holds.delete(holder);
        }
      }
      for (const [slot, id] of again) {
        takeFor(takes, slot, id);
      }
      if (takes.size > 0) {
        // The logical stage is unchanged: the batch only shows those slots again, on new records.
        void queue([], logical, true, takes, new Map(), logicalRigs, logicalAmbient);
      }
      // A re-taken motion or talk slot is never in `takes`: its landing rebuilds the group (D5).
      syncMotion();
    },
    propRects() {
      return [...anchors.values()].flatMap((a) => a.views.map((v) => ({ prop: v.prop, ...v.box })));
    },
    labelRects() {
      return [...labels.values()].flatMap((e) => {
        const v = e.view;
        if (v === null) {
          return [];
        }
        const box = adapter.bounds?.(v.node) ?? null;
        const anchor = box === null ? null : (adapter.bounds?.(v.content) ?? null);
        if (box === null || anchor === null) {
          return [];
        }
        return [{ id: e.id, text: e.text, ...box, anchor }];
      });
    },
    stats() {
      return {
        activeTimelines: active.size,
        flatRefused,
        cueTweens: cueTweensStarted,
        cueTargets: [...cueTargets],
        labels: labels.size,
        labelLoops: [...labels.values()].filter((e) => e.view !== null && e.masked).length,
      };
    },
    setMotion(k) {
      if (destroyed || kit !== null) {
        return;
      }
      kit = k;
      // O1: the logical stage's motion slots, taken now: a later batch on the same shot takes a slot only when its id
      // changes, so a stage built before the kit would never take them (T13; F5's restore-first session).
      for (const [slot, id] of slots(logical, logicalRigs, logicalAmbient)) {
        if (slot.startsWith('motion:')) {
          landing(slot, id, take(slot, id));
        }
      }
      syncMotion();
      // A loop prop built before the kit landed steps now.
      syncPropLoops();
    },
    cue(e) {
      // D12 (a): read before the kit's early return, so a frame that opens before the motion kit lands still holds
      // the guard when a later cue arrives. A frame is on screen from its appearance, which precedes the `puzzle:*`
      // cue by the host chunk's load (I1), so that `ui-state` cue opens the window too.
      if (e.cue.kind === 'puzzle') {
        frameOpen = !FRAME_END_CUES.includes(e.cue.name);
      } else if (e.cue.kind === 'ui-state' && e.cue.name === 'panel-open' && e.cue.panel === 'puzzle') {
        frameOpen = true;
      }
      const table = kit?.sceneMotions;
      if (destroyed || table === undefined) {
        return;
      }
      const id = table.sceneMotionIdOf(e);
      const cmds = table.SCENE_MOTIONS[id].build(e, cueTargetsOf());
      for (const c of cmds) {
        if (!cueTargets.includes(c.target)) {
          cueTargets.push(c.target);
        }
      }
      if (!playCue(licensed(cmds))) {
        pendingCues.push({ e, id });
      }
    },
    hold(on) {
      pointerHeld = on;
    },
    talk(char, o) {
      if (destroyed) {
        return;
      }
      const think = o?.think === true;
      talking = char === null ? null : { char, think, at: loop.time(), forMs: o?.forMs };
      // A heard line cues the listeners (05a :84): any speaker's, a faceless one's included; narration and thought none.
      const cue = (char !== null || o?.offstage === true) && !think;
      for (const g of groups.values()) {
        if (g.char === char) {
          g.animator.talk(true, o?.forMs === undefined ? { think } : { forMs: o.forMs, think });
        } else {
          g.animator.talk(false);
          if (cue) {
            g.animator.heard();
          }
        }
      }
      // After the latches (triage r4 L3): the loop arms from each face's next change, 0 while a latch is pending, so the
      // talk shows on the next tick with no batch frame around it.
      loop.activity();
    },
    blinks: () => blinks,
    destroy() {
      if (destroyed) {
        return;
      }
      destroyed = true;
      // D12: the stage is going, so nothing is held any more (`clearCues` keeps both, across a relayout / rebind).
      frameOpen = false;
      pointerHeld = false;
      // D10: the stage is going: no cue tween may write to a node that is about to be dropped.
      clearCues('drop');
      for (const b of unfinished) {
        if (b.tl !== null) {
          b.tl.kill();
          b.tl = null;
          loop.end();
        }
        b.finished = true;
        b.settle();
      }
      unfinished.length = 0;
      active.clear();
      // The shimmer source goes with the executor (per-player §6.3).
      offShimmer?.();
      offShimmer = null;
      // The label views go before the anchors that hold them.
      clearLabels();
      // Before the roots, which a patch lives in; no release is reported (S4's rule for the swap, review O4).
      for (const f of [...flats]) {
        dropFlat(f, false);
      }
      for (const r of [...retiring]) {
        retireNow(r);
      }
      for (const g of [...groups.values()]) {
        dropMotion(g);
      }
      for (const cv of [...chars.values()]) {
        destroyChar(cv);
      }
      anchors.forEach(destroyAnchor);
      anchors.clear();
      for (const v of [bg, cg]) {
        if (v !== null) {
          destroyBackdrop(v);
        }
      }
      bg = null;
      cg = null;
      syncCg();
      registry.releaseHolder('scene:');
      holds.clear();
      labelHolds.clear();
      labelHolders.clear();
      logical = EMPTY;
    },
  };
}
