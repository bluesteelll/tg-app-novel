<script lang="ts">
  // The dialogue box (F2 "Tap"): one typewriter per mounted box. A tap during the reveal completes the line and
  // nothing else; any other tap is `onadvance`, which the caller routes to the scene or the story. The line's end
  // reaches `ondone` in a microtask, never inside this component's effects, and never after a newer line or unmount.
  // With no line and the game's offer (`stageTap`: a pending paid start, D11 / Q64), the empty stage is one more
  // `onadvance`: a transparent button over the stage, outside the hidden box, under the quick bar and the choices.
  import { untrack } from 'svelte';

  import { t, type Lang } from '../i18n/index.ts';
  import type { TextRun } from '../world/values.ts';
  import ValueText from './ValueText.svelte';
  import type { LineView } from './state.svelte.ts';
  import { browserFrameClock, createTypewriter, type FrameClock, type TextSpeed, type Typewriter } from './typewriter.ts';

  type Props = {
    line: LineView | null;
    speed: TextSpeed;
    reducedMotion: boolean;
    paused: boolean;
    lang: Lang;
    onadvance: () => void;
    ondone?: () => void;
    clock?: FrameClock;
    stageTap?: boolean;
  };

  let { line, speed, reducedMotion, paused, lang, onadvance, ondone, clock, stageTap = false }: Props = $props();

  let shownEl: HTMLSpanElement | undefined = $state();
  let restEl: HTMLSpanElement | undefined = $state();
  let typewriter: Typewriter | null = null;
  /** The line the typewriter was last started with; `undefined` before the first start. */
  let started: LineView | null | undefined = undefined;
  /** The reveal in progress; a reported end counts only while it is still this one. */
  let current: object | null = null;

  function finished(): void {
    const ended = current;
    if (ended === null) {
      return;
    }
    queueMicrotask(() => {
      if (ended === current) {
        ondone?.();
      }
    });
  }

  /**
   * The reveal target's run elements: one per run inside each span, a value run carrying `data-value`. They are built
   * here and not rendered: the writer fills a span's own `textContent` for a line without runs, and that destroys the
   * anchors of a block rendered inside the span (measured: after such a write an `{#each}` in the span inserts
   * nothing). Rebuilding before every write keeps the target and the runs in step.
   */
  function runElements(runs: readonly TextRun[] | undefined): void {
    const list = runs ?? [];
    for (const host of [shownEl, restEl]) {
      if (host === undefined) {
        continue;
      }
      while (host.children.length > list.length) {
        host.lastElementChild?.remove();
      }
      while (host.children.length < list.length) {
        host.append(document.createElement('span'));
      }
      for (const [i, run] of list.entries()) {
        const el = host.children[i];
        if (el === undefined) {
          continue;
        }
        if (run.kind === 'value') {
          el.setAttribute('data-value', run.puzzle);
        } else {
          el.removeAttribute('data-value');
        }
      }
    }
  }

  // Mount: the typewriter lives as long as the box. Its clock is read once: a new identity is no new box.
  $effect(() => {
    if (shownEl === undefined || restEl === undefined) {
      return;
    }
    const tw = createTypewriter(
      { shown: shownEl, rest: restEl },
      { clock: untrack(() => clock) ?? browserFrameClock(), onDone: finished },
    );
    typewriter = tw;
    return () => {
      current = null;
      typewriter = null;
      tw.destroy();
    };
  });

  // Each new line restarts the reveal; a new view of the SAME reveal (a value change re-renders the line in
  // place) retexts it and keeps the reveal in progress. The effect can re-run for the same line (a parent
  // re-rendering its props), which must not restart it.
  $effect(() => {
    const next = line;
    untrack(() => {
      if (typewriter === null || next === started) {
        return;
      }
      const sameReveal =
        next !== null && started !== null && started !== undefined && next.reveal === started.reveal;
      started = next;
      if (sameReveal) {
        // The generation continues: `current` is NOT replaced, so a reported end still counts and no second
        // `ondone` can be queued; the typewriter's own contract reports no second done for a finished line.
        runElements(next.runs);
        typewriter.retext(next.text, next.runs, { speed, reducedMotion });
        if (paused) {
          typewriter.pause();
        }
        return;
      }
      current = next === null ? null : {};
      runElements(next?.runs);
      typewriter.start(next?.text ?? '', { speed, reducedMotion, runs: next?.runs });
      if (paused) {
        typewriter.pause();
      }
    });
  });

  // The panel left the foreground (`deactivated`) or came back.
  $effect(() => {
    const hold = paused;
    untrack(() => (hold ? typewriter?.pause() : typewriter?.resume()));
  });

  function tap(): void {
    if (typewriter !== null && typewriter.running()) {
      typewriter.complete();
    } else {
      onadvance();
    }
  }
</script>

<div class="dialogue" data-line-id={line?.lineId} hidden={line === null}>
  <button type="button" class="tap" aria-label={t(lang, 'quick.advance')} onclick={tap}>
    {#if line !== null && line.speaker !== null}
      <span class="speaker">{line.speaker}</span>
    {/if}
    <span class="text"><span data-reveal="shown" bind:this={shownEl}></span><span
        class="rest"
        data-reveal="rest"
        bind:this={restEl}
      ></span></span
    >
  </button>
  <p class="live" aria-live="polite">
    {#if line !== null}
      {#if line.speaker !== null}<span>{line.speaker}</span>{/if}
      <ValueText text={line.text} runs={line.runs} reduced={reducedMotion} />
    {/if}
  </p>
</div>
{#if line === null && stageTap}
  <button type="button" class="stage-tap" aria-label={t(lang, 'quick.advance')} onclick={onadvance}></button>
{/if}

<style>
  .dialogue {
    position: absolute;
    inset: auto 0 0 0;
    padding: 0 calc(var(--app-inset-right, 0px) + 12px) calc(var(--app-inset-bottom, 0px) + 12px)
      calc(var(--app-inset-left, 0px) + 12px);
  }

  .dialogue[hidden] {
    display: none;
  }

  .tap {
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: 100%;
    min-height: 120px;
    box-sizing: border-box;
    padding: 14px 16px;
    border: 0;
    border-radius: 14px;
    background: rgb(12 12 16 / 86%);
    color: #fff;
    font: inherit;
    font-size: 17px;
    line-height: 1.45;
    text-align: left;
    white-space: pre-wrap;
    user-select: none;
  }

  .speaker {
    font-weight: 600;
    opacity: 0.85;
  }

  .rest {
    visibility: hidden;
  }

  /* The whole stage inside the safe area, painting nothing. A button's auto size is its content's (HTML button
     layout), so the box is sized explicitly. */
  .stage-tap {
    position: absolute;
    top: var(--app-inset-top, 0px);
    left: var(--app-inset-left, 0px);
    width: calc(100% - var(--app-inset-left, 0px) - var(--app-inset-right, 0px));
    height: calc(100% - var(--app-inset-top, 0px) - var(--app-inset-bottom, 0px));
    margin: 0;
    border: 0;
    padding: 0;
    background: transparent;
    -webkit-tap-highlight-color: transparent;
  }

  /* Read by assistive technology only: the full line at once, not every revealed grapheme. */
  .live {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
