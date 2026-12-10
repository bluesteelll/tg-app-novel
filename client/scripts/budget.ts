// Load budgets of the built client (principle 4): every row printed, exit 1 on any FAIL (the CLI, below).
// Sizes are brotli quality 11 bytes; 1 KB = 1000 B, like the plan's MB; memory rows are in MiB (1,048,576 B).
// The dist rows (L1) read dist/; the asset rows (L5) read the story and asset tools' outputs under the repository.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants } from 'node:zlib';

import type { AssetCatalog, AssetEntry, AssetManifest, ChapterListEntry, ChapterMeta, CoverManifest, ImageEntry, Result } from '../src/story/catalog.ts';
import type { AssetId, ChapterId, PropId } from '../src/story/staging.ts';
import {
  PIXI_ENV_SRCS,
  SKIP_PIXI_ENV,
  STEADY_CAP_BYTES,
  TRIMMED_NAMESPACES,
  assetUsage,
  catalogAudio,
  decodeAssetCatalog,
  decodeAssetManifest,
  decodeChapterMeta,
  decodeCoverManifest,
  urlPath,
  worldHasSections,
} from './assets/manifest.ts';
import type { AssetUsage, RoomUsage } from './assets/manifest.ts';
import { imageFacts } from './assets/encode.ts';
import { imageKind } from './assets/placeholder.ts';
import type { ImageKind } from './assets/placeholder.ts';
import { decodeChapterList, decodeStoryUsage } from './story/emit.ts';
import type { StoryUsage } from './story/emit.ts';
import type { ShotLintCode } from './story/shots/lint.ts';
import { SHOTS_FILE } from './story/shots/list.ts';
import { SHOT_USAGE_FILE, decodeShotUsage } from './story/shots/usage.ts';
import type { ChapterShots, ShotUsage, WindowRefs } from './story/shots/usage.ts';

export type Status = 'PASS' | 'FAIL' | 'PENDING';
export type Row = {
  name: string;
  valueBytes: number | null;
  limitBytes: number | null;
  status: Status;
  note: string;
  /** KB = 1000 B (transfer sizes); MiB = 1,048,576 B (decoded memory). */
  unit: 'KB' | 'MiB';
};
/** One file of dist/: path relative to dist with '/' separators. */
export type DistFile = { path: string; rawBytes: number; brBytes: number };
/** One entry of dist/.vite/manifest.json; `imports` and `dynamicImports` name other manifest keys. */
export type ManifestChunk = {
  file: string;
  src?: string;
  isEntry?: boolean;
  isDynamicEntry?: boolean;
  imports?: string[];
  dynamicImports?: string[];
  css?: string[];
};
export type BudgetInputs = {
  manifest: Record<string, ManifestChunk> | null;
  manifestStale: boolean;
  indexHtml: string | null;
  files: DistFile[];
  engineSourceExists: boolean;
  /** `src/app/yields.ts` exists: the importer of the puzzle and explore families (PUZZLES-PLAN X14, W7). */
  yieldsSourceExists: boolean;
  /** `src/app/meta.ts` exists: the importer of the meta families (META-PLAN M27; RULINGS 105). */
  metaSourceExists: boolean;
  /** `src/app/game.ts` exists: the importer whose `import()` makes the purchase flow a dynamic entry (lever P). */
  gameSourceExists: boolean;
  /** `src/scene/controller.ts` exists: the importer of the scene's motion chunk (shots §10, W6). */
  sceneSourceExists: boolean;
  /**
   * The LAZY_FAMILIES roots that exist under client/, by their manifest `src`: the literal roots, plus every `*.svelte`
   * file listed in a family's `rootsUnder` directory.
   */
  lazySources: ReadonlySet<string>;
  /** Dist paths of the re-export-only JS files: Rolldown's facades, which hold no code of their own (RULINGS 92). */
  facades: ReadonlySet<string>;
  /**
   * The scene skips Pixi's environment imports (`SKIP_PIXI_ENV`): no path requests the chunks at `PIXI_ENV_SRCS`, so
   * the engine walk stops there; false counts them again (the basis note in `engineWalk`).
   */
  pixiEnvSkipped: boolean;
};
export type Limits = {
  entryJsBr: number;
  engineJsBr: number;
  /**
   * PUZZLES-PLAN: entry + engine closures, what loads before the first line on the path that taps Start as soon as it
   * can (the meta controller's chunk is requested after it: RULINGS 149).
   */
  firstLineJsBr: number;
  /** PUZZLES-PLAN "Budgets": JS + CSS of each puzzle type chunk, of the puzzle host, of the explore UI. */
  puzzleTypeChunkBr: number;
  puzzleHostChunkBr: number;
  exploreUiChunkBr: number;
  /** META-PLAN "Budgets": JS + CSS of the meta overlays' chunk. */
  metaUiChunkBr: number;
  /** RULINGS 105, 149: the meta controller's chunk, requested by boot's gate (from its measurement, at most 6 KB). */
  metaControllerChunkBr: number;
  /**
   * Engine plan §11: JS + CSS of the cue stage's chunk (GM3s), which app/yields.ts import()s. RULINGS 201 set it from
   * the first measured row; past 7.5 KB the row is a review trigger, not a split: the lane that crosses it attributes
   * the row by module in its report, and a split is proposed only if it removes a request or bytes from a load path.
   */
  cueStageChunkBr: number;
  /**
   * Lever P: JS + CSS of the purchase flow's chunk, which app/game.ts import()s at the paywall and at Buy and
   * app/meta.ts at a pack Buy: the measured 1,468 B plus the 0.5 KB per-lane tolerance. Past 1.75 KB the row is a review
   * trigger, not a split: the lane that crosses it attributes the row by module and names any value import that entered
   * purchase/flow.ts's closure.
   */
  purchaseFlowChunkBr: number;
  /**
   * Lever O5: JS + CSS of the in-play overlays' chunk, which app/game.ts import()s after the first line's reveal and at
   * a Menu or Backlog tap: the measured row plus the 0.5 KB per-lane tolerance; past LIMIT - 0.25 KB the row is a review
   * trigger, not a split.
   */
  overlaysChunkBr: number;
  /**
   * Shots §10 (W6): JS + CSS of the scene's motion chunk, which scene/controller.ts import()s after the first line
   * (SH7); the design's 8.0 KB. At the estimate policy's R its forecast is 6.0 x 2.027 = 12.2 KB (RULINGS 201): SH7's and
   * SH8's cuts quote it against this LIMIT.
   */
  sceneMotionChunkBr: number;
  /**
   * Lever Y: JS + CSS of the yields runtime's chunk, which app/yields.ts's facade import()s at the first yield trigger
   * (RULINGS 125 (e), 128 (b), 130 (e)): the measured row plus the 2,595 B median absolute headroom of the nine lazy
   * families with a recorded row, rounded up to the next 100 B. The LIMIT is never raised to fit a row: a row past its
   * tripwire is attributed by module.
   */
  yieldRuntimeChunkBr: number;
  /** Ledger 3: every JS file of dist, set once on the all-JS Q3 (RULINGS 201 QS3). */
  allJsBr: number;
  cssBr: number;
  htmlBr: number;
  storyRaw: number;
  storyBr: number;
  enRaw: number;
  worldRaw: number;
  worldBr: number;
  transfer: number;
  firstKnotImages: number;
  knotSet: number;
  roomSet: number;
  /** Shots §3.4 `budget/step-window`: what one window of build/shots.json holds (the registry's steady cap). */
  stepWindow: number;
  /** Shots §5.11 `budget/entry-step`: a step's entry at the half tier plus the chapter files (`ENTRY_STEP_TTFL`). */
  entryStepImages: number;
  firstLoad: number;
  /** Per kind; a `bg`'s scales with its plate's width (shots §4.4, m10: `plateLimit`). */
  image: Readonly<Record<ImageKind, { avif: number; webp: number }>>;
  /** Shots §4.4 (W10): a loop prop's atlas, `prop/<id>` whose catalog entry is a `loop`, instead of a still prop's. */
  loopAtlas: { avif: number; webp: number };
  bgmM4aBytes: number;
  bgmMs: number;
  /** K23: a WAV only for a catalog placeholder. */
  bgmWavBytes: number;
  sfxBytes: number;
  sfxMs: number;
};

const MIB = 1_048_576;
const PHOTO = { avif: 300_000, webp: 450_000 };

/** PROTOTYPE-PLAN "Budgets", PUZZLES-PLAN and STORIES-PLAN "Budgets and validation". */
export const LIMITS: Limits = {
  entryJsBr: 40_000,
  engineJsBr: 230_000,
  firstLineJsBr: 270_000,
  puzzleTypeChunkBr: 8_000,
  puzzleHostChunkBr: 10_000,
  exploreUiChunkBr: 16_000,
  metaUiChunkBr: 14_000,
  metaControllerChunkBr: 6_000,
  cueStageChunkBr: 8_500,
  purchaseFlowChunkBr: 2_000,
  overlaysChunkBr: 3_000,
  sceneMotionChunkBr: 8_000,
  // Lever Y (RULINGS 128 (b), 130 (e)): roundup100(measured 9,653 B + 2,595 B) = 12,300 B.
  yieldRuntimeChunkBr: 12_300,
  allJsBr: 365_000,
  cssBr: 12_000,
  htmlBr: 2_000,
  storyRaw: 160_000,
  storyBr: 35_000,
  enRaw: 48_000,
  worldRaw: 32_000,
  worldBr: 8_000,
  // OQ5 (RULINGS 154): the owner's default per chapter, full and half rows alike (shots §5.11: a shot chapter ~9.2-10.6 MB).
  transfer: 12_000_000,
  firstKnotImages: 450_000,
  // What the registry admits as preloads: decoded bytes and the kept file of every live record (MEMORY-PLAN M2).
  knotSet: STEADY_CAP_BYTES,
  roomSet: STEADY_CAP_BYTES,
  stepWindow: STEADY_CAP_BYTES,
  // Shots §5.11: floor((6,000 - 4,059 - 231 - 61 - 150 - 100) ms x 200 B/ms = 279,800 B) to 1,000 B (ENTRY_STEP_TTFL).
  entryStepImages: 279_000,
  firstLoad: 800_000,
  image: {
    bg: PHOTO,
    cg: PHOTO,
    char: PHOTO,
    prop: { avif: 60_000, webp: 90_000 },
    cover: { avif: 24_000, webp: 36_000 },
    // Shots §4.4: the outlier guards of a shot's packed files.
    sheet: { avif: 200_000, webp: 300_000 },
    face: { avif: 120_000, webp: 180_000 },
    talk: { avif: 30_000, webp: 45_000 },
  },
  loopAtlas: { avif: 200_000, webp: 300_000 },
  bgmM4aBytes: 3_000_000,
  bgmMs: 240_000,
  bgmWavBytes: 400_000,
  sfxBytes: 100_000,
  sfxMs: 3_000,
};
/** The dynamic-import root of the engine chunk (two-stage boot); its manifest key and `src`. */
export const ENGINE_SRC = 'src/app/engine.ts';
/** The importer of the puzzle and explore families (PUZZLES-PLAN X14): their rows are PENDING until it exists (W7). */
export const YIELDS_SRC = 'src/app/yields.ts';
/** The meta controller (META-PLAN M27; RULINGS 105, 149): boot's gate import()s it, and it import()s the overlays. */
export const META_SRC = 'src/app/meta.ts';
/** The game session (lever P): it import()s the purchase flow at the paywall and at Buy. */
export const GAME_SRC = 'src/app/game.ts';
/** The scene controller (shots §10, W6): it import()s the scene's motion chunk after the first line (SH7). */
export const SCENE_SRC = 'src/scene/controller.ts';

/**
 * One lazy chunk family: its roots (manifest `src`), its limit, whether the largest root or their union counts, and the
 * source whose absence keeps its row PENDING.
 */
export type LazyFamily = {
  name: string;
  roots: readonly string[];
  /**
   * A directory (`src` prefix, ending in `/`) whose every `*.svelte` file is a root as well (engine plan 11:11, 03:500):
   * a type UI added there is measured with no edit here, and one imported statically by mistake stays visible as a FAIL
   * ("no dynamic entry") instead of dropping out of the row.
   */
  rootsUnder?: string;
  limit:
    | 'puzzleTypeChunkBr'
    | 'puzzleHostChunkBr'
    | 'exploreUiChunkBr'
    | 'cueStageChunkBr'
    | 'metaUiChunkBr'
    | 'metaControllerChunkBr'
    | 'purchaseFlowChunkBr'
    | 'overlaysChunkBr'
    | 'sceneMotionChunkBr'
    | 'yieldRuntimeChunkBr';
  measure: 'largest' | 'union';
  importer: typeof YIELDS_SRC | typeof META_SRC | typeof GAME_SRC | typeof SCENE_SRC;
};
/**
 * PUZZLES-PLAN X14, META-PLAN M27: every family is a dynamic chunk, never in the entry or the engine closure, and none
 * is requested before the first line on the path that taps Start as soon as it can (RULINGS 149 moved the meta
 * controller out of that set): each is counted once, through its own row.
 */
export const LAZY_FAMILIES: readonly LazyFamily[] = [
  // Each type UI is its own root: the directory listing finds them (GM7p, H3), so a new type needs no edit here.
  {
    name: 'puzzle-type chunk (br)',
    roots: [],
    rootsUnder: 'src/puzzles/ui/',
    limit: 'puzzleTypeChunkBr',
    measure: 'largest',
    importer: YIELDS_SRC,
  },
  {
    name: 'puzzle-host chunk (br)',
    roots: ['src/ui/puzzles/PuzzleHost.svelte'],
    limit: 'puzzleHostChunkBr',
    measure: 'largest',
    importer: YIELDS_SRC,
  },
  {
    name: 'explore-ui chunk (br)',
    roots: ['src/explore/controller.ts', 'src/ui/explore/ExploreView.svelte'],
    limit: 'exploreUiChunkBr',
    measure: 'union',
    importer: YIELDS_SRC,
  },
  { name: 'cue-stage chunk (br)', roots: ['src/cues/stage/index.ts'], limit: 'cueStageChunkBr', measure: 'largest', importer: YIELDS_SRC },
  { name: 'meta-ui chunk (br)', roots: ['src/ui/meta/index.ts'], limit: 'metaUiChunkBr', measure: 'largest', importer: META_SRC },
  // Its own root is its importer: boot.ts always exists, so the row is PENDING exactly while the controller is absent.
  { name: 'meta controller chunk (br)', roots: [META_SRC], limit: 'metaControllerChunkBr', measure: 'largest', importer: META_SRC },
  // Lever P: game.ts import()s it at the paywall and at Buy, meta.ts at a pack Buy. PENDING keyed on game.ts, whose
  // `import()` makes it a dynamic entry (meta's alone did not on main: the engine imported it statically).
  {
    name: 'purchase-flow chunk (br)',
    roots: ['src/purchase/flow.ts'],
    limit: 'purchaseFlowChunkBr',
    measure: 'largest',
    importer: GAME_SRC,
  },
  // Lever O5: game.ts import()s it after the first line's reveal and at a Menu or Backlog tap; PENDING keyed on game.ts.
  { name: 'overlays chunk (br)', roots: ['src/ui/overlays/index.ts'], limit: 'overlaysChunkBr', measure: 'largest', importer: GAME_SRC },
  // Shots §10 (W6): the scene controller import()s its motion chunk after the first line (SH7); PENDING until the root
  // exists. Outside the first-line rows as every family is: the engine walk stops at a lazy root.
  {
    name: 'scene-motion chunk (br)',
    roots: ['src/scene/motion/index.ts'],
    limit: 'sceneMotionChunkBr',
    measure: 'largest',
    importer: SCENE_SRC,
  },
  // Lever Y: the yields runtime's chunk, which app/yields.ts's facade import()s at the first yield trigger, after the
  // first line (RULINGS 125 (e)); the engine walk stops at it, so its bytes leave the engine and first-line rows.
  {
    name: 'yield-runtime chunk (br)',
    roots: ['src/app/yield-runtime.ts'],
    limit: 'yieldRuntimeChunkBr',
    measure: 'largest',
    importer: YIELDS_SRC,
  },
];
const LAZY_ROOTS: ReadonlySet<string> = new Set(LAZY_FAMILIES.flatMap((f) => f.roots));
/** The arch rule's lazy directories: a chunk from one of them loads after the first line, listed root or not. */
const LAZY_DIRS = ['src/puzzles/ui/', 'src/ui/puzzles/', 'src/ui/explore/', 'src/cues/stage/', 'src/scene/motion/'];

function isLazySrc(src: string | undefined): boolean {
  return src !== undefined && (LAZY_ROOTS.has(src) || LAZY_DIRS.some((dir) => src.startsWith(dir)));
}
/** telegram-web-app.js, loaded by index.html before the entry [R1]. */
export const TWA_BYTES = 16_200;
/** Principle 4: no image side over 2048 px. */
const MAX_SIDE = 2048;
/**
 * Image dimensions per kind: the canonical size exactly, or at most (PP "Budgets", PZ X11, SP Y15). A `bg`'s is the
 * room plate's; any other plate follows `PLATE` (shots §4.4).
 */
const DIMS: Readonly<Record<ImageKind, { w: number; h: number; exact: boolean }>> = {
  bg: { w: 1080, h: 2048, exact: true },
  cg: { w: 1080, h: 2048, exact: true },
  char: { w: 768, h: 1536, exact: false },
  prop: { w: 512, h: 512, exact: false },
  cover: { w: 360, h: 640, exact: true },
  // Shots §4.4: a packed shot file, at most 2048 per side.
  sheet: { w: 2048, h: 2048, exact: false },
  face: { w: 2048, h: 2048, exact: false },
  talk: { w: 2048, h: 2048, exact: false },
};
/**
 * Shots §4.4 (m10): a shot's plate is 2048 high and an even width from 1080 to 1440 (pan slack, S11); a room's plate is
 * exactly `DIMS.bg` (the explore view lays its hotspots on that frame).
 */
const PLATE = { h: 2048, minW: 1080, maxW: 1440 } as const;

function isPlate(w: number, h: number): boolean {
  return h === PLATE.h && w % 2 === 0 && w >= PLATE.minW && w <= PLATE.maxW;
}

/** A plate's file limits scale with its width from the 1080 plate's (400,000 / 600,000 B at 1440); not a plate: as 1080. */
function plateLimit(base: { avif: number; webp: number }, w: number, h: number): { avif: number; webp: number } {
  const width = isPlate(w, h) ? w : DIMS.bg.w;
  return { avif: Math.floor((base.avif * width) / DIMS.bg.w), webp: Math.floor((base.webp * width) / DIMS.bg.w) };
}

const JS = /\.m?js$/;

// A dynamic entry whose code was bundled into another chunk stays as a facade that only re-exports it (Rolldown
// `preserveEntrySignatures`), e.g. `export{n as default}from"./engine-….js";`. The grammar: import declarations and
// `export {…}` / `export * …` declarations, comments and whitespace aside. Every alternative starts on its own
// character, so a chunk with code fails at its first statement without backtracking.
const GAP = String.raw`(?:\s|/\*[\s\S]*?\*/|//[^\n]*)*`;
const STR = String.raw`(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')`;
const IDENT = String.raw`[\p{ID_Start}$_][\p{ID_Continue}$‌‍]*`;
const NAMES = String.raw`\{(?:[^{}"'/]|${STR}|/\*[\s\S]*?\*/|//[^\n]*)*\}`;
const STAR_AS = String.raw`\*${GAP}as${GAP}${IDENT}`;
const CLAUSE = String.raw`(?:${IDENT}${GAP}(?:,${GAP}(?:${NAMES}|${STAR_AS}))?|${NAMES}|${STAR_AS})`;
const IMPORT_DECL = String.raw`import${GAP}(?:${STR}|${CLAUSE}${GAP}from${GAP}${STR})`;
const EXPORT_DECL = String.raw`export${GAP}(?:${NAMES}(?:${GAP}from${GAP}${STR})?|\*${GAP}(?:as${GAP}(?:${IDENT}|${STR})${GAP})?from${GAP}${STR})`;
const FACADE_STATEMENT = new RegExp(String.raw`${GAP}(?:${IMPORT_DECL}|(${EXPORT_DECL}))${GAP};?`, 'uy');
const FACADE_END = new RegExp(String.raw`${GAP}$`, 'uy');

/** True for a JS file that is import and re-export declarations only, with at least one export. */
function isReexportFacade(js: string): boolean {
  let at = 0;
  let exports = 0;
  for (;;) {
    FACADE_STATEMENT.lastIndex = at;
    const m = FACADE_STATEMENT.exec(js);
    if (m === null) {
      break;
    }
    exports += m[1] === undefined ? 0 : 1;
    at = FACADE_STATEMENT.lastIndex;
  }
  FACADE_END.lastIndex = at;
  return exports > 0 && FACADE_END.test(js);
}

type Closure = { keys: Set<string>; missing: string[] };
/** `imports` load before a chunk runs; `dynamicImports` load when it calls them (which ones count: `engineWalk`). */
type Edges = 'static' | 'static+dynamic';
type Entry = { ok: true; key: string; chunk: ManifestChunk } | { ok: false; reason: string };
/** A JS closure's brotli bytes, or why it cannot be measured. */
type Measure = { ok: true; bytes: number; note: string } | { ok: false; problem: string };

export function evaluate(inputs: BudgetInputs, limits: Limits): Row[] {
  const sizes = new Map(inputs.files.map((f) => [f.path, f.brBytes]));
  const entry = findEntry(inputs.manifest);
  const entryClosure = entry.ok && inputs.manifest !== null ? closure(inputs.manifest, entry.key, 'static') : null;
  return [
    manifestRow(inputs, entry, sizes),
    entryRow(inputs, entry, entryClosure, sizes, limits),
    engineRow(inputs, entryClosure, sizes, limits),
    firstLineRow(inputs, entry, entryClosure, sizes, limits),
    ...LAZY_FAMILIES.map((family) => lazyRow(inputs, family, entryClosure, sizes, limits)),
    sumRow('all JS (br)', inputs.files, (p) => JS.test(p), limits.allJsBr),
    sumRow('CSS total (br)', inputs.files, (p) => p.endsWith('.css'), limits.cssBr),
    htmlRow(sizes, limits),
  ];
}

function findEntry(manifest: Record<string, ManifestChunk> | null): Entry {
  if (manifest === null) {
    return { ok: false, reason: 'dist/.vite/manifest.json missing' };
  }
  const entries = Object.entries(manifest).filter(([, chunk]) => chunk.isEntry === true);
  const first = entries[0];
  if (entries.length !== 1 || first === undefined) {
    return { ok: false, reason: `${entries.length} isEntry chunks in the manifest (expected 1)` };
  }
  return { ok: true, key: first[0], chunk: first[1] };
}

/** The chunk and everything it reaches through `edges`, transitively; a dynamic edge to a `stop` key is not followed. */
function closure(manifest: Record<string, ManifestChunk>, start: string, edges: Edges, stop: (key: string) => boolean = () => false): Closure {
  const keys = new Set<string>();
  const missing: string[] = [];
  const queue = [start];
  for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
    if (keys.has(key)) {
      continue;
    }
    const chunk = manifest[key];
    if (chunk === undefined) {
      missing.push(key);
      continue;
    }
    keys.add(key);
    queue.push(...(chunk.imports ?? []));
    if (edges === 'static+dynamic') {
      queue.push(...(chunk.dynamicImports ?? []).filter((k) => !stop(k)));
    }
  }
  return { keys, missing };
}

/** Sums the brotli size of the JS files and the CSS files of `keys`; a file missing from dist is an input error. */
function chunkBytes(
  manifest: Record<string, ManifestChunk>,
  keys: Iterable<string>,
  sizes: ReadonlyMap<string, number>,
): { bytes: number; missing: string[] } {
  const list = [...keys];
  const js = jsBytes(manifest, list, sizes);
  const css = new Set(list.flatMap((key) => manifest[key]?.css ?? []));
  let bytes = js.bytes;
  const missing = [...js.missing];
  for (const file of css) {
    const size = sizes.get(file);
    if (size === undefined) {
      missing.push(file);
    } else {
      bytes += size;
    }
  }
  return { bytes, missing };
}

/** Sums the brotli size of the JS files of `keys`; a chunk without its file in dist is an input error. */
function jsBytes(
  manifest: Record<string, ManifestChunk>,
  keys: Iterable<string>,
  sizes: ReadonlyMap<string, number>,
): { bytes: number; missing: string[] } {
  let bytes = 0;
  const missing: string[] = [];
  for (const key of keys) {
    const file = manifest[key]?.file;
    if (file === undefined || !JS.test(file)) {
      continue;
    }
    const size = sizes.get(file);
    if (size === undefined) {
      missing.push(file);
    } else {
      bytes += size;
    }
  }
  return { bytes, missing };
}

function measured(name: string, bytes: number, limit: number, note = '', unit: Row['unit'] = 'KB'): Row {
  return { name, valueBytes: bytes, limitBytes: limit, status: bytes <= limit ? 'PASS' : 'FAIL', note, unit };
}

function failed(name: string, limit: number | null, note: string, unit: Row['unit'] = 'KB'): Row {
  return { name, valueBytes: null, limitBytes: limit, status: 'FAIL', note, unit };
}

function pending(name: string, limit: number | null, note: string, unit: Row['unit'] = 'KB'): Row {
  return { name, valueBytes: null, limitBytes: limit, status: 'PENDING', note, unit };
}

function manifestRow(inputs: BudgetInputs, entry: Entry, sizes: ReadonlyMap<string, number>): Row {
  const name = 'manifest';
  if (!entry.ok) {
    return failed(name, null, entry.reason);
  }
  if (inputs.manifestStale) {
    return failed(name, null, 'manifest older than index.html (another build)');
  }
  if (inputs.indexHtml === null) {
    return failed(name, null, 'index.html missing');
  }
  // The same build wrote both: index.html loads exactly the entry file this manifest names.
  if (!inputs.indexHtml.includes(entry.chunk.file)) {
    return failed(name, null, `entry ${entry.chunk.file} not referenced by index.html (another build)`);
  }
  if (!sizes.has(entry.chunk.file)) {
    return failed(name, null, `entry ${entry.chunk.file} absent from dist`);
  }
  return { name, valueBytes: null, limitBytes: null, status: 'PASS', note: `entry ${entry.chunk.file}`, unit: 'KB' };
}

function entryMeasure(inputs: BudgetInputs, entry: Entry, entryClosure: Closure | null, sizes: ReadonlyMap<string, number>): Measure {
  if (!entry.ok || inputs.manifest === null || entryClosure === null) {
    return { ok: false, problem: entry.ok ? 'manifest missing' : entry.reason };
  }
  const { bytes, missing } = jsBytes(inputs.manifest, entryClosure.keys, sizes);
  const absent = [...entryClosure.missing, ...missing];
  if (absent.length > 0) {
    return { ok: false, problem: `missing from manifest/dist: ${absent.join(', ')}` };
  }
  return { ok: true, bytes, note: `${entryClosure.keys.size} chunks` };
}

/** The engine's chunks, or why they cannot be found; null while the engine source does not exist (PENDING). */
type EngineClosure =
  | { ok: true; manifest: Record<string, ManifestChunk>; keys: Set<string>; missing: string[] }
  | { ok: false; problem: string }
  | null;

function engineClosure(inputs: BudgetInputs): EngineClosure {
  if (!inputs.engineSourceExists) {
    return null;
  }
  if (inputs.manifest === null) {
    return { ok: false, problem: 'dist/.vite/manifest.json missing' };
  }
  const manifest = inputs.manifest;
  const walk = engineWalk(manifest, inputs.pixiEnvSkipped);
  // An engine merged into the entry (or not built) would measure 0 KB here: that is a FAIL, never a PASS.
  if (walk.roots === 0) {
    return { ok: false, problem: `no dynamic entry for ${ENGINE_SRC} in the manifest` };
  }
  return { ok: true, manifest, keys: walk.keys, missing: walk.missing };
}

/**
 * The engine walk from every dynamic entry of the engine: the one walk the engine, first-line, first-load and lazy
 * rows and `firstLineFiles` read.
 */
function engineWalk(
  manifest: Record<string, ManifestChunk>,
  pixiEnvSkipped: boolean,
): { roots: number; keys: Set<string>; missing: string[] } {
  const roots = Object.keys(manifest).filter((key) => {
    const chunk = manifest[key];
    return chunk?.isDynamicEntry === true && chunk.src === ENGINE_SRC;
  });
  const keys = new Set<string>();
  const missing: string[] = [];
  // The basis note (RULINGS 201's path rule, stated here once). Ledgers 1 / 4 (the first-line and engine rows) count
  // every JS chunk that some supported WebView requests automatically before its first line on the boot -> chapter
  // -> first-line path, a capability fallback included (Pixi's three renderer facades: a device requests one by what
  // it is, not by what the player does); so this walk follows dynamic imports too, while the entry row stays static
  // (P:1738). A lazy root (its own row, out of Ledgers 1 / 4) is a chunk requested by a player action, by an app event
  // after the first line, or by a prefetch scheduled after the first line: the walk stops at one (yields.ts imports
  // them, PUZZLES-PLAN X14), and its own row counts it. The named exceptions, where a lazy root is requested before a
  // first line, are bounded by their own rows: residual (j) (a room- or puzzle-first resume, a yield-first chapter),
  // the purchase flow (lever P: game.ts's `openPaywall` prefetch, meta.ts's pack Buy), requested before any first
  // line by a Continue into a saved start of an unowned paid chapter (its paywall is the session's first screen, D11),
  // by a locked chapter row on Home (D17) and by a pack Buy on Home; a plain start never requests it; and the in-play
  // overlays (lever O5), which load at the first line's reveal (`game.lineShown`), and before a first line only by a
  // Menu or Backlog tap: during a start or a chapter load, on a paywall-first session's stage, in a room before any
  // line. A chunk that no path requests leaves the rows: Pixi's environment chunks (`PIXI_ENV_SRCS`) while the scene
  // skips them (`SKIP_PIXI_ENV`, rule `pixi-env`); with the flag off the walk counts them again, which is the
  // fail-safe. The 230 KB basis (P:1739, R4 145.1 K) counted browserAll; RULINGS 201 keeps the LIMIT.
  const stop = (key: string): boolean => {
    const src = manifest[key]?.src;
    return isLazySrc(src) || (pixiEnvSkipped && src !== undefined && PIXI_ENV_SRCS.includes(src));
  };
  for (const root of roots) {
    const c = closure(manifest, root, 'static+dynamic', stop);
    c.keys.forEach((k) => keys.add(k));
    missing.push(...c.missing);
  }
  return { roots: roots.length, keys, missing };
}

/**
 * The JS files the first-line rows count, by the rows' own walk: the entry's static closure and the engine walk (the
 * entry closure alone without an engine dynamic entry). The e2e names the chunks a fresh start must not request
 * against it (scene-env.spec.ts).
 */
export function firstLineFiles(manifest: Record<string, ManifestChunk>, o: { pixiEnvSkipped: boolean }): ReadonlySet<string> {
  const keys = new Set(engineWalk(manifest, o.pixiEnvSkipped).keys);
  const entry = findEntry(manifest);
  if (entry.ok) {
    closure(manifest, entry.key, 'static').keys.forEach((k) => keys.add(k));
  }
  const files = new Set<string>();
  for (const key of keys) {
    const file = manifest[key]?.file;
    if (file !== undefined && JS.test(file)) {
      files.add(file);
    }
  }
  return files;
}

/** The engine's download beyond the entry closure; null while the engine source does not exist (PENDING). */
function engineMeasure(inputs: BudgetInputs, entryClosure: Closure | null, sizes: ReadonlyMap<string, number>): Measure | null {
  const engine = engineClosure(inputs);
  if (engine === null || !engine.ok) {
    return engine;
  }
  const keys = new Set(engine.keys);
  const absent = [...engine.missing];
  // Chunks the entry already loaded are downloaded once; the engine row counts only what the engine adds.
  for (const key of entryClosure?.keys ?? []) {
    keys.delete(key);
  }
  const { bytes, missing } = jsBytes(engine.manifest, keys, sizes);
  absent.push(...missing);
  if (absent.length > 0) {
    return { ok: false, problem: `missing from manifest/dist: ${absent.join(', ')}` };
  }
  return { ok: true, bytes, note: `${keys.size} chunks beyond the entry closure` };
}

function entryRow(
  inputs: BudgetInputs,
  entry: Entry,
  entryClosure: Closure | null,
  sizes: ReadonlyMap<string, number>,
  limits: Limits,
): Row {
  const name = 'entry closure JS (br)';
  const m = entryMeasure(inputs, entry, entryClosure, sizes);
  return m.ok ? measured(name, m.bytes, limits.entryJsBr, m.note) : failed(name, limits.entryJsBr, m.problem);
}

function engineRow(inputs: BudgetInputs, entryClosure: Closure | null, sizes: ReadonlyMap<string, number>, limits: Limits): Row {
  const name = 'engine closure JS (br)';
  const m = engineMeasure(inputs, entryClosure, sizes);
  if (m === null) {
    return pending(name, limits.engineJsBr, `${ENGINE_SRC} absent`);
  }
  return m.ok ? measured(name, m.bytes, limits.engineJsBr, m.note) : failed(name, limits.engineJsBr, m.problem);
}

/**
 * Entry + engine closures: what loads before the first line on the path that taps Start as soon as it can. The meta
 * controller's chunk is not counted (RULINGS 149): boot's gate requests it at the session's first step, a meta tap, an
 * ending, a hint use, a launch parameter or Home idle (the engine in + 2 s, Home still the root), so never on that
 * path; the stated exception is a launch with a start parameter (an invite), which requests it after auth. Its own row
 * counts it. While the engine source does not exist the sum is partial: PENDING, or FAIL when the entry alone is
 * already over (a partial PASS would be a 0 KB pass).
 */
function firstLineJs(
  inputs: BudgetInputs,
  entry: Entry,
  entryClosure: Closure | null,
  sizes: ReadonlyMap<string, number>,
): { ok: true; bytes: number; partial: boolean } | { ok: false; problem: string } {
  const e = entryMeasure(inputs, entry, entryClosure, sizes);
  if (!e.ok) {
    return { ok: false, problem: `entry closure: ${e.problem}` };
  }
  const g = engineMeasure(inputs, entryClosure, sizes);
  if (g === null) {
    return { ok: true, bytes: e.bytes, partial: true };
  }
  return g.ok ? { ok: true, bytes: e.bytes + g.bytes, partial: false } : { ok: false, problem: `engine closure: ${g.problem}` };
}

function firstLineRow(
  inputs: BudgetInputs,
  entry: Entry,
  entryClosure: Closure | null,
  sizes: ReadonlyMap<string, number>,
  limits: Limits,
): Row {
  const name = 'JS before the first line (br)';
  const js = firstLineJs(inputs, entry, entryClosure, sizes);
  if (!js.ok) {
    return failed(name, limits.firstLineJsBr, js.problem);
  }
  return partialRow(name, js.bytes, limits.firstLineJsBr, js.partial, 'entry + engine closures');
}

/** A sum that lacks the engine while its source is absent: PENDING (with the partial value) unless already over. */
function partialRow(name: string, bytes: number, limit: number, partial: boolean, note: string): Row {
  if (!partial) {
    return measured(name, bytes, limit, note);
  }
  const why = `${ENGINE_SRC} absent: partial sum without the engine closure`;
  return { name, valueBytes: bytes, limitBytes: limit, status: bytes > limit ? 'FAIL' : 'PENDING', note: why, unit: 'KB' };
}

/** A lazy family's bytes (JS + CSS), or why it is not measured yet, or why it cannot be. */
type LazyMeasure = { kind: 'pending'; note: string } | { kind: 'failed'; problem: string } | { kind: 'ok'; bytes: number; note: string };

/**
 * A lazy family, keyed on its importer like the engine row on `app/engine.ts` (PUZZLES-PLAN W7): PENDING while the
 * importer or every root source is absent. Once both exist, a present root FAILs without a dynamic entry of its own,
 * or inside the entry or the engine closure (it would be counted there), or when its dynamic entry is a facade over a
 * chunk of either closure (a static import moved its code there). Its bytes are the JS and CSS of its static closure
 * beyond the entry and engine closures (downloaded once): the largest root's, or the union of the roots'.
 */
function lazyMeasure(inputs: BudgetInputs, family: LazyFamily, entryClosure: Closure | null, sizes: ReadonlyMap<string, number>): LazyMeasure {
  // Every importer by name: a new one without its flag fails `check` instead of reading another importer's.
  const importers: Readonly<Record<LazyFamily['importer'], boolean>> = {
    [YIELDS_SRC]: inputs.yieldsSourceExists,
    [META_SRC]: inputs.metaSourceExists,
    [GAME_SRC]: inputs.gameSourceExists,
    [SCENE_SRC]: inputs.sceneSourceExists,
  };
  if (!importers[family.importer]) {
    return { kind: 'pending', note: `${family.importer} absent` };
  }
  const under = family.rootsUnder;
  const listed = under === undefined ? [] : [...inputs.lazySources].filter((src) => src.startsWith(under));
  const present = [...new Set([...family.roots.filter((root) => inputs.lazySources.has(root)), ...listed])].sort();
  if (present.length === 0) {
    return { kind: 'pending', note: under === undefined ? `no source of ${family.roots.join(', ')}` : `no source under ${under}` };
  }
  if (inputs.manifest === null) {
    return { kind: 'failed', problem: 'dist/.vite/manifest.json missing' };
  }
  const manifest = inputs.manifest;
  const entryKeys = entryClosure?.keys ?? new Set<string>();
  const engine = engineClosure(inputs);
  const engineKeys = engine?.ok === true ? engine.keys : new Set<string>();
  const problems: string[] = [];
  const perRoot: Array<{ root: string; keys: Set<string> }> = [];
  for (const root of present) {
    const chunks = Object.keys(manifest).filter((key) => manifest[key]?.src === root && manifest[key]?.isDynamicEntry === true);
    if (chunks.length === 0) {
      problems.push(`no dynamic entry for ${root}`);
      continue;
    }
    if (chunks.some((key) => entryKeys.has(key))) {
      problems.push(`${root} is in the entry static closure`);
    }
    if (chunks.some((key) => engineKeys.has(key))) {
      problems.push(`${root} is in the engine closure`);
    }
    for (const chunk of chunks.map((key) => manifest[key])) {
      if (chunk === undefined || !inputs.facades.has(chunk.file)) {
        continue;
      }
      // The root's code is in the chunk its facade imports: inside a closure, it loads before the first line.
      for (const target of chunk.imports ?? []) {
        const where = entryKeys.has(target) ? 'entry static' : engineKeys.has(target) ? 'engine' : null;
        if (where !== null) {
          const file = manifest[target]?.file ?? target;
          problems.push(
            `${root}: its dynamic entry ${chunk.file} only re-exports ${file}, which the ${where} closure loads before the first line (a static import of the root?)`,
          );
        }
      }
    }
    const keys = new Set<string>();
    for (const key of chunks) {
      const c = closure(manifest, key, 'static');
      c.keys.forEach((k) => keys.add(k));
      problems.push(...c.missing.map((k) => `missing from manifest: ${k}`));
    }
    for (const key of [...entryKeys, ...engineKeys]) {
      keys.delete(key);
    }
    perRoot.push({ root, keys });
  }
  const sized = perRoot.map((r) => ({ ...r, ...chunkBytes(manifest, r.keys, sizes) }));
  problems.push(...sized.flatMap((r) => r.missing.map((file) => `missing from dist: ${file}`)));
  if (problems.length > 0) {
    return { kind: 'failed', problem: problems.join('; ') };
  }
  if (family.measure === 'union') {
    const union = new Set(perRoot.flatMap((r) => [...r.keys]));
    const { bytes } = chunkBytes(manifest, union, sizes);
    return { kind: 'ok', bytes, note: `${union.size} chunks of ${present.length} roots` };
  }
  const largest = sized.reduce((a, b) => (b.bytes > a.bytes ? b : a));
  return { kind: 'ok', bytes: largest.bytes, note: `largest: ${largest.root}, ${largest.keys.size} chunks` };
}

function lazyRow(inputs: BudgetInputs, family: LazyFamily, entryClosure: Closure | null, sizes: ReadonlyMap<string, number>, limits: Limits): Row {
  const limit = limits[family.limit];
  const m = lazyMeasure(inputs, family, entryClosure, sizes);
  switch (m.kind) {
    case 'pending':
      return pending(family.name, limit, m.note);
    case 'failed':
      return failed(family.name, limit, m.problem);
    case 'ok':
      return measured(family.name, m.bytes, limit, m.note);
    default: {
      const _never: never = m;
      return _never;
    }
  }
}

function sumRow(name: string, files: readonly DistFile[], pick: (path: string) => boolean, limit: number): Row {
  const picked = files.filter((f) => pick(f.path));
  const bytes = picked.reduce((sum, f) => sum + f.brBytes, 0);
  return measured(name, bytes, limit, `${picked.length} files`);
}

function htmlRow(sizes: ReadonlyMap<string, number>, limits: Limits): Row {
  const name = 'index.html (br)';
  const bytes = sizes.get('index.html');
  return bytes === undefined ? failed(name, limits.htmlBr, 'index.html missing') : measured(name, bytes, limits.htmlBr);
}

// ---------------------------------------------------------------------------------------------------------------
// Asset rows (L5): images, audio, story JSON, en tables, world JSON, per-chapter transfer, first knot, the knot and
// room working sets, and first-load per story, from the story and asset tools' outputs.

/** A file's size, raw and brotli q11. */
export type Sized = { rawBytes: number; brBytes: number };
/** One listed chapter's inputs; null = missing or undecodable (listed in `AssetInputs.problems`). */
export type ChapterInputs = {
  id: ChapterId;
  paid: boolean;
  story: Sized | null;
  meta: (Sized & { value: ChapterMeta }) | null;
  en: Sized | null;
  manifest: (Sized & { value: AssetManifest }) | null;
  /** `story/<ch>/world.json`: null when the chapter has none; `public` is the emitted public world, null if absent. */
  world: { hasSections: boolean; public: Sized | null } | null;
};
export type AssetInputs = {
  /** Every input that is missing or does not decode: the `asset inputs` row FAILs listing them. */
  problems: readonly string[];
  /** story/chapters.json, in play order; `next` decides the story heads (first-load). */
  list: readonly ChapterListEntry[];
  chapters: readonly ChapterInputs[];
  catalog: AssetCatalog | null;
  usage: StoryUsage | null;
  rooms: AssetUsage['rooms'];
  covers: (Sized & { value: CoverManifest }) | null;
  /** client/src/story-gen/catalog.json (the public chapter catalog, fetched at boot). */
  chapterCatalog: Sized | null;
  /** On-disk size of the file each manifest URL names (repo-relative path); absent = no such regular file. */
  fileBytes: ReadonlyMap<string, number>;
  /** `story/shots.json` exists: the shot pass ran (opt-in, STAGING-DSL §14.4), so build/shots.json is required. */
  shotList: boolean;
  /** server/content/build/shots.json decoded; null without a shot list, or when it is missing or undecodable (a problem). */
  shots: ShotUsage | null;
};

function mib(bytes: number): string {
  return `${(bytes / MIB).toFixed(1)} MiB`;
}

function kbText(bytes: number): string {
  return `${(bytes / 1000).toFixed(1)} KB`;
}

/** Every image and clip of every manifest and covers.json, once per id; a later entry that differs is a violation. */
function allEntries(a: AssetInputs): { entries: Map<AssetId, AssetEntry>; conflicts: Map<AssetId, string> } {
  const entries = new Map<AssetId, AssetEntry>();
  const conflicts = new Map<AssetId, string>();
  const sources: Array<readonly [string, Readonly<Record<AssetId, AssetEntry>>]> = [
    ...a.chapters.flatMap((c) => (c.manifest === null ? [] : [[c.id, c.manifest.value.assets] as const])),
    ...(a.covers === null ? [] : [['covers.json', a.covers.value.assets] as const]),
  ];
  for (const [source, assets] of sources) {
    for (const [id, entry] of Object.entries(assets) as Array<[AssetId, AssetEntry]>) {
      const seen = entries.get(id);
      if (seen === undefined) {
        entries.set(id, entry);
      } else if (JSON.stringify(seen) !== JSON.stringify(entry)) {
        conflicts.set(id, `the entry in ${source} differs from an earlier manifest's (a stale manifest?)`);
      }
    }
  }
  return { entries, conflicts };
}

/** A file reference's checks: its file exists in the tier directory its URL names, at the size the manifest says. */
function fileProblems(a: AssetInputs, ref: { url: string; bytes: number }): string[] {
  const rel = urlPath(ref.url);
  const size = rel === null ? undefined : a.fileBytes.get(rel);
  if (rel === null || size === undefined) {
    return [`${rel ?? ref.url} missing`];
  }
  return size === ref.bytes ? [] : [`${rel} is ${size} B on disk, the manifest says ${ref.bytes}`];
}

/** A `prop/<p>` whose catalog entry is a loop (its frames' atlas, shots §2.4 W10). */
function isLoopProp(catalog: AssetCatalog | null, id: AssetId): boolean {
  const p = id.slice('prop/'.length);
  const entry = catalog !== null && Object.hasOwn(catalog.prop, p) ? catalog.prop[p as PropId] : undefined; // own key checked
  return entry !== undefined && 'loop' in entry;
}

/** Shots §4.4 (m10): a bg is a plate (`PLATE`), and a room's bg (a usage room draws it) exactly `DIMS.bg`. */
function plateProblems(a: AssetInputs, id: AssetId, canvas: { w: number; h: number }): string[] {
  const v: string[] = [];
  if (!isPlate(canvas.w, canvas.h)) {
    v.push(`${canvas.w}×${canvas.h}, not a plate (h ${PLATE.h}, w even ${PLATE.minW}-${PLATE.maxW})`);
  }
  const rooms = Object.entries(a.rooms)
    .filter(([, room]) => room.bg === id)
    .map(([key]) => key)
    .sort();
  if (rooms.length > 0 && (canvas.w !== DIMS.bg.w || canvas.h !== DIMS.bg.h)) {
    v.push(`${canvas.w}×${canvas.h}, not exactly ${DIMS.bg.w}×${DIMS.bg.h} (room plate ${rooms.join(', ')})`);
  }
  return v;
}

function imageRow(a: AssetInputs, id: AssetId, e: ImageEntry, conflict: string | undefined, limits: Limits): Row {
  const name = `image ${id}`;
  const kind = imageKind(id);
  if (kind === null) {
    return failed(name, null, 'not an image namespace');
  }
  const v: string[] = [];
  // The sizes hold on the canvas (MEMORY-PLAN §7): a trimmed file is laid out, and sized, as its full image.
  const t = e.trim;
  const canvas = t === undefined ? { w: e.w, h: e.h } : { w: t.canvasW, h: t.canvasH };
  // Shots §4.4 (W10): a loop prop's frames are one atlas, held to MAX_SIDE and its own file limits.
  const loop = kind === 'prop' && isLoopProp(a.catalog, id);
  const limit = loop ? limits.loopAtlas : kind === 'bg' ? plateLimit(limits.image.bg, canvas.w, canvas.h) : limits.image[kind];
  if (canvas.w > MAX_SIDE || canvas.h > MAX_SIDE) {
    v.push(`${canvas.w}×${canvas.h} over ${MAX_SIDE} px`);
  }
  if (kind === 'bg') {
    v.push(...plateProblems(a, id, canvas));
  } else if (!loop) {
    const dims = DIMS[kind];
    if (dims.exact ? canvas.w !== dims.w || canvas.h !== dims.h : canvas.w > dims.w || canvas.h > dims.h) {
      v.push(`${canvas.w}×${canvas.h}, ${dims.exact ? 'not exactly' : 'over'} ${dims.w}×${dims.h} (${kind})`);
    }
  }
  if (t !== undefined && !TRIMMED_NAMESPACES.includes(kind)) {
    v.push(`trim on a ${kind} (only char and prop are trimmed)`);
  }
  // The caps and the knot-set rows count the stored px.
  if (e.decodedBytes !== e.w * e.h * 4) {
    v.push(`decodedBytes ${e.decodedBytes} ≠ w × h × 4`);
  }
  if (e.avif.bytes > limit.avif) {
    v.push(`AVIF ${kbText(e.avif.bytes)} over ${kbText(limit.avif)}`);
  }
  if (e.webp.bytes > limit.webp) {
    v.push(`WebP ${kbText(e.webp.bytes)} over ${kbText(limit.webp)}`);
  }
  v.push(...fileProblems(a, e.avif), ...fileProblems(a, e.webp));
  // MEMORY-PLAN §7, the half tier: its files exist at their size and within the kind's limits, and a LOW record counts
  // no more than its full one (I2), so every gate the full tier passes bounds the LOW count too.
  const h = e.half;
  if (h !== undefined) {
    if (h.avif.bytes > limit.avif) {
      v.push(`half AVIF ${kbText(h.avif.bytes)} over ${kbText(limit.avif)}`);
    }
    if (h.webp.bytes > limit.webp) {
      v.push(`half WebP ${kbText(h.webp.bytes)} over ${kbText(limit.webp)}`);
    }
    v.push(...fileProblems(a, h.avif), ...fileProblems(a, h.webp));
    const low = h.decodedBytes + Math.max(h.avif.bytes, h.webp.bytes);
    const full = e.decodedBytes + Math.max(e.avif.bytes, e.webp.bytes);
    if (low > full) {
      v.push(`half counts ${low} B > the full file's ${full} B (I2: a LOW record must not count more than its full record)`);
    }
  }
  if (conflict !== undefined) {
    v.push(conflict);
  }
  const size = t === undefined ? `${e.w}×${e.h}` : `${e.w}×${e.h} in ${t.canvasW}×${t.canvasH}`;
  const halfNote = h === undefined ? '' : `; half ${h.w}×${h.h}, WebP ${kbText(h.webp.bytes)}`;
  const note = v.length > 0 ? v.join('; ') : `${size}, WebP ${kbText(e.webp.bytes)}${halfNote}`;
  return { name, valueBytes: e.avif.bytes, limitBytes: limit.avif, status: v.length > 0 ? 'FAIL' : 'PASS', note, unit: 'KB' };
}

function audioRow(a: AssetInputs, id: AssetId, e: Extract<AssetEntry, { kind: 'audio' }>, conflict: string | undefined, limits: Limits): Row {
  const name = `audio ${id}`;
  const v: string[] = [];
  const wav = e.codec === 'wav';
  // K23: WAV is the placeholder format only; a real clip ships as AAC/M4A (the real-audio lane).
  const entry = a.catalog === null ? undefined : catalogAudio(a.catalog, id);
  if (wav && (entry === undefined || !('placeholder' in entry))) {
    v.push('WAV is allowed only for a catalog placeholder (K23)');
  }
  let limit: number;
  if (e.role === 'bgm') {
    limit = wav ? limits.bgmWavBytes : limits.bgmM4aBytes;
    if (e.durationMs > limits.bgmMs) {
      v.push(`${e.durationMs} ms over ${limits.bgmMs} ms`);
    }
  } else {
    limit = limits.sfxBytes;
    if (e.durationMs > limits.sfxMs) {
      v.push(`${e.durationMs} ms over ${limits.sfxMs} ms`);
    }
  }
  if (e.file.bytes > limit) {
    v.push(`${e.codec} ${kbText(e.file.bytes)} over ${kbText(limit)}`);
  }
  v.push(...fileProblems(a, e.file));
  if (conflict !== undefined) {
    v.push(conflict);
  }
  const note = v.length > 0 ? v.join('; ') : `${e.codec}, ${e.durationMs} ms`;
  return { name, valueBytes: e.file.bytes, limitBytes: limit, status: v.length > 0 ? 'FAIL' : 'PASS', note, unit: 'KB' };
}

/** Raw and brotli limits on one file; the value shown is the brotli size. */
function sizedRow(name: string, file: Sized | null, rawLimit: number, brLimit: number | null, missing: string): Row {
  if (file === null) {
    return failed(name, brLimit ?? rawLimit, missing);
  }
  if (brLimit === null) {
    return measured(name, file.rawBytes, rawLimit, 'raw');
  }
  const over = file.rawBytes > rawLimit ? `raw ${kbText(file.rawBytes)} over ${kbText(rawLimit)}` : `raw ${kbText(file.rawBytes)}`;
  const status = file.rawBytes > rawLimit || file.brBytes > brLimit ? 'FAIL' : 'PASS';
  return { name, valueBytes: file.brBytes, limitBytes: brLimit, status, note: over, unit: 'KB' };
}

/**
 * What a live image record holds against the caps: its decoded bytes and the encoded file it keeps for a revive
 * (MEMORY-PLAN M2, 4.A), the larger variant, since the client picks AVIF or WebP at run time.
 */
function decoded(e: AssetEntry | undefined): number | null {
  return e?.kind === 'image' ? e.decodedBytes + Math.max(e.avif.bytes, e.webp.bytes) : null;
}

/** The images of `ids` in `manifest`: their decoded bytes and kept file; an id the manifest lacks is reported. */
function decodedOf(manifest: AssetManifest, ids: Iterable<AssetId>, lacking: string[]): Map<AssetId, number> {
  const out = new Map<AssetId, number>();
  for (const id of ids) {
    if (imageKind(id) === null) {
      continue;
    }
    const bytes = decoded(manifest.assets[id]);
    if (bytes === null) {
      lacking.push(id);
    } else {
      out.set(id, bytes);
    }
  }
  return out;
}

/**
 * bound(carried): what a predecessor may leave on stage, one of each slot: the largest bg, the largest CG, per
 * character its largest expression (PP "Budgets", `budget/knot-set`); a carried prop stays as itself.
 */
function carriedBound(carried: ReadonlyMap<AssetId, number>): number {
  const slots = new Map<string, number>();
  for (const [id, bytes] of carried) {
    const parts = id.split('/');
    const slot = parts[0] === 'char' ? `char/${parts[1] ?? ''}` : parts[0] === 'prop' ? id : (parts[0] ?? id);
    slots.set(slot, Math.max(slots.get(slot) ?? 0, bytes));
  }
  return [...slots.values()].reduce((s, b) => s + b, 0);
}

/**
 * Shots rev. 3 (W5): a chapter is legacy, on today's knot preload and its `knot-set` rows, until build/shots.json says
 * it names no sprite (`sprites: false`). Without a shot list, or for a chapter build/shots.json lacks, it is legacy: the
 * safe side keeps the rows.
 */
function isLegacy(a: AssetInputs, ch: ChapterId): boolean {
  const cs = a.shots !== null && Object.hasOwn(a.shots.chapters, ch) ? a.shots.chapters[ch] : undefined;
  return cs === undefined || cs.sprites;
}

function knotRows(a: AssetInputs, limits: Limits): Row[] {
  const rows: Row[] = [];
  if (a.usage === null) {
    return rows;
  }
  // A restaged chapter's images are gated by its step windows (shots §3.4), not by the knot that names them.
  for (const c of a.chapters.filter((ch) => isLegacy(a, ch.id))) {
    const knots = a.usage.chapters[c.id]?.knots;
    if (c.manifest === null || knots === undefined) {
      continue; // a missing manifest or usage chapter is an `asset inputs` problem
    }
    for (const [knot, k] of Object.entries(knots).sort(([x], [y]) => (x < y ? -1 : 1))) {
      const name = `knot-set ${c.id}/${knot}`;
      const lacking: string[] = [];
      const own = new Set<AssetId>([...k.assets, ...k.next.flatMap((n) => knots[n]?.assets ?? [])]);
      const ownBytes = [...decodedOf(c.manifest.value, own, lacking).values()].reduce((s, b) => s + b, 0);
      const carriedBytes = carriedBound(decodedOf(c.manifest.value, k.carried, lacking));
      const total = ownBytes + carriedBytes;
      const note = `own ${mib(ownBytes)} + carried ${mib(carriedBytes)}`;
      rows.push(
        lacking.length > 0
          ? failed(name, limits.knotSet, `${note}; not in ${c.id}'s manifest: ${lacking.join(', ')}`, 'MiB')
          : measured(name, total, limits.knotSet, note, 'MiB'),
      );
    }
  }
  return rows;
}

/**
 * Per-player §6.5 (Reconcile P2, shots I-3): the images a room's or a neighbour's shot holds, `img(n) = bg(n) +
 * sheet(n)`: the plate, and its sheet when the manifest lists one (as `shotImages`, `client/src/story/shots.ts`, which a
 * main module may not import).
 */
export function imgIds(manifest: AssetManifest, bg: AssetId): AssetId[] {
  const sheet = `sheet/${bg.slice('bg/'.length)}` as AssetId; // a bg id's shot, in the sheet namespace
  return Object.hasOwn(manifest.assets, sheet) ? [bg, sheet] : [bg];
}

/**
 * R's neighbour rooms in exit order, each with its usage; else the first key usage.json lacks, which only a hand-built
 * input can name (the decoder refuses one): its row FAILs rather than pass smaller.
 */
function neighbourRoomsOf(rooms: AssetUsage['rooms'], room: RoomUsage): Result<Array<readonly [string, RoomUsage]>, string> {
  const out: Array<readonly [string, RoomUsage]> = [];
  for (const k of room.neighbourRooms) {
    const n = Object.hasOwn(rooms, k) ? rooms[k] : undefined;
    if (n === undefined) {
      return { ok: false, error: k };
    }
    out.push([k, n]);
  }
  return { ok: true, value: out };
}

/** One neighbour room of R for the preload note: its key, the room keys its own exits lead to, its images img(n). */
type PreloadNeighbour = { key: string; to: readonly string[]; ids: readonly AssetId[] };

/**
 * Engine plan §6.3 "Preload (m2)": how many of R's neighbour rooms the registry admits as preloads once R's own
 * records are in (`roomShown` asks for R's bg and images, then each neighbour's bg). Each neighbour's img(n) is admitted
 * first-fit while used + need <= `cap` (the registry refuses a preload over the steady cap, never evicts for one, and
 * goes on), an id already in the set at no byte (a live or queued id joins). The order is the worst the runtime meets:
 * plain exit order (a first entry), or, arrived from t, t and the neighbours R shares with t first (the move keeps R's
 * neighbours, so they are live at arrival), then the rest in exit order. `onTap` lists, in exit order, the rooms the
 * first order reaching the least count refuses. Characters on stage and a keep set wider than that are not modelled.
 */
function neighbourPreloads(own: ReadonlySet<AssetId>, near: readonly PreloadNeighbour[], bytes: ReadonlyMap<AssetId, number>, cap: number): { k: number; n: number; onTap: string[] } {
  const refusedIn = (order: readonly PreloadNeighbour[]): ReadonlySet<string> => {
    const live = new Set(own);
    let used = [...live].reduce((s, id) => s + (bytes.get(id) ?? 0), 0);
    const refused = new Set<string>();
    for (const n of order) {
      const need = [...new Set(n.ids)].filter((id) => !live.has(id)).reduce((s, id) => s + (bytes.get(id) ?? 0), 0);
      if (used + need <= cap) {
        n.ids.forEach((id) => live.add(id));
        used += need;
      } else {
        refused.add(n.key);
      }
    }
    return refused;
  };
  const arrivedFrom = (t: PreloadNeighbour): PreloadNeighbour[] => {
    const first = [t, ...near.filter((n) => n !== t && t.to.includes(n.key))];
    return [...first, ...near.filter((n) => !first.includes(n))];
  };
  let worst = refusedIn(near);
  for (const t of near) {
    const refused = refusedIn(arrivedFrom(t));
    if (refused.size > worst.size) {
      worst = refused;
    }
  }
  return { k: near.length - worst.size, n: near.length, onTap: near.filter((n) => worst.has(n.key)).map((n) => n.key) };
}

/** `; preloads <k> of <n> neighbours`, and the rooms that load on tap by their last key segment. */
function preloadNote(p: { k: number; n: number; onTap: readonly string[] }): string {
  const onTap = p.onTap.map((key) => key.slice(key.lastIndexOf('/') + 1));
  return `; preloads ${p.k} of ${p.n} neighbours${onTap.length > 0 ? ` (on tap: ${onTap.join(', ')})` : ''}`;
}

/**
 * PUZZLES-PLAN `budget/room-set`, engine plan §6.3 "Gates" (O5): per room R, img(R) + props(R) + max(the transition
 * pair, the largest close-up), the pair being the largest img(n) + props(n) over R's neighbour rooms n: a crossfade has
 * both rooms' sets on stage (`syncProps` fades both). Every image term goes through `imgIds` (reconcile r1); a close-up
 * is a CG, never a key of it. An id R and a neighbour share is counted in both terms: an upper bound. A summed row
 * notes how many neighbours preload (`neighbourPreloads`): a report, never a FAIL (decision table O5).
 */
/** A room's label bytes (usage.json's `labels`, per-player §6.5): generated textures, never manifest assets. */
function labelBytes(room: RoomUsage): number {
  return (room.labels ?? []).reduce((s, b) => s + b, 0);
}

function roomRows(a: AssetInputs, limits: Limits): Row[] {
  const rows: Row[] = [];
  for (const [key, room] of Object.entries(a.rooms).sort(([x], [y]) => (x < y ? -1 : 1))) {
    const name = `room-set ${key}`;
    const ch = key.slice(0, key.indexOf('/'));
    const manifest = a.chapters.find((c) => c.id === ch)?.manifest ?? null;
    if (manifest === null) {
      rows.push(failed(name, limits.roomSet, `no manifest for ${ch}`, 'MiB'));
      continue;
    }
    const near = neighbourRoomsOf(a.rooms, room);
    if (!near.ok) {
      rows.push(failed(name, limits.roomSet, `neighbour room ${near.error} not in usage.json`, 'MiB'));
      continue;
    }
    const neighbourRooms = near.value.map(([, n]) => n);
    const lacking: string[] = [];
    const sum = (ids: readonly AssetId[]): number => [...decodedOf(manifest.value, ids, lacking).values()].reduce((s, b) => s + b, 0);
    const max = (ids: readonly AssetId[]): number => Math.max(0, ...decodedOf(manifest.value, ids, lacking).values());
    const img = (bg: AssetId): AssetId[] => imgIds(manifest.value, bg);
    // A label is a generated texture, never a file: its bytes are charged here and never looked up in the manifest
    // (an id pushed into `own` would fail the row). The room's own labels are on stage with its bg; a neighbour's
    // ride with the neighbour's set inside the transition pair.
    let pair = 0;
    let pairLabels = 0;
    for (const n of neighbourRooms) {
      const bytes = sum(img(n.bg)) + sum(n.props);
      const labels = labelBytes(n);
      if (bytes + labels > pair) {
        pair = bytes + labels;
        pairLabels = labels;
      }
    }
    const ownLabels = labelBytes(room);
    const closeups = max(room.closeups);
    const total = sum(img(room.bg)) + sum(room.props) + ownLabels + Math.max(pair, closeups);
    const labelsInRow = ownLabels + (pair >= closeups ? pairLabels : 0);
    const sheets = [room.bg, ...neighbourRooms.map((n) => n.bg)].some((bg) => img(bg).length > 1);
    const note = `bg + ${room.props.length} props + max(neighbour bg + props, close-up)${sheets ? ' (+ sheets)' : ''}${labelsInRow > 0 ? ` + labels ${mib2(labelsInRow)} MiB` : ''}`;
    if (lacking.length > 0) {
      rows.push(failed(name, limits.roomSet, `not in ${ch}'s manifest: ${lacking.join(', ')}`, 'MiB'));
      continue;
    }
    const own = new Set([...img(room.bg), ...room.props]);
    const preloadNeighbours = near.value.map(([k, n]) => ({ key: k, to: n.neighbourRooms, ids: img(n.bg) }));
    const bytes = decodedOf(manifest.value, [...own, ...preloadNeighbours.flatMap((n) => n.ids)], []); // every id summed above
    const preloads = neighbourPreloads(own, preloadNeighbours, bytes, STEADY_CAP_BYTES);
    rows.push(measured(name, total, limits.roomSet, `${note}${preloadNote(preloads)}`, 'MiB'));
  }
  const sectioned = a.chapters.filter((c) => c.world?.hasSections === true);
  for (const c of sectioned.filter((ch) => !Object.keys(a.rooms).some((key) => key.startsWith(`${ch.id}/`)))) {
    rows.push(failed(`room-set ${c.id}`, limits.roomSet, `story/${c.id}/world.json has sections and usage.json has no rooms for ${c.id}`, 'MiB'));
  }
  if (sectioned.length === 0 && Object.keys(a.rooms).length === 0) {
    rows.push(pending('room-set', limits.roomSet, 'no world with sections', 'MiB'));
  }
  return rows;
}

function worldRows(a: AssetInputs, limits: Limits): Row[] {
  const worlds = a.chapters.filter((c) => c.world !== null);
  if (worlds.length === 0) {
    return [pending('world json', limits.worldBr, 'no story/<ch>/world.json')];
  }
  // The public world the client downloads (PUZZLES-PLAN "Build outputs"), not the source with its solutions.
  return worlds.map((c) => sizedRow(`world json ${c.id}`, c.world?.public ?? null, limits.worldRaw, limits.worldBr, 'public world output missing'));
}

/** The AVIF bytes of a chapter's first knot images, or why they cannot be summed. */
function firstKnotAvif(c: ChapterInputs): { ok: true; bytes: number } | { ok: false; problem: string } {
  if (c.meta === null || c.manifest === null) {
    return { ok: false, problem: `${c.meta === null ? 'meta' : 'manifest'} missing` };
  }
  const ids = c.meta.value.knots[c.meta.value.firstKnot]?.assets ?? [];
  let bytes = 0;
  const lacking: string[] = [];
  for (const id of ids.filter((x) => imageKind(x) !== null)) {
    const e = c.manifest.value.assets[id];
    if (e?.kind === 'image') {
      bytes += e.avif.bytes;
    } else {
      lacking.push(id);
    }
  }
  return lacking.length > 0 ? { ok: false, problem: `not in the manifest: ${lacking.join(', ')}` } : { ok: true, bytes };
}

function transferRow(c: ChapterInputs, limits: Limits): Row {
  const name = `transfer ${c.id}`;
  if (c.manifest === null) {
    return failed(name, limits.transfer, 'manifest missing');
  }
  const entries = Object.values(c.manifest.value.assets);
  const bytes = entries.reduce((s, e) => s + (e.kind === 'image' ? e.avif.bytes : e.file.bytes), 0);
  return measured(name, bytes, limits.transfer, `${entries.length} assets (images as AVIF)`);
}

/**
 * MEMORY-PLAN §7, §12: what a LOW phone on the half tier downloads for the chapter, each image's half where it has
 * one, else its full file (a gated image, a char off the canonical canvas); one row per chapter, paid ones included.
 */
function transferHalfRow(c: ChapterInputs, limits: Limits): Row {
  const name = `transfer ${c.id} (half)`;
  if (c.manifest === null) {
    return failed(name, limits.transfer, 'manifest missing');
  }
  const entries = Object.values(c.manifest.value.assets);
  const halves = entries.filter((e) => e.kind === 'image' && e.half !== undefined).length;
  const bytes = entries.reduce((s, e) => s + (e.kind === 'image' ? (e.half ?? e).avif.bytes : e.file.bytes), 0);
  return measured(name, bytes, limits.transfer, `${entries.length} assets, ${halves} on their half (images as AVIF)`);
}

/**
 * First-load to the first line, per story (STORIES-PLAN "Budgets and validation"): the head of every chain (a free
 * chapter that no `next` names). The JS is entry + engine closures; PENDING while the engine source is absent. The
 * chapter's files are those `loadFree` awaits (`client/src/story/chapters.ts`): story, meta, manifest, the public world
 * when the chapter has one, and the en table (RULINGS 172).
 */
function firstLoadRows(dist: BudgetInputs, a: AssetInputs, limits: Limits): Row[] {
  const sizes = new Map(dist.files.map((f) => [f.path, f.brBytes]));
  const entry = findEntry(dist.manifest);
  const entryClosure = entry.ok && dist.manifest !== null ? closure(dist.manifest, entry.key, 'static') : null;
  const js = firstLineJs(dist, entry, entryClosure, sizes);
  const css = dist.files.filter((f) => f.path.endsWith('.css')).reduce((s, f) => s + f.brBytes, 0);
  const html = sizes.get('index.html');
  const named = new Set(a.list.flatMap((c) => (c.next === null ? [] : [c.next])));
  const heads = a.list.filter((c) => !c.paid && !named.has(c.id));
  // The 3 largest covers bound the 3 eager Home cards whatever their order (STORIES-PLAN Y15).
  const coverAvifs = Object.values(a.covers?.value.assets ?? {})
    .map((e) => e.avif.bytes)
    .sort((x, y) => y - x)
    .slice(0, 3)
    .reduce((s, b) => s + b, 0);
  return heads.map((head) => {
    const name = `first-load ${head.id}`;
    const c = a.chapters.find((x) => x.id === head.id);
    // A legacy chapter's first line awaits its first knot's images (today's runtime); a shot chapter's, its first
    // step's files at the half tier (shots §5.11, D6).
    const cs = c === undefined || isLegacy(a, c.id) || a.shots === null ? undefined : a.shots.chapters[c.id];
    const first = c === undefined ? null : cs === undefined ? firstKnotAvif(c) : firstStepHalf(c, cs);
    const label = cs === undefined ? 'first knot images' : 'first step images (half)';
    // RULINGS 172 (Q1): the first line also awaits the public world (a chapter with a world source) and the en table,
    // which `loadFree` fetches for an en-UI player (`withEn`); the row counts that case, both files.
    const world = c !== undefined && c.world !== null;
    const parts: ReadonlyArray<readonly [string, number | null]> = [
      [js.ok ? 'JS' : `JS (${js.problem})`, js.ok ? js.bytes : null],
      ['index.html', html ?? null],
      ['story-gen/catalog.json', a.chapterCatalog?.brBytes ?? null],
      ['covers.json', a.covers?.brBytes ?? null],
      [`${head.id} story`, c?.story?.brBytes ?? null],
      [`${head.id} meta`, c?.meta?.brBytes ?? null],
      [`${head.id} manifest`, c?.manifest?.brBytes ?? null],
      ...(world ? [[`${head.id} world`, c?.world?.public?.brBytes ?? null] as const] : []),
      [`${head.id} en`, c?.en?.brBytes ?? null],
      [first?.ok === false ? `${label} (${first.problem})` : label, first?.ok === true ? first.bytes : null],
    ];
    const missing = parts.filter(([, bytes]) => bytes === null).map(([part]) => part);
    if (missing.length > 0) {
      return failed(name, limits.firstLoad, `cannot sum: ${missing.join(', ')} missing`);
    }
    const bytes = parts.reduce((s, [, b]) => s + (b ?? 0), 0) + css + TWA_BYTES + coverAvifs;
    const note = `JS + CSS + html + TWA + catalog + covers + chapter + ${world ? 'world + ' : ''}en + ${cs === undefined ? 'first knot' : 'first step (half)'}`;
    return partialRow(name, bytes, limits.firstLoad, js.ok && js.partial, note);
  });
}

// ---------------------------------------------------------------------------------------------------------------
// The step model's rows (shots §3.4, §5.9, §5.11; SH3b), from build/shots.json's windows and entry alternatives.

/** Per-player §6.5: the label layer of a room in effect, 4 × 512 × 256 × 4 B (shots §3.4 "Window bytes"). */
export const LABELS_BOUND = 4 * 512 * 256 * 4;
/** The shot lint code a failing `step-window` row reports (STAGING-DSL §14.3); a renamed code fails `check`. */
const STEP_WINDOW_CODE: ShotLintCode = 'budget/step-window';
/** Why the step rows are PENDING: the shot pass, and so build/shots.json, is opt-in (STAGING-DSL §14.4). */
const NO_SHOT_LIST = `no ${SHOTS_FILE} (the shot pass is opt-in)`;
/** Shots §5.9's authoring levers 1 and 2, printed with a failing step, in order. */
const STEP_WINDOW_LEVERS =
  'levers: 1. hold less at the step before the cut (dismiss a CG one line earlier, or reach the close-up from a non-room shot); 2. draw the larger shot on a 1080 plate';
/** How many failing windows a row names before it counts the rest. */
const NAMED_FAILURES = 5;

/** One window's terms (shots §3.4 "The gate step-window"), in bytes, and the ids it lists that are no image of the manifest. */
type WindowSum = { key: string; cur: number; certain: number; possible: number; labels: number; total: number; lacking: ReadonlySet<AssetId> };

/**
 * `cur` at full, + the certain files due at the next step (`certainDist` 1) at full, + the other openers at their kept
 * bytes, each file counted once; + one label bound when a room is in effect and one per usage room whose plate is
 * certain at the next step and not in effect (build/shots.json's `labels` is the window's own room only). An id that
 * is not an image of `manifest` is listed in the window's own `lacking`.
 */
function windowSum(key: string, w: WindowRefs, manifest: AssetManifest, roomsByBg: ReadonlyMap<AssetId, number>): WindowSum {
  const lacking = new Set<AssetId>();
  const sum = (ids: ReadonlySet<AssetId>, bytes: (e: ImageEntry) => number): number => {
    let total = 0;
    for (const id of ids) {
      const e = manifest.assets[id];
      if (e?.kind === 'image') {
        total += bytes(e);
      } else {
        lacking.add(id);
      }
    }
    return total;
  };
  const cur = new Set(w.cur);
  const certain = new Set(w.certainDist === 1 ? w.certain.filter((id) => !cur.has(id)) : []);
  const possible = new Set(w.possible.filter((id) => !cur.has(id) && !certain.has(id)));
  const rooms = [...certain].reduce((n, id) => n + (roomsByBg.get(id) ?? 0), 0);
  const t = {
    cur: sum(cur, (e) => e.decodedBytes + Math.max(e.avif.bytes, e.webp.bytes)),
    certain: sum(certain, (e) => e.decodedBytes + Math.max(e.avif.bytes, e.webp.bytes)),
    possible: sum(possible, (e) => Math.max(e.avif.bytes, e.webp.bytes)),
    labels: ((w.labels ? 1 : 0) + rooms) * LABELS_BOUND,
  };
  return { key, ...t, total: t.cur + t.certain + t.possible + t.labels, lacking };
}

/** MiB to two decimals, the unit the window terms print in. */
function mib2(bytes: number): string {
  return (bytes / MIB).toFixed(2);
}

/**
 * The largest window of `keys`; a FAIL names the code, the failing windows worst first, and the levers. A window that
 * lists a file the manifest lacks cannot be summed: the FAIL prints the largest such window's terms (SH3b review M2:
 * the window that names the file, not the chapter's largest) and every lacking id.
 */
function stepWindowRow(name: string, ch: ChapterId, keys: readonly string[], cs: ChapterShots, manifest: AssetManifest, roomsByBg: ReadonlyMap<AssetId, number>, limit: number): Row {
  const sums = keys
    .flatMap((k) => {
      const w = cs.look[k as keyof ChapterShots['look']]; // a key of this very record
      return w === undefined ? [] : [windowSum(k, w, manifest, roomsByBg)];
    })
    .sort((x, y) => y.total - x.total || (x.key < y.key ? -1 : 1));
  const worst = sums[0];
  if (worst === undefined) {
    return failed(name, limit, `${STEP_WINDOW_CODE}: no story window in ${SHOT_USAGE_FILE}`, 'MiB');
  }
  const termsOf = (s: WindowSum): string =>
    `${s.key}: cur ${mib2(s.cur)} + certain ${mib2(s.certain)} (at 1) + possible ${mib2(s.possible)} + labels ${mib2(s.labels)} MiB`;
  const lacks = sums.find((s) => s.lacking.size > 0);
  if (lacks !== undefined) {
    const lacking = new Set(sums.flatMap((s) => [...s.lacking]));
    return failed(name, limit, `${STEP_WINDOW_CODE}: ${termsOf(lacks)}; not in ${ch}'s manifest: ${[...lacking].sort().join(', ')}`, 'MiB');
  }
  const terms = termsOf(worst);
  if (worst.total <= limit) {
    return measured(name, worst.total, limit, terms, 'MiB');
  }
  const over = sums.filter((s) => s.total > limit);
  const named = over.slice(0, NAMED_FAILURES).map((s) => `${s.key} ${mib2(s.total)}`);
  const more = over.length > NAMED_FAILURES ? ` and ${over.length - NAMED_FAILURES} more` : '';
  return measured(name, worst.total, limit, `${STEP_WINDOW_CODE}: ${terms}; failing: ${named.join(', ')} MiB${more}; ${STEP_WINDOW_LEVERS}`, 'MiB');
}

/**
 * Shots §3.4 `budget/step-window`: per chapter of build/shots.json, the largest story window (`step-window <ch>`) and
 * each room window of its explore sections (`step-window <ch>/r:<room>`), against the registry's steady cap. PENDING
 * without a shot list; a listed chapter that build/shots.json lacks, or a build/shots.json that is missing or does not
 * decode, is an `asset inputs` problem.
 */
function stepWindowRows(a: AssetInputs, limits: Limits): Row[] {
  if (!a.shotList) {
    return [pending('step-window', limits.stepWindow, NO_SHOT_LIST, 'MiB')];
  }
  const shots = a.shots;
  if (shots === null) {
    return [];
  }
  const rows: Row[] = [];
  for (const c of a.chapters) {
    const cs = Object.hasOwn(shots.chapters, c.id) ? shots.chapters[c.id] : undefined;
    if (cs === undefined) {
      continue;
    }
    const name = `step-window ${c.id}`;
    if (c.manifest === null) {
      rows.push(failed(name, limits.stepWindow, `${STEP_WINDOW_CODE}: manifest missing`, 'MiB'));
      continue;
    }
    const roomsByBg = new Map<AssetId, number>();
    for (const [key, room] of Object.entries(a.rooms)) {
      if (key.startsWith(`${c.id}/`)) {
        roomsByBg.set(room.bg, (roomsByBg.get(room.bg) ?? 0) + 1);
      }
    }
    const keys = Object.keys(cs.look).sort();
    const story = keys.filter((k) => !k.startsWith('r:'));
    rows.push(stepWindowRow(name, c.id, story, cs, c.manifest.value, roomsByBg, limits.stepWindow));
    for (const k of keys.filter((x) => x.startsWith('r:'))) {
      rows.push(stepWindowRow(`${name}/${k}`, c.id, [k], cs, c.manifest.value, roomsByBg, limits.stepWindow));
    }
  }
  return rows;
}

/**
 * Shots §5.11, the TTFL terms the `entry step images` limit is derived from (ms; the e2e link's B per ms): the budget
 * (perf.spec.ts:34), the measured fresh-start TTFL, the TWA fixture outside the throttle, the first-line JS growth to
 * its row limit, a resume's extra sequential request, the half-tier entry's decode and upload. What is left, at the
 * link's rate, is the entry's bytes; the limit floors it to 1,000 B (a test holds LIMITS.entryStepImages to it).
 */
export const ENTRY_STEP_TTFL = {
  budgetMs: 6_000,
  ttflMs: 4_059,
  twaMs: 231,
  firstLineGrowthMs: 61,
  resumeRttMs: 150,
  decodeMs: 100,
  linkBytesPerMs: 200,
} as const;
/** The shot lint code a failing `entry step images` row reports (STAGING-DSL §14.3). */
const ENTRY_STEP_CODE: ShotLintCode = 'budget/entry-step';
/** Shots §5.11's levers for a failing entry; none removes a face state, a close-up or a framing. */
const ENTRY_STEP_LEVERS = "levers: shot.json q for that step's shots (both tiers); the chapter's own files";

/** 1234567 -> '1,234,567'. */
function grouped(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** The derivation every `entry step images` row prints (shots §5.11). */
function entryStepDerivation(): string {
  const t = ENTRY_STEP_TTFL;
  const bytes = (t.budgetMs - t.ttflMs - t.twaMs - t.firstLineGrowthMs - t.resumeRttMs - t.decodeMs) * t.linkBytesPerMs;
  const terms = [t.budgetMs, t.ttflMs, t.twaMs, t.firstLineGrowthMs, t.resumeRttMs, t.decodeMs].map(grouped).join(' - ');
  return `limit = (${terms}) ms x ${t.linkBytesPerMs} B/ms = ${grouped(bytes)}, floored to ${grouped(Math.floor(bytes / 1_000) * 1_000)}`;
}

/**
 * Shots §5.11 `budget/entry-step`, per chapter of build/shots.json: the largest entry alternative of any window (a
 * fresh start, a resume at any step or room) at the half-tier AVIF bytes (a file with no half: its own), plus the
 * chapter files the first line awaits (story, meta, manifest, the public world when the chapter has one, en; br,
 * `client/src/story/chapters.ts:210-216`). PENDING without a shot list, as the step-window rows.
 */
function entryStepRows(a: AssetInputs, limits: Limits): Row[] {
  if (!a.shotList) {
    return [pending('entry step images', limits.entryStepImages, NO_SHOT_LIST)];
  }
  const shots = a.shots;
  if (shots === null) {
    return [];
  }
  const limit = limits.entryStepImages;
  const rows: Row[] = [];
  for (const c of a.chapters) {
    const cs = Object.hasOwn(shots.chapters, c.id) ? shots.chapters[c.id] : undefined;
    if (cs === undefined) {
      continue;
    }
    const name = `entry step images ${c.id}`;
    const files: ReadonlyArray<readonly [string, number | null]> = [
      ['story', c.story?.brBytes ?? null],
      ['meta', c.meta?.brBytes ?? null],
      ['manifest', c.manifest?.brBytes ?? null],
      ...(c.world === null ? [] : [['world', c.world.public?.brBytes ?? null] as const]),
      ['en', c.en?.brBytes ?? null],
    ];
    const missing = files.filter(([, b]) => b === null).map(([part]) => part);
    if (c.manifest === null || missing.length > 0) {
      rows.push(failed(name, limit, `${ENTRY_STEP_CODE}: cannot sum: ${missing.join(', ')} missing`));
      continue;
    }
    const assets = c.manifest.value.assets;
    const lacking = new Set<AssetId>();
    let worst: { key: string; bytes: number } | null = null;
    for (const [key, alts] of Object.entries(cs.entry).sort(([x], [y]) => (x < y ? -1 : 1))) {
      for (const alt of alts) {
        let bytes = 0;
        for (const id of new Set(alt)) {
          const e = assets[id];
          if (e?.kind === 'image') {
            bytes += (e.half ?? e).avif.bytes;
          } else {
            lacking.add(id);
          }
        }
        if (worst === null || bytes > worst.bytes) {
          worst = { key, bytes };
        }
      }
    }
    if (worst === null) {
      rows.push(failed(name, limit, `${ENTRY_STEP_CODE}: no entry alternative in ${SHOT_USAGE_FILE}`));
      continue;
    }
    const chapterBytes = files.reduce((s, [, b]) => s + (b ?? 0), 0);
    const parts = files.map(([part, b]) => `${part} ${((b ?? 0) / 1000).toFixed(1)}`).join(', ');
    const terms = `${worst.key}: images ${kbText(worst.bytes)} (half) + chapter files ${kbText(chapterBytes)} (${parts}); ${entryStepDerivation()}`;
    if (lacking.size > 0) {
      rows.push(failed(name, limit, `${ENTRY_STEP_CODE}: ${terms}; not in ${c.id}'s manifest: ${[...lacking].sort().join(', ')}`));
      continue;
    }
    const total = worst.bytes + chapterBytes;
    rows.push(measured(name, total, limit, total <= limit ? terms : `${ENTRY_STEP_CODE}: ${terms}; ${ENTRY_STEP_LEVERS}`));
  }
  return rows;
}

/**
 * Shots §5.11 (D6): what a shot chapter's first line awaits of its images, the first step's files at the half tier:
 * those of the window `k:<first knot>` in effect, certain at the next step, or possible, talk files aside (motion,
 * never awaited).
 */
function firstStepHalf(c: ChapterInputs, cs: ChapterShots): { ok: true; bytes: number } | { ok: false; problem: string } {
  if (c.meta === null || c.manifest === null) {
    return { ok: false, problem: `${c.meta === null ? 'meta' : 'manifest'} missing` };
  }
  const key = `k:${c.meta.value.firstKnot}`;
  const w = cs.look[key as keyof ChapterShots['look']]; // a knot's window key; absent when the shot pass has none
  if (w === undefined) {
    return { ok: false, problem: `no window ${key}` };
  }
  const ids = new Set([...w.cur, ...(w.certainDist === 1 ? w.certain : []), ...w.possible].filter((id) => imageKind(id) !== 'talk'));
  let bytes = 0;
  const lacking: AssetId[] = [];
  for (const id of ids) {
    const e = c.manifest.value.assets[id];
    if (e?.kind === 'image') {
      bytes += (e.half ?? e).avif.bytes;
    } else {
      lacking.push(id);
    }
  }
  return lacking.length > 0 ? { ok: false, problem: `not in the manifest: ${lacking.sort().join(', ')}` } : { ok: true, bytes };
}

/** The asset rows; `dist` feeds the first-load rows' JS, CSS and html. */
export function evaluateAssets(dist: BudgetInputs, a: AssetInputs, limits: Limits): Row[] {
  const rows: Row[] = [];
  rows.push(
    a.problems.length === 0
      ? { name: 'asset inputs', valueBytes: null, limitBytes: null, status: 'PASS', note: `${a.chapters.length} chapters`, unit: 'KB' }
      : failed('asset inputs', null, a.problems.join('; ')),
  );
  for (const c of a.chapters) {
    rows.push(sizedRow(`story json ${c.id}`, c.story, limits.storyRaw, limits.storyBr, 'story missing'));
    rows.push(sizedRow(`en table ${c.id}`, c.en, limits.enRaw, null, 'en table missing'));
    rows.push(transferRow(c, limits), transferHalfRow(c, limits));
    const knot = firstKnotAvif(c);
    rows.push(
      knot.ok
        ? measured(`first knot images ${c.id}`, knot.bytes, limits.firstKnotImages, 'AVIF')
        : failed(`first knot images ${c.id}`, limits.firstKnotImages, knot.problem),
    );
  }
  rows.push(...worldRows(a, limits));
  const { entries, conflicts } = allEntries(a);
  for (const [id, e] of [...entries].sort(([x], [y]) => (x < y ? -1 : 1))) {
    rows.push(e.kind === 'image' ? imageRow(a, id, e, conflicts.get(id), limits) : audioRow(a, id, e, conflicts.get(id), limits));
  }
  rows.push(...knotRows(a, limits), ...roomRows(a, limits), ...firstLoadRows(dist, a, limits), ...stepWindowRows(a, limits), ...entryStepRows(a, limits));
  return rows;
}

function kb(bytes: number | null): string {
  return bytes === null ? '—' : `${(bytes / 1000).toFixed(1)} KB`;
}

function amount(bytes: number | null, unit: Row['unit']): string {
  return unit === 'MiB' && bytes !== null ? mib(bytes) : kb(bytes);
}

/** One `name | value | limit | STATUS` line per row (the note after it), then the tally line. */
export function formatRows(rows: Row[]): string {
  const lines = rows.map((r) => {
    const line = `${r.name} | ${amount(r.valueBytes, r.unit)} | ${amount(r.limitBytes, r.unit)} | ${r.status}`;
    return r.note === '' ? line : `${line} | ${r.note}`;
  });
  const count = (s: Status): number => rows.filter((r) => r.status === s).length;
  lines.push(`budget: ${rows.length} rows, ${count('PASS')} PASS, ${count('FAIL')} FAIL, ${count('PENDING')} PENDING`);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------
// CLI: node scripts/budget.ts [--dist <dir>] [--root <repo>]   (cwd = client/; exit 1 iff a row FAILs or dist is
// missing). --root (default: the repository this script is in) is where every non-dist input is read.

/** rolldown writes the files of one build in any order; only a manifest older than this is another build's. */
const STALE_MS = 2_000;

/** Every regular file under `root`, dot-directories included, symlinks not followed; '/' separators. */
export function walkFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string, rel: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const relPath = rel === '' ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        visit(path.join(dir, entry.name), relPath);
      } else if (entry.isFile()) {
        out.push(relPath);
      }
    }
  };
  visit(root, '');
  return out.sort();
}

function brotliBytes(data: Buffer): number {
  return brotliCompressSync(data, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: data.length },
  }).length;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function stringArray(v: unknown, what: string): string[] | undefined {
  if (v === undefined) {
    return undefined;
  }
  if (!Array.isArray(v) || !v.every((s) => typeof s === 'string')) {
    throw new Error(`${what} is not a string array`);
  }
  return v;
}

function optional<T>(v: unknown, kind: 'string' | 'boolean', what: string): T | undefined {
  if (v === undefined) {
    return undefined;
  }
  if (typeof v !== kind) {
    throw new Error(`${what} is not a ${kind}`);
  }
  return v as T; // checked by typeof against `kind` on the line above
}

/** dist/.vite/manifest.json -> chunks; throws on a shape this script does not understand. */
export function parseManifest(json: unknown): Record<string, ManifestChunk> {
  if (!isRecord(json)) {
    throw new Error('manifest is not an object');
  }
  const out: Record<string, ManifestChunk> = {};
  for (const [key, raw] of Object.entries(json)) {
    if (!isRecord(raw) || typeof raw.file !== 'string') {
      throw new Error(`manifest entry ${key} has no file`);
    }
    out[key] = {
      file: raw.file,
      src: optional<string>(raw.src, 'string', `${key}.src`),
      isEntry: optional<boolean>(raw.isEntry, 'boolean', `${key}.isEntry`),
      isDynamicEntry: optional<boolean>(raw.isDynamicEntry, 'boolean', `${key}.isDynamicEntry`),
      imports: stringArray(raw.imports, `${key}.imports`),
      dynamicImports: stringArray(raw.dynamicImports, `${key}.dynamicImports`),
      css: stringArray(raw.css, `${key}.css`),
    };
  }
  return out;
}

/** Reads a built dist into evaluate()'s inputs; `problems` explains a manifest that could not be used. */
export function readInputs(distDir: string, clientRoot: string): { inputs: BudgetInputs; problems: string[] } {
  const problems: string[] = [];
  const facades = new Set<string>();
  const files = walkFiles(distDir).map((rel): DistFile => {
    const data = readFileSync(path.join(distDir, rel));
    if (JS.test(rel) && isReexportFacade(data.toString('utf8'))) {
      facades.add(rel);
    }
    return { path: rel, rawBytes: data.length, brBytes: brotliBytes(data) };
  });
  const manifestPath = path.join(distDir, '.vite', 'manifest.json');
  const htmlPath = path.join(distDir, 'index.html');
  let manifest: Record<string, ManifestChunk> | null = null;
  if (existsSync(manifestPath)) {
    try {
      manifest = parseManifest(JSON.parse(readFileSync(manifestPath, 'utf8')));
    } catch (e) {
      problems.push(`dist/.vite/manifest.json unreadable: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const indexHtml = existsSync(htmlPath) ? readFileSync(htmlPath, 'utf8') : null;
  const manifestStale =
    manifest !== null && indexHtml !== null && statSync(manifestPath).mtimeMs < statSync(htmlPath).mtimeMs - STALE_MS;
  const sourceExists = (src: string): boolean => existsSync(path.join(clientRoot, ...src.split('/')));
  const engineSourceExists = sourceExists(ENGINE_SRC);
  const yieldsSourceExists = sourceExists(YIELDS_SRC);
  const metaSourceExists = sourceExists(META_SRC);
  const gameSourceExists = sourceExists(GAME_SRC);
  const sceneSourceExists = sourceExists(SCENE_SRC);
  const lazySources = new Set([...LAZY_ROOTS].filter(sourceExists));
  // The listed families' roots, read here and never at module top level (e2e/scene-env.spec.ts and
  // scripts/assets/assets.test.ts import this module).
  for (const dir of LAZY_FAMILIES.flatMap((f) => (f.rootsUnder === undefined ? [] : [f.rootsUnder]))) {
    const abs = path.join(clientRoot, ...dir.split('/'));
    if (!existsSync(abs)) {
      continue;
    }
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.svelte')) {
        lazySources.add(`${dir}${entry.name}`);
      }
    }
  }
  return {
    inputs: {
      manifest,
      manifestStale,
      indexHtml,
      files,
      engineSourceExists,
      yieldsSourceExists,
      metaSourceExists,
      gameSourceExists,
      sceneSourceExists,
      lazySources,
      facades,
      pixiEnvSkipped: SKIP_PIXI_ENV,
    },
    problems,
  };
}

/** The repository's story and asset tool outputs as evaluateAssets() reads them; every unusable input is a problem. */
export function readAssetInputs(root: string): AssetInputs {
  const problems: string[] = [];
  const abs = (rel: string): string => path.join(root, ...rel.split('/'));
  /** A file's bytes, or null (a problem) when it is not there. */
  const bytesOf = (rel: string, required = true): Buffer | null => {
    if (!existsSync(abs(rel)) || !statSync(abs(rel)).isFile()) {
      if (required) {
        problems.push(`${rel}: missing`);
      }
      return null;
    }
    return readFileSync(abs(rel));
  };
  const sized = (data: Buffer): Sized => ({ rawBytes: data.length, brBytes: brotliBytes(data) });
  /** A JSON file decoded, with its sizes; null (a problem) when missing, not JSON, or refused by `decode`. */
  const decodedFile = <T>(rel: string, decode: (raw: unknown) => { ok: true; value: T } | { ok: false; error: readonly unknown[] }): (Sized & { value: T }) | null => {
    const data = bytesOf(rel);
    if (data === null) {
      return null;
    }
    let raw: unknown;
    try {
      const text = data.toString('utf8');
      raw = JSON.parse(text.startsWith('﻿') ? text.slice(1) : text);
    } catch (e) {
      problems.push(`${rel}: not JSON: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
    const r = decode(raw);
    if (!r.ok) {
      problems.push(...r.error.map((issue) => `${rel}: ${issueText(issue)}`));
      return null;
    }
    return { ...sized(data), value: r.value };
  };
  const anyJson = (raw: unknown): { ok: true; value: unknown } => ({ ok: true, value: raw });
  const list = decodedFile('story/chapters.json', decodeChapterList)?.value ?? [];
  const catalog = decodedFile('assets/catalog.json', decodeAssetCatalog)?.value ?? null;
  const usage = decodedFile('server/content/build/usage.json', decodeStoryUsage)?.value ?? null;
  const covers = decodedFile('client/src/story-gen/covers.json', decodeCoverManifest);
  const catalogFile = decodedFile('client/src/story-gen/catalog.json', anyJson);
  const chapters: ChapterInputs[] = list.map((c) => {
    const dir = c.paid ? `server/content/chapters/${c.id}/` : `client/src/story-gen/free/${c.id}.`;
    const story = decodedFile(`${dir}story.json`, anyJson);
    const meta = decodedFile(`${dir}meta.json`, decodeChapterMeta);
    const en = decodedFile(`${dir}en.json`, anyJson);
    const manifest = decodedFile(`${dir}assets.json`, decodeAssetManifest);
    if (meta !== null && meta.value.chapterId !== c.id) {
      problems.push(`${dir}meta.json: chapterId is ${meta.value.chapterId}, not ${c.id}`);
    }
    if (manifest !== null && manifest.value.chapterId !== c.id) {
      problems.push(`${dir}assets.json: chapterId is ${manifest.value.chapterId}, not ${c.id}`);
    }
    // PUZZLES-PLAN: a chapter's world is optional; when the source exists it must decode, and its public output is
    // what the client downloads (measured by the world json row).
    const source = bytesOf(`story/${c.id}/world.json`, false);
    let world: ChapterInputs['world'] = null;
    if (source !== null) {
      const sections = decodedFile(`story/${c.id}/world.json`, worldHasSections);
      const out = bytesOf(`${dir}world.json`, false);
      world = { hasSections: sections?.value ?? false, public: out === null ? null : sized(out) };
    }
    const strip = <T>(f: (Sized & { value: T }) | null): Sized | null => (f === null ? null : { rawBytes: f.rawBytes, brBytes: f.brBytes });
    return { id: c.id, paid: c.paid, story: strip(story), meta, en: strip(en), manifest, world };
  });
  if (usage !== null) {
    for (const c of list.filter((ch) => usage.chapters[ch.id] === undefined)) {
      problems.push(`server/content/build/usage.json: no chapter ${c.id}`);
    }
  }
  // Shots §2.4, STAGING-DSL §14.4: with a shot list the story tool writes build/shots.json, which the step rows read;
  // without one, every chapter is legacy and a stale build/shots.json is not read (as the asset tool, assets.ts).
  const shotList = existsSync(abs(SHOTS_FILE));
  const shots = shotList ? (decodedFile(SHOT_USAGE_FILE, decodeShotUsage)?.value ?? null) : null;
  if (shots !== null) {
    for (const c of list.filter((ch) => !Object.hasOwn(shots.chapters, ch.id))) {
      problems.push(`${SHOT_USAGE_FILE}: no chapter ${c.id}`);
    }
  }
  const fileBytes = new Map<string, number>();
  const refs = [
    ...chapters.flatMap((c) => Object.values(c.manifest?.value.assets ?? {})),
    ...Object.values(covers?.value.assets ?? {}),
  ].flatMap((e) => (e.kind === 'image' ? [e.avif, e.webp, ...(e.half === undefined ? [] : [e.half.avif, e.half.webp])] : [e.file]));
  for (const ref of refs) {
    const rel = urlPath(ref.url);
    if (rel !== null && existsSync(abs(rel)) && statSync(abs(rel)).isFile()) {
      fileBytes.set(rel, statSync(abs(rel)).size);
    }
  }
  return {
    problems,
    list,
    chapters,
    catalog,
    usage,
    rooms: usage === null ? {} : assetUsage(usage).rooms,
    covers,
    chapterCatalog: catalogFile === null ? null : { rawBytes: catalogFile.rawBytes, brBytes: catalogFile.brBytes },
    fileBytes,
    shotList,
    shots,
  };
}

/** A decoder issue as text: the story tool's strings as they are, a catalog issue as `<path>: <detail>`. */
function issueText(issue: unknown): string {
  if (typeof issue === 'string') {
    return issue;
  }
  const i = issue as { path?: unknown; detail?: unknown }; // a CatalogIssue of the src/ decoders
  return `${String(i.path)}: ${String(i.detail)}`;
}

/** The fixed public atlas is an on-demand image with five square item cells. */
async function itemArtRows(inputs: BudgetInputs, dir: string, clientRoot: string): Promise<Row[]> {
  const name = 'public item thumbnails';
  const limit = 12_000;
  const source = 'src/ui/item-art/item-atlas.webp';
  if (!existsSync(path.join(clientRoot, source))) {
    return [];
  }
  const built = inputs.files.filter((file) => /^assets\/item-atlas-[\w-]+\.webp$/.test(file.path));
  const file = built[0];
  if (built.length !== 1 || file === undefined || inputs.manifest?.[source]?.file !== file.path) {
    return [failed(name, limit, 'expected one built WebP for the item atlas in the Vite manifest')];
  }
  const image = await imageFacts(readFileSync(path.join(dir, file.path)));
  if (image?.format !== 'webp' || image.w !== 320 || image.h !== 64 || image.channels !== 4) {
    return [failed(name, limit, 'item atlas must be a 320×64 RGBA WebP')];
  }
  return [measured(name, file.rawBytes, limit, 'lazy WebP, 80 KiB decoded')];
}

/** Runs the CLI; returns the exit code. */
export async function main(argv: readonly string[], clientRoot: string): Promise<number> {
  let dist = 'dist';
  let root = path.resolve(clientRoot, '..');
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = argv[i + 1];
    if (arg === '--dist' && value !== undefined) {
      dist = value;
      i++;
    } else if (arg === '--root' && value !== undefined) {
      root = path.resolve(value);
      i++;
    } else {
      console.error(`budget: unknown argument ${arg ?? ''}; usage: node scripts/budget.ts [--dist <dir>] [--root <repo>]`);
      return 2;
    }
  }
  const distDir = path.resolve(dist);
  if (!existsSync(distDir) || !statSync(distDir).isDirectory()) {
    console.error(`budget: ${distDir} does not exist; run vite build first`);
    return 1;
  }
  const projectClient = path.join(root, 'client');
  const { inputs, problems } = readInputs(distDir, projectClient);
  const assets = readAssetInputs(root);
  const rows = [...evaluate(inputs, LIMITS), ...await itemArtRows(inputs, distDir, projectClient), ...evaluateAssets(inputs, assets, LIMITS)];
  console.log(`budget: dist ${distDir}; ${inputs.files.length} files; root ${root}; brotli q11; KB = 1000 B, MiB = 1,048,576 B`);
  for (const problem of problems) {
    console.log(`budget: ${problem}`);
  }
  console.log(formatRows(rows));
  return rows.some((r) => r.status === 'FAIL') ? 1 : 0;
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
  // /tmp): only canonical forms compare, or a linked path would skip main() and exit 0 without a word.
  const self = canonical(fileURLToPath(moduleUrl));
  const invoked = canonical(argv1);
  // Windows paths compare case-insensitively (drive letters arrive as d: or D:).
  return process.platform === 'win32' ? self.toLowerCase() === invoked.toLowerCase() : self === invoked;
}

if (invokedDirectly(import.meta.url)) {
  const clientRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  process.exitCode = await main(process.argv.slice(2), clientRoot);
}
