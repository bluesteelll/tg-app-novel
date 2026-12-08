// GM6c4's values e2e (the C4 cut): the drawer's code is the player's own, shown by the diary the cellar gives and never
// read from the world file; a failing values route masks it behind the Retry prompt; another player's code does not open
// the drawer. ch1's texts are read in Node (the story gate has checked the file's shape).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { APIRequestContext, Locator, Page } from '@playwright/test';

import { cover, ROOM_SOURCE, toStage } from '../src/geom/cover.ts';
import { t } from '../src/i18n/index.ts';
import { vt } from '../src/i18n/values.ts';
import type { Rect } from '../src/story/staging.ts';
import { VALUE_MASK } from '../src/world/values.ts';
import {
  atRest,
  debugStats,
  devToken,
  enterManor,
  events,
  expect,
  hotspot,
  itemName,
  labels,
  launch,
  playerCode,
  puzzleFrame,
  reachLine,
  solveCode,
  take,
  tapHotspot,
  test,
  walk,
  type DebugStats,
  type E2eWindow,
  type NovelDebug,
} from './helpers.ts';

const LINE_MS = 30_000;
/** helpers.ts's step bound. */
const STEP_MS = 20_000;
const STORY_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'story');

/** A room's label as the world file declares it (the story gate has checked the file's shape). */
type Ch1Label = { id: string; rect: Rect; text: { ru: string } };

/** What this file reads of ch1's world: a document's title, the drawer's answer shape and the cellar's label. */
type Ch1World = {
  docs: Record<string, { title: { ru: string } }>;
  puzzles: Record<string, { params: { dials?: number }; solution?: number[] }>;
  sections: { manor: { rooms: Record<string, { labels?: readonly Ch1Label[] }> } };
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
/** GM6d2's three label tests: one dev user each. */
const UID_LABEL = 10008;
const UID_LOSS = 10009;
const UID_MASKED = 10010;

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

/** From the hall into the cellar: its own voice plays on the way in, then the room answers again. */
async function toCellar(page: Page): Promise<void> {
  await tapHotspot(page, 'hall', 'to_cellar'); // the cellar's onEnter: the voice
  await reachLine(page, 'ch1.manor_cellar_voice.v007');
  await page.locator('.dialogue .tap').tap(); // `# explore: manor`: back in the cellar
  await expect(hotspot(page, 'cellar', 'to_hall')).toBeVisible({ timeout: STEP_MS });
}

/** From the hall into the cellar with the diary taken. */
async function toCellarDiary(page: Page): Promise<void> {
  await enterManor(page);
  await toCellar(page);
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

// ---------------------------------------------------------------------------------------------------------------
// GM6d2's label e2e (the C6 cut): the cellar's `drawer_code` label through the production mount. It rides the room's
// own background at the canonical rect, it shows the player's own code, it survives a hard context loss and is
// released when the room is left, and its masked state shimmers until the values route answers.

/** A stage rebuild after a hard context loss: the app rebuilds at `activated` (scene-env.spec.ts's bound). */
const REBUILD_MS = 30_000;

/** One read of a drawn label: its box in page px, its node's world alpha, the box of the anchor it rides and the frame's transitions. */
type LabelRead = {
  id: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  alpha: number;
  anchor: { x: number; y: number; w: number; h: number };
  /** `activeTimelines` on the frame of the read: 0 while no batch transition runs. */
  timelines: number;
};

/** `__novelDebug` with the two switches this file needs beside `labels()` (app/game.ts's DebugHook). */
type LabelDebug = NovelDebug & {
  forceContextLoss(mode?: 'restorable' | 'hard'): void;
  setAnimation(mode: 'live' | 'frozen'): void;
};
/** The page's globals this section reads, with the sampler the first test installs. */
type LabelWindow = E2eWindow & { __novelDebug?: LabelDebug; __labelSamples?: LabelRead[]; __labelSampling?: boolean };

/** The scene's counters this section reads (`SceneStats`), beside the fields helpers.ts declares. */
type LabelStats = DebugStats['scene'] & {
  labels?: number;
  labelBytes?: number;
  labelLoops?: number;
  ambientFrames?: number;
  rebuilds?: number;
};

async function sceneStats(page: Page): Promise<LabelStats> {
  return (await debugStats(page)).scene as LabelStats;
}

/** The stage canvas's box in page px: the space `__novelDebug.labels()` reads in. */
async function stageBox(page: Page): Promise<{ x: number; y: number; w: number; h: number }> {
  return page.locator('canvas').evaluate((canvas) => {
    const r = canvas.getBoundingClientRect();
    return { x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height };
  });
}

/** `got` against `want`, within one CSS px. */
function near(got: number, want: number): boolean {
  return Math.abs(got - want) <= 1;
}

/** The cellar's `drawer_code` label: its id, its canonical rect and its Russian line, from the world file. */
function cellarLabel(): Ch1Label {
  const label = world.sections.manor.rooms['cellar']?.labels?.find((l) => l.id === 'drawer_code');
  if (label === undefined) {
    throw new Error('world.json has no drawer_code label in the cellar');
  }
  return label;
}

/** The label's line with this player's own code in it: the values store renders `$code(drawer)` as the digits. */
function shownLabel(code: readonly number[]): string {
  return cellarLabel().text.ru.replace('$code(drawer)', code.join(''));
}

/** The label's line while the values route has not answered: one mask per dial. */
function maskedLabel(): string {
  return cellarLabel().text.ru.replace('$code(drawer)', VALUE_MASK.repeat(dials()));
}

/** The player's own drawer code, once the page's own values answer has arrived. */
async function codeWhenAnswered(page: Page): Promise<number[]> {
  let code: number[] | null = null;
  await expect
    .poll(
      async () => {
        try {
          code = await playerCode(page, 'drawer');
          return true;
        } catch {
          return false;
        }
      },
      { timeout: STEP_MS, message: "the page's own values answer" },
    )
    .toBe(true);
  if (code === null) {
    throw new Error('the values answer never arrived');
  }
  return code;
}

/** Samples `__novelDebug.labels()` on every animation frame from now on, in order, into the page's `__labelSamples`. */
async function sampleLabels(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as LabelWindow;
    const samples: LabelRead[] = [];
    w.__labelSamples = samples;
    w.__labelSampling = true;
    const tick = (): void => {
      if (w.__labelSampling !== true) {
        return;
      }
      // A label rides its anchor's fades, so a frame's read is kept with the transitions running on it.
      const timelines = w.__novelDebug?.stats().scene.activeTimelines ?? -1;
      for (const l of w.__novelDebug?.labels() ?? []) {
        samples.push({ ...l, timelines });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/** Stops the sampler and returns every read it took, in order. */
async function stopSampling(page: Page): Promise<LabelRead[]> {
  return page.evaluate(() => {
    const w = window as unknown as LabelWindow;
    w.__labelSampling = false;
    return w.__labelSamples ?? [];
  });
}

test("values: the cellar's label rides its anchor and shows the code", async ({ page }) => {
  test.setTimeout(240_000);
  const label = cellarLabel();
  const [x, y, w, h] = label.rect;
  await launch(page, UID_LABEL);
  await startManor(page);
  await enterManor(page);
  // The player's own code is known before the cellar is entered, so the label is drawn once and unmasked.
  const code = await codeWhenAnswered(page);
  // The e2e build freezes the faces and the ambient sources by default (SH7 D8); this test reads a drawn frame.
  await page.evaluate(() => (window as unknown as LabelWindow).__novelDebug?.setAnimation('live'));
  expect(await labels(page), 'the hall draws no label').toEqual([]);
  await sampleLabels(page);
  await toCellar(page);
  await atRest(page);
  const samples = await stopSampling(page);
  expect(samples.length, 'the sampler read the label').toBeGreaterThan(0);
  const stage = await stageBox(page);
  const c = cover({ w: stage.w, h: stage.h }, ROOM_SOURCE);
  // Every sample, in one pass: the one label, inside its anchor, at the canonical rect's offset and size from that
  // anchor - and opaque on every frame with no transition running. A label rides its anchor's own alpha: the door's
  // dip attaches it at the black point at alpha 1 (the executor's `syncLabels(..., 0)` under an fx overlay), and the
  // explore resume's `scene:stage` breath dips the root's `motion` node to 0.88 and back over 600 ms while that
  // batch's timeline runs (`scene-motions.ts` BREATH_ALPHA / HALF_MS) - so a frame with a transition may read whatever
  // the anchor fades to, and only a frame at rest is judged.
  const broken = (s: LabelRead): string | undefined => {
    if (s.id !== label.id) {
      return `a label '${s.id}' on the stage`;
    }
    const inside = s.x >= s.anchor.x - 1 && s.y >= s.anchor.y - 1 && s.x + s.w <= s.anchor.x + s.anchor.w + 1 && s.y + s.h <= s.anchor.y + s.anchor.h + 1;
    if (!inside) {
      return `the label at ${s.x},${s.y} (${s.w}x${s.h}) outside its anchor ${s.anchor.x},${s.anchor.y} (${s.anchor.w}x${s.anchor.h})`;
    }
    if (!near(s.x - s.anchor.x, x * c.scale)) {
      return `the label's x ${s.x - s.anchor.x} against its anchor, not ${x * c.scale}`;
    }
    if (!near(s.y - s.anchor.y, y * c.scale)) {
      return `the label's y ${s.y - s.anchor.y} against its anchor, not ${y * c.scale}`;
    }
    if (!near(s.w, w * c.scale)) {
      return `the label's width ${s.w}, not ${w * c.scale}`;
    }
    if (!near(s.h, h * c.scale)) {
      return `the label's height ${s.h}, not ${h * c.scale}`;
    }
    if (s.timelines === 0 && s.alpha < 0.99) {
      return `the label's node alpha ${s.alpha} with no transition running`;
    }
    return undefined;
  };
  let firstBad: string | undefined;
  let lowest = 1;
  let rested = 0;
  for (const s of samples) {
    firstBad = broken(s) ?? firstBad;
    lowest = Math.min(lowest, s.alpha);
    rested += s.timelines === 0 ? 1 : 0;
  }
  expect(firstBad, `every one of the ${samples.length} samples rides its anchor at the canonical rect, opaque on each of the ${rested} frames with no transition running (the lowest alpha read was ${lowest})`).toBeUndefined();
  // At rest: this player's own code, at the canonical rect under the stage's cover.
  const rest = await labels(page);
  expect(rest.map((l) => l.id), 'the cellar draws its one label').toEqual([label.id]);
  const drawn = rest[0];
  expect(drawn?.text, "the label shows this player's own code").toBe(shownLabel(code));
  expect(drawn?.alpha ?? 0, 'the label is opaque at rest').toBeGreaterThanOrEqual(0.99);
  const want = toStage(label.rect, c);
  expect(near((drawn?.x ?? 0) - stage.x, want.x), "the label's x under cover()").toBe(true);
  expect(near((drawn?.y ?? 0) - stage.y, want.y), "the label's y under cover()").toBe(true);
  expect(near(drawn?.w ?? 0, want.w), "the label's width under cover()").toBe(true);
  expect(near(drawn?.h ?? 0, want.h), "the label's height under cover()").toBe(true);
});

test('values: a label survives a hard context loss', async ({ page }) => {
  test.setTimeout(240_000);
  const label = cellarLabel();
  await launch(page, UID_LOSS);
  await startManor(page);
  await enterManor(page);
  const code = await codeWhenAnswered(page);
  await toCellar(page);
  await atRest(page);
  const before = await labels(page);
  expect(before.map((l) => l.id), 'the cellar draws its one label').toEqual([label.id]);
  expect(before[0]?.text, "the label shows this player's own code").toBe(shownLabel(code));
  expect((await sceneStats(page)).labelBytes ?? 0, 'the label texture is counted').toBeGreaterThan(0);
  // A hard loss: nothing restores it, so `activated` rebuilds the stage and the model takes its record again.
  const seen = await page.locator('canvas').evaluate(
    (canvas) =>
      new Promise<string[]>((resolve) => {
        const got: string[] = [];
        canvas.addEventListener('webglcontextlost', () => got.push('lost'), { once: true });
        canvas.addEventListener('webglcontextrestored', () => got.push('restored'), { once: true });
        (window as unknown as LabelWindow).__novelDebug?.forceContextLoss('hard');
        setTimeout(() => resolve([...got]), 1_000);
      }),
  );
  expect(seen, 'the hard loss landed and nothing restored it within 1 s').toEqual(['lost']);
  await page.evaluate(() => {
    const mock = (window as unknown as E2eWindow).__tgMock;
    mock.minimize();
    mock.restore();
  });
  await expect
    .poll(async () => (await sceneStats(page)).rebuilds ?? 0, { timeout: REBUILD_MS, message: 'activated rebuilt the stage' })
    .toBeGreaterThanOrEqual(1);
  await expect
    .poll(async () => (await labels(page)).map((l) => l.text), { timeout: STEP_MS, message: 'the label is drawn again' })
    .toEqual([shownLabel(code)]);
  expect((await sceneStats(page)).labelBytes ?? 0, 'the rebuilt stage holds the label texture').toBeGreaterThan(0);
  // Leaving the room releases the record: the cellar's background goes, and its label's view with it.
  await walk(page, 'cellar', 'to_hall', 'hall', 'to_cellar');
  await atRest(page);
  await expect
    .poll(async () => (await sceneStats(page)).labelBytes ?? 0, { timeout: STEP_MS, message: 'the label texture is released' })
    .toBe(0);
  expect(await labels(page), 'the hall draws no label').toEqual([]);
});

test('values: a masked label shimmers between batches', async ({ page }) => {
  test.setTimeout(240_000);
  const label = cellarLabel();
  // Every values request is held until the cellar is entered, then fails: the entry stays pending, so the label is
  // drawn masked and its shimmer source steps (per-player §6.3). Retry re-issues the request and the route answers.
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
  await launch(page, UID_MASKED);
  await startManor(page);
  await enterManor(page);
  await toCellar(page);
  await atRest(page);
  // The shimmer is an ambient source: the loop must run for it to step.
  await page.evaluate(() => (window as unknown as LabelWindow).__novelDebug?.setAnimation('live'));
  const masked = await labels(page);
  expect(masked.map((l) => l.id), 'the cellar draws its one label').toEqual([label.id]);
  expect(masked[0]?.text, 'the masked label').toBe(maskedLabel());
  const first = await sceneStats(page);
  expect([first.activeTimelines, first.labelLoops], 'no timeline, one shimmer loop').toEqual([0, 1]);
  await page.waitForTimeout(1_000);
  const second = await sceneStats(page);
  expect(second.ambientFrames ?? 0, 'the shimmer stepped between two reads 1 s apart').toBeGreaterThan(first.ambientFrames ?? 0);
  // The held request fails: the prompt goes up; Retry re-issues it, the route answers, and the label is redrawn.
  fail();
  const prompt = page.locator('.toast[data-variant="prompt"]');
  await expect(prompt, 'the Retry prompt').toBeVisible({ timeout: STEP_MS });
  failing = false;
  await prompt.getByRole('button', { name: vt('ru', 'values.retry') }).tap();
  await expect(prompt, 'the prompt leaves at the tap').toHaveCount(0, { timeout: STEP_MS });
  await expect
    .poll(async () => (await sceneStats(page)).labelLoops ?? -1, { timeout: STEP_MS, message: 'the shimmer loop is gone' })
    .toBe(0);
  const code = await playerCode(page, 'drawer');
  await expect
    .poll(async () => (await labels(page)).map((l) => l.text), { timeout: STEP_MS, message: 'the label shows the code' })
    .toEqual([shownLabel(code)]);
});
