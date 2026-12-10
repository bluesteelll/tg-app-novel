// The shot view (docs/plans/shots §5.1-5.2, lane SH4): rest framing, zoom range, the face plan and a stage's slots.
import { expect, test, vi } from 'vitest';

import { imageIds } from '../app/stage-route.ts';
import { cover } from '../geom/cover.ts';
import type { Size } from '../geom/cover.ts';
import type { AssetManifest } from '../story/catalog.ts';
import type { Box, CastRig, Member, MotionSet, ShotRig } from '../story/shots.ts';
import type { AssetId, BgId, ChapterId, CharId, ExprId } from '../story/staging.ts';
import type { SceneSnapshot } from './executor.ts';
import { backdropPlacement } from './layout.ts';
import { camFraming, chapterAmbient, chapterRigs, driveWorld, faceLayers, overscan, restFraming, shotSlots, slack, zoomRange } from './shot-view.ts';
import type { StageXform } from './shot-view.ts';

// Fixture rigs as the manifest decoder types them; the brands are earned by the decoder in production.
const id = (s: string): AssetId => s as AssetId;
const mem = (file: string, frame: Box, at: Box): Member => ({ file: id(file), frame, at });
const motion = (shot: string, c: string, x: string, talk: number): MotionSet => {
  const f = `face/${shot}/${c}/${x}`;
  return {
    blink: { half: mem(f, [0, 0, 40, 20], [500, 600, 40, 20]), closed: mem(f, [40, 0, 40, 20], [500, 600, 40, 20]) },
    talk: Array.from({ length: talk }, (_, i) => mem(`talk/${shot}/${c}/${x}`, [i * 30, 0, 30, 20], [520, 680, 30, 20])),
    accent: mem(f, [80, 0, 60, 20], [490, 560, 60, 20]),
  };
};
/** A face member of `shot`: rest `neutral` (talk), `smile` (a layer, talk), `worried` (a layer, no talk). */
function faceMember(shot: string, c: string, at: Box, figure = false): CastRig & { char: CharId } {
  const layer = (x: string): Member => mem(`face/${shot}/${c}/${x}`, [0, 40, at[2], at[3]], at);
  return {
    char: c as CharId,
    view: 'face',
    face: {
      rest: 'neutral' as ExprId,
      exprs: {
        ['neutral' as ExprId]: { layer: null, motion: motion(shot, c, 'neutral', 2) },
        ['smile' as ExprId]: { layer: layer('smile'), motion: motion(shot, c, 'smile', 1) },
        ['worried' as ExprId]: { layer: layer('worried'), motion: motion(shot, c, 'worried', 0) },
      },
      head: at,
    },
    body: { cx: 540, cy: 1300, rx: 200, ry: 600, rot: 0, feet: [540, 1900] },
    headDepth: 0.5,
    plateau: '',
    plateauCoarse: '',
    band: 40,
    group: 0,
    figure: figure ? mem(`sheet/${shot}`, [0, 200, 400, 1400], [340, 500, 400, 1400]) : null,
    hair: [{ member: mem(`sheet/${shot}`, [0, 0, 200, 120], [at[0], at[1] - 60, 200, 120]), pivot: [at[0] + 100, at[1]] }],
  };
}
function rig(frame: ShotRig['frame'], cast: ShotRig['cast'] = [], focus: readonly [number, number] = [540, 1024]): ShotRig {
  return { w: 1080, h: 2048, frame, focus, cast, planes: [], ambient: [], depth: '' };
}
const CU = rig('close', [faceMember('cu', 'ally', [480, 520, 160, 200])]);
const TWO = rig('two', [faceMember('two', 'ally', [200, 520, 160, 200]), faceMember('two', 'stranger', [700, 500, 160, 200])]);
const stageOn = (bg: string, chars: Array<[string, string]> = []): SceneSnapshot => ({
  bg: bg as BgId,
  cg: null,
  chars: chars.map(([char, expr]) => ({ char: char as CharId, expr: expr as ExprId, at: 'center' })),
  props: [],
});
const faces = (...xs: Array<[string, string]>): ReadonlyMap<CharId, ExprId> => new Map(xs.map(([c, x]) => [c as CharId, x as ExprId]));

/** §5.4's table: the stage in CSS px and its render resolution, min(DPR, 2). */
const TABLE: ReadonlyArray<{ stage: Size; r: number; half: boolean }> = [
  { stage: { w: 390, h: 844 }, r: 2, half: false },
  { stage: { w: 412, h: 915 }, r: 2, half: false },
  { stage: { w: 360, h: 800 }, r: 1, half: true },
  { stage: { w: 405, h: 720 }, r: 1, half: false },
  { stage: { w: 787, h: 1400 }, r: 1.5, half: false },
];

test("shot-view: a room's rest framing equals cover()", () => {
  const room = rig('room', [], [100, 300]);
  for (const { stage, r, half } of TABLE) {
    const c = backdropPlacement(stage);
    // Centred whatever the focus: a room's frame is exactly the hotspot and props mapping.
    expect(restFraming(room, stage, r, half), `${stage.w} x ${stage.h}`).toEqual({ x: c.offsetX, y: c.offsetY, k: c.scale });
    expect(overscan(room, stage, r, half)).toBe(1);
  }
});

test('shot-view: a 1080 plate covers the 9:16 stage by width', () => {
  const stage = { w: 405, h: 720 };
  const x = restFraming(CU, stage, 1, false);
  // 405 / 1080 = 0.375 > 720 / 2048 = 0.352: the width decides, times the overscan.
  expect(x.k).toBeCloseTo((405 / 1080) * 1.03, 12);
  expect(1080 * x.k).toBeGreaterThan(stage.w);
  expect(2048 * x.k).toBeGreaterThan(stage.h);
  // The plate covers the stage on both axes: no edge shows.
  expect(x.x).toBeLessThanOrEqual(0);
  expect(x.y).toBeLessThanOrEqual(0);
  expect(x.x + 1080 * x.k).toBeGreaterThanOrEqual(stage.w);
  expect(x.y + 2048 * x.k).toBeGreaterThanOrEqual(stage.h);
});

test("shot-view: a shot's overscan is 1.03 and never above 1 / k_dev", () => {
  const kDev = (stage: Size, r: number, half: boolean): number => cover(stage, { w: 1080, h: 2048 }).scale * r * (half ? 2 : 1);
  // Every phone of the table zooms 1.03; the desktop stage at DPR 1.5 would need a zoom-out (1 / k_dev = 0.915): 1.
  expect(TABLE.map(({ stage, r, half }) => overscan(CU, stage, r, half))).toEqual([1.03, 1.03, 1.03, 1.03, 1]);
  // Between 1 and 1.03 the plate's own px decide: 529 x 1004 at r 2 gives k_dev 0.980.
  const near = { w: 529, h: 1004 };
  expect(overscan(CU, near, 2, false)).toBeCloseTo(1 / kDev(near, 2, false), 12);
  expect(overscan(CU, near, 2, false)).toBeLessThan(1.03);
  for (const { stage, r, half } of [...TABLE, { stage: near, r: 2, half: false }]) {
    expect(overscan(CU, stage, r, half)).toBeLessThanOrEqual(Math.max(1, 1 / kDev(stage, r, half)) + 1e-12);
  }
});

test('shot-view: the zoom range never falls below the overscan', () => {
  // 787 x 1400 at DPR 1.5: k_dev 1.093, so no push (round 1's 0.915 would show the stage edge).
  expect(zoomRange(CU, { w: 787, h: 1400 }, 1.5, false)).toEqual({ min: 1, max: 1 });
  expect(zoomRange(CU, { w: 390, h: 844 }, 2, false).max).toBeCloseTo(1 / ((844 / 2048) * 2), 12);
  expect(zoomRange(CU, { w: 405, h: 720 }, 1, false)).toEqual({ min: 1.03, max: 1.3 });
  for (const { stage, r, half } of TABLE) {
    const z = zoomRange(CU, stage, r, half);
    expect(z.min).toBe(overscan(CU, stage, r, half));
    expect(z.max).toBeGreaterThanOrEqual(z.min);
  }
});

test('shot-view: a face member sits at its plate box', () => {
  const [layer] = faceLayers(CU, faces(['ally', 'smile']));
  expect(layer).toEqual({ char: 'ally', expr: 'smile', kind: 'layer', file: 'face/cu/ally/smile', frame: [0, 40, 160, 200], at: [480, 520, 160, 200] });
  // On the stage it is the plate box under the shot's framing (stage = plate × k + (x, y)), the numbers by hand:
  // cover() of 390 x 844 is 844 / 2048 = 0.412109375 (the height decides); k_dev 0.82421875 < 1 / 1.03, so the overscan
  // is 1.03 and k = 0.42447265625; the plate, 458.43046875 x 869.32, centres at (-34.215234375, -12.66), where the
  // focus (540, 1024) already sits at the stage's centre (195, 422), so the crop does not move.
  const x = restFraming(CU, { w: 390, h: 844 }, 2, false);
  const [px, py, pw, ph] = layer?.at ?? [0, 0, 0, 0];
  const box = { x: x.x + px * x.k, y: x.y + py * x.k, w: pw * x.k, h: ph * x.k };
  const want = { x: 169.531640625, y: 208.06578125, w: 67.915625, h: 84.89453125 };
  for (const k of ['x', 'y', 'w', 'h'] as const) {
    expect(box[k], k).toBeCloseTo(want[k], 9);
  }
});

test("shot-view: a shot's rest framing moves toward its focus inside the slack", () => {
  const stage = { w: 390, h: 844 };
  const centred = restFraming(CU, stage, 2, false);
  const { sx, sy } = slack(CU, stage, centred);
  expect(sx).toBeGreaterThan(0);
  expect(sy).toBeGreaterThan(0);
  // A centred focus keeps the crop centred.
  expect(centred.x).toBeCloseTo(-sx, 9);
  expect(centred.y).toBeCloseTo(-sy, 9);
  // A focus near the left edge moves the crop right, up to the plate's left edge, never past it.
  const left = restFraming(rig('close', [], [60, 1024]), stage, 2, false);
  expect(left.x).toBeCloseTo(0, 9);
  expect(left.k).toBe(centred.k);
  // A focus inside the slack lands on the stage's centre.
  const near = restFraming(rig('close', [], [560, 1000]), stage, 2, false);
  expect(near.x + 560 * near.k).toBeCloseTo(stage.w / 2, 9);
  expect(near.y + 1000 * near.k).toBeCloseTo(stage.h / 2, 9);
  // A focus near the bottom: the plate's bottom edge stays at the stage's.
  const low = restFraming(rig('close', [], [540, 2040]), stage, 2, false);
  expect(low.y + 2048 * low.k).toBeCloseTo(stage.h, 9);
});

test("shot-view: a face's layers are its expression's own set", () => {
  // RULINGS 273 O2: per face only one expression's members, from its face file and the shot's sheet; the rest: none.
  for (const x of ['smile', 'worried']) {
    const plan = faceLayers(TWO, faces(['ally', x]));
    expect(plan.map((p) => [p.char, p.kind, p.file])).toEqual([
      ['ally', 'layer', `face/two/ally/${x}`],
      ['ally', 'hair', 'sheet/two'],
    ]);
    expect(plan.filter((p) => p.kind === 'layer').map((p) => p.expr)).toEqual([x]);
  }
  expect(faceLayers(TWO, faces())).toEqual([]);
  expect(faceLayers(TWO, faces(['ally', 'neutral'], ['stranger', 'neutral']))).toEqual([]);
  // An expression the rig lacks is drawn at rest; a face of a character outside the cast is no one's.
  expect(faceLayers(TWO, faces(['ally', 'furious'], ['keeper', 'smile']))).toEqual([]);
  // Two faces: each its own set, back to front; a figure plane comes from the sheet, under its member's face.
  const fig = rig('two', [faceMember('fig', 'ally', [200, 520, 160, 200], true), faceMember('fig', 'stranger', [700, 500, 160, 200])]);
  expect(faceLayers(fig, faces(['ally', 'smile'], ['stranger', 'worried'])).map((p) => [p.char, p.kind, p.expr, p.file])).toEqual([
    ['ally', 'figure', null, 'sheet/fig'],
    ['ally', 'layer', 'smile', 'face/fig/ally/smile'],
    ['ally', 'hair', null, 'sheet/fig'],
    ['stranger', 'layer', 'worried', 'face/fig/stranger/worried'],
    ['stranger', 'hair', null, 'sheet/fig'],
  ]);
  expect(faceLayers(fig, faces()).map((p) => p.kind)).toEqual(['figure']);
});

test("shot-view: a shot's slots follow its faces", () => {
  // At rest: the plate and the rest's talk file; no sheet, no face file.
  expect(Object.fromEntries(shotSlots(TWO, stageOn('two')))).toEqual({
    bg: 'bg/two',
    'talk:ally': 'talk/two/ally/neutral',
    'talk:stranger': 'talk/two/stranger/neutral',
  });
  // One face off rest: the sheet and that face's file; its talk follows its expression.
  expect(Object.fromEntries(shotSlots(TWO, stageOn('two', [['ally', 'smile']])))).toEqual({
    bg: 'bg/two',
    sheet: 'sheet/two',
    'face:ally': 'face/two/ally/smile',
    'talk:ally': 'talk/two/ally/smile',
    'talk:stranger': 'talk/two/stranger/neutral',
  });
  // An expression without talk has no talk slot.
  expect(Object.fromEntries(shotSlots(TWO, stageOn('two', [['stranger', 'worried']])))).toEqual({
    bg: 'bg/two',
    sheet: 'sheet/two',
    'face:stranger': 'face/two/stranger/worried',
    'talk:ally': 'talk/two/ally/neutral',
  });
  // Cut-outs need the sheet at rest too: a figure plane, or a plane.
  const fig = rig('two', [faceMember('fig', 'ally', [200, 520, 160, 200], true)]);
  expect(shotSlots(fig, stageOn('fig')).get('sheet')).toBe('sheet/fig');
  const planes: ShotRig = { ...rig('wide'), planes: [{ member: mem('sheet/wide', [0, 0, 10, 10], [0, 0, 10, 10]), depth: 0.5, pivot: [5, 5], front: false }] };
  expect(Object.fromEntries(shotSlots(planes, stageOn('wide')))).toEqual({ bg: 'bg/wide', sheet: 'sheet/wide' });
  // An expression the rig lacks: drawn at rest, so no face slot and no sheet.
  expect(shotSlots(TWO, stageOn('two', [['ally', 'furious']])).has('sheet')).toBe(false);
});

test('shot-view: detached hair requires the sheet at rest and survives every face state and back view', () => {
  for (const back of [false, true]) {
    const m = faceMember('cu', 'ally', [480, 520, 160, 200]);
    const shot = rig('close', [{ ...m, ...(back ? { view: 'back' as const, face: null } : {}), detachedHair: true }]);
    for (const expr of ['neutral', 'smile', 'unknown']) {
      expect(shotSlots(shot, stageOn('cu', [['ally', expr]])).get('sheet')).toBe('sheet/cu');
      expect(faceLayers(shot, faces(['ally', expr])).filter(p => p.kind === 'hair')).toHaveLength(1);
    }
  }
});

test('shot-view: a chapter whose shots have no cast has no rigs', () => {
  const B64 = (bytes: number): string => 'A'.repeat(Math.ceil(bytes / 3) * 4);
  const raw = (cast: ShotRig['cast']): unknown => ({
    shot: { ...rig('wide'), depth: B64(13 * 24), cast: cast.map((m) => ({ ...m, plateau: B64(Math.ceil((25 * 47) / 8)), plateauCoarse: B64(Math.ceil((13 * 24) / 8)) })) },
  });
  const manifest = (shots: unknown): AssetManifest => ({ chapterId: 'ch1' as ChapterId, assets: {}, ...(shots === undefined ? {} : { shots }) });
  // ch1-ch3's case: rigs without a cast, so the chapter plays on sprites; and a manifest without shots.
  expect(chapterRigs(manifest(raw([])))).toBe(null);
  expect(chapterRigs(manifest(undefined))).toBe(null);
  // A cast shot makes a shot chapter, memoised per manifest object.
  const m = manifest(raw([faceMember('shot', 'ally', [480, 520, 160, 200])]));
  const rigs = chapterRigs(m);
  expect([...(rigs?.keys() ?? [])]).toEqual(['shot']);
  expect(chapterRigs(m)).toBe(rigs);
  const cut = [{ kind: 'bg', bg: 'shot' as BgId, t: 'cut', ms: 0 }] as const;
  const detached = manifest(raw([{ ...faceMember('shot', 'ally', [480, 520, 160, 200]), detachedHair: true }]));
  expect(imageIds(cut, { stage: stageOn('shot'), manifest: detached })).toEqual(['bg/shot', 'sheet/shot']);
  expect(imageIds(cut, { stage: stageOn('shot'), manifest: m })).toEqual(['bg/shot']);
  // Shots that do not decode: logged once, then legacy.
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const bad = manifest({ shot: { w: 1080 } });
  expect(chapterRigs(bad)).toBe(null);
  expect(chapterRigs(bad)).toBe(null);
  expect(errors).toHaveBeenCalledTimes(1);
  errors.mockRestore();
});

test("shot-view: a chapter's ambient rigs are read without its cast", () => {
  const B64 = (bytes: number): string => 'A'.repeat(Math.ceil(bytes / 3) * 4);
  const flicker = { kind: 'flicker', member: mem('sheet/lamp', [0, 0, 100, 100], [600, 900, 300, 300]), amp: 0.5, hz: 2, z: 'back' };
  const raw = (cast: ShotRig['cast'], ambient: readonly unknown[]): unknown => ({
    lamp: {
      ...rig('wide', cast),
      depth: B64(13 * 24),
      ambient,
      cast: cast.map((m) => ({ ...m, plateau: B64(Math.ceil((25 * 47) / 8)), plateauCoarse: B64(Math.ceil((13 * 24) / 8)) })),
    },
  });
  const manifest = (shots: unknown): AssetManifest => ({ chapterId: 'ch1' as ChapterId, assets: {}, ...(shots === undefined ? {} : { shots }) });
  // ch3's case: every shot is cast-less, so the chapter is legacy for `chapterRigs` and still has its ambient.
  const m = manifest(raw([], [flicker]));
  expect(chapterRigs(m)).toBe(null);
  expect([...chapterAmbient(m).keys()]).toEqual(['lamp']);
  expect(chapterAmbient(m).get('lamp' as BgId)).toEqual([flicker]);
  // A bg whose own list is empty is not named, and a manifest without shots names nothing.
  expect(chapterAmbient(manifest(raw([], []))).size).toBe(0);
  expect(chapterAmbient(manifest(undefined)).size).toBe(0);
  // A cast chapter answers from the decode `chapterRigs` memoises.
  const casted = manifest(raw([faceMember('lamp', 'ally', [480, 520, 160, 200])], [flicker]));
  expect([...chapterAmbient(casted).keys()]).toEqual(['lamp']);
  // Shots that do not decode: `chapterRigs` logs them once and the ambient is empty.
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const bad = manifest({ lamp: { w: 1080 } });
  expect(chapterAmbient(bad).size).toBe(0);
  expect(chapterRigs(bad)).toBe(null);
  expect(errors).toHaveBeenCalledTimes(1);
  errors.mockRestore();
});

// The camera's framings (§5.4, lane SH6 S20): a push inside the zoom range, a pan inside the slack, both inside the plate.

/** Device px per source px of a framing (x 2 on the half tier, whose texture has half the px). */
const devPerSrc = (f: StageXform, r: number, half: boolean): number => f.k * r * (half ? 2 : 1);
/** The plate at `f` covers the stage on both axes: no edge shows. */
function expectInside(f: StageXform, stage: Size, at: string): void {
  expect(f.x, at).toBeLessThanOrEqual(1e-9);
  expect(f.y, at).toBeLessThanOrEqual(1e-9);
  expect(f.x + 1080 * f.k, at).toBeGreaterThanOrEqual(stage.w - 1e-9);
  expect(f.y + 2048 * f.k, at).toBeGreaterThanOrEqual(stage.h - 1e-9);
}

test('shot-view: a push never exceeds one device px per source px', () => {
  // The zoom is clamp(z / 100, zoomRange) over cover(), and the range ends at 1 / k_dev: a push never draws a source px
  // over more than one device px (the desktop row, already past it at rest, holds z0: no push).
  for (const { stage, r, half } of TABLE) {
    const rest = restFraming(CU, stage, r, half);
    for (const z of [105, 110, 120, 130]) {
      for (const to of ['ally', 'center'] as const) {
        const at = `${stage.w} x ${stage.h} at ${r}, ${to} ${z}`;
        const f = camFraming(CU, stage, r, half, { kind: 'push', to: to === 'ally' ? (to as CharId) : to, z });
        expect(devPerSrc(f, r, half), at).toBeLessThanOrEqual(Math.max(1, devPerSrc(rest, r, half)) + 1e-12);
        expect(f.k, at).toBeGreaterThanOrEqual(rest.k);
        expectInside(f, stage, at);
      }
    }
  }
  // The iPhone at r 2: 120 % is inside its range (to 1.21); 130 % stops at one device px per source px.
  const phone = { w: 390, h: 844 };
  const ally = (z: number) => ({ kind: 'push', to: 'ally' as CharId, z }) as const;
  expect(camFraming(CU, phone, 2, false, ally(120)).k).toBeCloseTo((844 / 2048) * 1.2, 12);
  expect(devPerSrc(camFraming(CU, phone, 2, false, ally(130)), 2, false)).toBeCloseTo(1, 12);
  // Telegram Desktop 405 x 720 at DPR 1: the whole 1.30.
  expect(camFraming(CU, { w: 405, h: 720 }, 1, false, ally(130)).k).toBeCloseTo((405 / 1080) * 1.3, 12);
  // The push centres its member's head (CU: x 560, y 620) where the plate lets it: across, yes; down, the plate's top
  // edge stops it.
  const f = camFraming(CU, phone, 2, false, ally(110));
  expect(f.x + 560 * f.k).toBeCloseTo(195, 9);
  expect(f.y).toBe(0);
});

test('shot-view: a pan stays inside the plate', () => {
  const pan = (to: string) => ({ kind: 'pan', to: to === 'left' || to === 'right' ? to : (to as CharId) }) as const;
  for (const { stage, r, half } of TABLE) {
    const rest = restFraming(TWO, stage, r, half);
    const edge = stage.w - 1080 * rest.k;
    for (const to of ['left', 'right', 'ally', 'stranger']) {
      const at = `${stage.w} x ${stage.h} at ${r}, ${to}`;
      const f = camFraming(TWO, stage, r, half, pan(to));
      // z0 and the height kept; x across the slack only.
      expect([f.k, f.y], at).toEqual([rest.k, rest.y]);
      expect(f.x, at).toBeLessThanOrEqual(0);
      expect(f.x, at).toBeGreaterThanOrEqual(edge - 1e-9);
      expectInside(f, stage, at);
    }
    // Left and right are the slack's edges.
    expect(camFraming(TWO, stage, r, half, pan('left')).x).toBe(0);
    expect(camFraming(TWO, stage, r, half, pan('right')).x).toBeCloseTo(edge, 12);
  }
  // On the iPhone the two-shot's heads (x 280, 780) lie past the slack: each pan stops at an edge; the close-up's
  // (x 560) is inside it, so its pan centres it.
  const phone = { w: 390, h: 844 };
  const two = restFraming(TWO, phone, 2, false);
  expect(camFraming(TWO, phone, 2, false, pan('ally')).x).toBe(0);
  expect(camFraming(TWO, phone, 2, false, pan('stranger')).x).toBeCloseTo(390 - 1080 * two.k, 12);
  const cu = camFraming(CU, phone, 2, false, pan('ally'));
  expect(cu.x + 560 * cu.k).toBeCloseTo(195, 9);
  expect(cu.x).toBeLessThan(restFraming(CU, phone, 2, false).x);
  // A member not in the cast holds rest; a room holds cover() (I-6).
  expect(camFraming(TWO, phone, 2, false, pan('nobody'))).toEqual(two);
  const room = rig('room');
  expect(camFraming(room, phone, 2, false, pan('left'))).toEqual(restFraming(room, phone, 2, false));
  expect(camFraming(room, phone, 2, false, { kind: 'push', to: 'center', z: 130 })).toEqual(restFraming(room, phone, 2, false));
});

test('shot-view: a push with no zoom range pans to its target inside the slack', () => {
  // 500 x 1100 at r 2: cover by height (0.537), k_dev 1.074, so z0 = 1 and the range is empty. The push holds z0 and
  // moves the stranger's head (x 780) toward the centre until the plate's right edge meets the stage's.
  const stage = { w: 500, h: 1100 };
  expect(zoomRange(TWO, stage, 2, false)).toEqual({ min: 1, max: 1 });
  const rest = restFraming(TWO, stage, 2, false);
  const f = camFraming(TWO, stage, 2, false, { kind: 'push', to: 'stranger' as CharId, z: 120 });
  expect(f.k).toBe(rest.k);
  expect(f.x).toBeCloseTo(500 - 1080 * rest.k, 12);
  expect(f.x).toBeLessThan(rest.x - 1);
  expect(f.y).toBeCloseTo(rest.y, 12);
  expectInside(f, stage, '500 x 1100');
  // The desktop row (787 x 1400 at 1.5) has no slack across: the push moves it down only, to the plate's top edge.
  const desk = { w: 787, h: 1400 };
  const d0 = restFraming(TWO, desk, 1.5, false);
  const d = camFraming(TWO, desk, 1.5, false, { kind: 'push', to: 'stranger' as CharId, z: 120 });
  expect(d.k).toBe(d0.k);
  expect(d.x).toBeCloseTo(d0.x, 9);
  expect(d.y).toBe(0);
  expect(d0.y).toBeLessThan(-1);
  expectInside(d, desk, '787 x 1400');
});

// The drive's world part (05a §5.4, lane SH8 C2): the g0 share of c(t), never past the slack of the framing it is
// drawn at, so the far content never uncovers an edge.
test('shot-view: the world part of the drive stays inside the slack', () => {
  const c: readonly [number, number] = [8, 5];
  for (const { stage, r, half } of TABLE) {
    for (const x of [restFraming(CU, stage, r, half), camFraming(CU, stage, r, half, { kind: 'pan', to: 'left' })]) {
      const { sx, sy } = slack(CU, stage, x);
      const at = `${stage.w} x ${stage.h} at ${r}`;
      for (const g0 of [0.4, 0]) {
        for (const sign of [1, -1]) {
          const w = driveWorld(CU, stage, x, [sign * c[0], sign * c[1]], g0);
          expect(Math.abs(w.x), at).toBeLessThanOrEqual(sx + 1e-9);
          expect(Math.abs(w.y), at).toBeLessThanOrEqual(sy + 1e-9);
          // Inside the slack it is exactly the g0 share of c(t).
          expect(w.x, at).toBeCloseTo(Math.min(sx, Math.max(-sx, g0 * sign * c[0])), 12);
          expect(w.y, at).toBeCloseTo(Math.min(sy, Math.max(-sy, g0 * sign * c[1])), 12);
        }
      }
    }
  }
  // A room's framing is cover() exactly: the axis the cover decides has no slack, so nothing moves on it.
  const room = rig('room');
  const stage = { w: 390, h: 844 };
  const rest = restFraming(room, stage, 2, false);
  const { sx, sy } = slack(room, stage, rest);
  expect(Math.min(sx, sy)).toBe(0);
  const w = driveWorld(room, stage, rest, c, 0.4);
  expect(Math.min(Math.abs(w.x), Math.abs(w.y))).toBe(0);
  expect(Math.max(Math.abs(w.x), Math.abs(w.y))).toBeCloseTo(Math.min(Math.max(sx, sy), 3.2), 12);
});
