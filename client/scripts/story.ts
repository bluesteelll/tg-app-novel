// The story tool (STAGING-DSL §11): catalog checks (chapters, assets, cast, the story list) → the worlds decoded →
// source lint → compile → knot graph (given the world) and story endings → the world lint and the soft-lock check →
// the story meta against the choice points and the worlds' puzzles → localization and invoice titles → seeded
// playthroughs (through the worlds' yields) → the shot pass (§14: only when story/shots.json exists; its implied
// placeholders join the catalog from stage 2 on) → emit (with build/shots.json; `--art-list` also writes
// target/art-list/<story>.{md,json}). Every finding is
// printed, never only the first; outputs are written (and stale ones deleted)
// only when no error remains, then story-gen is read back for paid leaks. Exit 1 iff an error remains. The story
// sources are rewritten only on request (STAGING-DSL §4): `--fix-ids` writes the missing line IDs into the ink files
// before the lint, `--sync-locales` appends the new IDs to the en tables before the localization checks.
// Usage: node scripts/story.ts [--strict] [--fix-ids] [--sync-locales] [--art-list] [--root <repo>] [--retire-puzzle <id>] [--move-puzzle <from> <to>]
// [--mark-release <label>] [--check-extends <file>]   (`--strict`: every warning is an error; the repo root defaults to two levels above this script, never the cwd)
import { createHash, randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { KernelWorld } from '../src/mechanics/contract.ts';
import { assetIndex, decodeChapterList } from '../src/story/catalog.ts';
import type { AssetCatalog, Cast, CatalogIssue, ChapterListEntry, EndingName, StoryId } from '../src/story/catalog.ts';
import type { AssetId, AssetIndex, BgId, ChapterId, KnotName, LineId, PuzzleLocalId, SectionId } from '../src/story/staging.ts';
import { toPublic } from '../src/world/decode.ts';
import type { RoomId, WorldPublicBody, WorldSource } from '../src/world/types.ts';
import { decodeShotSource } from './assets/extract.ts';
import { compileChapter } from './story/compile.ts';
import type { CompiledChapter } from './story/compile.ts';
import { OUT, chapterPaths, decodeLineFingerprints, decodeStoryUsage, hintIdsOf, paidLeak, planEmit, storyVersion } from './story/emit.ts';
import type { StoryNames, WorldNeedles } from './story/emit.ts';
import { ID_SHAPED_RE, fixIds, fixKeyIds, fixWorldIds, moveKey, releaseKey, retireKey, syncLocales } from './story/fix.ts';
import { buildGraph, mustPass, worldRef, writeOnly } from './story/graph.ts';
import type { ChapterGraph, GraphFacts } from './story/graph.ts';
import { RECORD_FILE, checkExtends, lintPuzzleKeys, parseRecord, replay } from './story/keys.ts';
import { LINT_CODES, lintCatalog, lintSources } from './story/lint.ts';
import type { Finding, LintCode, Severity, SourceChapter, SourceLintInput } from './story/lint.ts';
import { RETIRED_FILE, checkLocales, decodeEnTable, decodeNameTable, decodeRetired } from './story/locales.ts';
import type { EnTable } from './story/locales.ts';
import { ITEMS_FILE, carryLines, carryProof } from './story/mechanics/carry.ts';
import type { CarryChapter, SectionPath, YieldSite } from './story/mechanics/carry.ts';
import { DEVICES_CODES } from './story/mechanics/devices.ts';
import { META_FILE, choicePoints, lintMeta } from './story/meta.ts';
import type { ChoiceMap, MetaSource, StoryMeta } from './story/meta.ts';
import { ALLOW_FILE, coverageLine, decodeAllow, playChapter } from './story/playthrough.ts';
import type { CarrySnapshot, ChapterPlay } from './story/playthrough.ts';
import { ART_LIST_DIR, artList, artListMarkdown, encodeArtList } from './story/shots/art-list.ts';
import { buildFlow, crossCheck, graphSections, roomEvents } from './story/shots/flow.ts';
import type { ChapterFlow } from './story/shots/flow.ts';
import { lintShots, shotFinding, usedShots } from './story/shots/lint.ts';
import type { ShotFinding } from './story/shots/lint.ts';
import { SHOTS_FILE, decodeShotList, effectiveCatalog, effectiveShots } from './story/shots/list.ts';
import type { EffectiveShot, ShotList } from './story/shots/list.ts';
import { SHOT_USAGE_FILE, encodeShotUsage, shotUsage } from './story/shots/usage.ts';
import { checkSection } from './story/softlock.ts';
import { STORIES_FILE, checkEndings, checkInvoiceTitles, decodeStories, endingKnots } from './story/stories.ts';
import type { StoryPlan } from './story/stories.ts';
import { lintValueTexts } from './story/values.ts';
import { WORLD_FILE, decodeWorldFile, lintWorld, worldFingerprints, worldLines } from './story/world.ts';
import type { SectionReport, WorldLine, WorldTextLine } from './story/world.ts';

const USAGE = 'usage: node scripts/story.ts [--strict] [--fix-ids] [--sync-locales] [--art-list] [--root <repo>] [--retire-puzzle <id>] [--move-puzzle <from> <to>] [--mark-release <label>] [--check-extends <file>]';
/** The en tables (STAGING-DSL §4): `<ch>.json` per chapter, beside the names and titles of `story.json`. */
const EN_DIR = 'story/locales/en';
const NAME_TABLE = 'story.json';
const BOM = String.fromCharCode(0xfeff);
const SUFFIX_CHARS = '0123456789abcdefghijklmnopqrstuvwxyz';

function finding(code: LintCode, file: string, message: string): Finding {
  return { code, severity: LINT_CODES[code], file, line: 0, message };
}

/** Findings of the source lint, the compiler and the graph name story-relative files; printed repo-relative. */
function inStory(findings: readonly Finding[]): Finding[] {
  return findings.map((f) => ({ ...f, file: `story/${f.file}` }));
}

/** The step flow's findings name story-relative files, as the compiler's do. */
function shotsInStory(findings: readonly ShotFinding[]): ShotFinding[] {
  return findings.map((f) => ({ ...f, file: `story/${f.file}` }));
}

/** `--strict`: a warning is an error (a lint finding or a shot finding alike). */
function strictly<T extends { readonly severity: Severity }>(f: T): T {
  return f.severity === 'W' ? { ...f, severity: 'E' } : f;
}

function stripBom(text: string): string {
  return text.startsWith(BOM) ? text.slice(1) : text;
}

/** A JSON file of the repo, parsed; a missing or unparsable file is a `code` finding. */
function readJson(root: string, rel: string, code: LintCode, out: Finding[]): { ok: true; value: unknown } | { ok: false } {
  const abs = path.join(root, ...rel.split('/'));
  if (!existsSync(abs)) {
    out.push(finding(code, rel, 'missing'));
    return { ok: false };
  }
  try {
    return { ok: true, value: JSON.parse(stripBom(readFileSync(abs, 'utf8'))) };
  } catch (e) {
    out.push(finding(code, rel, `not JSON: ${e instanceof Error ? e.message : String(e)}`));
    return { ok: false };
  }
}

/**
 * Every file under `dir` (repo-relative posix keys under `rel`), filtered by `keep`, with any BOM stripped unless
 * `raw`; none if `dir` is missing.
 */
function readTree(root: string, rel: string, keep: (name: string) => boolean, raw = false): Map<string, string> {
  const out = new Map<string, string>();
  const visit = (relDir: string): void => {
    const abs = path.join(root, ...relDir.split('/'));
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      const child = `${relDir}/${entry.name}`;
      if (entry.isDirectory()) {
        visit(child);
      } else if (entry.isFile() && keep(entry.name)) {
        const text = readFileSync(path.join(abs, entry.name), 'utf8');
        out.set(child, raw ? text : stripBom(text));
      }
    }
  };
  if (existsSync(path.join(root, ...rel.split('/')))) {
    visit(rel);
  }
  return out;
}

/**
 * Before a write: every entry of story-gen/free/ whose `<ch>.` prefix is not a free chapter now (a chapter removed,
 * or flipped to paid: its story, meta and asset manifest must leave the public build input), every
 * server/content/chapters/<ch>/ whose <ch> is not a paid chapter now, every server/content/puzzles/ entry that is not
 * `<listed ch>.json` (the server refuses to start on a puzzle file whose chapter left the index), and the world output
 * of each listed chapter that has no world now (`withWorld`: a stale paid world would still be served).
 */
function deleteStale(root: string, chapters: readonly ChapterListEntry[], withWorld: ReadonlySet<ChapterId>): void {
  const free = new Set<string>(chapters.filter((c) => !c.paid).map((c) => c.id));
  const paid = new Set<string>(chapters.filter((c) => c.paid).map((c) => c.id));
  const sweep = (rel: string, keep: (name: string) => boolean): void => {
    const dir = path.join(root, ...rel.split('/'));
    if (!existsSync(dir)) {
      return;
    }
    for (const name of readdirSync(dir).filter((n) => !keep(n))) {
      rmSync(path.join(dir, name), { recursive: true, force: true });
    }
  };
  sweep(OUT.free, (name) => {
    const dot = name.indexOf('.');
    return dot > 0 && free.has(name.slice(0, dot));
  });
  sweep(OUT.paid, (name) => paid.has(name));
  const listed = new Set(chapters.map((c) => `${c.id}.json`));
  sweep(OUT.puzzles, (name) => listed.has(name));
  for (const ch of chapters.filter((c) => !withWorld.has(c.id))) {
    rmSync(path.join(root, ...chapterPaths(ch).world.split('/')), { force: true });
  }
}

function write(root: string, plan: ReadonlyMap<string, string>): void {
  for (const [rel, text] of plan) {
    const abs = path.join(root, ...rel.split('/'));
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, text, 'utf8');
  }
}

/** A repo file's text as stored (a BOM is the locale decoders' to strip), or null when it does not exist. */
function readRaw(root: string, rel: string): string | null {
  const abs = path.join(root, ...rel.split('/'));
  return existsSync(abs) ? readFileSync(abs, 'utf8') : null;
}

/** Every story/locales/en/<name>.json except story.json, as stored, keyed by <name> in name order. */
function readEnTables(root: string): Map<string, string> {
  const dir = path.join(root, ...EN_DIR.split('/'));
  if (!existsSync(dir)) {
    return new Map();
  }
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.json') && e.name !== NAME_TABLE)
    .map((e) => e.name)
    .sort();
  return new Map(names.map((name) => [name.slice(0, -'.json'.length), readFileSync(path.join(dir, name), 'utf8')]));
}

/**
 * `--sync-locales` (STAGING-DSL §4): per compiled chapter, in list order, its en table with an entry appended for each
 * new line ID, written only when the text changed; `tables` (<ch> → text) then holds the new text. Returns the report
 * lines.
 */
function syncPass(
  root: string,
  chapters: readonly ChapterListEntry[],
  graphs: ReadonlyMap<ChapterId, ChapterGraph>,
  worlds: ReadonlyMap<ChapterId, readonly WorldLine[]>,
  tables: Map<string, string>,
): string[] {
  const notes: string[] = [];
  for (const ch of chapters) {
    const graph = graphs.get(ch.id);
    if (graph === undefined) {
      continue;
    }
    const rel = `${EN_DIR}/${ch.id}.json`;
    const before = tables.get(ch.id) ?? null;
    // The world's texts after the ink lines, its hints included: a hint's en is shipped by the server (D10).
    const r = syncLocales({ text: before }, [...graph.lines, ...(worlds.get(ch.id) ?? [])]);
    if ('error' in r) {
      notes.push(`sync-locales: ${rel} is not a valid table; not rewritten`);
      continue;
    }
    if (r.text !== before) {
      write(root, new Map([[rel, r.text]]));
      tables.set(ch.id, r.text);
    }
    notes.push(`sync-locales: ${ch.id} +${r.added.length} entries`);
  }
  return notes;
}

/**
 * Stage 5 (STAGING-DSL §4, §11): the en tables (`texts`, <ch> → text), story/locales/{ru,en}/story.json and
 * story/retired-ids.txt decoded and checked; their findings go to `out`. Returns the decoded en tables and the
 * catalog's names and titles (null iff one is missing).
 */
function localeStage(
  root: string,
  input: {
    chapters: readonly ChapterListEntry[] | null;
    graphs: ReadonlyMap<ChapterId, ChapterGraph>;
    cast: Cast;
    texts: ReadonlyMap<string, string>;
    /** The decoded stories, whose titles and teasers are required ([] when the story list did not decode). */
    stories: readonly StoryId[];
    /** Per chapter whose world decoded, its texts (story-relative files, like the graphs' lines). */
    worlds: ReadonlyMap<ChapterId, readonly WorldLine[]>;
  },
  out: Finding[],
): { en: ReadonlyMap<string, EnTable>; names: StoryNames | null } {
  const en = new Map<string, EnTable>();
  for (const [name, text] of input.texts) {
    const d = decodeEnTable(`locales/en/${name}.json`, text);
    out.push(...inStory(d.findings));
    en.set(name, d.table);
  }
  const ru = decodeNameTable('locales/ru/story.json', readRaw(root, 'story/locales/ru/story.json'));
  const enNames = decodeNameTable('locales/en/story.json', readRaw(root, `${EN_DIR}/${NAME_TABLE}`));
  const retired = decodeRetired(readRaw(root, `story/${RETIRED_FILE}`));
  out.push(...inStory([...ru.findings, ...enNames.findings, ...retired.findings]));
  const r = checkLocales({
    chapters: input.chapters,
    graphs: input.graphs,
    en,
    names: { ru: ru.table, en: enNames.table },
    cast: input.cast,
    retired: retired.ids,
    stories: input.stories,
    worlds: input.worlds,
  });
  out.push(...inStory(r.findings));
  return { en, names: r.names };
}

/** The marker a levers puzzle's last hint tier holds (07 §7.3); restated from scripts/story/mechanics/devices.ts, where
 *  it is private. */
const MOVES = '[moves]';

/**
 * W6's en half (07 §7.3): the build replaces a levers puzzle's last-tier `[moves]` with the throw order in both
 * languages, so each decoded world's en hint tiers obey the ru rule the devices lint judges: no other type's tier holds
 * the marker, and a levers puzzle's last tier holds it exactly once and no earlier tier does. Each refusal is a
 * `world/hint-moves` (the devices lint's code) at the tier's line in story/locales/en/<ch>.json; a tier with no en entry
 * is the locales check's.
 */
function enHintMoves(worlds: ReadonlyMap<ChapterId, ChapterWorld>, en: ReadonlyMap<string, EnTable>): Finding[] {
  const out: Finding[] = [];
  for (const [ch, w] of worlds) {
    const table = en.get(ch);
    if (w.kind !== 'ok' || table === undefined) {
      continue;
    }
    for (const [pid, p] of Object.entries(w.source.puzzles)) {
      const n = p.hints.length;
      p.hints.forEach((h, i) => {
        const text = table.entries.get(h.id)?.en;
        if (text === undefined) {
          return;
        }
        const times = text.split(MOVES).length - 1;
        let why: string | null;
        if (p.type !== 'levers') {
          why = times > 0 ? `${p.type} puzzle '${pid}': en hint tier ${i + 1} holds ${MOVES}, which only a levers puzzle's last tier may` : null;
        } else if (i === n - 1) {
          const tier = `levers puzzle '${pid}': its last en hint tier (${i + 1} of ${n})`;
          why = times === 0 ? `${tier} holds no ${MOVES}, which the build replaces with the throw order` : times > 1 ? `${tier} holds ${MOVES} ${times} times, not once` : null;
        } else {
          why = times > 0 ? `levers puzzle '${pid}': en hint tier ${i + 1} of ${n} holds ${MOVES}, which only the last tier may` : null;
        }
        if (why !== null) {
          out.push({ code: 'world/hint-moves', severity: DEVICES_CODES['world/hint-moves'], file: `story/${table.file}`, line: table.keyLine(h.id), message: `${why} (§7.3, W6)` });
        }
      });
    }
  }
  return out;
}

/**
 * `--fix-ids` (STAGING-DSL §4): first a fresh ID into every world text that has none, in each listed chapter's
 * story/<ch>/world.json (D13: on the raw JSON, since such a world does not decode; it is read after this pass); then
 * a fresh ID into every line the source lint reports as `id/missing`, written into the ink file as read from disk
 * (BOM and line endings kept); `files` (story-relative, BOM-stripped) then holds the new text. The taken IDs are every
 * ID-shaped string of the ink sources, the worlds, the en tables and retired-ids.txt. Returns the report lines.
 */
function fixPass(root: string, files: Map<string, string>, input: Omit<SourceLintInput, 'files'>): string[] {
  const raw = new Map([...readTree(root, 'story', (name) => name.endsWith('.ink'), true)].map(([key, text]) => [key.slice('story/'.length), text]));
  const targets = lintSources({ ...input, files })
    .filter((f) => f.code === 'id/missing')
    .map((f) => ({ file: f.file, line: f.line }));
  const taken = new Set<string>();
  const scan = (text: string): void => {
    for (const m of text.matchAll(ID_SHAPED_RE)) {
      taken.add(m[0]);
    }
  };
  raw.forEach(scan);
  readTree(root, 'story', (name) => name === WORLD_FILE, true).forEach(scan);
  readTree(root, 'story/locales/en', (name) => name.endsWith('.json')).forEach(scan);
  const retired = path.join(root, 'story', 'retired-ids.txt');
  if (existsSync(retired)) {
    scan(readFileSync(retired, 'utf8'));
  }
  const suffix = (): string => Array.from({ length: 4 }, () => SUFFIX_CHARS.charAt(randomInt(SUFFIX_CHARS.length))).join('');
  const notes: string[] = [];
  let worldAdded = 0;
  let worldFiles = 0;
  for (const ch of input.chapters) {
    const rel = `story/${ch.id}/${WORLD_FILE}`;
    const text = readRaw(root, rel);
    if (text === null) {
      continue;
    }
    const w = fixWorldIds({ text, chapter: ch.id, taken, suffix });
    if ('error' in w) {
      notes.push(`fix-ids: ${rel} is ${w.error}; not rewritten`);
      continue;
    }
    notes.push(...w.skipped.map((s) => `fix-ids: skipped ${rel}#${s.path}: ${s.reason}`));
    if (w.added.length > 0) {
      write(root, new Map([[rel, w.text]]));
      for (const a of w.added) {
        taken.add(a.id);
      }
      worldAdded += w.added.length;
      worldFiles += 1;
    }
  }
  const r = fixIds({ files: raw, targets, chapters: input.chapters.map((c) => c.id), taken, suffix });
  write(root, new Map([...r.files].map(([key, text]) => [`story/${key}`, text])));
  for (const [key, text] of r.files) {
    files.set(key, stripBom(text));
  }
  return [
    ...notes,
    ...r.skipped.map((s) => `fix-ids: skipped story/${s.file}:${s.line}: ${s.reason}`),
    `fix-ids: ${r.added.length + worldAdded} ids added in ${r.files.size + worldFiles} files`,
  ];
}

/** A listed chapter's world (PUZZLES-PLAN "World data"): none, a file that did not decode, or the decoded source. */
type ChapterWorld =
  | { kind: 'none' }
  | { kind: 'invalid' }
  | { kind: 'ok'; source: WorldSource; text: string; lines: readonly WorldTextLine[] };

/**
 * Each listed chapter's story/<ch>/world.json decoded (`world/schema` and the line-ID codes of its texts go to `out`,
 * repo-relative); its texts as lines with story-relative files, for the locale checks beside the graphs' lines.
 */
function readWorlds(root: string, chapters: readonly ChapterListEntry[], out: Finding[]): Map<ChapterId, ChapterWorld> {
  const worlds = new Map<ChapterId, ChapterWorld>();
  for (const ch of chapters) {
    const key = `${ch.id}/${WORLD_FILE}`;
    const text = readRaw(root, `story/${key}`);
    if (text === null) {
      worlds.set(ch.id, { kind: 'none' });
      continue;
    }
    const d = decodeWorldFile({ file: `story/${key}`, text });
    out.push(...d.findings);
    worlds.set(ch.id, d.world === null ? { kind: 'invalid' } : { kind: 'ok', source: d.world, text, lines: worldLines(d.world, key, text) });
  }
  return worlds;
}

/**
 * The carry pass's graph glue (engine plan §6.6; scripts/story/mechanics/carry.ts takes plain data, never a graph): per
 * section an explore yield of the chapter names, its yields (repo-relative, source order) and the first continuing END,
 * in knot order, that the first knot reaches around every knot holding one of them (`mustPass`); null when the entry
 * names no knot (its `ink/entry` error says why). A continuing END is one the story goes on after: an END in a knot
 * that `endings` (the chapter's declared story endings) does not hold. A declared ending's END runs with the game's
 * checkpoint at its own knot, so the game ends the story there and its player never reaches the receiver: the premise
 * `catalog/stories` rule 8 makes true (stories.ts `checkEndings`: no successor, no yield, no thread or tunnel, and a line
 * shown on the knot's straight-line prefix, which the runner places in the knot before the END). A yield's `exempt`: its
 * knot is the section's own event knot (graph.ts `ExploreSite.event`), not the first knot and in no knot's `next`, so
 * every entry of it is the section's event, which the section's search proves.
 */
export function carryPaths(graph: ChapterGraph, facts: GraphFacts, endings: ReadonlyMap<KnotName, EndingName>): ReadonlyMap<SectionId, SectionPath> | null {
  const first = graph.firstKnot;
  if (first === null) {
    return null;
  }
  const entered = new Set([...graph.knots.values()].flatMap((k) => k.next));
  const bySection = new Map<SectionId, YieldSite[]>();
  for (const e of facts.explores ?? []) {
    const exempt = e.event && e.knot !== first && !entered.has(e.knot);
    bySection.set(e.section, [...(bySection.get(e.section) ?? []), { knot: e.knot, file: `story/${e.file}`, line: e.line, prefix: e.prefix, exempt }]);
  }
  const ends = [...graph.knots.values()].filter((k) => k.ending && !endings.has(k.name)).map((k) => k.name);
  return new Map(
    [...bySection].map(([section, sites]) => {
      const yielding = new Set(sites.map((s) => s.knot));
      return [section, { sites, bypass: ends.find((e) => !mustPass(graph, first, yielding, new Set([e]))) ?? null }] as const;
    }),
  );
}

/** Each listed chapter as the carry pass reads it, in list order; `endings`: the declared story endings per chapter. */
function carryChapters(
  chapters: readonly ChapterListEntry[],
  worlds: ReadonlyMap<ChapterId, ChapterWorld>,
  graphs: ReadonlyMap<ChapterId, ChapterGraph>,
  facts: ReadonlyMap<ChapterId, GraphFacts>,
  endings: ReadonlyMap<ChapterId, ReadonlyMap<KnotName, EndingName>>,
): CarryChapter[] {
  return chapters.map((ch) => {
    const w = worlds.get(ch.id);
    const g = graphs.get(ch.id);
    const f = facts.get(ch.id);
    return {
      id: ch.id,
      paid: ch.paid,
      next: ch.next,
      world: w === undefined || w.kind === 'none' ? { kind: 'none' } : w.kind === 'invalid' ? { kind: 'invalid' } : { kind: 'ok', source: w.source, text: w.text },
      paths: g === undefined || f === undefined ? null : carryPaths(g, f, endings.get(ch.id) ?? new Map()),
    };
  });
}

/**
 * Per listed chapter, the puzzle ids its world defines, for `catalog/meta` rule 5: an empty set without a world, null
 * for a world that did not decode (its `world/schema` finding already fails the run, so nothing is judged against it).
 */
function puzzleSets(chapters: readonly ChapterListEntry[], worlds: ReadonlyMap<ChapterId, ChapterWorld>): Map<ChapterId, ReadonlySet<PuzzleLocalId> | null> {
  return new Map(
    chapters.map((ch) => {
      const w = worlds.get(ch.id);
      const set = w?.kind === 'invalid' ? null : new Set(w?.kind === 'ok' ? (Object.keys(w.source.puzzles) as PuzzleLocalId[]) : []); // keys of a decoded world
      return [ch.id, set] as const;
    }),
  );
}

/**
 * The `meta:` report line (D9): per story its titled endings and achievements, then per listed chapter its options and
 * points (`-` when it did not compile); why the meta was not judged, or that it failed, instead.
 */
function metaReport(
  plans: readonly StoryPlan[] | null,
  meta: MetaSource | null,
  chapters: readonly ChapterListEntry[],
  choices: ReadonlyMap<ChapterId, ChoiceMap>,
): string {
  if (plans === null) {
    return 'meta: not checked (catalog/stories)';
  }
  if (meta === null) {
    return 'meta: invalid (catalog/meta)';
  }
  const stories = plans.map((p) => {
    const m: StoryMeta | undefined = Object.hasOwn(meta, p.id) ? meta[p.id] : undefined;
    return `${p.id} endings ${Object.keys(m?.endings ?? {}).length}, achievements ${Object.keys(m?.achievements ?? {}).length}`;
  });
  const points = chapters.map((ch) => {
    const map = choices.get(ch.id);
    return map === undefined ? `${ch.id} -` : `${ch.id} ${map.size}/${new Set(map.values()).size}`;
  });
  return `meta: ${stories.join('; ')}; choices ${points.join(', ')}`;
}

/** The puzzles the chapter's `puzzle` tags yield (`world/unreachable` of a lock-less puzzle). */
function yieldedPuzzles(facts: GraphFacts): Set<PuzzleLocalId> {
  return new Set([...facts.yields.values()].flatMap((ys) => ys.flatMap((y) => (y.kind === 'puzzle' ? [y.puzzle] : []))));
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** A listed chapter's `world:` report line (D16); `sections` is undefined when the world lint did not run. */
function worldReport(ch: ChapterId, w: ChapterWorld | undefined, sections: readonly SectionReport[] | undefined): string {
  if (w === undefined || w.kind === 'none') {
    return `world: ${ch}: none`;
  }
  if (w.kind === 'invalid') {
    return `world: ${ch}: not checked (world/schema)`;
  }
  if (sections === undefined) {
    return `world: ${ch}: not checked (catalog/assets)`;
  }
  const rooms = sections.reduce((n, s) => n + s.rooms, 0);
  const head = `world: ${ch}: ${plural(sections.length, 'section')}, ${plural(rooms, 'room')}, ${plural(Object.keys(w.source.puzzles).length, 'puzzle')}`;
  const failed = sections.filter((s) => !s.ok).length;
  // A section with no finding and no count was not searched (a visual-only read, or too many optional inherited items):
  // its world's own E says why, and the line never calls it proved.
  const skipped = sections.filter((s) => s.ok && s.states === null).length;
  if (failed > 0) {
    return `${head}, softlock FAIL (${failed} of ${sections.length} sections)`;
  }
  return skipped > 0
    ? `${head}, softlock NOT SEARCHED (${skipped} of ${sections.length} sections)`
    : `${head}, softlock OK (${sections.reduce((n, s) => n + (s.states ?? 0), 0)} states)`;
}

/**
 * The world needles of `paid/leak` (D12, critique O8), unioned over the listed chapters whose world decoded: every
 * hint's ID and texts, and a paid world's IDs and texts. `publicTexts` is the public projection only (critique C1).
 */
function worldNeedles(
  chapters: readonly ChapterListEntry[],
  worlds: ReadonlyMap<ChapterId, ChapterWorld>,
  en: ReadonlyMap<string, EnTable>,
  publicTexts: readonly string[],
): WorldNeedles {
  const all = { hintIds: new Set<LineId>(), hintTexts: new Set<string>(), paidIds: new Set<LineId>(), paidTexts: new Set<string>() };
  for (const ch of chapters) {
    const w = worlds.get(ch.id);
    if (w?.kind !== 'ok') {
      continue;
    }
    const table = new Map([...(en.get(ch.id)?.entries ?? [])].map(([id, e]) => [id, e.en]));
    const fp = worldFingerprints({ world: w.source, paid: ch.paid, en: table }, publicTexts);
    fp.hintIds.forEach((x) => all.hintIds.add(x));
    fp.hintTexts.forEach((x) => all.hintTexts.add(x));
    fp.paidIds.forEach((x) => all.paidIds.add(x));
    fp.paidTexts.forEach((x) => all.paidTexts.add(x));
  }
  return { hintIds: [...all.hintIds].sort(), hintTexts: [...all.hintTexts].sort(), paidIds: [...all.paidIds].sort(), paidTexts: [...all.paidTexts].sort() };
}

/**
 * A chapter's en table for emit (STAGING-DSL §4): `{ id: en }` for each of its line IDs, in source order, then its
 * world's texts, hints included (planEmit ships the hints to the server only, D10). Emit runs only without an error,
 * and `loc/missing-en` / `loc/empty-en` are errors, so every ID has a non-empty text.
 */
function shippedEn(graph: ChapterGraph, world: readonly WorldLine[], table: EnTable | undefined): Record<LineId, string> {
  const out: Record<LineId, string> = {};
  for (const l of [...graph.lines, ...world]) {
    const text = table?.entries.get(l.id)?.en;
    if (text === undefined || text.trim() === '') {
      throw new Error(`invariant: a run with no error has an en text for ${l.id}`);
    }
    out[l.id] = text;
  }
  return out;
}

/**
 * Stage 6 (STAGING-DSL §11 "Seeded playthroughs"): every listed chapter in list order, seeded from its predecessor's
 * carries. A chapter is played only if it compiled with a first knot, no error of the lint, compile, graph or world
 * stage names one of its files or its world file (`sourceErrors`, read before `--strict`), and its predecessor, if
 * any, was played: a play
 * finding then always means a runtime-only defect, never a second report of a source finding, and a successor never
 * runs on defaults the game would not give it. A run that ended in a declared story ending of its chapter carries
 * nothing (STAGING-DSL §9 "Story end"); `catalog/stories` rule 8 fails a chapter whose every end is one. Each reason
 * not to play implies an error. Its findings go to `out`; returns one report line per listed chapter and how many were
 * not played.
 */
function playStage(
  root: string,
  input: {
    chapters: readonly ChapterListEntry[];
    /** The decoded list, or null: then no allowlist entry can be judged unlisted. */
    list: readonly ChapterListEntry[] | null;
    compiled: ReadonlyMap<ChapterId, CompiledChapter>;
    graphs: ReadonlyMap<ChapterId, ChapterGraph>;
    assets: AssetIndex | null;
    cast: Cast | null;
    en: ReadonlyMap<string, EnTable>;
    sourceErrors: ReadonlySet<string>;
    /** Per chapter, its declared story endings (knot → name); empty when the story list did not decode. */
    endings: ReadonlyMap<ChapterId, ReadonlyMap<KnotName, EndingName>>;
    /** Per chapter whose world decoded, its proof world (the public body and its decoded `mods`): the runs play through
     *  its yields (D14). */
    worlds: ReadonlyMap<ChapterId, KernelWorld>;
  },
  out: Finding[],
): { lines: string[]; skipped: number; plays: ReadonlyMap<ChapterId, ChapterPlay> } {
  const allow = decodeAllow(readRaw(root, `story/${ALLOW_FILE}`), input.list, input.graphs);
  out.push(...inStory(allow.findings));
  const plays = new Map<ChapterId, ChapterPlay>();
  const lines: string[] = [];
  let skipped = 0;
  const skip = (ch: ChapterId, why: string): void => {
    lines.push(`play: ${ch}: not played (${why})`);
    skipped += 1;
  };
  for (const ch of input.chapters) {
    const c = input.compiled.get(ch.id);
    const g = input.graphs.get(ch.id);
    if (c === undefined || g === undefined || input.assets === null || input.cast === null) {
      skip(ch.id, 'not compiled');
      continue;
    }
    const sourceFiles = [...c.files, `${ch.id}/${WORLD_FILE}`];
    if (g.firstKnot === null || sourceFiles.some((key) => input.sourceErrors.has(`story/${key}`))) {
      skip(ch.id, 'errors in its sources');
      continue;
    }
    const pred = input.chapters.find((p) => p.next === ch.id);
    const prior = pred === undefined ? undefined : plays.get(pred.id);
    if (pred !== undefined && prior === undefined) {
      skip(ch.id, `${pred.id} was not played`);
      continue;
    }
    const r = playChapter({
      chapter: { id: ch.id, paid: ch.paid, entry: ch.entry },
      json: c.json,
      graph: g,
      assets: input.assets,
      cast: input.cast,
      en: input.en.get(ch.id)?.entries ?? new Map(),
      staticIds: new Set(g.lines.map((l) => l.id)),
      allow: allow.allow,
      carry: pred === undefined || prior === undefined ? null : { from: pred.id, snapshots: carriesOn(prior, input.endings.get(pred.id)) },
      world: input.worlds.get(ch.id),
    });
    out.push(...inStory(r.findings));
    plays.set(ch.id, r.play);
    lines.push(coverageLine(r.play, g));
  }
  return { lines, skipped, plays };
}

/** The snapshots a played chapter hands its successor: every ended run's, except a run that ended the story. */
function carriesOn(play: ChapterPlay, endings: ReadonlyMap<KnotName, EndingName> | undefined): CarrySnapshot[] {
  return play.carries.filter((c) => endings?.has(c.knot) !== true).map((c) => c.vars);
}

/**
 * The `shots:` report line (§14, D1): not checked without story/shots.json or when it (or the catalog) did not decode;
 * else the flow nodes over the listed chapters, the shots some listed chapter shows and the shot pass's errors.
 */
function shotReport(
  present: boolean,
  decoded: boolean,
  flows: ReadonlyMap<ChapterId, ChapterFlow>,
  worlds: ReadonlyMap<ChapterId, WorldPublicBody>,
  errors: number,
): string {
  if (!present) {
    return `shots: not checked (no ${SHOTS_FILE})`;
  }
  if (!decoded) {
    return `shots: not checked (${SHOTS_FILE} or the catalog has errors)`;
  }
  const shown = new Set([...flows].flatMap(([ch, flow]) => [...usedShots(flow, worlds.get(ch) ?? null)]));
  const steps = [...flows.values()].reduce((n, f) => n + f.steps.size, 0);
  return `shots: ${steps} steps, ${shown.size} shots, ${errors} E`;
}

function issueFindings(code: LintCode, issues: readonly CatalogIssue[]): Finding[] {
  return issues.map((i) => finding(code, i.file, i.path === '' ? i.detail : `${i.path}: ${i.detail}`));
}

/** Runs the tool; returns the exit code. */
export function main(argv: readonly string[], repoRoot: string): number {
  let strict = false;
  let fix = false;
  let sync = false;
  let arts = false;
  let root = repoRoot;
  let retire: string | null = null;
  let move: [string, string] | null = null;
  let release: string | null = null;
  let extendsFile: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = argv[i + 1];
    const second = argv[i + 2];
    if (arg === '--strict') {
      strict = true;
    } else if (arg === '--fix-ids') {
      fix = true;
    } else if (arg === '--sync-locales') {
      sync = true;
    } else if (arg === '--art-list') {
      arts = true;
    } else if (arg === '--root' && value !== undefined) {
      root = path.resolve(value);
      i++;
    } else if (arg === '--retire-puzzle' && value !== undefined) {
      retire = value;
      i++;
    } else if (arg === '--move-puzzle' && value !== undefined && second !== undefined) {
      move = [value, second];
      i += 2;
    } else if (arg === '--mark-release' && value !== undefined) {
      release = value;
      i++;
    } else if (arg === '--check-extends' && value !== undefined) {
      extendsFile = value;
      i++;
    } else if (arg === '--retire-puzzle' || arg === '--move-puzzle' || arg === '--mark-release' || arg === '--check-extends') {
      console.error(`story: ${arg} needs ${arg === '--move-puzzle' ? 'two values' : 'a value'}; ${USAGE}`);
      return 2;
    } else {
      console.error(`story: unknown argument ${arg ?? ''}; ${USAGE}`);
      return 2;
    }
  }

  // The key record's chain (per-player §3.8): node:crypto is bound here, so keys.ts and fix.ts stay node-free.
  const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
  // What the record writers did, printed beside the summary: release-note material, not a fixer report line.
  const keyNotes: string[] = [];

  // `--check-extends` is a standalone verification: it returns before any stage, so it writes nothing anywhere and
  // prints no tally. It never combines with a flag that writes the record.
  if (extendsFile !== null) {
    if (fix || retire !== null || move !== null || release !== null) {
      console.error('story: --check-extends is read-only; run it without --fix-ids, --retire-puzzle, --move-puzzle or --mark-release');
      return 2;
    }
    const scratch = path.resolve(root, extendsFile);
    if (!existsSync(scratch)) {
      console.error(`story: --check-extends: ${extendsFile} does not exist`);
      return 2;
    }
    const r = checkExtends(readRaw(root, RECORD_FILE), readFileSync(scratch, 'utf8'), sha256);
    if (!r.ok) {
      console.error(`story: --check-extends: line ${r.index + 1}: ${r.reason}`);
      return 2;
    }
    console.log(`story: --check-extends: ${extendsFile} is a prefix of the current log`);
    return 0;
  }
  // The two writers that need no world run before any stage, so a refusal leaves the repository untouched. Each reads
  // the record as it is on disk, so a `--fix-ids` run beside them extends what they appended.
  if (retire !== null) {
    const r = retireKey({ record: readRaw(root, RECORD_FILE), id: retire, sha256 });
    if (!r.ok) {
      console.error(`story: --retire-puzzle: ${r.error}`);
      return 2;
    }
    write(root, new Map([[RECORD_FILE, r.text]]));
    keyNotes.push(`retired puzzles: ${retire}`);
  }
  if (move !== null) {
    const [from, to] = move;
    const r = moveKey({ record: readRaw(root, RECORD_FILE), from, to, sha256 });
    if (!r.ok) {
      console.error(`story: --move-puzzle: ${r.error}`);
      return 2;
    }
    write(root, new Map([[RECORD_FILE, r.text]]));
    keyNotes.push(`move-puzzle: ${r.appended.join(', ')}`);
  }
  // A release is validated here and appended at the very end of the run: only a run that ends with no error records one.
  if (release !== null) {
    const r = releaseKey({ record: readRaw(root, RECORD_FILE), label: release, sha256 });
    if (!r.ok) {
      console.error(`story: --mark-release: ${r.error}`);
      return 2;
    }
  }

  const found: Finding[] = [];
  /** Report lines of the source fixers, printed before the chapter lines. */
  const notes: string[] = [];
  // 1. The chapter list; an entry that names no file is the list's error.
  const list = readJson(root, 'story/chapters.json', 'catalog/chapters', found);
  const decoded = list.ok ? decodeChapterList(list.value) : null;
  if (decoded !== null && !decoded.ok) {
    found.push(...issueFindings('catalog/chapters', decoded.error));
  }
  const chapters = decoded?.ok === true ? decoded.value : [];
  const ink = readTree(root, 'story', (name) => name.endsWith('.ink'));
  const files = new Map([...ink].map(([key, text]) => [key.slice('story/'.length), text]));
  for (const c of chapters.filter((ch) => !files.has(ch.entry))) {
    found.push(finding('catalog/chapters', 'story/chapters.json', `${c.id}: the entry file story/${c.entry} is missing`));
  }
  // The list is in play order (§9): a chapter's successor comes after it, so a playthrough always has its
  // predecessor's carries (stage 6) and a chain cannot loop.
  const outOfOrder = chapters.filter((c, i) => c.next !== null && chapters.findIndex((n) => n.id === c.next) <= i);
  for (const c of outOfOrder) {
    found.push(finding('catalog/chapters', 'story/chapters.json', `${c.id}: next '${c.next ?? ''}' is not a later chapter: the list is in play order (§9)`));
  }

  // 2. The asset catalog and the cast: without both, no tag can be checked, so nothing below runs.
  const catalogJson = readJson(root, 'assets/catalog.json', 'catalog/assets', found);
  const castJson = readJson(root, 'story/cast.json', 'catalog/assets', found);
  let catalog: AssetCatalog | null = null;
  let assets: AssetIndex | null = null;
  let cast: Cast | null = null;
  if (catalogJson.ok && castJson.ok) {
    const linted = lintCatalog(catalogJson.value, castJson.value);
    found.push(...linted.findings);
    catalog = linted.catalog;
    assets = catalog === null ? null : assetIndex(catalog);
    cast = linted.cast;
  }
  // The shot list (§14, D1): opt-in on story/shots.json, decoded against the catalog. A declared shot without a
  // catalog bg gets its implied placeholder in the catalog every later stage reads, so its `bg:` / `scene:` parse.
  const shotFound: ShotFinding[] = [];
  const baseCatalog = catalog;
  const shotText = readRaw(root, SHOTS_FILE);
  let shotList: ShotList | null = null;
  if (shotText !== null && catalog !== null) {
    let raw: unknown = null;
    try {
      raw = JSON.parse(stripBom(shotText));
    } catch (e) {
      shotFound.push(shotFinding('shot/list', SHOTS_FILE, 0, `not JSON: ${e instanceof Error ? e.message : String(e)}`));
    }
    const r = shotFound.length === 0 ? decodeShotList(raw, catalog) : null;
    if (r?.ok === true) {
      shotList = r.value;
      catalog = effectiveCatalog(catalog, r.value);
      assets = assetIndex(catalog);
    } else if (r !== null) {
      shotFound.push(...r.error.map((issue) => shotFinding('shot/list', SHOTS_FILE, 0, issue)));
    }
  }

  // The story list (§9): judged only on a list that decoded in play order, so every chain is defined and a list error
  // is never reported again as story findings, and only with the asset catalog that holds the covers.
  let plans: readonly StoryPlan[] | null = null;
  if (decoded?.ok === true && outOfOrder.length === 0 && catalog !== null) {
    const storyJson = readJson(root, STORIES_FILE, 'catalog/stories', found);
    const r = storyJson.ok ? decodeStories(storyJson.value, chapters, catalog) : null;
    if (r?.ok === true) {
      plans = r.value;
    } else if (r !== null) {
      found.push(...r.error);
    }
  }

  // 3-4. Source lint over every .ink file (after `--fix-ids` wrote the missing IDs, the worlds' first); each listed
  // chapter's world decoded; per chapter the compiler, and the graph of what compiled, given its world; then the world
  // lint of each world that decoded, given its compiled chapter.
  const sources: SourceChapter[] = chapters.map((c) => ({ id: c.id, paid: c.paid, entry: c.entry }));
  if (fix && assets !== null && cast !== null) {
    // Without the list, no file has an owning chapter, so no ID could be formed.
    notes.push(...(decoded?.ok === true ? fixPass(root, files, { chapters: sources, assets, cast }) : ['fix-ids: skipped (story/chapters.json has errors)']));
  } else if (fix) {
    notes.push(`fix-ids: skipped (${assets === null ? 'assets/catalog.json' : 'story/cast.json'} has errors)`);
  }
  const worlds = readWorlds(root, chapters, found);
  // The key record's chapters (per-player §3.8): the decoded worlds only, in list order, as the writers and the six
  // rules read them.
  const keyChapters = [...worlds].flatMap(([id, w]) => (w.kind === 'ok' ? [{ id, world: w.source }] : []));
  if (fix && assets !== null && cast !== null && decoded?.ok === true) {
    // The key step needs the decoded worlds, so it runs here and not in `fixPass`. An absent record is the empty log,
    // so this is the only tool that can create the file; it writes nothing when it appends nothing.
    const r = fixKeyIds({ record: readRaw(root, RECORD_FILE), chapters: keyChapters, sha256 });
    if (!r.ok) {
      notes.push(`fix-ids: keys not written: ${r.error}`);
    } else if (r.text !== null) {
      write(root, new Map([[RECORD_FILE, r.text]]));
      notes.push(`fix-ids: keys +${r.appended.length} lines (${r.appended.join(', ')})`);
    }
  }
  const compiled = new Map<ChapterId, CompiledChapter>();
  const graphs = new Map<ChapterId, ChapterGraph>();
  const facts = new Map<ChapterId, GraphFacts>();
  if (assets !== null && cast !== null) {
    found.push(...inStory(lintSources({ files, chapters: sources, assets, cast })));
    for (const ch of sources.filter((c) => files.has(c.entry))) {
      const r = compileChapter(ch, (key) => files.get(key) ?? null);
      found.push(...inStory(r.findings));
      if (r.compiled !== null) {
        compiled.set(ch.id, r.compiled);
        const g = buildGraph({ chapter: ch, files: r.compiled.files, sources: files, assets, world: worldRef(worlds.get(ch.id)), shots: shotList?.shots ?? [] });
        found.push(...inStory(g.findings));
        graphs.set(ch.id, g.graph);
        facts.set(ch.id, g.facts);
      }
    }
  }
  // Without the asset catalog no world asset can be judged, so no world is linted (its report line says so).
  const sectionReports = new Map<ChapterId, readonly SectionReport[]>();
  for (const ch of sources) {
    const w = worlds.get(ch.id);
    if (w?.kind !== 'ok' || catalog === null) {
      continue;
    }
    const g = graphs.get(ch.id);
    const f = facts.get(ch.id);
    const r = lintWorld({
      chapter: ch,
      file: `story/${ch.id}/${WORLD_FILE}`,
      text: w.text,
      world: w.source,
      catalog,
      knots: g === undefined ? null : new Set(g.knots.keys()),
      yielded: f === undefined ? null : yieldedPuzzles(f),
      declared: f?.declared ?? new Map(),
    });
    found.push(...r.findings);
    sectionReports.set(ch.id, r.sections);
  }
  // The key record's six rules (per-player §3.8), after the world stage: the record is read from `root` here, so the
  // same call judges a plain run and a `--fix-ids` run that has just written it.
  found.push(...lintPuzzleKeys({ record: readRaw(root, RECORD_FILE), chapters: keyChapters, sha256 }));
  // A VAR assigned and never read (D15), judged across the chapters only when every listed chapter compiled: a chapter
  // that did not would hide its reads, and the warnings of an error run would be spurious.
  const everyFacts = chapters.flatMap((c) => {
    const f = facts.get(c.id);
    return f === undefined ? [] : [f];
  });
  if (chapters.length > 0 && everyFacts.length === chapters.length) {
    found.push(...inStory(writeOnly(everyFacts)));
  }
  // The declared endings against the graphs (`catalog/stories` rule 8): its findings name story/stories.json, never a
  // chapter's file, so they never keep a chapter from being played.
  if (plans !== null) {
    found.push(...checkEndings(plans, graphs, files));
  }
  // The story meta (`catalog/meta`, STAGING-DSL §9 "Story meta"), judged only on a decoded story list (D3), against
  // the choice points of every compiled chapter and the puzzles of every listed chapter's world. Its findings name
  // story/meta.json, never a chapter's file, so they never keep a chapter from being played.
  const choices = new Map<ChapterId, ChoiceMap>();
  let meta: MetaSource | null = null;
  if (plans !== null) {
    for (const ch of chapters) {
      const c = compiled.get(ch.id);
      const g = graphs.get(ch.id);
      if (c !== undefined && g !== undefined) {
        choices.set(ch.id, choicePoints({ files: c.files, sources: files, lines: g.lines }));
      }
    }
    const text = readRaw(root, META_FILE);
    const r = lintMeta({ text: text === null ? null : stripBom(text), stories: plans, choices, puzzles: puzzleSets(chapters, worlds) });
    found.push(...r.findings);
    meta = r.meta;
  }

  // The files an error of stages 1-4 names: such a chapter is not played (stage 6). Localization errors do not gate play.
  const sourceErrors = new Set(found.filter((f) => f.severity === 'E').map((f) => f.file));

  // The declared story endings per chapter: the carry proof's and the playthroughs' (stage 6).
  const endings = plans === null ? new Map<ChapterId, ReadonlyMap<KnotName, EndingName>>() : endingKnots(plans);
  // The carry proof across the chapters (engine plan §6.6). Its findings name chapter files, so it runs after the set
  // above: they never keep a chapter from being played, and the run still fails on them. Judged only on a decoded story
  // list, like the endings: a list that failed has its own error, so the skip fails closed.
  if (plans !== null) {
    const pass = carryProof({ chapters: carryChapters(chapters, worlds, graphs, facts, endings), registry: readRaw(root, ITEMS_FILE) });
    found.push(...pass.findings);
    // Each giver section of a required item searched again with what its receivers require: only its leave check is
    // new (its soft-lock and cap findings are the world lint's, already reported), at the section's line.
    for (const run of pass.leaves) {
      const w = worlds.get(run.chapter);
      if (w?.kind !== 'ok') {
        continue;
      }
      const check = checkSection({ ...toPublic(w.source), mods: w.source.mods }, run.section, `story/${run.chapter}/${WORLD_FILE}`, run.required);
      const line = carryLines(w.text)(`sections.${run.section}`);
      found.push(...check.findings.filter((f) => f.code === 'world/carry-leave').map((f) => ({ ...f, line })));
    }
  }

  // 5. Localization (after `--sync-locales` appended the new IDs): the en tables of the compiled chapters, the names
  // and titles, and the ID rules no single chapter can see. Without the cast no name can be checked.
  const enTexts = readEnTables(root);
  const worldTexts = new Map([...worlds].flatMap(([ch, w]) => (w.kind === 'ok' ? [[ch, w.lines] as const] : [])));
  if (sync) {
    notes.push(...syncPass(root, chapters, graphs, worldTexts, enTexts));
  }
  const stories = plans?.map((p) => p.id) ?? [];
  const localized =
    cast === null ? null : localeStage(root, { chapters: decoded?.ok === true ? decoded.value : null, graphs, cast, texts: enTexts, stories, worlds: worldTexts }, found);
  // The per-player text rules (per-player §4, the `VALUE_TEXTS_LINT` entry): one call per chapter whose world decoded,
  // over the world lines of the one walk, its ink sources and its en table. A chapter that did not compile passes no
  // graph and no yields, so the linear rule is skipped there and the world half judges alone (fail closed).
  for (const ch of sources) {
    const w = worlds.get(ch.id);
    if (w?.kind !== 'ok') {
      continue;
    }
    found.push(
      ...inStory(
        lintValueTexts({
          chapter: ch,
          worldFile: `${ch.id}/${WORLD_FILE}`,
          world: w.source,
          lines: w.lines,
          graph: graphs.get(ch.id) ?? null,
          yields: facts.get(ch.id)?.yields ?? null,
          sources: files,
          en: localized?.en.get(ch.id) ?? null,
        }),
      ),
    );
  }
  // A paid chapter's title is its invoice title (`catalog/stories` rule 9), judged once every title is known.
  if (plans !== null && localized !== null && localized.names !== null) {
    found.push(...checkInvoiceTitles(plans, chapters, localized.names));
  }
  // The en half of the hint marker rule, once the en tables are decoded: after `sourceErrors`, so it never keeps a
  // chapter from being played, and its error keeps the run from emitting (the levers build would throw on it).
  if (localized !== null) {
    found.push(...enHintMoves(worlds, localized.en));
  }

  // 6. Seeded playthroughs of the chapters, in list order.
  const sourceWorlds = new Map([...worlds].flatMap(([ch, w]) => (w.kind === 'ok' ? [[ch, w.source] as const] : [])));
  // The played world carries the decoded `mods`, as the explore controller's does: a module's rules read their data there.
  const publicWorlds = new Map([...sourceWorlds].map(([ch, w]) => [ch, { ...toPublic(w), mods: w.mods }]));
  const played = playStage(
    root,
    {
      chapters,
      list: decoded?.ok === true ? decoded.value : null,
      compiled,
      graphs,
      assets,
      cast,
      en: localized?.en ?? new Map(),
      sourceErrors,
      endings,
      worlds: publicWorlds,
    },
    found,
  );
  // Each reason not to play implies an error: a slip here would be a chapter silently unchecked on a green run.
  if (played.skipped > 0 && !found.some((f) => f.severity === 'E')) {
    throw new Error('invariant: a listed chapter not played implies an error');
  }

  // The shot pass (§14, D1): each compiled chapter's step flow, the cross-check against its seeded runs (played
  // chapters only), then the shot lints over every listed chapter, with every world (a room's shot is a room shot).
  const flows = new Map<ChapterId, ChapterFlow>();
  let effective: ReadonlyMap<BgId, EffectiveShot> | null = null;
  if (shotList !== null && catalog !== null && baseCatalog !== null && assets !== null && cast !== null) {
    for (const ch of chapters) {
      const c = compiled.get(ch.id);
      const g = graphs.get(ch.id);
      if (c === undefined || g === undefined) {
        continue;
      }
      const w = publicWorlds.get(ch.id);
      const r = buildFlow({ chapter: ch.id, files: c.files, sources: files, graph: g, assets, cast, ...(w === undefined ? {} : { world: w }) });
      shotFound.push(...shotsInStory(r.findings));
      const play = played.plays.get(ch.id);
      if (play !== undefined) {
        shotFound.push(...shotsInStory(crossCheck(r.flow, play.transitions, ch.entry)));
      }
      flows.set(ch.id, r.flow);
    }
    const shotChapters = chapters.flatMap((ch) => {
      const flow = flows.get(ch.id);
      return flow === undefined ? [] : [{ id: ch.id, flow, world: publicWorlds.get(ch.id) ?? null }];
    });
    const sourceAmbient = new Map<BgId, readonly 'flicker'[]>();
    const used = new Set(shotChapters.flatMap((ch) => [...usedShots(ch.flow, ch.world)]));
    for (const id of used) {
      const bg = catalog.bg[id];
      if (bg === undefined || !('src' in bg)) continue;
      const rel = `assets/src/${bg.src}/shot.json`;
      const raw = readJson(root, rel, 'catalog/assets', found);
      if (!raw.ok) continue;
      const source = decodeShotSource(raw.value, id);
      if (source.ok) {
        sourceAmbient.set(id, source.value.ambient.map((a) => a.kind));
      } else {
        found.push(...source.error.map((message) => finding('catalog/assets', rel, message)));
      }
    }
    effective = effectiveShots(catalog, shotList, [...publicWorlds.values()], sourceAmbient);
    shotFound.push(...lintShots({ chapters: shotChapters, shots: effective, catalog: baseCatalog, planes: new Map() }));
  }

  const reported: Array<Finding | ShotFinding> = [...found, ...shotFound];
  const findings = strict ? reported.map(strictly) : reported;
  // 7. Emit only from a clean run: a failed run writes and deletes nothing.
  if (!findings.some((f) => f.severity === 'E')) {
    if (cast === null) {
      throw new Error('invariant: a run with no error decoded the cast');
    }
    // `loc/missing-name` is an error, so a run without one has every name, title and teaser.
    const names = localized?.names ?? null;
    if (names === null) {
      throw new Error('invariant: a run with no error has names');
    }
    const en = new Map(chapters.flatMap((ch) => {
      const g = graphs.get(ch.id);
      return g === undefined ? [] : [[ch.id, shippedEn(g, worldTexts.get(ch.id) ?? [], localized?.en.get(ch.id))] as const];
    }));
    // The story list is read on every run whose chapter list decoded, and its errors are errors.
    if (plans === null) {
      throw new Error('invariant: a run with no error decoded the stories');
    }
    // The meta is judged whenever the stories decoded, and its findings are errors.
    if (meta === null) {
      throw new Error('invariant: a run with no error decoded the story meta');
    }
    // The replayed key map for emit (per-player §3.8): the record the six rules just passed, so it parses and replays.
    const keyRecord = parseRecord(readRaw(root, RECORD_FILE), sha256);
    const keys = keyRecord.ok ? replay(keyRecord.record) : null;
    if (keys === null || !keys.ok) {
      throw new Error('invariant: a run with no error has a key record that parses and replays');
    }
    const plan = new Map(planEmit({ chapters, compiled, graphs, cast, names, en, stories: plans, worlds: sourceWorlds, meta: { source: meta, choices }, keys: keys.map }));
    const artFiles = new Map<string, string>();
    if (shotList !== null && effective !== null && baseCatalog !== null) {
      // The rooms' pictures come from the planned usage.json (one derivation of a room's images).
      const usage = decodeStoryUsage(JSON.parse(plan.get(`${OUT.build}/usage.json`) ?? 'null'));
      if (!usage.ok) {
        throw new Error(`invariant: the planned usage.json decodes: ${usage.error.join('; ')}`);
      }
      const usageChapters = chapters.flatMap((ch) => {
        const flow = flows.get(ch.id);
        const g = graphs.get(ch.id);
        if (flow === undefined || g === undefined) {
          return [];
        }
        const world = publicWorlds.get(ch.id) ?? null;
        const pictures = new Map<RoomId, readonly AssetId[]>(
          Object.entries(usage.value.rooms ?? {}).flatMap(([key, room]) => (key.startsWith(`${ch.id}/`) ? [[key.slice(key.lastIndexOf('/') + 1) as RoomId, room.props] as const] : [])), // `<ch>/<section>/<room>`
        );
        return [{ id: ch.id, paid: ch.paid, flow, world, rooms: world === null ? new Map() : roomEvents(world, graphSections(g), pictures) }];
      });
      const shotsUsage = shotUsage(usageChapters, effective);
      plan.set(SHOT_USAGE_FILE, encodeShotUsage(shotsUsage));
      for (const p of arts ? plans : []) {
        const art = artList({
          story: p.id,
          chapters: p.chapters.flatMap((id) => {
            const ch = usageChapters.find((c) => c.id === id);
            const entry = shotsUsage.chapters[id];
            return ch === undefined || entry === undefined ? [] : [{ id, paid: ch.paid, flow: ch.flow, usage: entry }];
          }),
          list: shotList,
          shots: effective,
          catalog: baseCatalog,
        });
        artFiles.set(`${ART_LIST_DIR}/${p.id}.md`, artListMarkdown(art));
        artFiles.set(`${ART_LIST_DIR}/${p.id}.json`, encodeArtList(art));
      }
    } else {
      // No shot list: no build/shots.json, a stale one included (D1).
      rmSync(path.join(root, ...SHOT_USAGE_FILE.split('/')), { force: true });
    }
    deleteStale(root, chapters, new Set(sourceWorlds.keys()));
    write(root, plan);
    write(root, artFiles);
    const fp = decodeLineFingerprints(JSON.parse(plan.get(`${OUT.build}/fingerprints.lines.json`) ?? 'null'));
    if (!fp.ok) {
      throw new Error(`invariant: the planned fingerprints decode: ${fp.error.join('; ')}`);
    }
    // What a free build legitimately ships, from the inputs, never from story-gen (D12, critique C1 and W1): the free
    // chapters' lines, their worlds' non-hint texts and their shipped en values, and the names.
    const publicTexts: string[] = [];
    for (const ch of chapters.filter((c) => !c.paid)) {
      const source = sourceWorlds.get(ch.id);
      const hints = source === undefined ? new Set<LineId>() : hintIdsOf(source);
      publicTexts.push(...(graphs.get(ch.id)?.lines ?? []).map((l) => l.text));
      publicTexts.push(...(worldTexts.get(ch.id) ?? []).filter((l) => !l.hint).map((l) => l.text));
      publicTexts.push(...Object.entries(en.get(ch.id) ?? {}).flatMap(([id, text]) => (hints.has(id as LineId) ? [] : [text]))); // keys of an en record
    }
    publicTexts.push(...[names.chapters, names.speakers, names.stories, names.teasers].flatMap((section) => Object.values(section).flatMap((n) => [n.ru, n.en])));
    findings.push(...paidLeak(readTree(root, OUT.storyGen, () => true), fp.value, worldNeedles(chapters, worlds, localized?.en ?? new Map(), publicTexts)));
    // The release line (per-player §3.8) is the last statement that writes the record: only a run that ends with no
    // error records a release, judged by the same predicate over the same array as the exit code below. `paid/leak` is
    // an error pushed just above, after the outputs were written, so an earlier append could record a release for a run
    // the tool itself reports as an error run.
    if (release !== null && !findings.some((f) => f.severity === 'E')) {
      const r = releaseKey({ record: readRaw(root, RECORD_FILE), label: release, sha256 });
      if (!r.ok) {
        console.error(`story: --mark-release: ${r.error}`);
        return 2;
      }
      write(root, new Map([[RECORD_FILE, r.text]]));
      keyNotes.push(`mark-release: ${r.appended.join(', ')}`);
    }
  }

  // 8. Report.
  for (const note of notes) {
    console.log(note);
  }
  for (const ch of chapters) {
    const c = compiled.get(ch.id);
    const g = graphs.get(ch.id);
    const tier = ch.paid ? 'paid' : 'free';
    console.log(
      c === undefined || g === undefined
        ? `story: ${ch.id} failed`
        : `story: ${ch.id} ${tier} knots ${g.knots.size} lines ${g.lines.length} version ${storyVersion(c.json)}`,
    );
  }
  for (const ch of chapters) {
    console.log(worldReport(ch.id, worlds.get(ch.id), sectionReports.get(ch.id)));
  }
  for (const p of plans ?? []) {
    console.log(`stories: ${p.id} (${p.chapters.join(' → ')}), endings ${Object.keys(p.endings).length}`);
  }
  console.log(metaReport(plans, meta, chapters, choices));
  for (const line of played.lines) {
    console.log(line);
  }
  const shotErrors = (strict ? shotFound.map(strictly) : shotFound).filter((f) => f.severity === 'E').length;
  console.log(shotReport(shotText !== null, shotList !== null, flows, publicWorlds, shotErrors));
  for (const f of findings) {
    console.log(`${f.severity} ${f.file}:${f.line} ${f.code} ${f.message}`);
  }
  const errors = findings.filter((f) => f.severity === 'E').length;
  for (const note of keyNotes) {
    console.log(note);
  }
  console.log(`story: ${errors} errors, ${findings.length - errors} warnings`);
  return errors > 0 ? 1 : 0;
}

/** A path with its links resolved the way Node resolves the main module; as given when it does not exist. */
function canonical(p: string): string {
  const resolved = path.resolve(p);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function invokedDirectly(moduleUrl: string): boolean {
  const argv1 = process.argv[1];
  if (argv1 === undefined) {
    return false;
  }
  // Node loads the main module from its realpath while argv[1] keeps the caller's spelling (a junction, a symlinked
  // /tmp): only canonical forms compare, or a linked path would skip main() and exit 0 having built nothing.
  const self = canonical(fileURLToPath(moduleUrl));
  const invoked = canonical(argv1);
  // Windows paths compare case-insensitively (drive letters arrive as d: or D:).
  return process.platform === 'win32' ? self.toLowerCase() === invoked.toLowerCase() : self === invoked;
}

if (invokedDirectly(import.meta.url)) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  process.exitCode = main(process.argv.slice(2), repoRoot);
}
