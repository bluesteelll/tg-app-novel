// GM3s's mechanics e2e (engine plan §12 GM3s commit (4)): the cue stage plays the demo walk's cues on its layer. The
// stage's debug attributes (§8.6, written only under `__TG_MOCK__`, which the e2e build compiles in) are the evidence:
// `data-cues-played` (the last keys played), `data-cue-orphans` (cues no stage played) and `data-cue-fallbacks`
// (cues whose target was missing). The room layer's exit is RULINGS 195's fallback: the live root leaves the document
// at once and the stage plays its exit on the root's ghost, so the evidence is the order of the DOM records.
import type { APIRequestContext, Locator, Page } from '@playwright/test';

import { DEVICE_BAND_Y } from '../scripts/story/mechanics/devices.ts';
import { cover, ROOM_SOURCE, toStage } from '../src/geom/cover.ts';
import { t } from '../src/i18n/index.ts';
import { decodeSave } from '../src/story/save-codec.ts';
import {
  ANSWER_SETTLE_MS,
  atRest,
  catalogTitle,
  chunkFile,
  debugStats,
  devToken,
  enterBeacon,
  enterManor,
  events,
  expect,
  grantChapter,
  holdRequests,
  hotspot,
  hotspotLabel,
  itemName,
  launch,
  plantPending,
  playCh1ToGate,
  playerCode,
  puzzleFrame,
  reachLine,
  requests,
  solveCode,
  solveOrder,
  take,
  tapHotspot,
  test,
  walk,
  worldOf,
  worldSolutions,
} from './helpers.ts';
import type { E2eWindow, WorldJson } from './helpers.ts';

const LINE_MS = 30_000;
/** A cue plays one flush after its emit; its motion lasts at most a second (§8.4). */
const CUE_MS = 20_000;

const stage = (page: Page): Locator => page.locator('[data-cue-stage]');

/** The keys the stage played, oldest first (§8.6 `data-cues-played`). */
async function played(page: Page): Promise<string[]> {
  return ((await stage(page).getAttribute('data-cues-played')) ?? '').split(' ').filter((k) => k !== '');
}

/** A debug counter of the mounted stage; NaN when the stage is not mounted. */
async function counter(page: Page, name: 'data-cue-orphans' | 'data-cue-fallbacks'): Promise<number> {
  return Number(await stage(page).getAttribute(name));
}

/** The manor card's Start, then the first line. */
async function startManor(page: Page): Promise<void> {
  const start = page.locator('[data-story="manor"]').getByRole('button', { name: t('ru', 'stories.start') });
  await expect(start).toBeVisible();
  await start.tap();
  await expect(page.locator('.dialogue[data-line-id]')).toBeVisible({ timeout: LINE_MS });
}

/** The way out of the manor: the gate's order solved, then the open gate (`manor_out`, the section's leave). */
async function leaveManor(page: Page): Promise<void> {
  await solveOrder(page, 'gate', worldSolutions().gate);
  await tapHotspot(page, 'hall', 'gate');
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'move:leave played' }).toContain('move:leave');
}

type RootWatch = { readonly order: string[]; inertRoots: number };
type WatchWindow = Window & { __rootWatch?: RootWatch };

/**
 * Records, in order, a family root leaving the document, a root ghost added on the stage layer and that ghost
 * leaving; and counts each check that found an attached `[data-cue-root]` carrying `inert` (nothing outros now).
 */
function watchRoots(page: Page): Promise<void> {
  return page.evaluate(() => {
    const watch: RootWatch = { order: [], inertRoots: 0 };
    (window as WatchWindow).__rootWatch = watch;
    const holds = (n: Node, sel: string): boolean => n instanceof Element && (n.matches(sel) || n.querySelector(sel) !== null);
    new MutationObserver((records) => {
      for (const r of records) {
        r.removedNodes.forEach((n) => {
          if (holds(n, '[data-cue-root]')) {
            watch.order.push('root-removed');
          }
          if (holds(n, '.cue-root-ghost')) {
            watch.order.push('ghost-removed');
          }
        });
        r.addedNodes.forEach((n) => {
          if (holds(n, '.cue-root-ghost') && (n.parentElement?.closest('[data-cue-stage]') ?? null) !== null) {
            watch.order.push('ghost-added');
          }
        });
      }
      if (document.querySelector('[data-cue-root][inert]') !== null) {
        watch.inertRoots += 1;
      }
    }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['inert'] });
  });
}

const rootWatch = (page: Page): Promise<RootWatch | undefined> => page.evaluate(() => (window as WatchWindow).__rootWatch);

test('mechanics: a take plays its cue', async ({ page }) => {
  test.setTimeout(120_000);
  await launch(page, 9701);
  await startManor(page);
  await enterManor(page);
  await walk(page, 'hall', 'to_study', 'study', 'to_hall');
  await take(page, 'study', 'medal');
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the take played' }).toContain('fact:held:added');
});

test("mechanics: an event knot's start plays its cue and the room layer leaves with motion", async ({ page }) => {
  test.setTimeout(120_000);
  await launch(page, 9702);
  await startManor(page);
  await enterManor(page);
  await expect(stage(page), 'the cue stage is mounted before the tap').toBeAttached({ timeout: CUE_MS });
  await watchRoots(page);
  // The cellar's onEnter starts its voice knot: the rooms leave at the tap's flush.
  await tapHotspot(page, 'hall', 'to_cellar');
  await expect
    .poll(async () => (await rootWatch(page))?.order, { timeout: CUE_MS, message: 'the root left, then its ghost played and left' })
    .toEqual(['root-removed', 'ghost-added', 'ghost-removed']);
  expect((await rootWatch(page))?.inertRoots, 'no attached family root outros').toBe(0);
  await expect.poll(() => played(page), { timeout: CUE_MS, message: "the knot's start played" }).toContain('fact:story:added');
});

test('mechanics: a section leave plays move:leave', async ({ page }) => {
  test.setTimeout(240_000);
  await launch(page, 9703);
  await startManor(page);
  await playCh1ToGate(page);
  await leaveManor(page);
  await expect(page.locator('.dialogue[data-line-id^="ch1.manor_out."]'), 'the gate opened').toBeVisible({ timeout: LINE_MS });
});

test('mechanics: no cue is orphaned across the demo walk', async ({ page }) => {
  test.setTimeout(300_000);
  await launch(page, 9704);
  await startManor(page);
  // playCh1ToEnd's walk, read while the stage is mounted: once the leave played, and again before the END.
  await playCh1ToGate(page);
  await leaveManor(page);
  expect([await counter(page, 'data-cue-orphans'), await counter(page, 'data-cue-fallbacks')], 'orphans, fallbacks').toEqual([0, 0]);
  await reachLine(page, 'ch1.street.s018');
  expect([await counter(page, 'data-cue-orphans'), await counter(page, 'data-cue-fallbacks')], 'orphans, fallbacks').toEqual([0, 0]);
  await page.locator('.dialogue .tap').tap(); // END
});

// ---------------------------------------------------------------------------------------------------------------
// GM3u (engine plan §6.1 UI; RULINGS 226 Q2): the item ribbon's selection and a use, in the real client. Every locator
// of this test's own taps is scoped to the live explore root: a ghost on the stage layer carries no `data-cue*` and lives
// under `[data-cue-stage]`, so it never matches (Q62; the stage layer's `aria-hidden` is the other guard).

/** The live explore layer. */
const rooms = (page: Page): Locator => page.locator('.layer[data-cue-root]');
/** A held item's slot in the live ribbon. */
const ribbonSlot = (page: Page, item: string, ch: string = 'ch1'): Locator =>
  rooms(page).locator('[data-cue-ribbon]').getByRole('button', { name: itemName(item, ch), exact: true });
/** A hotspot of the current room, in the live layer. */
const liveHotspot = (page: Page, room: string, id: string): Locator =>
  rooms(page).getByRole('button', { name: hotspotLabel(room, id), exact: true });

test('mechanics: select a medal, tap the gate, its slot fills', async ({ page }) => {
  test.setTimeout(180_000);
  await launch(page, 9705);
  await startManor(page);
  await enterManor(page);
  await walk(page, 'hall', 'to_study', 'study', 'to_hall');
  await take(page, 'study', 'medal');
  await walk(page, 'study', 'to_hall', 'hall', 'gate');
  // The medal's slot selects it.
  const medal = ribbonSlot(page, 'medal_sun');
  await expect(medal).toBeVisible({ timeout: CUE_MS });
  await atRest(page);
  await medal.tap();
  await expect(medal).toHaveAttribute('aria-pressed', 'true');
  // A use the hall refuses (the inscription is a look with no rule for the medal, and ch1 writes no refusal text): the
  // UI's default words, and the selection put back. (Critique W2: the mechanics table is read here, inside the test, so
  // where it is absent this file still loads and only this test is red.)
  const { mechT } = await import('../src/i18n/mechanics.ts');
  await atRest(page);
  await liveHotspot(page, 'hall', 'inscription').tap();
  await expect(page.locator('.toast', { hasText: mechT('ru', 'mech.use_refused') })).toBeVisible({ timeout: CUE_MS });
  await expect(medal).toHaveAttribute('aria-pressed', 'false');
  // Selected again, the gate takes it into its first slot (the lock fit): the medal leaves the hands.
  await atRest(page);
  await medal.tap();
  await expect(medal).toHaveAttribute('aria-pressed', 'true');
  await atRest(page);
  await liveHotspot(page, 'hall', 'gate').tap();
  await expect(medal).toBeHidden({ timeout: CUE_MS });
  await expect
    .poll(() => played(page), { timeout: CUE_MS, message: 'the selection and the fill played' })
    .toEqual(expect.arrayContaining(['ui-state:select', 'ui-state:deselect', 'fact:slot:added']));
  // The gate again, nothing selected: its lock panel shows the medal in the first of its three slots.
  await atRest(page);
  await liveHotspot(page, 'hall', 'gate').tap();
  const slots = page.locator('.lock .slot');
  await expect(slots).toHaveCount(3, { timeout: CUE_MS });
  await expect(slots.nth(0)).toHaveClass(/\bfilled\b/);
  await expect(slots.nth(0).locator('.name')).toHaveText(itemName('medal_sun'));
  for (const i of [1, 2]) {
    await expect(slots.nth(i)).not.toHaveClass(/\bfilled\b/);
  }
  await expect(page.locator('.held-item', { hasText: itemName('medal_sun') })).toHaveCount(0);
  expect([await counter(page, 'data-cue-orphans'), await counter(page, 'data-cue-fallbacks')], 'orphans, fallbacks').toEqual([0, 0]);
});

// ---------------------------------------------------------------------------------------------------------------
// GM3p (engine plan §8.3, §8.5): the puzzle frame is a cue family. Its controls are found by their names (a ghost on
// the stage layer sits under the layer's `aria-hidden`, so a role locator never matches one).

/** ch2's carried values (memory.spec.ts's): the trust picks of ch1. */
const CH2_CARRY = { g_gate_forced: false, g_manor_trust: 2, g_manor_promise: true, g_tide_trust_keeper: 0 } as const;

/** The archive cabinet on its 1080 × 2048 painting. Test taps use the canvas, independently of hotspot layout. */
async function openArchiveCabinet(page: Page, request: APIRequestContext, uid: number, x: number, y: number): Promise<Locator> {
  await grantChapter(request, uid, 'chapter:ch2');
  await plantPending(request, uid, 'ch2', CH2_CARRY);
  await launch(page, uid);
  const resume = page.getByRole('button', { name: t('ru', 'tap.continue_story', { story: catalogTitle('manor') }) });
  await expect(resume).toBeVisible({ timeout: LINE_MS });
  await resume.tap();
  await reachLine(page, 'ch2.archive_cabinet.c012');
  await page.locator('.dialogue .tap').tap();
  const cabinet = hotspot(page, 'archive_inspection', 'cabinet', 'ch2');
  const frame = puzzleFrame(page, 'cabinet', 'ch2');
  await expect(cabinet).toBeVisible({ timeout: LINE_MS });
  await expect(frame).toBeHidden();
  await atRest(page);
  const box = await page.locator('canvas').boundingBox();
  if (box === null) throw new Error('archive canvas is missing');
  const scale = Math.max(box.width / 1080, box.height / 2048);
  const tap = (sx: number, sy: number) => page.touchscreen.tap(
    box.x + box.width / 2 + (sx - 540) * scale,
    box.y + box.height / 2 + (sy - 1024) * scale,
  );
  await tap(850, 1660); // bare flagstone at the cabinet's right foot, clear of the carried key ribbon
  await atRest(page);
  await expect(ribbonSlot(page, 'brass_key', 'ch2')).toHaveAttribute('aria-pressed', 'false');
  await expect(cabinet).toBeVisible();
  await expect(frame).toBeHidden();
  await tap(x, y);
  await expect(frame).toBeVisible({ timeout: LINE_MS });
  return frame;
}

test("mechanics: a linear puzzle's give-up ask and no play their cues", async ({ page, request }) => {
  test.setTimeout(180_000);
  const frame = await openArchiveCabinet(page, request, 9706, 540, 985); // brass dials
  const ask = frame.getByRole('button', { name: t('ru', 'puzzle.give_up'), exact: true });
  await ask.tap();
  const no = page.getByRole('button', { name: t('ru', 'saves.no'), exact: true });
  await expect(no).toBeVisible();
  await no.tap();
  await expect(ask, 'No keeps the frame and asks again').toBeVisible();
  await expect
    .poll(() => played(page), { timeout: CUE_MS, message: 'the ask and the no played' })
    .toEqual(expect.arrayContaining(['ui:give-up-ask', 'ui:give-up-no']));
  expect([await counter(page, 'data-cue-orphans'), await counter(page, 'data-cue-fallbacks')], 'orphans, fallbacks').toEqual([0, 0]);
  await ask.tap();
  await frame.getByRole('button', { name: t('ru', 'puzzle.give_up_yes'), exact: true }).tap();
  await expect(page.locator('.dialogue[data-line-id="ch2.archive_after.a002"]')).toBeVisible({ timeout: LINE_MS });
  await reachLine(page, 'ch2.archive_ashes.h001');
});

test('mechanics: tapping the archive cabinet plaque lets the player solve its original lock', async ({ page, request }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openArchiveCabinet(page, request, 9728, 692, 826); // plaque on the right door
  const solution = worldOf('ch2').puzzles.cabinet?.solution;
  if (solution === undefined) throw new Error('archive cabinet solution is missing');
  await solveCode(page, 'cabinet', solution, 'ch2');
  await expect(page.locator('.dialogue[data-line-id="ch2.archive_after.a001"]')).toBeVisible({ timeout: LINE_MS });
  await reachLine(page, 'ch2.archive_truth.t006');
});

test('mechanics: the archive cabinet keeps its three attempts when tapped on the left door', async ({ page, request }) => {
  test.setTimeout(180_000);
  const frame = await openArchiveCabinet(page, request, 9729, 418, 1210);
  const tryCode = frame.getByRole('button', { name: t('ru', 'puzzle.try'), exact: true });
  for (const left of [2, 1]) {
    await tryCode.tap(); // all three dials still read zero
    await expect(frame.getByText(t('ru', 'puzzle.attempts_left', { n: left }))).toBeVisible({ timeout: LINE_MS });
  }
  await tryCode.tap();
  await expect(page.locator('.dialogue[data-line-id="ch2.archive_after.a002"]')).toBeVisible({ timeout: LINE_MS });
});

/** The Telegram BackButton, pressed (the mock's native side). */
function pressBack(page: Page): Promise<void> {
  return page.evaluate(() => (window as unknown as E2eWindow).__tgMock.pressBack());
}

test('mechanics: a tap on the room right after a puzzle closes reaches the room', async ({ page }) => {
  test.setTimeout(180_000);
  await launch(page, 9707);
  await startManor(page);
  await enterManor(page);
  await walk(page, 'hall', 'to_study', 'study', 'to_hall');
  // The drawer's code lock, its attempt held at the network: Try with the dials at 0-0-0-0 (a wrong answer, later).
  const attempt = await holdRequests(page, '**/api/puzzles/*/attempts');
  await tapHotspot(page, 'study', 'drawer');
  const frame = puzzleFrame(page, 'drawer');
  await expect(frame).toBeVisible({ timeout: LINE_MS });
  await frame.getByRole('button', { name: t('ru', 'puzzle.try') }).tap();
  await attempt.requested;
  // X8: Back closes the exploration puzzle with the answer in flight; the frame goes at once, the room takes taps.
  await pressBack(page);
  await expect(frame).toBeHidden({ timeout: CUE_MS });
  // A tap on the study (W1: the drawer's own room, so the take lands on the room the hidden frame left): the medal is
  // taken while the attempt is still held.
  await take(page, 'study', 'medal');
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the take played' }).toContain('fact:held:added');
  // The answer arrives: a wrong attempt on a per-player drawer. The server counts that run, so the world counts no
  // attempt (the cue belongs to a static session's local count). Two witnesses, in order: the answer itself — only a
  // 2xx the page decodes reaches `port.answered` (session.ts), so a 409 `value_changed`, a 5xx or the request's own
  // timeout can never produce it — and then the settle Back deferred (`presence().puzzle` true to false).
  expect((await debugStats(page)).puzzle, 'the held answer keeps the session open').toBe(true);
  const answered = page.waitForResponse(
    (r) => r.request().method() === 'POST' && /\/api\/puzzles\/[^/]+\/attempts$/.test(new URL(r.url()).pathname),
  );
  await attempt.release();
  const res = await answered;
  expect(res.status(), "the late answer is the server's own").toBe(200);
  const body = (await res.json()) as Record<string, unknown>;
  expect(
    [typeof body.correct, typeof body.solved, typeof body.spent, body.attemptsLeft === null || typeof body.attemptsLeft === 'number'],
    'the answer is the shape the page decodes (decode.ts decodeAttemptResponse)',
  ).toEqual(['boolean', 'boolean', 'boolean', true]);
  expect([body.correct, body.solved], 'a wrong answer on a per-player drawer').toEqual([false, false]);
  await expect.poll(async () => (await debugStats(page)).puzzle, { timeout: CUE_MS, message: 'the late answer ended the session' }).toBe(false);
  await page.waitForTimeout(ANSWER_SETTLE_MS);
  expect(await played(page), 'the world counts no per-player attempt').not.toContain('fact:attempt:added');
  await expect(frame, 'no second frame').toBeHidden();
  expect([await counter(page, 'data-cue-orphans'), await counter(page, 'data-cue-fallbacks')], 'orphans, fallbacks').toEqual([0, 0]);
});

test('mechanics: the first puzzle of a page load holds a motion while its frame loads and slides in on its frame', async ({ page }) => {
  test.setTimeout(180_000);
  // The puzzle host's chunk held from the page's load (the yields prefetch it) until 1.5 s after the drawer's tap.
  const host = await holdRequests(page, `**/${chunkFile('src/ui/puzzles/PuzzleHost.svelte')}`);
  await launch(page, 9708);
  await startManor(page);
  await enterManor(page);
  await walk(page, 'hall', 'to_study', 'study', 'to_hall');
  await tapHotspot(page, 'study', 'drawer');
  await page.waitForTimeout(1500);
  await host.release();
  await expect(puzzleFrame(page, 'drawer')).toBeVisible({ timeout: LINE_MS });
  // The frame's load hold, its appearance on its own frame, then its type UI: in that order.
  const order = ['ui-state:waiting@puzzle', 'ui-state:waited@puzzle', 'ui-state:panel-open@puzzle', 'puzzle:opened'];
  await expect
    .poll(async () => (await played(page)).filter((k) => order.includes(k)), { timeout: CUE_MS, message: "the frame's hold, appearance and opening" })
    .toEqual(order);
  expect([await counter(page, 'data-cue-orphans'), await counter(page, 'data-cue-fallbacks')], 'orphans, fallbacks').toEqual([0, 0]);
});

test('mechanics: a hint ladder that cannot load plays its failure cue', async ({ page }) => {
  test.setTimeout(180_000);
  // The drawer's status request fails at the network: the ladder's first answer is its failure line.
  await page.route(/\/api\/puzzles\/ch1\.drawer\?/, (route) => route.abort());
  await launch(page, 9709);
  await startManor(page);
  await enterManor(page);
  await walk(page, 'hall', 'to_study', 'study', 'to_hall');
  await tapHotspot(page, 'study', 'drawer');
  const frame = puzzleFrame(page, 'drawer');
  await expect(frame).toBeVisible({ timeout: LINE_MS });
  await frame.getByRole('button', { name: t('ru', 'puzzle.hint'), exact: true }).tap();
  await expect(frame.getByRole('alert'), "the ladder's failure line").toHaveText(t('ru', 'hint.failed'), { timeout: CUE_MS });
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the failure played' }).toContain('puzzle:hint-failed');
  expect([await counter(page, 'data-cue-orphans'), await counter(page, 'data-cue-fallbacks')], 'orphans, fallbacks').toEqual([0, 0]);
});

// ---------------------------------------------------------------------------------------------------------------
// GM3b (engine plan §6.4): the drawer's open state is a picture of its own, and a room's state pictures are preloaded
// after its neighbours' backgrounds (RULINGS 246 W1). All three run at the default phone viewport, where one client
// px is one layout px.

/** helpers.ts's step bound. */
const STEP_MS = 20_000;

/** The props the stage draws now, by id, with their stage boxes (`__novelDebug.propRects`). */
const propRects = (page: Page): Promise<ReadonlyArray<{ prop: string; x: number; y: number; w: number; h: number }>> =>
  page.evaluate(() => (window as unknown as E2eWindow).__novelDebug?.propRects() ?? []);

/** The last wait of the views (`panel: null`) the stage played: a room or state batch's load hold. */
const lastWait = async (page: Page): Promise<string | undefined> =>
  (await played(page)).filter((k) => k === 'ui-state:waiting' || k === 'ui-state:waited').at(-1);

/**
 * Counts every request matching `url` from now on and, with `hold`, keeps each until `release()`. Routing disables the
 * HTTP cache (Playwright's `route`), so every fetch of the file is counted.
 */
async function counted(page: Page, url: string, hold = false): Promise<{ count(): number; release(): void }> {
  let n = 0;
  let open = (): void => undefined;
  const opened = hold ? new Promise<void>((resolve) => (open = resolve)) : Promise.resolve();
  await page.route(url, async (route) => {
    n += 1;
    await opened;
    await route.fallback();
  });
  return { count: () => n, release: () => open() };
}

/** `atRest` with the `held` loads allowed: no other load and no transition, on two reads 100 ms apart. */
async function settledWith(page: Page, held: () => number): Promise<void> {
  const still = async (): Promise<boolean> => {
    const s = (await debugStats(page)).scene;
    return s.pendingLoads === held() && s.activeTimelines === 0;
  };
  await expect
    .poll(async () => (await still()) && (await page.waitForTimeout(100).then(still)), {
      timeout: STEP_MS,
      message: 'the scene at rest but for the held loads',
    })
    .toBe(true);
}

/** helpers.ts's private `solveCode` (each dial stepped up to its digit, then Try): no wait on rest. */
async function solveDrawer(page: Page): Promise<void> {
  const frame = puzzleFrame(page, 'drawer');
  await expect(frame).toBeVisible({ timeout: STEP_MS });
  for (const [i, want] of (await playerCode(page, 'drawer')).entries()) {
    const dial = frame.locator('.dial').nth(i);
    const digit = dial.locator('.digit');
    await expect(digit).toBeVisible({ timeout: STEP_MS });
    for (let n = 0; n < 10 && Number(await digit.textContent()) !== want; n++) {
      const before = await digit.textContent();
      await dial.getByRole('button', { name: t('ru', 'puzzle.dial_up') }).tap();
      await expect(digit).not.toHaveText(before ?? '');
    }
    await expect(digit).toHaveText(String(want));
  }
  await frame.getByRole('button', { name: t('ru', 'puzzle.try') }).tap();
  await expect(frame).toBeHidden({ timeout: STEP_MS });
}

/** The open drawer's picture, drawn on the drawer's anchor: centred on the drawer's button (one box, cover-mapped). */
async function drawerOpenAtAnchor(page: Page): Promise<boolean> {
  const r = (await propRects(page)).find((x) => x.prop === 'drawer_open');
  const b = await hotspot(page, 'study', 'drawer').boundingBox();
  return r !== undefined && b !== null && Math.abs(r.x + r.w / 2 - (b.x + b.width / 2)) <= 1 && Math.abs(r.y + r.h / 2 - (b.y + b.height / 2)) <= 1;
}

test('mechanics: opening the drawer changes its picture at once', async ({ page }) => {
  test.setTimeout(180_000);
  await launch(page, 9710);
  await startManor(page);
  await enterManor(page);
  await walk(page, 'hall', 'to_study', 'study', 'to_hall');
  await tapHotspot(page, 'study', 'drawer');
  expect((await propRects(page)).map((r) => r.prop), 'the shut drawer draws nothing').not.toContain('drawer_open');
  await solveDrawer(page);
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the drawer solved' }).toContain('puzzle:solved');
  // The close-up out, then the state batch: the open drawer is drawn on the drawer's anchor with no room change.
  await expect.poll(() => drawerOpenAtAnchor(page), { timeout: CUE_MS, message: 'drawer_open at the drawer' }).toBe(true);
  expect(await counter(page, 'data-cue-fallbacks'), 'fallbacks').toBe(0);
});

test('mechanics: a state picture that loads holds a motion at its anchor', async ({ page }) => {
  test.setTimeout(180_000);
  // The open drawer's picture held from its first request (the study's `state:` preload) until 1.5 s after the solve.
  const open = await counted(page, '**/assets/prop-drawer_open-*', true);
  await launch(page, 9711);
  await startManor(page);
  await enterManor(page);
  await walk(page, 'hall', 'to_study', 'study', 'to_hall');
  // The study's batch is over and its preload holds the picture (cut addendum W1): a raw tap, so no wait on rest.
  await settledWith(page, open.count);
  await hotspot(page, 'study', 'drawer').tap();
  await solveDrawer(page);
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the drawer solved' }).toContain('puzzle:solved');
  await page.waitForTimeout(1000);
  expect(await lastWait(page), 'the state batch holds while its picture loads').toBe('ui-state:waiting');
  await page.waitForTimeout(500);
  open.release();
  await expect.poll(() => lastWait(page), { timeout: CUE_MS, message: 'the hold ends when the picture lands' }).toBe('ui-state:waited');
  await expect.poll(async () => (await propRects(page)).map((r) => r.prop), { timeout: CUE_MS, message: 'drawer_open drawn' }).toContain('drawer_open');
  expect(await counter(page, 'data-cue-fallbacks'), 'fallbacks').toBe(0);
});

test("mechanics: the cellar's background is preloaded in the hall after the study", async ({ page }) => {
  test.setTimeout(180_000);
  const cellar = await counted(page, '**/assets/bg-cellar-*');
  await launch(page, 9712);
  await startManor(page);
  await enterManor(page);
  await atRest(page);
  const live = [(await debugStats(page)).scene.liveBytes];
  await walk(page, 'hall', 'to_study', 'study', 'to_hall');
  await atRest(page);
  const inStudy = cellar.count();
  // Back in the hall: its neighbours' bgs come before the study's kept pictures, so the cellar's is admitted again.
  await walk(page, 'study', 'to_hall', 'hall', 'to_cellar');
  await atRest(page);
  live.push((await debugStats(page)).scene.liveBytes);
  console.log(`live texture bytes in the hall before and after the study: ${live.join(', ')}`);
  expect(cellar.count(), "the hall preloaded the cellar's background again").toBeGreaterThan(inStudy);
  const inHall = cellar.count();
  await tapHotspot(page, 'hall', 'to_cellar'); // the cellar's onEnter: the voice
  await reachLine(page, 'ch1.manor_cellar_voice.v007');
  expect(cellar.count(), 'the cellar joined the live record').toBe(inHall);
});

// ---------------------------------------------------------------------------------------------------------------
// GM4u (engine plan §6.3): ch1's study zooms into its desk, a view left by the BackButton or the bar's leave control.
// On committed content the zoom-in loads bg/room on tap; bg/hall stays resident under the legacy knot hold
// `preload:manor_arrive`, so the Back out of the desk loads nothing on tap (RULINGS 304). Every move waits on two
// rendered signals before any assertion or the next press: the target room's own control shown, then the move's cue
// played (its batch started, so `ensure` of its images has resolved) and the scene at rest (its transition over).

/** The bar's leave control, shown only in a view. */
const leave = (page: Page): Locator => page.getByRole('button', { name: t('ru', 'explore.room_back'), exact: true });

/** The last `move:*` key the stage played, or null. */
async function lastMove(page: Page): Promise<string | null> {
  return (await played(page)).filter((k) => k.startsWith('move:')).at(-1) ?? null;
}

/** The move's scene signal: its cue played (the batch started), then the scene at rest; the live texture bytes logged. */
async function moved(page: Page, key: string, live: number[]): Promise<void> {
  await expect.poll(() => lastMove(page), { timeout: CUE_MS, message: `${key} played` }).toBe(key);
  await atRest(page);
  live.push((await debugStats(page)).scene.liveBytes);
}

/** Whether the BackButton shows: its last `web_app_setup_back_button` call (none yet: hidden). */
async function backShown(page: Page): Promise<boolean> {
  const last = (await events(page)).filter((e) => e.type === 'web_app_setup_back_button').at(-1);
  const data: unknown = last?.data;
  return typeof data === 'object' && data !== null && Reflect.get(data, 'is_visible') === true;
}

function tgMock(page: Page, action: 'minimize' | 'restore'): Promise<void> {
  return page.evaluate((a) => (window as unknown as E2eWindow).__tgMock[a](), action);
}

/** The room of the server's `auto` of `story` for this user, or null while there is none. */
async function autoRoom(request: APIRequestContext, token: string, story: string = 'manor'): Promise<string | null> {
  const res = await request.get(`/api/saves/${story}/auto`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status() === 404) {
    return null;
  }
  expect(res.status(), `GET /api/saves/${story}/auto`).toBe(200);
  const full = (await res.json()) as { body: string };
  const body = decodeSave(full.body);
  if (!body.ok) {
    throw new Error(`the server's auto does not decode: ${body.error.detail}`);
  }
  return body.value.world.room;
}

/** The study from the hall, then the desk by its exit, each with both signals. */
async function intoDesk(page: Page, live: number[]): Promise<void> {
  await walk(page, 'hall', 'to_study', 'study', 'to_hall');
  await moved(page, 'move:walk', live);
  await expect(leave(page), 'no leave control in a plain room').toBeHidden();
  await expect.poll(() => backShown(page), { timeout: CUE_MS, message: 'Back walks to the hall' }).toBe(true);
  await tapHotspot(page, 'study', 'to_desk');
  await expect(leave(page)).toBeVisible({ timeout: STEP_MS });
  await moved(page, 'move:zoom-in', live);
  await expect(hotspot(page, 'study', 'to_hall'), "the study's doorway leaves with it").toBeHidden();
  await expect(hotspot(page, 'desk_view', 'drawer_face'), "the drawer is accessible in the close view").toBeVisible();
  await expect.poll(() => backShown(page), { timeout: CUE_MS, message: 'Back is offered in the view' }).toBe(true);
}

test('mechanics: zoom into the desk and back with the BackButton and with the leave control', async ({ page }) => {
  test.setTimeout(180_000);
  const live: number[] = [];
  await launch(page, 9713);
  await startManor(page);
  await enterManor(page);
  await intoDesk(page, live);
  // The BackButton leaves the view: one level up, to the study.
  await pressBack(page);
  await expect(hotspot(page, 'study', 'to_desk')).toBeVisible({ timeout: STEP_MS });
  await moved(page, 'move:zoom-out', live);
  await expect(leave(page)).toBeHidden();
  // The leave control makes the same move.
  await tapHotspot(page, 'study', 'to_desk');
  await expect(leave(page)).toBeVisible({ timeout: STEP_MS });
  await moved(page, 'move:zoom-in', live);
  await leave(page).tap();
  await expect(hotspot(page, 'study', 'to_desk')).toBeVisible({ timeout: STEP_MS });
  await moved(page, 'move:zoom-out', live);
  expect(await played(page), 'the press of the leave control').toContain('ui:view-leave');
  await expect(leave(page)).toBeHidden();
  // Back walks the path, not into the view: the hall, and no Back there.
  await pressBack(page);
  await expect(hotspot(page, 'hall', 'to_study')).toBeVisible({ timeout: STEP_MS });
  await moved(page, 'move:walk', live);
  await expect.poll(() => backShown(page), { timeout: CUE_MS, message: 'no Back in the hall' }).toBe(false);
  console.log(`live texture bytes after each move: ${live.join(', ')}`);
  // Each zoom-out by no exit lands on the study's exit into the desk (W1): no cue lost its target.
  expect([await counter(page, 'data-cue-orphans'), await counter(page, 'data-cue-fallbacks')], 'orphans, fallbacks').toEqual([0, 0]);
});

test('mechanics: a reload inside a view resumes there and offers Back', async ({ page, request }) => {
  test.setTimeout(180_000);
  const live: number[] = [];
  await launch(page, 9714);
  await startManor(page);
  await enterManor(page);
  await intoDesk(page, live);
  const token = await devToken(request, 9714);
  await tgMock(page, 'minimize'); // `deactivated` writes the autosave
  await expect.poll(() => autoRoom(request, token), { timeout: 10_000, message: "the server's auto: the desk" }).toBe('desk_view');
  await tgMock(page, 'restore');

  await page.reload();
  await page.getByRole('button', { name: t('ru', 'tap.continue_story', { story: catalogTitle('manor') }) }).tap();
  // The reload cleared the stage's ring: the resume's move is the page's first.
  await expect(leave(page)).toBeVisible({ timeout: LINE_MS });
  await moved(page, 'move:resume', live);
  await expect(hotspot(page, 'study', 'to_hall')).toBeHidden();
  await expect(hotspot(page, 'desk_view', 'drawer_face')).toBeVisible();
  await expect.poll(() => backShown(page), { timeout: CUE_MS, message: 'Back is offered in the resumed view' }).toBe(true);
  // Back leaves the view; the walked path is not saved, so the study offers no Back.
  await pressBack(page);
  await expect(hotspot(page, 'study', 'to_desk')).toBeVisible({ timeout: STEP_MS });
  await moved(page, 'move:zoom-out', live);
  await expect.poll(() => backShown(page), { timeout: CUE_MS, message: 'no Back at the study after the resume' }).toBe(false);
  await expect(leave(page)).toBeHidden();
  console.log(`live texture bytes after each move: ${live.join(', ')}`);
});

// ---------------------------------------------------------------------------------------------------------------
// GM8d (engine plan §12 GM8d): one demo puzzle of each new type in «Прилив» ch3's `beacon` section, proved in the real
// layout. `path` and `grid` are overlay frames on the tower's locks; `levers`, `sequence` and `ritual` are devices
// inside their rooms, whose compact bar and parts layer leave the room's own hotspots under them. Every uid is this
// lane's own (9715-9726); ch3's world is read in Node through `worldOf('ch3')`, so no solution enters the bundle.

/** ch3's world, read in Node only: its solutions never enter the bundle (principle 0). */
const ch3World = (): WorldJson => worldOf('ch3');

/** A puzzle of ch3's world, by its local id: its params and its solution. */
function beacon(id: string) {
  const p = ch3World().puzzles[id];
  if (p === undefined) {
    throw new Error(`ch3/world.json has no puzzle ${id}`);
  }
  return p;
}

/** A ch3 puzzle's static solution: a per-player puzzle carries none, so a missing one here is a bug in the world file. */
function solutionOf(puzzle: WorldJson['puzzles'][string]): number[] {
  const solution = puzzle.solution;
  if (solution === undefined) {
    throw new Error('ch3/world.json carries no solution for a puzzle this spec solves');
  }
  return solution;
}

/** A hotspot of ch3's world, in whichever section holds its room. */
function hotspotOf(room: string, id: string) {
  for (const section of Object.values(ch3World().sections)) {
    const found = section.rooms[room]?.hotspots.find((h) => h.id === id);
    if (found !== undefined) {
      return found;
    }
  }
  throw new Error(`ch3/world.json has no hotspot ${room}.${id}`);
}

/** The tide card's Start, then the first line. */
async function startTide(page: Page): Promise<void> {
  const start = page.locator('[data-story="tide"]').getByRole('button', { name: t('ru', 'stories.start') });
  await expect(start).toBeVisible();
  await start.tap();
  await expect(page.locator('.dialogue[data-line-id]')).toBeVisible({ timeout: LINE_MS });
}

/** A device's part `index` in its open frame. */
const part = (frame: Locator, index: number): Locator => frame.locator(`[data-cue-part="${index}"]`);

/** The numeral a lever's part draws for its position (its first drawn span; the second is its target mark). */
const leverAt = (frame: Locator, index: number): Locator => part(frame, index).locator('span[aria-hidden="true"]').first();

/** The positions the device's `count` levers draw now. */
async function drawn(frame: Locator, count: number): Promise<string[]> {
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push((await leverAt(frame, i).textContent()) ?? '');
  }
  return out;
}

/** Into a device view: the room's exit, then the device's bar and its first part. */
async function intoDevice(page: Page, room: string, exit: string, puzzle: string): Promise<Locator> {
  await tapHotspot(page, room, exit, 'ch3');
  const frame = puzzleFrame(page, puzzle, 'ch3');
  await expect(part(frame, 0), 'the device and its first part').toBeVisible({ timeout: LINE_MS });
  return frame;
}

/** The fog bells' order, pressed on the open device. */
async function ringOrder(frame: Locator): Promise<void> {
  for (const i of beacon('fog_bells').params.order ?? []) {
    await part(frame, i).tap();
  }
}

/**
 * Answers the first request matching `url` with `reply` (aborted, or fulfilled) and lets every later one fall back to
 * the server: one attempt of a device can be made to fail while its own retry goes through.
 */
async function answerOnce(
  page: Page,
  url: string,
  reply: { abort: true } | { status: number; headers: Record<string, string>; body: string },
): Promise<void> {
  let done = false;
  await page.route(url, async (route) => {
    if (done) {
      await route.fallback();
      return;
    }
    done = true;
    if ('abort' in reply) {
      await route.abort('failed');
    } else {
      await route.fulfill({ status: reply.status, headers: reply.headers, body: reply.body, contentType: 'application/json' });
    }
  });
}

/** The insets T12 measures under: the notch and Telegram's fullscreen header (layout.spec.ts's worst case). */
const NOTCH = { top: 24, bottom: 34, left: 0, right: 0 };
const HEADER = { top: 46, bottom: 0, left: 0, right: 0 };

test('mechanics: draw the fuse path', async ({ page }) => {
  test.setTimeout(180_000);
  await launch(page, 9715);
  await startTide(page);
  await enterBeacon(page);
  await take(page, 'tower', 'fuse', 'ch3');
  const posts = requests(page, /\/api\/puzzles\/ch3\.fuse_box\/attempts/);
  await tapHotspot(page, 'tower', 'fuse_box', 'ch3');
  // The lock panel takes the fuse into its one slot; the frame opens over it.
  const held = page.locator('.held-item', { hasText: itemName('fuse', 'ch3') });
  await expect(held).toBeVisible({ timeout: STEP_MS });
  await atRest(page);
  await held.tap();
  await expect(held).toBeHidden({ timeout: STEP_MS });
  const frame = puzzleFrame(page, 'fuse_box', 'ch3');
  await expect(frame).toBeVisible({ timeout: LINE_MS });
  const surface = frame.locator('[data-cue-gesture="path-stroke"]');
  await expect(surface).toBeVisible({ timeout: STEP_MS });
  const box = await surface.boundingBox();
  const { cols, rows } = beacon('fuse_box').params;
  if (box === null || cols === undefined || rows === undefined) {
    throw new Error('the path surface has no box, or the puzzle no cols and rows');
  }
  const centre = (cell: number): { x: number; y: number } => ({
    x: box.x + ((cell % cols) + 0.5) * (box.width / cols),
    y: box.y + (Math.floor(cell / cols) + 0.5) * (box.height / rows),
  });
  // One stroke from the line's first cell to its last: a down on that cell, a move through every cell of the solution.
  const line = solutionOf(beacon('fuse_box'));
  const first = centre(line[0] ?? 0);
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const cell of line.slice(1)) {
    const at = centre(cell);
    await page.mouse.move(at.x, at.y, { steps: 4 });
  }
  await page.mouse.up();
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the stroke played its cue' }).toContain('ui:path-stroke');
  await expect.poll(() => posts.urls.length, { timeout: CUE_MS, message: 'the reached line posted once' }).toBe(1);
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the path solved' }).toContain('puzzle:solved');
  await expect(frame).toBeHidden({ timeout: STEP_MS });
});

test('mechanics: fill the signal chart', async ({ page }) => {
  test.setTimeout(180_000);
  await launch(page, 9716);
  await startTide(page);
  await enterBeacon(page);
  const posts = requests(page, /\/api\/puzzles\/ch3\.chart\/attempts/);
  await tapHotspot(page, 'tower', 'chart', 'ch3');
  const frame = puzzleFrame(page, 'chart', 'ch3');
  await expect(frame).toBeVisible({ timeout: LINE_MS });
  const puzzle = beacon('chart');
  const given = puzzle.params.given ?? [];
  for (const [cell, want] of solutionOf(puzzle).entries()) {
    if ((given[cell] ?? 0) !== 0) {
      continue; // a given cell keeps its symbol
    }
    const cellButton = frame.locator(`[data-cue="grid-cell"][data-cue-index="${cell}"]`);
    await cellButton.tap();
    await expect(cellButton).toHaveAttribute('aria-pressed', 'true');
    await frame.locator(`[data-cue="grid-symbol"][data-cue-index="${want}"]`).tap();
    await expect(cellButton).toHaveText(String(want));
  }
  await expect.poll(() => posts.urls.length, { timeout: CUE_MS, message: 'the filled chart posted once' }).toBe(1);
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the chart solved' }).toContain('puzzle:solved');
  await expect(frame).toBeHidden({ timeout: STEP_MS });
});

test('mechanics: throw the levers to the drawn pattern', async ({ page }) => {
  test.setTimeout(180_000);
  await launch(page, 9717);
  await startTide(page);
  await enterBeacon(page);
  await walk(page, 'tower', 'to_lamp', 'lamp_room', 'to_tower', 'ch3');
  const frame = await intoDevice(page, 'lamp_room', 'to_cabinet', 'cabinet');
  // The throws that reach the drawn pattern: part 0 moves part 1 with it, part 2 moves part 3, part 3 moves alone.
  await part(frame, 0).tap();
  await expect.poll(() => drawn(frame, 4), { timeout: CUE_MS, message: 'the first throw' }).toEqual(['2', '2', '1', '1']);
  await part(frame, 2).tap();
  await expect.poll(() => drawn(frame, 4), { timeout: CUE_MS, message: 'the second throw' }).toEqual(['2', '2', '2', '2']);
  await part(frame, 3).tap();
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the pattern solved' }).toContain('puzzle:solved');
  await expect(frame).toBeHidden({ timeout: CUE_MS });
});

test('mechanics: inside a device view the hotspots, the ribbon, the leave control and the inventory answer', async ({ page }) => {
  test.setTimeout(240_000);
  await launch(page, 9718);
  await startTide(page);
  await enterBeacon(page);
  await take(page, 'tower', 'fuse', 'ch3');
  await walk(page, 'tower', 'to_lamp', 'lamp_room', 'to_tower', 'ch3');
  const frame = await intoDevice(page, 'lamp_room', 'to_cabinet', 'cabinet');
  // The room's own hotspot answers under the device's parts layer: the plate's look toast.
  const look = hotspotOf('cabinet_view', 'plate').look?.ru;
  if (look === undefined) {
    throw new Error('the cabinet plate has no look text');
  }
  await tapHotspot(page, 'cabinet_view', 'plate', 'ch3');
  await expect(page.locator('.toast', { hasText: look })).toBeVisible({ timeout: CUE_MS });
  // The ribbon selects the held fuse.
  const slot = ribbonSlot(page, 'fuse', 'ch3');
  await expect(slot).toBeVisible({ timeout: CUE_MS });
  await atRest(page);
  await slot.tap();
  await expect(slot).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the selection played' }).toContain('ui-state:select');
  // The inventory opens over the device and lists the fuse; Back closes it again.
  await atRest(page);
  await page.getByRole('button', { name: t('ru', 'explore.bar_inventory') }).tap();
  await expect(page.locator('.sheet[data-cue-panel="inventory"] .inventory .name', { hasText: itemName('fuse', 'ch3') })).toBeVisible({ timeout: CUE_MS });
  await expect(part(frame, 0), 'the device stays mounted under the sheet').toBeAttached();
  await expect.poll(() => backShown(page), { timeout: CUE_MS, message: 'Back closes the inventory' }).toBe(true);
  await pressBack(page);
  await expect(page.locator('.sheet[data-cue-panel="inventory"]')).toHaveCount(0, { timeout: CUE_MS });
  // The leave control leaves the view.
  await atRest(page);
  await leave(page).tap();
  await expect(hotspot(page, 'lamp_room', 'to_cabinet', 'ch3')).toBeVisible({ timeout: STEP_MS });
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the leave played' }).toContain('ui:view-leave');
});

test('mechanics: a device keeps its levers across a zoom-out and a reload', async ({ page, request }) => {
  test.setTimeout(240_000);
  await launch(page, 9719);
  await startTide(page);
  await enterBeacon(page);
  await walk(page, 'tower', 'to_lamp', 'lamp_room', 'to_tower', 'ch3');
  let frame = await intoDevice(page, 'lamp_room', 'to_cabinet', 'cabinet');
  await part(frame, 0).tap();
  await expect.poll(() => drawn(frame, 4), { timeout: CUE_MS, message: 'the first throw' }).toEqual(['2', '2', '1', '1']);
  // Out of the view and back in: the throw is still drawn. The leave control is an intent like any tap, and a tap
  // while a batch runs only completes that batch (app/game.ts D7): the throw's own state batch is still running
  // here, so the scene rests first, as T4 does before its own leave.
  await atRest(page);
  await leave(page).tap();
  await expect(hotspot(page, 'lamp_room', 'to_cabinet', 'ch3')).toBeVisible({ timeout: STEP_MS });
  frame = await intoDevice(page, 'lamp_room', 'to_cabinet', 'cabinet');
  await expect.poll(() => drawn(frame, 4), { timeout: CUE_MS, message: 'the throw survived the zoom-out' }).toEqual(['2', '2', '1', '1']);
  await part(frame, 2).tap();
  await expect.poll(() => drawn(frame, 4), { timeout: CUE_MS, message: 'the second throw' }).toEqual(['2', '2', '2', '2']);
  // The autosave, the reload and the resume: the device opens with its throws.
  const token = await devToken(request, 9719);
  await tgMock(page, 'minimize'); // `deactivated` writes the autosave
  await expect.poll(() => autoRoom(request, token, 'tide'), { timeout: 10_000, message: "the server's auto: the cabinet view" }).toBe('cabinet_view');
  await tgMock(page, 'restore');
  await page.reload();
  await page.getByRole('button', { name: t('ru', 'tap.continue_story', { story: catalogTitle('tide') }) }).tap();
  frame = puzzleFrame(page, 'cabinet', 'ch3');
  await expect(part(frame, 0), 'the device opened on the resume').toBeVisible({ timeout: LINE_MS });
  await expect.poll(() => drawn(frame, 4), { timeout: CUE_MS, message: 'the throws survived the reload' }).toEqual(['2', '2', '2', '2']);
  // The third throw completes the pattern.
  await part(frame, 3).tap();
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the third throw solved it' }).toContain('puzzle:solved');
});

test('mechanics: the fog bells play their order and three wrong rings jam them', async ({ page }) => {
  test.setTimeout(240_000);
  await launch(page, 9720);
  await startTide(page);
  await enterBeacon(page);
  await walk(page, 'tower', 'to_gallery', 'fog_gallery', 'to_fog', 'ch3');
  const frame = await intoDevice(page, 'fog_gallery', 'to_fog', 'fog_bells');
  // The demonstration: one cue per part of the order, once.
  await expect
    .poll(async () => (await played(page)).filter((k) => k === 'puzzle:demo').length, { timeout: CUE_MS, message: 'the order demonstrated once' })
    .toBe(4);
  // Three wrong rings (part 1 is not the order's first): the attempts count down, the third ends the run.
  for (const left of [2, 1]) {
    await part(frame, 1).tap();
    await expect(frame.locator('[data-cue-attempts]')).toHaveText(t('ru', 'puzzle.attempts_left', { n: left }), { timeout: CUE_MS });
  }
  await part(frame, 1).tap();
  await expect(frame).toBeHidden({ timeout: CUE_MS });
  // The jam knot, then the room again: the device reports itself jammed and draws its jammed bells.
  await reachLine(page, 'ch3.fog_bells_jammed.tywo');
  await page.locator('.dialogue .tap').tap(); // `# explore: beacon`
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the device jammed' }).toContain('module:devices:jammed');
  await expect
    .poll(async () => (await propRects(page)).filter((r) => r.prop === 'bell').length, { timeout: CUE_MS, message: 'the jammed bells drawn' })
    .toBe(4);
  expect((await propRects(page)).map((r) => r.prop), 'no lit bell left').not.toContain('bell_lit');
});

test('mechanics: the shrine bells post at full length, and a rate-limited sequence posts when the countdown ends', async ({ page }) => {
  test.setTimeout(300_000);
  await launch(page, 9721);
  await startTide(page);
  await enterBeacon(page);
  await walk(page, 'tower', 'to_gallery', 'fog_gallery', 'to_shrine', 'ch3');
  const shrinePosts = requests(page, /\/api\/puzzles\/ch3\.shrine_bells\/attempts/);
  const shrine = await intoDevice(page, 'fog_gallery', 'to_shrine', 'shrine_bells');
  // A ritual reports no reach: its fourth press posts the whole list.
  for (const i of solutionOf(beacon('shrine_bells'))) {
    await part(shrine, i).tap();
  }
  await expect.poll(() => shrinePosts.urls.length, { timeout: CUE_MS, message: 'the full list posted once' }).toBe(1);
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the shrine solved' }).toContain('puzzle:solved');
  await expect(shrine).toBeHidden({ timeout: CUE_MS });
  // The fog bells with their first attempt answered 429: the countdown ends and the reached order posts again. The
  // solved shrine's own batch (its lock opening, the lit bells) may still run, so the scene rests before the leave.
  await atRest(page);
  await leave(page).tap();
  await expect(hotspot(page, 'fog_gallery', 'to_fog', 'ch3')).toBeVisible({ timeout: STEP_MS });
  await answerOnce(page, '**/api/puzzles/ch3.fog_bells/attempts', { status: 429, headers: { 'Retry-After': '2' }, body: '{"error":"rate_limited"}' });
  const fogPosts = requests(page, /\/api\/puzzles\/ch3\.fog_bells\/attempts/);
  const fog = await intoDevice(page, 'fog_gallery', 'to_fog', 'fog_bells');
  await ringOrder(fog);
  await expect.poll(() => fogPosts.urls.length, { timeout: CUE_MS, message: 'the first attempt' }).toBe(1);
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the 429 counted down' }).toContain('puzzle:rate-limited');
  await expect.poll(() => fogPosts.urls.length, { timeout: 30_000, message: 'the attempt after the countdown' }).toBe(2);
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the bells solved' }).toContain('puzzle:solved');
});

test('mechanics: Hint in a device view opens the ladder over the device', async ({ page }) => {
  test.setTimeout(240_000);
  await launch(page, 9722);
  await startTide(page);
  await enterBeacon(page);
  await walk(page, 'tower', 'to_lamp', 'lamp_room', 'to_tower', 'ch3');
  const frame = await intoDevice(page, 'lamp_room', 'to_cabinet', 'cabinet');
  await frame.getByRole('button', { name: t('ru', 'puzzle.hint'), exact: true }).tap();
  const sheet = page.locator('.sheet[data-cue-panel="hints"]');
  await expect(sheet, 'the ladder sheet over the device').toBeVisible({ timeout: CUE_MS });
  await expect(sheet.getByRole('region', { name: t('ru', 'hint.title') })).toBeVisible({ timeout: CUE_MS });
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the ladder opened' }).toContain('ui-state:panel-open@hints');
  await expect(part(frame, 0), 'the parts stay mounted under the sheet').toBeAttached();
});

test('mechanics: a move that waits on its picture holds a motion', async ({ page }) => {
  test.setTimeout(240_000);
  await launch(page, 9723);
  await startTide(page);
  // The gallery's picture is held from before the section's first room: the tower's own batch never waits on it.
  const held = await counted(page, '**/assets/bg-fog_gallery-*', true);
  await enterBeacon(page);
  await expect.poll(() => held.count(), { timeout: CUE_MS, message: "the tower's preload of the gallery" }).toBeGreaterThan(0);
  await settledWith(page, held.count);
  // A raw tap (the held preload keeps the scene from ever being `atRest`): the move's cue waits for its picture.
  await hotspot(page, 'tower', 'to_gallery', 'ch3').tap();
  await expect.poll(() => lastWait(page), { timeout: CUE_MS, message: 'the move holds while its picture loads' }).toBe('ui-state:waiting');
  await page.waitForTimeout(1500);
  expect(await played(page), 'the move has not played while its picture is held').not.toContain('move:walk');
  expect(await lastWait(page), 'still held').toBe('ui-state:waiting');
  held.release();
  await expect.poll(() => lastMove(page), { timeout: CUE_MS, message: 'the move played once its picture landed' }).toBe('move:walk');
});

test('mechanics: a last ring answered offline posts again from the bar', async ({ page }) => {
  test.setTimeout(240_000);
  await launch(page, 9724);
  await startTide(page);
  await enterBeacon(page);
  await walk(page, 'tower', 'to_gallery', 'fog_gallery', 'to_fog', 'ch3');
  await answerOnce(page, '**/api/puzzles/ch3.fog_bells/attempts', { abort: true });
  const posts = requests(page, /\/api\/puzzles\/ch3\.fog_bells\/attempts/);
  const frame = await intoDevice(page, 'fog_gallery', 'to_fog', 'fog_bells');
  await ringOrder(frame);
  await expect(frame.locator('[data-cue-status]')).toHaveText(t('ru', 'puzzle.offline'), { timeout: CUE_MS });
  const retry = frame.getByRole('button', { name: t('ru', 'puzzle.try'), exact: true });
  await expect(retry, 'the bar offers the reached order again').toBeVisible({ timeout: CUE_MS });
  await retry.tap();
  await expect.poll(() => posts.urls.length, { timeout: CUE_MS, message: 'the bar posted the reached order again' }).toBe(2);
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the bells solved' }).toContain('puzzle:solved');
});

test('mechanics: after a reload the reached bells post at open', async ({ page, request }) => {
  test.setTimeout(240_000);
  await launch(page, 9725);
  await startTide(page);
  await enterBeacon(page);
  await walk(page, 'tower', 'to_gallery', 'fog_gallery', 'to_fog', 'ch3');
  await answerOnce(page, '**/api/puzzles/ch3.fog_bells/attempts', { abort: true });
  const frame = await intoDevice(page, 'fog_gallery', 'to_fog', 'fog_bells');
  await ringOrder(frame);
  await expect(frame.locator('[data-cue-status]')).toHaveText(t('ru', 'puzzle.offline'), { timeout: CUE_MS });
  const token = await devToken(request, 9725);
  await tgMock(page, 'minimize'); // `deactivated` writes the autosave
  await expect.poll(() => autoRoom(request, token, 'tide'), { timeout: 10_000, message: "the server's auto: the fog view" }).toBe('fog_view');
  await tgMock(page, 'restore');
  await page.reload();
  const posts = requests(page, /\/api\/puzzles\/ch3\.fog_bells\/attempts/);
  const held = await holdRequests(page, '**/api/puzzles/ch3.fog_bells/attempts');
  await page.getByRole('button', { name: t('ru', 'tap.continue_story', { story: catalogTitle('tide') }) }).tap();
  const resumed = puzzleFrame(page, 'fog_bells', 'ch3');
  await expect(part(resumed, 0), 'the device opened on the resume').toBeVisible({ timeout: LINE_MS });
  await expect.poll(() => posts.urls.length, { timeout: CUE_MS, message: 'the reached order posted at open' }).toBe(1);
  await held.release();
  await expect.poll(() => played(page), { timeout: CUE_MS, message: 'the bells solved' }).toContain('puzzle:solved');
});

test("mechanics: the device bar is no taller than its lint's bound", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 320, height: 569 });
  await launch(page, 9726);
  await startTide(page);
  await enterBeacon(page);
  // The lint's own model (scripts/story/mechanics/devices.ts): the derivation's width, and the worst top inset the mock
  // reports - the notch and Telegram's fullscreen header, 70 px together.
  await page.evaluate(
    ([h, safe, content]) => {
      const mock = (window as unknown as E2eWindow).__tgMock;
      mock.setViewport(h);
      mock.setSafeArea(safe, content);
    },
    [569, NOTCH, HEADER] as const,
  );
  await walk(page, 'tower', 'to_gallery', 'fog_gallery', 'to_fog', 'ch3');
  await answerOnce(page, '**/api/puzzles/ch3.fog_bells/attempts', { abort: true });
  const frame = await intoDevice(page, 'fog_gallery', 'to_fog', 'fog_bells');
  await ringOrder(frame);
  // The bar's fullest state: the offline status, the attempts line and the Try that re-posts the reached order.
  await expect(frame.locator('[data-cue-status]')).toHaveText(t('ru', 'puzzle.offline'), { timeout: CUE_MS });
  await expect(frame.getByRole('button', { name: t('ru', 'puzzle.try'), exact: true })).toBeVisible({ timeout: CUE_MS });
  const m = await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    const device = document.querySelector('.device');
    if (canvas === null || device === null) {
      return null;
    }
    const bar = device.querySelector('.bar');
    const root = device.querySelector('.device-parts');
    if (bar === null || root === null) {
      return null;
    }
    const c = canvas.getBoundingClientRect();
    const b = bar.getBoundingClientRect();
    return {
      k: c.width / Number.parseFloat(getComputedStyle(canvas).width),
      origin: c.top + window.scrollY,
      barHeight: b.height,
      barBottom: b.bottom + window.scrollY,
      parts: [...device.querySelectorAll('[data-cue-part]')].map((el) => el.getBoundingClientRect().top + window.scrollY),
      // The parts root's own layout size, and every part's laid-out box (its inline px, the type UI's `boxOf`): the
      // device's cover is taken at this size, so the lint's canonical y reads in the same px.
      root: { w: root.clientWidth, h: root.clientHeight },
      boxes: [...device.querySelectorAll('[data-cue-part]')].map((el) => ({
        top: Number.parseFloat((el as HTMLElement).style.top),
        height: Number.parseFloat((el as HTMLElement).style.height),
      })),
    };
  });
  if (m === null) {
    throw new Error('the device bar, its parts root or the canvas is not on the page');
  }
  // One unit system, page px: the lint's bound is in the column's own CSS px, so the bar's drawn height is divided by
  // `k`, the column's scale (its client width over its layout width, 0.889 at 320 px); the bar's bottom and every
  // part's top are read as page px, and the decor drawn under the parts is the canvas origin plus stage px times `k`.
  expect(m.barHeight / m.k, 'the bar is no taller than the lint bound (120 CSS px)').toBeLessThanOrEqual(120);
  for (const top of m.parts) {
    expect(m.barBottom, 'the bar ends above every part').toBeLessThanOrEqual(top);
  }
  for (const r of await propRects(page)) {
    expect(m.barBottom, `the drawn ${r.prop} starts below the bar`).toBeLessThanOrEqual(m.origin + (r.y - m.origin) * m.k);
  }
  // The lint's own frame check, on the parts as drawn: the band's canonical y (DEVICE_BAND_Y, room source px) over
  // the parts root's cover - the same `cover` the type UI lays each part with - and every part's laid-out top at or
  // below it. The bar's drawn bottom above is the bar at THIS viewport; the band is the lint's worst-cover bound, so
  // a part that starts above it is refused by the story gate and has to be refused here as well. A part smaller
  // than the tap minimum is grown around its centre, so its drawn top reads a little above its canonical one: the
  // check is the stricter for it, never the looser.
  const band = toStage([0, DEVICE_BAND_Y, 0, 0], cover({ w: m.root.w, h: m.root.h }, ROOM_SOURCE)).y;
  for (const [i, box] of m.boxes.entries()) {
    expect(box.top, `part ${i} starts at or below the device bar's band (${DEVICE_BAND_Y} source px)`).toBeGreaterThanOrEqual(band);
  }
});
// ---------------------------------------------------------------------------------------------------------------
// GM9r's carry e2e (cut C5): a key carried out of ch1 starts ch2 holding it. The item is `required` in ch2's
// `inherits`, so `world.held` proves the required injection and the two `chapterStart.items` reads prove the carry
// - the fields this lane writes (`pending()` for the first, `bodyOf` for the second). The give sits on the hall's
// `onEnter`, so every path out of the manor holds the key.

/** The decoded `auto` body of `manor` for this user, or null while the server has none (the poll's 404). */
async function autoSave(request: APIRequestContext, token: string) {
  const res = await request.get('/api/saves/manor/auto', { headers: { Authorization: `Bearer ${token}` } });
  if (res.status() === 404) {
    return null;
  }
  expect(res.status(), 'GET /api/saves/manor/auto').toBe(200);
  const full = (await res.json()) as { body: string };
  const body = decodeSave(full.body);
  if (!body.ok) {
    throw new Error(`the server's auto does not decode: ${body.error.detail}`);
  }
  return body.value;
}

/** ch2's price, as the server's entitlements read it (the figure the paywall's Buy and the sheet both show). */
async function ch2Price(request: APIRequestContext, token: string): Promise<number> {
  const res = await request.get('/api/entitlements', { headers: { Authorization: `Bearer ${token}` } });
  expect(res.status(), 'GET /api/entitlements').toBe(200);
  const p = ((await res.json()) as { products: Array<{ chapterId: string; priceStars: number }> }).products.find((x) => x.chapterId === 'ch2');
  if (p === undefined) {
    throw new Error('no ch2 product');
  }
  return p.priceStars;
}

const ch2Paywall = (page: Page) => page.getByRole('heading', { name: catalogTitle('ch2'), exact: true });

test('mechanics: a key carried from ch1 starts ch2 holding it', async ({ page, request }) => {
  test.setTimeout(300_000);
  const uid = 9727;
  await launch(page, uid);
  await startManor(page);
  // The END, played with the imported helpers (the body of helpers.ts's own playCh1ToEnd, fork F10).
  await playCh1ToGate(page);
  await solveOrder(page, 'gate', worldSolutions().gate);
  await tapHotspot(page, 'hall', 'gate'); // open now: `manor_out`
  await reachLine(page, 'ch1.street.s018');
  await page.locator('.dialogue .tap').tap(); // END

  const token = await devToken(request, uid);
  // Assertion 1: the pending body the END wrote. Its write is pumped asynchronously, so it is polled (a one-shot
  // read can 404 or read the previous body).
  await expect
    .poll(
      async () => {
        const body = await autoSave(request, token);
        return body === null ? null : { chapterId: body.chapterId, ink: body.ink, items: body.chapterStart.items };
      },
      { timeout: 10_000, message: "the server's pending auto: ch2, not started, the carried items" },
    )
    .toEqual({ chapterId: 'ch2', ink: null, items: ['brass_key'] });

  // The inlined purchase: the grant comes only through server-dev's simulated payment and the real webhook handler.
  const price = await ch2Price(request, token);
  await expect(ch2Paywall(page)).toBeVisible({ timeout: LINE_MS });
  await page.getByRole('checkbox', { name: t('ru', 'paywall.terms_agree') }).check();
  await page.getByRole('button', { name: t('ru', 'paywall.buy', { n: price }) }).tap();
  const sheet = page.locator('[data-tg-mock-sheet]');
  await expect(sheet, "the sheet's amount is the server's price").toContainText(`${price} XTR`);
  await sheet.locator('[data-sheet-button="pay"]').tap();
  await expect(page.locator('.dialogue[data-line-id="ch2.archive_cabinet.c002"]'), "ch2's first line").toBeVisible({ timeout: LINE_MS });

  // Assertion 2: the ch2 body, after `deactivated` wrote the autosave (the write this file uses for the bells).
  await tgMock(page, 'minimize');
  await expect
    .poll(
      async () => {
        const body = await autoSave(request, token);
        return body === null ? null : { items: body.chapterStart.items, held: body.world.held };
      },
      { timeout: 10_000, message: "the server's ch2 auto: the carried and the held items" },
    )
    .toEqual({ items: ['brass_key'], held: ['brass_key'] });
  await tgMock(page, 'restore');
});

