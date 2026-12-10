<script lang="ts">
  // The puzzle frame (PUZZLES-PLAN X8, X14, X17, F6, F7): the title, the prompt, the type UI from `frame.ui`, Try,
  // the status line, the attempts left, Hint, Give up with its confirmation (a linear puzzle that allows it), a load
  // failure with Retry, and the hint ladder while `ladder` is set. Presentational: GameSession writes the frame and
  // answers every callback; no timer lives here (the 429 countdown is GameSession's). There is no close button: an
  // exploration puzzle closes with BackButton, a linear one has none (`backScreen`). A new `frame.id` re-mounts the
  // frame with its type UI. Give up asks in place and keeps Yes out of Give up's place (RULINGS 60, I1): the question and No fill the
  // block that held Give up and Yes gets a block of its own below it, so a double tap on Give up never gives up; Yes
  // answers once per question. The frame is a cue family (engine plan §8.3, §8.5; GM3p): its root, keyed by the frame's
  // id, carries `data-cue-root="frame"` and holds one child, the wrapper the frame cues land on; every control declares
  // its cue, and the notice, the status and the attempts lines carry their target markers. The root is attached in an
  // effect, as the explore layer's is (RULINGS 201 E1: no `use:` action): its controls emit to `oncue`, the session's
  // bus through yields, which moves each point from the root's px to the stage host's.
  // GM8h (engine plan §7.5 "Host"): `place` picks where it renders. `frame` (the default, App's frame layer) is the
  // overlay above. `room` is a device inside its room (ExploreView's `.room`): a full-bleed root that takes no tap, the
  // compact bar anchored to the top in three rows (the title with Hint and, while a chunk failed, Retry, or Try while a
  // reached answer awaits after an offline reply, the one case a device posts by hand; the status line, or the load
  // notice in its place; the attempts), then the parts layer with the type UI: the bar comes first, so a screen reader
  // meets the title first, and paints over the parts. No give-up (a lock puzzle cannot be abandoned); the root is the
  // frame family's and the bar its frame marker. Its type UI is busy through a 429 countdown too: the bar has no Try
  // that holds it, so the parts take no press until the countdown ends.
  // `ladder` is the hint ladder alone, in a room sheet over a device, with no root: its controls emit through the
  // innermost root around it, ExploreView's. It is that sheet's panel, so it pads itself past the safe area and scrolls.
  import { cueRoot } from '../../cues/root.ts';
  import type { GestureCue } from '../../cues/types.ts';
  import { t } from '../../i18n/index.ts';
  import type { PuzzleHostProps } from '../puzzle-view.svelte.ts';
  import HintLadder from './HintLadder.svelte';

  let {
    lang,
    frame,
    ladder,
    item,
    onchange,
    ontry,
    ongiveup,
    onhint,
    onretry,
    onusehint,
    ongetmore,
    oncue,
    onreach,
    onwork,
    oncommit,
    ondemo,
    onblocked,
    place = 'frame',
  }: PuzzleHostProps = $props();

  const uid = $props.id();
  /** The frame whose Give up is asking; a new frame never inherits the question. */
  let askingFor: number | null = $state(null);

  const ended = $derived(frame !== null && (frame.line === 'solved' || frame.line === 'failed'));
  const waiting = $derived(frame !== null && frame.retryAfter !== null && frame.retryAfter > 0);
  // A reach frame's Try re-posts its reached answer, so it is off while nothing awaits (`awaiting` false).
  const canTry = $derived(frame !== null && frame.ui !== null && !frame.busy && !ended && !waiting && frame.awaiting !== false);
  const canGiveUp = $derived(frame !== null && frame.mode === 'linear' && frame.giveUp && !ended);
  const asking = $derived(frame !== null && askingFor === frame.id);

  const status = $derived.by((): string => {
    if (frame === null) {
      return '';
    }
    switch (frame.line) {
      case 'idle':
        return '';
      case 'checking':
        return t(lang, 'puzzle.checking');
      case 'wrong':
        return t(lang, 'puzzle.wrong');
      case 'solved':
        return t(lang, 'puzzle.solved');
      case 'failed':
        return t(lang, 'puzzle.failed');
      case 'offline':
        return t(lang, 'puzzle.offline');
      case 'rate-limited':
        return t(lang, 'puzzle.rate_limited', { s: frame.retryAfter ?? 0 });
      default: {
        const never: never = frame.line;
        return never;
      }
    }
  });

  function ask(): void {
    askingFor = frame?.id ?? null;
  }

  function giveUp(): void {
    if (!asking) {
      return; // the second tap of a double tap on Yes
    }
    askingFor = null;
    ongiveup();
  }

  /** The frame's root while a frame is shown; a new frame id is a new root (the key block). */
  let root: HTMLElement | null = $state(null);
  let cues: ReturnType<typeof cueRoot> | undefined;
  // Attached once per root element: a new emit must not re-attach it (that would re-stamp the root's birth).
  $effect(() => {
    const el = root;
    if (el === null) {
      return;
    }
    const r = cueRoot(el, undefined);
    cues = r;
    return () => {
      cues = undefined;
      r.destroy();
    };
  });
  // The emit: the host's `oncue`. Reads the root too, so it runs after a re-attach.
  $effect(() => {
    if (root !== null) {
      cues?.update(oncue);
    }
  });

  /**
   * A type UI's gesture step (engine plan §8.3; GM7r) as its control's `ui` cue on the host's `oncue`: the step's part
   * cell is its element, which the stage's `control` motion plays on; no point, so yields moves nothing.
   */
  function gesture(name: GestureCue, index: number): void {
    oncue?.({
      cue: { kind: 'ui', control: name, item: null, index },
      box: null,
      point: null,
      diff: [],
      el: root?.querySelector(`[data-cue-part="${index}"]`) ?? null,
    });
  }
</script>

{#if place === 'ladder'}
  {#if ladder !== null}
    <div class="ladder-place">
      <HintLadder {lang} {ladder} onuse={(tier) => onusehint(tier)} ongetmore={() => ongetmore()} />
    </div>
  {/if}
{:else if frame !== null}
  {#key frame.id}
    {#if place === 'room'}
      <section class="device" bind:this={root} data-cue-root="frame" aria-labelledby="{uid}-title">
        <div class="bar" data-cue-frame data-cue-panel="puzzle">
          <div class="row">
            <h2 id="{uid}-title" class="title">{frame.title}</h2>
            {#if frame.hintTiers > 0}
              <button type="button" data-cue="puzzle-hint" onclick={() => onhint()}>{t(lang, 'puzzle.hint')}</button>
            {/if}
            {#if frame.loadFailed}
              <button type="button" data-cue="puzzle-retry" disabled={frame.retrying} onclick={() => onretry()}>{t(lang, 'puzzle.retry')}</button>
            {:else if frame.awaiting === true && frame.line === 'offline'}
              <button type="button" data-cue="puzzle-try" disabled={!canTry} onclick={() => ontry()}>{t(lang, 'puzzle.try')}</button>
            {/if}
          </div>
          {#if frame.loadFailed}
            <p class="status failed" role="alert" data-cue-notice>{t(lang, 'puzzle.load_failed')}</p>
          {:else}
            <p class="status" role="status" data-cue-status>{status}</p>
          {/if}
          {#if frame.attemptsLeft !== null}
            <p class="attempts" data-cue-attempts>{t(lang, 'puzzle.attempts_left', { n: frame.attemptsLeft })}</p>
          {/if}
        </div>
        <div class="parts" data-cue-hit>
          {#if frame.ui !== null}
            {@const Ui = frame.ui}
            <Ui
              params={frame.params}
              answer={frame.answer}
              busy={frame.busy || ended || frame.retryAfter !== null}
              {lang}
              {onchange}
              {item}
              {onreach}
              {onwork}
              {oncommit}
              {ondemo}
              {onblocked}
              oncue={gesture}
            />
          {/if}
        </div>
      </section>
    {:else}
      <section class="frame" bind:this={root} data-cue-root="frame" aria-labelledby="{uid}-title">
        <div class="wrap" data-cue-frame data-cue-panel="puzzle">
          <h2 id="{uid}-title">{frame.title}</h2>
          <p class="prompt">{frame.prompt}</p>
          <div class="body">
            {#if frame.loadFailed}
              <div class="notice" data-cue-notice>
                <p class="failed" role="alert">{t(lang, 'puzzle.load_failed')}</p>
                <button type="button" data-cue="puzzle-retry" disabled={frame.retrying} onclick={() => onretry()}
                  >{t(lang, 'puzzle.retry')}</button
                >
              </div>
            {:else if frame.ui !== null}
              {@const Ui = frame.ui}
              <Ui
                params={frame.params}
                answer={frame.answer}
                busy={frame.busy || ended}
                {lang}
                {onchange}
                {item}
                {onreach}
                {onwork}
                {oncommit}
                {ondemo}
                {onblocked}
                oncue={gesture}
              />
            {/if}
          </div>
          <p class="status" role="status" data-cue-status>{status}</p>
          {#if frame.attemptsLeft !== null}
            <p class="attempts" data-cue-attempts>{t(lang, 'puzzle.attempts_left', { n: frame.attemptsLeft })}</p>
          {/if}
          <div class="actions">
            <button type="button" class="primary" data-cue="puzzle-try" disabled={!canTry} onclick={() => ontry()}
              >{t(lang, 'puzzle.try')}</button
            >
            {#if frame.hintTiers > 0}
              <button type="button" data-cue="puzzle-hint" onclick={() => onhint()}>{t(lang, 'puzzle.hint')}</button>
            {/if}
          </div>
          {#if canGiveUp}
            <div class="give-up">
              {#if asking}
                <div class="actions">
                  <p class="ask">{t(lang, 'puzzle.give_up_confirm')}</p>
                  <button type="button" data-cue="give-up-no" onclick={() => (askingFor = null)}>{t(lang, 'saves.no')}</button>
                </div>
                <div class="actions">
                  <button type="button" class="danger" data-cue="give-up-yes" onclick={giveUp}>{t(lang, 'puzzle.give_up_yes')}</button>
                </div>
              {:else}
                <div class="actions">
                  <button type="button" data-cue="give-up-ask" onclick={ask}>{t(lang, 'puzzle.give_up')}</button>
                </div>
              {/if}
            </div>
          {/if}
          {#if ladder !== null}
            <HintLadder {lang} {ladder} onuse={(tier) => onusehint(tier)} ongetmore={() => ongetmore()} />
          {/if}
        </div>
      </section>
    {/if}
  {/key}
{/if}

<style>
  /* The family root: full-bleed, and it holds only the wrapper (no cue target is a root, engine plan §8.1). */
  .frame {
    width: 100%;
    height: 100%;
    /* App's frame layer passes taps through; the frame takes them back. */
    pointer-events: auto;
  }

  /*
   * A device's root and parts layer cover the room yet take no tap, so a tap beside the device reaches the room under
   * it (engine plan §7.5 "Host"); the bar takes its taps back here, each part in its type UI (`auto` on its own hit).
   */
  .device,
  .parts {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  /*
   * The bar comes before the parts in the DOM (a screen reader meets the title first) yet paints and takes taps over
   * them: the device is its own stacking context, so the bar's `z-index` orders it inside the device only, and the
   * device as a whole keeps its place under the ribbon, the explore bar and every sheet.
   */
  .device {
    isolation: isolate;
  }

  /*
   * The bar sits under the Telegram header, in three rows: one button row that never wraps (44 px), the status clamped
   * to two 18 px lines, the attempts line. Its height follows the status, 118 px at most (6 + 44 + 4 + 36 + 4 + 18 + 6),
   * the most the device band is sized for (`DEVICE_BAR_CSS_H`, scripts/story/mechanics/devices.ts).
   */
  .bar {
    position: absolute;
    z-index: 1;
    top: calc(var(--app-inset-top, 0px) + var(--mock-back-height, 0px) / var(--col-scale, 1) + 8px);
    right: 0;
    left: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 6px calc(var(--app-inset-right, 0px) + 6px) 6px calc(var(--app-inset-left, 0px) + 6px);
    pointer-events: auto;
    background: var(--tg-theme-bg-color, #17171c);
    color: var(--tg-theme-text-color, #fff);
  }

  .row {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 8px;
  }

  .title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    font-size: 16px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .bar button {
    min-width: 44px;
    min-height: 44px;
    padding: 8px 12px;
  }

  .bar .status,
  .bar .attempts {
    font-size: 14px;
    line-height: 18px;
  }

  .bar .status {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }

  /*
   * The ladder place is its room sheet's panel: it pads itself past the safe area and scrolls, as every explore sheet
   * does (Inventory.svelte), with no background of its own, so the sheet's backdrop stays around the ladder's card.
   */
  .ladder-place {
    box-sizing: border-box;
    height: 100%;
    overflow-y: auto;
    padding: calc(var(--app-inset-top, 0px) + 16px) calc(var(--app-inset-right, 0px) + 16px)
      calc(var(--app-inset-bottom, 0px) + 16px) calc(var(--app-inset-left, 0px) + 16px);
  }

  .wrap {
    display: flex;
    flex-direction: column;
    gap: 12px;
    height: 100%;
    box-sizing: border-box;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: calc(var(--app-inset-top, 0px) + var(--mock-back-height, 0px) + 16px)
      calc(var(--app-inset-right, 0px) + 20px)
      calc(var(--app-inset-bottom, 0px) + 16px) calc(var(--app-inset-left, 0px) + 20px);
    /* The scene draws the puzzle's close-up. Keep the centre clear between the text bands. */
    --panel: var(--tg-theme-bg-color, #17171c);
    background: linear-gradient(to bottom, var(--panel) 8%, transparent 28%, transparent 47%, var(--panel) 67%);
    color: var(--tg-theme-text-color, #fff);
  }

  .wrap > h2,
  .wrap > .prompt {
    background: var(--panel);
    border-radius: 6px;
    padding: 4px 8px;
  }

  h2,
  p {
    margin: 0;
  }

  h2 {
    font-size: 20px;
  }

  .prompt,
  .ask {
    overflow-wrap: anywhere;
  }

  /* The controls sit in the lower half (X17): the body takes the free space above them. */
  .body {
    display: flex;
    flex: 1 0 auto;
    flex-direction: column;
    justify-content: flex-end;
    align-items: center;
    gap: 10px;
  }

  .status,
  .attempts {
    min-height: 1.25em;
    color: var(--tg-theme-hint-color, #9a9aa6);
    font-size: 14px;
    text-align: center;
  }

  .failed {
    color: var(--tg-theme-destructive-text-color, #ff6b6b);
  }

  /* The load notice keeps the body's column: its text over Retry, centred. */
  .notice {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
  }

  .give-up {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  button {
    min-height: 48px;
    padding: 12px 16px;
    border: 0;
    border-radius: 12px;
    background: var(--tg-theme-secondary-bg-color, #2a2a32);
    color: inherit;
    font: inherit;
    font-size: 16px;
    white-space: nowrap;
  }

  .primary {
    flex: 1;
    background: var(--tg-theme-button-color, #5aa0ff);
    color: var(--tg-theme-button-text-color, #fff);
  }

  .danger {
    color: var(--tg-theme-destructive-text-color, #ff6b6b);
  }

  button:disabled {
    opacity: 0.5;
  }
</style>
