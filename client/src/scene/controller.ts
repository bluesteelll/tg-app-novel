// The scene controller (PROTOTYPE-PLAN "Scene controller and asset registry"): one Pixi Application driven
// imperatively, its layers (the world: bg, props, chars; then the transition layer, cg, fx), the Pixi StageAdapter the
// executor drives, the transition targets (the only RenderTexture maker, D28) and their GPU ledger, and the wiring of
// registry, loader, scheduler, executor, revive flow and render loop. It reads staging commands only, never story state
// (principle 7); input belongs to the DOM overlay (`stage.eventMode = 'none'`). After a GPU context change it drives
// the revive (MEMORY-PLAN M2, section 8): frames and target renders happen only while the context is live and the flow
// lets them.
import { Application, Container, Graphics, Matrix, Mesh, MeshGeometry, Rectangle, RenderTexture, Sprite, Texture } from 'pixi.js';
import type { ApplicationOptions, ImageSource } from 'pixi.js';

import type { CueBus } from '../cues/bus.ts';
import type { Size } from '../geom/cover.ts';
import type { AssetManifest, FetchAsset, Result, SizeTier } from '../story/catalog.ts';
import { decodeLoops } from '../story/shots.ts';
import type { AmbientRig, LoopRig, ShotRig } from '../story/shots.ts';
import type { AssetId, BgId, CharId, PropId } from '../story/staging.ts';
import { createExecutor, gsapTicker, pauseAll, resumeAll } from './executor.ts';
import type { Executor, GroupRef, Layer, SceneSnapshot, SpriteRef, StageAdapter, VisualCommand } from './executor.ts';
import { createGpuLedger } from './flatten.ts';
import type { GpuLedger } from './flatten.ts';
import { halfFits, renderResolution, stageBound, tierFor } from './layout.ts';
import type { PerfClass } from './layout.ts';
import { createImageLoader, createLabelLoader, probeAvif } from './loader.ts';
import type { MotionKit } from './motion/animator.ts';
import type { ShotMotionKit } from './motion/index.ts';
import { SKIP_PIXI_ENV } from './pixi-env.ts';
import { ENSURE_HOLDER, createAssetScheduler, windowDeps } from './preload.ts';
import type { AssetScheduler, StageWindow, WindowStats } from './preload.ts';
import { createAssetRegistry, pixiFrames } from './registry.ts';
import type { AssetError, AssetRegistry, ReviveEnd, SceneError } from './registry.ts';
import { AMBIENT_FPS, createRenderLoop } from './render-loop.ts';
import type { CoverReason, RenderLoop } from './render-loop.ts';
import { createReviveFlow } from './revive-flow.ts';
import type { ReviveFlow } from './revive-flow.ts';
import { chapterAmbient, chapterRigs } from './shot-view.ts';

/** `__novelDebug.stats().scene` under `__TG_MOCK__` (perf and memory e2e); every field is always reported. */
export type SceneStats = {
  liveTextures: number;
  liveBytes: number;
  pendingLoads: number;
  activeTimelines: number;
  overCap: number;
  /** D13 rebuilds since mount: an unrestored context loss reached `activated` (MEMORY-PLAN M2 commit 1). */
  rebuilds: number;
  /** The GPU generation: 1 at mount, +1 at each `webglcontextrestored` and at each rebuild's install. */
  gen: number;
  /** Live textures whose decoded bitmap is still open (0 on a GL renderer once uploads are done). */
  openBitmaps: number;
  /** Live textures not yet brought to the generation of the latest revive. */
  stale: number;
  /** Frames drawn before the latest generation's visible revive was done (each could bind a stale texture). */
  staleFrames: number;
  /** Textures ended by a failed or late revive (cumulative). */
  reviveFailed: number;
  /** A revive is running (its passes have not both settled). */
  reviving: boolean;
  /** The latest visible revive, from its start to its visible pass done, in ms; null before the first. */
  visibleReviveMs: number | null;
  // The step windows (shots §5.8). Optional in the type only, for the stats literals other modules build; the controller
  // always reports them.
  /** The current window's need items not live, and the window's ids held or asked for. */
  window?: WindowStats['window'];
  /** The `room:` tags that hold or load a record. */
  rooms?: string[];
  /** Records with a warm holder, and the file bytes of the ones held undecoded. */
  warm?: number;
  warmBytes?: number;
  /** Live preview records (shots §5.8 step 5): a chapter entry's files still at their half, before their upgrade. */
  previews?: number;
  // The transition targets (shots §5.5, lane SH6): optional in the type only, as above; the controller always reports them.
  /** Live targets and their bytes, as the GPU ledger counts them: down only on Pixi's destroy event (CH D30). */
  targets?: number;
  targetBytes?: number;
  /** Targets made and destroyed since mount (cumulative). */
  targetsCreated?: number;
  targetsDestroyed?: number;
  /** Live transient reservations and their bytes (the registry's band). */
  reservations?: number;
  reservedBytes?: number;
  /** Dissolves and patches that fell back to the container-alpha crossfade (cumulative, CH D15). */
  flatRefused?: number;
  // The faces in motion (lane SH7): optional in the type only, as above; the controller always reports them.
  /** The motion kit's chunk: not loaded yet, loaded, or its last import failed (faces stay at rest). */
  motion?: MotionState;
  /** The render loop's frames since mount, and those that drew a stepped ambient source (D7). */
  frames?: number;
  ambientFrames?: number;
  /** Ambient sources registered on the loop, held ones included (A13 (a)). */
  ambientSources?: number;
  /** Blink members shown on a live texture since mount (D8's counter). */
  blinks?: number;
  // The plate mesh (lane SH8): optional in the type only, as above; the controller always reports it.
  /** Live plate-mesh geometries, as the GPU ledger's mesh family counts them - never inside the targets family. */
  meshBuffers?: number;
  // The cue tweens (lane SH10): optional in the type only, as above; the controller always reports them.
  /** Cue tweens started since the executor was made (cumulative) and the distinct target keys requested since then. */
  cueTweens?: number;
  cueTargets?: readonly string[];
  // The labels on the art (lane GM6d1): optional in the type only, as above; the controller always reports them.
  /**
   * The label model's entries (a label whose anchor is not on stage waits in it), the labels' share of `liveBytes`
   * (reported, never added to it a second time), and the attached masked views the shimmer source steps.
   */
  labels?: number;
  labelBytes?: number;
  labelLoops?: number;
};

export interface SceneController {
  /**
   * The render resolution is decided here, from the device's pixel ratio and its class (layout.ts, lever F).
   * `reducedMotion` (SH7, D2): a camera move lands at its end; `frozen` (D8): the faces start at rest. Read once.
   */
  mount(
    host: HTMLElement,
    o: { dpr: number; perfClass: PerfClass; fetchAsset: FetchAsset; reducedMotion?: boolean; frozen?: boolean },
  ): Promise<Result<void, SceneError>>;
  /**
   * Releases every preload:* holder (the window's included) and every next:* holder except next:<m.chapterId> (F4, F5):
   * the entry tag, which the chapter's first window ends once it joined its files (shots §5.8 step 1c).
   */
  setChapter(m: AssetManifest): void;
  /**
   * Resolves after transitions + wait. `window`: the step's preload window, wanted at the batch's swap point.
   * `preview` (shots §5.8 step 1): a chapter entry's first step: the batch's new takes start from their halves, and its
   * window carries the flag.
   */
  apply(batch: readonly VisualCommand[], o: { instant: boolean; window?: StageWindow; preview?: boolean }): Promise<void>;
  /** A tap during a transition. */
  complete(): void;
  /** Instant. `preview`: a chapter entry's restore (shots §5.8 step 1), whose new takes start from their halves. */
  restore(s: SceneSnapshot, o?: { preview?: boolean }): Promise<void>;
  snapshot(): SceneSnapshot;
  /** Background, cancellable; ids resolve in `from` (the next chapter's manifest, F5) or else the current one. */
  preload(tag: string, ids: readonly AssetId[], from?: AssetManifest): void;
  releasePreload(tag: string): void;
  /** The blocking load of a batch's assets. `preview`: a chapter entry's first step (shots §5.8 step 1). */
  ensure(ids: readonly AssetId[], signal: AbortSignal, o?: { preview?: boolean }): Promise<Result<void, SceneError>>;
  /** Context-loss check + rebuild. */
  onActivated(): Promise<void>;
  /** `deactivated` / `activated`; a pause before the mount is kept and holds the mounted loop (E6). */
  pause(): void;
  resume(): void;
  /**
   * A line's talk (SH7, D5): the speaker's face flaps, the others hear it (`Executor.talk`); `null` stops every face.
   * Nothing before the mount: a step talks only after its batch.
   */
  talk(char: CharId | null, o?: { forMs?: number; think?: boolean; offstage?: boolean }): void;
  /** A cover over the stage (`'panel'`: an opaque frame; `'cg'`: SH8): its sources hold. Kept before the mount (E6). */
  setCovered(reason: CoverReason, on: boolean): void;
  /** `'frozen'` holds every face and ambient source at rest (D8, the e2e default); `'live'` runs them. Kept before the mount. */
  setAnimation(mode: 'live' | 'frozen'): void;
  /** The session's cue subscription (D11): handed over once per session; SH10 subscribes `'scene'` through it. */
  sceneCues?(subscribe: CueBus['subscribe']): void;
  stats(): SceneStats;
  /**
   * Wired to __novelDebug only under __TG_MOCK__ (perf and memory e2e). `'restorable'`: Pixi's forced loss, which Pixi
   * restores itself; `'hard'`: the WebGL extension's loss, which nothing restores, so `activated` rebuilds.
   */
  debugForceContextLoss(mode: 'restorable' | 'hard'): void;
  /** Page CSS px of the live prop sprites (PUZZLES-PLAN X10); __novelDebug only under __TG_MOCK__ (puzzles e2e). */
  debugPropRects(): ReadonlyArray<{ prop: PropId; x: number; y: number; w: number; h: number }>;
  /**
   * Page CSS px of the attached label views: the label's drawn box, the drawn box of its anchor's `content`, and the
   * label node's world alpha; __novelDebug only under __TG_MOCK__ (per-player §6.3).
   */
  debugLabels(): ReadonlyArray<{ id: string; text: string; x: number; y: number; w: number; h: number; alpha: number; anchor: { x: number; y: number; w: number; h: number } }>;
  destroy(): void;
}

/** PROTOTYPE-PLAN concurrency table: a context still lost this long after `activated` is rebuilt. */
export const CONTEXT_GRACE_MS = 2000;

type Layers = {
  readonly world: Container;
  readonly bg: Container;
  readonly props: Container;
  readonly chars: Container;
  readonly flat: Container;
  readonly cg: Container;
  readonly fx: Graphics;
};
type Mounted = {
  readonly host: HTMLElement;
  readonly resolution: number;
  /** Replaced once by the rebuild after an unrecoverable context loss. */
  app: Application;
  /** The transition targets' ledger: made at mount, it outlives a rebuild's adapter (CH D30). */
  readonly ledger: GpuLedger;
  /** The registry's size tier (MEMORY-PLAN 4.C): chosen at mount, demoted once to 'full' by a resize past the bound. */
  tier: SizeTier;
  readonly registry: AssetRegistry<Texture>;
  readonly scheduler: AssetScheduler;
  readonly loop: RenderLoop;
  readonly executor: Executor<Texture>;
  readonly flow: ReviveFlow;
  readonly observer: ResizeObserver;
};

const EMPTY: SceneSnapshot = Object.freeze({ bg: null, cg: null, chars: Object.freeze([]), props: Object.freeze([]) });
const fail = (detail: string): { ok: false; error: SceneError } => ({ ok: false, error: { kind: 'mount', detail } });

/**
 * The device's screen in CSS px (CSSOM View), the bound of every stage the session can reach (MEMORY-PLAN 4.C); null
 * when the WebView has no `screen` or reports a side that is not a positive finite number (then the tier is full).
 */
function screenSize(): Size | null {
  if (typeof screen === 'undefined') {
    return null;
  }
  const { width: w, height: h } = screen;
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { w, h } : null;
}

/**
 * PROTOTYPE-PLAN "Init" [R3 §4.3], plus the accessibility layer off: it would listen for Tab and add DOM nodes. Sized
 * from the host at init and then only by the controller's ResizeObserver, not `resizeTo`: Pixi's ResizePlugin renders
 * on a window resize outside the render loop's gate, which could draw a texture not yet revived (MEMORY-PLAN M2).
 * Pixi's environment extensions are not imported (`SKIP_PIXI_ENV`, RULINGS 201 lever X): the app uses none of their
 * systems (events, accessibility, the DOM pipe, filters), so their chunks leave the path to the first line. Rule
 * `pixi-env` (arch.test.ts) keeps scene code off those systems and every `.init(` here on these options.
 */
export function appOptions(host: HTMLElement, resolution: number): Partial<ApplicationOptions> {
  return {
    preference: 'webgl',
    resolution,
    autoDensity: true,
    antialias: false,
    background: '#000000',
    width: host.clientWidth,
    height: host.clientHeight,
    autoStart: false,
    accessibilityOptions: { enabledByDefault: false, activateOnTab: false },
    skipExtensionImports: SKIP_PIXI_ENV,
  };
}

/**
 * The stage's layers, bottom to top (the Application's stage, or a bare Container in a test): `world` holds bg, props
 * and chars, a render group from mount (a target render then changes no structure, and the camera writes one transform,
 * D1); `flat` shows a dissolve's target above it; then cg and fx.
 */
export function createLayers(app: Pick<Application, 'stage'>): Layers {
  const fx = new Graphics().rect(0, 0, 1, 1).fill(0x000000);
  fx.alpha = 0;
  fx.visible = false;
  const world = new Container({ isRenderGroup: true });
  const layers: Layers = { world, bg: new Container(), props: new Container(), chars: new Container(), flat: new Container(), cg: new Container(), fx };
  layers.chars.sortableChildren = true;
  layers.props.sortableChildren = true;
  world.addChild(layers.bg, layers.props, layers.chars);
  app.stage.eventMode = 'none';
  app.stage.addChild(world, layers.flat, layers.cg, layers.fx);
  return layers;
}

/** A target render (Pixi's `renderer.render` into a target): the world through `transform`, cleared to opaque black. */
export type TargetRender = { container: Container; target: Texture; transform: Matrix; clear: true; clearColor: [number, number, number, number] };
/** The controller's target seam (D1, D28): the GPU ledger, and the one render into a target (false: refused). */
export type TargetKit = { readonly ledger: GpuLedger; render(world: Container, target: Texture, transform: Matrix): boolean };

/** The kit over a renderer: a render only while `open()` holds (the render loop's own gate, MEMORY-PLAN I7). */
export function targetKit(app: { readonly renderer: { render(o: TargetRender): void } }, open: () => boolean, ledger: GpuLedger): TargetKit {
  return {
    ledger,
    render(world, target, transform) {
      if (!open()) {
        return false;
      }
      app.renderer.render({ container: world, target, transform, clear: true, clearColor: [0, 0, 0, 1] });
      return true;
    },
  };
}

/**
 * The executor's stage over Pixi: every display object it creates is destroyed through destroy / dropGroup, every
 * target through dropTarget and every mesh through dropMesh. Without a `kit` it draws no target and no mesh (`flatten`
 * and `mesh` answer null and make nothing). The lattice a mesh is made over comes from the executor (SH8): the plate's
 * 25 x 47 over the plate, a hair lock's 5 x 8 over its member's box, so `scene-lazy`'s motion directory stays a lazy root
 * and the controller reaches no value of it.
 */
export function pixiAdapter(app: Pick<Application, 'screen'>, layers: Layers, kit?: TargetKit): StageAdapter<Texture> {
  let n = 0;
  const sprites = new Map<number, Sprite>();
  const groups = new Map<number, Container>();
  /** An anchor's id -> the ids of its three inner nodes, forgotten with it (no entry outlives its Container). */
  const inner = new Map<number, readonly number[]>();
  /** A target's sprite id -> the target, freed only by dropTarget. */
  const targets = new Map<number, Texture>();
  /** A plate mesh's id -> the mesh, its geometry, the node it sits on and its rest positions; only dropMesh frees one. */
  const meshes = new Map<number, { mesh: Mesh; geometry: MeshGeometry; parent: Container; rest: Float32Array }>();
  /**
   * The world's delta as last written: a target's transform is built from it, since the world's matrix is refreshed
   * only by a frame (review O2).
   */
  let delta = { x: 0, y: 0, scale: 1 };
  const node = (t: SpriteRef | GroupRef): Container | undefined => ('sprite' in t ? sprites.get(t.sprite) : groups.get(t.group));
  const add = (c: Container): GroupRef => {
    n += 1;
    groups.set(n, c);
    return { group: n };
  };
  return {
    size: () => ({ w: app.screen.width, h: app.screen.height }),
    group(char) {
      const c = new Container({ label: char });
      layers.chars.addChild(c);
      return add(c);
    },
    anchor(layer, label) {
      const anchor = new Container({ label });
      const depth = anchor.addChild(new Container());
      const motion = depth.addChild(new Container());
      const content = motion.addChild(new Container({ sortableChildren: true }));
      layers[layer].addChild(anchor);
      const ref = { anchor: add(anchor), depth: add(depth), motion: add(motion), content: add(content) };
      inner.set(ref.anchor.group, [ref.depth.group, ref.motion.group, ref.content.group]);
      return ref;
    },
    node(parent, label) {
      const c = new Container({ label });
      groups.get(parent.group)?.addChild(c);
      return add(c);
    },
    dropGroup(g) {
      const c = groups.get(g.group);
      for (const k of [g.group, ...(inner.get(g.group) ?? [])]) {
        groups.delete(k);
      }
      inner.delete(g.group);
      c?.destroy({ children: true });
    },
    sprite(layer: Layer, tex, g) {
      n += 1;
      const s = new Sprite(tex.texture);
      if (layer === 'chars') {
        s.anchor.set(0.5, 1);
      }
      ((g === undefined ? undefined : groups.get(g.group)) ?? layers[layer]).addChild(s);
      sprites.set(n, s);
      return { sprite: n };
    },
    destroy(s) {
      const sprite = sprites.get(s.sprite);
      sprites.delete(s.sprite);
      // The texture is the registry's: Sprite.destroy() without options leaves it alone.
      sprite?.destroy();
    },
    set(t, p) {
      const c = node(t);
      if (c === undefined) {
        return;
      }
      if (p.x !== undefined) {
        c.x = p.x;
      }
      if (p.y !== undefined) {
        c.y = p.y;
      }
      if (p.w !== undefined) {
        c.width = p.w;
      }
      if (p.h !== undefined) {
        c.height = p.h;
      }
      if (p.alpha !== undefined) {
        c.alpha = p.alpha;
      }
      if (p.z !== undefined) {
        c.zIndex = p.z;
      }
      if (p.scale !== undefined) {
        c.scale.set(p.scale);
      }
    },
    bounds(g) {
      const c = groups.get(g.group);
      if (c === undefined) {
        return null;
      }
      // Drawn bounds and the compounded alpha: the debug read follows every transform and fade above the node.
      const b = c.getBounds();
      return { x: b.x, y: b.y, w: b.width, h: b.height, alpha: c.getGlobalAlpha() };
    },
    fx(alpha) {
      layers.fx.alpha = alpha;
      layers.fx.visible = alpha > 0;
      layers.fx.scale.set(app.screen.width, app.screen.height);
    },
    world(p) {
      delta = { x: p.x, y: p.y, scale: p.scale };
      layers.world.position.set(p.x, p.y);
      layers.world.scale.set(p.scale);
    },
    flatten(plan, place) {
      const parent = place.kind === 'screen' ? layers.flat : groups.get(place.parent.group);
      if (kit === undefined || parent === undefined) {
        return null;
      }
      // Counted from its making (CH D30): a refused render destroys it, and the ledger sees that too.
      const target = RenderTexture.create({ width: plan.w, height: plan.h, resolution: 1 });
      kit.ledger.track('target', plan.bytes, target.source);
      // Target px = plan.scale x (stage px - origin), where stage px = the world's delta over its content.
      const k = plan.scale * delta.scale;
      let drawn: boolean;
      try {
        drawn = kit.render(layers.world, target, new Matrix(k, 0, 0, k, plan.scale * (delta.x - plan.origin.x), plan.scale * (delta.y - plan.origin.y)));
      } catch (e) {
        // SH7 (D9, r1 M2): a render that throws destroys the target it was given, so the ledger sees it go.
        target.destroy(true);
        throw e;
      }
      if (!drawn) {
        target.destroy(true);
        return null;
      }
      const s = new Sprite(target);
      if (place.kind === 'screen') {
        s.scale.set(1 / plan.scale);
      } else {
        s.position.set(place.x, place.y);
        s.scale.set(place.k);
        s.zIndex = place.z;
      }
      parent.addChild(s);
      n += 1;
      sprites.set(n, s);
      targets.set(n, target);
      return { sprite: n, flat: true };
    },
    dropTarget(f) {
      const s = sprites.get(f.sprite);
      const target = targets.get(f.sprite);
      sprites.delete(f.sprite);
      targets.delete(f.sprite);
      s?.destroy();
      // With its source: TextureSource.destroy() frees the GPU copy, then emits the event the ledger counts down on.
      target?.destroy(true);
    },
    mesh(parent, tex, grid) {
      const p = groups.get(parent.group);
      // Without a kit there is no ledger to own the buffers: the plate stays the sprite it already is.
      if (kit === undefined || p === undefined) {
        return null;
      }
      const { cols, rows } = grid;
      const count = cols * rows;
      const rest = new Float32Array(count * 2);
      const uvs = new Float32Array(count * 2);
      const indices = new Uint32Array((cols - 1) * (rows - 1) * 6);
      for (let j = 0; j < rows; j += 1) {
        for (let i = 0; i < cols; i += 1) {
          const k = j * cols + i;
          rest[2 * k] = grid.x + (i * grid.w) / (cols - 1);
          rest[2 * k + 1] = grid.y + (j * grid.h) / (rows - 1);
          uvs[2 * k] = i / (cols - 1);
          uvs[2 * k + 1] = j / (rows - 1);
        }
      }
      for (let j = 0, at = 0; j < rows - 1; j += 1) {
        for (let i = 0; i < cols - 1; i += 1) {
          const v00 = j * cols + i;
          const v10 = v00 + 1;
          const v01 = v00 + cols;
          const v11 = v01 + 1;
          // Two triangles split along the (i, j + 1)-(i + 1, j) diagonal: the split the warp's own mesh read takes.
          indices[at] = v00;
          indices[at + 1] = v10;
          indices[at + 2] = v01;
          indices[at + 3] = v10;
          indices[at + 4] = v11;
          indices[at + 5] = v01;
          at += 6;
        }
      }
      // The positions buffer is written in place every frame, so the rest positions stay a separate array.
      const geometry = new MeshGeometry({ positions: rest.slice(), uvs, indices });
      const mesh = new Mesh({ geometry, texture: tex.texture });
      // The plate's mesh sits over the plate sprite (z 0) and under every part (z >= 1): a sibling in the root's content,
      // never a new level. A hair lock's mesh is on its face node, which does not sort: it draws in creation order.
      mesh.zIndex = 0.5;
      p.addChild(mesh);
      kit.ledger.track('mesh', rest.byteLength + uvs.byteLength + indices.byteLength, geometry);
      n += 1;
      meshes.set(n, { mesh, geometry, parent: p, rest });
      return {
        mesh: n,
        write(offsets) {
          const data = geometry.positions;
          const len = Math.min(data.length, rest.length, offsets.length);
          for (let k = 0; k < len; k += 1) {
            data[k] = (rest[k] ?? 0) + (offsets[k] ?? 0);
          }
          geometry.getBuffer('aPosition').update();
        },
      };
    },
    dropMesh(_parent, m) {
      const entry = meshes.get(m.mesh);
      if (entry === undefined) {
        return;
      }
      meshes.delete(m.mesh);
      // RULING 81 e: off its anchor, then the mesh (which never destroys its geometry), then the geometry with its
      // buffers - the ledger counts the mesh family down on that last destroy event.
      entry.parent.removeChild(entry.mesh);
      entry.mesh.destroy();
      entry.geometry.destroy(true);
    },
    matrix(target, m) {
      // A head node's affine (05a §5.6): position, scale, rotation and skew from one matrix, so what it holds rides the
      // warped plate under it.
      node(target)?.setFromMatrix(new Matrix(m.a, m.b, m.c, m.d, m.tx, m.ty));
    },
  };
}

const report = (e: AssetError): void => {
  console.warn('scene: asset skipped', e);
};

/**
 * A chapter's loop props (SH9, 05a §5.7): the frame boxes of each loop prop's own atlas and its fps. A manifest without
 * `loops` has none; one whose `loops` do not decode is reported once and yields none (the props then draw their atlas
 * whole, as a still image).
 */
function chapterLoops(m: AssetManifest): ReadonlyMap<PropId, LoopRig> {
  if (m.loops === undefined) {
    return new Map();
  }
  const r = decodeLoops(m.loops);
  if (!r.ok) {
    console.error(`scene: ${m.chapterId}'s loop rigs do not decode`, r.error);
    return new Map();
  }
  return r.value;
}

/** The mounted parts a step runs over: what `apply` and `restore` touch (a test builds them without a renderer). */
type StageParts<T> = {
  readonly registry: Pick<AssetRegistry<T>, 'previewing' | 'releaseHolder'>;
  readonly executor: Pick<Executor<T>, 'apply' | 'restore'>;
};

/** `SceneController.apply` over the mounted parts. */
export function applyStep<T>(
  c: StageParts<T>,
  batch: readonly VisualCommand[],
  o: { instant: boolean; window?: StageWindow; preview?: boolean },
): Promise<void> {
  const { executor } = c;
  // Shots §5.8 step 1: the executor takes every changed slot synchronously inside apply, so the scope marks them.
  const done =
    o.preview === true
      ? c.registry.previewing(() => executor.apply(batch, o.window === undefined ? { instant: o.instant } : { instant: o.instant, window: { ...o.window, preview: true } }))
      : executor.apply(batch, o);
  // D7: the slot holders are taken by now, so the batch's ensure holder can go.
  c.registry.releaseHolder(ENSURE_HOLDER);
  return done;
}

/** `SceneController.restore` over the mounted parts. */
export function restoreStep<T>(c: StageParts<T>, s: SceneSnapshot, o?: { preview?: boolean }): Promise<void> {
  const { executor } = c;
  const done = o?.preview === true ? c.registry.previewing(() => executor.restore(s)) : executor.restore(s);
  c.registry.releaseHolder(ENSURE_HOLDER);
  return done;
}

/** The loop calls the holds reach. */
type HeldLoop = Pick<RenderLoop, 'pause' | 'resume' | 'setCovered' | 'setAnimation'>;
/**
 * What the controller holds for its loop (SH7, D10, E6): the pause, the covers and the animation. Set before a mount
 * they are kept, and the loop `attach` hands over takes them at once; set after, they reach the attached loop.
 */
export type SceneHolds = {
  /** True when the held pause changed. */
  pause(): boolean;
  /** True when the held pause changed. */
  resume(): boolean;
  paused(): boolean;
  /** Whether the held animation is frozen (SH8's drive reads it at every registration and reconcile). */
  frozen(): boolean;
  setCovered(reason: CoverReason, on: boolean): void;
  setAnimation(a: { readonly frozen?: boolean; readonly reduced?: boolean }): void;
  attach(loop: HeldLoop): void;
  detach(): void;
};
export function createSceneHolds(): SceneHolds {
  let paused = false;
  const covers = new Set<CoverReason>();
  let frozen = false;
  let reduced = false;
  let loop: HeldLoop | null = null;
  return {
    pause() {
      if (paused) {
        return false;
      }
      paused = true;
      loop?.pause();
      return true;
    },
    resume() {
      if (!paused) {
        return false;
      }
      paused = false;
      loop?.resume();
      return true;
    },
    paused: () => paused,
    frozen: () => frozen,
    setCovered(reason, on) {
      if (on) {
        covers.add(reason);
      } else {
        covers.delete(reason);
      }
      loop?.setCovered(reason, on);
    },
    setAnimation(a) {
      frozen = a.frozen ?? frozen;
      reduced = a.reduced ?? reduced;
      loop?.setAnimation(a);
    },
    attach(l) {
      loop = l;
      l.setAnimation({ frozen, reduced });
      for (const r of covers) {
        l.setCovered(r, true);
      }
      if (paused) {
        l.pause();
      }
    },
    detach() {
      loop = null;
    },
  };
}

/**
 * E5: a rebuilt Application's canvas takes the old canvas's place in the host (a later sibling stays after it), and its
 * renderer takes the host's box as it is now (`appOptions` read it before the init's await), before the executor lays
 * the stage out on it.
 */
export function swapCanvas<C>(
  host: { replaceChild(next: C, old: C): unknown; readonly clientWidth: number; readonly clientHeight: number },
  old: C,
  app: { readonly canvas: C; readonly renderer: { resize(w: number, h: number): void } },
): void {
  host.replaceChild(app.canvas, old);
  app.renderer.resize(host.clientWidth, host.clientHeight);
}

/** The motion kit's chunk (SH7, D1): `stats().scene.motion`. */
export type MotionState = 'pending' | 'ready' | 'failed';
/** The kit's one import and its retries (D1, 05a:102); pure, so a test drives it with a fake `load`. */
export type MotionLoader = {
  /** A step settled: the first call starts the import; any later one does nothing. */
  applied(): void;
  /** A shot was built with no kit: a failed import is tried again, at most MOTION_RETRIES times per chapter. */
  want(): void;
  /** A new chapter: its retries count from zero. */
  chapter(): void;
  state(): MotionState;
};
const MOTION_RETRIES = 3;

/** The scene's only `import()` (arch rule `scene-lazy`): the motion kit, after the first applied step. */
async function loadMotionKit(): Promise<MotionKit> {
  const m = await import('./motion/index.ts');
  return m.motionKit;
}

/**
 * The motion kit's loader: one import in flight at most; a success installs the kit once; a failure is logged and
 * leaves the faces at rest. A failed `import()` also reaches boot's chunk recovery (`vite:preloadError`, Q60), like
 * every lazy chunk (A10).
 */
export function createMotionLoader(o: { load(): Promise<MotionKit>; install(kit: MotionKit): void }): MotionLoader {
  let state: MotionState = 'pending';
  let started = false;
  let retries = 0;
  const start = (): void => {
    // 'pending' while the import flies: `want` starts nothing then.
    state = 'pending';
    // Nothing waits on the kit: its outcome is the loader's state.
    void o.load().then(
      (kit) => {
        state = 'ready';
        o.install(kit);
      },
      (e: unknown) => {
        state = 'failed';
        console.warn('scene: the motion kit did not load; the faces stay at rest', e);
      },
    );
  };
  return {
    applied() {
      if (!started) {
        started = true;
        start();
      }
    },
    want() {
      if (state === 'failed' && retries < MOTION_RETRIES) {
        retries += 1;
        start();
      }
    },
    chapter() {
      retries = 0;
    },
    state: () => state,
  };
}

/**
 * The controller's `apply` and `restore` over the mounted parts (D1, B11): each runs its step, and the loader hears
 * `applied()` once the step has settled, so the kit's import starts after the session's first batch (a restore-first
 * session's restore included) and never joins the path to the first line; `mount` starts nothing.
 */
export function sceneSteps<T>(parts: () => StageParts<T> | null, loader: Pick<MotionLoader, 'applied'>): Pick<SceneController, 'apply' | 'restore'> {
  return {
    apply(batch, o) {
      const c = parts();
      return c === null ? Promise.resolve() : applyStep(c, batch, o).then(() => loader.applied());
    },
    restore(s, o) {
      const c = parts();
      return c === null ? Promise.resolve() : restoreStep(c, s, o).then(() => loader.applied());
    },
  };
}

/**
 * `SceneController.setChapter` over the mounted parts (carry S5): the running batch completes first, so its window is
 * reported into the chapter it was planned in; then the scheduler takes the new chapter. A batch still awaiting its
 * takes reports after the change: microtasks wide, since the stage ensures before it applies (accepted, review O7).
 */
export function chapterStep<T>(c: { readonly executor: Pick<Executor<T>, 'complete'>; readonly scheduler: Pick<AssetScheduler, 'setChapter'> }, m: AssetManifest): void {
  c.executor.complete();
  c.scheduler.setChapter(m);
}

export function createSceneController(): SceneController {
  let state: 'idle' | 'mounting' | 'mounted' | 'destroyed' = 'idle';
  let core: Mounted | null = null;
  let pendingManifest: AssetManifest | null = null;
  /** The current chapter's shot rigs (shot-view.ts); null on a legacy chapter. */
  let rigs: ReadonlyMap<BgId, ShotRig> | null = null;
  /** The current chapter's ambient rigs by bg (shot-view.ts, SH9); a legacy chapter has them too. */
  let ambient: ReadonlyMap<BgId, readonly AmbientRig[]> = new Map();
  /** The current chapter's loop props by prop id (SH9); none while its manifest names none. */
  let loops: ReadonlyMap<PropId, LoopRig> = new Map();
  /** The pause, the covers and the animation, kept across the mount (E6). */
  const holds = createSceneHolds();
  /** The canvas reported webglcontextlost and no webglcontextrestored since. */
  let lost = false;
  let activating: Promise<void> | null = null;
  let grace: { timer: ReturnType<typeof setTimeout>; wake: () => void } | null = null;
  let rebuilds = 0;
  /** The GPU generation every upload reports (MEMORY-PLAN 4.A). */
  let gen = 1;
  /** The generation of the latest revive whose visible pass settled 'done' (the mount's uploads are generation 1). */
  let doneGen = 1;
  let staleFrames = 0;
  let visibleReviveMs: number | null = null;
  /** The motion kit once it landed (D1): handed to the executor then, or at a later mount. */
  let motion: ShotMotionKit | null = null;
  const loader = createMotionLoader({
    load: loadMotionKit,
    install: (kit) => {
      motion = kit;
      core?.executor.setMotion(kit);
    },
  });
  /** The session's cue subscription (D11): the previous session's is dropped before the next one is made. */
  let offCues: ReturnType<CueBus['subscribe']> | null = null;
  /** D12 (b): the page's capture listeners that tell the executor a pointer is down; removed in `destroy()`. */
  let offPointer: (() => void) | null = null;
  const steps = sceneSteps(() => core, loader);

  const onResize = (): void => {
    const c = core;
    if (c === null) {
      return;
    }
    c.app.renderer.resize(c.host.clientWidth, c.host.clientHeight);
    c.executor.relayout();
    // MEMORY-PLAN 4.C, the one-way demotion: a host past the half bound (a foldable unfolded, a UA that under-reported
    // its screen) loads the full files from now on; what is on stage keeps its half until released (I4: same layout).
    if (c.tier === 'half' && !halfFits({ w: c.host.clientWidth, h: c.host.clientHeight }, c.resolution)) {
      c.registry.demote();
      c.tier = 'full';
    }
    c.loop.requestRender();
  };
  const onLost = (): void => {
    lost = true;
    core?.flow.lost();
  };
  // Pixi's own listener ran first (GlContextSystem, added during app.init): every GPU texture of this renderer is gone.
  // The revive uploads them again, and its visible pass draws the cleared buffer (resume). While deactivated, only the
  // generation moves: `activated` starts the revive (MEMORY-PLAN section 9).
  const onRestored = (): void => {
    lost = false;
    gen += 1;
    const c = core;
    if (c === null) {
      return;
    }
    if (holds.paused()) {
      c.flow.lost();
    } else {
      c.flow.start(gen);
    }
  };
  const watch = (canvas: HTMLCanvasElement): void => {
    // Pixi's EventSystem set this, and it is skipped (SKIP_PIXI_ENV): without it a touch on the bare picture gets the
    // body's `manipulation` (index.html) and pans or pinch-zooms. Both installs, mount and rebuild, come through here.
    canvas.style.touchAction = 'none';
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);
  };
  const unwatch = (canvas: HTMLCanvasElement): void => {
    canvas.removeEventListener('webglcontextlost', onLost);
    canvas.removeEventListener('webglcontextrestored', onRestored);
  };
  /** The render gate (MEMORY-PLAN I7): a frame, or a target render, only while the context is live and the flow lets it. */
  const gateOpen = (c: Mounted | null): c is Mounted => c !== null && !lost && !c.flow.suspended();
  /** The target seam over `app`, on the mount's ledger and the current render gate. */
  const kitOf = (app: Application, ledger: GpuLedger): TargetKit => targetKit(app, () => gateOpen(core), ledger);
  const isLost = (app: Application): boolean => {
    const r = app.renderer;
    return lost || ('gl' in r && r.context.isLost);
  };
  /**
   * The loader's upload (MEMORY-PLAN 4.A): to the renderer current at this call (the rebuild replaces it), GL only and
   * never on a lost context; the generation it uploaded under, else null (the bitmap stays open).
   */
  const upload = (source: ImageSource): number | null => {
    const c = core;
    if (c === null) {
      return null;
    }
    const r = c.app.renderer;
    if (!('gl' in r) || isLost(c.app)) {
      return null;
    }
    r.texture.initSource(source);
    return gen;
  };
  /** `registry.revive`, timed, and the generation whose visible pass is done recorded before the flow sees it. */
  const reviveWith =
    (registry: AssetRegistry<Texture>) =>
    (to: number, signal: AbortSignal): { visible: Promise<ReviveEnd>; all: Promise<ReviveEnd> } => {
      const t0 = performance.now();
      const passes = registry.revive(to, signal);
      const visible = passes.visible.then((end) => {
        if (end === 'done') {
          doneGen = Math.max(doneGen, to);
          visibleReviveMs = performance.now() - t0;
        }
        return end;
      });
      return { visible, all: passes.all };
    };
  /**
   * Every point where `activated` finds the context live: a revive that did not finish (frames still suspended, or a
   * stale texture) starts again under the current generation; while deactivated, nothing (the next `activated` does).
   */
  const live = (c: Mounted): void => {
    if (!holds.paused() && (c.flow.suspended() || c.registry.stats().stale > 0)) {
      c.flow.start(gen);
    } else {
      c.loop.requestRender();
    }
  };
  /** Resolves after CONTEXT_GRACE_MS, or at once when the controller is destroyed. */
  const waitGrace = (): Promise<void> =>
    new Promise((resolve) => {
      const wake = (): void => {
        grace = null;
        resolve();
      };
      grace = { timer: setTimeout(wake, CONTEXT_GRACE_MS), wake };
    });

  /**
   * D13: a new Application on the same host. The registry's textures stay; their GPU copies are per renderer, so the
   * revive brings each to the new one before its first frame (an upload of a kept bitmap, else a decode of the kept
   * file). The executor re-creates the stage on it.
   */
  const rebuild = async (c: Mounted): Promise<void> => {
    const app = new Application();
    try {
      await app.init(appOptions(c.host, c.resolution));
    } catch (e) {
      console.error('scene: rebuild after context loss failed', e);
      return;
    }
    if (core !== c) {
      app.destroy({ removeView: true }, { children: true });
      return;
    }
    // MEMORY-PLAN section 8 "Rebuild": one synchronous block, so no upload and no frame meets a half-installed stage.
    // The first frame is the revive's resume, after this block.
    const old = c.app;
    c.flow.lost();
    unwatch(old.canvas);
    swapCanvas(c.host, old.canvas, app);
    c.executor.rebind(pixiAdapter(app, createLayers(app), kitOf(app, c.ledger)));
    c.app = app;
    lost = false;
    watch(app.canvas);
    gen += 1;
    rebuilds += 1;
    // A rebuild the grace reaches while deactivated builds at once and defers only the revive (RULINGS 78).
    if (holds.paused()) {
      c.flow.lost();
    } else {
      c.flow.start(gen);
    }
    // Sprites and layers go with the old stage; textures and their sources are the registry's and are kept.
    old.destroy({ removeView: true }, { children: true, texture: false, textureSource: false });
  };

  const activated = async (c: Mounted): Promise<void> => {
    if (!isLost(c.app)) {
      live(c);
      return;
    }
    await waitGrace();
    if (core !== c) {
      return;
    }
    if (isLost(c.app)) {
      await rebuild(c);
    } else {
      live(c);
    }
  };

  return {
    async mount(host, o) {
      if (state !== 'idle') {
        return fail(`mount while ${state}`);
      }
      state = 'mounting';
      const resolution = renderResolution(o.dpr, o.perfClass);
      const avif = await probeAvif();
      const app = new Application();
      try {
        await app.init(appOptions(host, resolution));
      } catch (e) {
        if (state === 'mounting') {
          state = 'idle';
        }
        return fail(e instanceof Error ? e.message : String(e));
      }
      if (state !== 'mounting') {
        app.destroy({ removeView: true }, { children: true });
        return fail('destroyed while mounting');
      }
      host.appendChild(app.canvas);
      const layers = createLayers(app);
      // MEMORY-PLAN 4.C: the half files only on a LOW device whose largest reachable stage passes halfFits.
      const tier = tierFor(o.perfClass, stageBound(screenSize(), { w: host.clientWidth, h: host.clientHeight }), resolution);
      const registry = createAssetRegistry<Texture>({
        hold: createImageLoader({ fetchAsset: o.fetchAsset, upload }),
        // GM6d2: the production registry draws a label's texture; without it the scene has no label loader at all.
        generate: createLabelLoader(upload),
        variant: avif ? 'avif' : 'webp',
        tier,
        frames: pixiFrames({ Texture, Rectangle }),
      });
      // The current Application (the rebuild replaces it), and the only path to a frame: none while the context is lost
      // or the revive flow holds frames, so no frame binds a texture not yet revived (MEMORY-PLAN I7). A gated tick
      // answers false, so the loop counts no ambient frame for it (D7). The player's input on the page is activity.
      const loop = createRenderLoop({
        ticker: gsapTicker,
        render: () => {
          const c = core;
          if (!gateOpen(c)) {
            return false;
          }
          if (doneGen !== gen) {
            staleFrames += 1;
          }
          c.app.render();
          return true;
        },
        fps: AMBIENT_FPS[o.perfClass],
        input: document,
      });
      // E6: a pause, a cover or an animation mode set before the mount holds this loop from its start; the mount's own
      // modes join them (D2, D8).
      holds.setAnimation({ reduced: o.reducedMotion === true, ...(o.frozen === undefined ? {} : { frozen: o.frozen }) });
      holds.attach(loop);
      const scheduler = createAssetScheduler({
        registry,
        onError: report,
        // K6: an upgrade's in-place swap changes the picture outside any timeline, so it asks for one frame, as the
        // revive's resume does; the loop's render keeps its guards.
        sharpened: () => loop.requestRender(),
      });
      const ledger = createGpuLedger();
      const executor = createExecutor<Texture>({
        adapter: pixiAdapter(app, layers, kitOf(app, ledger)),
        registry,
        resolve: (id) => scheduler.resolve(id),
        loop,
        resolution,
        onSkip: report,
        gen: () => gen,
        // A demoted session's new records are full (MEMORY-PLAN 4.C), so the overscan reads the tier as it is now.
        shots: { rigs: () => rigs, half: () => core?.tier === 'half', ambient: () => ambient, loops: () => loops },
        // The swap point wants the step's window; a release retries what the window was refused (shots §5.8).
        ...windowDeps(scheduler),
        wantMotion: () => loader.want(),
        reduced: o.reducedMotion === true,
        frozen: () => holds.frozen(),
      });
      if (motion !== null) {
        executor.setMotion(motion);
      }
      const flow = createReviveFlow({
        revive: reviveWith(registry),
        reacquire: () => executor.reacquire(),
        resume: () => loop.requestRender(),
      });
      // The renderer's only sizing after init: the host's box, whatever changed it (a window resize, Telegram's height).
      const observer = new ResizeObserver(onResize);
      core = { host, resolution, app, ledger, tier, registry, scheduler, loop, executor, flow, observer };
      // D12 (b): the same `document` the render loop reads, in the capture phase: while a pointer is down the executor
      // drops a cue's prop-anchor geometry, so a stroke never lands on a surface that moved under it.
      const pointerDown = (): void => core?.executor.hold(true);
      const pointerUp = (): void => core?.executor.hold(false);
      document.addEventListener('pointerdown', pointerDown, { capture: true });
      document.addEventListener('pointerup', pointerUp, { capture: true });
      document.addEventListener('pointercancel', pointerUp, { capture: true });
      offPointer = () => {
        document.removeEventListener('pointerdown', pointerDown, { capture: true });
        document.removeEventListener('pointerup', pointerUp, { capture: true });
        document.removeEventListener('pointercancel', pointerUp, { capture: true });
      };
      observer.observe(host);
      watch(app.canvas);
      if (pendingManifest !== null) {
        scheduler.setChapter(pendingManifest);
        pendingManifest = null;
      }
      state = 'mounted';
      loop.requestRender();
      return { ok: true, value: undefined };
    },
    setChapter(m) {
      if (state !== 'destroyed') {
        rigs = chapterRigs(m);
        ambient = chapterAmbient(m);
        loops = chapterLoops(m);
        loader.chapter();
      }
      if (core !== null) {
        chapterStep(core, m);
      } else if (state !== 'destroyed') {
        pendingManifest = m;
      }
    },
    apply: steps.apply,
    complete() {
      core?.executor.complete();
    },
    restore: steps.restore,
    snapshot() {
      return core === null ? { ...EMPTY, chars: [], props: [] } : core.executor.snapshot();
    },
    preload(tag, ids, from) {
      core?.scheduler.preload(tag, ids, from);
    },
    releasePreload(tag) {
      core?.scheduler.releasePreload(tag);
    },
    ensure(ids, signal, o) {
      return core === null ? Promise.resolve(fail(`ensure while ${state}`)) : core.scheduler.ensure(ids, signal, o);
    },
    onActivated() {
      const c = core;
      if (c === null) {
        return Promise.resolve();
      }
      // One check at a time: a second activated during the grace period joins the first.
      activating ??= activated(c).finally(() => {
        activating = null;
      });
      return activating;
    },
    pause() {
      if (state === 'destroyed' || !holds.pause()) {
        return;
      }
      pauseAll();
      // A hidden WebView throttles timers: the revive stops here, records stay stale, frames stay as they are.
      core?.flow.abort();
    },
    resume() {
      if (state === 'destroyed' || !holds.resume()) {
        return;
      }
      resumeAll();
    },
    talk(char, o) {
      core?.executor.talk(char, o);
    },
    setCovered(reason, on) {
      if (state !== 'destroyed') {
        holds.setCovered(reason, on);
      }
    },
    setAnimation(mode) {
      if (state !== 'destroyed') {
        holds.setAnimation({ frozen: mode === 'frozen' });
      }
    },
    sceneCues(subscribe) {
      // Called once per session, before the mount: the handler plays nothing until an executor exists, and the
      // previous session's subscription is dropped first, so no bus keeps feeding this controller.
      offCues?.();
      offCues = subscribe('scene', (e) => {
        core?.executor.cue(e);
      });
    },
    stats() {
      const counters = { rebuilds, gen, staleFrames, visibleReviveMs };
      if (core === null) {
        const none = { liveTextures: 0, liveBytes: 0, pendingLoads: 0, activeTimelines: 0, overCap: 0 };
        const windows = { window: { pending: 0, ids: [] }, rooms: [], warm: 0, warmBytes: 0, previews: 0 };
        const flats = { targets: 0, targetBytes: 0, targetsCreated: 0, targetsDestroyed: 0, reservations: 0, reservedBytes: 0, flatRefused: 0, meshBuffers: 0 };
        const faces = { motion: loader.state(), frames: 0, ambientFrames: 0, ambientSources: 0, blinks: 0 };
        // No executor before the mount, so no cue was ever requested (the handler is a no-op while `core` is null).
        const cues = { cueTweens: 0, cueTargets: [] };
        // No label before the mount: the model is empty, so its three figures are zero. A sixth literal, spread last,
        // so no earlier spread can shadow a field.
        const labels = { labels: 0, labelBytes: 0, labelLoops: 0 };
        return { ...none, openBitmaps: 0, stale: 0, reviveFailed: 0, reviving: false, ...counters, ...windows, ...flats, ...faces, ...cues, ...labels };
      }
      const r = core.registry.stats();
      const ex = core.executor.stats();
      const l = core.loop.stats();
      return {
        liveTextures: r.live,
        // What the caps count minus the kept files (MEMORY-PLAN M2): texture bytes plus the loads and the upgrade in
        // flight (a reservation, not GPU bytes, while anything loads). A transition target is not in it: its own fields.
        liveBytes: r.bytes - r.keptBytes,
        pendingLoads: r.pending,
        activeTimelines: ex.activeTimelines,
        overCap: r.overCap,
        openBitmaps: r.openBitmaps,
        stale: r.stale,
        reviveFailed: r.reviveFailed,
        reviving: core.flow.reviving(),
        ...counters,
        ...core.scheduler.stats(),
        ...core.registry.warmStats(),
        previews: core.registry.previews().length,
        ...core.ledger.stats(),
        // The mesh family is its own (SH8): the targets' shape never carries a plate mesh's buffers.
        meshBuffers: core.ledger.meshStats().meshes,
        ...core.registry.reserveStats(),
        flatRefused: ex.flatRefused,
        cueTweens: ex.cueTweens,
        cueTargets: ex.cueTargets,
        labels: ex.labels,
        // The registry's own figure for the labels (F7): a share of the bytes the caps already count.
        labelBytes: core.registry.generated().bytes,
        labelLoops: ex.labelLoops,
        motion: loader.state(),
        frames: l.frames,
        ambientFrames: l.ambientFrames,
        ambientSources: l.ambientSources,
        blinks: core.executor.blinks?.() ?? 0,
      };
    },
    debugForceContextLoss(mode) {
      const r = core?.app.renderer;
      if (r === undefined || !('gl' in r)) {
        return;
      }
      switch (mode) {
        case 'restorable':
          // Pixi restores a forced loss on the next tick (GlContextSystem.handleContextLost); webglcontextrestored follows.
          r.context.forceContextLoss();
          return;
        case 'hard':
          // Neither Pixi (no `_contextLossForced`) nor the browser restores this loss (MEMORY-PLAN 4.A), so `activated`
          // finds the context lost after the grace and rebuilds (D13).
          r.gl.getExtension('WEBGL_lose_context')?.loseContext();
          return;
        default: {
          const unhandled: never = mode;
          throw new Error(`invariant: unhandled context loss mode ${String(unhandled)}`);
        }
      }
    },
    debugPropRects() {
      const c = core;
      if (c === null) {
        return [];
      }
      // The canvas origin in the page plus stage px, unscaled: page px only while the stage is not scaled. Where Q67's
      // phone column scales it, a stage px is k page px (k = the canvas's client width / its layout width), and the e2e
      // converts by k itself.
      const box = c.app.canvas.getBoundingClientRect();
      const x0 = box.left + window.scrollX;
      const y0 = box.top + window.scrollY;
      return c.executor.propRects().map((r) => ({ prop: r.prop, x: x0 + r.x, y: y0 + r.y, w: r.w, h: r.h }));
    },
    debugLabels() {
      const c = core;
      if (c === null) {
        return [];
      }
      const box = c.app.canvas.getBoundingClientRect();
      const x0 = box.left + window.scrollX;
      const y0 = box.top + window.scrollY;
      return c.executor.labelRects().map((r) => ({
        id: r.id,
        text: r.text,
        x: x0 + r.x,
        y: y0 + r.y,
        w: r.w,
        h: r.h,
        alpha: r.alpha,
        anchor: { x: x0 + r.anchor.x, y: y0 + r.anchor.y, w: r.anchor.w, h: r.anchor.h },
      }));
    },
    destroy() {
      if (state === 'destroyed') {
        return;
      }
      state = 'destroyed';
      offCues?.();
      offCues = null;
      offPointer?.();
      offPointer = null;
      pendingManifest = null;
      const c = core;
      core = null;
      holds.detach();
      if (holds.resume()) {
        resumeAll();
      }
      if (grace !== null) {
        clearTimeout(grace.timer);
        grace.wake();
      }
      if (c === null) {
        return;
      }
      unwatch(c.app.canvas);
      // The revive flow (its revive aborted), executor (timelines, sprites, scene:*), scheduler (preloads, ensure),
      // registry (every texture, bitmap and kept file), render loop, observer, then the Application with its layers.
      c.flow.destroy();
      c.executor.destroy();
      c.scheduler.destroy();
      c.registry.destroy();
      c.loop.destroy();
      c.observer.disconnect();
      c.app.destroy({ removeView: true }, { children: true });
    },
  };
}
