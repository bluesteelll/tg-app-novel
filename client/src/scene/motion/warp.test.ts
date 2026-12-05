// The plate warp's vertex math (docs/plans/shots §5.6, lane SH8): the figure field, the plateau weights and the
// per-vertex displacement, on the three fixtures the plan names - one character, two characters with A's ellipse over
// B's plateau (an OTS), and two heads within one band (a head group). The plateau bitmasks are built here the way the
// asset tool writes them (client/scripts/assets/shots.ts).
import { expect, test } from 'vitest';

import type { Box, CastRig, Member, ShotRig } from '../../story/shots.ts';
import type { CharId, ExprId } from '../../story/staging.ts';
import { IDENTITY, PLATE_COLS, PLATE_ROWS, REST_HEAD, REST_IDLE, apply, figureWeight, groupAffine, isIdentity, latticeOffsets, meshOffset, plateauVertices, vertexAt, warpFields, warpOffset } from './warp.ts';
import type { Affine, WarpFields, WarpMotion } from './warp.ts';

const PLATE = { w: 1080, h: 2048 };

/** The plateau bitmask of a member's head regions (assets/shots.ts `plateauOf` + `plateauBits`): every vertex of a cell that touches one, dilated by a cell. */
function plateauBits(regions: readonly Box[]): string {
  const [cw, ch] = [PLATE.w / (PLATE_COLS - 1), PLATE.h / (PLATE_ROWS - 1)];
  const corners = new Set<number>();
  for (const [bx, by, bw, bh] of regions) {
    for (let i = 0; i < PLATE_COLS - 1; i += 1) {
      for (let j = 0; j < PLATE_ROWS - 1; j += 1) {
        if ((i + 1) * cw >= bx && i * cw <= bx + bw && (j + 1) * ch >= by && j * ch <= by + bh) {
          for (const k of [j * PLATE_COLS + i, j * PLATE_COLS + i + 1, (j + 1) * PLATE_COLS + i, (j + 1) * PLATE_COLS + i + 1]) {
            corners.add(k);
          }
        }
      }
    }
  }
  const out = new Set<number>();
  for (const k of corners) {
    const [i, j] = [k % PLATE_COLS, Math.floor(k / PLATE_COLS)];
    for (let di = -1; di <= 1; di += 1) {
      for (let dj = -1; dj <= 1; dj += 1) {
        if (i + di >= 0 && i + di < PLATE_COLS && j + dj >= 0 && j + dj < PLATE_ROWS) {
          out.add((j + dj) * PLATE_COLS + i + di);
        }
      }
    }
  }
  const bytes = new Uint8Array(Math.ceil((PLATE_COLS * PLATE_ROWS) / 8));
  for (const k of out) {
    bytes[k >> 3] = (bytes[k >> 3] ?? 0) | (0x80 >> (k & 7));
  }
  let text = '';
  for (const b of bytes) {
    text += String.fromCharCode(b);
  }
  return btoa(text);
}

const id = (s: string): CharId => s as CharId;
const mem = (file: string, frame: Box, at: Box): Member => ({ file: file as Member['file'], frame, at });
const BODY = { cx: 540, cy: 1300, rx: 200, ry: 600, rot: 0, feet: [540, 1900] as const };

/** A face member of a shot: its head box `at`, its plateau from that box and its hair lock's root, and its group. */
function cast(c: string, at: Box, o: { readonly group?: number; readonly body?: CastRig['body']; readonly band?: number } = {}): CastRig & { char: CharId } {
  const pivot: readonly [number, number] = [at[0] + at[2] / 2, at[1]];
  const motion = {
    blink: { half: mem(`face/lamp/${c}/neutral`, [0, 0, 40, 20], [at[0], at[1], 40, 20]), closed: mem(`face/lamp/${c}/neutral`, [40, 0, 40, 20], [at[0], at[1], 40, 20]) },
    talk: [mem(`talk/lamp/${c}/neutral`, [0, 0, 30, 20], [at[0], at[1], 30, 20])],
    accent: mem(`face/lamp/${c}/neutral`, [80, 0, 60, 20], [at[0], at[1], 60, 20]),
  };
  return {
    char: id(c),
    view: 'face',
    face: {
      rest: 'neutral' as ExprId,
      exprs: {
        ['neutral' as ExprId]: { layer: null, motion },
        ['smile' as ExprId]: { layer: mem(`face/lamp/${c}/smile`, [0, 40, at[2], at[3]], at), motion },
      },
      head: at,
    },
    body: o.body ?? BODY,
    headDepth: 0.5,
    plateau: plateauBits([at, [pivot[0], pivot[1], 0, 0]]),
    plateauCoarse: '',
    band: o.band ?? 60,
    group: o.group ?? 0,
    figure: null,
    hair: [{ member: mem('sheet/lamp', [0, 0, 200, 120], [at[0], at[1] - 60, 200, 120]), pivot }],
  };
}

const rig = (cast: ShotRig['cast']): ShotRig => ({ ...PLATE, frame: 'two', focus: [540, 1024], cast, planes: [], ambient: [], depth: '' });
/** One character. */
const SOLO = rig([cast('ally', [480, 520, 160, 200])]);
/** An OTS: A's ellipse reaches over B's plateau, and the two heads are further apart than a band, so they are two groups. */
const OTS = rig([cast('ally', [300, 500, 160, 200], { group: 0, body: { cx: 540, cy: 1000, rx: 600, ry: 900, rot: 0, feet: [540, 1900] } }), cast('stranger', [700, 500, 160, 200], { group: 1 })]);
/** Two heads within one band: the tool groups them, so both members carry group 0. */
const GROUP = rig([cast('ally', [480, 520, 160, 200], { group: 0 }), cast('stranger', [700, 520, 160, 200], { group: 0 })]);

/** The motions the plan's registration tests name: rest, breathing and sway at their peaks, lean, nod and shake. */
const MOTIONS: ReadonlyArray<{ readonly name: string; readonly motion: WarpMotion }> = [
  { name: 'rest', motion: {} },
  { name: 'breathing', motion: { idle: [{ breath: 1.006, sway: 0, dy: 0, lean: 1 }] } },
  { name: 'sway', motion: { idle: [{ breath: 1, sway: (0.35 * Math.PI) / 180, dy: 0, lean: 1 }] } },
  { name: 'lean_in', motion: { idle: [{ breath: 1, sway: 0, dy: 0, lean: 1.02 }] } },
  { name: 'nod', motion: { head: [{ nod: 6, shake: 0 }] } },
  { name: 'shake', motion: { head: [{ nod: 0, shake: (1.2 * Math.PI) / 180 }] } },
];

/** The plateau points of a rig's member `i`, in plate px. */
function plateauPoints(r: ShotRig, i: number): readonly (readonly [number, number])[] {
  const m = r.cast[i];
  return m === undefined ? [] : [...plateauVertices(m.plateau, PLATE_COLS, PLATE_ROWS)].map((k) => vertexAt(k, PLATE_COLS, PLATE_ROWS, r));
}
/** A face layer's box: the expression layer's `at`. */
function layerBox(r: ShotRig, i: number): Box {
  const layer = r.cast[i]?.face?.exprs['smile' as ExprId]?.layer ?? null;
  if (layer === null) {
    throw new Error(`invariant: member ${i} draws a smile layer`);
  }
  return layer.at;
}
const corners = (b: Box): readonly (readonly [number, number])[] => [
  [b[0], b[1]],
  [b[0] + b[2], b[1]],
  [b[0], b[1] + b[3]],
  [b[0] + b[2], b[1] + b[3]],
];
const dist = (a: readonly [number, number], b: readonly [number, number]): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
/** The displacement `m` gives a point. */
const moved = (m: Affine, p: readonly [number, number]): readonly [number, number] => {
  const [x, y] = apply(m, p[0], p[1]);
  return [x - p[0], y - p[1]];
};

test('warp: breathing scales the figure about its feet inside its field', () => {
  const fields = warpFields(SOLO);
  const breath: WarpMotion = { idle: [{ breath: 1.006, sway: 0, dy: 0, lean: 1 }] };
  // Inside the ellipse and off the plateau: the figure term alone, the vertical scale about the feet (540, 1900).
  expect(figureWeight(BODY, 540, 1500)).toBe(1);
  const [bx, by] = warpOffset(fields, breath, 540, 1500);
  expect(bx).toBeCloseTo(0, 12);
  expect(by).toBeCloseTo(1900 + (1500 - 1900) * 1.006 - 1500, 9);
  // Outside the ellipse, and outside every band: nothing moves.
  expect(figureWeight(BODY, 100, 100)).toBe(0);
  const [nx, ny] = warpOffset(fields, breath, 100, 100);
  expect([nx, ny]).toEqual([0, 0]);
  // On the plateau the same breathing arrives through the group's affine, so the head rides the figure.
  const top = plateauPoints(SOLO, 0).reduce((a, b) => (b[1] < a[1] ? b : a));
  const [tx, ty] = moved(groupAffine(fields, 0, breath), top);
  expect(tx).toBeCloseTo(0, 12);
  expect(ty).toBeCloseTo(1900 + (top[1] - 1900) * 1.006 - top[1], 9);
  // The field's edge is a cosine falloff over the outer 15 % of the radii, not a step.
  const edge = figureWeight(BODY, 540, 1300 + 600 * 0.925);
  expect(edge).toBeGreaterThan(0);
  expect(edge).toBeLessThan(1);
  expect(edge).toBeCloseTo(0.5, 12);
});

test('warp: the head plateau takes the whole figure motion wherever it sits in the ellipse', () => {
  const fields = warpFields(OTS);
  const [a, b] = [0, 1];
  const pts = plateauPoints(OTS, b);
  expect(pts.length).toBeGreaterThan(0);
  // A's ellipse covers B's plateau (an OTS), and B's plateau is a group of its own.
  const over = (p: readonly [number, number]): number => figureWeight(OTS.cast[a]?.body ?? BODY, p[0], p[1]);
  for (const p of pts) {
    expect(over(p)).toBeGreaterThan(0);
  }
  expect(pts.some((p) => over(p) === 1)).toBe(true);
  // A breathes, B is at rest: nothing on B's plateau moves (the figure term is scaled by 1 - sum omega there).
  const aBreathes: WarpMotion = { idle: [{ breath: 1.006, sway: 0, dy: 0, lean: 1 }] };
  for (const p of pts) {
    expect(warpOffset(fields, aBreathes, p[0], p[1])).toEqual([0, 0]);
  }
  // B breathes: every plateau vertex takes B's group affine exactly, whatever A's ellipse does there.
  const bBreathes: WarpMotion = { idle: [REST_IDLE, { breath: 1.006, sway: 0, dy: 0, lean: 1 }] };
  const affine = groupAffine(fields, 1, bBreathes);
  for (const p of pts) {
    const [dx, dy] = warpOffset(fields, bBreathes, p[0], p[1]);
    const [mx, my] = moved(affine, p);
    expect(dx).toBeCloseTo(mx, 9);
    expect(dy).toBeCloseTo(my, 9);
  }
  // And a vertex off both plateaus, inside A's ellipse only, takes A's figure motion.
  expect(warpOffset(fields, aBreathes, 540, 1500)[1]).toBeCloseTo(1900 + (1500 - 1900) * 1.006 - 1500, 12);
});

test("warp: a riding layer's corners match the warped plate within 0.25 source px", () => {
  for (const [name, r] of [
    ['one character', SOLO],
    ["A's ellipse over B's plateau", OTS],
    ['a head group', GROUP],
  ] as const) {
    const fields: WarpFields = warpFields(r);
    for (const { name: motion, motion: m } of MOTIONS) {
      const offsets = latticeOffsets(fields, m);
      r.cast.forEach((_, i) => {
        // The group a member belongs to: its index among the rig's groups, by number.
        const g = fields.groups.findIndex((x) => x.members.includes(i));
        const affine = groupAffine(fields, g, m);
        for (const c of corners(layerBox(r, i))) {
          const [mx, my] = moved(affine, c);
          const [wx, wy] = meshOffset(offsets, r, PLATE_COLS, PLATE_ROWS, c[0], c[1]);
          expect(dist([mx, my], [wx, wy]), `${name} / ${motion} / member ${i} at ${c.join(',')}`).toBeLessThan(0.25);
        }
      });
    }
  }
});

test("warp: every plateau vertex moves by its group's affine", () => {
  for (const [name, r] of [
    ['one character', SOLO],
    ['an OTS', OTS],
    ['a head group', GROUP],
  ] as const) {
    const fields = warpFields(r);
    for (const { name: motion, motion: m } of MOTIONS) {
      fields.groups.forEach((group, g) => {
        const affine = groupAffine(fields, g, m);
        for (const p of group.points) {
          const [dx, dy] = warpOffset(fields, m, p[0], p[1]);
          const [mx, my] = moved(affine, p);
          expect(Math.hypot(dx - mx, dy - my), `${name} / ${motion} / group ${g} at ${p.join(',')}`).toBeLessThan(1e-6);
        }
      });
    }
  }
});

test('warp: two heads within one band move as one group', () => {
  const fields = warpFields(GROUP);
  // Both members are group 0, so their plateau vertices share one affine: the mean of the two figure affines.
  const motion: WarpMotion = { idle: [{ breath: 1.006, sway: 0, dy: 0, lean: 1 }, { breath: 1, sway: 0, dy: 0, lean: 1 }] };
  const affine = groupAffine(fields, 0, motion);
  expect(fields.groups).toHaveLength(1);
  expect(fields.groups[0]?.members).toEqual([0, 1]);
  // The mean of 1.006 and 1: neither member's own figure affine is what moves the plate under it.
  const [ax, ay] = apply(affine, 540, 520);
  expect(ay).toBeCloseTo(1900 + (520 - 1900) * 1.003, 9);
  expect(ax).toBeCloseTo(540, 9);
  for (const i of [0, 1]) {
    for (const p of plateauPoints(GROUP, i)) {
      const [dx, dy] = warpOffset(fields, motion, p[0], p[1]);
      const [mx, my] = moved(affine, p);
      expect(Math.hypot(dx - mx, dy - my)).toBeLessThan(1e-6);
    }
  }
  // A member of another group keeps its own.
  const apart = warpFields(OTS);
  expect(apart.groups).toHaveLength(2);
  expect(isIdentity(groupAffine(apart, 1, { idle: [{ breath: 1.006, sway: 0, dy: 0, lean: 1 }] }))).toBe(true);
});

test('warp: every motion ends at the identity', () => {
  for (const r of [SOLO, OTS, GROUP]) {
    const fields = warpFields(r);
    // The rest motion, and each motion written at its rest value, move nothing at all.
    const atRest: WarpMotion = { idle: r.cast.map(() => REST_IDLE), head: r.cast.map(() => REST_HEAD) };
    for (const m of [{}, atRest]) {
      const offsets = latticeOffsets(fields, m);
      for (let k = 0; k < offsets.length; k += 1) {
        expect(Math.abs(offsets[k] ?? 0)).toBeLessThan(1e-9);
      }
      fields.groups.forEach((_, g) => {
        expect(isIdentity(groupAffine(fields, g, m), 1e-9)).toBe(true);
      });
    }
    // The identity is the affine every motion returns to.
    expect(isIdentity(IDENTITY)).toBe(true);
  }
});
