// Lever Y's e2e (cut_r2.md §3.2 as amended by RULING 134): the yields runtime is a chunk of its own, requested by the
// first yield trigger and never at session creation, and a resume onto an explore yield shows the room the runtime
// builds. The chunk is named from the e2e build's manifest (not by pattern), so a build without it fails these specs
// instead of passing vacuously. `lineShown` IS a trigger (app/yields.ts), so a plain start requests the chunk at its
// first line's reveal end: the first test walks a fresh document resumed onto an explore yield, where
// `restore(at !== null)` is the first trigger and no line is revealed before it, and the third is a window assertion
// (no chunk request from launch until the first line is on screen), which is why this file sets no reduced motion.
import type { APIRequestContext, Page } from '@playwright/test';

import { t, type UiKey } from '../src/i18n/index.ts';
import { decodeSave } from '../src/story/save-codec.ts';
import {
  catalogTitle,
  chunkFile,
  devToken,
  enterManor,
  events,
  expect,
  hotspot,
  launch,
  scriptRequests,
  tapHotspot,
  test,
  walk,
  type E2eWindow,
} from './helpers.ts';

const ru = (key: UiKey, params?: Readonly<Record<string, string | number>>): string => t('ru', key, params);

const LINE_MS = 30_000;
/** The facade's chunk, by its source key in `dist-e2e/.vite/manifest.json`. */
const YIELD_RUNTIME = 'src/app/yield-runtime.ts';
const chunkPath = (): string => `/${chunkFile(YIELD_RUNTIME)}`;

const startButton = (page: Page) => page.locator('[data-story="manor"]').getByRole('button', { name: ru('stories.start') });
const resumeButton = (page: Page) => page.getByRole('button', { name: ru('tap.continue_story', { story: catalogTitle('manor') }) });
const firstLine = (page: Page) => page.locator('.dialogue[data-line-id]');
/** The bar's leave control, shown only in a view: `explore.inView` (ui/explore/ExploreView.svelte). */
const leave = (page: Page) => page.getByRole('button', { name: ru('explore.room_back'), exact: true });

/** Whether the Telegram BackButton shows: its last `web_app_setup_back_button` call (none yet: hidden). */
async function backShown(page: Page): Promise<boolean> {
  const last = (await events(page)).filter((e) => e.type === 'web_app_setup_back_button').at(-1);
  const data: unknown = last?.data;
  return typeof data === 'object' && data !== null && Reflect.get(data, 'is_visible') === true;
}

/** The props the stage draws now, by id (`__novelDebug.propRects`). */
const propsOnStage = (page: Page): Promise<string[]> =>
  page.evaluate(() => ((window as unknown as E2eWindow).__novelDebug?.propRects() ?? []).map((r) => r.prop));

/** The room of the server's `auto` of the manor for dev user `uid`, or null while there is none. */
async function autoRoom(request: APIRequestContext, uid: number): Promise<string | null> {
  const res = await request.get('/api/saves/manor/auto', { headers: { Authorization: `Bearer ${await devToken(request, uid)}` } });
  if (res.status() === 404) {
    return null;
  }
  expect(res.status(), 'GET /api/saves/manor/auto').toBe(200);
  const full = (await res.json()) as { body: string };
  const body = decodeSave(full.body);
  if (!body.ok) {
    throw new Error(`the server's auto does not decode: ${body.error.detail}`);
  }
  return body.value.world.room;
}

test('the yield-runtime chunk is first requested by the first yield trigger, never at session creation', async ({ page }) => {
  test.setTimeout(180_000);
  const uid = 9931;
  await launch(page, uid);
  await startButton(page).tap();
  await enterManor(page); // the yield's own autosave
  // A fresh document: its module map and its session are new, so the chunk's first request here is this walk's own.
  const scripts = scriptRequests(page, chunkPath());
  await launch(page, uid);
  await expect(resumeButton(page), 'Home offers the save').toBeVisible({ timeout: LINE_MS });
  expect(scripts(), 'no chunk request at Home, before a session exists').toBe(0);
  await resumeButton(page).tap();
  await expect(hotspot(page, 'hall', 'to_study'), 'the resumed yield opens its section').toBeVisible({ timeout: LINE_MS });
  // `restore(at !== null)` requested it, the resume's own first trigger; `ahead` and `onYield` find it in flight.
  expect(scripts(), 'one request, from the first yield trigger').toBe(1);
  await expect(firstLine(page), 'no line was revealed before it, so lineShown was not the trigger').toBeHidden();
});

test("a resume onto a yield still shows the room's props", async ({ page, request }) => {
  test.setTimeout(180_000);
  const uid = 9932;
  await launch(page, uid);
  await startButton(page).tap();
  await enterManor(page);
  await walk(page, 'hall', 'to_study', 'study', 'to_hall');
  // The study is the resumed room: its autosave (the dirty effect's) must have reached the server first.
  await expect.poll(() => autoRoom(request, uid), { timeout: LINE_MS, message: "the server's auto: the study" }).toBe('study');
  await launch(page, uid); // a fresh document, resumed onto the yield
  await expect(resumeButton(page)).toBeVisible({ timeout: LINE_MS });
  await resumeButton(page).tap();
  await expect(hotspot(page, 'study', 'to_hall'), 'the resumed room is the study').toBeVisible({ timeout: LINE_MS });
  // The room's props come from the runtime's room batch: `roomFor` answered null before the chunk landed, so the
  // facade's pre-load answer cost the room nothing. The study holds the medal and the letter, the drawer is shut.
  await expect
    .poll(async () => (await propsOnStage(page)).sort(), { timeout: LINE_MS, message: "the study's props" })
    .toEqual(['medal_sun', 'note']);
  // The resume is an `admit` route, which clears the path (explore/controller.ts `walk`): a plain resumed room has
  // no root-back and is no view, so the BackButton stays hidden and the bar's leave control absent.
  await expect.poll(() => backShown(page), { timeout: LINE_MS, message: 'no root-back in a resumed room' }).toBe(false);
  await expect(leave(page), 'no leave control in a plain room').toBeHidden();
  // Both states are the runtime's own, live after the chunk landed: the desk view of the resumed room arms them.
  await tapHotspot(page, 'study', 'to_desk');
  await expect(leave(page), 'the view shows the leave control').toBeVisible({ timeout: LINE_MS });
  await expect.poll(() => backShown(page), { timeout: LINE_MS, message: 'the root-back in the view' }).toBe(true);
});

test('a plain start requests no yield-runtime chunk before its first line', async ({ page }) => {
  test.setTimeout(120_000);
  const scripts = scriptRequests(page, chunkPath());
  await launch(page, 9933);
  await expect(startButton(page)).toBeVisible({ timeout: LINE_MS });
  expect(scripts(), 'no chunk request at Home').toBe(0);
  await startButton(page).tap();
  // The boundary scene-env.spec.ts observes: the first line on screen. The reveal is timed (no reduced motion in this
  // file), so `lineShown` - the trigger - fires at its end, after this read.
  await page.waitForFunction(() => {
    const box = document.querySelector<HTMLElement>('.dialogue');
    return box !== null && !box.hidden && box.getAttribute('data-line-id') !== null;
  });
  expect(scripts(), 'no chunk request before the first line is on screen').toBe(0);
  // The positive control: the reveal's end is `lineShown`, which requests it.
  await expect.poll(() => scripts(), { timeout: LINE_MS, message: 'the chunk at the reveal end' }).toBe(1);
});
