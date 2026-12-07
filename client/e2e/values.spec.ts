// GM6c4's values e2e (the C4 cut): the drawer's code is the player's own, shown by the diary the cellar gives and never
// read from the world file; a failing values route masks it behind the Retry prompt; another player's code does not open
// the drawer. ch1's texts are read in Node (the story gate has checked the file's shape).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { APIRequestContext, Locator, Page } from '@playwright/test';

import { t } from '../src/i18n/index.ts';
import { vt } from '../src/i18n/values.ts';
import { VALUE_MASK } from '../src/world/values.ts';
import {
  atRest,
  devToken,
  enterManor,
  events,
  expect,
  itemName,
  launch,
  playerCode,
  puzzleFrame,
  reachLine,
  solveCode,
  take,
  tapHotspot,
  test,
  walk,
  type E2eWindow,
} from './helpers.ts';

const LINE_MS = 30_000;
/** helpers.ts's step bound. */
const STEP_MS = 20_000;
const STORY_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'story');

/** What this file reads of ch1's world: a document's title and the drawer's answer shape. */
type Ch1World = {
  docs: Record<string, { title: { ru: string } }>;
  puzzles: Record<string, { params: { dials?: number }; solution?: number[] }>;
};

const world = JSON.parse(readFileSync(path.join(STORY_DIR, 'ch1', 'world.json'), 'utf8')) as Ch1World;

/** A document's title in Russian: its button in the inventory's documents tab. */
function docTitle(id: string): string {
  const title = world.docs[id]?.title.ru;
  if (title === undefined) {
    throw new Error('world.json has no document ' + id);
  }
  return title;
}

/** The drawer's dials: the length of its code, so the mask is the runtime's own (`VALUE_MASK` per entry). */
function dials(): number {
  const n = world.puzzles.drawer?.params.dials;
  if (n === undefined) {
    throw new Error('world.json has no drawer dials');
  }
  return n;
}

/** One dev user per test; the third test's foreign candidates are tried in order (see its comment). */
const UID_DIARY = 10001;
const UID_FAILING = 10002;
const UID_OWN = 10003;
const UID_FOREIGN = [10004, 10005, 10006, 10007] as const;

/** The values route's path, as a page's request url carries it. */
const VALUES_URL = /\/api\/chapters\/[^/]+\/values$/;
/** The drawer's attempt route, as a page's response url carries it. */
const ATTEMPT_URL = /\/api\/puzzles\/ch1\.drawer\/attempts$/;

/** The manor card's Start, then the first line. */
async function startManor(page: Page): Promise<void> {
  const start = page.locator('[data-story="manor"]').getByRole('button', { name: t('ru', 'stories.start') });
  await expect(start).toBeVisible();
  await start.tap();
  await expect(page.locator('.dialogue[data-line-id]')).toBeVisible({ timeout: LINE_MS });
}

/** From the hall into the cellar with the diary taken: the cellar's own voice plays on the way in. */
async function toCellarDiary(page: Page): Promise<void> {
  await enterManor(page);
  await tapHotspot(page, 'hall', 'to_cellar'); // the cellar's onEnter: the voice
  await reachLine(page, 'ch1.manor_cellar_voice.v007');
  await page.locator('.dialogue .tap').tap(); // `# explore: manor`: back in the cellar
  await take(page, 'cellar', 'diary');
}

/** The inventory's documents tab with the diary open in the reader: the reader's article. */
async function openDiary(page: Page): Promise<Locator> {
  await atRest(page);
  await page.getByRole('button', { name: t('ru', 'explore.bar_inventory') }).tap();
  const sheet = page.locator('.sheet[data-cue-panel="inventory"]');
  await expect(sheet).toBeVisible({ timeout: STEP_MS });
  await sheet.getByRole('tab', { name: t('ru', 'inv.files') }).tap();
  await sheet.getByRole('button', { name: docTitle('diary'), exact: true }).tap();
  const reader = page.locator('.sheet[data-cue-panel="document"] .reader');
  await expect(reader).toBeVisible({ timeout: STEP_MS });
  return reader;
}

/** Whether the BackButton shows: its last `web_app_setup_back_button` call (none yet: hidden). */
async function backShown(page: Page): Promise<boolean> {
  const last = (await events(page)).filter((e) => e.type === 'web_app_setup_back_button').at(-1);
  const data: unknown = last?.data;
  return typeof data === 'object' && data !== null && Reflect.get(data, 'is_visible') === true;
}

/** The reader closed and the inventory left through Back, so the rooms answer again. */
async function closeReader(page: Page): Promise<void> {
  await page.locator('.reader button[data-cue="doc-close"]').tap();
  await expect(page.locator('.sheet[data-cue-panel="document"]')).toHaveCount(0, { timeout: STEP_MS });
  await expect.poll(() => backShown(page), { timeout: STEP_MS, message: 'Back closes the inventory' }).toBe(true);
  await page.evaluate(() => (window as unknown as E2eWindow).__tgMock.pressBack());
  await expect(page.locator('.sheet[data-cue-panel="inventory"]')).toHaveCount(0, { timeout: STEP_MS });
}

/** helpers.ts's dial stepping (each dial stepped up to its digit), without the Try: a code that must not open the lock. */
async function dial(frame: Locator, code: readonly number[]): Promise<void> {
  for (const [i, want] of code.entries()) {
    const d = frame.locator('.dial').nth(i);
    const digit = d.locator('.digit');
    await expect(digit).toBeVisible({ timeout: STEP_MS });
    for (let n = 0; n < 10 && Number(await digit.textContent()) !== want; n++) {
      const before = await digit.textContent();
      await d.getByRole('button', { name: t('ru', 'puzzle.dial_up') }).tap();
      await expect(digit).not.toHaveText(before ?? '');
    }
    await expect(digit).toHaveText(String(want));
  }
}

/** A dev user's own drawer code, as the server answers that user: `GET /api/chapters/ch1/values` with their own token. */
async function codeOf(request: APIRequestContext, uid: number): Promise<number[]> {
  const auth = { Authorization: 'Bearer ' + (await devToken(request, uid)) };
  const res = await request.get('/api/chapters/ch1/values', { headers: auth });
  expect(res.status(), 'GET /api/chapters/ch1/values for ' + uid).toBe(200);
  const body: unknown = await res.json();
  const values: unknown = typeof body === 'object' && body !== null ? Reflect.get(body, 'values') : undefined;
  const entry: unknown = typeof values === 'object' && values !== null ? Reflect.get(values, 'drawer') : undefined;
  const code: unknown = typeof entry === 'object' && entry !== null ? Reflect.get(entry, 'value') : undefined;
  if (!Array.isArray(code) || !code.every((digit) => typeof digit === 'number')) {
    throw new Error('the values answer of ' + uid + ' holds no drawer code');
  }
  return code as number[];
}

test("values: the diary shows the player's own code and it opens the drawer", async ({ page }) => {
  test.setTimeout(240_000);
  // The world file carries no code for the drawer: the player's own values answer is the only source (principle 0).
  expect(world.puzzles.drawer?.solution, 'a static drawer code in the world file').toBeUndefined();
  await launch(page, UID_DIARY);
  await startManor(page);
  await toCellarDiary(page);
  const code = await playerCode(page, 'drawer');
  expect(code, 'one digit per dial').toHaveLength(dials());
  const reader = await openDiary(page);
  await expect(reader.locator('h2.title')).toHaveText(docTitle('diary'));
  const spans = reader.locator('p span[data-value]');
  await expect(spans, 'the diary renders the code as one value run').toHaveCount(1);
  await expect(spans).toHaveText(code.join(''));
  await closeReader(page);
  // The code the diary showed opens this player's drawer: its moon medal is in the inventory.
  await walk(page, 'cellar', 'to_hall', 'hall', 'to_study');
  await walk(page, 'hall', 'to_study', 'study', 'to_hall');
  await tapHotspot(page, 'study', 'drawer');
  await solveCode(page, 'drawer', code);
  await atRest(page);
  await page.getByRole('button', { name: t('ru', 'explore.bar_inventory') }).tap();
  await expect(page.locator('.inventory .name', { hasText: itemName('medal_moon') })).toBeVisible({ timeout: STEP_MS });
});

test('values: a failing values route masks the code and Retry shows it', async ({ page }) => {
  test.setTimeout(240_000);
  // Every values request fails until the Retry is tapped, so no automatic refetch can settle the entry first. The
  // first one is HELD until the diary is open: the prompt follows the store's own `failing()` (yields.ts `syncPrompt`)
  // and its toast band covers the inventory's tab row, so the documents tab answers only while no prompt is up. The
  // hold stays far inside the app's own request timeout (api/http.ts REQUEST_TIMEOUT_MS = 20 s).
  let failing = true;
  let fail: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (fail = resolve));
  await page.route(VALUES_URL, async (route) => {
    if (!failing) {
      await route.fallback();
      return;
    }
    await held;
    await route.abort('failed');
  });
  await launch(page, UID_FAILING);
  await startManor(page);
  await toCellarDiary(page);
  const reader = await openDiary(page);
  const spans = reader.locator('p span[data-value]');
  await expect(spans, 'the masked code is still one value run').toHaveCount(1);
  await expect(spans).toHaveText(VALUE_MASK.repeat(dials()));
  // The held request fails: the entry is failed, the prompt goes up, and the open diary keeps the mask.
  fail();
  const prompt = page.locator('.toast[data-variant="prompt"]');
  await expect(prompt, 'the Retry prompt').toBeVisible({ timeout: STEP_MS });
  await expect(prompt.locator('[data-toast-text]')).toHaveText(vt('ru', 'values.failed'));
  await expect(spans, 'the failing route masks the code').toHaveText(VALUE_MASK.repeat(dials()));
  // Retry re-issues the failed request; the route answers now, and the open diary shows this player's code.
  failing = false;
  await prompt.getByRole('button', { name: vt('ru', 'values.retry') }).tap();
  await expect(prompt, 'the prompt leaves at the tap').toHaveCount(0, { timeout: STEP_MS });
  await expect(spans).toHaveText((await playerCode(page, 'drawer')).join(''));
});

test("values: another player's code does not open the drawer", async ({ page, request }) => {
  test.setTimeout(240_000);
  await launch(page, UID_OWN);
  await startManor(page);
  await enterManor(page);
  const own = await playerCode(page, 'drawer');
  // The codes are drawn per player, so two dev users can hold the same one: the pair is retried with a fresh uid, and a
  // file that finds no differing pair skips with its reason (never a silent pass).
  let foreign: number[] | null = null;
  for (const uid of UID_FOREIGN) {
    const code = await codeOf(request, uid);
    if (code.join('') !== own.join('')) {
      foreign = code;
      break;
    }
  }
  test.skip(foreign === null, 'every candidate uid drew this player\'s own code, so no foreign code can be tried');
  if (foreign === null) {
    return;
  }
  await walk(page, 'hall', 'to_study', 'study', 'to_hall');
  await tapHotspot(page, 'study', 'drawer');
  const frame = puzzleFrame(page, 'drawer');
  await expect(frame).toBeVisible({ timeout: STEP_MS });
  await dial(frame, foreign);
  const answered = page.waitForResponse((r) => r.request().method() === 'POST' && ATTEMPT_URL.test(new URL(r.url()).pathname));
  await frame.getByRole('button', { name: t('ru', 'puzzle.try') }).tap();
  const res = await answered;
  expect(res.status(), "the foreign code's attempt").toBe(200);
  const body = (await res.json()) as { correct: boolean; solved: boolean };
  expect([body.correct, body.solved], "another player's code solves nothing here").toEqual([false, false]);
  await expect(frame, 'the drawer stays locked').toBeVisible({ timeout: STEP_MS });
  // The frame covers the room, so the bar's inventory button is inert under it (App.svelte:75 `ui.puzzle.covers`).
  // Back closes the exploration puzzle (mechanics.spec.ts's X8), and the room answers again.
  await page.evaluate(() => (window as unknown as E2eWindow).__tgMock.pressBack());
  await expect(frame, 'Back closed the frame').toBeHidden({ timeout: STEP_MS });
  await atRest(page);
  await page.getByRole('button', { name: t('ru', 'explore.bar_inventory') }).tap();
  // The sheet itself, so the negative below reads an open inventory and not a closed one (openDiary's locator).
  await expect(page.locator('.sheet[data-cue-panel="inventory"]'), 'the inventory opened').toBeVisible({ timeout: STEP_MS });
  await expect(page.locator('.inventory .name', { hasText: itemName('medal_moon') }), 'the drawer gave nothing').toHaveCount(0, { timeout: STEP_MS });
});
