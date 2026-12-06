// The line reveal (PROTOTYPE-PLAN "Localization"): time-based, by grapheme (Intl.Segmenter, iOS 14.1+; by code
// point in a WebView without it, K17), into two spans written through `textContent` only, so story text is never
// parsed as markup. The unrevealed rest stays in the layout (the caller hides it), so the box does not reflow as the
// line grows. One frame at most is pending. A text with value runs (per-player GM6c3) is written through the run
// elements its target holds, one per run, a value run being one reveal step; the writer fills those elements and
// never creates, removes or re-parents one.

import type { TextRun } from '../world/values.ts';

/** The player's text speed; `instant` shows each line whole. */
export type TextSpeed = 'slow' | 'normal' | 'fast' | 'instant';

/** Graphemes per second of each timed speed. */
export const GRAPHEMES_PER_SECOND = { slow: 25, normal: 45, fast: 80 } as const;

/** The frame source: the page's rAF and clock, or a test's. */
export type FrameClock = { now(): number; request(cb: (t: number) => void): number; cancel(id: number): void };

/** One element the reveal fills; a span that holds one element per run exposes them as its `children`. */
export type RevealSpan = {
  textContent: string | null;
  readonly children?: ArrayLike<RevealSpan>;
};

/**
 * Where the reveal writes: the shown part and the rest. A target that holds one element per run inside each span
 * either names them (`shownRuns` / `restRuns`) or leaves the writer to read the spans' element children.
 */
export type Reveal = {
  shown: RevealSpan;
  rest: RevealSpan;
  readonly shownRuns?: readonly RevealSpan[];
  readonly restRuns?: readonly RevealSpan[];
};

/** One reveal at a time over one target. */
export interface Typewriter {
  /**
   * Reveals `text` from its start, cancelling the reveal in progress (whose end is then never reported). `instant`,
   * reduced motion or an empty text show it whole at once.
   */
  start(text: string, o: { speed: TextSpeed; reducedMotion: boolean; runs?: readonly TextRun[] }): void;
  /**
   * The SAME reveal generation with new text: the revealed count is kept (and clamped to the new total), a finished
   * line shows the whole new text at once, and no second `onDone` is reported.
   */
  retext(text: string, runs: readonly TextRun[] | undefined, o: { speed: TextSpeed; reducedMotion: boolean }): void;
  /** Shows the running line whole; a no-op when nothing runs. */
  complete(): void;
  /** Holds the reveal; the held time does not count. */
  pause(): void;
  resume(): void;
  /** A line is being revealed (also while paused). */
  running(): boolean;
  /** Cancels the frame; every later call is a no-op and nothing is reported. */
  destroy(): void;
}

/** The segmenter, probed once per module instance: undefined before the probe, null where there is none. */
let segmenter: Intl.Segmenter | null | undefined;

/**
 * The user-perceived characters of `text`, so a reveal never splits an emoji or a combining mark. Without
 * Intl.Segmenter they are its code points: a reveal may then split an emoji for a frame, and the finished line is whole.
 */
export function graphemes(text: string): string[] {
  if (segmenter === undefined) {
    segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  }
  return segmenter === null ? Array.from(text) : Array.from(segmenter.segment(text), (s) => s.segment);
}

/**
 * A typewriter over `target`. `onDone` fires exactly once per `start()`, synchronously, when the whole line is shown:
 * at its natural end (in a frame), on `complete()`, or inside `start()` itself for an instant line.
 */
export function createTypewriter(target: Reveal, deps: { clock: FrameClock; onDone: () => void }): Typewriter {
  const { clock, onDone } = deps;
  let text = '';
  /** The runs in effect: a text without value runs has none, and the writer then fills the spans themselves. */
  let runs: readonly TextRun[] | undefined;
  /** Code-unit offset of each reveal step: `ends[n]` is where the first n steps end. */
  let ends: number[] = [0];
  let shownCount = 0;
  let perSecond = 0;
  let startedAt = 0;
  let pausedFor = 0;
  let pausedAt: number | null = null;
  let frame: number | null = null;
  let revealing = false;
  let destroyed = false;

  const total = (): number => ends.length - 1;

  /** The runs of `next`, when their texts concatenate to it; any other answer is no runs at all. */
  const runsOf = (next: string, nextRuns: readonly TextRun[] | undefined): readonly TextRun[] | undefined =>
    nextRuns !== undefined && nextRuns.length > 0 && nextRuns.map((run) => run.text).join('') === next
      ? nextRuns
      : undefined;

  /** The steps of `next`: a value run is one step, a plain run its graphemes. */
  const endsOf = (next: string, nextRuns: readonly TextRun[] | undefined): number[] => {
    const out = [0];
    const steps =
      nextRuns === undefined
        ? graphemes(next)
        : nextRuns.flatMap((run) => (run.kind === 'value' ? [run.text] : graphemes(run.text)));
    for (const step of steps) {
      out.push((out.at(-1) ?? 0) + step.length);
    }
    return out;
  };

  /**
   * Writes `text.slice(from, to)` into `span`: through its run elements when it holds one per run, else as the span's
   * own text - what a run-less target gets, and what a target whose elements disagree with the runs falls back to.
   */
  const fill = (span: RevealSpan, from: number, to: number, members: readonly RevealSpan[] | undefined): void => {
    const list = runs;
    if (list === undefined) {
      span.textContent = text.slice(from, to);
      return;
    }
    const els = members ?? (span.children === undefined ? undefined : Array.from(span.children));
    if (els === undefined || els.length !== list.length) {
      span.textContent = text.slice(from, to);
      return;
    }
    let at = 0;
    for (const [i, run] of list.entries()) {
      const start = at;
      at += run.text.length;
      const el = els[i];
      if (el !== undefined) {
        el.textContent = text.slice(Math.max(from, start), Math.min(to, at));
      }
    }
  };

  const write = (n: number): void => {
    shownCount = n;
    const cut = ends[n] ?? text.length;
    fill(target.shown, 0, cut, target.shownRuns);
    fill(target.rest, cut, text.length, target.restRuns);
  };

  const cancel = (): void => {
    if (frame !== null) {
      clock.cancel(frame);
      frame = null;
    }
  };

  const finish = (): void => {
    cancel();
    revealing = false;
    pausedAt = null;
    write(total());
    onDone();
  };

  const tick = (): void => {
    frame = null;
    const n = Math.floor(((clock.now() - startedAt - pausedFor) * perSecond) / 1000);
    if (n >= total()) {
      finish();
      return;
    }
    if (n !== shownCount) {
      write(n);
    }
    frame = clock.request(tick);
  };

  return {
    start: (next, o) => {
      if (destroyed) {
        return;
      }
      cancel();
      text = next;
      runs = runsOf(next, o.runs);
      ends = endsOf(next, runs);
      pausedFor = 0;
      pausedAt = null;
      if (o.speed === 'instant' || o.reducedMotion || total() === 0) {
        revealing = false;
        write(total());
        onDone();
        return;
      }
      perSecond = GRAPHEMES_PER_SECOND[o.speed];
      startedAt = clock.now();
      revealing = true;
      write(0);
      frame = clock.request(tick);
    },
    retext: (next, nextRuns, o) => {
      if (destroyed) {
        return;
      }
      text = next;
      runs = runsOf(next, nextRuns);
      ends = endsOf(next, runs);
      if (revealing) {
        // The generation continues: its frame, its start and its held time are untouched, and the revealed count is
        // kept and clamped to the new total.
        if (o.speed !== 'instant') {
          perSecond = GRAPHEMES_PER_SECOND[o.speed];
        }
        write(Math.min(shownCount, total()));
        return;
      }
      // A finished line shows the whole new text at once; the generation stays finished, so no frame is requested and
      // `finish()` cannot report a second end.
      write(total());
    },
    complete: () => {
      if (!destroyed && revealing) {
        finish();
      }
    },
    pause: () => {
      if (!destroyed && revealing && pausedAt === null) {
        pausedAt = clock.now();
        cancel();
      }
    },
    resume: () => {
      if (!destroyed && revealing && pausedAt !== null) {
        pausedFor += clock.now() - pausedAt;
        pausedAt = null;
        frame = clock.request(tick);
      }
    },
    running: () => revealing,
    destroy: () => {
      destroyed = true;
      revealing = false;
      cancel();
    },
  };
}

/** The page's frames: `performance.now()` and `requestAnimationFrame`. */
export function browserFrameClock(): FrameClock {
  return {
    now: () => performance.now(),
    request: (cb) => requestAnimationFrame(cb),
    cancel: (id) => cancelAnimationFrame(id),
  };
}
