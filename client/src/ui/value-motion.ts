// Per-player GM6c3: the two value motions, played with our own `Element.animate` (rule `waapi`), never a Svelte
// transition directive or an action (rule `svelte-action`, which keeps Svelte's action runtime out of the entry
// chunk). Values only, no value import: the engine closure gains this file alone and the entry closure gains nothing.
// `value-motion.test.ts` holds the table to the cue gate (`MIN_VISIBLE_MS`, `keyframesVisible`).

export type ValueMotion = 'change' | 'mask';
export type ValueMotionDef = {
  readonly keyframes: readonly Keyframe[];
  readonly ms: number;
  readonly easing: string;
};

const FADE_IN: readonly Keyframe[] = [{ opacity: 0 }, { opacity: 1 }];
const SHIMMER_OPACITY: readonly Keyframe[] = [{ opacity: 0.55 }, { opacity: 1 }, { opacity: 0.55 }];

/**
 * The two value motions (design defaults, per-player `05-client-half.md` §5.3): `change` rises the new digits in
 * (opacity 0 -> 1, 6 px up, 4 px of blur) over 320 ms; `mask` shimmers a pending `·` run for 1,200 ms per cycle and
 * loops for as long as the value stays pending. Reduced motion keeps each motion's own `ms` and easing and animates
 * opacity only (the cue stage's convention, engine plan §8.6).
 *
 * The mask sweeps opacity and `filter`, not the plan's `background-position` light sweep: `keyframesVisible`
 * (`cues/visible.ts`) judges `background` and never `background-position`, so a position-only sweep would fail this
 * lane's own gate, and a sweep needs a theme colour the value span does not own.
 */
export const VALUE_MOTIONS: {
  readonly [K in ValueMotion]: { readonly full: ValueMotionDef; readonly reduced: ValueMotionDef };
} = {
  change: {
    full: {
      keyframes: [
        { opacity: 0, transform: 'translateY(6px)', filter: 'blur(4px)' },
        { opacity: 1, transform: 'none', filter: 'none' },
      ],
      ms: 320,
      easing: 'ease-out',
    },
    reduced: { keyframes: FADE_IN, ms: 320, easing: 'ease-out' },
  },
  mask: {
    full: {
      keyframes: [
        { opacity: 0.55, filter: 'brightness(1.6)' },
        { opacity: 1, filter: 'brightness(1)' },
        { opacity: 0.55, filter: 'brightness(1.6)' },
      ],
      ms: 1200,
      easing: 'ease-in-out',
    },
    reduced: { keyframes: SHIMMER_OPACITY, ms: 1200, easing: 'ease-in-out' },
  },
};

/**
 * Plays `kind` on one value span; the caller cancels the returned `Animation` when the span changes again or leaves.
 * Null where `el.animate` is not a function: the value then shows at once.
 */
export function playValue(el: Element, kind: ValueMotion, reduced: boolean): Animation | null {
  if (typeof el.animate !== 'function') {
    return null;
  }
  const def = VALUE_MOTIONS[kind][reduced ? 'reduced' : 'full'];
  // `animate` copies its keyframes and never writes them; the table's readonly view is ours.
  return el.animate(def.keyframes as Keyframe[], {
    duration: def.ms,
    easing: def.easing,
    // A mask loops while its value is pending; a change plays once and leaves the span at its own style.
    iterations: kind === 'mask' ? Infinity : 1,
    fill: 'none',
  });
}
