// MEMORY-PLAN M1's placement e2e (section 11 commit 6) is gone with the sprite era: lane SH11 restaged ch1 into shots,
// so no chapter has a `char/*` sprite and a sample reads a cast member's face state from the build under test (its rig
// and the file the state was packed into, read here in Node), at the plate point the shot's rest framing
// (scene/shot-view.ts) puts it. Every sample is first checked against the sample rule (critique_r3 open question 2;
// M3c reuses it on the half tier): a uniform neighbourhood of >= 4 CSS px in both rasters, >= 4 CSS px inside the stage,
// the canvas on top. Then the pixel is read with the shared stagePixel.
// MEMORY-PLAN M2 (section 11): a context loss nothing restores reaches the D13 rebuild, and the stage it draws again
// is the one before the loss, with no image fetched again; a revive whose decode fails ends that record, and the stage
// takes the visual again with one GET of its file; no decoded bitmap stays open once its texture is uploaded.
// MEMORY-PLAN M3c (section 11, 4.C): a LOW phone whose largest stage passes halfFits loads the half files and lays them
// out as the full ones; an AVERAGE phone and a LOW tablet load the full files; a resize past the bound demotes later
// loads to the full tier. M3s: a LOW phone that owns a paid chapter loads its gated images' half files, which the
// server answers only after the entitlement check.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Page } from '@playwright/test';

import sharp from 'sharp';

import { decodeAssetManifest } from '../scripts/assets/manifest.ts';
import { t } from '../src/i18n/index.ts';
import { halfFits, renderResolution, stageBound, tierFor } from '../src/scene/layout.ts';
import { restFraming } from '../src/scene/shot-view.ts';
import type { AssetManifest, ImageEntry } from '../src/story/catalog.ts';
import { decodeShotRigs } from '../src/story/shots.ts';
import type { Box, ShotRig } from '../src/story/shots.ts';
import type { AssetId, BgId, CharId, ExprId } from '../src/story/staging.ts';
import { atRest, catalogTitle, devToken, expect, grantChapter, launch, plantPending, reachLine, requests, stagePixel, test, type E2eWindow } from './helpers.ts';

const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIR = path.resolve(E2E_DIR, '..');
const LINE_MS = 30_000;

/** story/ch1/main.ink `arrival`: `# scene: street_wide`, the entry shot SH11 declares (story/shots.json). */
const WIDE = 'street_wide' as BgId;
const PLATE = 'bg/street_wide' as AssetId; // the wide's plate
const SHEET = 'sheet/street_wide' as AssetId; // its packed members
/** The ally's smile on `street_ally_cu` (a013): in no window of the first line, so first asked after it. */
const SMILE = 'face/street_ally_cu/ally/smile' as AssetId;
const ALLY = 'ally' as CharId;
const FIRST_LINE = 'ch1.arrival.a001';
/** The line the ally smiles on `street_ally_cu` at: in no window of the first line, so first fetched there. */
const SMILE_LINE = 'ch1.arrival.a013';
/** The stranger, as ch1's `street_wide` casts him: a free chapter, so his files there are public. */
const STRANGER_CHAR = 'stranger' as CharId;
/** story/ch2/main.ink `archive_cabinet`: `# scene: archive`, the shot that casts the stranger (paid-only, so gated). */
const ARCHIVE = 'bg/archive' as AssetId;
/** The archive shot's packed members: the file only a cast shot has, so ch2's shot is what the entitlement gates. */
const ARCHIVE_SHEET = 'sheet/archive' as AssetId;
const CH2_FIRST_LINE = 'ch2.archive_cabinet.c002';
/**
 * What ch1 carries into ch2 on the trust path (story/common/globals.ink). A copy of purchase.spec.ts's module-private
 * CARRY: helpers.ts is frozen in this lane, so its next holder takes the one value.
 */
const CH2_CARRY = { g_gate_forced: false, g_manor_trust: 2, g_manor_promise: true, g_tide_trust_keeper: 0 } as const;
/** MEMORY-PLAN §11 commit 6: the colour tolerances, per RGB channel. */
const TOLERANCE = 12;
/** The sample rule's neighbourhood (critique_r3 open question 2): a bounded-contrast square in both rasters. */
const MARGIN_CSS = 4;
/** Painted edges can vary across the framing guard. Sample the texels used by the pixel instead. */
const PAINT_RADIUS_CSS = 1;
const CONTRAST = 24;
/** Where in a state's box a sample may sit (fractions of its width and height), in the order they are tried. */
const SAMPLE_AT: readonly (readonly [number, number])[] = [
  [0.5, 0.5],
  [0.5, 0.9],
  [0.5, 0.75],
  [0.5, 0.25],
  [0.5, 0.1],
  [0.25, 0.5],
  [0.75, 0.5],
  [0.25, 0.25],
  [0.75, 0.25],
  [0.25, 0.75],
  [0.75, 0.75],
];
/**
 * A 0.1-step grid over the box, tried after the named points: a rest face is painted inside the head mask, a small part
 * of the head plateau the rig reports (R0, RULING 244 Q5), so the eleven named fractions can all miss it.
 */
const GRID_AT: readonly (readonly [number, number])[] = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].flatMap((ry) =>
  [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].map((rx): readonly [number, number] => [rx, ry]),
);
/** Where a rest face's reference colour is read (fractions of the stage's height, at its centre column), in order. */
const REFERENCE_AT: readonly number[] = [0.9, 0.95, 0.85, 0.12, 0.06];
/** scene/controller.ts CONTEXT_GRACE_MS (2000; not imported: the module loads pixi.js) plus the rebuild's own time. */
const REBUILD_MS = 2_000 + 3_000;
/** The art the stage fetches (the debug hook, chunks and the API are not images). */
const IMAGE_URL = /\.(?:avif|webp)(?:\?|$)/;
/**
 * A Telegram Android client on a LOW device (R1 §6: the class is the user agent's last token). A copy of perf.spec.ts's
 * module-private LOW_UA: helpers.ts is frozen in this lane, so its next holder takes the one string.
 */
const LOW_UA =
  'Mozilla/5.0 (Linux; Android 12; Pixel 3) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 ' +
  'Telegram-Android/11.5.3 (Google Pixel 3; Android 12; SDK 31; LOW)';
/** MEMORY-PLAN 4.C's smallest LOW phone (MR2's table): its screen, and the stage host Telegram leaves under its chrome. */
const LOW_PHONE = { viewport: { width: 360, height: 740 }, screen: { width: 360, height: 800 }, deviceScaleFactor: 2, userAgent: LOW_UA };

/** A decoded colour, per RGB channel. */
type Rgb = readonly [number, number, number];

/**
 * The M2 fields of `__novelDebug` this spec reads. helpers.ts (frozen in this lane) names neither them nor the loss
 * mode; its next holder folds them into DebugStats / NovelDebug. Not a type import of scene/controller.ts: that module
 * loads pixi.js into the node project's check.
 */
type M2Scene = {
  rebuilds: number;
  liveTextures: number;
  pendingLoads: number;
  openBitmaps: number;
  stale: number;
  staleFrames: number;
  reviveFailed: number;
  reviving: boolean;
  visibleReviveMs: number | null;
};
type M2Debug = { stats(): { scene: M2Scene }; forceContextLoss(mode: 'restorable' | 'hard'): void };
type M2Window = Omit<E2eWindow, '__novelDebug'> & { __novelDebug?: M2Debug };

/** A built image file's px, read in Node: its size, the colour at one of its own px and whether that px is opaque. */
type BuiltFile = { readonly w: number; readonly h: number; readonly at: (x: number, y: number) => Rgb; readonly opaque: (x: number, y: number) => boolean };

/** A built file as the build under test wrote it under `client/public` (an asset manifest's url). */
async function builtFile(url: string): Promise<BuiltFile> {
  const { data, info } = await sharp(path.join(CLIENT_DIR, 'public', url)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const index = (x: number, y: number): number => (y * info.width + x) * info.channels;
  return {
    w: info.width,
    h: info.height,
    at: (x, y) => {
      const i = index(x, y);
      return [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
    },
    opaque: (x, y) => data[index(x, y) + 3] === 255,
  };
}

/**
 * The sample rule's texture bound: the whole `radius` square around (x, y) lies inside the file and stays opaque
 * with a low local colour gradient, so interpolation and pixel rounding preserve the witness.
 */
function stablePatch(file: BuiltFile, x: number, y: number, radius: number): boolean {
  if (x - radius < 0 || y - radius < 0 || x + radius >= file.w || y + radius >= file.h) {
    return false;
  }
  const c = file.at(x, y);
  for (let dy = -radius; dy <= radius; dy += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      const q = file.at(x + dx, y + dy);
      if (deviation(q, c) > 18 || !file.opaque(x + dx, y + dy)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * The plate's colour on the sample's row where no head box is: the nearest stable point outside every painted head
 * box, searched outward from the sample in file px. A rest face is painted into the plate (R0; the runtime plans no
 * layer for it, shot-view.ts `faceLayers`), so this is what the stage would show there without that face.
 */
function surroundOf(plate: BuiltFile, fx: number, fy: number, painted: readonly Box[], radius: number, scale: number): Rgb | null {
  const boxes = painted.map(([x, y, w, h]): Box => [Math.floor(x * scale), Math.floor(y * scale), Math.ceil(w * scale), Math.ceil(h * scale)]);
  const clear = (x: number): boolean =>
    !boxes.some(([bx, by, bw, bh]) => x + radius >= bx && x - radius <= bx + bw && fy + radius >= by && fy - radius <= by + bh);
  for (let d = 0; d < plate.w; d += 4) {
    for (const x of [fx - d, fx + d]) {
      if (!clear(x) || !stablePatch(plate, x, fy, radius)) {
        continue;
      }
      return plate.at(x, fy);
    }
  }
  return null;
}

/** One sample of a cast member's drawn face state: the plate point it takes and the colours there. */
type FaceSample = { readonly rig: ShotRig; readonly at: readonly [number, number]; readonly expected: Rgb; readonly bg: Rgb };

/**
 * A cast member's drawn face state in a ch1 shot, read from the build under test: the plate point a sample takes, the
 * decoded paint colour there and the colour the stage shows where that state is not. A face at rest draws no
 * member of its own (scene/shot-view.ts `faceLayers`: a face at rest lists nothing, the plate shows it), so its sample
 * is the plate's own paint in the head box - required to differ from the plate around the head (`surroundOf`), so a
 * plate that paints no rest face fails the sampler - and its reference a plate point of another colour; any other
 * expression reads its own layer and takes the plate under it. The sample rule comes first (critique_r3 open question 2): the
 * point is inside the stage by MARGIN_CSS, is not covered by a member that can be drawn over it (an expression layer,
 * a hair lock, a figure, a plane, an ambient member or a motion member), and its neighbourhood in both the state's file
 * and the plate is stable and opaque at the sample footprint, so neither a label nor an edge is ever read as a fill.
 * `fixture shape absent` when the built manifest has no such member, state or file.
 */
async function faceSample(page: Page, shot: BgId, char: CharId, expr: ExprId | null, half: boolean): Promise<FaceSample> {
  const rigs = decodeShotRigs(ch1Manifest().shots);
  const rig = rigs.ok ? rigs.value.get(shot) : undefined;
  const member = rig?.cast.find((c) => c.char === char);
  const face = member?.face ?? null;
  if (rig === undefined || member === undefined || face === null) {
    throw new Error(`fixture shape absent: ch1's manifest has no face member ${char} in ${shot}`);
  }
  const layer = expr === null || expr === face.rest ? null : (face.exprs[expr]?.layer ?? null);
  if (expr !== null && expr !== face.rest && layer === null) {
    throw new Error(`fixture shape absent: ${char} in ${shot} draws no ${expr} face layer`);
  }
  const state: Box = layer === null ? face.head : layer.at;
  /** Every member that can be drawn over a plate point, and the head boxes the plate paints a rest face in. */
  const drawn: Box[] = [];
  const painted: Box[] = [];
  for (const c of rig.cast) {
    if (c.figure !== null) {
      drawn.push(c.figure.at);
    }
    for (const h of c.hair) {
      drawn.push(h.member.at);
    }
    if (c.face === null) {
      continue;
    }
    painted.push(c.face.head);
    const current = c.face.exprs[c.char === char && expr !== null ? expr : c.face.rest];
    if (current === undefined) {
      continue;
    }
    if (current.layer !== null) {
      drawn.push(current.layer.at);
    }
    const m = current.motion;
    drawn.push(m.accent.at, m.blink.half.at, m.blink.closed.at, ...m.talk.map((t) => t.at));
    if (m.joint !== undefined) {
      drawn.push(m.joint.half.at, m.joint.closed.at);
    }
  }
  for (const p of rig.planes) {
    drawn.push(p.member.at);
  }
  for (const a of rig.ambient) {
    if (a.kind === 'flicker') {
      drawn.push(a.member.at);
    } else if (a.kind === 'loop') {
      for (const f of a.frames) {
        drawn.push(f.at);
      }
    } else if (a.kind === 'particles') {
      drawn.push(a.rect);
    }
  }
  const within = (b: Box, p: readonly [number, number]): boolean => p[0] >= b[0] && p[0] < b[0] + b[2] && p[1] >= b[1] && p[1] < b[1] + b[3];
  const covered = (p: readonly [number, number], own: Box | null): boolean => drawn.some((b) => b !== own && within(b, p));
  const stage = await stageSize(page);
  const framing = restFraming(rig, stage, 1, half);
  const scale = half ? 0.5 : 1; // the half tier's textures hold half the px
  const radius = Math.max(2, Math.ceil((PAINT_RADIUS_CSS / framing.k) * scale));
  const url = (id: AssetId): string => {
    const e = ch1Image(id);
    const u = half ? e.half?.avif.url : e.avif.url;
    if (u === undefined) {
      throw new Error(`fixture shape absent: ${e.avif.url} has no half file`);
    }
    return u;
  };
  const plate = await builtFile(url(`bg/${shot}` as AssetId));
  const file = layer === null ? plate : await builtFile(url(layer.file));
  const points = [...SAMPLE_AT, ...GRID_AT].map(([rx, ry]): readonly [number, number] =>
    [state[0] + Math.round(state[2] * rx), state[1] + Math.round(state[3] * ry)]);
  // Painted smile patches can be narrow even when their bounding box is wide.
  if (layer !== null) {
    for (let y = state[1] + 4; y < state[1] + state[3] - 4; y += 4) {
      for (let x = state[0] + 4; x < state[0] + state[2] - 4; x += 4) {
        points.push([x, y]);
      }
    }
  }
  for (const p of points) {
    const sx = framing.x + p[0] * framing.k;
    const sy = framing.y + p[1] * framing.k;
    if (covered(p, layer?.at ?? null) || sx < MARGIN_CSS || sy < MARGIN_CSS || sx > stage.w - MARGIN_CSS || sy > stage.h - MARGIN_CSS) {
      continue;
    }
    const fx = layer === null ? Math.floor(p[0] * scale) : Math.round((layer.frame[0] + (p[0] - layer.at[0])) * scale);
    const fy = layer === null ? Math.floor(p[1] * scale) : Math.round((layer.frame[1] + (p[1] - layer.at[1])) * scale);
    const px = Math.floor(p[0] * scale);
    const py = Math.floor(p[1] * scale);
    if (!stablePatch(file, fx, fy, radius) || !stablePatch(plate, px, py, radius)) {
      continue;
    }
    const box = await page.locator('canvas').boundingBox();
    const top = box === null ? null : await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName ?? null, [box.x + sx + 0.5, box.y + sy + 0.5] as const);
    if (top !== 'CANVAS') {
      continue;
    }
    const expected = file.at(fx, fy);
    if (layer !== null) {
      const bg = plate.at(px, py);
      if (deviation(expected, bg) > CONTRAST) {
        return { rig, at: p, expected, bg };
      }
      continue;
    }
    // A rest face is the plate's own paint (R0, RULING 244 Q5): the sample must sit where the plate shows something of
    // this member's head, so its colour differs from the plate's on the same row outside every head box. A plate that
    // paints no rest face has no such point and fails here, instead of two samples of the same band.
    const surround = surroundOf(plate, fx, fy, painted, radius, scale);
    if (surround === null || deviation(expected, surround) <= CONTRAST) {
      continue;
    }
    // Its reference is a plate point the stage shows in another colour.
    for (const ry2 of REFERENCE_AT) {
      const q: readonly [number, number] = [Math.round((stage.w / 2 - framing.x) / framing.k), Math.round((stage.h * ry2 - framing.y) / framing.k)];
      const qx = Math.floor(q[0] * scale);
      const qy = Math.floor(q[1] * scale);
      if (covered(q, null) || painted.some((b) => within(b, q)) || !stablePatch(plate, qx, qy, radius)) {
        continue;
      }
      const reference = plate.at(qx, qy);
      if (deviation(expected, reference) > CONTRAST) {
        return { rig, at: p, expected, bg: reference };
      }
    }
  }
  throw new Error(
    layer === null
      ? `fixture shape absent: the plate of ${shot} paints no rest face for ${char} (RULING 244 Q5)`
      : `no sample point of ${char}'s ${expr} state in ${shot} satisfies the sample rule`,
  );
}

/** A plate point on the stage at the shot's rest framing, in CSS px from the canvas's top left. */
async function stageAt(page: Page, rig: ShotRig, at: readonly [number, number], half: boolean): Promise<[number, number]> {
  const stage = await stageSize(page);
  const f = restFraming(rig, stage, 1, half);
  return [Math.round(f.x + at[0] * f.k), Math.round(f.y + at[1] * f.k)];
}

const deviation = (a: readonly number[], b: readonly number[]): number => Math.max(...[0, 1, 2].map((i) => Math.abs((a[i] ?? 0) - (b[i] ?? 0))));

/** The manor card's Start, then ch1's first line, with the ally on stage and nothing loading or moving. */
async function firstLineAtRest(page: Page): Promise<void> {
  const start = page.locator('[data-story="manor"]').getByRole('button', { name: t('ru', 'stories.start') });
  await expect(start).toBeVisible({ timeout: LINE_MS });
  await start.tap();
  await expect(page.locator(`.dialogue[data-line-id="${FIRST_LINE}"]`)).toBeVisible({ timeout: LINE_MS });
  await atRest(page);
}

/** ch1's free manifest as the build under test wrote it. */
function ch1Manifest(): AssetManifest {
  const file = path.join(CLIENT_DIR, 'src', 'story-gen', 'free', 'ch1.assets.json');
  const manifest = decodeAssetManifest(JSON.parse(readFileSync(file, 'utf8')));
  if (!manifest.ok) {
    throw new Error(`${file} does not decode`);
  }
  return manifest.value;
}

/** An image entry of ch1's free manifest, as the build under test ships it. */
function ch1Image(id: AssetId): ImageEntry {
  const entry = ch1Manifest().assets[id];
  if (entry?.kind !== 'image') {
    throw new Error(`fixture shape absent: ch1's manifest has no image ${id}`);
  }
  return entry;
}

/** The stranger's talk file in ch1's `street_wide`, read from the built manifest and never hard-coded. */
function ch1StrangerTalk(): AssetId {
  const rigs = decodeShotRigs(ch1Manifest().shots);
  const face = rigs.ok ? rigs.value.get(WIDE)?.cast.find((c) => c.char === STRANGER_CHAR)?.face : undefined;
  const talk = face === undefined || face === null ? undefined : face.exprs[face.rest]?.motion.talk[0]?.file;
  if (talk === undefined) {
    throw new Error(`fixture shape absent: ch1's manifest has no stranger talk file in ${WIDE}`);
  }
  return talk;
}

/** ch2's paid manifest as the build under test wrote it for the server (`server/content`, which server-dev serves). */
function ch2Manifest(): AssetManifest {
  const file = path.join(CLIENT_DIR, '..', 'server', 'content', 'chapters', 'ch2', 'assets.json');
  const manifest = decodeAssetManifest(JSON.parse(readFileSync(file, 'utf8')));
  if (!manifest.ok) {
    throw new Error(`${file} does not decode`);
  }
  return manifest.value;
}

/** An image entry of ch2's paid manifest. */
function ch2Image(id: AssetId): ImageEntry {
  const entry = ch2Manifest().assets[id];
  if (entry?.kind !== 'image') {
    throw new Error(`fixture shape absent: ch2's paid manifest has no image ${id}`);
  }
  return entry;
}

/** The scene's M2 stats through the debug hook. */
async function sceneStats(page: Page): Promise<M2Scene> {
  await page.waitForFunction(() => '__novelDebug' in window);
  return page.evaluate(() => {
    const hook = (window as unknown as M2Window).__novelDebug;
    if (hook === undefined) {
      throw new Error('__novelDebug is gone');
    }
    return hook.stats().scene;
  });
}

/** The stage's size in CSS px (the canvas box). */
async function stageSize(page: Page): Promise<{ w: number; h: number }> {
  const box = await page.locator('canvas').boundingBox();
  if (box === null) {
    throw new Error('no canvas');
  }
  return { w: box.width, h: box.height };
}

/** The URL paths of `urls`, in order. */
const paths = (urls: readonly string[]): string[] => urls.map((u) => new URL(u).pathname);

/** Both files of every ch1 image that ships a half: what a half-tier session never fetches. */
function fullFilesWithHalf(): string[] {
  return Object.values(ch1Manifest().assets).flatMap((e) => (e.kind === 'image' && e.half !== undefined ? [e.avif.url, e.webp.url] : []));
}

/** URL paths fetched more than once, in first-fetch order. */
function twice(urls: readonly string[]): string[] {
  const seen = new Map<string, number>();
  for (const u of urls) {
    const p = new URL(u).pathname;
    seen.set(p, (seen.get(p) ?? 0) + 1);
  }
  return [...seen].filter(([, n]) => n > 1).map(([p, n]) => `${p} x${n}`);
}

/** `forceContextLoss('hard')`, the loss observed on the canvas itself, and no restore within 1 s (nothing restores it). */
async function hardLoss(page: Page): Promise<string[]> {
  return page.locator('canvas').evaluate(
    (canvas) =>
      new Promise<string[]>((resolve) => {
        const seen: string[] = [];
        canvas.addEventListener('webglcontextlost', () => seen.push('lost'), { once: true });
        canvas.addEventListener('webglcontextrestored', () => seen.push('restored'), { once: true });
        (window as unknown as M2Window).__novelDebug?.forceContextLoss('hard');
        setTimeout(() => resolve([...seen]), 1_000);
      }),
  );
}

test('scene: an unrestored context loss rebuilds the shot', async ({ page }) => {
  test.setTimeout(120_000);
  // Vacuity guard: the ally's smile on `street_ally_cu` is in no window of the first line, so it is first asked after
  // the rebuild (the "asset not loaded before").
  const smileUrl = ch1Image(SMILE).avif.url;
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const images = requests(page, IMAGE_URL);

  await launch(page, 7002);
  await firstLineAtRest(page);
  // The sample needs the stage the app laid out, so it is read once the first line is at rest.
  const face = await faceSample(page, WIDE, ALLY, null, false);
  expect(images.urls.map((u) => new URL(u).pathname), `${SMILE} is not fetched before ${FIRST_LINE}`).not.toContain(smileUrl);
  const stage = await stageSize(page);
  // The backdrop's centre column at 12 % of the height, above the characters' heads (perf.spec.ts `context loss recovers`).
  const bgAt = { x: Math.round(stage.w / 2), y: Math.round(stage.h * 0.12) };
  const [hx, hy] = await stageAt(page, face.rig, face.at, false);
  const before = { bg: await stagePixel(page, bgAt.x, bgAt.y), ally: await stagePixel(page, hx, hy) };
  expect(Math.max(...before.bg.slice(0, 3)), `the stage before the loss: ${before.bg.join(',')}`).toBeGreaterThan(CONTRAST);
  expect(deviation(before.ally, face.expected), `the ally's face before the loss: ${before.ally.join(',')} against ${face.expected.join(',')}`).toBeLessThanOrEqual(TOLERANCE);
  // critique_r5 open question 1: GETs are counted from here; what the page fetched twice before is reported.
  console.log(`memory: image URLs fetched twice before the marker: ${twice(images.urls).join(', ') || 'none'}`);
  const marker = images.urls.length;

  expect(await hardLoss(page), 'the hard loss landed and nothing restored it within 1 s').toEqual(['lost']);
  await page.evaluate(() => {
    const mock = (window as unknown as M2Window).__tgMock;
    mock.minimize();
    mock.restore();
  });
  await expect.poll(async () => (await sceneStats(page)).rebuilds, { timeout: REBUILD_MS, message: 'activated rebuilt the stage' }).toBe(1);
  // The rebuilt canvas draws its first frame after the revive's visible pass, and `rebuilds` rises before the revive
  // starts: the samples wait for the whole revive (critique r2 O1).
  await expect.poll(async () => (await sceneStats(page)).reviving, { timeout: REBUILD_MS, message: 'the revive settled' }).toBe(false);
  await atRest(page);
  const revived = await sceneStats(page);
  console.log(`memory: visible revive after the rebuild ${revived.visibleReviveMs ?? 'none'} ms`);
  expect(
    { openBitmaps: revived.openBitmaps, stale: revived.stale, staleFrames: revived.staleFrames, reviving: revived.reviving },
    'after the revive: every bitmap closed, every texture revived, no frame drawn early',
  ).toEqual({ openBitmaps: 0, stale: 0, staleFrames: 0, reviving: false });
  expect(await stageSize(page), 'the rebuilt canvas has the same box').toEqual(stage);
  const after = { bg: await stagePixel(page, bgAt.x, bgAt.y), ally: await stagePixel(page, hx, hy) };
  const worst = Math.max(deviation(after.bg, before.bg), deviation(after.ally, before.ally));
  console.log(
    `memory: after the rebuild bg ${before.bg.slice(0, 3).join(',')} -> ${after.bg.slice(0, 3).join(',')}, ` +
      `ally head ${before.ally.slice(0, 3).join(',')} -> ${after.ally.slice(0, 3).join(',')}, largest deviation ${worst}`,
  );
  expect(deviation(after.bg, before.bg), 'the bg after the rebuild').toBeLessThanOrEqual(TOLERANCE);
  expect(deviation(after.ally, before.ally), "the ally's head after the rebuild").toBeLessThanOrEqual(TOLERANCE);
  // Kept art is drawn again from what the page holds: no re-download of no-store files (MEMORY-PLAN 4.A).
  expect(images.urls.slice(marker), 'no image fetched after the loss').toEqual([]);
  expect(errors, 'no page error').toEqual([]);

  // The next batch that shows an asset not loaded before: it decodes and draws on the rebuilt renderer.
  await reachLine(page, SMILE_LINE);
  await atRest(page);
  const smile = await faceSample(page, 'street_ally_cu' as BgId, ALLY, 'smile' as ExprId, false);
  const [sx, sy] = await stageAt(page, smile.rig, smile.at, false);
  expect(deviation(smile.expected, smile.bg), `the smile's fill ${smile.expected.join(',')} against the plate's ${smile.bg.join(',')}`).toBeGreaterThan(CONTRAST);
  const got = await stagePixel(page, sx, sy);
  console.log(`memory: the ally's smile at ${SMILE_LINE}: expected ${smile.expected.join(',')}, got ${got.slice(0, 3).join(',')}`);
  expect(deviation(got, smile.expected), `the ally's smile: expected ≈ (${smile.expected.join(',')}) ±${TOLERANCE}`).toBeLessThanOrEqual(TOLERANCE);
  expect(errors, 'no page error').toEqual([]);
});

test('scene: a failed revive re-acquires the shot', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const images = requests(page, IMAGE_URL);

  await launch(page, 7003);
  await firstLineAtRest(page);
  // The sample needs the stage the app laid out, so it is read once the first line is at rest.
  const face = await faceSample(page, WIDE, ALLY, null, false);
  const stage = await stageSize(page);
  const bgAt = { x: Math.round(stage.w / 2), y: Math.round(stage.h * 0.12) };
  const [hx, hy] = await stageAt(page, face.rig, face.at, false);
  const before = { bg: await stagePixel(page, bgAt.x, bgAt.y), ally: await stagePixel(page, hx, hy) };
  expect(Math.max(...before.bg.slice(0, 3)), `the stage before the loss: ${before.bg.join(',')}`).toBeGreaterThan(CONTRAST);
  expect(deviation(before.ally, face.expected), `the ally's face before the loss: ${before.ally.join(',')} against ${face.expected.join(',')}`).toBeLessThanOrEqual(TOLERANCE);
  // Nothing loads now, so the next decode is the revive's first re-decode of a kept file (a visible record), and no
  // bitmap is open, so that record's decode goes through `createImageBitmap` (scene/loader.ts `decode`).
  const idle = await sceneStats(page);
  expect({ pendingLoads: idle.pendingLoads, openBitmaps: idle.openBitmaps }, 'no load and no open bitmap before the decode is armed').toEqual({
    pendingLoads: 0,
    openBitmaps: 0,
  });
  // The armed decode ends the record the pixel witness reads: the plate of `street_wide`, whose kept Blob the registry
  // holds. Its byte size names it, and no other file of ch1's manifest may share one of its sizes.
  const plate = ch1Image(PLATE);
  const plateBytes = [plate.avif.bytes, plate.webp.bytes, plate.half?.avif.bytes, plate.half?.webp.bytes].filter((b): b is number => b !== undefined);
  const sameBytes = Object.entries(ch1Manifest().assets).filter(
    ([id, e]) =>
      id !== PLATE && e.kind === 'image' && [e.avif.bytes, e.webp.bytes, e.half?.avif.bytes, e.half?.webp.bytes].some((b) => b !== undefined && plateBytes.includes(b)),
  );
  expect(sameBytes.map(([id]) => id), `no other file of ch1's manifest has ${PLATE}'s byte sizes`).toEqual([]);
  await page.evaluate((sizes) => {
    const decode = window.createImageBitmap.bind(window);
    let armed = true;
    const once = (image: ImageBitmapSource, options?: ImageBitmapOptions): Promise<ImageBitmap> => {
      if (armed && image instanceof Blob && sizes.includes(image.size)) {
        armed = false;
        return Promise.reject(new DOMException('e2e: the decode fails once', 'InvalidStateError'));
      }
      return decode(image, options);
    };
    // The loader calls the one-source form only (scene/loader.ts); the crop overload is never reached.
    window.createImageBitmap = once as typeof window.createImageBitmap;
  }, plateBytes);
  console.log(`memory: image URLs fetched twice before the marker: ${twice(images.urls).join(', ') || 'none'}`);
  const marker = images.urls.length;
  const fetchedBefore = images.urls.slice(0, marker).map((u) => new URL(u).pathname);

  expect(await hardLoss(page), 'the hard loss landed and nothing restored it within 1 s').toEqual(['lost']);
  await page.evaluate(() => {
    const mock = (window as unknown as M2Window).__tgMock;
    mock.minimize();
    mock.restore();
  });
  await expect.poll(async () => (await sceneStats(page)).rebuilds, { timeout: REBUILD_MS, message: 'activated rebuilt the stage' }).toBe(1);
  await expect
    .poll(
      async () => {
        const s = await sceneStats(page);
        return !s.reviving && s.pendingLoads === 0;
      },
      { timeout: 5_000, message: 'the revive settled and the re-acquired visual loaded' },
    )
    .toBe(true);
  await atRest(page);
  const revived = await sceneStats(page);
  console.log(`memory: visible revive after the failed decode ${revived.visibleReviveMs ?? 'none'} ms`);
  expect(
    { reviveFailed: revived.reviveFailed, rebuilds: revived.rebuilds, openBitmaps: revived.openBitmaps, stale: revived.stale },
    'one record ended by the failed decode, every other one revived',
  ).toEqual({ reviveFailed: 1, rebuilds: 1, openBitmaps: 0, stale: 0 });
  const after = { bg: await stagePixel(page, bgAt.x, bgAt.y), ally: await stagePixel(page, hx, hy) };
  console.log(
    `memory: after the failed revive bg ${before.bg.slice(0, 3).join(',')} -> ${after.bg.slice(0, 3).join(',')}, ` +
      `ally head ${before.ally.slice(0, 3).join(',')} -> ${after.ally.slice(0, 3).join(',')}`,
  );
  expect(deviation(after.bg, before.bg), 'the bg after the failed revive').toBeLessThanOrEqual(TOLERANCE);
  expect(deviation(after.ally, before.ally), "the ally's head after the failed revive").toBeLessThanOrEqual(TOLERANCE);
  // The witness of the record that ended: the plate's painted rest face, read from the build and not from the stage
  // before the loss, is on the stage again.
  expect(
    deviation(after.ally, face.expected),
    `the ally's painted rest face after the failed revive: ${after.ally.slice(0, 3).join(',')} against ${face.expected.join(',')}`,
  ).toBeLessThanOrEqual(TOLERANCE);
  // The ended record's slot is taken again on a new record: one GET of a file the page fetched before (F10).
  const fetched = images.urls.slice(marker).map((u) => new URL(u).pathname);
  console.log(`memory: image GETs after the marker: ${fetched.join(', ') || 'none'}`);
  expect(fetched, 'exactly one image GET after the loss').toHaveLength(1);
  expect(fetchedBefore, `${fetched.join(', ')} was fetched before the marker`).toContain(fetched[0]);
  // And that file is the plate the armed decode ended, so the pixel comparison above reads the record re-acquired.
  expect([plate.avif.url, plate.webp.url, plate.half?.avif.url, plate.half?.webp.url], `the re-acquired file is ${PLATE}`).toContain(fetched[0]);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));
  expect(images.urls.slice(marker).map((u) => new URL(u).pathname), 'no image GET 500 ms later').toEqual(fetched);
  expect(errors, 'no page error').toEqual([]);
});

test('scene: no decoded bitmap outlives its upload', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await launch(page, 7004);
  await firstLineAtRest(page);
  const first = await sceneStats(page);
  console.log(`memory: at ${FIRST_LINE} ${first.liveTextures} live textures, ${first.openBitmaps} open bitmaps`);
  // Vacuity guard: the stage's visuals and a preload-only record of `next(arrival)` are live (MEMORY-PLAN M2 commit 6).
  expect(first.liveTextures, `live textures at ${FIRST_LINE}`).toBeGreaterThanOrEqual(3);
  expect(first.openBitmaps, `open bitmaps at ${FIRST_LINE}`).toBe(0);
  // A visible load after the first line (the ally's smile, first fetched at a013).
  await reachLine(page, SMILE_LINE);
  await atRest(page);
  const later = await sceneStats(page);
  console.log(`memory: at ${SMILE_LINE} ${later.liveTextures} live textures, ${later.openBitmaps} open bitmaps`);
  expect(later.openBitmaps, `open bitmaps at ${SMILE_LINE}`).toBe(0);
  expect(errors, 'no page error').toEqual([]);
});

// MEMORY-PLAN M3c: the tier at mount (critique_r2 W7, O9: `screen` set explicitly, each context in its own describe).

test.describe(() => {
  test.use(LOW_PHONE);

  test('scene: a LOW phone loads half-tier files', async ({ page }) => {
    test.setTimeout(90_000);
    // Vacuity guard: the build ships the entry shot's plate and sheet with their halves.
    const plate = ch1Image(PLATE);
    const sheet = ch1Image(SHEET);
    expect(plate.half, `${PLATE} in ch1.assets.json carries a half`).toBeDefined();
    expect(sheet.half, `${SHEET} in ch1.assets.json carries a half`).toBeDefined();
    const images = requests(page, IMAGE_URL);

    await launch(page, 7005);
    await firstLineAtRest(page);
    const fetched = paths(images.urls);
    console.log(`memory: LOW phone image GETs at ${FIRST_LINE}: ${fetched.join(', ')}`);
    expect(fetched, `${PLATE} and ${SHEET} load their half files`).toEqual(expect.arrayContaining([plate.half?.avif.url, sheet.half?.avif.url]));
    const full = fullFilesWithHalf();
    expect(fetched.filter((p) => full.includes(p)), 'no full file of an entry with a half').toEqual([]);
    // I4: the half lays out as the full file: the ally's face where the shot's rest framing puts it, at the same fill.
    const face = await faceSample(page, WIDE, ALLY, null, true);
    const [fx, fy] = await stageAt(page, face.rig, face.at, true);
    const got = await stagePixel(page, fx, fy);
    console.log(`memory: the ally's face on the half tier at ${FIRST_LINE}: expected ${face.expected.join(',')}, got ${got.slice(0, 3).join(',')}`);
    expect(deviation(face.expected, face.bg), `the face's fill ${face.expected.join(',')} against the plate's ${face.bg.join(',')}`).toBeGreaterThan(CONTRAST);
    expect(deviation(got, face.expected), `the ally's face on the half tier: expected ≈ (${face.expected.join(',')}) ±${TOLERANCE}`).toBeLessThanOrEqual(TOLERANCE);
  });
});

// MEMORY-PLAN M3s: the same LOW phone in a paid chapter it owns loads the gated images' half files.

test.describe(() => {
  test.use(LOW_PHONE);

  test('scene: a LOW phone loads half-tier files of a paid chapter', async ({ page, request }) => {
    test.setTimeout(120_000);
    // Vacuity guards: the build under test gave the gated bg/archive a half under the gated prefix (F3), and a free
    // chapter's stranger file a public one.
    const archive = ch2Image(ARCHIVE);
    const sheet = ch2Image(ARCHIVE_SHEET);
    const publicTalk = ch1Image(ch1StrangerTalk());
    expect(archive.half, `${ARCHIVE} in ch2's paid manifest carries a half`).toBeDefined();
    expect(archive.half?.avif.url, `${ARCHIVE}'s half is a gated file`).toMatch(/^\/api\/assets\//);
    expect(sheet.half, `${ARCHIVE_SHEET} in ch2's paid manifest carries a half`).toBeDefined();
    expect(sheet.half?.avif.url, `${ARCHIVE_SHEET}'s half is a gated file`).toMatch(/^\/api\/assets\//);
    expect(publicTalk.half, `ch1's stranger talk file carries a half`).toBeDefined();
    expect(publicTalk.half?.avif.url, `ch1's stranger talk file is a public file`).toMatch(/^\/assets\//);
    const halfUrl = archive.half?.avif.url ?? '';
    const sheetHalfUrl = sheet.half?.avif.url ?? '';
    // The purchase as a payment arrives (server-dev's simulated payment through the real webhook), then F4's pending
    // start of ch2, so Home's Continue opens the owned chapter at its first line.
    await grantChapter(request, 7009, 'chapter:ch2');
    await plantPending(request, 7009, 'ch2', CH2_CARRY);
    const images = requests(page, IMAGE_URL);
    const answers: Array<[number, string | undefined]> = [];
    page.on('response', (r) => {
      if (new URL(r.url()).pathname === halfUrl) {
        answers.push([r.status(), r.headers()['content-type']]);
      }
    });

    await launch(page, 7009);
    const resume = page.getByRole('button', { name: t('ru', 'tap.continue_story', { story: catalogTitle('manor') }) });
    await expect(resume).toBeVisible({ timeout: LINE_MS });
    await resume.tap();
    await expect(page.locator(`.dialogue[data-line-id="${CH2_FIRST_LINE}"]`)).toBeVisible({ timeout: LINE_MS });
    await atRest(page);
    const fetched = paths(images.urls);
    console.log(`memory: LOW phone image GETs at ${CH2_FIRST_LINE}: ${fetched.join(', ')}`);
    expect(fetched, `${ARCHIVE} loads its gated half file`).toContain(halfUrl);
    expect(fetched, `${ARCHIVE_SHEET} loads its gated half file`).toContain(sheetHalfUrl);
    const full = Object.values(ch2Manifest().assets).flatMap((e) => (e.kind === 'image' && e.half !== undefined ? [e.avif.url, e.webp.url] : []));
    expect(fetched.filter((p) => full.includes(p)), 'no full file of a ch2 entry with a half').toEqual([]);
    // LOW phones get the half tier of paid art: the owner's GETs of the gated half are 200 AVIF.
    expect(answers, `GET ${halfUrl}`).toContainEqual([200, 'image/avif']);
    expect(answers.filter(([status]) => status !== 200), `GET ${halfUrl}: no refusal`).toEqual([]);
    // Principle 0: a player without the entitlement gets a 403 for the same file.
    const denied = await request.get(halfUrl, { headers: { Authorization: `Bearer ${await devToken(request, 7010)}` } });
    expect(denied.status(), `GET ${halfUrl} without the entitlement`).toBe(403);
    const deniedSheet = await request.get(sheetHalfUrl, { headers: { Authorization: `Bearer ${await devToken(request, 7010)}` } });
    expect(deniedSheet.status(), `GET ${sheetHalfUrl} without the entitlement`).toBe(403);
    const inspection = ch2Image('bg/archive_inspection' as AssetId);
    const headers = { Authorization: `Bearer ${await devToken(request, 7010)}` };
    expect((await request.get('/api/chapters/ch2', { headers })).status(), 'private archive world').toBe(403);
    for (const tier of [inspection, inspection.half]) {
      if (tier === undefined) throw new Error('archive inspection is missing its half tier');
      for (const url of [tier.avif.url, tier.webp.url]) {
        expect(url).toMatch(/^\/api\/assets\//);
        expect((await request.get(url, { headers })).status(), `gated cabinet painting ${url}`).toBe(403);
      }
    }
  });
});

test.describe(() => {
  test.use({ viewport: { width: 360, height: 740 }, screen: { width: 360, height: 800 }, deviceScaleFactor: 1 });

  test('scene: an AVERAGE phone at DPR 1 loads full-tier files', async ({ page }) => {
    test.setTimeout(90_000);
    const plate = ch1Image(PLATE);
    const images = requests(page, IMAGE_URL);
    await launch(page, 7006);
    await firstLineAtRest(page);
    // Guard (critique_r3 O1): the stage fits the half tier at this resolution, so only the class keeps the full one.
    const stage = await stageSize(page);
    expect(halfFits(stageBound({ w: 360, h: 800 }, stage), renderResolution(1, 'AVERAGE')), `the half tier fits ${stage.w}x${stage.h}`).toBe(true);
    const fetched = paths(images.urls);
    expect(fetched, `${PLATE} loads its full file`).toContain(plate.avif.url);
    expect(plate.half, `${PLATE} in ch1.assets.json carries a half`).toBeDefined();
    expect(fetched, `the entry starts ${PLATE} from its half file`).toContain(plate.half?.avif.url);
    const ch1 = decodeAssetManifest(JSON.parse(readFileSync(path.join(CLIENT_DIR, 'src', 'story-gen', 'free', 'ch1.assets.json'), 'utf8')));
    const fullOf = new Map(
      (ch1.ok ? Object.values(ch1.value.assets) : []).flatMap((e): Array<[string, string]> =>
        e.kind === 'image' && e.half !== undefined ? [[e.half.avif.url, e.avif.url], [e.half.webp.url, e.webp.url]] : [],
      ),
    );
    expect(fetched.filter((p) => (p.includes('-half-') || fullOf.has(p)) && !fetched.includes(fullOf.get(p) ?? '')), 'every half fetched sharpened to its full file').toEqual([]);
    expect(await sceneStats(page), 'no preview at rest: the session tier is full').toMatchObject({ previews: 0 });
  });
});

test.describe(() => {
  test.use({ viewport: { width: 800, height: 1180 }, screen: { width: 800, height: 1280 }, deviceScaleFactor: 2, userAgent: LOW_UA });

  test('scene: a LOW tablet loads full-tier files', async ({ page }) => {
    test.setTimeout(90_000);
    const plate = ch1Image(PLATE);
    const images = requests(page, IMAGE_URL);
    await launch(page, 7007);
    await firstLineAtRest(page);
    // Guards: LOW reached the controller (one buffer px per CSS px at DPR 2, as perf.spec.ts's LOW test reads it), and
    // the tier rule gives the full tier on this screen.
    const w = await page.locator('canvas').evaluate((el) => ({ buffer: (el as HTMLCanvasElement).width, css: el.clientWidth }));
    expect(w.buffer, 'LOW: one buffer pixel per CSS pixel at DPR 2').toBe(w.css);
    const stage = await stageSize(page);
    expect(tierFor('LOW', stageBound({ w: 800, h: 1280 }, stage), renderResolution(2, 'LOW')), `the tier on ${stage.w}x${stage.h}`).toBe('full');
    const fetched = paths(images.urls);
    expect(fetched, `${PLATE} loads its full file`).toContain(plate.avif.url);
    expect(plate.half, `${PLATE} in ch1.assets.json carries a half`).toBeDefined();
    expect(fetched, `the entry starts ${PLATE} from its half file`).toContain(plate.half?.avif.url);
    const ch1 = decodeAssetManifest(JSON.parse(readFileSync(path.join(CLIENT_DIR, 'src', 'story-gen', 'free', 'ch1.assets.json'), 'utf8')));
    const fullOf = new Map(
      (ch1.ok ? Object.values(ch1.value.assets) : []).flatMap((e): Array<[string, string]> =>
        e.kind === 'image' && e.half !== undefined ? [[e.half.avif.url, e.avif.url], [e.half.webp.url, e.webp.url]] : [],
      ),
    );
    expect(fetched.filter((p) => (p.includes('-half-') || fullOf.has(p)) && !fetched.includes(fullOf.get(p) ?? '')), 'every half fetched sharpened to its full file').toEqual([]);
    expect(await sceneStats(page), 'no preview at rest: the session tier is full').toMatchObject({ previews: 0 });
  });
});

test.describe(() => {
  test.use(LOW_PHONE);

  test('scene: a resize past the half bound loads full-tier files', async ({ page }) => {
    test.setTimeout(120_000);
    const plate = ch1Image(PLATE);
    const smile = ch1Image(SMILE);
    expect(smile.half, `${SMILE} in ch1.assets.json carries a half`).toBeDefined();
    const images = requests(page, IMAGE_URL);

    await launch(page, 7008);
    await firstLineAtRest(page);
    expect(paths(images.urls), `${PLATE} on its half at ${FIRST_LINE}`).toContain(plate.half?.avif.url);
    // Neither tier's file: on the half tier the full URL is never fetched before the demotion, so the half URL is the
    // one this guard can see (M3c review r1 M1).
    expect(
      paths(images.urls).filter((p) => p === smile.avif.url || p === smile.half?.avif.url),
      `${SMILE} is not fetched before ${FIRST_LINE}`,
    ).toEqual([]);
    // The host grows past the bound (bg 600 / 1080 = 0.556 > 0.5 at resolution 1): later loads take the full tier.
    await page.setViewportSize({ width: 600, height: 1100 });
    await page.evaluate(() => (window as unknown as M2Window).__tgMock.setViewport(1100));
    await expect.poll(() => stageSize(page), { message: 'the stage at 600 x 1100' }).toEqual({ w: 600, h: 1100 });

    await reachLine(page, SMILE_LINE);
    await atRest(page);
    const fetched = paths(images.urls);
    console.log(`memory: image GETs by ${SMILE_LINE} after the resize: ${fetched.join(', ')}`);
    expect(fetched, `${SMILE} loads its full file after the demotion`).toContain(smile.avif.url);
    expect(fetched, `${SMILE}'s half is not fetched`).not.toContain(smile.half?.avif.url);
    // The layout does not depend on the tier: the ally's smile where the shot's rest framing puts it.
    const face = await faceSample(page, 'street_ally_cu' as BgId, ALLY, 'smile' as ExprId, false);
    const [fx, fy] = await stageAt(page, face.rig, face.at, false);
    const got = await stagePixel(page, fx, fy);
    console.log(`memory: the ally's smile after the resize: expected ${face.expected.join(',')}, got ${got.slice(0, 3).join(',')}`);
    expect(deviation(face.expected, face.bg), `the smile's fill ${face.expected.join(',')} against the plate's ${face.bg.join(',')}`).toBeGreaterThan(CONTRAST);
    expect(deviation(got, face.expected), `the ally's smile: expected ≈ (${face.expected.join(',')}) ±${TOLERANCE}`).toBeLessThanOrEqual(TOLERANCE);
  });
});
