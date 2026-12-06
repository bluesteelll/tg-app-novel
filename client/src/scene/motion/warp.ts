// The plate warp's pure vertex math (docs/plans/shots §5.6, lane SH8): a baked figure's idle and `anim:` motion as two
// affine maps per cast member, the plateau weights that keep a head group rigid, and the displacement of every vertex of
// the plate's 25 x 47 lattice. No Pixi, no GSAP and no clock of its own: the mesh is made in scene/controller.ts and the
// executor's drive writes it, over the render loop's continuous clock.
import type { Box, CastRig, ShotRig } from '../../story/shots.ts';

/** A plate px -> plate px affine, in Pixi's order: x' = a x + c y + tx, y' = b x + d y + ty. */
export type Affine = { readonly a: number; readonly b: number; readonly c: number; readonly d: number; readonly tx: number; readonly ty: number };

/** Every motion is this at rest (CH D23). */
export const IDENTITY: Affine = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

/** `p` after `q`: `q` is applied first. */
export function compose(p: Affine, q: Affine): Affine {
  return {
    a: p.a * q.a + p.c * q.b,
    b: p.b * q.a + p.d * q.b,
    c: p.a * q.c + p.c * q.d,
    d: p.b * q.c + p.d * q.d,
    tx: p.a * q.tx + p.c * q.ty + p.tx,
    ty: p.b * q.tx + p.d * q.ty + p.ty,
  };
}

/** `m` at a plate point. */
export function apply(m: Affine, x: number, y: number): readonly [number, number] {
  return [m.a * x + m.c * y + m.tx, m.b * x + m.d * y + m.ty];
}

/** True when `m` moves no point more than `eps` px. */
export function isIdentity(m: Affine, eps = 1e-9): boolean {
  return Math.abs(m.a - 1) <= eps && Math.abs(m.d - 1) <= eps && Math.abs(m.b) <= eps && Math.abs(m.c) <= eps && Math.abs(m.tx) <= eps && Math.abs(m.ty) <= eps;
}

const scaleAbout = (px: number, py: number, sx: number, sy: number): Affine => ({ a: sx, b: 0, c: 0, d: sy, tx: px - sx * px, ty: py - sy * py });
const rotateAbout = (px: number, py: number, rad: number): Affine => {
  const [cos, sin] = [Math.cos(rad), Math.sin(rad)];
  return { a: cos, b: sin, c: -sin, d: cos, tx: px - cos * px + sin * py, ty: py - sin * px - cos * py };
};
const shift = (dx: number, dy: number): Affine => ({ a: 1, b: 0, c: 0, d: 1, tx: dx, ty: dy });

/**
 * A figure's idle state at one instant (05a §5.6): `breath` scales it vertically about its feet, `sway` rotates it about
 * them with a drop `dy`, and `lean` scales it about them (`lean_in` / `lean_back`). Every one is the identity at rest.
 */
export type IdleXform = { readonly breath: number; readonly sway: number; readonly dy: number; readonly lean: number };
export const REST_IDLE: IdleXform = { breath: 1, sway: 0, dy: 0, lean: 1 };

/** A head's `anim:` motion: the `nod` drop in px and the `shake` rotation in rad about the neck point; identity at rest. */
export type HeadXform = { readonly nod: number; readonly shake: number };
export const REST_HEAD: HeadXform = { nod: 0, shake: 0 };

/** F_c: the figure's motion about its feet - the lean, then the sway with its drop, then the breathing (05a §5.6). */
export function figureAffine(body: CastRig['body'], idle: IdleXform): Affine {
  const [fx, fy] = body.feet;
  return compose(scaleAbout(fx, fy, 1, idle.breath), compose(shift(0, idle.dy), compose(rotateAbout(fx, fy, idle.sway), scaleAbout(fx, fy, idle.lean, idle.lean))));
}

/** H_c: the head's motion - the nod's drop, then the shake about the neck point (the bottom centre of the head box). */
export function headAffine(head: Box, h: HeadXform): Affine {
  const [nx, ny] = [head[0] + head[2] / 2, head[1] + head[3]];
  return compose(shift(0, h.nod), rotateAbout(nx, ny, h.shake));
}

/** The outer share of the figure ellipse's radii over which the figure's weight falls to 0 (05a §5.6). */
const FIGURE_EDGE = 0.15;

/**
 * phi_c: the figure's weight at a plate point - 1 inside its body ellipse, a cosine falloff to 0 over the outer 15 % of
 * its radii. The ellipse is taken in its own frame (`rot` about its centre).
 */
export function figureWeight(body: CastRig['body'], x: number, y: number): number {
  if (body.rx <= 0 || body.ry <= 0) {
    return 0;
  }
  const [cos, sin] = [Math.cos(-body.rot), Math.sin(-body.rot)];
  const [dx, dy] = [x - body.cx, y - body.cy];
  const r = Math.hypot((dx * cos - dy * sin) / body.rx, (dx * sin + dy * cos) / body.ry);
  if (r <= 1 - FIGURE_EDGE) {
    return 1;
  }
  if (r >= 1) {
    return 0;
  }
  return 0.5 - 0.5 * Math.cos((Math.PI * (1 - r)) / FIGURE_EDGE);
}

/** The plate's vertex lattice (05a §5.6): 25 x 47 vertices, vertex (i, j) at (i w / 24, j h / 46), index j x cols + i. */
export const PLATE_COLS = 25;
export const PLATE_ROWS = 47;

/** Vertex `k` of a cols x rows lattice over the plate, in plate px. */
export function vertexAt(k: number, cols: number, rows: number, plate: { readonly w: number; readonly h: number }): readonly [number, number] {
  return [((k % cols) * plate.w) / (cols - 1), (Math.floor(k / cols) * plate.h) / (rows - 1)];
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** The bytes of a base64 string; a character outside the alphabet is skipped (the mask reads what it can). */
function decodeBase64(text: string): Uint8Array {
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const ch of text) {
    const v = B64.indexOf(ch);
    if (v < 0) {
      continue;
    }
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
      acc &= (1 << bits) - 1;
    }
  }
  return Uint8Array.from(out);
}

/** The vertices of a rig's plateau bitmask over a cols x rows lattice: bit k, MSB first in each byte (assets/shots.ts). */
export function plateauVertices(bits: string, cols: number, rows: number): ReadonlySet<number> {
  const bytes = decodeBase64(bits);
  const out = new Set<number>();
  for (let k = 0; k < cols * rows; k += 1) {
    if (((bytes[k >> 3] ?? 0) & (0x80 >> (k & 7))) !== 0) {
      out.add(k);
    }
  }
  return out;
}

/** pi_G: a group's plateau weight at a plate point - 1 on its plateau vertices, a smoothstep down to 0 over `band` px. */
export function plateauWeight(points: readonly (readonly [number, number])[], band: number, x: number, y: number): number {
  if (points.length === 0 || band <= 0) {
    return points.some(([px, py]) => px === x && py === y) ? 1 : 0;
  }
  let d = Number.POSITIVE_INFINITY;
  for (const [px, py] of points) {
    d = Math.min(d, Math.hypot(px - x, py - y));
  }
  if (d <= 0) {
    return 1;
  }
  if (d >= band) {
    return 0;
  }
  const t = 1 - d / band;
  return t * t * (3 - 2 * t);
}

/** One head group of a shot: its members (indices into the rig's cast), its plateau points, its band and head depth. */
export type WarpGroup = {
  readonly members: readonly number[];
  readonly points: readonly (readonly [number, number])[];
  readonly band: number;
  readonly headDepth: number;
};
/** A shot's warp fields, decoded once per shot (the plateau bitmasks are read here, never per frame). */
export type WarpFields = { readonly rig: ShotRig; readonly groups: readonly WarpGroup[] };

/** The head groups of a rig, by group number: the union of the members' plateau vertices, the widest member's band. */
export function warpFields(rig: ShotRig): WarpFields {
  const byGroup = new Map<number, number[]>();
  rig.cast.forEach((m, i) => {
    const known = byGroup.get(m.group);
    if (known === undefined) {
      byGroup.set(m.group, [i]);
    } else {
      known.push(i);
    }
  });
  const groups = [...byGroup.entries()].sort((a, b) => a[0] - b[0]).map(([, members]): WarpGroup => {
    const points: Array<readonly [number, number]> = [];
    let band = 0;
    let depth = 0;
    for (const i of members) {
      const m = rig.cast[i];
      if (m === undefined) {
        continue;
      }
      for (const k of plateauVertices(m.plateau, PLATE_COLS, PLATE_ROWS)) {
        points.push(vertexAt(k, PLATE_COLS, PLATE_ROWS, rig));
      }
      band = Math.max(band, m.band);
      depth += m.headDepth;
    }
    return { members, points, band, headDepth: members.length === 0 ? 0 : depth / members.length };
  });
  return { rig, groups };
}

/** A frame's motion: every cast member's idle and head state, by cast index; an absent entry is at rest. */
export type WarpMotion = { readonly idle?: readonly IdleXform[]; readonly head?: readonly HeadXform[] };
export const REST_MOTION: WarpMotion = {};

/** omega per group at a plate point - pi_G / max(1, sum pi) - and their sum (bands of two groups may overlap). */
export function groupWeights(fields: WarpFields, x: number, y: number): { readonly w: readonly number[]; readonly sum: number } {
  const pi = fields.groups.map((g) => plateauWeight(g.points, g.band, x, y));
  const norm = Math.max(1, pi.reduce((s, v) => s + v, 0));
  const w = pi.map((v) => v / norm);
  return { w, sum: w.reduce((s, v) => s + v, 0) };
}

/**
 * A_G: a group's motion - the mean of its members' figure affines, then the head motion of a member that has one
 * running (05a §5.6). Every member of a group shares it, which is what makes a head group rigid.
 */
export function groupAffine(fields: WarpFields, g: number, motion: WarpMotion = REST_MOTION): Affine {
  const group = fields.groups[g];
  if (group === undefined) {
    return IDENTITY;
  }
  const figure = group.members.flatMap((i) => {
    const m = fields.rig.cast[i];
    return m === undefined ? [] : [figureAffine(m.body, motion.idle?.[i] ?? REST_IDLE)];
  });
  const mean: Affine =
    figure.length === 0
      ? IDENTITY
      : {
          a: figure.reduce((s, f) => s + f.a, 0) / figure.length,
          b: figure.reduce((s, f) => s + f.b, 0) / figure.length,
          c: figure.reduce((s, f) => s + f.c, 0) / figure.length,
          d: figure.reduce((s, f) => s + f.d, 0) / figure.length,
          tx: figure.reduce((s, f) => s + f.tx, 0) / figure.length,
          ty: figure.reduce((s, f) => s + f.ty, 0) / figure.length,
        };
  const head = group.members.flatMap((i) => {
    const m = fields.rig.cast[i];
    const h = motion.head?.[i] ?? REST_HEAD;
    return m === undefined || m.face === null || (h.nod === 0 && h.shake === 0) ? [] : [headAffine(m.face.head, h)];
  });
  return head.length === 0 ? mean : compose(mean, head[0] ?? IDENTITY);
}

/**
 * p(v) - v: a plate vertex's displacement under the motion, without the parallax (05a §5.6). On a plateau the group
 * weight is 1 and every other group's is 0, so the vertex takes its group's affine exactly, whatever figure ellipse
 * covers it.
 */
export function warpOffset(fields: WarpFields, motion: WarpMotion, x: number, y: number): readonly [number, number] {
  const { w, sum } = groupWeights(fields, x, y);
  let dx = 0;
  let dy = 0;
  for (let g = 0; g < w.length; g += 1) {
    const wg = w[g] ?? 0;
    if (wg === 0) {
      continue;
    }
    const [gx, gy] = apply(groupAffine(fields, g, motion), x, y);
    dx += wg * (gx - x);
    dy += wg * (gy - y);
  }
  const rest = 1 - sum;
  if (rest > 0) {
    let fx = 0;
    let fy = 0;
    fields.rig.cast.forEach((m, i) => {
      const phi = figureWeight(m.body, x, y);
      if (phi === 0) {
        return;
      }
      const [ax, ay] = apply(figureAffine(m.body, motion.idle?.[i] ?? REST_IDLE), x, y);
      fx += phi * (ax - x);
      fy += phi * (ay - y);
    });
    dx += rest * fx;
    dy += rest * fy;
  }
  return [dx, dy];
}

/** Every lattice vertex's displacement: x then y per vertex, index j x cols + i (what the mesh's positions take). */
export function latticeOffsets(fields: WarpFields, motion: WarpMotion, cols = PLATE_COLS, rows = PLATE_ROWS): Float32Array {
  const out = new Float32Array(cols * rows * 2);
  for (let k = 0; k < cols * rows; k += 1) {
    const [x, y] = vertexAt(k, cols, rows, fields.rig);
    const [dx, dy] = warpOffset(fields, motion, x, y);
    out[2 * k] = dx;
    out[2 * k + 1] = dy;
  }
  return out;
}

/**
 * The mesh's own read at a plate point: the two triangles of its cell, split along the (i, j + 1)-(i + 1, j) diagonal, so
 * a cell whose four corners share an affine field reproduces that field exactly. The controller's indices use the same
 * diagonal. Returns the displacement (the rest position is the point itself).
 */
export function meshOffset(offsets: Float32Array, plate: { readonly w: number; readonly h: number }, cols: number, rows: number, x: number, y: number): readonly [number, number] {
  const gx = Math.min(1, Math.max(0, x / plate.w)) * (cols - 1);
  const gy = Math.min(1, Math.max(0, y / plate.h)) * (rows - 1);
  const i = Math.min(Math.floor(gx), cols - 2);
  const j = Math.min(Math.floor(gy), rows - 2);
  const [fx, fy] = [gx - i, gy - j];
  const at = (di: number, dj: number): readonly [number, number] => {
    const k = (j + dj) * cols + (i + di);
    return [offsets[2 * k] ?? 0, offsets[2 * k + 1] ?? 0];
  };
  const [o00x, o00y] = at(0, 0);
  const [o10x, o10y] = at(1, 0);
  const [o01x, o01y] = at(0, 1);
  const [o11x, o11y] = at(1, 1);
  if (fx + fy <= 1) {
    return [o00x + fx * (o10x - o00x) + fy * (o01x - o00x), o00y + fx * (o10y - o00y) + fy * (o01y - o00y)];
  }
  return [o11x + (1 - fx) * (o01x - o11x) + (1 - fy) * (o10x - o11x), o11y + (1 - fx) * (o01y - o11y) + (1 - fy) * (o10y - o11y)];
}

// ---------------------------------------------------------------------------------------------------------------
// The drive (05a §5.4): c(t) in CSS px on the loop's continuous clock, an element's share of it by depth, the source
// px a plate vertex takes, and the border clamp that keeps an edge covered. No clock of its own: the executor reads
// the loop's `tc` and hands it here.

/** A shot's drive values: the amplitude in CSS px, and the far layer's share `g0` of it. */
export type Drive = { readonly ax: number; readonly ay: number; readonly g0: number };
/** Dialogue shots and inserts. */
export const DRIVE_SHOT: Drive = { ax: 8, ay: 5, g0: 0.4 };
/** Rooms and views, during explore and in events. */
export const DRIVE_ROOM: Drive = { ax: 4, ay: 3, g0: 0 };
/** A CG: no grid, so every element is the far one and the world takes the whole drive. */
export const DRIVE_CG: Drive = { ax: 8, ay: 5, g0: 1 };

/** c(t) in CSS px: the two axes breathe on their own periods, 11 s and 13 s, on the loop's `tc`. */
export function driveCenter(d: Drive, tc: number): readonly [number, number] {
  return [d.ax * Math.sin((2 * Math.PI * tc) / 11_000), d.ay * Math.sin((2 * Math.PI * tc) / 13_000)];
}

/** The world's own part of the drive, in CSS px: g0 · c(t). */
export function worldPart(d: Drive, c: readonly [number, number]): readonly [number, number] {
  return [c[0] * d.g0, c[1] * d.g0];
}

/** An element's own part at normalised depth `n`, in CSS px: (1 - g0) · n · c(t). */
export function layerPart(d: Drive, c: readonly [number, number], n: number): readonly [number, number] {
  const share = (1 - d.g0) * n;
  return [c[0] * share, c[1] * share];
}

/** An element's whole shift at depth `n`, in CSS px: c(t) · (g0 + (1 - g0) · n) - the world's part and its own. */
export function elementShift(d: Drive, c: readonly [number, number], n: number): readonly [number, number] {
  const share = d.g0 + (1 - d.g0) * n;
  return [c[0] * share, c[1] * share];
}

/**
 * A CSS px shift as the source px a plate vertex takes: the stage shows a source px over `devPerSource` device px and
 * a CSS px over `resolution` device px, so s = devPerSource / resolution (05a §5.6). An amplitude given in CSS px
 * never becomes device px: 8 x 5 CSS px is 16 x 10 device px at r 2.
 */
export function sourceShift(css: readonly [number, number], devPerSource: number, resolution: number): readonly [number, number] {
  const s = devPerSource / resolution;
  return [css[0] / s, css[1] / s];
}

/**
 * A plate vertex's own parallax in CSS px, with the border clamp of 05a §5.4: a vertex on the plate's left or right
 * edge keeps its whole x shift - the world's `world` part and its own - inside the x slack, one on the top or bottom
 * edge its y shift inside the y slack (0 on a room's cover axis); an interior vertex takes its own part as it is.
 */
export function borderShift(
  own: readonly [number, number],
  world: readonly [number, number],
  at: readonly [number, number],
  plate: { readonly w: number; readonly h: number },
  slack: { readonly sx: number; readonly sy: number },
): readonly [number, number] {
  const keep = (part: number, moved: number, room: number): number => Math.min(room, Math.max(-room, moved + part)) - moved;
  return [at[0] <= 0 || at[0] >= plate.w ? keep(own[0], world[0], slack.sx) : own[0], at[1] <= 0 || at[1] >= plate.h ? keep(own[1], world[1], slack.sy) : own[1]];
}

/** A rig's depth grid: 13 x 24 u8 values, rows top to bottom (`ShotRig.depth`, base64). */
export const DEPTH_COLS = 13;
export const DEPTH_ROWS = 24;

/** The bytes of a rig's base64 depth grid. */
export function depthGrid(depth: string): Uint8Array {
  return decodeBase64(depth);
}

/** The grid's bilinear read at a plate point, as n in [0, 1] (assets/shots.ts `depthAt`, re-implemented here). */
export function depthAt(grid: Uint8Array, plate: { readonly w: number; readonly h: number }, x: number, y: number): number {
  const gx = Math.min(1, Math.max(0, x / plate.w)) * (DEPTH_COLS - 1);
  const gy = Math.min(1, Math.max(0, y / plate.h)) * (DEPTH_ROWS - 1);
  const i = Math.min(Math.floor(gx), DEPTH_COLS - 2);
  const j = Math.min(Math.floor(gy), DEPTH_ROWS - 2);
  const fx = gx - i;
  const fy = gy - j;
  const v = (c: number, r: number): number => grid[r * DEPTH_COLS + c] ?? 0;
  return ((1 - fx) * (1 - fy) * v(i, j) + fx * (1 - fy) * v(i + 1, j) + (1 - fx) * fy * v(i, j + 1) + fx * fy * v(i + 1, j + 1)) / 255;
}
