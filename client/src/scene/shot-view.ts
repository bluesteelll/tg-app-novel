// The shot view (docs/plans/shots §5.1-5.2, lane SH4): a shot's rest framing on the stage, the drawn members of its
// faces and the files a stage of it holds, from the chapter manifest's rigs (story/shots.ts). Pure: no Pixi, no GSAP;
// the executor draws what it plans, the stage route ensures what it names.
import { cover } from '../geom/cover.ts';
import type { Size } from '../geom/cover.ts';
import type { AssetManifest } from '../story/catalog.ts';
import { decodeShotRigs } from '../story/shots.ts';
import type { Box, FaceRig, ShotRig } from '../story/shots.ts';
import type { AmbientRig } from '../story/shots.ts';
import type { AssetId, BgId, CamState, CamTarget, CharId, ExprId } from '../story/staging.ts';
import type { SceneSnapshot } from './executor.ts';

/** Plate px to stage px: stage = plate × k + (x, y). */
export type StageXform = { readonly x: number; readonly y: number; readonly k: number };
/** One drawn member: an expression's layer, a hair lock over it, or a figure plane (`expr` null for the last two). */
export type LayerPlan = {
  readonly char: CharId;
  readonly expr: ExprId | null;
  readonly file: AssetId;
  readonly frame: Box;
  readonly at: Box;
} & ({ readonly kind: 'layer' | 'figure' } | { readonly kind: 'hair'; readonly pivot: readonly [number, number] });

/** §5.4: the rest overscan's ceiling, and the push's. */
const MAX_OVERSCAN = 1.03;
const MAX_PUSH = 1.3;

/** Device px per plate px at cover() (×2 on the half tier, whose texture has half the px). */
function kDev(rig: ShotRig, stage: Size, resolution: number, half: boolean): number {
  return cover(stage, rig).scale * resolution * (half ? 2 : 1);
}

/** z0 = room ? 1 : clamp(1 / kDev, 1, 1.03): never a zoom past the plate's own px, never a zoom-out. */
export function overscan(rig: ShotRig, stage: Size, resolution: number, half: boolean): number {
  return rig.frame === 'room' ? 1 : Math.min(MAX_OVERSCAN, Math.max(1, 1 / kDev(rig, stage, resolution, half)));
}

/** The zoom over cover(): [z0, max(z0, min(1.30, 1 / kDev))]; equal ends: no push on this stage (SH6 reads it). */
export function zoomRange(rig: ShotRig, stage: Size, resolution: number, half: boolean): { min: number; max: number } {
  const z0 = overscan(rig, stage, resolution, half);
  return { min: z0, max: Math.max(z0, Math.min(MAX_PUSH, 1 / kDev(rig, stage, resolution, half))) };
}

/** Per side, how far the plate at `x.k` reaches past the stage on each axis (never negative). */
export function slack(rig: ShotRig, stage: Size, x: StageXform): { sx: number; sy: number } {
  return { sx: Math.max(0, (rig.w * x.k - stage.w) / 2), sy: Math.max(0, (rig.h * x.k - stage.h) / 2) };
}

/**
 * cover() × z0, the crop moved toward the rig's focus inside the slack. A `room` frame is cover() exactly (z0 = 1,
 * centred), so it equals backdropPlacement and the props mapping.
 */
export function restFraming(rig: ShotRig, stage: Size, resolution: number, half: boolean): StageXform {
  const c = cover(stage, rig);
  if (rig.frame === 'room') {
    return { x: c.offsetX, y: c.offsetY, k: c.scale };
  }
  const k = c.scale * overscan(rig, stage, resolution, half);
  const centred = { x: (stage.w - rig.w * k) / 2, y: (stage.h - rig.h * k) / 2, k };
  const { sx, sy } = slack(rig, stage, centred);
  // The focus moves toward the stage centre, as far as the slack lets it.
  const toward = (centre: number, focus: number, at: number, s: number): number => at + Math.min(s, Math.max(-s, centre - (focus * k + at)));
  return { x: toward(stage.w / 2, rig.focus[0], centred.x, sx), y: toward(stage.h / 2, rig.focus[1], centred.y, sy), k };
}

/** §5.4, Q7: a move's time when its command names none (ms). */
export const CAM_MS = { push: 2400, pull: 1200, pan: 1800 } as const;

/** The world container's delta (stage px; identity at rest): it scales by `scale` about the stage origin, then moves. */
export type WorldDelta = { readonly x: number; readonly y: number; readonly scale: number };

/**
 * The framing of `cam` on this stage (§5.4, S20): rest is restFraming. A push zooms clamp(z / 100, zoomRange) over
 * cover() with its target at the stage centre (a cast member's head box, or `center`: the plate point the rest framing
 * shows there), then is clamped inside the plate; on a stage whose range is empty it pans there instead, at z0, as far
 * as the slack lets it. A pan keeps z0 and moves x to its member's head or to the slack's edge. A `room` frame holds
 * cover() (I-6), and a member not in the cast (or with no head) holds rest.
 */
export function camFraming(rig: ShotRig, stage: Size, resolution: number, half: boolean, cam: CamState): StageXform {
  const rest = restFraming(rig, stage, resolution, half);
  if (cam.kind === 'rest' || rig.frame === 'room') {
    return rest;
  }
  /** The plate point a target names: a member's head centre, or the plate point at the stage centre at rest. */
  const aim = (to: CamTarget): readonly [number, number] | null => {
    if (to === 'center') {
      return [(stage.w / 2 - rest.x) / rest.k, (stage.h / 2 - rest.y) / rest.k];
    }
    const head = rig.cast.find((m) => m.char === to)?.face?.head;
    return head === undefined ? null : [head[0] + head[2] / 2, head[1] + head[3] / 2];
  };
  const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
  /** The plate at `k` with `p` at the stage centre on the axes asked for, clamped so it still covers the stage. */
  const inside = (k: number, p: readonly [number, number] | null, axes: 'x' | 'xy'): StageXform => ({
    x: p === null ? rest.x : clamp(stage.w / 2 - p[0] * k, stage.w - rig.w * k, 0),
    y: p === null || axes === 'x' ? rest.y : clamp(stage.h / 2 - p[1] * k, stage.h - rig.h * k, 0),
    k,
  });
  if (cam.kind === 'pan') {
    if (cam.to === 'left' || cam.to === 'right') {
      return { ...rest, x: cam.to === 'left' ? 0 : stage.w - rig.w * rest.k };
    }
    return inside(rest.k, aim(cam.to), 'x');
  }
  const p = aim(cam.to);
  if (p === null) {
    return rest;
  }
  const range = zoomRange(rig, stage, resolution, half);
  if (range.max <= range.min) {
    return inside(rest.k, p, 'xy');
  }
  return inside(cover(stage, rig).scale * clamp(cam.z / 100, range.min, range.max), p, 'xy');
}

/** The world's delta that turns the rest framing into `framed`: identity when they are equal. */
export function worldOf(rest: StageXform, framed: StageXform): WorldDelta {
  const scale = framed.k / rest.k;
  return { x: framed.x - scale * rest.x, y: framed.y - scale * rest.y, scale };
}

/**
 * The drive's world part (05a §5.4): the `g0` share of c(t) in stage px, clamped inside the slack of the framing `x`
 * the world is drawn at, so the far content never uncovers an edge.
 */
export function driveWorld(rig: ShotRig, stage: Size, x: StageXform, c: readonly [number, number], g0: number): { readonly x: number; readonly y: number } {
  const { sx, sy } = slack(rig, stage, x);
  const inside = (v: number, room: number): number => Math.min(room, Math.max(-room, v));
  return { x: inside(g0 * c[0], sx), y: inside(g0 * c[1], sy) };
}

/** A face member's expression on `faces`: its entry when the rig has it, else its rest (drawn at rest, no slot). */
function exprOf(face: FaceRig, x: ExprId | undefined): ExprId {
  return x !== undefined && Object.hasOwn(face.exprs, x) ? x : face.rest;
}

/**
 * The drawn members, back to front: per cast member its figure plane (where it has one), then, for a face not at its
 * rest, that expression's own layer. Detached locks always draw. Legacy locks draw only over an expression layer, and
 * no member of another expression's set is ever listed (RULINGS 273 O2). Motion members are not listed here: SH7 draws
 * them from `faceMotion`, the same expression's `MotionSet`.
 */
export function faceLayers(rig: ShotRig, faces: ReadonlyMap<CharId, ExprId>): readonly LayerPlan[] {
  const out: LayerPlan[] = [];
  for (const m of rig.cast) {
    if (m.figure !== null) {
      out.push({ char: m.char, expr: null, kind: 'figure', ...m.figure });
    }
    const x = m.face === null ? null : exprOf(m.face, faces.get(m.char));
    const layer = x !== null && x !== m.face?.rest ? m.face?.exprs[x]?.layer : null;
    if (layer) {
      out.push({ char: m.char, expr: x, kind: 'layer', file: layer.file, frame: layer.frame, at: layer.at });
    }
    if (m.detachedHair || layer) {
      for (const h of m.hair) {
        out.push({ char: m.char, expr: null, kind: 'hair', file: h.member.file, frame: h.member.frame, at: h.member.at, pivot: h.pivot });
      }
    }
  }
  return out;
}

/** One motion member of a face's expression (D3): the brow accent, an eyes state, or a talk mouth (`index` in its set). */
export type MotionPlan = {
  readonly role: 'accent' | 'blink.half' | 'blink.closed' | 'joint.half' | 'joint.closed' | 'talk';
  readonly index: number;
  readonly file: AssetId;
  readonly frame: Box;
  readonly at: Box;
};

/**
 * A face's motion members at `expr`, that expression's own `MotionSet` only (RULINGS 273 O2), back to front: the
 * accent, the eyes (the blink pair, then the joint pair drawn on the accent), then the mouths, so a mouth wins any box
 * it overlaps (C6). Empty for a member with no face, or an expression its rig lacks.
 */
export function faceMotion(rig: ShotRig, char: CharId, expr: ExprId): readonly MotionPlan[] {
  const face = rig.cast.find((m) => m.char === char)?.face ?? null;
  const set = face !== null && Object.hasOwn(face.exprs, expr) ? face.exprs[expr]?.motion : undefined;
  if (set === undefined) {
    return [];
  }
  const plan = (role: MotionPlan['role'], index: number, m: { file: AssetId; frame: Box; at: Box }): MotionPlan => ({ role, index, file: m.file, frame: m.frame, at: m.at });
  return [
    plan('accent', 0, set.accent),
    plan('blink.half', 0, set.blink.half),
    plan('blink.closed', 0, set.blink.closed),
    ...(set.joint === undefined ? [] : [plan('joint.half', 0, set.joint.half), plan('joint.closed', 0, set.joint.closed)]),
    ...set.talk.map((m, i) => plan('talk', i, m)),
  ];
}

/**
 * The motion-only slots of a stage of this shot (D3, A14): per face at its rest, the files its rest's blink, accent and
 * joint members sit in (on the real rigs `sheet/<s>`), keyed `motion:<file>`; its talk keeps the `talk:` slot that
 * `shotSlots` names. Read only by the executor once the motion kit is set, and taken unawaited: nothing waits on them,
 * so `shotSlots` and `imageIds` (the first line's wait) stay as they are.
 */
export function motionSlots(rig: ShotRig, s: SceneSnapshot): Map<string, AssetId> {
  const out = new Map<string, AssetId>();
  const faces = facesOf(s);
  const heldSheet = hasDetachedHair(rig) ? `sheet/${s.bg}` : null;
  for (const m of rig.cast) {
    if (m.face === null || exprOf(m.face, faces.get(m.char)) !== m.face.rest) {
      continue;
    }
    for (const p of faceMotion(rig, m.char, m.face.rest)) {
      if (p.role !== 'talk' && p.file !== heldSheet) {
        out.set(`motion:${p.file}`, p.file);
      }
    }
  }
  return out;
}

/** The faces a stage shows: its `chars` entries by character. */
export function facesOf(s: SceneSnapshot): ReadonlyMap<CharId, ExprId> {
  return new Map(s.chars.map((c) => [c.char, c.expr]));
}

/** A plate that needs its sheet to form a complete still. */
export function hasDetachedHair(rig: ShotRig | undefined): boolean {
  return rig?.cast.some(m => m.detachedHair) === true;
}

/**
 * The files a stage of this shot holds, by slot (§5.2, rev. 5): `bg` its plate; `sheet` when a visible face is not at
 * rest or the shot has cut-outs; `face:<c>` the face file of a face not at rest; `talk:<c>` the first talk file of the
 * face's expression, rest included. The executor's slots and the stage route's ensure both read it.
 */
export function shotSlots(rig: ShotRig, s: SceneSnapshot): Map<string, AssetId> {
  // The brands hold: the shot id is the stage's bg, and every member file is one the manifest decoder admitted.
  const out = new Map<string, AssetId>();
  const bg = s.bg ?? '';
  out.set('bg', `bg/${bg}` as AssetId);
  const faces = facesOf(s);
  let sheet = rig.planes.length > 0;
  for (const m of rig.cast) {
    sheet ||= m.figure !== null || m.detachedHair === true;
    if (m.face === null) {
      continue;
    }
    const x = exprOf(m.face, faces.get(m.char));
    const e = m.face.exprs[x];
    if (x !== m.face.rest && e?.layer) {
      sheet = true;
      out.set(`face:${m.char}`, e.layer.file);
    }
    const talk = e?.motion.talk[0];
    if (talk !== undefined) {
      out.set(`talk:${m.char}`, talk.file);
    }
  }
  if (sheet) {
    out.set('sheet', `sheet/${bg}` as AssetId);
  }
  return out;
}

const decoded = new WeakMap<AssetManifest, ReadonlyMap<BgId, ShotRig> | null>();

/**
 * A chapter's shot rigs, or null for a legacy chapter: no `shots`, `shots` that do not decode (logged once; the chapter
 * then plays on sprites), or no rig with a cast (STAGING-DSL §14.1: a chapter whose every shot is cast-less is legacy).
 * Memoised per manifest object.
 */
export function chapterRigs(m: AssetManifest): ReadonlyMap<BgId, ShotRig> | null {
  if (decoded.has(m)) {
    return decoded.get(m) ?? null;
  }
  let rigs: ReadonlyMap<BgId, ShotRig> | null = null;
  if (m.shots !== undefined) {
    const r = decodeShotRigs(m.shots);
    if (!r.ok) {
      console.error(`scene: ${m.chapterId}'s shot rigs do not decode`, r.error);
    } else if ([...r.value.values()].some((rig) => rig.cast.length > 0)) {
      rigs = r.value;
    }
  }
  decoded.set(m, rigs);
  return rigs;
}

/** The chapter's rigs as decoded, a decode failure read as none: `chapterRigs` logs it once and this never does. */
function decodedRigs(m: AssetManifest): ReadonlyMap<BgId, ShotRig> | null {
  if (m.shots === undefined) {
    return null;
  }
  const r = decodeShotRigs(m.shots);
  return r.ok ? r.value : null;
}

/**
 * A chapter's ambient rigs by bg (SH9, 05a §5.7): only the bgs whose rig's own `ambient` list is non-empty, whether or
 * not the chapter has a cast rig - a chapter whose every shot is cast-less is legacy for `chapterRigs` and still has
 * ambient. It reads `chapterRigs`'s memo, so a manifest whose shots do not decode is logged exactly once; the cast-less
 * case is decoded here without a second log.
 */
export function chapterAmbient(m: AssetManifest): ReadonlyMap<BgId, readonly AmbientRig[]> {
  const rigs = chapterRigs(m) ?? decodedRigs(m);
  const out = new Map<BgId, readonly AmbientRig[]>();
  for (const [bg, rig] of rigs ?? []) {
    if (rig.ambient.length > 0) {
      out.set(bg, rig.ambient);
    }
  }
  return out;
}
