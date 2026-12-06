// L14a in happy-dom: the time-based grapheme typewriter and the dialogue box that owns one (PROTOTYPE-PLAN
// "Localization", F2 "Tap"). Frames come from a hand-driven clock, so every frame and its cancel is counted.
import { cleanup, render } from '@testing-library/svelte';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';

import type { LineId, PuzzleLocalId } from '../story/staging.ts';
import type { TextRun, ValueState } from '../world/values.ts';
import DialogueBox from './DialogueBox.svelte';
import type { LineView } from './state.svelte.ts';
import {
  createTypewriter,
  graphemes,
  GRAPHEMES_PER_SECOND,
  type FrameClock,
  type Reveal,
  type TextSpeed,
} from './typewriter.ts';

// svelteTesting()'s auto-cleanup does not reach the `dom` project, so each test unmounts what it rendered here.
afterEach(() => cleanup());

/** requestAnimationFrame by hand: `frame(ms)` moves time on and runs the frames pending at that moment. */
class FakeFrames implements FrameClock {
  #now = 0;
  #next = 1;
  readonly #pending = new Map<number, (t: number) => void>();
  requested = 0;

  get pending(): number {
    return this.#pending.size;
  }
  now(): number {
    return this.#now;
  }
  request(cb: (t: number) => void): number {
    const id = this.#next++;
    this.#pending.set(id, cb);
    this.requested++;
    return id;
  }
  cancel(id: number): void {
    this.#pending.delete(id);
  }
  frame(ms = 16): void {
    this.#now += ms;
    const due = [...this.#pending.values()];
    this.#pending.clear();
    for (const cb of due) {
      cb(this.#now);
    }
  }
}

/** A reveal target outside the DOM: the two spans' text. */
function spans(): { shown: { textContent: string | null }; rest: { textContent: string | null } } {
  return { shown: { textContent: null }, rest: { textContent: null } };
}

/** A fresh reveal token per call (GM6c3): a re-render that passes none installs a DIFFERENT reveal. */
let revealToken = 0;

const lineOf = (
  text: string,
  id = 'ch1.l1',
  speaker: string | null = null,
  reveal = ++revealToken,
  runs?: readonly TextRun[],
): LineView => ({ lineId: id as LineId, speaker, text, reveal, runs });

const LONG = 'x'.repeat(400);

function box(props: {
  line: LineView | null;
  speed?: TextSpeed;
  reducedMotion?: boolean;
  paused?: boolean;
}): {
  clock: FakeFrames;
  onadvance: ReturnType<typeof vi.fn>;
  ondone: ReturnType<typeof vi.fn>;
  shown: () => string;
  result: ReturnType<typeof render<typeof DialogueBox>>;
} {
  const clock = new FakeFrames();
  const onadvance = vi.fn();
  const ondone = vi.fn();
  const result = render(DialogueBox, {
    line: props.line,
    speed: props.speed ?? 'normal',
    reducedMotion: props.reducedMotion ?? false,
    paused: props.paused ?? false,
    lang: 'en',
    onadvance,
    ondone,
    clock,
  });
  const shown = (): string => result.container.querySelector('[data-reveal="shown"]')?.textContent ?? '';
  return { clock, onadvance, ondone, shown, result };
}

test('typewriter: graphemes intact', () => {
  // A Cyrillic letter, a ZWJ family, e + U+0301 (combining acute) and a flag: four graphemes, ten code points.
  const text = 'а👩‍👩‍👧é🇷🇺';
  const clock = new FakeFrames();
  const target = spans();
  let done = 0;
  const tw = createTypewriter(target, { clock, onDone: () => done++ });
  tw.start(text, { speed: 'slow', reducedMotion: false });
  const seen = [target.shown.textContent ?? ''];
  while (tw.running()) {
    clock.frame(8);
    seen.push(target.shown.textContent ?? '');
    expect((target.shown.textContent ?? '') + (target.rest.textContent ?? '')).toBe(text);
  }
  const boundaries = ['', 'а', 'а👩‍👩‍👧', 'а👩‍👩‍👧é', text];
  for (const prefix of seen) {
    expect(boundaries, JSON.stringify(prefix)).toContain(prefix);
  }
  expect([...new Set(seen)]).toEqual(boundaries);
  expect(graphemes(text)).toEqual(['а', '👩‍👩‍👧', 'é', '🇷🇺']);
  expect(done).toBe(1);
});

test('typewriter: graphemes fall back to code points without Intl.Segmenter', async () => {
  // K17: a WebView without Intl.Segmenter (iOS before 14.1). A fresh module instance, so no segmenter made by an
  // earlier test is reused; the text has 4 graphemes and 10 code points, so the two answers cannot be confused.
  const text = 'а\u{1F469}‍\u{1F469}‍\u{1F467}é\u{1F1F7}\u{1F1FA}';
  vi.resetModules();
  vi.stubGlobal('Intl', Object.assign(Object.create(Intl) as typeof Intl, { Segmenter: undefined }));
  try {
    const fresh = await import('./typewriter.ts');
    expect(fresh.graphemes(text)).toEqual(Array.from(text));
    expect(fresh.graphemes(text)).toHaveLength(10);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('typewriter: speed sets graphemes per second', () => {
  for (const speed of ['slow', 'normal', 'fast'] as const) {
    const clock = new FakeFrames();
    const target = spans();
    let done = 0;
    const tw = createTypewriter(target, { clock, onDone: () => done++ });
    tw.start(LONG, { speed, reducedMotion: false });
    for (let ms = 0; ms < 1000; ms += 20) {
      clock.frame(20);
    }
    expect(target.shown.textContent?.length, speed).toBe(GRAPHEMES_PER_SECOND[speed]);
    expect([tw.running(), done]).toEqual([true, 0]);
    // The natural end fires onDone once, and no frame is left.
    while (tw.running()) {
      clock.frame(20);
    }
    expect([target.shown.textContent, target.rest.textContent, done, clock.pending]).toEqual([LONG, '', 1, 0]);
    clock.frame(20);
    expect(done).toBe(1);
  }
  expect(GRAPHEMES_PER_SECOND).toEqual({ slow: 25, normal: 45, fast: 80 });

  // Instant shows the whole line at once, with no frame, and that is the line's end.
  const clock = new FakeFrames();
  const target = spans();
  let done = 0;
  const tw = createTypewriter(target, { clock, onDone: () => done++ });
  tw.start(LONG, { speed: 'instant', reducedMotion: false });
  expect([target.shown.textContent, target.rest.textContent, tw.running(), clock.requested, done]).toEqual([
    LONG,
    '',
    false,
    0,
    1,
  ]);
});

// ---------------------------------------------------------------------------------------------------------------
// The run writer (per-player GM6c3): a text with value runs is written through the run elements its target holds, a
// value run being one reveal step, and `retext` is the SAME generation with new text.

const plain = (text: string): TextRun => ({ kind: 'text', text });
const value = (text: string, state: ValueState): TextRun => ({
  kind: 'value',
  puzzle: 'drawer' as PuzzleLocalId,
  index: null,
  text,
  state,
});

/**
 * A reveal target that holds one element per run inside each span. `members` names them; without it the writer reads
 * the spans' element children, which is what the dialogue box's own target does.
 */
function runSpans(
  runs: readonly TextRun[],
  members = true,
): { shown: HTMLSpanElement; rest: HTMLSpanElement; reveal: Reveal } {
  const shown = document.createElement('span');
  const rest = document.createElement('span');
  const shownRuns: HTMLSpanElement[] = [];
  const restRuns: HTMLSpanElement[] = [];
  for (const run of runs) {
    for (const [host, list] of [
      [shown, shownRuns],
      [rest, restRuns],
    ] as const) {
      const el = document.createElement('span');
      if (run.kind === 'value') {
        el.setAttribute('data-value', run.puzzle);
      }
      host.append(el);
      list.push(el);
    }
  }
  return { shown, rest, reveal: members ? { shown, rest, shownRuns, restRuns } : { shown, rest } };
}

test('typewriter: a same-reveal line keeps its revealed count', () => {
  const clock = new FakeFrames();
  const target = spans();
  let done = 0;
  const tw = createTypewriter(target, { clock, onDone: () => done++ });
  tw.start('x'.repeat(20), { speed: 'normal', reducedMotion: false });
  clock.frame(100);
  expect(target.shown.textContent).toBe('xxxx');
  // The same generation with new text: four steps stay revealed, the frame stays pending and no end is reported.
  tw.retext('y'.repeat(30), undefined, { speed: 'normal', reducedMotion: false });
  expect(target.shown.textContent).toBe('yyyy');
  expect(target.rest.textContent).toBe('y'.repeat(26));
  expect([tw.running(), clock.pending, done]).toEqual([true, 1, 0]);
  // A new text shorter than the revealed count clamps to it, and the pending frame then ends the generation once.
  tw.retext('z'.repeat(2), undefined, { speed: 'normal', reducedMotion: false });
  expect([target.shown.textContent, target.rest.textContent]).toEqual(['zz', '']);
  clock.frame(100);
  expect([tw.running(), clock.pending, done]).toEqual([false, 0, 1]);
});

test('typewriter: retext of a finished line reports no second done', () => {
  const clock = new FakeFrames();
  const target = spans();
  let done = 0;
  const tw = createTypewriter(target, { clock, onDone: () => done++ });
  tw.start('···', { speed: 'normal', reducedMotion: false });
  while (tw.running()) {
    clock.frame(16);
  }
  expect(done).toBe(1);
  // A strictly longer new text, so the finished write uses the recomputed total and not the old count.
  tw.retext('12-7-30', undefined, { speed: 'normal', reducedMotion: false });
  expect([target.shown.textContent, target.rest.textContent]).toEqual(['12-7-30', '']);
  expect([clock.pending, tw.running()]).toEqual([0, false]);
  // The generation stays finished: nothing completes, pauses or resumes it, and no frame reports a second end.
  tw.complete();
  tw.pause();
  tw.resume();
  clock.frame(16);
  clock.frame(16);
  expect([done, clock.pending, tw.running()]).toEqual([1, 0, false]);
});

test('typewriter: value runs reveal inside their spans', () => {
  const runs: readonly TextRun[] = [plain('The code is '), value('1847', 'shown'), plain('.')];
  // The dialogue box's shape: the spans hold the run elements and name none.
  const { shown, rest } = runSpans(runs, false);
  const clock = new FakeFrames();
  let done = 0;
  const tw = createTypewriter({ shown, rest }, { clock, onDone: () => done++ });
  tw.start('The code is 1847.', { speed: 'normal', reducedMotion: false, runs });
  // Nothing revealed yet: every run element survives the write, and the rest holds the whole line run by run.
  expect([...shown.children].map((el) => el.textContent)).toEqual(['', '', '']);
  expect([...rest.children].map((el) => el.textContent)).toEqual(['The code is ', '1847', '.']);
  expect(shown.querySelector('[data-value]')).not.toBeNull();
  while (tw.running()) {
    clock.frame(16);
  }
  // The whole line: each run's element holds its own text, and the writer destroyed none of them.
  expect([...shown.children].map((el) => el.textContent)).toEqual(['The code is ', '1847', '.']);
  expect([...rest.children].map((el) => el.textContent)).toEqual(['', '', '']);
  expect(shown.querySelector('[data-value]')?.textContent).toBe('1847');
  expect(done).toBe(1);
});

test('typewriter: a value run reveals as one step', () => {
  const mask: readonly TextRun[] = [plain('The code is '), value('···', 'pending'), plain('.')];
  const digits: readonly TextRun[] = [plain('The code is '), value('12-7-30', 'shown'), plain('.')];
  const { shown, rest, reveal } = runSpans(mask);
  const clock = new FakeFrames();
  let done = 0;
  const tw = createTypewriter(reveal, { clock, onDone: () => done++ });
  tw.start('The code is ···.', { speed: 'normal', reducedMotion: false, runs: mask });
  const seen = [shown.textContent ?? ''];
  for (let i = 0; i < 200 && shown.textContent !== 'The code is ···'; i++) {
    clock.frame(8);
    seen.push(shown.textContent ?? '');
  }
  // Twelve plain graphemes and then the whole value run: no step ever shows part of the mask.
  const boundaries = [
    '',
    ...graphemes('The code is ').map((_, i) => 'The code is '.slice(0, i + 1)),
    'The code is ···',
  ];
  for (const prefix of seen) {
    expect(boundaries, JSON.stringify(prefix)).toContain(prefix);
  }
  expect([...new Set(seen)]).toEqual(boundaries);
  expect(rest.textContent).toBe('.');
  // The value lands in the same generation: the revealed plain text does not move and the digits appear whole.
  tw.retext('The code is 12-7-30.', digits, { speed: 'normal', reducedMotion: false });
  expect([shown.textContent, rest.textContent]).toEqual(['The code is 12-7-30', '.']);
  while (tw.running()) {
    clock.frame(8);
  }
  expect([done, shown.textContent, rest.textContent]).toEqual([1, 'The code is 12-7-30.', '']);
});

test('typewriter: tap completes', async () => {
  const { onadvance, ondone, shown, clock, result } = box({ line: lineOf(LONG, 'ch1.l1', 'Mira') });
  clock.frame(100);
  expect(shown().length).toBe(4);
  const tap = result.getByRole('button', { name: 'Next' });
  tap.click();
  expect([shown(), onadvance.mock.calls.length, clock.pending]).toEqual([LONG, 0, 0]);
  await Promise.resolve();
  expect(ondone).toHaveBeenCalledTimes(1);
  tap.click();
  await Promise.resolve();
  expect([onadvance.mock.calls.length, ondone.mock.calls.length]).toEqual([1, 1]);
  expect(result.container.querySelector('[data-line-id="ch1.l1"]')).not.toBeNull();
});

test('typewriter: reduced motion instant', async () => {
  for (const props of [{ reducedMotion: true }, { speed: 'instant' as const }]) {
    const { clock, ondone, onadvance, shown, result } = box({ line: lineOf(LONG), ...props });
    expect([shown(), clock.requested]).toEqual([LONG, 0]);
    // The line's end is reported after the box's effect has returned, never inside it.
    expect(ondone).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(ondone).toHaveBeenCalledTimes(1);
    // Nothing to complete: the first tap advances.
    result.getByRole('button', { name: 'Next' }).click();
    expect(onadvance).toHaveBeenCalledTimes(1);
    result.unmount();
  }
});

test('typewriter: pause holds the reveal', async () => {
  const clock = new FakeFrames();
  const target = spans();
  const tw = createTypewriter(target, { clock, onDone: () => {} });
  tw.start(LONG, { speed: 'normal', reducedMotion: false });
  for (let i = 0; i < 25; i++) {
    clock.frame(20);
  }
  expect(target.shown.textContent?.length).toBe(22);
  tw.pause();
  expect([clock.pending, tw.running()]).toEqual([0, true]);
  clock.frame(5000);
  expect(target.shown.textContent?.length).toBe(22);
  tw.resume();
  clock.frame(20);
  // 500 ms + 20 ms of reveal time at 45/s: the pause is not counted.
  expect(target.shown.textContent?.length).toBe(23);

  // The box pauses with its `paused` prop (the panel left the foreground), and resumes where it stopped.
  const view = box({ line: lineOf(LONG) });
  view.clock.frame(1000);
  expect(view.shown().length).toBe(45);
  await view.result.rerender({ paused: true });
  expect(view.clock.pending).toBe(0);
  view.clock.frame(3000);
  expect(view.shown().length).toBe(45);
  await view.result.rerender({ paused: false });
  view.clock.frame(1000);
  expect(view.shown().length).toBe(90);
});

test('typewriter: a new line cancels the running reveal', async () => {
  const { clock, ondone, shown, result } = box({ line: lineOf(LONG, 'ch1.l1') });
  clock.frame(200);
  expect(shown().length).toBe(9);
  const next = 'y'.repeat(100);
  await result.rerender({ line: lineOf(next, 'ch1.l2') });
  expect(clock.pending).toBeLessThanOrEqual(1);
  expect(result.container.querySelector('[data-line-id="ch1.l2"]')).not.toBeNull();
  clock.frame(200);
  expect(shown()).toBe('y'.repeat(9));
  await Promise.resolve();
  // The first line never reported an end: it was replaced, not finished.
  expect(ondone).not.toHaveBeenCalled();
  while (shown() !== next) {
    clock.frame(100);
  }
  await Promise.resolve();
  expect([ondone.mock.calls.length, clock.pending]).toEqual([1, 0]);
});

test('typewriter: unmount cancels the frame', async () => {
  const { clock, ondone, result } = box({ line: lineOf(LONG) });
  clock.frame(100);
  expect(clock.pending).toBe(1);
  result.unmount();
  expect(clock.pending).toBe(0);
  clock.frame(60_000);
  await Promise.resolve();
  expect(ondone).not.toHaveBeenCalled();

  // A line that ended just before the unmount reports nothing afterwards either.
  const instant = box({ line: lineOf(LONG), speed: 'instant' });
  instant.result.unmount();
  await Promise.resolve();
  expect(instant.ondone).not.toHaveBeenCalled();
});

test('typewriter: line text is set as text, never markup', () => {
  const text = '<b>x</b><img src=x onerror="globalThis.hacked = 1">';
  const { shown, result } = box({ line: lineOf(text, 'ch1.l1', '<i>Mira</i>'), speed: 'instant' });
  const root = result.container;
  expect([root.querySelector('img'), root.querySelector('b'), root.querySelector('i')]).toEqual([null, null, null]);
  expect(shown()).toBe(text);
  expect(root.querySelector('[aria-live="polite"]')?.textContent).toContain(text);
  expect(root.textContent).toContain('<i>Mira</i>');
});

// Q64: with no line on screen and the game's offer (a pending paid start, D11), the empty stage is a tap that advances.

test('dialogue: with no line, the offered stage tap is a button over the stage that advances', () => {
  const onadvance = vi.fn();
  const ondone = vi.fn();
  const result = render(DialogueBox, {
    line: null,
    stageTap: true,
    speed: 'normal',
    reducedMotion: false,
    paused: false,
    lang: 'en',
    onadvance,
    ondone,
    clock: new FakeFrames(),
  });
  const tap = result.getByRole('button', { name: 'Next' });
  expect(tap.closest('.dialogue'), 'outside the hidden dialogue box').toBeNull();
  expect(tap.getAttribute('type')).toBe('button');
  tap.focus();
  expect(document.activeElement, 'keyboard-focusable').toBe(tap);
  tap.click();
  expect([onadvance.mock.calls.length, ondone.mock.calls.length]).toEqual([1, 0]);
});

test("dialogue: the stage tap shows only with no line and the game's offer", async () => {
  const result = render(DialogueBox, {
    line: null,
    stageTap: false,
    speed: 'normal',
    reducedMotion: false,
    paused: false,
    lang: 'en',
    onadvance: vi.fn(),
    clock: new FakeFrames(),
  });
  const count = (): number => result.container.querySelectorAll('button').length;
  expect(count(), 'no line, no offer').toBe(1);
  await result.rerender({ stageTap: true });
  expect(count(), 'no line, the offer').toBe(2);
  await result.rerender({ line: lineOf('x') });
  expect(count(), 'a line on screen, the offer kept').toBe(1);
  expect(result.container.querySelector('button')?.closest('.dialogue'), "the dialogue's own tap").not.toBeNull();
  await result.rerender({ line: null, stageTap: false });
  expect(count(), 'the offer withdrawn').toBe(1);
});

// ---------------------------------------------------------------------------------------------------------------
// GM6c3 C4: the box's guard keys on `LineView.reveal` (a value change re-renders the line in place), and its reveal
// target holds one element per run.

/**
 * `Element.prototype.animate` stubbed for this test (happy-dom has a real one, whose `finished` promise rejects when a
 * value span's motion is cancelled and nothing awaits it), restored after it.
 */
function stubAnimate(): void {
  const own = Object.getOwnPropertyDescriptor(Element.prototype, 'animate');
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    writable: true,
    value: () => ({ cancel: () => {}, finish: () => {} }),
  });
  onTestFinished(() => {
    if (own === undefined) {
      Reflect.deleteProperty(Element.prototype, 'animate');
    } else {
      Object.defineProperty(Element.prototype, 'animate', own);
    }
  });
}

test('dialogue-box: a new line view with the same reveal retexts without restarting', async () => {
  stubAnimate();
  const mask: readonly TextRun[] = [plain('The code is '), value('···', 'pending'), plain('.')];
  const digits: readonly TextRun[] = [plain('The code is '), value('12-7-30', 'shown'), plain('.')];
  // One generation for both views: the re-render is a value change, not a new line.
  const reveal = 41;
  const { clock, ondone, shown, result } = box({ line: lineOf('The code is ···.', 'ch1.l1', null, reveal, mask) });
  clock.frame(300); // 13 steps at 45/s: the whole plain run and the whole value run
  expect(shown()).toBe('The code is ···');
  await result.rerender({ line: lineOf('The code is 12-7-30.', 'ch1.l1', null, reveal, digits) });
  // The generation continues: the revealed count is kept, its frame stays pending and no end is reported.
  expect(shown()).toBe('The code is 12-7-30');
  expect([clock.pending, ondone.mock.calls.length]).toEqual([1, 0]);
  // The value lands in the reveal target's own element, which the box makes for the run.
  expect(result.container.querySelector('[data-reveal="shown"] [data-value]')?.textContent).toBe('12-7-30');
  expect(result.container.querySelector('[data-reveal="rest"] [data-value]')?.textContent).toBe('');
});

test('dialogue-box: a retext after the line ended reports no second done', async () => {
  stubAnimate();
  const mask: readonly TextRun[] = [plain('The code is '), value('···', 'pending')];
  const digits: readonly TextRun[] = [plain('The code is '), value('12-7-30', 'shown')];
  const reveal = 42;
  const { clock, ondone, shown, result } = box({ line: lineOf('The code is ···', 'ch1.l1', null, reveal, mask) });
  while (shown() !== 'The code is ···') {
    clock.frame(16);
  }
  await Promise.resolve();
  expect(ondone).toHaveBeenCalledTimes(1);
  // A strictly longer new text, so a finished write must use the recomputed total and not the old count.
  await result.rerender({ line: lineOf('The code is 12-7-30', 'ch1.l1', null, reveal, digits) });
  expect([shown(), result.container.querySelector('[data-reveal="rest"]')?.textContent, clock.pending]).toEqual([
    'The code is 12-7-30',
    '',
    0,
  ]);
  clock.frame(16);
  clock.frame(16);
  await Promise.resolve();
  expect([ondone.mock.calls.length, clock.pending]).toEqual([1, 0]);
});

test('dialogue-box: a new line view with a new reveal restarts the reveal', async () => {
  stubAnimate();
  // A verification pin (green on arrival): the other half of the guard - a new generation starts from nothing.
  const { clock, ondone, shown, result } = box({ line: lineOf(LONG, 'ch1.l1', null, 43) });
  clock.frame(200);
  expect(shown().length).toBe(9);
  await result.rerender({ line: lineOf('y'.repeat(100), 'ch1.l2', null, 44) });
  expect(shown()).toBe('');
  while (shown() !== 'y'.repeat(100)) {
    clock.frame(100);
  }
  await Promise.resolve();
  expect([ondone.mock.calls.length, clock.pending]).toEqual([1, 0]);
});
