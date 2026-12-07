// Lane SH7's e2e (the faces in motion): the keeper's rest face in ch4's lamp-room shot blinks once the page runs its
// animation ('live'), the e2e build holds every face at rest by default ('frozen', so the other specs' pixels and
// frame counts stay still), and a camera push still tweens without reduced motion. The scene-motion chunk is the
// scene's one import(), requested only once the session's first batch has settled (Addendum B B11 (a)).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Page } from '@playwright/test';
import sharp from 'sharp';

import { t } from '../src/i18n/index.ts';
import { propPlacement } from '../src/scene/layout.ts';
import { chapterRigs, restFraming } from '../src/scene/shot-view.ts';
import { decodeAssetManifest } from '../src/story/catalog.ts';
import { decodeShotRigs } from '../src/story/shots.ts';
import type { AmbientRig, Box, ShotRig } from '../src/story/shots.ts';
import type { BgId } from '../src/story/staging.ts';
import { atRest, chunkFile, debugStats, enterBeacon, expect, grantChapter, launch, playCh1ToGate, reachLine, solveOrder, stagePixel, tapHotspot, test, walk, worldSolutions, type DebugStats, type NovelDebug } from './helpers.ts';

const CLIENT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** A chapter load, the scene mount and the first batch. */
const LINE_MS = 30_000;
/** The window a face is watched over: past BLINK_MS x 1.5 (6 s, animator.ts) twice, so a live face blinks in it. */
const WATCH_MS = 12_000;
/** Half the push's CAM_MS.push (2400 ms, shot-view.ts): the shortest run of a live timeline the push may show. */
const PUSH_RUN_MS = 1_200;
/** Fresh dev users (no other spec names them): saves and purchases are server state for the whole run. */
const UID_LIVE = 1301;
const UID_FROZEN = 1302;
const UID_PUSH = 1303;
/** ch4's first line: the lamp room's wide shot, the keeper at her rest face (story/ch4/main.ink `lamp`). */
const LAMP_LINE = 'ch4.lamp.a001';

/** SH8's dev users: no other spec names them. 1312 stays reserved for the deferred room test and is not consumed. */
const UID_PLATE = 1311;
const UID_CG = 1313;
const UID_MESH = 1314;
const UID_IDLE = 1315;
/** ch1's letter CG (`# cg: letter`, story/ch1/main.ink:105) shows from this line. */
const LETTER_LINE = 'ch1.street.s006';
/** The insert's first line: ch4's `bg: lamp_lens_insert`, a shot whose rig has no cast. */
const INSERT_LINE = 'ch4.lamp.a016';
/** The shot that carries the plate mesh at LAMP_LINE (story/shots.json). */
const WIDE = 'lamp_wide' as BgId;
/** Between two rounds of plate samples: the drive's two axes breathe on 11 s and 13 s, so one pair can land on equal offsets. */
const PLATE_GAP_MS = 3_000;
/** The plan's own gap for the CG: two samples 6 s apart. */
const CG_GAP_MS = 6_000;
/** The window two ambient-frame counts are compared over. */
const RATE_MS = 3_000;
/** A continuous source draws at its class cap (20-30 fps): at least this many frames in RATE_MS. */
const BREATHING_MIN = 20;
/** Held: only a face's discrete changes still draw - a blink chain, a handful of frames at most in RATE_MS. */
const HELD_MAX = 10;
/** Past IDLE_AFTER_MS (60 s, render-loop.ts) with no input; the breathing window before it already spent RATE_MS. */
const IDLE_WAIT_MS = 62_000;

/** SH9's dev user: no other spec names it. */
const UID_FLICKER = 1316;
/** The tide's lighthouse shot (`# scene: lighthouse`, story/ch3/main.ink:32) and the first line that shows it. */
const LIGHTHOUSE = 'lighthouse' as BgId;
const LIGHTHOUSE_LINE = 'ch3.lighthouse.l001';
/** Between two rounds of samples in the flicker member's box: its noise lattice turns every 500 ms (hz 2). */
const FLICKER_GAP_MS = 1_500;

/** The scene's SH7 counters (controller.ts SceneStats), beside the fields helpers.ts reads. */
type FaceStats = DebugStats['scene'] & {
  motion?: 'pending' | 'ready' | 'failed';
  frames?: number;
  ambientFrames?: number;
  ambientSources?: number;
  blinks?: number;
  previews?: number;
  /** Live plate-mesh geometries, as the GPU ledger's mesh family counts them (scene/controller.ts SceneStats, lane SH8). */
  meshBuffers?: number;
};
/** `__novelDebug` with SH7's switch (app/game.ts DebugHook). */
type AnimationDebug = Omit<NovelDebug, 'stats'> & {
  stats(): Omit<DebugStats, 'scene'> & { scene: FaceStats };
  setAnimation(mode: 'live' | 'frozen'): void;
};
type AnimationWindow = { __novelDebug?: AnimationDebug; __e2eTimelines?: Array<[number, number]> };

async function sceneOf(page: Page): Promise<FaceStats> {
  return (await debugStats(page)).scene as FaceStats;
}

/**
 * The loop's sources once two reads at rest agree: a room's own registration, settled. The release witness reads the
 * destination twice with the shot staged and left in between, so it never needs a count taken in another room.
 */
async function settledSources(page: Page, message: string): Promise<number> {
  let last = -1;
  await expect
    .poll(
      async () => {
        await atRest(page);
        const now = (await sceneOf(page)).ambientSources ?? 0;
        const same = now === last;
        last = now;
        return same;
      },
      { timeout: LINE_MS, message },
    )
    .toBe(true);
  return last;
}

/** Waits `ms` in the page (its own clock, as the scene's loop runs on it). */
function pause(page: Page, ms: number): Promise<void> {
  return page.evaluate((d) => new Promise<void>((resolve) => setTimeout(resolve, d)), ms);
}

/** Home's Start of the tide story (ch3), to its first line. */
async function start(page: Page): Promise<void> {
  const b = page.locator('[data-story="tide"]').getByRole('button', { name: t('ru', 'stories.start') });
  await expect(b).toBeVisible({ timeout: LINE_MS });
  await b.tap();
  await expect(page.locator('.dialogue[data-line-id]')).toBeVisible({ timeout: LINE_MS });
}

/** Through ch3 on the c002 path (handover.spec.ts's walk) and the handover, to ch4's first line. */
async function toTheLampRoom(page: Page): Promise<void> {
  await reachLine(page, 'ch3.lighthouse.l008', { 'ch3.shore.c001': 1 });
  await reachLine(page, 'ch3.lighthouse_stairs.t011', { 'ch3.lighthouse.c001': 1 });
  await reachLine(page, LAMP_LINE);
}

/** The motion kit landed and the keeper's face has its source on the loop (held ones count). */
async function faceOnTheLoop(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        const s = await sceneOf(page);
        return s.motion === 'ready' && (s.ambientSources ?? 0) >= 1;
      },
      { timeout: LINE_MS, message: "the motion kit ready and the keeper's face on the loop" },
    )
    .toBe(true);
}

test('animation: the keeper blinks in the lamp-room shot', async ({ page, request }) => {
  test.setTimeout(240_000);
  await grantChapter(request, UID_LIVE, 'chapter:ch4');
  await launch(page, UID_LIVE);
  await start(page);

  // B11 (a): the kit's import starts once the session's first batch settled (scene/controller.ts sceneSteps), so after
  // the files that batch waited on: ch3's first knot's image, from its half on this fresh start (a chapter entry), whose
  // full file is the upgrade nothing awaits. Read from the story tool's free outputs (casts of its own outputs).
  const lineAt = await page.evaluate(() => performance.now());
  const free = path.join(CLIENT_DIR, 'src', 'story-gen', 'free');
  type Variant = { avif: { url: string }; webp: { url: string } };
  const ch3Meta = JSON.parse(readFileSync(path.join(free, 'ch3.meta.json'), 'utf8')) as { firstKnot: string; knots: Record<string, { assets: string[] }> };
  const ch3Assets = JSON.parse(readFileSync(path.join(free, 'ch3.assets.json'), 'utf8')) as {
    assets: Record<string, { kind: string } & Partial<Variant> & { half?: Variant }>;
  };
  const timings = (): Promise<Array<{ path: string; start: number; end: number }>> =>
    page.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .filter((r): r is PerformanceResourceTiming => r instanceof PerformanceResourceTiming)
        .map((r) => ({ path: new URL(r.name).pathname, start: r.startTime, end: r.responseEnd })),
    );
  const motionChunk = `/${chunkFile('src/scene/motion/index.ts')}`;
  let entries = await timings();
  await expect
    .poll(
      async () => {
        entries = await timings();
        return entries.some((e) => e.path === motionChunk);
      },
      { timeout: LINE_MS, message: "the scene-motion chunk's resource entry" },
    )
    .toBe(true);
  const chunkStart = entries.find((e) => e.path === motionChunk)?.start ?? Number.NEGATIVE_INFINITY;
  const before = (urls: readonly string[]): typeof entries => entries.filter((e) => urls.includes(e.path) && e.start < lineAt);
  const waited = (ch3Meta.knots[ch3Meta.firstKnot]?.assets ?? []).flatMap((id) => {
    const a = ch3Assets.assets[id];
    if (a?.kind !== 'image') {
      return [];
    }
    const halves = before(a.half === undefined ? [] : [a.half.avif.url, a.half.webp.url]);
    return halves.length > 0 ? halves : before([a.avif?.url, a.webp?.url].filter((u): u is string => u !== undefined));
  });
  const story = entries.find((e) => /^\/assets\/ch3\.story-[^/]+\.json$/.test(e.path));
  console.log(
    `SH7 B11: ch3's story JSON ended at ${story?.end.toFixed(0) ?? 'none'} ms; the first batch's files ` +
      `${waited.map((e) => `${e.path} ended ${e.end.toFixed(0)} ms`).join(', ')}; the scene-motion chunk requested at ${chunkStart.toFixed(0)} ms`,
  );
  expect(story, "ch3's story JSON on this path").toBeDefined();
  expect(waited.length, "the first batch's image files on this path").toBeGreaterThan(0);
  expect(chunkStart, 'the scene-motion chunk after the first batch settled').toBeGreaterThanOrEqual(
    Math.max(story?.end ?? Number.POSITIVE_INFINITY, ...waited.map((e) => e.end)),
  );

  // A16: the e2e build holds the faces at rest; this test runs them before ch4.
  await page.evaluate(() => (window as unknown as AnimationWindow).__novelDebug?.setAnimation('live'));
  await toTheLampRoom(page);
  await faceOnTheLoop(page);
  const a = await sceneOf(page);
  await pause(page, WATCH_MS);
  const b = await sceneOf(page);
  console.log(`SH7 E1: over ${WATCH_MS} ms blinks ${a.blinks ?? 'none'} -> ${b.blinks ?? 'none'}, ambient frames ${a.ambientFrames ?? 'none'} -> ${b.ambientFrames ?? 'none'}`);
  expect((b.blinks ?? 0) - (a.blinks ?? 0), "the keeper's blinks in the window").toBeGreaterThanOrEqual(1);
  expect((b.ambientFrames ?? 0) - (a.ambientFrames ?? 0), 'the frames that drew a stepped face').toBeGreaterThan(0);
});

test('animation: the e2e build holds the faces at rest by default', async ({ page, request }) => {
  test.setTimeout(240_000);
  await grantChapter(request, UID_FROZEN, 'chapter:ch4');
  await launch(page, UID_FROZEN);
  await start(page);
  await toTheLampRoom(page);
  await faceOnTheLoop(page);
  // A17: the scene settles: no preview left to sharpen, nothing loading or moving, then no frame for 500 ms.
  await expect.poll(async () => (await sceneOf(page)).previews, { timeout: LINE_MS, message: 'no preview left' }).toBe(0);
  await atRest(page);
  await expect
    .poll(
      async () => {
        const f0 = (await sceneOf(page)).frames;
        await pause(page, 500);
        return f0 !== undefined && f0 === (await sceneOf(page)).frames;
      },
      { timeout: LINE_MS, message: 'no frame drawn for 500 ms' },
    )
    .toBe(true);
  const a = await sceneOf(page);
  await pause(page, WATCH_MS);
  const b = await sceneOf(page);
  console.log(`SH7 frozen: over ${WATCH_MS} ms frames ${a.frames ?? 'none'} -> ${b.frames ?? 'none'}, blinks ${b.blinks ?? 'none'}, ambient frames ${b.ambientFrames ?? 'none'}`);
  expect([b.blinks, b.ambientFrames], 'no blink and no ambient frame since the mount').toEqual([0, 0]);
  expect(b.frames, 'no frame drawn in the window').toBe(a.frames);
});

test('animation: a push without reduced motion tweens the camera', async ({ page, request }) => {
  test.setTimeout(240_000);
  await grantChapter(request, UID_PUSH, 'chapter:ch4');
  await launch(page, UID_PUSH);
  await start(page);
  await toTheLampRoom(page);
  await reachLine(page, 'ch4.lamp.a004');
  await atRest(page);
  // A sampler of the live timelines on every frame, started before the tap that runs a005's `# cam: push to=keeper`.
  await page.evaluate(() => {
    const w = window as unknown as AnimationWindow;
    const samples: Array<[number, number]> = [];
    w.__e2eTimelines = samples;
    const tick = (now: number): void => {
      samples.push([now, w.__novelDebug?.stats().scene.activeTimelines ?? 0]);
      if (w.__e2eTimelines === samples) {
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
  });
  await reachLine(page, 'ch4.lamp.a005');
  await atRest(page);
  const samples = await page.evaluate(() => {
    const w = window as unknown as AnimationWindow;
    const s = w.__e2eTimelines ?? [];
    delete w.__e2eTimelines;
    return s;
  });
  // The longest run of frames with a live timeline: the push's tween, unless reduced motion lands it at once (D2).
  let longest = 0;
  let from: number | null = null;
  for (const [at, live] of samples) {
    if (live >= 1) {
      from ??= at;
      longest = Math.max(longest, at - from);
    } else {
      from = null;
    }
  }
  console.log(`SH7 G7: ${samples.length} frames sampled, the longest run of a live timeline ${longest.toFixed(0)} ms`);
  expect(longest, "the push's tween").toBeGreaterThanOrEqual(PUSH_RUN_MS);
});

// ---------------------------------------------------------------------------------------------------------------
// Lane SH8's e2e (docs/plans/shots 09d 9.9 item 7): the plate breathes under the parallax drive in live mode, a CG
// drifts on its own 'top' source while it covers the shot, the plate mesh's buffers leave with the shot that made
// them, and an idle minute holds the breathing. The plan's room test (its item 2) needs a declared `frame: 'room'`
// shot with a cast-carrying rig, which no built chapter has: it is deferred and UID 1312 is left unconsumed.

type Rgba = readonly [number, number, number, number];

/** The canvas's size in CSS px: the stage. */
async function stageBox(page: Page): Promise<{ w: number; h: number }> {
  const box = await page.locator('canvas').boundingBox();
  if (box === null) {
    throw new Error('no canvas on the page');
  }
  return { w: box.width, h: box.height };
}

/** The canvas as the page shows it, in CSS px from its top left (overlays included, as stagePixel reads it). */
async function canvasShot(page: Page): Promise<{ w: number; h: number; at: (x: number, y: number) => Rgba }> {
  const box = await page.locator('canvas').boundingBox();
  if (box === null) {
    throw new Error('no canvas on the page');
  }
  const png = await page.screenshot({ clip: box, scale: 'css' });
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number): Rgba => {
    const i = (y * info.width + x) * 4;
    return [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0, data[i + 3] ?? 0];
  };
  return { w: info.width, h: info.height, at };
}

/** ch4's rig for a shot, as the build under test writes it (server/content: the paid manifest, read in Node only). */
function lampRig(id: BgId): ShotRig {
  const manifest = decodeAssetManifest(JSON.parse(readFileSync(path.join(CLIENT_DIR, '..', 'server', 'content', 'chapters', 'ch4', 'assets.json'), 'utf8')));
  const rigs = manifest.ok ? decodeShotRigs(manifest.value.shots) : null;
  const rig = rigs?.ok ? rigs.value.get(id) : undefined;
  if (rig === undefined) {
    throw new Error(`fixture shape absent: ch4's manifest has no rig ${id}`);
  }
  return rig;
}

/**
 * Every box a source animates on its own - the cast's body, figure, head layers, motion members and hair locks, and
 * the rig's planes - in stage px at the rest framing. A sample inside one could change without the drive.
 */
function animatedBoxes(rig: ShotRig, stage: { readonly w: number; readonly h: number }): Box[] {
  const f = restFraming(rig, stage, 1, false);
  const toStage = (b: Box): Box => [f.x + b[0] * f.k, f.y + b[1] * f.k, b[2] * f.k, b[3] * f.k];
  const own = rig.cast.flatMap((m): Box[] => {
    const boxes: Box[] = [];
    const { body } = m;
    const ry = body.rot === 0 ? body.ry : Math.max(body.rx, body.ry);
    const rx = body.rot === 0 ? body.rx : ry;
    boxes.push([body.cx - rx, body.cy - ry, 2 * rx, 2 * ry]);
    if (m.figure !== null) {
      boxes.push(m.figure.at);
    }
    if (m.face !== null) {
      boxes.push(m.face.head);
      for (const expr of Object.values(m.face.exprs)) {
        if (expr.layer !== null) {
          boxes.push(expr.layer.at);
        }
        const { motion } = expr;
        boxes.push(motion.blink.half.at, motion.blink.closed.at, motion.accent.at, ...motion.talk.map((t) => t.at));
        if (motion.joint !== undefined) {
          boxes.push(motion.joint.half.at, motion.joint.closed.at);
        }
      }
    }
    for (const lock of m.hair) {
      boxes.push(lock.member.at);
    }
    return boxes;
  });
  return [...own, ...rig.planes.map((p) => p.member.at)].map(toStage);
}

/**
 * Stage points whose colour a drift of a few CSS px changes - a point beside an edge - read from one shot of the
 * canvas, between the quick bar and the dialogue. `avoid` (stage px) keeps them off whatever a source animates on
 * its own, so a difference between two rounds is the drive's and nothing else's. The strongest first, each at least
 * 20 px from the ones taken: an edge the whole drift crosses is worth more than eight points on one edge.
 */
async function driftPoints(page: Page, avoid: readonly Box[], want: number): Promise<Array<[number, number]>> {
  const box = await page.locator('canvas').boundingBox();
  if (box === null) {
    throw new Error('no canvas on the page');
  }
  const shot = await canvasShot(page);
  const quick = await page.locator('nav.quick').boundingBox();
  const dialogue = await page.locator('.dialogue').boundingBox();
  const top = Math.ceil((quick === null ? 0 : quick.y + quick.height - box.y) + 6);
  const bottom = Math.floor((dialogue === null ? shot.h : dialogue.y - box.y) - 6);
  const clear = (x: number, y: number): boolean =>
    avoid.every(([bx, by, bw, bh]) => x < bx - 6 || x >= bx + bw + 6 || y < by - 6 || y >= by + bh + 6);
  const probes: ReadonlyArray<readonly [number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [2, 0],
    [-2, 0],
    [0, 2],
    [0, -2],
    [4, 0],
    [-4, 0],
  ];
  const found: Array<{ at: [number, number]; edge: number }> = [];
  for (let y = top; y < bottom; y += 4) {
    for (let x = 6; x < shot.w - 6; x += 4) {
      if (!clear(x, y)) {
        continue;
      }
      const c = shot.at(x, y);
      let edge = 0;
      for (const [dx, dy] of probes) {
        const o = shot.at(x + dx, y + dy);
        edge = Math.max(edge, Math.abs(o[0] - c[0]) + Math.abs(o[1] - c[1]) + Math.abs(o[2] - c[2]));
      }
      if (edge >= 40) {
        found.push({ at: [x, y], edge });
      }
    }
  }
  found.sort((a, b) => b.edge - a.edge);
  const taken: Array<[number, number]> = [];
  for (const f of found) {
    if (taken.length >= want) {
      break;
    }
    if (taken.every(([x, y]) => Math.hypot(x - f.at[0], y - f.at[1]) >= 20)) {
      taken.push(f.at);
    }
  }
  if (taken.length === 0) {
    throw new Error('fixture shape absent: no stage point a drift of a few CSS px can change');
  }
  return taken;
}

/** The colours of `points` now, one `stagePixel` each: the composited page, never the GL buffer. */
async function readPoints(page: Page, points: ReadonlyArray<readonly [number, number]>): Promise<Rgba[]> {
  const out: Rgba[] = [];
  for (const [x, y] of points) {
    out.push(await stagePixel(page, x, y));
  }
  return out;
}

const sameColour = (a: Rgba, b: Rgba): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** Whether any point changed colour between two consecutive rounds. */
function movedBetween(rounds: readonly (readonly Rgba[])[]): boolean {
  for (let k = 1; k < rounds.length; k++) {
    const now = rounds[k] ?? [];
    const before = rounds[k - 1] ?? [];
    if (now.some((c, i) => !sameColour(c, before[i] ?? c))) {
      return true;
    }
  }
  return false;
}

/** The ambient frames drawn over `ms`: the loop's own count of renders that drew a stepped source. */
async function ambientIn(page: Page, ms: number): Promise<number> {
  const a = (await sceneOf(page)).ambientFrames ?? 0;
  await pause(page, ms);
  return ((await sceneOf(page)).ambientFrames ?? 0) - a;
}

/** Manor (ch1) from Home to its first line. */
async function startManor(page: Page): Promise<void> {
  const b = page.locator('[data-story="manor"]').getByRole('button', { name: t('ru', 'stories.start') });
  await expect(b).toBeVisible({ timeout: LINE_MS });
  await b.tap();
  await expect(page.locator('.dialogue[data-line-id]')).toBeVisible({ timeout: LINE_MS });
}

test('animation: the plate breathes in live mode', async ({ page, request }) => {
  test.setTimeout(240_000);
  await grantChapter(request, UID_PLATE, 'chapter:ch4');
  await launch(page, UID_PLATE);
  await start(page);
  await page.evaluate(() => (window as unknown as AnimationWindow).__novelDebug?.setAnimation('live'));
  await toTheLampRoom(page);
  await faceOnTheLoop(page);
  // Nothing but the drive may change a sample: the plate is at its full file (no preview left), nothing loads, nothing
  // tweens, and every point is off the cast's own boxes.
  await expect.poll(async () => (await sceneOf(page)).previews, { timeout: LINE_MS, message: 'no preview left' }).toBe(0);
  await atRest(page);
  const points = await driftPoints(page, animatedBoxes(lampRig(WIDE), await stageBox(page)), 8);
  const frames = (await sceneOf(page)).ambientFrames ?? 0;
  const rounds: Rgba[][] = [];
  for (let round = 0; round < 3; round++) {
    if (round > 0) {
      await pause(page, PLATE_GAP_MS);
    }
    rounds.push(await readPoints(page, points));
  }
  const after = await sceneOf(page);
  console.log(`SH8 plate: ${points.length} points off every cast box, ${rounds.length} rounds ${PLATE_GAP_MS} ms apart; ambient frames ${frames} -> ${after.ambientFrames ?? 'none'}`);
  expect((after.ambientFrames ?? 0) - frames, 'the frames that drew a stepped source').toBeGreaterThan(0);
  expect(movedBetween(rounds), 'a plate point changed colour between two rounds').toBe(true);
});

test('animation: a CG drifts while it covers the shot', async ({ page, request }) => {
  test.setTimeout(240_000);
  await launch(page, UID_CG);
  await startManor(page);
  await page.evaluate(() => (window as unknown as AnimationWindow).__novelDebug?.setAnimation('live'));
  await playCh1ToGate(page);
  await solveOrder(page, 'gate', worldSolutions().gate);
  await tapHotspot(page, 'hall', 'gate'); // open now: `manor_out`
  await reachLine(page, LETTER_LINE);
  await expect.poll(async () => (await sceneOf(page)).previews, { timeout: LINE_MS, message: 'no preview left' }).toBe(0);
  await atRest(page);
  // The CG covers the stage, so every point of the free band is the CG's own. This e2e cannot tell a cover from no
  // cover (ch1 has no rig, so there is no stage source to hold): the cover is C6's fourth unit test.
  const points = await driftPoints(page, [], 8);
  const frames = (await sceneOf(page)).ambientFrames ?? 0;
  const rounds: Rgba[][] = [];
  for (let round = 0; round < 3; round++) {
    if (round > 0) {
      await pause(page, CG_GAP_MS);
    }
    rounds.push(await readPoints(page, points));
  }
  const after = await sceneOf(page);
  console.log(`SH8 CG: ${points.length} points, ${rounds.length} rounds ${CG_GAP_MS} ms apart; ambient frames ${frames} -> ${after.ambientFrames ?? 'none'}`);
  expect((after.ambientFrames ?? 0) - frames, "the CG's own source stepping while it is up").toBeGreaterThan(0);
  expect(movedBetween(rounds), 'a point of the CG changed colour between two rounds').toBe(true);
});

test('animation: leaving the shot leaves no mesh buffer', async ({ page, request }) => {
  test.setTimeout(240_000);
  await grantChapter(request, UID_MESH, 'chapter:ch4');
  await launch(page, UID_MESH);
  await start(page);
  // The live arm: in the frozen default no plate mesh is asked for at all, so this name would assert nothing there.
  await page.evaluate(() => (window as unknown as AnimationWindow).__novelDebug?.setAnimation('live'));
  await toTheLampRoom(page);
  await faceOnTheLoop(page);
  await atRest(page);
  const up = (await sceneOf(page)).meshBuffers ?? 0;
  expect(up, 'the plate mesh live while the wide shot is up').toBeGreaterThan(0);
  // a016's `bg: lamp_lens_insert`: the insert's rig has no cast, so no drive and no mesh are made for it, and the
  // shot that carried the mesh leaves with its last motion group (the mesh exists exactly while the drive does).
  await reachLine(page, INSERT_LINE, { 'ch4.lamp.c001': 0 });
  await atRest(page);
  const gone = (await sceneOf(page)).meshBuffers ?? 0;
  console.log(`SH8 mesh: meshBuffers ${up} at ${LAMP_LINE}, ${gone} at ${INSERT_LINE}`);
  expect(gone, 'the plate mesh after the shot that made it left').toBe(0);
});

test('animation: an idle minute holds the breathing', async ({ page, request }) => {
  test.setTimeout(240_000);
  await grantChapter(request, UID_IDLE, 'chapter:ch4');
  await launch(page, UID_IDLE);
  await start(page);
  await page.evaluate(() => (window as unknown as AnimationWindow).__novelDebug?.setAnimation('live'));
  await toTheLampRoom(page);
  await faceOnTheLoop(page);
  // Real time, on purpose: RULING 54 asks for a `page.clock` probe before this test, and this lane may not run the
  // e2e (the tester's whole-machine gate), so the probe is owed and the idle minute is waited out for real - never a
  // silent skip. The waiting is 3 + 62 + 3 + 3 s, inside the 240 s this file already allows a test.
  const breathing = await ambientIn(page, RATE_MS);
  await pause(page, IDLE_WAIT_MS);
  const held = await ambientIn(page, RATE_MS);
  // A player's input is activity (the loop's own pointerdown listener on `document`); a real tap would also advance
  // the line, so the event is dispatched on the document itself.
  await page.evaluate(() => document.dispatchEvent(new PointerEvent('pointerdown')));
  const back = await ambientIn(page, RATE_MS);
  console.log(`SH8 idle: ambient frames per ${RATE_MS} ms - breathing ${breathing}, after ${IDLE_WAIT_MS} ms idle ${held}, after a pointerdown ${back}`);
  expect(breathing, 'the drive drawing at its cap').toBeGreaterThanOrEqual(BREATHING_MIN);
  expect(held, "only a face's discrete changes while the continuous sources are held").toBeLessThanOrEqual(HELD_MAX);
  expect(back, 'the breathing back at the phase it held').toBeGreaterThanOrEqual(BREATHING_MIN);
});

// ---------------------------------------------------------------------------------------------------------------
// Lane SH9's e2e (docs/plans/shots 09d): the lamp's light member breathes inside its amplitude on the tide's
// lighthouse shot, whose built rig lists the flicker, and the shot's ambient sources leave with the shot.

/**
 * A member's plate box in stage px, the way the executor draws it: a shot root's content is plate px at the rest
 * framing, a legacy backdrop's is stage px at the backdrop's own cover placement (executor.ts `placeBackdrop` and
 * `drawAmbient`). `legacy`: the chapter has no cast rig, so `chapterRigs` is null.
 */
function memberStageBox(rig: ShotRig, at: Box, stage: { readonly w: number; readonly h: number }, legacy: boolean): { x: number; y: number; w: number; h: number } {
  if (legacy) {
    return propPlacement(stage, at);
  }
  const f = restFraming(rig, stage, 1, false);
  return { x: f.x + at[0] * f.k, y: f.y + at[1] * f.k, w: at[2] * f.k, h: at[3] * f.k };
}

/**
 * Points inside `box` that the page shows: the box clipped to the canvas, minus what the quick bar's buttons and the
 * dialogue paint over. Both are DOM above the canvas, so a sample under one reads the overlay and never the stage.
 */
async function shownPoints(page: Page, box: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }): Promise<Array<[number, number]>> {
  const canvas = await page.locator('canvas').boundingBox();
  if (canvas === null) {
    throw new Error('no canvas on the page');
  }
  const left = Math.max(box.x, 0);
  const right = Math.min(box.x + box.w, canvas.width);
  const top = Math.max(box.y, 0);
  const bottom = Math.min(box.y + box.h, canvas.height);
  const painted: Array<{ x: number; y: number; w: number; h: number }> = [];
  for (const overlay of [...(await page.locator('nav.quick button').all()), ...(await page.locator('.dialogue').all())]) {
    const r = await overlay.boundingBox();
    if (r !== null) {
      painted.push({ x: r.x - canvas.x, y: r.y - canvas.y, w: r.width, h: r.height });
    }
  }
  const clear = (x: number, y: number): boolean => painted.every((r) => x < r.x - 2 || x >= r.x + r.w + 2 || y < r.y - 2 || y >= r.y + r.h + 2);
  const points: Array<[number, number]> = [];
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      const x = Math.round(left + ((col + 0.5) / 3) * (right - left));
      const y = Math.round(top + ((row + 0.5) / 3) * (bottom - top));
      if (clear(x, y)) {
        points.push([x, y]);
      }
    }
  }
  if (right - left < 4 || bottom - top < 4 || points.length < 4) {
    throw new Error(`fixture shape absent: ${points.length} points of the member's box ${JSON.stringify(box)} show on a ${canvas.width}x${canvas.height} stage`);
  }
  return points;
}

test('animation: the lamp flickers in live mode', async ({ page }) => {
  test.setTimeout(300_000);
  // Asserted first, in Node (F13): the built lighthouse rig lists a flicker of its own sheet. A tree without SH9's C4
  // fails here, before a browser is opened.
  const decoded = decodeAssetManifest(JSON.parse(readFileSync(path.join(CLIENT_DIR, 'src', 'story-gen', 'free', 'ch3.assets.json'), 'utf8')));
  if (!decoded.ok) {
    throw new Error("fixture shape absent: ch3's manifest does not decode");
  }
  const manifest = decoded.value;
  const rigs = decodeShotRigs(manifest.shots);
  const rig = rigs.ok ? rigs.value.get(LIGHTHOUSE) : undefined;
  if (rig === undefined) {
    throw new Error(`fixture shape absent: ch3's manifest has no rig ${LIGHTHOUSE}`);
  }
  expect(rig.ambient.map((a) => a.kind), "the built lighthouse rig's ambient kinds").toContain('flicker');
  const flicker = rig.ambient.find((a): a is Extract<AmbientRig, { readonly kind: 'flicker' }> => a.kind === 'flicker');
  if (flicker === undefined) {
    throw new Error('fixture shape absent: the flicker member to sample');
  }
  expect(flicker.member.file, "the flicker member's own file").toBe('sheet/lighthouse');
  // How the executor places a member's plate box on this chapter (executor.ts `placeBackdrop` / `drawAmbient`).
  const legacy = chapterRigs(manifest) === null;

  await launch(page, UID_FLICKER);
  await start(page);
  await page.evaluate(() => (window as unknown as AnimationWindow).__novelDebug?.setAnimation('live'));
  // The baseline is measured, never assumed: once the kit has landed on the shore, nothing is registered there.
  await expect.poll(async () => (await sceneOf(page)).motion, { timeout: LINE_MS, message: 'the motion kit ready on the shore' }).toBe('ready');
  const baseline = (await sceneOf(page)).ambientSources ?? 0;

  // `reachLine` keys a pick by the choice set's FIRST option's line id (helpers.ts), so the lighthouse is the second
  // option of the shore's `c001`.
  await reachLine(page, LIGHTHOUSE_LINE, { 'ch3.shore.c001': 1 });
  await atRest(page);
  await expect
    .poll(async () => (await sceneOf(page)).ambientSources ?? 0, { timeout: LINE_MS, message: "the lamp's flicker registered on the lighthouse shot" })
    .toBeGreaterThanOrEqual(1);
  const up = (await sceneOf(page)).ambientSources ?? 0;
  expect(up, 'the ambient sources the lighthouse shot added').toBeGreaterThan(baseline);

  // Only the flicker may change a sample: no preview left to sharpen, nothing loading or tweening, and every point
  // inside the member's own box.
  await expect.poll(async () => (await sceneOf(page)).previews, { timeout: LINE_MS, message: 'no preview left' }).toBe(0);
  await atRest(page);
  const stage = await stageBox(page);
  const box = memberStageBox(rig, flicker.member.at, stage, legacy);
  const points = await shownPoints(page, box);
  const frames = (await sceneOf(page)).ambientFrames ?? 0;
  const rounds: Rgba[][] = [];
  for (let round = 0; round < 3; round += 1) {
    if (round > 0) {
      await pause(page, FLICKER_GAP_MS);
    }
    rounds.push(await readPoints(page, points));
  }
  const after = await sceneOf(page);
  expect(movedBetween(rounds), "a pixel inside the flicker member's box changed between two rounds").toBe(true);

  // The shot leaves: the tower's exit into the fog gallery, whose bg lists no ambient kind of its own.
  await enterBeacon(page);
  await walk(page, 'tower', 'to_gallery', 'fog_gallery', 'to_fog', 'ch3');
  // The release witness is measured IN THE DESTINATION (fix r2 G1): the fog gallery's own count on its first arrival
  // against its own count on a second one, with the shot staged and left in between. `up` is a GLOBAL counter
  // (render-loop.ts `sources.size`: a drive, a face and a prop-loop source included), so a drop read against it hides a
  // leaked source under a large `up` and reddens a destination that registers as many sources of its own - the shape
  // SH11 builds, in a file SH11 may not edit. Two reads in one room need no `up` at all: a source that outlives its
  // shot is registered again when the shot is staged again and outlives it again, so the destination's count grows and
  // the equality reddens.
  const gone = await settledSources(page, 'the ambient sources after the shot left');
  await walk(page, 'fog_gallery', 'to_tower', 'tower', 'to_gallery', 'ch3');
  // The shot is staged again on the way back, so its own sources are on the loop again: without this the equality
  // below could hold with nothing staged in between. A floor on the scene's global ambient-source count read
  // while the shot is staged again, never a comparison with the destination's count.
  // Today that floor is the non-vacuity guard of `again === gone`: the destination registers 0 sources of its own, so a
  // count of 1 or more means the shot's own sources were back on the loop while it was staged again. It goes inert the
  // moment the destination registers >= 1 source of its own - the shape SH11 builds - because the poll reads the loop's
  // global count (render-loop.ts `sources.size`) and a correct product may then clear the floor for its own reasons.
  // What still carries the proof when it is inert: the staging by `walk` (it asserts the destination hotspot) and the
  // destination-measured equality `again === gone`. Neither a false red nor a missed leak follows: a leaked source is
  // registered again when the shot is staged again and outlives it again, so the destination's count grows and the
  // equality reddens. The stated one-shot-leak limit (RULING 226 (h)) is unchanged and stays a recorded remainder.
  await expect
    .poll(async () => (await sceneOf(page)).ambientSources ?? 0, { timeout: LINE_MS, message: 'the shot staged again on the way back' })
    .toBeGreaterThanOrEqual(1);
  await walk(page, 'tower', 'to_gallery', 'fog_gallery', 'to_fog', 'ch3');
  const again = await settledSources(page, 'the ambient sources on a second arrival in the fog gallery');
  expect(again, 'the fog gallery registers the same sources on a second arrival').toBe(gone);
  console.log(`SH9 release: the fog gallery's own sources ${gone} on the first arrival -> ${again} on the second, with the shot staged and left in between`);
  console.log(
    `SH9 flicker: ambient sources ${baseline} on the shore -> ${up} at ${LIGHTHOUSE_LINE} -> ${gone} in the fog gallery; ` +
      `${points.length} points in the member's box ${JSON.stringify(box)} on a ${stage.w}x${stage.h} stage, ${rounds.length} rounds ${FLICKER_GAP_MS} ms apart; ` +
      `ambient frames ${frames} -> ${after.ambientFrames ?? 'none'} (a witness, never the proof)`,
  );
});

