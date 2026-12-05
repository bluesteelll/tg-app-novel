// The per-player build half (per-player §4): the rules on the mark, through the per-world `VALUES_LINT`, and the text
// rules' codes and registry entry (`VALUE_TEXTS_LINT`, whose rules run from `lintValueTexts` at stage 5). Build only
// and node-free: the app program compiles this file through mechanics/index.ts, where a `node:` module, or a type
// edge into world.ts / graph.ts / emit.ts / locales.ts, turns `npm run check` red, so its input types are structural.
import type { Cond } from '../../src/mechanics/data/conditions.ts';
import { PUZZLE_RULES } from '../../src/puzzles/rules/index.ts';
import type { PuzzleTypeData } from '../../src/puzzles/rules/index.ts';
import type { ChapterId, KnotName, LineId, YieldCommand } from '../../src/story/staging.ts';
import { serverDomain } from '../../src/world/decode.ts';
import type { WorldSource } from '../../src/world/types.ts';
import type { Finding, Severity, SourceChapter } from './lint.ts';
import type { WorldLint, WorldLintInput } from './mechanics/index.ts';
import type { TextRole } from './mechanics/texts.ts';
import { domainSize } from './puzzles/code.ts';
import { PUZZLE_LINTS } from './puzzles/index.ts';
import type { PuzzleTypeLint } from './puzzles/index.ts';

/** The per-world codes: every rule on the mark is a refusal. */
export const VALUES_CODES = {
  'world/per-player-type': 'E',
  'world/per-player-domain': 'E',
  'world/entropy-floor': 'E',
  'world/per-player-runtime': 'E',
} as const satisfies Readonly<Record<string, Severity>>;
export type ValuesCode = keyof typeof VALUES_CODES;

/** The stage-5 codes: the text rules over the world lines, the ink lines and the clue surfaces. */
export const VALUE_TEXT_CODES = {
  'world/placeholder': 'E',
  'story/placeholder': 'E',
  'world/clue-shows-value': 'E',
} as const satisfies Readonly<Record<string, Severity>>;
export type ValueTextCode = keyof typeof VALUE_TEXT_CODES;

/** `ENTROPY_FLOOR` (server/src/puzzles/values.rs:18): fewer values than this and the server refuses the domain. */
export const ENTROPY_FLOOR = 1000n;

/**
 * The rules on the mark, per world: every `perPlayer` mark is refused until the runtime ships (GM6c4); its type must
 * be able to judge a domain; the emitted domain (the source's positions resolved, the type's start shown folded into
 * `exclude`) must fit the answer shape and the server's acceptance bound; and it must hold at least ENTROPY_FLOOR
 * values. The floor is read only over a domain that fits: the server refuses a malformed one before it counts it.
 */
export function valuesFindings(input: WorldLintInput): Finding[] {
  const out: Finding[] = [];
  const report = (code: ValuesCode, path: string, message: string): void => {
    out.push({ code, severity: VALUES_CODES[code], file: input.file, line: input.line(path), message });
  };
  for (const [pid, p] of Object.entries(input.world.puzzles)) {
    if (p.perPlayer === null) {
      continue;
    }
    const at = `puzzles.${pid}.perPlayer`;
    // The story tool lints listed chapters only, and `WorldLintInput` carries no chapter list, so the rule reads
    // none: a mark reaching this lint is a listed chapter's, and is refused until GM6c4 lifts it.
    report('world/per-player-runtime', at, `puzzle '${pid}' is per-player: the mark is refused until the runtime ships (GM6c4)`);
    // `PUZZLE_LINTS[p.type]` is a union of the halves; through `PuzzleTypeLint<unknown>` each half's methods take any
    // params (method bivariance), which is what a per-type call needs.
    const half: PuzzleTypeLint<unknown> = PUZZLE_LINTS[p.type];
    if (half.domainFits === undefined) {
      report('world/per-player-type', at, `puzzle '${pid}' is per-player, but type '${p.type}' has no domainFits`);
      continue;
    }
    const rules: PuzzleTypeData<string, unknown> = PUZZLE_RULES[p.type];
    const shape = rules.answerShape(p.params);
    const domain = serverDomain(p.perPlayer, shape, rules.startShown(p.params));
    const problem = half.domainFits(p.params, domain);
    if (problem !== null) {
      report('world/per-player-domain', at, `puzzle '${pid}': ${problem}`);
      continue;
    }
    const { size } = domainSize(domain, shape);
    if (size < ENTROPY_FLOOR) {
      report('world/entropy-floor', at, `puzzle '${pid}': ${size} values, under ${ENTROPY_FLOOR}`);
    }
  }
  return out;
}

/** One line of MECHANIC_LINTS, per world: the rules on the mark. */
export const VALUES_LINT = { id: 'values', codes: VALUES_CODES, lint: valuesFindings } satisfies WorldLint<ValuesCode>;
/** One line of MECHANIC_LINTS whose rules run from `lintValueTexts` in scripts/story.ts, never from the world runner. */
export const VALUE_TEXTS_LINT: WorldLint<ValueTextCode> = { id: 'value-texts', codes: VALUE_TEXT_CODES, runsFrom: 'story' };

/** One world line of the one walk, as the text rules read it: structurally `WorldTextLine` (world.ts). */
export type ValueLine = {
  readonly id: LineId;
  readonly text: string;
  readonly file: string;
  readonly line: number;
  readonly hint: boolean;
  readonly path: string;
  readonly role: TextRole;
  readonly reach: readonly Cond[];
};

/** The chapter's graph, as the text rules read it: the structural subset of `ChapterGraph` (graph.ts). */
export type ValueGraph = {
  readonly chapter: ChapterId;
  readonly knots: ReadonlyMap<KnotName, { readonly file: string; readonly line: number }>;
  readonly lines: readonly { readonly id: LineId; readonly text: string }[];
};

/** The chapter's en table, as the text rules read it: structurally `EnTable` (locales.ts). */
export type ValueEnTable = {
  readonly file: string;
  readonly entries: ReadonlyMap<string, { readonly ru: string; readonly en: string }>;
  readonly keyLine: (key: string) => number;
};

/**
 * Stage 5's input for one chapter: `lines` are the world lines of the one walk; `graph`, `yields` and `en` are null
 * when the chapter's ink did not compile or it has no en table, and the rules that read them are skipped then (such
 * a chapter already fails with its own findings).
 */
export type ValueTextsInput = {
  readonly chapter: SourceChapter;
  readonly worldFile: string;
  readonly world: WorldSource;
  readonly lines: readonly ValueLine[];
  readonly graph: ValueGraph | null;
  readonly yields: ReadonlyMap<KnotName, readonly YieldCommand[]> | null;
  readonly sources: ReadonlyMap<string, string>;
  readonly en: ValueEnTable | null;
};

/** Stage 5's text rules over one chapter; the next commit fills the body (this stub reports nothing). */
export function lintValueTexts(_input: ValueTextsInput): readonly Finding[] {
  return [];
}
