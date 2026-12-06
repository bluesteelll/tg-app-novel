// Per-player GM6c3: the value motion table against the cue gate, and what `playValue` hands to `Element.animate`.
// Vitest's unit project has no DOM, so the element under test carries its own `animate`.
import { expect, test } from 'vitest';

import { MIN_VISIBLE_MS } from '../cues/types.ts';
import { keyframesVisible } from '../cues/visible.ts';
import { playValue, VALUE_MOTIONS, type ValueMotion } from './value-motion.ts';

type Call = { readonly keyframes: readonly Keyframe[]; readonly options: KeyframeAnimationOptions | undefined };

/** A value span stand-in that records what `playValue` asked it to play. */
function fakeSpan(): { el: Element; calls: Call[] } {
  const calls: Call[] = [];
  const el = {
    animate(keyframes: readonly Keyframe[], options?: KeyframeAnimationOptions): Animation {
      calls.push({ keyframes, options });
      return { cancel: () => undefined } as unknown as Animation;
    },
  };
  return { el: el as unknown as Element, calls };
}

/** A WebView without `Element.animate`: the motion is absent, never a throw. */
const NO_ANIMATE = {} as unknown as Element;

const KINDS = Object.keys(VALUE_MOTIONS) as readonly ValueMotion[];

test('value-motion: every value motion changes a visible property for >= 120 ms', () => {
  // Non-vacuous: the table holds exactly the two kinds the plan names.
  expect(Object.keys(VALUE_MOTIONS).sort()).toEqual(['change', 'mask']);
  for (const kind of KINDS) {
    const { full, reduced } = VALUE_MOTIONS[kind];
    for (const [form, def] of [
      ['full', full],
      ['reduced', reduced],
    ] as const) {
      expect(keyframesVisible(def.keyframes), `${kind} ${form}`).toBe(true);
      expect(def.ms, `${kind} ${form}`).toBeGreaterThanOrEqual(MIN_VISIBLE_MS);
    }
    // A reduced twin equal to the full form is no twin: reduced motion would still travel and blur.
    expect(full.keyframes, kind).not.toEqual(reduced.keyframes);
  }
  // What a span receives: the table's own keyframes and timing, one pass for a change and a loop for a mask.
  const { el, calls } = fakeSpan();
  for (const kind of KINDS) {
    const def = VALUE_MOTIONS[kind].full;
    expect(playValue(el, kind, false), kind).not.toBeNull();
    const call = calls.at(-1);
    expect(call?.keyframes, kind).toEqual(def.keyframes);
    expect(call?.options?.duration, kind).toBe(def.ms);
    expect(call?.options?.easing, kind).toBe(def.easing);
    expect(call?.options?.iterations, kind).toBe(kind === 'mask' ? Infinity : 1);
  }
  expect(playValue(NO_ANIMATE, 'change', false)).toBeNull();
});

test('value-motion: reduced motion animates opacity only', () => {
  for (const kind of KINDS) {
    const { reduced } = VALUE_MOTIONS[kind];
    expect(reduced.keyframes.length, kind).toBeGreaterThanOrEqual(2);
    for (const frame of reduced.keyframes) {
      expect(Object.keys(frame).filter((k) => k !== 'offset'), kind).toEqual(['opacity']);
    }
    expect(new Set(reduced.keyframes.map((f) => f.opacity)).size, kind).toBeGreaterThan(1);
    // The reduced setting selects the twin; it never drops the motion.
    const { el, calls } = fakeSpan();
    expect(playValue(el, kind, true), kind).not.toBeNull();
    expect(calls.at(-1)?.keyframes, kind).toEqual(reduced.keyframes);
  }
});
