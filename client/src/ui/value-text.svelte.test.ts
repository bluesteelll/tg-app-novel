// Per-player GM6c3 in happy-dom: `ValueText`'s value spans and the motion on them, recorded through
// `Element.prototype.animate` (the rig of screens.svelte.test.ts's toast rows).
import { cleanup, render } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import { afterEach, expect, onTestFinished, test } from 'vitest';

import type { PuzzleLocalId } from '../story/staging.ts';
import type { TextRun, ValueState } from '../world/values.ts';
import ValueText from './ValueText.svelte';
import { VALUE_MOTIONS, type ValueMotion } from './value-motion.ts';

// svelteTesting()'s auto-cleanup does not reach the `dom` project, so each test unmounts what it rendered here.
afterEach(() => cleanup());

const plain = (text: string): TextRun => ({ kind: 'text', text });
const value = (text: string, state: ValueState, puzzle = 'drawer'): TextRun => ({
  kind: 'value',
  puzzle: puzzle as PuzzleLocalId,
  index: null,
  text,
  state,
});

/** A recorded `Animation`: `cancel()` idles it and is counted, as a browser does. */
class RecordedAnimation {
  playState: 'running' | 'finished' | 'idle' = 'running';
  cancels = 0;
  cancel(): void {
    this.cancels++;
    this.playState = 'idle';
  }
  finish(): void {
    this.playState = 'finished';
  }
}

type Played = {
  readonly el: Element;
  readonly keyframes: unknown;
  readonly options: KeyframeAnimationOptions;
  readonly anim: RecordedAnimation;
};

/** `Element.prototype.animate` recorded for this test (happy-dom has a real one), restored after it. */
function recordAnimate(): Played[] {
  const played: Played[] = [];
  const own = Object.getOwnPropertyDescriptor(Element.prototype, 'animate');
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    writable: true,
    value: function (this: Element, keyframes: unknown, options: KeyframeAnimationOptions): RecordedAnimation {
      const anim = new RecordedAnimation();
      played.push({ el: this, keyframes, options, anim });
      return anim;
    },
  });
  onTestFinished(() => {
    if (own === undefined) {
      Reflect.deleteProperty(Element.prototype, 'animate');
    } else {
      Object.defineProperty(Element.prototype, 'animate', own);
    }
  });
  return played;
}

const MOTION_KINDS: readonly ValueMotion[] = ['change', 'mask'];

/** The motion a call played, read from its keyframes against the full table. */
function kindOf(p: Played): ValueMotion | undefined {
  const kf = JSON.stringify(p.keyframes);
  return MOTION_KINDS.find((k) => JSON.stringify(VALUE_MOTIONS[k].full.keyframes) === kf);
}

/** The one value span of a rendered `ValueText`. */
function valueSpan(container: HTMLElement): Element {
  const span = container.querySelector('[data-value]');
  if (span === null) {
    throw new Error('no value span');
  }
  return span;
}

/** Props for a line whose one value run reads `text` in `state`. */
const lineProps = (
  text: string,
  state: ValueState,
): { text: string; runs: readonly TextRun[]; reduced: boolean } => ({
  text: `The code is ${text}.`,
  runs: [plain('The code is '), value(text, state), plain('.')],
  reduced: false,
});

test('value-text: a value run renders as its own span', () => {
  recordAnimate();
  const { container } = render(ValueText, lineProps('1847', 'shown'));
  const span = valueSpan(container);
  expect(span.getAttribute('data-value')).toBe('drawer');
  expect(span.textContent).toBe('1847');
  expect(container.textContent).toBe('The code is 1847.');
  // The plain runs stay text nodes: no markup is parsed, and the value span is the only element inside the wrapper
  // (Svelte's own block anchors and its empty text nodes aside).
  const shape = [...(span.parentNode?.childNodes ?? [])]
    .filter((n) => n.nodeType === Node.ELEMENT_NODE || (n.nodeType === Node.TEXT_NODE && n.textContent !== ''))
    .map((n) => n.nodeName);
  expect(shape).toEqual(['#text', 'SPAN', '#text']);
  expect(container.querySelector('img, b, i')).toBeNull();
  // A text without a value renders its text alone.
  const bare = render(ValueText, { text: 'Nothing to see.', reduced: false });
  expect(bare.container.querySelector('[data-value]')).toBeNull();
  expect(bare.container.textContent).toBe('Nothing to see.');
});

test('value-text: a changed value plays the change motion', async () => {
  const played = recordAnimate();
  const { container, rerender } = render(ValueText, lineProps('····', 'shown'));
  const span = valueSpan(container);
  expect(played.map(kindOf)).toEqual(['change']);
  expect(played[0]?.el).toBe(span);
  expect(played[0]?.options.iterations).toBe(1);

  await rerender(lineProps('1847', 'shown'));
  // The same span, its text changed: the first motion is cancelled and the change plays again.
  expect(played.map(kindOf)).toEqual(['change', 'change']);
  expect(played[1]?.el).toBe(span);
  expect(span.textContent).toBe('1847');
  expect(played[0]?.anim.playState).toBe('idle');
  // The same text again is no motion.
  await rerender(lineProps('1847', 'shown'));
  expect(played.length).toBe(2);
});

test('value-text: a pending value shimmers', async () => {
  const played = recordAnimate();
  const { container, rerender } = render(ValueText, lineProps('···', 'pending'));
  const span = valueSpan(container);
  expect(played.map(kindOf)).toEqual(['mask']);
  expect(played[0]?.el).toBe(span);
  expect(played[0]?.options.iterations).toBe(Infinity);
  // It keeps looping while the value is pending: a re-render plays nothing new and cancels nothing.
  await rerender(lineProps('···', 'pending'));
  expect(played.length).toBe(1);
  expect(played[0]?.anim.playState).toBe('running');
  // The digits land: the shimmer is cancelled and the change motion plays.
  await rerender(lineProps('1847', 'shown'));
  expect(played.map(kindOf)).toEqual(['mask', 'change']);
  expect(played[0]?.anim.playState).toBe('idle');
});

test('value-text: a still value has no motion loop', async () => {
  const played = recordAnimate();
  const { rerender } = render(ValueText, lineProps('····', 'still'));
  // A still value never resolves, so it rises in once and never shimmers.
  expect(played.map(kindOf)).toEqual(['change']);
  expect(played[0]?.options.iterations).toBe(1);
  await rerender(lineProps('····', 'still'));
  expect(played.length).toBe(1);
  expect(played.map(kindOf)).toEqual(['change']);
});

test('value-text: an unmounted span leaves no running animation', async () => {
  const played = recordAnimate();
  const { rerender } = render(ValueText, lineProps('···', 'pending'));
  expect(played.length).toBe(1);
  // A span a re-render removes is cancelled: it plays no motion of its own.
  await rerender({ text: 'The code is .', runs: [plain('The code is '), plain('.')], reduced: false });
  expect(played[0]?.anim.playState).toBe('idle');
  // A component that unmounts leaves nothing running.
  const second = render(ValueText, lineProps('···', 'pending'));
  expect(played.length).toBe(2);
  second.unmount();
  expect(played.map((p) => p.anim.playState)).toEqual(['idle', 'idle']);
});

test('value-text: a value span a re-render creates plays its motion after its flush', () => {
  const played = recordAnimate();
  let runs: readonly TextRun[] = $state.raw([plain('The code is ')]);
  render(ValueText, {
    text: 'The code is ',
    get runs() {
      return runs;
    },
    reduced: false,
  });
  expect(played).toEqual([]);
  runs = [plain('The code is '), value('1847', 'shown')];
  flushSync();
  // Exactly one change motion, on the span the flush created, and that span was already in the document.
  expect(played.map(kindOf)).toEqual(['change']);
  expect(played[0]?.el.isConnected).toBe(true);
  expect(played[0]?.el.getAttribute('data-value')).toBe('drawer');
});
