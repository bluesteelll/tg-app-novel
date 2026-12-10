// Source points were measured on the room artwork. The live room button bounds are deliberately not used to aim.
import type { Page } from '@playwright/test';
import { t } from '../src/i18n/index.ts';
import {
  atRest, enterBeacon, enterManor, expect, hotspot, launch, playerCode, puzzleFrame, reachLine, solveCode, test,
  type E2eWindow,
} from './helpers.ts';

async function tapPainting(page: Page, [x, y]: readonly [number, number]): Promise<void> {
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
  await page.touchscreen.tap(sx, sy);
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
