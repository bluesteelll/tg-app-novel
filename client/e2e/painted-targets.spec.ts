// Source points were measured on the room artwork. The live room button bounds are deliberately not used to aim.
import type { Page } from '@playwright/test';
import { searchFills } from '../scripts/story/puzzles/grid.ts';
import { searchPaths } from '../scripts/story/puzzles/path.ts';
import { t } from '../src/i18n/index.ts';
import { GRID_RULES } from '../src/puzzles/rules/grid.ts';
import { PATH_RULES } from '../src/puzzles/rules/path.ts';
import { decodeSave } from '../src/story/save-codec.ts';
import {
  atRest, catalogTitle, devToken, enterBeacon, enterManor, expect, hotspot, launch, playerCode, puzzleFrame, reachLine, solveCode, stagePixel, test, worldOf,
  type E2eWindow,
} from './helpers.ts';

async function paintingPoint(page: Page, [x, y]: readonly [number, number]) {
  await atRest(page);
  const box = await page.locator('canvas').boundingBox();
  const viewport = page.viewportSize();
  if (box === null || viewport === null) {
    throw new Error('the painted scene or its viewport is absent');
  }
  const scale = Math.max(box.width / 1080, box.height / 2048);
  const sx = box.x + (box.width - 1080 * scale) / 2 + x * scale;
  const sy = box.y + (box.height - 2048 * scale) / 2 + y * scale;
  expect(sx, 'the painted point is inside the visible canvas').toBeGreaterThan(box.x);
  expect(sx).toBeLessThan(Math.min(box.x + box.width, viewport.width));
  expect(sy).toBeGreaterThan(box.y);
  expect(sy).toBeLessThan(Math.min(box.y + box.height, viewport.height));
  return { x: sx, y: sy, canvas: box };
}

async function tapPainting(page: Page, point: readonly [number, number]): Promise<void> {
  const { x, y } = await paintingPoint(page, point);
  await page.touchscreen.tap(x, y);
}

async function start(page: Page, uid: number, story: 'manor' | 'tide'): Promise<void> {
  await launch(page, uid);
  await page.locator(`[data-story="${story}"]`).getByRole('button', { name: t('ru', 'stories.start'), exact: true }).tap();
}

function back(page: Page): Promise<void> {
  return page.evaluate(() => (window as unknown as E2eWindow).__tgMock.pressBack());
}

async function resize(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  // Telegram reports its stable viewport independently of the browser window.
  await page.evaluate((h) => (window as unknown as E2eWindow).__tgMock.setViewport(h), height);
  await expect.poll(async () => Math.round((await page.locator('canvas').boundingBox())?.height ?? 0)).toBe(height);
}

test('painted targets: manor doorways and the same drawer in both views respond to the artwork', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await start(page, 9821, 'manor');
  await enterManor(page);
  const studyDoor = hotspot(page, 'hall', 'to_study');
  await expect(studyDoor.locator('svg')).toHaveCount(0);
  // The old icon was in the middle of unbroken floor.
  await tapPainting(page, [221, 1510]);
  await atRest(page);
  await expect(studyDoor).toBeVisible();

  await tapPainting(page, [185, 1020]);
  await expect(hotspot(page, 'study', 'drawer')).toBeVisible();
  const drawer = puzzleFrame(page, 'drawer');
  await tapPainting(page, [630, 1420]); // The dark knee space under the desktop.
  await atRest(page);
  await expect(drawer).toBeHidden();
  await expect(hotspot(page, 'study', 'to_desk')).toBeVisible();
  await tapPainting(page, [619, 1104]);
  await expect(drawer).toBeVisible();
  await back(page);
  await expect(drawer).toBeHidden();

  await tapPainting(page, [685, 965]);
  const leaveCloseView = page.locator('[data-cue="view-leave"]');
  await expect(leaveCloseView).toBeVisible();
  await tapPainting(page, [595, 954]);
  await expect(drawer).toBeVisible();
  await solveCode(page, 'drawer', await playerCode(page, 'drawer'));
  await expect(leaveCloseView).toBeVisible();
  await expect(page.locator('[data-cue="ribbon-item"][data-cue-item="medal_moon"]')).toBeVisible();
  await tapPainting(page, [595, 954]);
  await atRest(page);
  await expect(drawer).toBeHidden();

  await leaveCloseView.tap();
  await expect(hotspot(page, 'study', 'to_hall')).toBeVisible();
  await tapPainting(page, [230, 599]);
  await expect(studyDoor).toBeVisible();
  await tapPainting(page, [932, 1140]);
  await reachLine(page, 'ch1.manor_cellar_voice.v007');
  await page.locator('.dialogue .tap').tap();
  await expect(hotspot(page, 'cellar', 'to_hall')).toBeVisible();
  await tapPainting(page, [208, 1460]);
  await expect(studyDoor).toBeVisible();
  await tapPainting(page, [596, 1055]);
  await expect(page.locator('.lock')).toBeVisible();
});

test('painted targets: tower passages and distinct lighthouse devices open by touching their art', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await start(page, 9822, 'tide');
  await enterBeacon(page);
  const lampStairs = hotspot(page, 'tower', 'to_lamp', 'ch3');
  await tapPainting(page, [494, 1518]);
  await atRest(page);
  await expect(lampStairs).toBeVisible();
  await tapPainting(page, [685, 1020]);
  await expect(puzzleFrame(page, 'chart', 'ch3')).toBeVisible();
  await back(page);
  await expect(lampStairs).toBeVisible();
  await tapPainting(page, [891, 771]);
  await expect(page.locator('.lock')).toBeVisible();
  await back(page);
  await expect(lampStairs).toBeVisible();

  await tapPainting(page, [682, 774]);
  await expect(page.locator('[data-cue="ribbon-item"][data-cue-item="fuse"]')).toBeVisible();
  await tapPainting(page, [396, 728]);
  await expect(hotspot(page, 'lamp_room', 'to_tower', 'ch3')).toBeVisible();
  await tapPainting(page, [199, 1018]);
  await expect(puzzleFrame(page, 'dial', 'ch3')).toBeVisible();
  await back(page);
  await expect(hotspot(page, 'lamp_room', 'to_cabinet', 'ch3')).toBeVisible();
  await tapPainting(page, [852, 816]);
  await expect(puzzleFrame(page, 'cabinet', 'ch3')).toBeVisible();
  await back(page);
  await expect(hotspot(page, 'lamp_room', 'to_tower', 'ch3')).toBeVisible();
  await resize(page, 320, 490);
  await tapPainting(page, [460, 1370]);
  await expect(lampStairs).toBeVisible();
  await resize(page, 390, 844);
  await tapPainting(page, [209, 1080]);

  const galleryExit = hotspot(page, 'fog_gallery', 'to_tower', 'ch3');
  await expect(galleryExit).toBeVisible();
  await tapPainting(page, [680, 1045]);
  await atRest(page);
  await expect(galleryExit).toBeVisible();
  await tapPainting(page, [619, 795]);
  await expect(puzzleFrame(page, 'fog_bells', 'ch3')).toBeVisible();
  await back(page);
  await expect(galleryExit).toBeVisible();
  await tapPainting(page, [757, 1270]);
  await expect(puzzleFrame(page, 'shrine_bells', 'ch3')).toBeVisible();
  await back(page);
  await expect(galleryExit).toBeVisible();
  await tapPainting(page, [226, 1030]);
  await expect(lampStairs).toBeVisible();
});

const FEED = [1, 0, 4, 8, 9, 10, 6, 2, 3, 7, 11];
const CALIBRATION = [3, 2, 1, 2, 1, 3, 1, 3, 2];
const GALLERY_HATCH = [840, 1510] as const;
const ribbon = (page: Page, item: string) => page.locator(`[data-cue="ribbon-item"][data-cue-item="${item}"]`);
const registerHotspot = (page: Page, room: string, id: string) => hotspot(page, room, id, 'ch3');
const registerFrame = (page: Page, id: string) => puzzleFrame(page, id, 'ch3');

async function enterRegister(page: Page, uid: number): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await start(page, uid, 'tide');
  await enterBeacon(page);
  await tapPainting(page, [682, 774]);
  await expect(page.locator('[data-cue-item="fuse"]')).toBeVisible();
  await tapPainting(page, [209, 1080]);
  await expect(hotspot(page, 'fog_gallery', 'to_tower', 'ch3')).toBeVisible();
  await tapPainting(page, GALLERY_HATCH);
  await expect(page.locator('.dialogue'), 'the painted deck hatch opens the instrument passage')
    .toHaveAttribute('data-line-id', 'ch3.register_enter.e001');
  await reachLine(page, 'ch3.register_enter.e001');
  await page.locator('.dialogue .tap').tap();
  await expect(registerHotspot(page, 'register_gallery', 'recorder')).toBeVisible();
}

async function leaveView(page: Page): Promise<void> {
  await atRest(page);
  await page.locator('[data-cue="view-leave"]').tap();
}

async function enterRecorder(page: Page): Promise<void> {
  await expect(registerHotspot(page, 'register_gallery', 'recorder')).toBeVisible();
  await tapPainting(page, [325, 757]);
  await expect(registerHotspot(page, 'tide_station', 'feed_wheel')).toBeVisible();
}

async function enterOptics(page: Page): Promise<void> {
  await expect(registerHotspot(page, 'register_lamp', 'optical_box')).toBeVisible();
  await tapPainting(page, [447, 956]);
  await expect(registerHotspot(page, 'signal_station', 'shutters')).toBeVisible();
}

async function galleryToOptics(page: Page): Promise<void> {
  await expect(registerHotspot(page, 'register_gallery', 'to_lamp')).toBeVisible();
  await tapPainting(page, [237, 1050]);
  await enterOptics(page);
}

async function opticsToGallery(page: Page): Promise<void> {
  await leaveView(page);
  await expect(registerHotspot(page, 'register_lamp', 'to_gallery')).toBeVisible();
  await tapPainting(page, [445, 1380]);
  await expect(registerHotspot(page, 'register_gallery', 'back_hatch')).toBeVisible();
}

async function feedStrip(page: Page): Promise<void> {
  await enterRecorder(page);
  await tapPainting(page, [833, 1023]);
  const frame = registerFrame(page, 'paper_feed');
  await expect(frame).toBeVisible();
  const surface = frame.locator('[data-cue-gesture="path-stroke"]');
  const box = await surface.boundingBox();
  if (box === null) throw new Error('The paper feed has no drawing surface');
  for (const cell of FEED) {
    await page.touchscreen.tap(box.x + (cell % 4 + 0.5) * box.width / 4, box.y + (Math.floor(cell / 4) + 0.5) * box.height / 3);
  }
  await expect(frame).toBeHidden();
  await expect(ribbon(page, 'punched_strip')).toBeVisible();
  await tapPainting(page, [490, 942]);
  await expect(page.locator('.toast').filter({ hasText: 'под тремя — ровный ход на 2' })).toBeVisible();
  await leaveView(page);
}

async function fit(page: Page, item: string, point: readonly [number, number]): Promise<void> {
  const token = ribbon(page, item);
  await atRest(page);
  await token.tap();
  await expect(token).toHaveAttribute('aria-pressed', 'true');
  await tapPainting(page, point);
  await expect(token).toBeHidden();
}

async function setShutters(page: Page, tryWrong: boolean): Promise<void> {
  await galleryToOptics(page);
  await tapPainting(page, [831, 1162]);
  await expect(page.locator('.toast').filter({ hasText: 'подъём на отметке 2 — ставь 3' })).toBeVisible();
  await fit(page, 'punched_strip', [540, 936]);
  const frame = registerFrame(page, 'shutter_index');
  await expect(frame).toBeVisible();
  if (tryWrong) {
    const attempt = page.waitForResponse(r => r.url().endsWith('/api/puzzles/ch3.shutter_index/attempts') && r.request().method() === 'POST');
    await frame.getByRole('button', { name: t('ru', 'puzzle.try') }).tap();
    expect(await (await attempt).json()).toMatchObject({ correct: false, solved: false });
    await expect(frame).toBeVisible();
    await expect(ribbon(page, 'registration_comb')).toBeHidden();
  }
  await solveCode(page, 'shutter_index', [2, 4, 5], 'ch3');
  await expect(ribbon(page, 'registration_comb')).toBeVisible();
}

async function fitComb(page: Page): Promise<void> {
  await opticsToGallery(page);
  await enterRecorder(page);
  // The strip is in the shutters, but its source marks can still be read.
  await tapPainting(page, [490, 942]);
  await expect(page.locator('.toast').filter({ hasText: 'под тремя — ровный ход на 2' })).toBeVisible();
  await fit(page, 'registration_comb', [560, 1213]);
  await expect(registerFrame(page, 'trace_register')).toBeVisible();
}

async function developStrip(page: Page): Promise<void> {
  const frame = registerFrame(page, 'trace_register');
  for (const [i, digit] of CALIBRATION.entries()) {
    const cell = frame.locator(`[data-cue="grid-cell"][data-cue-index="${i}"]`);
    if (await cell.isDisabled()) {
      await expect(cell).toHaveText(String(digit));
    } else {
      await cell.tap();
      await frame.locator(`[data-cue="grid-symbol"][data-cue-index="${digit}"]`).tap();
    }
  }
  await expect(frame).toBeHidden();
  await expect(ribbon(page, 'developed_strip')).toBeVisible();
  await leaveView(page);
  await galleryToOptics(page);
}

async function originalExit(page: Page): Promise<void> {
  await tapPainting(page, GALLERY_HATCH);
  await expect(page.locator('.dialogue'), 'the return hatch opens from its painted center')
    .toHaveAttribute('data-line-id', 'ch3.register_return.e001');
  await reachLine(page, 'ch3.register_return.e001');
  await page.locator('.dialogue .tap').tap();
  await expect(registerHotspot(page, 'fog_gallery', 'to_tower')).toBeVisible();
  await expect(ribbon(page, 'fuse')).toBeVisible();
  await tapPainting(page, [226, 1030]);
  await expect(registerHotspot(page, 'tower', 'leave')).toBeVisible();
  await tapPainting(page, [912, 1040]);
  await reachLine(page, 'ch3.lighthouse_stairs.t011');
}

function drawnNotes(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as E2eWindow).__novelDebug?.propRects().filter(p => p.prop === 'note').length ?? 0);
}

async function compactRegister(page: Page): Promise<void> {
  await resize(page, 320, 490);
  await page.evaluate(() => (window as unknown as E2eWindow).__tgMock.setSafeArea(
    { top: 0, bottom: 34, left: 0, right: 0 }, { top: 0, bottom: 0, left: 0, right: 0 },
  ));
}

test('register route restores the missing watch from both instrument panels', async ({ page }) => {
  test.setTimeout(180_000);
  await enterRegister(page, 9823);
  await compactRegister(page);
  await feedStrip(page);
  await setShutters(page, false);
  await fitComb(page);
  await developStrip(page);
  await atRest(page);
  const copy = registerHotspot(page, 'signal_station', 'carbon_copy');
  await expect(copy).toBeHidden();
  expect(await drawnNotes(page)).toBe(0);
  const { x, y, canvas } = await paintingPoint(page, [740, 1390]);
  const drawerPixel = () => stagePixel(page, Math.round(x - canvas.x), Math.round(y - canvas.y));
  const [bareRed] = await drawerPixel();
  await fit(page, 'developed_strip', [451, 1194]);
  await expect(copy).toBeVisible();
  await expect.poll(() => drawnNotes(page)).toBe(1);
  await expect(ribbon(page, 'fuse')).toBeVisible();
  await tapPainting(page, [740, 1390]);
  await expect(copy).toBeHidden();
  await expect.poll(() => drawnNotes(page)).toBe(1);
  // The actual paper is pale against the dark drawer, including after its separate take target disappears.
  await expect.poll(async () => (await drawerPixel())[0] - bareRed).toBeGreaterThan(70);
  await leaveView(page);
  await enterOptics(page);
  await expect(copy).toBeHidden();
  await expect.poll(() => drawnNotes(page)).toBe(1);
  await expect.poll(async () => (await drawerPixel())[0] - bareRed).toBeGreaterThan(70);
  await atRest(page);
  await page.locator('[data-cue="bar-inventory"]').tap();
  await page.getByRole('tab', { name: t('ru', 'inv.files') }).tap();
  const entry = page.getByRole('button', { name: 'Запись сменного смотрителя', exact: true });
  await expect(entry).toHaveCount(1);
  await entry.tap();
  await expect(page.locator('.reader')).toContainText('последняя рыбацкая лодка');
  await expect(page.locator('.reader')).toContainText('У деда у каждой двойки был длинный хвост');
  await page.locator('[data-cue="doc-close"]').tap();
  await back(page);
  await expect(page.locator('.inventory')).toBeHidden();
  await opticsToGallery(page);
  await originalExit(page);
});

test('register refuses an empty shutter mount and the wrong item, and the detour stays optional', async ({ page }) => {
  test.setTimeout(180_000);
  await enterRegister(page, 9824);
  await galleryToOptics(page);
  await tapPainting(page, [540, 936]);
  await expect(page.locator('.lock .locked')).toContainText('перфорированную ленту');
  await page.locator('[data-cue="lock-item"][data-cue-item="fuse"]').tap();
  await expect(page.locator('.lock [role="alert"]')).toHaveText(t('ru', 'lock.no_fit'));
  await expect(page.locator('.lock .slot.filled')).toHaveCount(0);
  await expect(registerFrame(page, 'shutter_index')).toBeHidden();
  await back(page);
  await expect(ribbon(page, 'fuse')).toBeVisible();
  await expect(registerHotspot(page, 'signal_station', 'carbon_copy')).toBeHidden();
  await opticsToGallery(page);
  await compactRegister(page);
  await feedStrip(page);
  await expect(ribbon(page, 'fuse')).toBeVisible();
  await expect(ribbon(page, 'punched_strip')).toBeVisible();
  await originalExit(page);
});

test('register retries an incorrect shutter setting and resumes the fitted comb with the beacon fuse', async ({ page, request }) => {
  test.setTimeout(180_000);
  const uid = 9825;
  await enterRegister(page, uid);
  await feedStrip(page);
  await setShutters(page, true);
  await fitComb(page);
  await back(page);
  await expect(registerFrame(page, 'trace_register')).toBeHidden();
  const auth = { Authorization: 'Bearer ' + await devToken(request, uid) };
  await page.evaluate(() => (window as unknown as E2eWindow).__tgMock.minimize());
  await expect.poll(async () => {
    const res = await request.get('/api/saves/tide/auto', { headers: auth });
    if (res.status() === 404) return null;
    expect(res.status()).toBe(200);
    const save = decodeSave((await res.json() as { body: string }).body);
    if (!save.ok) throw new Error(save.error.detail);
    return save.value.world;
  }).toMatchObject({
    section: 'tide_register', room: 'tide_station', held: ['fuse'],
    slots: { 'tide_station.comb_guide': ['registration_comb'] },
    puzzles: { shutter_index: { outcome: 'solved' } },
  });
  await page.evaluate(() => (window as unknown as E2eWindow).__tgMock.restore());
  await page.reload();
  await page.getByRole('button', { name: t('ru', 'tap.continue_story', { story: catalogTitle('tide') }) }).tap();
  await expect(registerHotspot(page, 'tide_station', 'comb_guide')).toBeVisible();
  await expect(ribbon(page, 'fuse')).toBeVisible();
  await expect(ribbon(page, 'registration_comb')).toBeHidden();
  await tapPainting(page, [560, 1213]);
  await expect(registerFrame(page, 'trace_register')).toBeVisible();
  await developStrip(page);
  await fit(page, 'developed_strip', [451, 1194]);
  await tapPainting(page, [740, 1390]);
  await expect(registerHotspot(page, 'signal_station', 'carbon_copy')).toBeHidden();
});

test('register has a single feed path and calibration fill', () => {
  const { paper_feed, trace_register, shutter_index } = worldOf('ch3').puzzles;
  const path = PATH_RULES.decodeParams(paper_feed?.params);
  const grid = GRID_RULES.decodeParams(trace_register?.params);
  if (!path.ok || !grid.ok) throw new Error('Missing or malformed lighthouse register');
  expect(searchPaths(path.value)).toMatchObject({ complete: true, paths: [FEED] });
  expect(searchFills(grid.value)).toMatchObject({ complete: true, fills: [CALIBRATION] });
  expect(paper_feed?.solution).toEqual(FEED);
  expect(trace_register?.solution).toEqual(CALIBRATION);
  expect(shutter_index?.solution).toEqual([2, 4, 5]);
});
