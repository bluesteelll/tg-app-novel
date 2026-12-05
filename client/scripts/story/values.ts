// The per-player build half (per-player §4): the rules on the mark, through the per-world `VALUES_LINT`, and the text
// rules' codes and registry entry (`VALUE_TEXTS_LINT`, whose rules run from `lintValueTexts` at stage 5). Build only
// and node-free: the app program compiles this file through mechanics/index.ts, where a `node:` module, or a type
// edge into world.ts / graph.ts / emit.ts / locales.ts, turns `npm run check` red, so its input types are structural.
import { lockOf } from '../../src/explore/reduce.ts';
import type { Cond } from '../../src/mechanics/data/conditions.ts';
import { PUZZLE_RULES } from '../../src/puzzles/rules/index.ts';
import type { PuzzleTypeData } from '../../src/puzzles/rules/index.ts';
import type { AssetIndex, ChapterId, KnotName, LineId, YieldCommand } from '../../src/story/staging.ts';
import { parseTags } from '../../src/story/tags.ts';
import { serverDomain } from '../../src/world/decode.ts';
import type { WorldSource } from '../../src/world/types.ts';
import { placeholders } from '../../src/world/values.ts';
import type { Placeholder } from '../../src/world/values.ts';
import { classify } from './classify.ts';
import type { LineClass } from './classify.ts';
import { tagsOf } from './lint.ts';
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

/** Where a text is written, as a finding names it: a world line of the walk or an ink line of the graph. */
type TextAt = { readonly id: LineId; readonly file: string; readonly line: number };

/**
 * The chapter's graph, as the text rules read it: the structural subset of `ChapterGraph` (graph.ts) — where each
 * knot is written, and every ID'd line and choice text with its place (`StoryLine`).
 */
export type ValueGraph = {
  readonly chapter: ChapterId;
  readonly knots: ReadonlyMap<KnotName, { readonly file: string; readonly line: number }>;
  readonly lines: readonly { readonly id: LineId; readonly text: string; readonly file: string; readonly line: number }[];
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

/** An asset index that knows nothing: the linear rule reads a yield tag's own arguments, and an asset tag on the same
 *  line errors without touching its `puzzle` command. */
const NO_ASSETS: AssetIndex = { hasBg: () => false, hasExpr: () => false, hasChar: () => false, hasCg: () => false, hasTrack: () => false, hasSfx: () => false };

/** `s`'s conjuncts: itself, or the members of its `all` (a module atom's index signature keeps `in` from narrowing). */
function conjuncts(s: Cond): readonly Cond[] {
  const all: unknown = (s as Readonly<Record<string, unknown>>)['all'];
  return Array.isArray(all) ? (all as readonly Cond[]) : [s];
}

/** Structural equality of two conditions; key order does not matter. */
function sameCond(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameCond(x, b[i]));
  }
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && sameCond((a as Readonly<Record<string, unknown>>)[k], (b as Readonly<Record<string, unknown>>)[k]));
  }
  return a === b;
}

/** Whether clue `c` contains `s`: every conjunct of `s` is a conjunct of `c`, so `s` holds whenever `c` does. */
function contains(c: Cond, s: Cond): boolean {
  const own = conjuncts(c);
  return conjuncts(s).every((x) => own.some((y) => sameCond(x, y)));
}

/** Whether `text` holds a placeholder of `pid`. */
function holds(text: string, pid: string): boolean {
  const parsed = placeholders(text);
  return parsed.ok && parsed.value.some((s) => s.ph.puzzle === pid);
}

/** The placeholders of a text as one comparable string: their multiset, order aside. */
function multiset(phs: readonly Placeholder[]): string {
  return phs.map((p) => `${p.puzzle}.${p.index ?? ''}`).sort().join(' ');
}

/** The placeholders of a text as they are written. */
function show(phs: readonly Placeholder[]): string {
  return phs.map((p) => (p.index === null ? `$code(${p.puzzle})` : `$code(${p.puzzle}.${p.index})`)).join(' ');
}

/** Whether the line's tags write a `puzzle` yield of `pid` (the shared tag parser; no second grammar). */
function yieldsPuzzle(cls: LineClass, pid: string): boolean {
  const tags = tagsOf(cls).map((t) => t.text);
  return tags.length > 0 && parseTags(tags, NO_ASSETS).commands.some((c) => c.kind === 'puzzle' && c.puzzle === pid);
}

/**
 * The linear rule's verdict and where to report it: `shows` is null when the rule is skipped (no graph, no yields, no
 * knot, no source). A clue line is a plain top-level `text` line holding the placeholder, between the knot header and
 * the yield, with no choice, gather, stitch or block between them: it is then on every path.
 */
function linearShows(input: ValueTextsInput, pid: string): { readonly shows: boolean | null; readonly file: string; readonly line: number } {
  const skip = { shows: null, file: input.worldFile, line: 0 };
  if (input.graph === null || input.yields === null) {
    return skip;
  }
  const knot = [...input.yields].find(([, cmds]) => cmds.some((c) => c.kind === 'puzzle' && c.puzzle === pid))?.[0];
  const node = knot === undefined ? undefined : input.graph.knots.get(knot);
  const text = node === undefined ? undefined : input.sources.get(node.file);
  if (node === undefined || text === undefined) {
    return skip;
  }
  let clue = false;
  for (const l of classify(text).slice(node.line)) {
    if (l.cls.kind === 'knot' || yieldsPuzzle(l.cls, pid)) {
      break;
    }
    if (l.cls.kind === 'choice' || l.cls.kind === 'gather' || l.cls.kind === 'stitch' || l.cls.kind.startsWith('block-')) {
      return { shows: false, file: node.file, line: l.line };
    }
    if (l.cls.kind === 'text' && !l.cls.text.includes('{') && holds(l.cls.text, pid)) {
      clue = true;
    }
  }
  return { shows: clue, file: node.file, line: node.line };
}

/**
 * Stage 5's text rules over one chapter: `world/placeholder` over every world line of the walk (the grammar, a
 * per-player puzzle of this chapter, an index in 1..len, the surface by role, a hint naming only its own puzzle, the
 * same multiset in ru and en), `story/placeholder` over the chapter's ink lines and choice texts (the same rules
 * without the surface rule, which a role decides) and `world/clue-shows-value` per per-player puzzle (a declared
 * clue that contains the reach of a read line holding the placeholder, or, for a linear puzzle, a plain clue line
 * before its yield).
 */
export function lintValueTexts(input: ValueTextsInput): readonly Finding[] {
  const out: Finding[] = [];
  const report = (code: ValueTextCode, file: string, line: number, message: string): void => {
    out.push({ code, severity: VALUE_TEXT_CODES[code], file, line, message });
  };
  // The chapter's per-player puzzles with their answer length and declared clues, every hint text's own puzzle (a
  // static puzzle's hint included: a hint names only its own puzzle), and the puzzles a lock carries (not linear).
  const marked = new Map<string, { readonly len: number; readonly clues: readonly Cond[] }>();
  const hintOwner = new Map<string, string>();
  const locked = new Set<string>();
  for (const [pid, p] of Object.entries(input.world.puzzles)) {
    for (const h of p.hints) {
      hintOwner.set(h.id, pid);
    }
    if (p.perPlayer !== null) {
      const rules: PuzzleTypeData<string, unknown> = PUZZLE_RULES[p.type];
      marked.set(pid, { len: rules.answerShape(p.params).len, clues: p.clues });
    }
  }
  for (const section of Object.values(input.world.sections)) {
    for (const room of Object.values(section.rooms)) {
      for (const h of room.hotspots) {
        const puzzle = lockOf(h)?.puzzle ?? null;
        if (puzzle !== null) {
          locked.add(puzzle);
        }
      }
    }
  }

  const read = (code: ValueTextCode, text: string, at: TextAt): readonly Placeholder[] | null => {
    const parsed = placeholders(text);
    if (!parsed.ok) {
      report(code, at.file, at.line, `${at.id}: the placeholder at offset ${parsed.error.at} is not $code(<local>) or $code(<local>.<index>)`);
      return null;
    }
    return parsed.value.map((s) => s.ph);
  };
  /** Whether `ph` names a per-player puzzle of the chapter with an index in 1..len; the refusal is reported under `code`. */
  const names = (code: ValueTextCode, at: TextAt, ph: Placeholder): boolean => {
    const len = marked.get(ph.puzzle)?.len;
    if (len === undefined) {
      report(code, at.file, at.line, `${at.id}: $code(${ph.puzzle}) names no per-player puzzle of ${input.chapter.id}`);
      return false;
    }
    if (ph.index !== null && ph.index > len) {
      report(code, at.file, at.line, `${at.id}: $code(${ph.puzzle}.${ph.index}) is past the puzzle's ${len} entries`);
      return false;
    }
    return true;
  };
  /** The en text must hold the same placeholders as the ru text: its own are read through the multiset, never judged twice. */
  const sameInEn = (code: ValueTextCode, at: TextAt, ru: readonly Placeholder[], en: readonly Placeholder[] | null): void => {
    if (en !== null && multiset(ru) !== multiset(en)) {
      report(code, at.file, at.line, `${at.id}: the ru and en texts hold different placeholders (${show(ru)} / ${show(en)})`);
    }
  };
  for (const l of input.lines) {
    const ru = read('world/placeholder', l.text, l);
    const entry = input.en?.entries.get(l.id);
    const en = entry === undefined ? null : read('world/placeholder', entry.en, l);
    if (ru === null) {
      continue; // the grammar finding says why; nothing else can be read of it
    }
    if (ru.length === 0 && (en === null || en.length === 0)) {
      continue;
    }
    for (const ph of ru) {
      if (!names('world/placeholder', l, ph)) {
        continue;
      }
      if (l.role === 'hint') {
        const owner = hintOwner.get(l.id);
        if (owner !== ph.puzzle) {
          report('world/placeholder', l.file, l.line, `${l.id}: a hint of ${owner ?? 'no puzzle'} names $code(${ph.puzzle}): a hint names only its own puzzle`);
        }
      } else if (l.role !== 'read') {
        report('world/placeholder', l.file, l.line, `${l.id}: a placeholder in a ${l.role} text: only a read text and a puzzle's own hints may hold one`);
      }
    }
    sameInEn('world/placeholder', l, ru, en);
  }

  // `story/placeholder`: the same rules over the chapter's ink lines and choice texts (ru from the graph's lines, en
  // from the en table), against the chapter's per-player set. An ink line has no role, so the surface rule does not
  // apply: a narration line, a speaker line and a choice text are all surfaces. A chapter whose ink did not compile
  // passes no graph, and its own findings already fail the run.
  for (const l of input.graph?.lines ?? []) {
    const ru = read('story/placeholder', l.text, l);
    const entry = input.en?.entries.get(l.id);
    const en = entry === undefined ? null : read('story/placeholder', entry.en, l);
    if (ru === null) {
      continue; // the grammar finding says why; nothing else can be read of it
    }
    if (ru.length === 0 && (en === null || en.length === 0)) {
      continue;
    }
    for (const ph of ru) {
      names('story/placeholder', l, ph);
    }
    sameInEn('story/placeholder', l, ru, en);
  }
  // `world/clue-shows-value`, one verdict per per-player puzzle: a declared clue shows the value when a `read` line
  // holding its placeholder has in its `reach` a condition the clue contains, or, for a linear puzzle, when a plain
  // clue line stands between the knot header and its yield. A hint never counts (a value reachable only by paying for
  // a hint is a dark pattern), and a toast or name line is refused by the placeholder rule before this one reads it.
  for (const [pid, mark] of marked) {
    const surfaces = input.lines.filter((l) => l.role === 'read' && holds(l.text, pid));
    const throughWorld = surfaces.some((l) => l.reach.some((s) => mark.clues.some((c) => contains(c, s))));
    const linear = locked.has(pid) ? null : linearShows(input, pid);
    if (throughWorld || linear?.shows === true) {
      continue;
    }
    // The refusal names the accepted forms: each `s` of each `read` line holding the placeholder, so the author copies
    // one into the puzzle's clues.
    const forms = [...new Set(surfaces.flatMap((l) => l.reach.map((s) => `${l.id}: ${JSON.stringify(s)}`)))];
    const where = surfaces[0] ?? linear ?? { file: input.worldFile, line: 0 };
    const why =
      forms.length > 0
        ? `; a clue must contain one of ${forms.join(' | ')}`
        : surfaces.length > 0
          ? '; its read lines hold no reach condition'
          : '; no read line holds its placeholder';
    report('world/clue-shows-value', where.file, where.line, `puzzle '${pid}': no declared clue shows its value${why}`);
  }
  return out;
}
