<script lang="ts">
  // The value text (per-player GM6c3): plain runs as text, each value run as its own `[data-value]` span, and the
  // value motion on that span. The motion plays from an `$effect`, after the flush that created or changed the span
  // (rule `svelte-action`: a `use:` action would pull Svelte's action runtime into the entry chunk); a span that
  // leaves and a component that unmounts cancel its `Animation`.
  import type { TextRun } from '../world/values.ts';
  import { playValue, type ValueMotion } from './value-motion.ts';

  type Props = { text: string; runs?: readonly TextRun[]; reduced: boolean };

  let { text, runs, reduced }: Props = $props();

  let root: HTMLSpanElement | undefined = $state();

  /** What each live value span last played, so a re-render plays only what is new or changed. */
  type Slot = {
    readonly text: string;
    readonly kind: ValueMotion;
    readonly reduced: boolean;
    readonly animation: Animation | null;
  };
  const slots = new Map<Element, Slot>();

  // After every flush that changed the runs or the reduced setting: play what is new or changed, cancel what left.
  $effect(() => {
    const list = runs;
    const calm = reduced;
    const host = root;
    if (host === undefined) {
      return;
    }
    const values = (list ?? []).filter((run) => run.kind === 'value');
    const live = new Set<Element>();
    Array.from(host.querySelectorAll('[data-value]')).forEach((el, i) => {
      const run = values[i];
      if (run === undefined || run.kind !== 'value') {
        return;
      }
      live.add(el);
      // A pending value shimmers until it resolves; a shown or still one rises in when it appears or changes text.
      const kind: ValueMotion = run.state === 'pending' ? 'mask' : 'change';
      const prev = slots.get(el);
      if (prev !== undefined && prev.text === run.text && prev.kind === kind && prev.reduced === calm) {
        return;
      }
      prev?.animation?.cancel();
      slots.set(el, { text: run.text, kind, reduced: calm, animation: playValue(el, kind, calm) });
    });
    for (const [el, slot] of slots) {
      if (!live.has(el)) {
        slot.animation?.cancel();
        slots.delete(el);
      }
    }
  });

  // The component left: nothing may keep animating a span that is gone.
  $effect(() => {
    return () => {
      for (const slot of slots.values()) {
        slot.animation?.cancel();
      }
      slots.clear();
    };
  });
</script>

<span class="value-text" bind:this={root}>{#if runs === undefined}{text}{:else}{#each runs as run, i (i)}{#if run.kind === 'value'}<span class="value" data-value={run.puzzle}>{run.text}</span>{:else}{run.text}{/if}{/each}{/if}</span>
