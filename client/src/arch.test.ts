// Architecture rules over the raw sources of src/ (and index.html). The lanes that add a rule (LW2, LP2) keep this
// file's contract: every rule has a red fixture, every exemption has an allow fixture, and detection is AST-based for
// TypeScript: a comment such as `// never 100vh` or a method named `confirm` must not trip a rule.
import { parse } from 'svelte/compiler';
import ts from 'typescript';
import { expect, test } from 'vitest';

import indexHtml from '../index.html?raw';

const RULE_IDS = [
  'vh-unit',
  'window-open',
  'dialog',
  'html-sink',
  'service-worker',
  'cookie',
  'iframe',
  'history',
  'web-storage',
  'init-data-unsafe',
  'import-pixi',
  'import-inkjs',
  'import-ink-compiler',
  'import-gsap',
  'window-telegram',
  'audio-node',
  'ui-imports',
  'fetch-in-scene-audio',
  'authorization',
  'node-builtin',
  'texture-create',
  'import-outside-src',
  'pure-world',
  'lazy-ui',
  'rules-lazy',
  'runner-enter',
  'waapi',
  'svelte-action',
  'pixi-env',
  'render-texture',
  'mesh-create',
  'gpu-target',
  'scene-lazy',
] as const;

type RuleId = (typeof RULE_IDS)[number];
type Group = 'pattern' | 'boundary' | 'pure' | 'lazy' | 'runner' | 'scene';
type Violation = { rule: RuleId; file: string; line: number; excerpt: string };
type Fixture = readonly [file: string, source: string];

/**
 * "Forbidden anywhere in src/", "import boundaries" of the plan's module map, the pure world layer (X4), the lazy
 * chunk families (X14), the one caller of `runner.enter` (PZ "Modules"), the owners of DOM motion (engine plan
 * §3.5 `waapi`) and the scene's Pixi systems under the skipped environment imports (`pixi-env`, RULINGS 201 lever X),
 * each judged by its own tree test.
 */
const GROUP: Record<RuleId, Group> = {
  'vh-unit': 'pattern',
  'window-open': 'pattern',
  dialog: 'pattern',
  'html-sink': 'pattern',
  'service-worker': 'pattern',
  cookie: 'pattern',
  iframe: 'pattern',
  history: 'pattern',
  'web-storage': 'pattern',
  'init-data-unsafe': 'pattern',
  'import-pixi': 'boundary',
  'import-inkjs': 'boundary',
  'import-ink-compiler': 'boundary',
  'import-gsap': 'boundary',
  'window-telegram': 'boundary',
  'audio-node': 'boundary',
  'ui-imports': 'boundary',
  'fetch-in-scene-audio': 'boundary',
  authorization: 'boundary',
  'node-builtin': 'boundary',
  'texture-create': 'boundary',
  'import-outside-src': 'boundary',
  'pure-world': 'pure',
  'lazy-ui': 'lazy',
  'rules-lazy': 'lazy',
  'runner-enter': 'runner',
  waapi: 'scene',
  'svelte-action': 'pattern',
  'pixi-env': 'scene',
  'render-texture': 'boundary',
  'mesh-create': 'boundary',
  'gpu-target': 'pattern',
  'scene-lazy': 'lazy',
};

/** Paths are relative to src/; index.html sits one level up. */
const INDEX_HTML = '../index.html';

// ---------------------------------------------------------------------------------------------------------------
// Engine

const GLOBAL_OBJECTS = new Set(['window', 'globalThis', 'self']);
const DIALOGS = new Set(['alert', 'confirm', 'prompt']);
const HTML_SINK_PROPS = new Set(['innerHTML', 'outerHTML', 'insertAdjacentHTML']);
const HISTORY_NAV = new Set(['pushState', 'replaceState', 'back', 'forward', 'go']);
const WEB_STORAGE = new Set(['localStorage', 'sessionStorage']);
const ASSETS_LOADS = new Set(['load', 'loadBundle', 'backgroundLoad', 'backgroundLoadBundle']);
const PIXI_TEXTURE_NAMES = new Set(['Texture', 'Sprite', 'Assets']);
const AUTHORIZATION = /^authorization$/i;
const VH_LENGTH = /(?<![\w-])\d*\.?\d+[dsl]?vh\b/g;
// `${h}vh` in a template, `{h}vh` in Svelte markup: the number is an expression, the unit is still vh.
const VH_AFTER_TEMPLATE_SPAN = /^[dsl]?vh\b/;
const VH_AFTER_MUSTACHE = /\}\s*[dsl]?vh\b/g;

// PUZZLES-PLAN X3/X4: the world layer the runtime and the story tool share. The build proves the rules the player
// runs only while these modules read nothing but their arguments: no DOM, network, storage, Svelte, clock or
// randomness. Their value imports stay inside the layer and its pure dependencies, so purity is transitive.
const PURE_WORLD_FILES = [
  'world/types.ts',
  'world/decode.ts',
  'puzzles/rules/index.ts',
  'puzzles/rules/code.ts',
  'puzzles/rules/order.ts',
  'puzzles/rules/path.ts',
  'puzzles/rules/grid.ts',
  'puzzles/rules/levers.ts',
  'puzzles/rules/setting.ts',
  'puzzles/rules/sequence.ts',
  'puzzles/rules/ritual.ts',
  'puzzles/play/code.ts',
  'puzzles/play/order.ts',
  'puzzles/play/path.ts',
  'puzzles/play/grid.ts',
  'puzzles/play/levers.ts',
  'puzzles/play/setting.ts',
  'puzzles/play/sequence.ts',
  'puzzles/play/ritual.ts',
  'explore/state.ts',
  'explore/reduce.ts',
  'explore/project.ts',
  'explore/reconcile.ts',
  'mechanics/rules/core.ts',
  'mechanics/rules/search.ts',
  // The cue channel's types, bus and visibility data (engine plan §3.5): the engine and the gates read them.
  'cues/types.ts',
  'cues/bus.ts',
  'cues/visible.ts',
] as const;
const PURE_WORLD_DEPS = new Set(['story/staging.ts', 'story/catalog.ts', 'story/tags.ts']);
const PURE_WORLD_GLOBALS = new Set([
  'document',
  'window',
  'globalThis',
  'self',
  'navigator',
  'location',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'performance',
  'crypto',
  'Date',
  'setTimeout',
  'setInterval',
  'queueMicrotask',
  'requestAnimationFrame',
]);

function isPureWorld(file: string): boolean {
  return (
    file.startsWith('world/') ||
    file.startsWith('puzzles/rules/') ||
    // The mechanics engine (engine plan §3.5): both halves run in the build's proofs as they run in play.
    file.startsWith('mechanics/') ||
    // The puzzle types' play halves (engine plan §3.5, §7.1): pure as their data halves.
    file.startsWith('puzzles/play/') ||
    (PURE_WORLD_FILES as readonly string[]).includes(file) ||
    PURE_WORLD_DEPS.has(file)
  );
}

// PUZZLES-PLAN X14: each lazy family is its own dynamic chunk, never in the entry or the engine's static closure. A
// file under one of these directories is imported statically only from inside the same directory; anywhere else
// only through `import()` (app/yields.ts and puzzles/registry.ts hold those). The meta overlays (`ui/meta/`) and the
// meta controller (`app/meta.ts`, a lazy root file: RULINGS 105, LMI cut Q8) are lazy the same way; boot.ts and the
// controller hold their `import()` calls. So is the purchase flow (`purchase/flow.ts`, lever P): by `import()` only
// (app/game.ts at the paywall and at Buy, app/meta.ts at a pack Buy), its types anywhere. So are the in-play overlays
// (`ui/overlays/`, lever O5): app/game.ts import()s their barrel after the first line and at a Menu or Backlog tap.
/** The yields' runtime chunk (lever Y): `app/yields.ts` holds the facade and requests this file by `import()`. */
const YIELD_RUNTIME_FILE = 'app/yield-runtime.ts';
const LAZY_DIRS = ['puzzles/ui/', 'ui/puzzles/', 'ui/explore/', 'ui/meta/', 'cues/stage/', 'ui/overlays/'] as const;
const LAZY_ROOT_FILES = ['app/meta.ts', 'purchase/flow.ts', YIELD_RUNTIME_FILE] as const;

/** The lazy scope a file is in: its lazy directory, or the lazy root file itself. */
function lazyDirOf(file: string): string | undefined {
  return LAZY_DIRS.find((dir) => file.startsWith(dir)) ?? LAZY_ROOT_FILES.find((root) => file === root);
}

/**
 * The chunk halves of the engine: the mechanics rules (engine plan §3.3, §3.5: the reducer's rules, the successor
 * relation, the section key, the searches) are explore-ui chunk code, the puzzle types' play halves (§7.1) are their
 * type UI's chunk code, the cue stage is its own lazy family and the cue root action lives in the two family roots'
 * chunks. A value reference into one comes only from inside its path and from its listed importers (a trailing `/`
 * names a directory); `import()` counts too, since the budget's engine walk follows dynamic imports and a chunk an
 * engine module imports would be counted in the engine row, unless the entry is a lazy family of its own, which the
 * engine reaches by `import()` only. `import type` loads nothing and is allowed anywhere.
 */
const RULES_LAZY: ReadonlyArray<{
  readonly path: string;
  readonly importers: readonly string[];
  readonly importCall: 'allowed' | 'refused';
}> = [
  { path: 'mechanics/rules/', importers: ['explore/controller.ts'], importCall: 'refused' },
  { path: 'puzzles/play/', importers: ['puzzles/ui/'], importCall: 'refused' },
  // The cue stage: its own chunk, which `app/yields.ts` loads by `import()` (GM3s).
  { path: 'cues/stage/', importers: [], importCall: 'allowed' },
  // The cue root action: in each family root's chunk, imported statically by the families only.
  { path: 'cues/root.ts', importers: ['ui/explore/', 'ui/puzzles/', 'puzzles/ui/'], importCall: 'refused' },
];

/** A resolved `/src/...` target inside a `RULES_LAZY` path: a directory by prefix (a bare directory resolves to its
 *  index.ts), a file exactly (an extensionless specifier resolves to it too; `cues/root.tsx` is another file). */
function inRulesLazy(target: string, path: string): boolean {
  if (path.endsWith('/')) {
    return `${target}/`.startsWith(`/src/${path}`);
  }
  return target === `/src/${path}` || `${target}.ts` === `/src/${path}`;
}

function isRulesImporter(file: string, importers: readonly string[]): boolean {
  return importers.some((i) => (i.endsWith('/') ? file.startsWith(i) : file === i));
}

/** The only caller of `runner.enter` (PZ "Modules": the yields' runtime routes every yield and calls `project` first). */
const RUNNER_ENTRY_FILE = YIELD_RUNTIME_FILE;

/** The owners of DOM motion (engine plan §3.5 rule `waapi`; per-player R-E11, R-E18): the cue player and per-player's
 *  value and toast motions, so every `.animate(` has one owner. Svelte's `animate:` / `in:` / `out:` are directives. */
const WAAPI_FILES: readonly string[] = ['cues/stage/player.ts', 'ui/value-motion.ts', 'ui/toast-motion.ts'];

// Rule `pixi-env` (RULINGS 201 lever X; budget-r198 design §2.4 D4). The scene skips Pixi's environment imports
// (scene/pixi-env.ts), so Pixi's events, accessibility, DOM pipe and filters are never registered: a mask or a filter
// throws in render(), and DOMContainer, the pointer API and `accessible*` silently do nothing. A second renderer, or an
// `.init(` without `appOptions(`, would request the skipped chunks while the budget's engine walk stops counting them.
// To import a system back: its side-effect import (`import 'pixi.js/filters';`) goes in scene/controller.ts,
// statically, so the engine walk counts it; its bytes are booked in the importing lane's engine term (filters 4,291 B;
// events ~6,719; accessibility ~2,348; dom ~738); and this rule's allow list is widened for it, with the reason.
// GSAP's PixiPlugin turns `pixi: { blur, ... }` tween vars into filters inside GSAP, so importing it counts as a filter.
// Pixi's environment entry points (`pixi.js/browser`, `pixi.js/webworker`) and its loaders of them
// (`loadEnvironmentExtensions`, `autoDetectEnvironment`, by any name or member) register every skipped system at once.
/** The one file that builds and initialises the Application, always with `appOptions(` (scene/controller.ts). */
const PIXI_APP_FILE = 'scene/controller.ts';
/** Pixi's federated pointer events (events/FederatedEventMap): an `on<event>` property or an `.on(` name. */
const FEDERATED_EVENT = /^(?:pointer|mouse|touch|global)[a-z]*$|^(?:click|tap|wheel|right(?:click|tap|down|up|upoutside))$/;
/** Members that need a skipped system: masks, filters and the pointer API (events). `eventMode` is judged by value. */
const PIXI_ENV_PROPS = new Set(['mask', 'filters', 'hitArea', 'cursor', 'interactive', 'interactiveChildren']);
const PIXI_LISTEN_METHODS = new Set(['on', 'once', 'addListener']);
const PIXI_ENV_IMPORTS = new Set([
  'pixi.js/events',
  'pixi.js/accessibility',
  'pixi.js/dom',
  'pixi.js/filters',
  'pixi.js/advanced-blend-modes',
  // The environment entry points themselves (`exports['./browser' | './webworker']` = PIXI_ENV_SRCS): X review M1.
  'pixi.js/browser',
  'pixi.js/webworker',
]);
const GSAP_PIXI_PLUGIN = /^gsap\/(?:dist\/)?(?:PixiPlugin|all)(?:\.js)?$/;
const PIXI_RENDERERS = new Set(['WebGLRenderer', 'WebGPURenderer', 'CanvasRenderer']);
/**
 * Pixi's loaders of the environment entry points. Matched as identifiers, not calls: an aliased import names the loader
 * in its specifier's `propertyName`, and a member call (`pixi.loadEnvironmentExtensions(`) in its name.
 */
const PIXI_ENV_LOADERS = new Set(['loadEnvironmentExtensions', 'autoDetectEnvironment']);

// The GPU targets (lane SH6 D28, CH §5.3): a render target and a mesh are made only in scene/controller.ts, beside the
// GPU ledger that counts them (`render-texture`, `mesh-create`); nothing in src/ makes a filter, a cached texture, a
// generated texture or an extract, each a target no ledger sees (`gpu-target`); and the scene's motion kit
// (`scene/motion/`, SH7's lazy chunk) is reached from outside it only by the controller's `import()` (`scene-lazy`).
/** Pixi's mesh classes and geometries, by exact name (a suffix match would take `TextureGeometry`, layout.ts). */
const MESH_CREATE = new Set([
  'Mesh',
  'MeshPlane',
  'MeshRope',
  'MeshSimple',
  'PerspectiveMesh',
  'MeshGeometry',
  'PlaneGeometry',
  'PerspectivePlaneGeometry',
  'RopeGeometry',
]);
/** The Pixi names an import alias is resolved for, beside the texture ones. */
const PIXI_GPU_NAMES = new Set(['RenderTexture', ...MESH_CREATE]);
/** The one importer of the motion kit, by `import()`; the kit's own directory (a bare `./motion` resolves into it). */
const SCENE_MOTION_DIR = '/src/scene/motion/';

function isPixiEnvMember(name: string): boolean {
  return PIXI_ENV_PROPS.has(name) || name.startsWith('accessible') || (name.startsWith('on') && FEDERATED_EVENT.test(name.slice(2)));
}

/** A value other than the literal `'none'` (an expression, a variable, a shorthand). */
function isNotNone(e: ts.Expression | undefined): boolean {
  return e === undefined || !ts.isStringLiteralLike(e) || e.text !== 'none';
}

function checkPixiEnv(ctx: Ctx, node: ts.Node): void {
  const inScene = applies('pixi-env', ctx.file);
  if (ts.isIdentifier(node)) {
    const name = node.text;
    if (name === 'DOMContainer' || name.startsWith('accessible') || (isPropertyName(node) && isPixiEnvMember(name))) {
      report(ctx, 'pixi-env', node, inScene);
    }
    if (name === 'eventMode' && ts.isShorthandPropertyAssignment(node.parent)) {
      report(ctx, 'pixi-env', node, inScene);
    }
    if (PIXI_ENV_LOADERS.has(name)) {
      report(ctx, 'pixi-env', node, inScene);
    }
  }
  if (ts.isElementAccessExpression(node)) {
    // Property-access forms are caught as identifiers; element access hides the name in a string.
    const m = member(node);
    if (m !== undefined && isPixiEnvMember(m.name)) {
      report(ctx, 'pixi-env', node, inScene);
    }
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    if (member(node.left)?.name === 'eventMode' && isNotNone(node.right)) {
      report(ctx, 'pixi-env', node, inScene);
    }
  }
  if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && node.name.text === 'eventMode') {
    if (isNotNone(node.initializer)) {
      report(ctx, 'pixi-env', node, inScene);
    }
  }
  if (ts.isCallExpression(node)) {
    const m = member(node.expression);
    const arg = node.arguments[0];
    if (rightName(ctx, node.expression) === 'autoDetectRenderer') {
      report(ctx, 'pixi-env', node, true); // anywhere in src/
    }
    if (m?.name === 'setMask') {
      report(ctx, 'pixi-env', node, inScene);
    }
    if (m !== undefined && PIXI_LISTEN_METHODS.has(m.name) && arg !== undefined && ts.isStringLiteralLike(arg) && FEDERATED_EVENT.test(arg.text)) {
      report(ctx, 'pixi-env', node, inScene);
    }
    const withOptions = arg !== undefined && ts.isCallExpression(arg) && ts.isIdentifier(arg.expression) && arg.expression.text === 'appOptions';
    if (m?.name === 'init' && !withOptions) {
      report(ctx, 'pixi-env', node, ctx.file === PIXI_APP_FILE);
    }
  }
  if (ts.isNewExpression(node)) {
    const name = rightName(ctx, node.expression);
    if (name !== undefined && PIXI_RENDERERS.has(name)) {
      report(ctx, 'pixi-env', node, true); // anywhere in src/
    }
    if (name === 'Application') {
      report(ctx, 'pixi-env', node, ctx.file !== PIXI_APP_FILE);
    }
    if (name?.endsWith('Filter') === true) {
      report(ctx, 'pixi-env', node, inScene);
    }
  }
  const ref = moduleReference(node);
  if (ref !== undefined && !ref.typeOnly && (PIXI_ENV_IMPORTS.has(ref.spec) || GSAP_PIXI_PLUGIN.test(ref.spec))) {
    report(ctx, 'pixi-env', node, inScene);
  }
}

/** Where a rule applies; everything outside is the rule's exemption. */
function applies(rule: RuleId, file: string): boolean {
  switch (rule) {
    case 'web-storage':
      return !file.startsWith('telegram/dev/');
    case 'import-pixi':
      return !file.startsWith('scene/');
    case 'import-inkjs':
      return file !== 'story/runner.ts';
    case 'import-gsap':
      return file !== 'scene/executor.ts';
    case 'window-telegram':
      return file !== 'telegram/webapp.ts' && !file.startsWith('telegram/dev/');
    case 'audio-node':
      return !file.startsWith('audio/');
    case 'ui-imports':
      return file.startsWith('ui/');
    case 'fetch-in-scene-audio':
      return file.startsWith('scene/') || file.startsWith('audio/');
    case 'authorization':
      return !file.startsWith('api/');
    case 'texture-create':
      return file !== 'scene/loader.ts' && file !== 'scene/registry.ts';
    case 'render-texture':
    case 'mesh-create':
      return file !== PIXI_APP_FILE;
    case 'scene-lazy':
      return !file.startsWith('scene/motion/');
    case 'pure-world':
      return isPureWorld(file);
    case 'runner-enter':
      return file !== RUNNER_ENTRY_FILE;
    case 'waapi':
      return !WAAPI_FILES.includes(file);
    case 'pixi-env':
      // The scene's systems; the renderer and Application branches pass their own scope (all of src/).
      return file.startsWith('scene/');
    default:
      return true;
  }
}

/** Text-level rules for markup (Svelte markup, index.html); comments are already blanked. */
const MARKUP_RULES: ReadonlyArray<readonly [RuleId, RegExp]> = [
  ['vh-unit', VH_LENGTH],
  ['vh-unit', VH_AFTER_MUSTACHE],
  ['window-open', /\b(?:window|globalThis|self)\s*\.\s*open\b/g],
  ['dialog', /(?<![\w$.])(?:alert|confirm|prompt)\s*\(/g],
  ['html-sink', /\{@html\b/g],
  ['html-sink', /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/g],
  ['html-sink', /\bdocument\s*\.\s*write(?:ln)?\b/g],
  ['service-worker', /\bserviceWorker\b/g],
  ['cookie', /\bdocument\s*\.\s*cookie\b/g],
  ['iframe', /<iframe\b/gi],
  ['history', /\bhistory\s*\.\s*(?:pushState|replaceState|back|forward|go)\b/g],
  ['web-storage', /\b(?:localStorage|sessionStorage)\b/g],
  ['init-data-unsafe', /\binitDataUnsafe\b/g],
  // Case-sensitive: index.html legitimately loads https://telegram.org/js/telegram-web-app.js.
  ['window-telegram', /\bTelegram\b/g],
  ['audio-node', /<audio\b/gi],
  ['audio-node', /\b(?:webkit)?AudioContext\b/g],
  ['audio-node', /\bnew\s+Audio\s*\(/g],
  ['fetch-in-scene-audio', /(?<![\w$.])fetch\s*\(/g],
  ['fetch-in-scene-audio', /\b(?:window|globalThis|self)\s*\.\s*fetch\b/g],
  ['fetch-in-scene-audio', /\bXMLHttpRequest\b/g],
  ['authorization', /\bAuthorization\b/g],
  ['texture-create', /\b(?:Texture|Sprite)\s*\.\s*from\b/g],
  ['texture-create', /\bnew\s+Texture\b/g],
  ['texture-create', /\bAssets\s*\.\s*(?:load|loadBundle|backgroundLoad|backgroundLoadBundle)\b/g],
  ['texture-create', /\bcreateImageBitmap\b/g],
  // Name-based on purpose (cut Q5): a receiver-name heuristic is bypassed by a rename.
  ['runner-enter', /\.\s*enter\s*\(/g],
  // A markup expression's `.animate(`; Svelte's `animate:` directive has no dot before it.
  ['waapi', /\.\s*animate\s*\(/g],
];

function violations(files: Readonly<Record<string, string>>): Violation[] {
  const out: Violation[] = [];
  for (const [file, text] of Object.entries(files)) {
    if (file.endsWith('.ts')) {
      scanScript(file, text, out);
    } else if (file.endsWith('.svelte') || file.endsWith('.html')) {
      if (file.endsWith('.svelte')) {
        scanActions(file, text, out);
      }
      const parts = splitDocument(text);
      scanScript(file, parts.script, out);
      scanText(file, parts.markup, MARKUP_RULES, out);
      scanText(file, parts.style, [['vh-unit', VH_LENGTH]], out);
      scanStyleReferences(file, parts.style, out);
    }
  }
  return out;
}

/**
 * Rule `svelte-action` (RULINGS 201 E1): the first `use:` directive anywhere brings Svelte's action runtime into the
 * entry chunk (~0.22 KB br measured, with or without an argument), so a family root attaches `cueRoot` in an
 * `$effect` on its bound element instead. Judged on the compiler's own tree (Svelte 5's modern AST names the directive
 * `UseDirective`), so a comment, a text or an attribute value spelling `use:` (`module:use:said`) is none; a source
 * the compiler refuses is reported, so the rule never passes a file it did not read.
 */
function scanActions(file: string, text: string, out: Violation[]): void {
  if (!applies('svelte-action', file)) {
    return;
  }
  let fragment: unknown;
  try {
    fragment = parse(text, { modern: true }).fragment;
  } catch (e) {
    out.push({ rule: 'svelte-action', file, line: 1, excerpt: `not parsed: ${String(e).slice(0, 80)}` });
    return;
  }
  const walk = (node: unknown): void => {
    if (typeof node !== 'object' || node === null) {
      return;
    }
    const n = node as { type?: unknown; start?: unknown };
    if (n.type === 'UseDirective' && typeof n.start === 'number') {
      out.push({ rule: 'svelte-action', file, ...lineAt(text, n.start) });
    }
    for (const v of Object.values(node)) {
      walk(v);
    }
  };
  walk(fragment);
}

/** Keeps offsets and line numbers: every character except a newline becomes a space. */
function blank(text: string): string {
  return text.replace(/[^\n]/g, ' ');
}

/**
 * Splits a .svelte / .html document into three same-length views: script bodies (parsed as TypeScript), markup
 * (tags and text, HTML comments blanked) and style bodies (CSS comments blanked).
 */
function splitDocument(text: string): { script: string; markup: string; style: string } {
  const clean = text.replace(/<!--[\s\S]*?-->/g, blank);
  const block = /(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2\s*>)/gi;
  let script = '';
  let markup = '';
  let style = '';
  let last = 0;
  for (const m of clean.matchAll(block)) {
    const [whole, open = '', tag = '', body = '', close = ''] = m;
    const before = clean.slice(last, m.index);
    const isScript = tag.toLowerCase() === 'script';
    script += blank(before + open) + (isScript ? body : blank(body)) + blank(close);
    style += blank(before + open) + (isScript ? blank(body) : body) + blank(close);
    markup += before + open + blank(body) + close;
    last = m.index + whole.length;
  }
  const rest = clean.slice(last);
  return {
    script: script + blank(rest),
    markup: markup + rest,
    style: (style + blank(rest)).replace(/\/\*[\s\S]*?\*\//g, blank),
  };
}

function lineAt(text: string, index: number): { line: number; excerpt: string } {
  const start = text.lastIndexOf('\n', index - 1) + 1;
  const end = text.indexOf('\n', index);
  const line = text.slice(0, index).split('\n').length;
  return { line, excerpt: text.slice(start, end === -1 ? undefined : end).trim().slice(0, 100) };
}

function scanText(
  file: string,
  text: string,
  rules: ReadonlyArray<readonly [RuleId, RegExp]>,
  out: Violation[],
): void {
  for (const [rule, re] of rules) {
    if (!applies(rule, file)) {
      continue;
    }
    for (const m of text.matchAll(re)) {
      out.push({ rule, file, ...lineAt(text, m.index) });
    }
  }
}

type Ctx = {
  file: string;
  sf: ts.SourceFile;
  out: Violation[];
  /** Local name -> Pixi export name, for `import { Texture as T } from 'pixi.js'`. */
  pixiAliases: Map<string, string>;
};

function report(ctx: Ctx, rule: RuleId, node: ts.Node, inScope = applies(rule, ctx.file)): void {
  if (!inScope) {
    return;
  }
  const { line } = ctx.sf.getLineAndCharacterOfPosition(node.getStart(ctx.sf));
  const excerpt = node.getText(ctx.sf).replace(/\s+/g, ' ').slice(0, 100);
  ctx.out.push({ rule, file: ctx.file, line: line + 1, excerpt });
}

function scanScript(file: string, text: string, out: Violation[]): void {
  if (text.trim() === '') {
    return;
  }
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const ctx: Ctx = { file, sf, out, pixiAliases: collectPixiAliases(sf) };
  const visit = (node: ts.Node): void => {
    checkNode(ctx, node);
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

function isPixiSpecifier(spec: string): boolean {
  return spec === 'pixi.js' || spec.startsWith('pixi.js/') || spec.startsWith('@pixi/');
}

function collectPixiAliases(sf: ts.SourceFile): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) {
      continue;
    }
    const bindings = stmt.importClause?.namedBindings;
    if (!isPixiSpecifier(stmt.moduleSpecifier.text) || bindings === undefined || !ts.isNamedImports(bindings)) {
      continue;
    }
    for (const el of bindings.elements) {
      const imported = (el.propertyName ?? el.name).text;
      if (PIXI_TEXTURE_NAMES.has(imported) || PIXI_GPU_NAMES.has(imported)) {
        aliases.set(el.name.text, imported);
      }
    }
  }
  return aliases;
}

function isGlobalObject(e: ts.Expression): boolean {
  return ts.isIdentifier(e) && GLOBAL_OBJECTS.has(e.text);
}

/** `x.name` or `x['name']`. */
function member(node: ts.Node): { obj: ts.Expression; name: string } | undefined {
  if (ts.isPropertyAccessExpression(node)) {
    return { obj: node.expression, name: node.name.text };
  }
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return { obj: node.expression, name: node.argumentExpression.text };
  }
  return undefined;
}

/** `name` itself, or `window.name` / `globalThis.name` / `self.name`. */
function isGlobal(e: ts.Expression, name: string): boolean {
  if (ts.isIdentifier(e)) {
    return e.text === name;
  }
  const m = member(e);
  return m !== undefined && m.name === name && isGlobalObject(m.obj);
}

/** The last name of `a.b.C`, with Pixi import aliases resolved. */
function rightName(ctx: Ctx, e: ts.Expression): string | undefined {
  if (ts.isIdentifier(e)) {
    return ctx.pixiAliases.get(e.text) ?? e.text;
  }
  if (ts.isPropertyAccessExpression(e)) {
    return e.name.text;
  }
  return undefined;
}

function isPropertyName(node: ts.Identifier): boolean {
  const p = node.parent;
  return (
    ((ts.isPropertyAssignment(p) ||
      ts.isPropertySignature(p) ||
      ts.isPropertyDeclaration(p) ||
      ts.isPropertyAccessExpression(p)) &&
      p.name === node) ||
    ts.isShorthandPropertyAssignment(p)
  );
}

function checkNode(ctx: Ctx, node: ts.Node): void {
  if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
    checkLiteral(ctx, node, node.text);
  }
  if (ts.isIdentifier(node)) {
    checkIdentifier(ctx, node);
  }
  const m = member(node);
  if (m !== undefined) {
    checkMember(ctx, node, m.obj, m.name);
  }
  if (ts.isCallExpression(node)) {
    checkCall(ctx, node);
  }
  if (ts.isNewExpression(node)) {
    const name = rightName(ctx, node.expression);
    if (name !== undefined && (name.endsWith('AudioContext') || name === 'Audio')) {
      report(ctx, 'audio-node', node);
    }
    if (name === 'Texture') {
      report(ctx, 'texture-create', node);
    }
    if (name === 'RenderTexture') {
      report(ctx, 'render-texture', node);
    }
    if (name !== undefined && MESH_CREATE.has(name)) {
      report(ctx, 'mesh-create', node);
    }
    if (name?.endsWith('Filter') === true) {
      report(ctx, 'gpu-target', node);
    }
  }
  checkImport(ctx, node);
  checkEagerGlob(ctx, node);
  checkPixiEnv(ctx, node);
  if (importOrigins(node).some((o) => reachesOutsideSrc(ctx.file, o))) {
    report(ctx, 'import-outside-src', node);
  }
}

function checkLiteral(ctx: Ctx, node: ts.Node, text: string): void {
  if (text.match(VH_LENGTH) !== null) {
    report(ctx, 'vh-unit', node);
  }
  if ((ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && VH_AFTER_TEMPLATE_SPAN.test(text)) {
    report(ctx, 'vh-unit', node);
  }
  if (/<iframe\b/i.test(text)) {
    report(ctx, 'iframe', node);
  }
  if (text === 'serviceWorker') {
    report(ctx, 'service-worker', node);
  }
  if (text === 'initDataUnsafe') {
    report(ctx, 'init-data-unsafe', node);
  }
  if (AUTHORIZATION.test(text)) {
    report(ctx, 'authorization', node);
  }
}

function checkIdentifier(ctx: Ctx, node: ts.Identifier): void {
  const text = node.text;
  if (text === 'serviceWorker') {
    report(ctx, 'service-worker', node);
  }
  if (WEB_STORAGE.has(text)) {
    report(ctx, 'web-storage', node);
  }
  if (HTML_SINK_PROPS.has(text)) {
    report(ctx, 'html-sink', node);
  }
  if (text === 'Telegram') {
    report(ctx, 'window-telegram', node);
  }
  if (text === 'XMLHttpRequest') {
    report(ctx, 'fetch-in-scene-audio', node);
  }
  if (text === 'initDataUnsafe') {
    // The facade declares the field so it can be typed and ignored; nothing may read it.
    const declaration =
      ctx.file === 'telegram/webapp.ts' && ts.isPropertySignature(node.parent) && node.parent.name === node;
    if (!declaration) {
      report(ctx, 'init-data-unsafe', node);
    }
  }
  if (AUTHORIZATION.test(text) && isPropertyName(node)) {
    report(ctx, 'authorization', node);
  }
  if (PURE_WORLD_GLOBALS.has(text) && !isMemberName(node)) {
    report(ctx, 'pure-world', node);
  }
  if (text === 'filters' && isPropertyName(node)) {
    report(ctx, 'gpu-target', node);
  }
}

/** A name that is a member, not a reference: `o.document`, `{ document: 1 }`, a method or a qualified type name. */
function isMemberName(node: ts.Identifier): boolean {
  const p = node.parent;
  const named =
    ts.isPropertyAccessExpression(p) ||
    ts.isPropertyAssignment(p) ||
    ts.isPropertySignature(p) ||
    ts.isPropertyDeclaration(p) ||
    ts.isMethodDeclaration(p) ||
    ts.isMethodSignature(p) ||
    ts.isGetAccessorDeclaration(p) ||
    ts.isSetAccessorDeclaration(p);
  // A shorthand `{ document }` reads the global, so here it is a reference (unlike isPropertyName).
  return (named && p.name === node) || (ts.isQualifiedName(p) && p.right === node) || (ts.isBindingElement(p) && p.propertyName === node);
}

function checkMember(ctx: Ctx, node: ts.Node, obj: ts.Expression, name: string): void {
  if (name === 'open' && isGlobalObject(obj)) {
    report(ctx, 'window-open', node);
  }
  if (DIALOGS.has(name) && isGlobalObject(obj)) {
    report(ctx, 'dialog', node);
  }
  if ((name === 'write' || name === 'writeln') && isGlobal(obj, 'document')) {
    report(ctx, 'html-sink', node);
  }
  if (name === 'cookie' && isGlobal(obj, 'document')) {
    report(ctx, 'cookie', node);
  }
  if (HISTORY_NAV.has(name) && isGlobal(obj, 'history')) {
    report(ctx, 'history', node);
  }
  if (name.endsWith('AudioContext') && isGlobalObject(obj)) {
    report(ctx, 'audio-node', node);
  }
  if (name === 'fetch' && isGlobalObject(obj)) {
    report(ctx, 'fetch-in-scene-audio', node);
  }
  if (name === 'createImageBitmap' && isGlobalObject(obj)) {
    report(ctx, 'texture-create', node);
  }
  if (name === 'random' && ts.isIdentifier(obj) && obj.text === 'Math') {
    report(ctx, 'pure-world', node);
  }
  const owner = rightName(ctx, obj);
  if ((name === 'from' && (owner === 'Texture' || owner === 'Sprite')) || (ASSETS_LOADS.has(name) && owner === 'Assets')) {
    report(ctx, 'texture-create', node);
  }
  if (name === 'create' && owner === 'RenderTexture') {
    report(ctx, 'render-texture', node);
  }
  if (name === 'cacheAsTexture' || name === 'generateTexture' || (name === 'extract' && owner === 'renderer')) {
    report(ctx, 'gpu-target', node);
  }
  if (ts.isElementAccessExpression(node)) {
    // Property-access forms are caught as identifiers; element access hides the name in a string.
    if (HTML_SINK_PROPS.has(name)) {
      report(ctx, 'html-sink', node);
    }
    if (WEB_STORAGE.has(name)) {
      report(ctx, 'web-storage', node);
    }
    if (name === 'Telegram') {
      report(ctx, 'window-telegram', node);
    }
  }
}

function checkCall(ctx: Ctx, node: ts.CallExpression): void {
  const callee = node.expression;
  if (ts.isIdentifier(callee)) {
    if (DIALOGS.has(callee.text)) {
      report(ctx, 'dialog', node);
    }
    if (callee.text === 'fetch') {
      report(ctx, 'fetch-in-scene-audio', node);
    }
    if (callee.text === 'createImageBitmap') {
      report(ctx, 'texture-create', node);
    }
  }
  const m = member(callee);
  // `a.enter(`, `a?.enter(`, `a['enter'](`: any receiver (cut Q5); a method declaration is no call.
  if (m !== undefined && m.name === 'enter') {
    report(ctx, 'runner-enter', node);
  }
  // `el.animate(`, `el?.animate(`, `el['animate'](`: any receiver, as `runner-enter`.
  if (m !== undefined && m.name === 'animate') {
    report(ctx, 'waapi', node);
  }
  const arg = node.arguments[0];
  if (m !== undefined && m.name === 'createElement' && arg !== undefined && ts.isStringLiteralLike(arg)) {
    const tag = arg.text.toLowerCase();
    if (tag === 'iframe') {
      report(ctx, 'iframe', node);
    }
    if (tag === 'audio') {
      report(ctx, 'audio-node', node);
    }
  }
}

/** Every module specifier: static import, export-from, dynamic import(), and `import('x').T` type queries. */
function moduleReference(node: ts.Node): { spec: string; typeOnly: boolean } | undefined {
  if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
    // `import { type X }` keeps the declaration (verbatimModuleSyntax): only `import type` is type-only.
    const typeOnly = node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword;
    return { spec: node.moduleSpecifier.text, typeOnly };
  }
  if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
    return { spec: node.moduleSpecifier.text, typeOnly: node.isTypeOnly };
  }
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    const arg = node.arguments[0];
    return arg !== undefined && ts.isStringLiteralLike(arg) ? { spec: arg.text, typeOnly: false } : undefined;
  }
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
    return { spec: node.argument.literal.text, typeOnly: true };
  }
  return undefined;
}

function checkImport(ctx: Ctx, node: ts.Node): void {
  const ref = moduleReference(node);
  if (ref === undefined) {
    return;
  }
  const { spec, typeOnly } = ref;
  if (spec.startsWith('node:')) {
    report(ctx, 'node-builtin', node);
  }
  if (spec === 'svelte-pixi' || spec.startsWith('svelte-pixi/')) {
    report(ctx, 'import-pixi', node, true); // forbidden everywhere, scene/ included
  }
  if (isPixiSpecifier(spec)) {
    report(ctx, 'import-pixi', node);
  }
  if (/^inkjs\/(?:full|compiler)(?:\/|$)/.test(spec)) {
    report(ctx, 'import-ink-compiler', node, true); // the runner included
  } else if (spec === 'inkjs' || spec.startsWith('inkjs/')) {
    report(ctx, 'import-inkjs', node);
  }
  if (spec === 'gsap' || spec.startsWith('gsap/') || spec.startsWith('@gsap/')) {
    report(ctx, 'import-gsap', node);
  }
  if (!typeOnly && (spec.startsWith('.') || spec.startsWith('/'))) {
    const target = new URL(spec, `file:///src/${ctx.file}`).pathname;
    if (/^\/src\/(?:story|scene|audio)\//.test(target)) {
      report(ctx, 'ui-imports', node);
    }
    // A static value import or export-from into a lazy directory, from outside it; `import()` is allowed anywhere. A
    // bare directory (`../ui/meta`, which resolves to its index.ts) matches with the slash added; `ui/metadata.ts` not.
    const rel = target.startsWith('/src/') ? target.slice('/src/'.length) : undefined;
    const lazy = rel === undefined ? undefined : (lazyDirOf(rel) ?? lazyDirOf(`${rel}/`));
    const isStatic = ts.isImportDeclaration(node) || ts.isExportDeclaration(node);
    if (isStatic && lazy !== undefined && !ctx.file.startsWith(lazy)) {
      report(ctx, 'lazy-ui', node);
    }
    // Any value reference into a chunk half, `import()` included unless the entry allows it, from outside it and its
    // importers. The trailing slash makes a bare directory (`../mechanics/rules`, which resolves to its index.ts)
    // match, and a sibling such as `mechanics/rulesets.ts` not.
    const isImportCall = ts.isCallExpression(node);
    // Into the motion kit from outside it: only the controller's `import()` (SH7's lazy chunk, 09d).
    if (`${target}/`.startsWith(SCENE_MOTION_DIR) && !(isImportCall && ctx.file === PIXI_APP_FILE)) {
      report(ctx, 'scene-lazy', node);
    }
    for (const { path, importers, importCall } of RULES_LAZY) {
      const outside = !isRulesImporter(ctx.file, [path]) && !isRulesImporter(ctx.file, importers);
      if (inRulesLazy(target, path) && outside && !(isImportCall && importCall === 'allowed')) {
        report(ctx, 'rules-lazy', node);
      }
    }
  }
  if (spec === 'svelte' || spec.startsWith('svelte/') || /\.svelte(?:\.ts)?$/.test(spec)) {
    report(ctx, 'pure-world', node); // type-only too: the pure layer knows no component or store
  } else if (!typeOnly && !isPureWorldTarget(ctx.file, spec)) {
    report(ctx, 'pure-world', node);
  }
}

/**
 * `lazy-ui`'s glob half (GM8a D12): an eager `import.meta.glob` loads every match with its importer, as a static import
 * does, so one whose static head (`splitGlob`'s directory and the rest up to its first wildcard: every match starts
 * with it) lies inside a lazy scope, or above one (a head the scope starts with), from a file outside that scope, is
 * reported. With or without a query, as the static rule reads none. Conservative: an eager `**` glob from a parent of
 * a lazy directory is reported. A lazy glob is an `import()` per match and allowed; a glob outside src/ or with no
 * literal pattern is `import-outside-src`'s.
 */
function checkEagerGlob(ctx: Ctx, node: ts.Node): void {
  if (!ts.isCallExpression(node) || !isImportMeta(node.expression, 'glob')) {
    return;
  }
  const load = globLoad(node);
  if (load !== 'strings' && load !== 'modules') {
    return;
  }
  for (const o of globOrigins(node)) {
    const split = o.form === 'glob' ? splitGlob(ctx.file, o) : undefined;
    if (split === undefined) {
      continue;
    }
    const wild = split.rest.search(/[*?[{]/);
    const head = split.dir + (wild < 0 ? split.rest : split.rest.slice(0, wild));
    const scopes: readonly string[] = [...LAZY_DIRS, ...LAZY_ROOT_FILES];
    if (scopes.some((scope) => (scope.startsWith(head) || head.startsWith(scope)) && !ctx.file.startsWith(scope))) {
      report(ctx, 'lazy-ui', node);
      return;
    }
  }
}

/** A relative or /src/ import that resolves into the pure world layer or its pure dependencies; never a package. */
function isPureWorldTarget(file: string, spec: string): boolean {
  if (!spec.startsWith('.') && !spec.startsWith('/')) {
    return false;
  }
  const target = new URL(spec, `file:///src/${file}`).pathname;
  return target.startsWith('/src/') && isPureWorld(target.slice('/src/'.length));
}

// ---------------------------------------------------------------------------------------------------------------
// import-outside-src (STORIES-PLAN ST1; PROTOTYPE-PLAN LS1 commit 5): every file a non-test src/ module can pull into
// the bundle stays under src/, so story/stories.json, server/content/ or any other repo file never enters it by a
// relative path. Each reference is read for the files Vite 8.3.5 can load from it, or refused when no static reading
// can bound them. Type-only imports and `import('x').T` are erased; bare package specifiers resolve into node_modules.

/** One reference by what it can load: a path, a glob (with `import.meta.glob`'s `base`), or nothing provable. */
type Origin = { form: 'path'; spec: string } | { form: 'glob'; pattern: string; base: string | null } | { form: 'opaque' };

/** `import.meta.<name>`. */
function isImportMeta(e: ts.Expression, name: string): boolean {
  return (
    ts.isPropertyAccessExpression(e) &&
    ts.isMetaProperty(e.expression) &&
    e.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
    e.name.text === name
  );
}

function isPlus(e: ts.Expression): e is ts.BinaryExpression {
  return ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken;
}

/**
 * The glob Vite derives from a dynamic argument (`vite:dynamic-import-vars` `templateLiteralToGlob` /
 * `expressionToGlob`; `vite:asset-import-meta-url` `buildGlobPattern`): string parts kept, every other part `*`.
 */
function expressionGlob(e: ts.Expression): string {
  if (ts.isStringLiteralLike(e)) {
    return e.text;
  }
  if (ts.isTemplateExpression(e)) {
    return e.head.text + e.templateSpans.map((span) => `*${span.literal.text}`).join('');
  }
  if (ts.isParenthesizedExpression(e)) {
    return expressionGlob(e.expression);
  }
  return isPlus(e) ? expressionGlob(e.left) + expressionGlob(e.right) : '*';
}

/** A dynamic `import()` argument: a literal is a path; a template or a `+` join is a glob; anything else is opaque. */
function dynamicOrigin(arg: ts.Expression | undefined): Origin {
  if (arg !== undefined && ts.isStringLiteralLike(arg)) {
    return { form: 'path', spec: arg.text };
  }
  if (arg !== undefined && (ts.isTemplateExpression(arg) || isPlus(arg))) {
    return { form: 'glob', pattern: expressionGlob(arg), base: null };
  }
  return { form: 'opaque' };
}

/** The literal name of an object-literal member; null for a spread, a computed or a private name. */
function memberName(name: ts.PropertyName | undefined): string | null {
  return name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) ? name.text : null;
}

/**
 * `import.meta.glob(p, o)`: each pattern of `p` (a string or an array of strings) with `o.base`; a `!` pattern only
 * excludes. Opaque when a pattern is not a literal, or the options are not an object literal of literally named
 * members with a string `base`.
 */
function globOrigins(call: ts.CallExpression): Origin[] {
  const [patterns, options] = call.arguments;
  let base: string | null = null;
  if (options !== undefined) {
    if (!ts.isObjectLiteralExpression(options) || options.properties.some((p) => memberName(p.name) === null)) {
      return [{ form: 'opaque' }];
    }
    const prop = options.properties.find((p) => memberName(p.name) === 'base');
    if (prop !== undefined) {
      if (!ts.isPropertyAssignment(prop) || !ts.isStringLiteralLike(prop.initializer)) {
        return [{ form: 'opaque' }];
      }
      base = prop.initializer.text;
    }
  }
  const list = patterns === undefined ? [] : ts.isArrayLiteralExpression(patterns) ? [...patterns.elements] : [patterns];
  const texts = list.flatMap((e) => (ts.isStringLiteralLike(e) ? [e.text] : []));
  if (list.length === 0 || texts.length !== list.length) {
    return [{ form: 'opaque' }];
  }
  return texts.filter((t) => !t.startsWith('!')).map((pattern) => ({ form: 'glob', pattern, base }));
}

/**
 * What an `import.meta.glob` call loads with its importer (GM8a D12): `none` for a lazy glob (an `import()` per match),
 * `strings` for an eager glob whose `query` or `as` asks for a `url` or `raw` string, `modules` for any other eager one
 * (a module with another query still loads); `unknown` when the options are no object literal (Vite refuses that, and
 * `import-outside-src` refuses the call as opaque). An `eager` that is no literal `false` counts as eager.
 */
function globLoad(call: ts.CallExpression): 'none' | 'strings' | 'modules' | 'unknown' {
  const options = call.arguments[1];
  if (options === undefined) {
    return 'none';
  }
  if (!ts.isObjectLiteralExpression(options)) {
    return 'unknown';
  }
  const option = (name: string): ts.ObjectLiteralElementLike | undefined =>
    options.properties.find((p) => memberName(p.name) === name);
  const eager = option('eager');
  const literalFalse = eager !== undefined && ts.isPropertyAssignment(eager) && eager.initializer.kind === ts.SyntaxKind.FalseKeyword;
  if (eager === undefined || literalFalse) {
    return 'none';
  }
  const asks = [option('query'), option('as')].some((p) => {
    if (p === undefined || !ts.isPropertyAssignment(p) || !ts.isStringLiteralLike(p.initializer)) {
      return false;
    }
    const query = new URLSearchParams(p.initializer.text.replace(/^\?/, ''));
    return query.has('url') || query.has('raw');
  });
  return asks ? 'strings' : 'modules';
}

/**
 * The URL a glob's `./` or `../` head resolves against, as Vite's `toAbsoluteGlob`: `base` (a `/` base from the project
 * root, a relative one from the importer) or the importer.
 */
function globBaseUrl(file: string, base: string | null): string {
  const from = `file:///src/${file}`;
  if (base === null) {
    return from;
  }
  const dir = base.endsWith('/') ? base : `${base}/`;
  return new URL(dir, dir.startsWith('/') ? 'file:///' : from).href;
}

/**
 * A glob as Vite's `toAbsoluteGlob` reads it: its static directory (the pattern before its first `*`, `?`, `[` or `{`,
 * up to its last `/`) resolved from the project root (a `/` head) or from `globBaseUrl` (a `./` or `../` head), as a
 * src/-relative directory; and the rest of the pattern as written. Undefined for any other head, or a directory
 * outside src/ (`import-outside-src` refuses both).
 */
function splitGlob(
  file: string,
  o: { readonly pattern: string; readonly base: string | null },
): { dir: string; rest: string } | undefined {
  const wild = o.pattern.search(/[*?[{]/);
  const head = wild < 0 ? o.pattern : o.pattern.slice(0, wild);
  const raw = head.slice(0, head.lastIndexOf('/') + 1);
  const relative = raw.startsWith('./') || raw.startsWith('../');
  if (!raw.startsWith('/') && !relative) {
    return undefined;
  }
  const path = new URL(raw, relative ? globBaseUrl(file, o.base) : 'file:///').pathname;
  return path.startsWith('/src/') ? { dir: path.slice('/src/'.length), rest: o.pattern.slice(raw.length) } : undefined;
}

/**
 * What a node can make Vite load: a static import (not `import type`), an export-from (not `export type`), a dynamic
 * `import()`, `import.meta.glob`, or `new URL(…, import.meta.url)`; nothing for any other node.
 */
function importOrigins(node: ts.Node): readonly Origin[] {
  if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
    const typeOnly = node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword;
    return typeOnly ? [] : [{ form: 'path', spec: node.moduleSpecifier.text }];
  }
  if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
    return node.isTypeOnly ? [] : [{ form: 'path', spec: node.moduleSpecifier.text }];
  }
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    return [dynamicOrigin(node.arguments[0])];
  }
  if (ts.isCallExpression(node) && isImportMeta(node.expression, 'glob')) {
    return globOrigins(node);
  }
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'URL') {
    const [spec, base] = node.arguments ?? [];
    if (base === undefined || !isImportMeta(base, 'url')) {
      return []; // a URL against another base is no asset reference
    }
    if (spec !== undefined && ts.isStringLiteralLike(spec)) {
      return [{ form: 'path', spec: spec.text }];
    }
    if (spec !== undefined && ts.isTemplateExpression(spec)) {
      return [{ form: 'glob', pattern: expressionGlob(spec), base: null }];
    }
    return [{ form: 'opaque' }];
  }
  return [];
}

/** Under /src/ once resolved against `from` (a file: URL), as `ui-imports` resolves a specifier. */
function underSrc(spec: string, from: string): boolean {
  return new URL(spec, from).pathname.startsWith('/src/');
}

/** A URL scheme head: `file:`, `data:`, `virtual:`, and a Windows drive (`C:`), which parses as one. */
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Whether an origin can load a file outside src/. A path resolves from the importer (a `#` head is a package import
 * map, and a URL scheme or a drive letter names no file under src/: both refused); a bare specifier is a package. A
 * glob resolves as Vite's `toAbsoluteGlob`: `/` from the project root, `./` or `../` from `base` (a `/` base from the
 * root, a relative one from the importer) or the importer. Its static directory (the head before the first `*`, `?`,
 * `[` or `{`, up to its last `/`) must lie under src/, and no `..` may follow the first wildcard; any other head is
 * refused. An opaque reference is refused.
 */
function reachesOutsideSrc(file: string, o: Origin): boolean {
  const from = `file:///src/${file}`;
  switch (o.form) {
    case 'opaque':
      return true;
    case 'path':
      if (o.spec.startsWith('#') || URL_SCHEME.test(o.spec)) {
        return true;
      }
      return (o.spec.startsWith('.') || o.spec.startsWith('/')) && !underSrc(o.spec, from);
    case 'glob': {
      const wild = o.pattern.search(/[*?[{]/);
      const head = wild < 0 ? o.pattern : o.pattern.slice(0, wild);
      const dir = head.slice(0, head.lastIndexOf('/') + 1);
      if (o.pattern.slice(dir.length).split('/').includes('..')) {
        return true;
      }
      if (dir.startsWith('/')) {
        return !underSrc(dir, 'file:///');
      }
      if (!dir.startsWith('./') && !dir.startsWith('../')) {
        return true; // empty, `**`, `#` or a bare name: Vite hands it to resolveId
      }
      return !underSrc(dir, globBaseUrl(file, o.base));
    }
    default: {
      const unhandled: never = o;
      throw new Error(`invariant: unhandled origin ${String(unhandled)}`);
    }
  }
}

/**
 * What a style body can make Vite load: `@import '<s>'`, and `url(<s>)` (with `@import url(<s>)`), quoted or not; and
 * each quoted option of an `image-set(...)` (`imageSetStrings`).
 */
const CSS_REFERENCES: readonly RegExp[] = [/@import\s+(['"])(.*?)\1/g, /\burl\(\s*(['"]?)(.*?)\1\s*\)/g];
/** A reference that loads no file of the tree: inline data, a web URL, an SVG fragment. */
const CSS_NO_FILE = /^(?:data:|https?:|#)/i;
const CSS_IMAGE_SET = /(?:-webkit-)?image-set\(/gi;

/**
 * The quoted string options of every `image-set(...)` and `-webkit-image-set(...)` of a style body, each read to the
 * balancing `)`, with the index of its quote. A string inside a nested `url(...)` is that pattern's, so none is judged
 * twice.
 */
function imageSetStrings(style: string): Array<{ spec: string; index: number }> {
  const out: Array<{ spec: string; index: number }> = [];
  for (const m of style.matchAll(CSS_IMAGE_SET)) {
    let depth = 1;
    // The depth at which a nested url( opened, while inside it.
    let inUrl: number | null = null;
    for (let i = m.index + m[0].length; i < style.length && depth > 0; i++) {
      const ch = style[i];
      if (ch === '"' || ch === "'") {
        const end = style.indexOf(ch, i + 1);
        if (end === -1) {
          break;
        }
        if (inUrl === null) {
          out.push({ spec: style.slice(i + 1, end), index: i });
        }
        i = end;
      } else if (ch === '(') {
        depth++;
        if (inUrl === null && /(?:^|[^\w-])url\s*$/i.test(style.slice(Math.max(0, i - 8), i))) {
          inUrl = depth;
        }
      } else if (ch === ')') {
        if (inUrl === depth) {
          inUrl = null;
        }
        depth--;
      }
    }
  }
  return out;
}

/** The CSS references of a .svelte / .html style body (comments blanked), judged like an import path. */
function scanStyleReferences(file: string, style: string, out: Violation[]): void {
  if (!applies('import-outside-src', file)) {
    return;
  }
  const judge = (raw: string, index: number): void => {
    const spec = raw.trim();
    if (spec === '' || CSS_NO_FILE.test(spec)) {
      return;
    }
    // CSS reads a bare `x.png` relative to the stylesheet, as Vite resolves it.
    const path = spec.startsWith('.') || spec.startsWith('/') || URL_SCHEME.test(spec) ? spec : `./${spec}`;
    if (reachesOutsideSrc(file, { form: 'path', spec: path })) {
      out.push({ rule: 'import-outside-src', file, ...lineAt(style, index) });
    }
  };
  for (const re of CSS_REFERENCES) {
    for (const m of style.matchAll(re)) {
      judge(m[2] ?? '', m.index);
    }
  }
  for (const s of imageSetStrings(style)) {
    judge(s.spec, s.index);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The real tree

function loadSources(): Record<string, string> {
  // `?raw` returns the file text before any plugin transform (vite-plugin-svelte skips plain `?raw` requests).
  const raw = import.meta.glob<string>(['./**/*.ts', './**/*.svelte', '!./**/*.test.ts'], {
    query: '?raw',
    import: 'default',
    eager: true,
  });
  const out: Record<string, string> = {};
  for (const [key, text] of Object.entries(raw)) {
    out[key.replace(/^\.\//, '')] = text;
  }
  return out;
}

const SOURCES = loadSources();
const TREE: Record<string, string> = { ...SOURCES, [INDEX_HTML]: indexHtml };

/** The whole-tree tests' limit: the 5 s default tripped under load (RULINGS 45: a tree scan took 5.7 s). */
const TREE_TIMEOUT_MS = 30_000;

let treeScan: readonly Violation[] | null = null;
/** The real tree's violations: one AST pass, shared by every whole-tree test. */
function treeViolations(): readonly Violation[] {
  treeScan ??= violations(TREE);
  return treeScan;
}

test('arch: scans raw sources', () => {
  const keys = Object.keys(SOURCES);
  expect(keys).toContain('main.ts');
  expect(keys).toContain('ui/App.svelte');
  expect(keys.filter((key) => key.endsWith('.test.ts'))).toEqual([]);
  const app = SOURCES['ui/App.svelte'] ?? '';
  expect(app).toContain('<style');
  expect(app).not.toContain('svelte/internal');
  expect(indexHtml).toContain('telegram-web-app.js');
}, TREE_TIMEOUT_MS);

test('arch: forbidden patterns', () => {
  expect(treeViolations().filter((v) => GROUP[v.rule] === 'pattern')).toEqual([]);
}, TREE_TIMEOUT_MS);

test('arch: import boundaries', () => {
  expect(treeViolations().filter((v) => GROUP[v.rule] === 'boundary')).toEqual([]);
}, TREE_TIMEOUT_MS);

test('arch: pure world modules', () => {
  // Non-vacuous: the layer's files are scanned, so an empty or renamed tree cannot pass.
  const keys = Object.keys(SOURCES);
  for (const file of PURE_WORLD_FILES) {
    expect(keys, file).toContain(file);
  }
  expect(treeViolations().filter((v) => GROUP[v.rule] === 'pure')).toEqual([]);
}, TREE_TIMEOUT_MS);

/**
 * The lazy components on the tree: the puzzle families, the puzzle host, LX's explore UI (LX Q5) and the in-play
 * overlays (lever O5).
 */
const LAZY_COMPONENTS = [
  'puzzles/ui/ButtonDevice.svelte',
  'puzzles/ui/CodeLock.svelte',
  'puzzles/ui/GridPuzzle.svelte',
  'puzzles/ui/LeverDevice.svelte',
  'puzzles/ui/OrderPuzzle.svelte',
  'puzzles/ui/PathPuzzle.svelte',
  'ui/puzzles/PuzzleHost.svelte',
  'ui/puzzles/HintLadder.svelte',
  'ui/explore/ExploreView.svelte',
  'ui/explore/Inventory.svelte',
  'ui/explore/DocumentReader.svelte',
  'ui/explore/LockPanel.svelte',
  'ui/explore/Ribbon.svelte',
  'cues/stage/CueStage.svelte',
  'ui/overlays/Backlog.svelte',
  'ui/overlays/Menu.svelte',
  'ui/overlays/SaveLoad.svelte',
  'ui/overlays/Settings.svelte',
] as const;

/** The files under a lazy directory that a source's literal `import()` calls load. */
function dynamicLazyTargets(file: string, text: string): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const o = dynamicOrigin(node.arguments[0]);
      const target = o.form === 'path' ? new URL(o.spec, `file:///src/${file}`).pathname.slice('/src/'.length) : '';
      if (lazyDirOf(target) !== undefined) {
        out.push(target);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS));
  return out.sort();
}

test('arch: lazy ui only by dynamic import', () => {
  // Non-vacuous: the lazy components are scanned, and the allow side is exercised by registry.ts's import() calls
  // and PuzzleHost's static import of HintLadder from its own directory.
  const keys = Object.keys(SOURCES);
  for (const file of LAZY_COMPONENTS) {
    expect(keys, file).toContain(file);
    // The list names only files the rule treats as lazy.
    expect(lazyDirOf(file), file).toBeDefined();
  }
  // One `import()` per component: `levers` and `setting` share LeverDevice's loader, and `sequence` and `ritual`
  // ButtonDevice's, so each is listed once.
  expect(dynamicLazyTargets('puzzles/registry.ts', SOURCES['puzzles/registry.ts'] ?? '')).toEqual([
    'puzzles/ui/ButtonDevice.svelte',
    'puzzles/ui/CodeLock.svelte',
    'puzzles/ui/GridPuzzle.svelte',
    'puzzles/ui/LeverDevice.svelte',
    'puzzles/ui/OrderPuzzle.svelte',
    'puzzles/ui/PathPuzzle.svelte',
  ]);
  // The meta chunks (RULINGS 105): boot imports the controller, the controller its overlays, each by `import()`.
  expect(dynamicLazyTargets('app/boot.ts', SOURCES['app/boot.ts'] ?? '')).toEqual(['app/meta.ts']);
  // The controller also loads the purchase flow at a pack Buy, and the game at the paywall (lever P); the game loads
  // the in-play overlays' barrel after the first line and at a Menu or Backlog tap (lever O5).
  expect(dynamicLazyTargets('app/meta.ts', SOURCES['app/meta.ts'] ?? '')).toEqual(['purchase/flow.ts', 'ui/meta/index.ts']);
  expect(dynamicLazyTargets('app/game.ts', SOURCES['app/game.ts'] ?? '')).toEqual(['purchase/flow.ts', 'ui/overlays/index.ts']);
  // `rules-lazy`'s allow side on the tree: the explore controller, its one importer, loads both rules files.
  expect(staticTargets('explore/controller.ts', SOURCES['explore/controller.ts'] ?? '')).toEqual(
    expect.arrayContaining(['mechanics/rules/core.ts', 'mechanics/rules/search.ts']),
  );
  expect(treeViolations().filter((v) => GROUP[v.rule] === 'lazy')).toEqual([]);
}, TREE_TIMEOUT_MS);

// RULINGS 137: the meta routes, their decoders, the controller and its services load with the controller's lazy chunk,
// never with the entry. The `lazy-ui` rule cannot say this: it allows a static import into a lazy scope only from the
// same directory, while the controller's chunk spans app/meta.ts, meta/ and api/meta.ts, which import each other. The
// invariant is a property of the whole graph: no meta module is in the entry's static closure.
// Its reach (GM8a D12, A11): the walk reads the import and export declarations and the eager module globs (`globLoad`
// `modules`, wherever the call sits), each expanded against the tree; a glob it cannot expand is an unresolved target,
// so the walk never passes by losing its way. An eager `?url` or `?raw` glob loads a string per match and no module,
// and `import()` and a lazy glob are chunk boundaries: none is followed. The budget's entry row measures the bytes.

/** The entry module: index.html's `<script type="module" src="/src/main.ts">`. */
const ENTRY_ROOT = 'main.ts';
/** The modules only the meta controller's lazy chunk loads (RULINGS 105, 137). */
const META_ONLY_FILES = ['app/meta.ts', 'api/meta.ts'] as const;
const META_ONLY_DIRS = ['meta/', 'ui/meta/'] as const;

function isMetaOnly(file: string): boolean {
  return META_ONLY_FILES.some((meta) => meta === file) || META_ONLY_DIRS.some((dir) => file.startsWith(dir));
}

/**
 * The files a source loads with it: its import and export-from declarations except `import type` / `export type`
 * (moduleReference's typeOnly: an inline `{ type X }` keeps the declaration). `import()` is a chunk boundary and is not
 * followed, nor is a package. A relative or /src/ specifier resolves against the file, its `?query` dropped; a .svelte
 * file contributes its script blocks.
 */
function staticTargets(file: string, text: string): string[] {
  const script = file.endsWith('.svelte') ? splitDocument(text).script : text;
  const sf = ts.createSourceFile(file, script, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const out: string[] = [];
  for (const node of sf.statements) {
    const ref = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? moduleReference(node) : undefined;
    if (ref === undefined || ref.typeOnly || !(ref.spec.startsWith('.') || ref.spec.startsWith('/'))) {
      continue;
    }
    const path = new URL(ref.spec, `file:///src/${file}`).pathname;
    out.push(path.startsWith('/src/') ? path.slice('/src/'.length) : path);
  }
  return out;
}

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A glob's rest (`splitGlob`) as a pattern over the src/-relative paths under its directory: `**` (`**\/` any number of
 * directories), `*` and `?` within one name, `{a,b}` one level deep; null for a class (`[`), a nested or open brace,
 * or a `..` segment, which the walk does not expand.
 */
function globRegex(dir: string, rest: string): RegExp | null {
  if (rest.includes('[') || rest.split('/').includes('..')) {
    return null;
  }
  let out = '';
  let brace = false;
  for (let i = 0; i < rest.length; i++) {
    const c = rest.charAt(i);
    if (rest.startsWith('**/', i)) {
      out += '(?:.*/)?';
      i += 2;
    } else if (rest.startsWith('**', i)) {
      out += '.*';
      i += 1;
    } else if (c === '*') {
      out += '[^/]*';
    } else if (c === '?') {
      out += '[^/]';
    } else if (c === '{') {
      if (brace) {
        return null;
      }
      brace = true;
      out += '(?:';
    } else if (c === '}' && brace) {
      brace = false;
      out += ')';
    } else if (c === ',' && brace) {
      out += '|';
    } else {
      out += escapeRegex(c);
    }
  }
  return brace ? null : new RegExp(`^${escapeRegex(dir)}${out}$`);
}

/**
 * The files of `files` a source's eager module globs load with it (`globLoad` `modules`, any call in the script, as
 * Vite hoists each to static imports), in path order; and each such glob the walk cannot expand (no literal pattern,
 * no src/ head, or a form `globRegex` refuses), named `<file>: import.meta.glob('<pattern>')`.
 */
function eagerGlobTargets(
  files: Readonly<Record<string, string>>,
  file: string,
): { targets: string[]; unread: string[] } {
  const text = files[file] ?? '';
  const script = file.endsWith('.svelte') ? splitDocument(text).script : text;
  const sf = ts.createSourceFile(file, script, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const targets: string[] = [];
  const unread: string[] = [];
  const paths = Object.keys(files).sort();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isImportMeta(node.expression, 'glob')) {
      const load = globLoad(node);
      for (const o of load === 'modules' || load === 'unknown' ? globOrigins(node) : []) {
        const split = o.form === 'glob' ? splitGlob(file, o) : undefined;
        const match = split === undefined ? null : globRegex(split.dir, split.rest);
        if (match === null) {
          unread.push(`${file}: import.meta.glob(${o.form === 'glob' ? `'${o.pattern}'` : '…'})`);
        } else {
          targets.push(...paths.filter((path) => match.test(path) && !targets.includes(path)));
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { targets, unread };
}

/**
 * The source a target names, as the bundler resolves it (like ui/meta/meta.svelte.test.ts's `sourceOf`): the file
 * itself, `x.js` or an extensionless `x` as `x.ts`, a directory as its `index.ts`. So `'../api/meta'` is reported on
 * its meta chain like `'../api/meta.ts'`, not only as an unresolved target.
 */
function sourceIn(files: Readonly<Record<string, string>>, target: string): string | undefined {
  const stem = target.replace(/\/$/, '').replace(/\.js$/, '');
  return [target, stem, `${stem}.ts`, `${stem}/index.ts`].find((file) => Object.hasOwn(files, file));
}

/**
 * A breadth-first walk over the static value edges from `root` (ENTRY_ROOT unless named), the eager module globs'
 * matches among them (`eagerGlobTargets`): each reached file with the file that first reached it (null for the root),
 * and every relative target that names no source of `files` and every eager glob the walk cannot expand.
 */
function entryClosure(
  files: Readonly<Record<string, string>>,
  root: string = ENTRY_ROOT,
): {
  reached: ReadonlyMap<string, string | null>;
  unresolved: readonly string[];
} {
  const reached = new Map<string, string | null>();
  const unresolved: string[] = [];
  if (!Object.hasOwn(files, root)) {
    return { reached, unresolved: [root] };
  }
  reached.set(root, null);
  const queue = [root];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    const globs = eagerGlobTargets(files, file);
    unresolved.push(...globs.unread);
    for (const target of [...staticTargets(file, files[file] ?? ''), ...globs.targets]) {
      const source = sourceIn(files, target);
      if (source === undefined) {
        unresolved.push(target);
      } else if (!reached.has(source)) {
        reached.set(source, file);
        queue.push(source);
      }
    }
  }
  return { reached, unresolved };
}

/** The chain the entry reaches a file by: 'main.ts -> app/boot.ts -> api/meta.ts'. */
function pathTo(reached: ReadonlyMap<string, string | null>, file: string): string {
  const chain = [file];
  for (let from = reached.get(file); typeof from === 'string'; from = reached.get(from)) {
    chain.unshift(from);
  }
  return chain.join(' -> ');
}

/** The entry's chain to each meta-only module it holds statically: [] while the split holds. */
function metaChains(reached: ReadonlyMap<string, string | null>): string[] {
  return [...reached.keys()].filter(isMetaOnly).map((file) => pathTo(reached, file));
}

test('arch: the entry closure holds no meta module', () => {
  // Non-vacuous: the walk starts where index.html does; it reaches the entry's known modules through .ts and .svelte
  // edges; it stops at `import()` and `import type` (app/engine.ts is both: boot.ts import()s it, ui/state.svelte.ts
  // imports its types); it resolves every edge; and the meta modules it must not reach are scanned.
  expect(indexHtml).toContain('src="/src/main.ts"');
  const { reached, unresolved } = entryClosure(SOURCES);
  for (const file of ['main.ts', 'app/boot.ts', 'ui/App.svelte', 'api/endpoints.ts', 'api/decode.ts', 'api/http.ts']) {
    expect(reached.has(file), file).toBe(true);
  }
  expect(reached.has('app/engine.ts')).toBe(false);
  const keys = Object.keys(SOURCES);
  const metaModules = ['app/meta.ts', 'api/meta.ts', 'meta/card.ts', 'meta/social.ts', 'meta/wallet.ts'];
  for (const file of [...metaModules, 'ui/meta/index.ts']) {
    expect(keys, file).toContain(file);
    expect(isMetaOnly(file), file).toBe(true);
  }
  expect(unresolved).toEqual([]);
  expect(metaChains(reached)).toEqual([]);
}, TREE_TIMEOUT_MS);

test('arch: entry closure fixtures', () => {
  type Case = readonly [label: string, files: Readonly<Record<string, string>>, chains: readonly string[]];
  const meta = 'export const createMetaEndpoints = 1;\nexport const metaError = 2;\nexport type MetaError = string;';
  const walk = (files: Readonly<Record<string, string>>): { chains: string[]; unresolved: readonly string[] } => {
    const { reached, unresolved } = entryClosure({ 'main.ts': "import { startApp } from './app/boot.ts';", ...files });
    return { chains: metaChains(reached), unresolved };
  };
  /** A tree whose boot.ts is `source` and whose api/meta.ts exists. */
  const boot = (source: string): Readonly<Record<string, string>> => ({ 'app/boot.ts': source, 'api/meta.ts': meta });
  const toMeta = ['main.ts -> app/boot.ts -> api/meta.ts'];
  const red: readonly Case[] = [
    ['R1 a static import', boot("import { createMetaEndpoints } from '../api/meta.ts';"), toMeta],
    [
      'R2 a re-export in an entry module',
      {
        ...boot("import { createEndpoints } from '../api/endpoints.ts';"),
        'api/endpoints.ts': "export { createMetaEndpoints } from './meta.ts';\nexport const createEndpoints = 1;",
      },
      ['main.ts -> app/boot.ts -> api/endpoints.ts -> api/meta.ts'],
    ],
    [
      'R3 through a meta service',
      {
        ...boot("import { card } from '../meta/card.ts';"),
        'meta/card.ts': "import { metaError } from '../api/meta.ts';\nexport const card = metaError;",
      },
      ['main.ts -> app/boot.ts -> meta/card.ts', 'main.ts -> app/boot.ts -> meta/card.ts -> api/meta.ts'],
    ],
    ['R4 an inline type specifier', boot("import { type MetaError } from '../api/meta.ts';"), toMeta],
    [
      'R5 a component script',
      {
        'main.ts': "import App from './ui/App.svelte';",
        'ui/App.svelte':
          "<script lang=\"ts\">\n  import { metaError } from '../api/meta.ts';\n</script>\n<p>{metaError}</p>",
        'api/meta.ts': meta,
      },
      ['main.ts -> ui/App.svelte -> api/meta.ts'],
    ],
    // The bundler resolves these forms to api/meta.ts too (allowImportingTsExtensions, moduleResolution bundler).
    ['R7 a .js specifier', boot("import { metaError } from '../api/meta.js';"), toMeta],
    ['R8 an extensionless specifier', boot("import { metaError } from '../api/meta';"), toMeta],
    [
      'R9 a directory specifier',
      { 'app/boot.ts': "import { x } from '../ui/meta';", 'ui/meta/index.ts': 'export const x = 1;' },
      ['main.ts -> app/boot.ts -> ui/meta/index.ts'],
    ],
    ['R10 a side-effect import', boot("import '../api/meta.ts';"), toMeta],
    ['R11 export star', boot("export * from '../api/meta.ts';"), toMeta],
    ['R12 a /src/ specifier with a query', boot("import { metaError } from '/src/api/meta.ts?v=1';"), toMeta],
    // GM8a D12 (A11): an eager module glob loads each match with its importer, wherever the call sits.
    ['R13 an eager module glob', boot("export function routes() {\n  return import.meta.glob('../api/*.ts', { eager: true });\n}"), toMeta],
    ['R15 an eager ** glob from the root', boot("const m = import.meta.glob('/src/**/meta.ts', { eager: true });"), toMeta],
    ['R16 an eager glob with a brace and a ?', boot("const m = import.meta.glob('../{api,meta}/me?a.ts', { eager: true });"), toMeta],
  ];
  for (const [label, files, chains] of red) {
    expect(walk(files), label).toEqual({ chains, unresolved: [] });
  }
  // R6: an edge to no source is reported, so a walk cannot pass by losing its way.
  expect(walk({ 'app/boot.ts': "import { x } from './missing.ts';" }), 'R6 a missing target').toEqual({
    chains: [],
    unresolved: ['app/missing.ts'],
  });
  // R14: an eager glob the walk cannot expand (a class, or a pattern that is no literal) is reported the same way.
  expect(walk(boot("const m = import.meta.glob('../api/[a-z]*.ts', { eager: true });")), 'R14 an unread glob').toEqual({
    chains: [],
    unresolved: ["app/boot.ts: import.meta.glob('../api/[a-z]*.ts')"],
  });
  expect(walk(boot('const m = import.meta.glob(API, { eager: true });')), 'R14 an opaque glob').toEqual({
    chains: [],
    unresolved: ['app/boot.ts: import.meta.glob(…)'],
  });
  expect(walk(boot("const m = import.meta.glob('../api/*.ts', OPTIONS);")), 'R14 opaque options').toEqual({
    chains: [],
    unresolved: ['app/boot.ts: import.meta.glob(…)'],
  });
  const allow: readonly Case[] = [
    [
      'A1 the controller by import(), the routes statically from it',
      {
        ...boot("export const m = import('./meta.ts');"),
        'app/meta.ts': "export { createMetaEndpoints } from '../api/meta.ts';",
      },
      [],
    ],
    [
      'A2 type-only imports',
      {
        ...boot(
          "import type { MetaError } from '../api/meta.ts';\nexport type { FriendHandle } from '../api/meta.ts';\n" +
            "type MetaModule = typeof import('./meta.ts');",
        ),
        'app/meta.ts': "export { createMetaEndpoints } from '../api/meta.ts';",
      },
      [],
    ],
    [
      'A3 a meta module nothing in the closure reaches',
      { ...boot('export const x = 1;'), 'meta/wallet.ts': "import { metaError } from '../api/meta.ts';" },
      [],
    ],
    // GM8a D12 (A11): a lazy glob is an `import()` per match; an eager `?url` glob loads a string per match, no module.
    ['A4 a lazy glob', boot("const m = import.meta.glob('../api/*.ts');"), []],
    ['A5 an eager url glob', boot("const m = import.meta.glob('../api/*.ts', { eager: true, query: '?url', import: 'default' });"), []],
    [
      'A6 options with no eager, and eager false',
      boot("const m = import.meta.glob('../api/*.ts', { import: 'default' });\nconst n = import.meta.glob('../api/*.ts', { eager: false });"),
      [],
    ],
    // A `*` stays in one directory: from the root it matches main.ts, never api/meta.ts.
    ['A7 an eager glob one level above the meta module', boot("const m = import.meta.glob('../*.ts', { eager: true });"), []],
  ];
  for (const [label, files, chains] of allow) {
    expect(walk(files), label).toEqual({ chains, unresolved: [] });
  }
});

// RULINGS 158 (L1): the save service and its pending cache load with the engine chunk (app/engine.ts is their one value
// importer); the entry reads only `summaryOf`, from saves/summary.ts. A static edge from any entry module back to
// either file - a value import, an inline type specifier, a re-export through the split module - puts its target, and
// that file's own static imports, into the entry chunk again with `check` green (an edge to the pending cache alone
// brings that one file back, fixture S3), so the invariant is stated on the same walk as the meta split above.

/** The save modules only the engine chunk loads (RULINGS 158). */
const ENGINE_SAVE_FILES = ['saves/service.ts', 'saves/pending.ts'] as const;

/** The entry's chain to each engine-only save module it holds statically: [] while the split holds. */
function saveChains(reached: ReadonlyMap<string, string | null>): string[] {
  return ENGINE_SAVE_FILES.filter((file) => reached.has(file)).map((file) => pathTo(reached, file));
}

test('arch: the entry closure holds no save service module', () => {
  // Non-vacuous: the walk reaches boot and stops at its `import()` of the engine; both save modules exist and are live
  // on the engine's side (the engine imports the service, the service its pending cache); every edge resolves; and the
  // split's own module is on the entry, straight from boot.
  const { reached, unresolved } = entryClosure(SOURCES);
  expect(reached.has('app/boot.ts')).toBe(true);
  expect(reached.has('app/engine.ts')).toBe(false);
  expect(reached.has('app/game.ts')).toBe(false);
  const keys = Object.keys(SOURCES);
  for (const file of ENGINE_SAVE_FILES) {
    expect(keys, file).toContain(file);
  }
  expect(staticTargets('app/engine.ts', SOURCES['app/engine.ts'] ?? '')).toContain('saves/service.ts');
  expect(staticTargets('saves/service.ts', SOURCES['saves/service.ts'] ?? '')).toContain('saves/pending.ts');
  expect(unresolved).toEqual([]);
  expect(saveChains(reached)).toEqual([]);
  expect(reached.get('saves/summary.ts')).toBe('app/boot.ts');
}, TREE_TIMEOUT_MS);

test('arch: entry closure save service fixtures', () => {
  type Case = readonly [label: string, files: Readonly<Record<string, string>>, chains: readonly string[]];
  const walk = (files: Readonly<Record<string, string>>): { chains: string[]; unresolved: readonly string[] } => {
    const { reached, unresolved } = entryClosure({ 'main.ts': "import { startApp } from './app/boot.ts';", ...files });
    return { chains: saveChains(reached), unresolved };
  };
  // The save modules as the split leaves them: the service value-imports its pending cache and the summary; the
  // pending cache names the service's types only.
  const service =
    "import { createPendingStore } from './pending.ts';\nimport { summaryOf } from './summary.ts';\n" +
    'export type SaveState = string;\nexport type SaveWrite = string;\nexport type ManualSlot = string;\n' +
    'export const createSaveService = [createPendingStore, summaryOf];';
  const saves: Readonly<Record<string, string>> = {
    'saves/service.ts': service,
    'saves/pending.ts':
      "import type { SaveWrite } from './service.ts';\nexport type DeviceStore = SaveWrite;\n" +
      'export const createPendingStore = 1;',
    'saves/summary.ts': 'export const summaryOf = 1;',
  };
  /** A tree whose boot.ts is `source`, beside the save modules. */
  const boot = (source: string): Readonly<Record<string, string>> => ({ ...saves, 'app/boot.ts': source });
  const viaBoot = [
    'main.ts -> app/boot.ts -> saves/service.ts',
    'main.ts -> app/boot.ts -> saves/service.ts -> saves/pending.ts',
  ];
  const red: readonly Case[] = [
    [
      "S1 the named mutation's shape",
      {
        ...boot("import { summaryOf } from '../saves/service.ts';"),
        'saves/service.ts': `${service}\nexport { summaryOf } from './summary.ts';`,
      },
      viaBoot,
    ],
    ['S2 an inline type specifier', boot("import { type SaveState } from '../saves/service.ts';"), viaBoot],
    [
      'S3 the pending cache alone',
      boot("import { type DeviceStore } from '../saves/pending.ts';"),
      ['main.ts -> app/boot.ts -> saves/pending.ts'],
    ],
    [
      'S4 through the split module',
      {
        ...boot("import { summaryOf } from '../saves/summary.ts';"),
        'saves/summary.ts': "export const summaryOf = 1;\nexport { createSaveService } from './service.ts';",
      },
      [
        'main.ts -> app/boot.ts -> saves/summary.ts -> saves/service.ts',
        'main.ts -> app/boot.ts -> saves/summary.ts -> saves/service.ts -> saves/pending.ts',
      ],
    ],
    [
      'S5 a component script',
      {
        ...saves,
        'main.ts': "import App from './ui/App.svelte';",
        'ui/App.svelte':
          "<script lang=\"ts\">\n  import { createSaveService } from '../saves/service.ts';\n</script>\n" +
          '<p>{createSaveService.length}</p>',
      },
      [
        'main.ts -> ui/App.svelte -> saves/service.ts',
        'main.ts -> ui/App.svelte -> saves/service.ts -> saves/pending.ts',
      ],
    ],
  ];
  for (const [label, files, chains] of red) {
    expect(walk(files), label).toEqual({ chains, unresolved: [] });
  }
  const allow: readonly Case[] = [
    [
      'B1 the split: the summary statically, the service from the engine by import()',
      {
        ...boot("import { summaryOf } from '../saves/summary.ts';\nexport const engine = import('./engine.ts');"),
        'app/engine.ts':
          "import { createSaveService } from '../saves/service.ts';\nexport const e = createSaveService;",
      },
      [],
    ],
    [
      'B2 type-only imports',
      {
        ...boot(
          "import type { SaveWrite } from '../saves/service.ts';\n" +
            "export type { ManualSlot } from '../saves/service.ts';\n" +
            "import { createStatsReporter } from '../stats/reporter.ts';",
        ),
        'stats/reporter.ts':
          "import type { DeviceStore } from '../saves/pending.ts';\nexport const createStatsReporter = 1;",
      },
      [],
    ],
  ];
  for (const [label, files, chains] of allow) {
    expect(walk(files), label).toEqual({ chains, unresolved: [] });
  }
});

// Lever P (RULINGS 201, 209): the purchase flow loads by `import()` when a paywall opens (app/game.ts) and at a pack Buy
// (app/meta.ts), so the engine chunk does not carry it. `lazy-ui` reports a static value import of it by its exact path
// only; this walk from the engine resolves extensionless, `.js` and directory specifiers too, as the bundler does.

/** The engine chunk's root module: boot.ts import()s it. */
const ENGINE_ROOT = 'app/engine.ts';
/** The purchase flow's module (lever P), a lazy root file. */
const PURCHASE_FLOW = 'purchase/flow.ts';

/** The engine's chain to the purchase flow when it holds the flow statically: [] while the lever holds. */
function purchaseChains(reached: ReadonlyMap<string, string | null>): string[] {
  return reached.has(PURCHASE_FLOW) ? [pathTo(reached, PURCHASE_FLOW)] : [];
}

test('arch: the engine closure holds no purchase flow', () => {
  // Non-vacuous: the walk from the engine reaches the game and its yields, the flow is a scanned source, every module
  // edge resolves, and the game reaches the flow by `import()`.
  const { reached, unresolved } = entryClosure(SOURCES, ENGINE_ROOT);
  expect(reached.has('app/game.ts')).toBe(true);
  expect(reached.has('app/yields.ts')).toBe(true);
  expect(Object.keys(SOURCES)).toContain(PURCHASE_FLOW);
  expect(unresolved.filter((target) => /\.(?:ts|svelte)$/.test(target))).toEqual([]);
  expect(purchaseChains(reached)).toEqual([]);
  expect(dynamicLazyTargets('app/game.ts', SOURCES['app/game.ts'] ?? '')).toContain(PURCHASE_FLOW);
  // Fixtures: a value import (extensionless) and an inline `type` keep the edge; `import type` and `import()` do not.
  const flow = 'export const createPurchaseFlow = 1;\nexport type PurchaseFlow = number;';
  const walk = (game: string): string[] =>
    purchaseChains(entryClosure({ 'app/engine.ts': "import './game.ts';", 'app/game.ts': game, 'purchase/flow.ts': flow }, ENGINE_ROOT).reached);
  const chain = ['app/engine.ts -> app/game.ts -> purchase/flow.ts'];
  expect(walk("import { createPurchaseFlow } from '../purchase/flow';"), 'a value import').toEqual(chain);
  expect(walk("import { type PurchaseFlow } from '../purchase/flow.ts';"), 'an inline type').toEqual(chain);
  expect(walk("import type { PurchaseFlow } from '../purchase/flow.ts';\nconst m = import('../purchase/flow.ts');"), 'lazy').toEqual([]);
}, TREE_TIMEOUT_MS);

// Lever O5 (RULINGS 201, 221): the in-play overlays (Menu, Backlog, Settings, Saves) load by `import()` of their barrel
// after the first line's reveal and at a Menu or Backlog tap (app/game.ts), so the engine chunk does not carry them.
// The Paywall and its Terms stay in the engine: when the overlays chunk fails, /terms stays reachable (principle 2).

/** The in-play overlays' directory (lever O5), a lazy directory whose barrel is its chunk's root. */
const OVERLAYS_DIR = 'ui/overlays/';
/** The overlays' barrel: app/game.ts import()s it. */
const OVERLAYS_ROOT = 'ui/overlays/index.ts';
/** The four overlays the barrel re-exports. */
const OVERLAY_COMPONENTS = ['Backlog', 'Menu', 'SaveLoad', 'Settings'].map((name) => `${OVERLAYS_DIR}${name}.svelte`);

/** The engine's chain to each overlays module it holds statically: [] while the lever holds. */
function overlayChains(reached: ReadonlyMap<string, string | null>): string[] {
  return [...reached.keys()].filter((file) => file.startsWith(OVERLAYS_DIR)).map((file) => pathTo(reached, file));
}

test('arch: the engine closure holds no in-play overlays', () => {
  // Non-vacuous: the walk from the engine reaches the game and its yields, the four overlays are scanned sources, every
  // module edge resolves, and the game reaches the barrel by `import()`.
  const { reached, unresolved } = entryClosure(SOURCES, ENGINE_ROOT);
  expect(reached.has('app/game.ts')).toBe(true);
  expect(reached.has('app/yields.ts')).toBe(true);
  for (const file of OVERLAY_COMPONENTS) {
    expect(Object.keys(SOURCES), file).toContain(file);
  }
  expect(unresolved.filter((target) => /\.(?:ts|svelte)$/.test(target))).toEqual([]);
  expect(overlayChains(reached)).toEqual([]);
  expect(dynamicLazyTargets('app/game.ts', SOURCES['app/game.ts'] ?? '')).toContain(OVERLAYS_ROOT);
  // Fixtures: a component's value import and the barrel by its directory keep the edges; `import type` and `import()`
  // do not.
  const menu = '<script lang="ts">\n  const title = 1;\n</script>\n<p>{title}</p>';
  const barrel = "export { default as Menu } from './Menu.svelte';";
  const walk = (engine: string): string[] =>
    overlayChains(entryClosure({ 'app/engine.ts': engine, 'ui/overlays/index.ts': barrel, 'ui/overlays/Menu.svelte': menu }, ENGINE_ROOT).reached);
  expect(walk("import Menu from '../ui/overlays/Menu.svelte';"), 'a component').toEqual(['app/engine.ts -> ui/overlays/Menu.svelte']);
  expect(walk("import { Menu } from '../ui/overlays';"), 'the barrel').toEqual([
    'app/engine.ts -> ui/overlays/index.ts',
    'app/engine.ts -> ui/overlays/index.ts -> ui/overlays/Menu.svelte',
  ]);
  expect(walk("import type { Menu } from '../ui/overlays/index.ts';\nconst m = import('../ui/overlays/index.ts');"), 'lazy').toEqual([]);
}, TREE_TIMEOUT_MS);

test('arch: the paywall and its terms stay in the engine closure', () => {
  // The engine imports both itself, outside every lazy scope, so a failed overlays chunk leaves the paywall's Terms.
  const { reached } = entryClosure(SOURCES, ENGINE_ROOT);
  for (const file of ['ui/Paywall.svelte', 'ui/Terms.svelte']) {
    expect(reached.get(file), file).toBe(ENGINE_ROOT);
    expect(lazyDirOf(file), file).toBeUndefined();
  }
}, TREE_TIMEOUT_MS);

// GM3u (engine plan 12c GM3u Lock): the mechanics' string table ships with the yields' runtime (its default text of
// a refused use; lever Y moved the body out of the engine) and the explore UI (the ribbon's label), never with the
// entry.

/** The mechanics' string table. */
const MECHANICS_TABLE = 'i18n/mechanics.ts';

/** The chain a walk reaches the mechanics table by: [] while it stays out of that walk. */
function tableChains(reached: ReadonlyMap<string, string | null>): string[] {
  return reached.has(MECHANICS_TABLE) ? [pathTo(reached, MECHANICS_TABLE)] : [];
}

test('arch: the mechanics string table loads with the yield runtime, never with the entry', () => {
  // Non-vacuous: the table is a scanned source, the engine's walk no longer reaches it (the facade holds only the
  // delegate), the runtime's own walk does, and every module edge of the entry's walk resolves.
  expect(Object.keys(SOURCES)).toContain(MECHANICS_TABLE);
  expect(entryClosure(SOURCES, ENGINE_ROOT).reached.has(MECHANICS_TABLE)).toBe(false);
  expect(entryClosure(SOURCES, YIELD_RUNTIME_FILE).reached.get(MECHANICS_TABLE)).toBe(YIELD_RUNTIME_FILE);
  const entry = entryClosure(SOURCES);
  expect(entry.unresolved.filter((target) => /\.(?:ts|svelte)$/.test(target))).toEqual([]);
  expect(tableChains(entry.reached)).toEqual([]);
  // Fixtures: a boot module's value import puts the table in the entry, and its chain is reported; a type import does not.
  const table = "import type { Lang } from './index.ts';\nexport const mechT = (lang: Lang): string => lang;";
  const walk = (boot: string): string[] =>
    tableChains(entryClosure({ 'main.ts': "import './app/boot.ts';", 'app/boot.ts': boot, 'i18n/index.ts': 'export type Lang = string;', 'i18n/mechanics.ts': table }).reached);
  expect(walk("import { mechT } from '../i18n/mechanics.ts';"), 'a value import').toEqual(['main.ts -> app/boot.ts -> i18n/mechanics.ts']);
  expect(walk("import type { MechanicsKey } from '../i18n/mechanics.ts';"), 'a type import').toEqual([]);
}, TREE_TIMEOUT_MS);

// LFL B1 / T4 (RULINGS 149): boot no longer imports the meta controller's chunk after auth, so its after-auth step hands
// the gate what Home and a launch need before the chunk: boot's own stats read (Home's card buttons) and the launch's
// start parameter (an invite imports the chunk at once). Each is one call in `startApp`'s `boot`, and no other test runs
// `startApp`, so the calls are read from the source.

/** The calls boot's after-auth step makes before Home, as `callShape` prints them. */
const BOOT_HAND_OVER = ['gate.stats(api.getStats())', 'gate.launched(tg.startParam())'] as const;

/** An identifier, a property access or a call, without layout or comments; any other expression is `<other>`. */
function callShape(e: ts.Expression): string {
  if (ts.isIdentifier(e)) {
    return e.text;
  }
  if (ts.isPropertyAccessExpression(e)) {
    return `${callShape(e.expression)}.${e.name.text}`;
  }
  if (ts.isCallExpression(e)) {
    return `${callShape(e.expression)}(${e.arguments.map(callShape).join(', ')})`;
  }
  return '<other>';
}

/**
 * What `startApp`'s `boot` does not hand the gate before Home: [] while LFL B1 / T4 hold. Only the arrow's own
 * statements count, in order, up to its first own `showHome(...)` statement: a call in a nested block or function, in a
 * comment, or after Home is no hand-over.
 */
function handOverGaps(text: string): string[] {
  const sf = ts.createSourceFile('app/boot.ts', text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const startApp = sf.statements.find(
    (s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === 'startApp',
  );
  const own: readonly ts.Statement[] = startApp?.body?.statements ?? [];
  const boot = own
    .filter(ts.isVariableStatement)
    .flatMap((s) => [...s.declarationList.declarations])
    .find((d) => ts.isIdentifier(d.name) && d.name.text === 'boot')?.initializer;
  if (boot === undefined || !(ts.isArrowFunction(boot) || ts.isFunctionExpression(boot)) || !ts.isBlock(boot.body)) {
    return ['no boot in startApp'];
  }
  const steps = boot.body.statements.filter(ts.isExpressionStatement).map((s) => callShape(s.expression));
  const home = steps.findIndex((s) => s.startsWith('showHome('));
  if (home < 0) {
    return ['no showHome in boot'];
  }
  const before = steps.slice(0, home);
  return BOOT_HAND_OVER.filter((call) => !before.includes(call));
}

test('arch: boot hands the gate its stats read and the launch parameter before Home', () => {
  // Non-vacuous: boot.ts is scanned, and a source without boot, without Home or without either call is judged red
  // (the fixtures below).
  expect(Object.keys(SOURCES)).toContain('app/boot.ts');
  expect(handOverGaps(SOURCES['app/boot.ts'] ?? '')).toEqual([]);
});

test('arch: boot hand-over fixtures', () => {
  type Case = readonly [label: string, source: string, gaps: readonly string[]];
  /** A startApp whose boot runs `steps`. */
  const app = (steps: string): string =>
    `export function startApp(tg) {\n  const gate = createMetaGate({});\n  const boot = async () => {\n${steps}\n  };\n}`;
  const stats = 'gate.stats(api.getStats())';
  const launched = 'gate.launched(tg.startParam())';
  const red: readonly Case[] = [
    ['R1 no stats read handed', app(`${launched};\nshowHome(d);`), [stats]],
    ['R2 no start parameter handed', app(`${stats};\nshowHome(d);`), [launched]],
    ['R3 both after Home', app(`showHome(d);\n${stats};\n${launched};`), [stats, launched]],
    ['R4 in a comment', app(`// ${stats};\n${launched};\nshowHome(d);`), [stats]],
    ['R5 in a callback', app(`void read.then(() => ${stats});\n${launched};\nshowHome(d);`), [stats]],
    ['R6 in a branch', app(`${stats};\nif (first) {\n  ${launched};\n}\nshowHome(d);`), [launched]],
    ['R7 other arguments', app('gate.stats(api.listSaves());\ngate.launched(null);\nshowHome(d);'), [stats, launched]],
    ['R8 no Home', app(`${stats};\n${launched};`), ['no showHome in boot']],
    [
      'R9 in another function of startApp',
      `export function startApp(tg) {\n  const refresh = () => {\n${stats};\n${launched};\n  };\n` +
        '  const boot = async () => {\nshowHome(d);\n  };\n}',
      [stats, launched],
    ],
    ['R10 no boot', 'export function startApp(tg) {}', ['no boot in startApp']],
  ];
  for (const [label, source, gaps] of red) {
    expect(handOverGaps(source), label).toEqual(gaps);
  }
  const allow: readonly Case[] = [
    [
      'A1 layout and comments',
      app("gate.stats(\n  api.getStats(), // boot's own read\n);\ngate.launched(/* T4 */ tg.startParam());\nshowHome(d);"),
      [],
    ],
    [
      'A2 other steps between, either order',
      app(`${launched};\nconst x = 1;\nreporter.flush();\n${stats};\nshowHome(d);\nvoid engineOf(d);`),
      [],
    ],
  ];
  for (const [label, source, gaps] of allow) {
    expect(handOverGaps(source), label).toEqual(gaps);
  }
});

// LRB (c), LFL's carried NOTED: the controller the gate makes reads boot's stats read when one was handed (one stats GET
// per page, LFL B1) and its own read only without one. The gate's side (the read passed to `make`) is pinned by
// `boot: Home card buttons from boot's stats before the meta chunk`; no test runs `startApp`, and the unit rigs build
// their own `make`, so its `make` is read from the source.

/** What `metaStatsGaps` reports, one string per missing piece. */
const META_STATS_GAPS = {
  make: 'no make in the gate',
  controller: 'no createMetaController in make',
  boots: "stats is not boot's read",
  fallback: 'no own read as the fallback',
} as const;

/** `e` without its parentheses. */
function unparenthesized(e: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(e) ? unparenthesized(e.expression) : e;
}

/** A property of `o` by its name: an assignment, a shorthand or a method. */
function propertyOf(o: ts.ObjectLiteralExpression, name: string): ts.ObjectLiteralElementLike | undefined {
  return o.properties.find((p) => p.name !== undefined && ts.isIdentifier(p.name) && p.name.text === name);
}

/** The function a property holds: `make: (m, stats) => ...`, `make: function (m, stats) {...}` or `make(m, stats) {...}`. */
function functionOf(p: ts.ObjectLiteralElementLike | undefined): ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration | undefined {
  if (p !== undefined && ts.isMethodDeclaration(p)) {
    return p;
  }
  const f = p !== undefined && ts.isPropertyAssignment(p) ? unparenthesized(p.initializer) : undefined;
  return f !== undefined && (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) ? f : undefined;
}

/** The name of a function's `i`-th parameter; null for a missing or destructured one. */
function paramName(f: { readonly parameters: ts.NodeArray<ts.ParameterDeclaration> }, i: number): string | null {
  const p = f.parameters[i];
  return p !== undefined && ts.isIdentifier(p.name) ? p.name.text : null;
}

/** The first call under `node` whose callee prints as `callee`; a nested function's calls run elsewhere, so not there. */
function ownCall(node: ts.Node, callee: string): ts.CallExpression | undefined {
  let found: ts.CallExpression | undefined;
  const visit = (n: ts.Node): void => {
    if (found !== undefined || ts.isFunctionLike(n)) {
      return;
    }
    if (ts.isCallExpression(n) && callShape(n.expression) === callee) {
      found = n;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

/**
 * What `startApp`'s gate does not give the meta controller: [] while the `gate` variable's `createMetaGate({ make })`
 * takes boot's read as `make`'s second parameter P and builds `<first parameter>.createMetaController({ stats })` with
 * `stats: () => P ?? api.getStats()` (a property assignment; parentheses, layout and comments aside).
 */
function metaStatsGaps(text: string): string[] {
  const sf = ts.createSourceFile('app/boot.ts', text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const startApp = sf.statements.find(
    (s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === 'startApp',
  );
  const own: readonly ts.Statement[] = startApp?.body?.statements ?? [];
  const gate = own
    .filter(ts.isVariableStatement)
    .flatMap((s) => [...s.declarationList.declarations])
    .find((d) => ts.isIdentifier(d.name) && d.name.text === 'gate')?.initializer;
  const deps = gate !== undefined && ts.isCallExpression(gate) && callShape(gate.expression) === 'createMetaGate' ? gate.arguments[0] : undefined;
  const make = deps !== undefined && ts.isObjectLiteralExpression(deps) ? functionOf(propertyOf(deps, 'make')) : undefined;
  if (make?.body === undefined) {
    return [META_STATS_GAPS.make];
  }
  const module = paramName(make, 0);
  const read = paramName(make, 1);
  const controllerDeps = (module === null ? undefined : ownCall(make.body, `${module}.createMetaController`))?.arguments[0];
  if (controllerDeps === undefined || !ts.isObjectLiteralExpression(controllerDeps)) {
    return [META_STATS_GAPS.controller];
  }
  const stats = propertyOf(controllerDeps, 'stats');
  const arrow = stats !== undefined && ts.isPropertyAssignment(stats) ? unparenthesized(stats.initializer) : undefined;
  if (arrow === undefined || !ts.isArrowFunction(arrow) || arrow.parameters.length > 0 || ts.isBlock(arrow.body)) {
    return [META_STATS_GAPS.boots, META_STATS_GAPS.fallback];
  }
  const body = unparenthesized(arrow.body);
  // One operand: boot's read with no fallback, or the own read with nothing handed.
  const [left, right] =
    ts.isBinaryExpression(body) && body.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
      ? [unparenthesized(body.left), unparenthesized(body.right)]
      : [body, body];
  const gaps: string[] = [];
  if (read === null || !ts.isIdentifier(left) || left.text !== read) {
    gaps.push(META_STATS_GAPS.boots);
  }
  if (callShape(right) !== 'api.getStats()') {
    gaps.push(META_STATS_GAPS.fallback);
  }
  return gaps;
}

test('arch: boot gives the meta controller its stats read, its own read the fallback', () => {
  // Non-vacuous: boot.ts is scanned, and a `make` that drops either half is judged red (the fixtures below).
  expect(Object.keys(SOURCES)).toContain('app/boot.ts');
  expect(metaStatsGaps(SOURCES['app/boot.ts'] ?? '')).toEqual([]);
});

test('arch: boot meta stats fixtures', () => {
  type Case = readonly [label: string, source: string, gaps: readonly string[]];
  const { make, controller, boots, fallback } = META_STATS_GAPS;
  /** A startApp whose gate has `entry` among its deps. */
  const app = (entry: string): string =>
    `export function startApp(tg) {\n  const api = createEndpoints(http);\n  const gate = createMetaGate({\n` +
    `    load: () => import('./meta.ts'),\n${entry}\n    note: (key) => toast(key),\n  });\n}`;
  /** A gate `make` with `params` that builds the controller with the `stats` property `stats`. */
  const made = (params: string, stats: string): string =>
    app(
      `    make: (${params}) => {\n      const c = m.createMetaController({\n        api,\n        ${stats}\n        tg,\n      });\n` +
        '      c.boot();\n      return c;\n    },',
    );
  const red: readonly Case[] = [
    ["R1 boot's read not handed", made('m, stats', 'stats: () => api.getStats(),'), [boots]],
    ['R2 no own read as the fallback', made('m, stats', 'stats: () => stats ?? NEVER,'), [fallback]],
    ["R3 another value instead of boot's read", made('m, stats', 'stats: () => other ?? api.getStats(),'), [boots]],
    ["R4 make's read renamed, stats still reads stats", made('m, read', 'stats: () => stats ?? api.getStats(),'), [boots]],
    ['R5 shorthand stats', made('m, stats', 'stats,'), [boots, fallback]],
    ['R6 one-parameter make', made('m', 'stats: () => stats ?? api.getStats(),'), [boots]],
    [
      'R7 createMetaController in another function of startApp',
      'export function startApp(tg) {\n  const build = (m, stats) => m.createMetaController({ stats: () => stats ?? api.getStats() });\n' +
        '  const gate = createMetaGate({\n    make: (m, stats) => build(m, stats),\n  });\n}',
      [controller],
    ],
    ['R8 no make', app(''), [make]],
  ];
  for (const [label, source, gaps] of red) {
    expect(metaStatsGaps(source), label).toEqual(gaps);
  }
  const allow: readonly Case[] = [
    [
      'A1 comments, layout and parentheses',
      made('m, stats', "stats: () =>\n          // boot's read, else the controller's own\n          ((stats) ?? (\n            api.getStats() /* LFL B1 */\n          )),"),
      [],
    ],
    ['A2 a consistently renamed second parameter', made('m, read', 'stats: () => read ?? api.getStats(),'), []],
  ];
  for (const [label, source, gaps] of allow) {
    expect(metaStatsGaps(source), label).toEqual(gaps);
  }
});

test('arch: only the motion owners call animate', () => {
  // Non-vacuous: the cue player is scanned, and its own `.animate(` calls are found once the file is judged under a
  // name the rule does not exempt.
  const owner = 'cues/stage/player.ts';
  expect(Object.keys(SOURCES)).toContain(owner);
  const probe = violations({ 'cues/stage/player.as-judged.ts': SOURCES[owner] ?? '' }).filter((v) => v.rule === 'waapi');
  expect(probe).not.toEqual([]);
  expect(treeViolations().filter((v) => GROUP[v.rule] === 'scene')).toEqual([]);
}, TREE_TIMEOUT_MS);

test('arch: no scene code needs a Pixi extension the app skips', () => {
  // Non-vacuous: the controller is scanned, and its two live `.init(` calls are found once they no longer pass
  // `appOptions(` (the mount and the rebuild).
  expect(Object.keys(SOURCES)).toContain(PIXI_APP_FILE);
  const renamed = (SOURCES[PIXI_APP_FILE] ?? '').split('appOptions(').join('otherOptions(');
  const probe = violations({ [PIXI_APP_FILE]: renamed }).filter((v) => v.rule === 'pixi-env');
  expect(probe).not.toEqual([]);
  expect(probe).toHaveLength(2);
  expect(treeViolations().filter((v) => v.rule === 'pixi-env')).toEqual([]);
}, TREE_TIMEOUT_MS);

test('arch: only the yield runtime enters the runner', () => {
  // The tree first, so the red is the rule's own report (the facade still holds `runner.enter(` before the move) and
  // not the missing file. Non-vacuous then: the runtime is scanned, and its own runner call is found once the file is
  // judged under a name the rule does not exempt. The `runner.enter(` prefix tells that call from the section
  // controller's `c.enter(` in the same file, which would satisfy the probe alone; a rename of that receiver in the
  // runtime must update this filter.
  expect(treeViolations().filter((v) => GROUP[v.rule] === 'runner')).toEqual([]);
  expect(Object.keys(SOURCES)).toContain(RUNNER_ENTRY_FILE);
  const probe = violations({ 'app/yield-runtime.as-judged.ts': SOURCES[RUNNER_ENTRY_FILE] ?? '' }).filter(
    (v) => v.rule === 'runner-enter' && v.excerpt.startsWith('runner.enter('),
  );
  expect(probe).not.toEqual([]);
}, TREE_TIMEOUT_MS);

// ---------------------------------------------------------------------------------------------------------------
// Red fixtures: every case must be flagged with its rule.

const RED: Record<RuleId, readonly Fixture[]> = {
  'vh-unit': [
    ['ui/A.svelte', '<div></div>\n<style>\n  div { height: 100vh; }\n</style>'],
    ['ui/B.svelte', '<div style="height: 50dvh"></div>'],
    ['ui/C.svelte', '<div style="height: {h}vh"></div>'],
    ['telegram/viewport.ts', "el.style.height = '100svh';"],
    ['telegram/viewport.ts', 'el.style.minHeight = `${n}lvh`;'],
    ['telegram/viewport.ts', 'const h = `calc(1.5vh + ${x}px)`;'],
    [INDEX_HTML, '<html><head><style>#app { height: 100vh; }</style></head></html>'],
  ],
  'window-open': [
    ['ui/x.ts', 'window.open(url);'],
    ['ui/x.ts', "globalThis.open(url, '_blank');"],
    ['ui/A.svelte', '<button onclick={() => window.open(url)}>x</button>'],
  ],
  dialog: [
    ['ui/x.ts', "alert('x');"],
    ['ui/x.ts', "const ok = confirm('sure');"],
    ['ui/x.ts', "const n = prompt('n');"],
    ['ui/x.ts', "window.alert('x');"],
    ['ui/x.ts', "self.confirm('x');"],
    ['ui/A.svelte', '<button onclick={() => alert(1)}>x</button>'],
  ],
  'html-sink': [
    ['ui/x.ts', 'el.innerHTML = s;'],
    ['ui/x.ts', 'el.outerHTML = s;'],
    ['ui/x.ts', "el.insertAdjacentHTML('beforeend', s);"],
    ['ui/x.ts', 'document.write(s);'],
    ['ui/x.ts', 'document.writeln(s);'],
    ['ui/x.ts', "el['innerHTML'] = s;"],
    ['ui/x.ts', 'Object.assign(el, { innerHTML: s });'],
    ['ui/A.svelte', '<p>{@html text}</p>'],
    ['ui/B.svelte', '<div contenteditable bind:innerHTML={s}></div>'],
  ],
  'service-worker': [
    ['app/boot.ts', "navigator.serviceWorker.register('/sw.js');"],
    ['app/boot.ts', "if ('serviceWorker' in navigator) { start(); }"],
    ['ui/A.svelte', '<p>{navigator.serviceWorker}</p>'],
  ],
  cookie: [
    ['api/session.ts', "document.cookie = 'a=b';"],
    ['api/session.ts', 'const c = window.document.cookie;'],
    ['api/session.ts', "const c = document['cookie'];"],
    ['ui/A.svelte', '<p>{document.cookie}</p>'],
  ],
  iframe: [
    ['ui/A.svelte', '<iframe src="https://example.org/"></iframe>'],
    ['ui/B.svelte', '<IFrame src="https://example.org/"></IFrame>'],
    ['ui/x.ts', "document.createElement('iframe');"],
    ['ui/x.ts', "const html = '<iframe src=x></iframe>';"],
    [INDEX_HTML, '<html><body><iframe src="x"></iframe></body></html>'],
  ],
  history: [
    ['ui/screens.ts', "history.pushState(null, '', '#x');"],
    ['ui/screens.ts', "history.replaceState(null, '');"],
    ['ui/screens.ts', 'window.history.back();'],
    ['ui/screens.ts', 'globalThis.history.forward();'],
    ['ui/screens.ts', 'history.go(-1);'],
    ['ui/A.svelte', '<button onclick={() => history.back()}>x</button>'],
  ],
  'web-storage': [
    ['saves/pending.ts', "localStorage.setItem('k', v);"],
    ['saves/pending.ts', "window.sessionStorage.getItem('k');"],
    ['saves/pending.ts', "const s = globalThis['localStorage'];"],
    ['telegram/webapp.ts', "localStorage.getItem('x');"],
    ['ui/A.svelte', "<p>{localStorage.getItem('k')}</p>"],
  ],
  'init-data-unsafe': [
    ['telegram/webapp.ts', 'const u = tg.initDataUnsafe.user;'],
    ['app/boot.ts', 'const u = webApp.initDataUnsafe;'],
    ['api/x.ts', "const key = 'initDataUnsafe';"],
    ['telegram/index.ts', 'interface X { initDataUnsafe: unknown }'],
    ['ui/A.svelte', '<p>{tg.initDataUnsafe}</p>'],
  ],
  'import-pixi': [
    ['app/game.ts', "import 'pixi.js/app';"],
    ['app/game.ts', "import { Application } from 'pixi.js';"],
    ['ui/x.ts', "import type { Texture } from 'pixi.js';"],
    ['story/x.ts', "export { Sprite } from 'pixi.js';"],
    ['app/engine.ts', "const pixi = import('pixi.js');"],
    ['ui/y.ts', "import { GlowFilter } from '@pixi/filter-glow';"],
    ['ui/z.ts', "let t: import('pixi.js').Texture;"],
    ['scene/controller.ts', "import { Stage } from 'svelte-pixi';"],
  ],
  'import-inkjs': [
    ['app/game.ts', "import { Story } from 'inkjs';"],
    ['story/tags.ts', "import type { Story } from 'inkjs';"],
    ['story/x.ts', "const ink = import('inkjs');"],
    ['ui/x.ts', "import { InkList } from 'inkjs/engine/InkList';"],
  ],
  'import-ink-compiler': [
    ['story/runner.ts', "import { Compiler } from 'inkjs/full';"],
    ['story/runner.ts', "import { Compiler } from 'inkjs/compiler/Compiler';"],
    ['app/game.ts', "const full = import('inkjs/full');"],
    ['story/x.ts', "import 'inkjs/compiler';"],
  ],
  'import-gsap': [
    ['scene/controller.ts', "import { gsap } from 'gsap';"],
    ['ui/x.ts', "import { Flip } from 'gsap/Flip';"],
    ['audio/bgm.ts', "const g = import('gsap');"],
  ],
  'window-telegram': [
    ['app/boot.ts', 'window.Telegram.WebApp.ready();'],
    ['ui/x.ts', "const tg = globalThis['Telegram'];"],
    ['telegram/index.ts', 'Telegram.WebApp.expand();'],
    ['ui/A.svelte', '<p>{window.Telegram.WebApp.version}</p>'],
  ],
  'audio-node': [
    ['scene/x.ts', 'const c = new AudioContext();'],
    ['scene/x.ts', 'const c = new window.webkitAudioContext();'],
    ['scene/x.ts', 'const c = new OfflineAudioContext(1, 1, 44100);'],
    ['scene/x.ts', "const a = new Audio('x.m4a');"],
    ['scene/x.ts', "const a = document.createElement('audio');"],
    ['scene/x.ts', 'const C = window.AudioContext;'],
    ['ui/A.svelte', '<audio src="x.m4a"></audio>'],
  ],
  'ui-imports': [
    ['ui/x.ts', "import { parseTags } from '../story/tags.ts';"],
    ['ui/x.ts', "import { type StagingCommand } from '../story/staging.ts';"],
    ['ui/x.ts', "const c = import('../scene/controller.ts');"],
    ['ui/A.svelte', "<script lang=\"ts\">\n  import { unlockAudio } from '../audio/unlock.ts';\n</script>\n<p></p>"],
    ['ui/sub/y.ts', "export { fit } from '../../scene/layout.ts';"],
    ['ui/z.ts', "export * from '../audio/manager.ts';"],
    ['ui/w.ts', "import '../story/runner.ts';"],
    ['ui/v.ts', "import { fit } from '/src/scene/layout.ts';"],
  ],
  'fetch-in-scene-audio': [
    ['scene/loader.ts', 'const r = fetch(url);'],
    ['audio/bgm.ts', 'const r = window.fetch(url);'],
    ['audio/bgm.ts', 'const r = globalThis.fetch(url);'],
    ['audio/sfx.ts', 'const r = self.fetch(url);'],
    ['audio/sfx.ts', 'const x = new XMLHttpRequest();'],
  ],
  authorization: [
    ['ui/x.ts', "const h = { Authorization: 'Bearer ' + t };"],
    ['story/chapters.ts', "headers.set('authorization', b);"],
    ['scene/loader.ts', 'const a = req.headers.Authorization;'],
    ['ui/A.svelte', '<p>{headers.Authorization}</p>'],
  ],
  'node-builtin': [
    ['app/boot.ts', "import { readFileSync } from 'node:fs';"],
    ['story/x.ts', "const p = import('node:path');"],
    ['ui/x.ts', "export { pathToFileURL } from 'node:url';"],
  ],
  'texture-create': [
    ['scene/executor.ts', 'const t = Texture.from(url);'],
    ['scene/executor.ts', 'const s = Sprite.from(blobUrl);'],
    ['scene/executor.ts', 'const t = new Texture({ source });'],
    ['scene/controller.ts', 'const t = await Assets.load(url);'],
    ['scene/controller.ts', "const b = await Assets.loadBundle('ch1');"],
    ['ui/x.ts', 'const b = await createImageBitmap(blob);'],
    ['ui/x.ts', 'const b = await window.createImageBitmap(blob);'],
    ['scene/preload.ts', "import { Texture as T } from 'pixi.js';\nconst t = T.from(u);"],
    ['scene/layout.ts', 'const t = PIXI.Texture.from(u);'],
  ],
  'import-outside-src': [
    // Each form with a literal argument.
    ['story/catalog.ts', "import stories from '../../../story/stories.json';"],
    ['app/content.ts', "const m = import('../../../server/content/chapters/ch2/meta.json');"],
    ['app/content.ts', "export { default } from '../../../server/content/chapters/ch2/meta.json';"],
    ['ui/A.svelte', "<script lang=\"ts\">\n  import s from '/story/stories.json?raw';\n</script>\n<p>{s}</p>"],
    ['app/content.ts', "const inks = import.meta.glob('../../../story/*/main.ink');"],
    ['app/content.ts', "const u = new URL('../../../server/content/stories.json', import.meta.url);"],
    // The forms only a glob reading, the `base` option or a refusal can judge.
    ['app/content.ts', 'const m = import(`../../../server/content/chapters/${id}/meta.json`);'],
    ['app/content.ts', 'const u = new URL(`../../../server/content/${f}.json`, import.meta.url);'],
    ['app/content.ts', "const g = import.meta.glob('./*.json', { base: '../../../server/content' });"],
    ['app/content.ts', "import s from '#content/stories.json';"],
    ['app/content.ts', 'const m = import(spec);'],
    ['app/content.ts', 'const m = import(`../story-gen/${x}/../../../server/a.json`);'],
    // CSS in a style body loads files too (LS1 review M1).
    ['ui/S1.svelte', "<p></p>\n<style>\n  @import '../../../story/x.css';\n</style>"],
    ['ui/S2.svelte', "<p></p>\n<style>\n  p { background: url('../../../server/content/a.png'); }\n</style>"],
    ['ui/S3.svelte', '<p></p>\n<style>\n  @import url("../../assets/x.css");\n</style>'],
    // An image-set option names a file as a url() does, in either spelling (GM7g A1).
    ['ui/S7.svelte', "<p></p>\n<style>\n  p { background: image-set('../../../server/content/a.png' 1x); }\n</style>"],
    ['ui/S8.svelte', '<p></p>\n<style>\n  p { background: -webkit-image-set("../../assets/x.png" 2x); }\n</style>'],
    // A URL scheme or a drive letter is no package and no path under src/ (LS1 review M2).
    ['app/content.ts', "import s from 'file:///D:/repo/story/stories.json';"],
    ['app/content.ts', "const u = new URL('file:///D:/repo/x.json', import.meta.url);"],
    ['app/content.ts', "import s from 'C:/repo/server/content/a.json';"],
  ],
  'pure-world': [
    ['explore/reduce.ts', 'document.title = s;'],
    ['world/decode.ts', 'const r = fetch(u);'],
    ['explore/state.ts', "localStorage.getItem('k');"],
    ['world/types.ts', 'const w = window.innerWidth;'],
    ['puzzles/rules/code.ts', "import { mount } from 'svelte';"],
    ['explore/project.ts', "import V from '../ui/View.svelte';"],
    ['explore/reconcile.ts', "import { tg } from '../telegram/webapp.ts';"],
    ['explore/reduce.ts', 'const r = Math.random();'],
    ['explore/reduce.ts', 'const t = Date.now();'],
    ['story/catalog.ts', 'const d = document;'],
    ['explore/reduce.ts', 'const o = { document };'],
    ['world/decode.ts', "import { z } from 'zod';"],
    // A mechanics file no list names: the directory alone makes it pure.
    ['mechanics/rules/writer.ts', 'const t = Date.now();'],
    // A type's play half no list names: the directory alone makes it pure.
    ['puzzles/play/unlisted.ts', 'const t = Date.now();'],
    // The cue channel's pure three: no clock, no DOM, no Svelte, no value import of the stage chunk.
    ['cues/bus.ts', 'const t = setTimeout(flush, 0);'],
    ['cues/visible.ts', 'const r = document.body;'],
    ['cues/types.ts', "import type { Component } from 'svelte';"],
    ['cues/bus.ts', "import { createCuePlayer } from './stage/player.ts';"],
  ],
  'lazy-ui': [
    ['app/yields.ts', "import CodeLock from '../puzzles/ui/CodeLock.svelte';"],
    ['ui/App.svelte', "<script lang=\"ts\">\n  import PuzzleHost from './puzzles/PuzzleHost.svelte';\n</script>\n<PuzzleHost />"],
    ['puzzles/registry.ts', "export { default } from './ui/CodeLock.svelte';"],
    ['app/game.ts', "import { x } from '../ui/explore/LockPanel.svelte';"],
    // An inline `type` keeps the declaration (verbatimModuleSyntax), so the module still loads.
    ['app/game.ts', "import { type Props } from '../puzzles/ui/OrderPuzzle.svelte';"],
    // One lazy family's directory is outside another's.
    ['ui/explore/ExploreView.svelte', "<script lang=\"ts\">\n  import HintLadder from '../puzzles/HintLadder.svelte';\n</script>\n<HintLadder />"],
    // The meta controller (a lazy root file) and its overlays (RULINGS 105; LMI cut Q8).
    ['app/game.ts', "import { createMetaController } from './meta.ts';"],
    ['ui/App.svelte', "<script lang=\"ts\">\n  import Wallet from './meta/Wallet.svelte';\n</script>\n<Wallet />"],
    // A bare lazy directory resolves to its index.ts (`src/ui/meta/index.ts` exists), so it loads the overlays eagerly.
    ['app/yields.ts', "import { x } from '../ui/meta';"],
    // The purchase flow (a lazy root file, lever P): a value import, a re-export and an inline type all load it.
    ['app/game.ts', "import { createPurchaseFlow } from '../purchase/flow.ts';"],
    ['app/engine.ts', "export { chapterDelivered } from '../purchase/flow.ts';"],
    ['app/game.ts', "import { type PurchaseFlow } from '../purchase/flow.ts';"],
    // The in-play overlays (a lazy directory, lever O5): the engine imports none of them statically.
    ['app/engine.ts', "import Menu from '../ui/overlays/Menu.svelte';"],
    // An eager glob loads what it matches with its importer, as a static import does (GM8a D12): into a lazy directory,
    // with a query too (the static rule reads none), from a parent of one (conservative), and onto a lazy root file.
    ['app/yields.ts', "const m = import.meta.glob('../puzzles/ui/*.svelte', { eager: true });"],
    ['app/yields.ts', "const m = import.meta.glob('../puzzles/ui/*.svelte', { eager: true, query: '?raw' });"],
    ['app/yields.ts', "const m = import.meta.glob('../puzzles/**/*.svelte', { eager: true });"],
    ['app/game.ts', "const m = import.meta.glob('./me*.ts', { eager: true });"],
  ],
  'rules-lazy': [
    ['story/chapters.ts', "import { MECHANIC_RULES } from '../mechanics/rules/index.ts';"],
    // The engine's resume path reaching the search.
    ['explore/reconcile.ts', "import { inSectionReach } from '../mechanics/rules/search.ts';"],
    // A linear puzzle runs through the kernel's runReduce, never the rules' reduce.
    ['app/yields.ts', "import { reduce } from '../mechanics/rules/core.ts';"],
    ['story/resume.ts', "export { admitSection } from '../mechanics/rules/search.ts';"],
    // An inline `type` keeps the declaration (verbatimModuleSyntax), so the module still loads.
    ['app/yields.ts', "import { type SearchResult } from '../mechanics/rules/search.ts';"],
    // A dynamic import from the engine would be counted in the engine row.
    ['app/yields.ts', "const m = import('../mechanics/rules/core.ts');"],
    // Only the controller reaches the rules; the components stay presentational.
    ['ui/explore/ExploreView.svelte', "<script lang=\"ts\">\n  import { actions } from '../../mechanics/rules/core.ts';\n</script>"],
    // A bare directory resolves to its index.ts, so the rules registry would load unseen (GM1a review M2).
    ['story/chapters.ts', "import { MECHANIC_RULES } from '../mechanics/rules';"],
    ['mechanics/data/index.ts', "import { MECHANIC_RULES } from '../rules';"],
    // A type's play half is its UI chunk's: the engine never loads one, statically or by `import()`.
    ['puzzles/session.ts', "import { CODE_PLAY } from './play/code.ts';"],
    ['app/yields.ts', "const m = import('../puzzles/play/order.ts');"],
    // The cue stage is reached by `import()` only, and the cue root action only from the families.
    ['app/yields.ts', "import { CUE_MOTIONS } from '../cues/stage/motions.ts';"],
    ['app/yields.ts', "import { cueRoot } from '../cues/root.ts';"],
    ['ui/App.svelte', "<script lang=\"ts\">\n  import { cueRoot } from '../cues/root.ts';\n</script>"],
    ['cues/types.ts', "export { createCuePlayer } from './stage/player.ts';"],
    ['app/yields.ts', "import { type CuePlan } from '../cues/stage/player.ts';"],
    // A file entry: its extensionless specifier resolves to it, and `import()` counts for it.
    ['app/yields.ts', "import { cueRoot } from '../cues/root';"],
    ['app/yields.ts', "const m = import('../cues/root.ts');"],
  ],
  'runner-enter': [
    ['app/game.ts', 'runner.enter(k, p);'],
    ['app/game.ts', 'this.runner?.enter(k, p);'],
    ['explore/controller.ts', "r['enter'](k, {});"],
    ['ui/A.svelte', '<button onclick={() => runner.enter(k, p)}>x</button>'],
  ],
  'svelte-action': [
    // The explore root before RULINGS 201 E1, the argument-free form (the same runtime), and one inside a block.
    ['ui/explore/ExploreView.svelte', '<div class="layer" use:cueRoot={view.oncue} data-cue-root></div>'],
    ['ui/puzzles/PuzzleHost.svelte', '<div class="frame" use:cueRoot data-cue-root="frame"></div>'],
    ['ui/A.svelte', '{#if open}\n  <section><button use:tip={label}>x</button></section>\n{/if}'],
  ],
  waapi: [
    ['ui/explore/Ribbon.svelte', 'el.animate([{opacity: 0}, {opacity: 1}], 200);'],
    ['scene/x.ts', 'const a = el.animate(kf, 200);'],
    ['ui/x.ts', "el['animate'](kf, 200);"],
    ['ui/A.svelte', '<script lang="ts">\n  el.animate(kf, 200);\n</script>'],
  ],
  'pixi-env': [
    // The design's six (budget-r198 §2.4 C3).
    ['scene/executor.ts', 'sprite.mask = cover;'],
    ['scene/executor.ts', 'node.filters = [blur];'],
    ['scene/motion/glow.ts', "import 'pixi.js/filters';"],
    ['scene/controller.ts', "app.stage.eventMode = 'static';"],
    ['scene/executor.ts', "const r = await autoDetectRenderer({ preference: 'webgl' });"],
    ['scene/controller.ts', "await app.init({ preference: 'webgl' });"],
    // One per remaining branch: a filter, a mask in options, by element access or by setMask, the DOM pipe.
    ['scene/executor.ts', 'const f = new BlurFilter({ strength: 4 });'],
    ['scene/executor.ts', 'const s = new Sprite({ texture: t, mask: m });'],
    ['scene/executor.ts', "s['mask'] = m;"],
    ['scene/executor.ts', 'c.setMask(options);'],
    ['scene/executor.ts', 'const d = new DOMContainer({ element });'],
    // The pointer API (events): eventMode by value, listeners, handler properties, hit testing.
    ['scene/executor.ts', "const c = new Container({ eventMode: 'static' });"],
    ['scene/executor.ts', 'const c = new Container({ eventMode });'],
    ['scene/executor.ts', "c.on('pointerdown', f);"],
    ['scene/executor.ts', "c.once('globalpointermove', f);"],
    ['scene/executor.ts', "c.addListener('tap', f);"],
    ['scene/executor.ts', 'c.onpointertap = f;'],
    ['scene/executor.ts', 'c.hitArea = r;'],
    ['scene/executor.ts', "c.cursor = 'pointer';"],
    ['scene/executor.ts', 'c.interactive = true;'],
    ['scene/executor.ts', 'c.interactiveChildren = false;'],
    // Accessibility, and the systems' side-effect imports.
    ['scene/executor.ts', "c.accessible = true;\nc.accessibleTitle = 'x';"],
    ['scene/controller.ts', "import 'pixi.js/events';"],
    ['scene/controller.ts', "import 'pixi.js/accessibility';"],
    // A second renderer or Application anywhere in src/.
    ['scene/executor.ts', 'const r = new WebGLRenderer();'],
    ['app/game.ts', 'const r = new WebGPURenderer();'],
    ['scene/executor.ts', 'const app = new Application();'],
    // GSAP's PixiPlugin makes filters inside GSAP (critique O4).
    ['scene/motion/tween.ts', "import { PixiPlugin } from 'gsap/PixiPlugin';"],
    ['scene/executor.ts', "import { gsap, PixiPlugin } from 'gsap/all';"],
    // Pixi's environment entry points and its loaders of them (X review M1): each would bring the skipped systems back.
    ['scene/x.ts', "void import('pixi.js/browser');"],
    ['scene/controller.ts', "import 'pixi.js/webworker';"],
    ['scene/controller.ts', 'await loadEnvironmentExtensions(false);'],
    ['scene/executor.ts', "import { autoDetectEnvironment as env } from 'pixi.js';\nawait env(true);"],
  ],
  'render-texture': [
    // M-SH6a's form, the static factory, and both through an alias outside the scene.
    ['scene/executor.ts', "import { RenderTexture } from 'pixi.js';\nconst t = new RenderTexture();"],
    ['scene/executor.ts', 'const t = RenderTexture.create({ width: 2, height: 2 });'],
    ['app/game.ts', "import { RenderTexture as R } from 'pixi.js';\nconst t = R.create({ width: 2, height: 2 });"],
  ],
  'mesh-create': [
    ['scene/executor.ts', 'const m = new MeshPlane({ texture, verticesX: 4, verticesY: 4 });'],
    ['scene/motion/breath.ts', 'const g = new PlaneGeometry({ width: 2, height: 2 });'],
  ],
  'gpu-target': [
    // A filter by property or option, a filter made, a cached texture, a generated texture, an extract.
    ['ui/x.ts', 'node.filters = [f];'],
    ['scene/controller.ts', 'const s = new Sprite({ filters: [f] });'],
    ['app/x.ts', 'const f = new ColorMatrixFilter();'],
    ['scene/controller.ts', 'c.cacheAsTexture(true);'],
    ['scene/controller.ts', 'const t = app.renderer.generateTexture(c);'],
    ['scene/controller.ts', 'const px = app.renderer.extract.pixels(c);'],
  ],
  'scene-lazy': [
    // 09d's static import, an import() outside the controller, and a re-export.
    ['scene/executor.ts', "import { breathe } from './motion/breath.ts';"],
    ['scene/executor.ts', "void import('./motion/breath.ts');"],
    ['scene/index.ts', "export { breathe } from './motion/breath.ts';"],
  ],
};

for (const rule of RULE_IDS) {
  test(`arch: ${rule} red on fixture`, () => {
    for (const [file, source] of RED[rule]) {
      const found = violations({ [file]: source }).map((v) => v.rule);
      expect(found, `${file}: ${source}`).toContain(rule);
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Allow fixtures: legitimate code next to each exemption raises no violation at all.

const ALLOW: ReadonlyArray<readonly [RuleId, readonly Fixture[]]> = [
  [
    'vh-unit',
    [
      ['ui/Stage.svelte', '<!-- never 100vh -->\n<div></div>\n<style>\n  /* not 100vh */\n  div { height: var(--tg-viewport-stable-height); }\n</style>'],
      ['telegram/viewport.ts', '// never 100vh: the height comes from Telegram\nexport const height = 0;'],
    ],
  ],
  ['window-open', [['telegram/webapp.ts', 'tg.openLink(url);']]],
  [
    'dialog',
    [
      ['purchase/flow.ts', 'paywall.confirm();'],
      ['purchase/flow.ts', 'const dialog = { confirm() { return true; } };'],
    ],
  ],
  ['history', [['ui/screens.ts', 'screens.back();']]],
  ['web-storage', [['telegram/dev/mock-transport.ts', "const cloud = localStorage.getItem('__mock_cloud__');"]]],
  ['init-data-unsafe', [['telegram/webapp.ts', 'interface RawWebApp { initDataUnsafe: unknown }']]],
  ['import-pixi', [['scene/loader.ts', "import { Container } from 'pixi.js';"]]],
  ['import-inkjs', [['story/runner.ts', "import { Story } from 'inkjs';"]]],
  ['import-gsap', [['scene/executor.ts', "import { gsap } from 'gsap';"]]],
  [
    'window-telegram',
    [
      ['telegram/webapp.ts', 'const webApp = window.Telegram.WebApp;'],
      ['telegram/dev/x.ts', 'window.Telegram.WebView.receiveEvent(type, data);'],
    ],
  ],
  ['audio-node', [['audio/unlock.ts', 'const ctx = new AudioContext();']]],
  [
    'ui-imports',
    [
      ['ui/x.ts', "import type { StagingSnapshot } from '../story/staging.ts';"],
      ['ui/x.ts', "import { t } from '../i18n/index.ts';"],
    ],
  ],
  [
    'fetch-in-scene-audio',
    [
      ['scene/loader.ts', 'const blob = await fetchAsset(ref);'],
      ['api/http.ts', 'const r = await fetch(url);'],
    ],
  ],
  ['authorization', [['api/http.ts', "const h = { Authorization: 'Bearer ' + token };"]]],
  [
    'texture-create',
    [
      ['scene/executor.ts', "import { Sprite, Texture } from 'pixi.js';\nconst s = new Sprite(texture);\nconst w = Texture.WHITE;"],
      ['scene/loader.ts', "import { Texture } from 'pixi.js';\nconst b = await createImageBitmap(blob);\nconst t = Texture.from(b);"],
      ['scene/registry.ts', "import { Assets } from 'pixi.js';\nconst t = await Assets.load(url);"],
    ],
  ],
  [
    'import-outside-src',
    [
      // A value import of the public build output, from a module no other rule judges for it.
      ['app/boot.ts', "import catalog from '../story-gen/catalog.json';"],
      ['story/catalog.ts', "import type { StoryPlan } from '../../scripts/story/stories.ts';"],
      ['story/catalog.ts', "const free = import.meta.glob('../story-gen/free/*.story.json');"],
      ['story/catalog.ts', "const u = new URL('./x.ts', import.meta.url);"],
      ['story/catalog.ts', 'const m = import(`../story-gen/free/${id}.story.json`);'],
      ['story/catalog.ts', "const g = import.meta.glob('./*.json', { base: '../story-gen/free' });"],
      // CSS that loads no file of the tree, and a bare name read relative to the component.
      ['ui/S4.svelte', '<p></p>\n<style>\n  p { background: url(data:image/png;base64,AAAA); }\n</style>'],
      ['ui/S5.svelte', '<svg></svg>\n<style>\n  svg { mask: url(#m); }\n</style>'],
      ['ui/S6.svelte', "<p></p>\n<style>\n  p { background: url('./bg.png'); }\n  i { background: url(icon.svg); }\n</style>"],
      // An image-set's inline data and its file beside the component.
      ['ui/S9.svelte', "<p></p>\n<style>\n  p { background: image-set('data:image/png;base64,AAAA' 1x, './bg.png' 2x); }\n</style>"],
    ],
  ],
  [
    'pure-world',
    [
      ['explore/controller.ts', 'document.title = s;'],
      ['explore/reduce.ts', "import { parseTags } from '../story/tags.ts';"],
      ['explore/reduce.ts', "import type { View } from '../ui/view.ts';"],
      ['world/decode.ts', 'const o = { document: 1 }; const d = w.docs;'],
      ['explore/reconcile.ts', "import { reduce } from './reduce.ts';\nconst n = s.date + o.random();"],
      ['mechanics/rules/core.ts', "import { worldIndex } from '../../explore/reduce.ts';"],
      // The pure three among themselves; the player (stage chunk) keeps its timers and observer.
      ['cues/visible.ts', "import { FRAME_OPEN_MS } from './types.ts';"],
      ['cues/stage/player.ts', 'const t = setTimeout(run, 120);\nconst o = new MutationObserver(watch);'],
    ],
  ],
  [
    'lazy-ui',
    [
      ['puzzles/registry.ts', "const m = import('./ui/CodeLock.svelte');"],
      ['ui/puzzles/PuzzleHost.svelte', "<script lang=\"ts\">\n  import HintLadder from './HintLadder.svelte';\n</script>\n<HintLadder />"],
      // Erased: a type import from a lazy directory loads nothing.
      ['app/yields.ts', "import type CodeLock from '../puzzles/ui/CodeLock.svelte';\nexport type { PuzzleUiProps } from '../puzzles/ui/Types.ts';"],
      // The meta controller by `import()` only, its types anywhere, and its overlays among themselves.
      ['app/boot.ts', "const m = import('./meta.ts');"],
      ['ui/state.svelte.ts', "import type { MetaView } from '../app/meta.ts';"],
      ['ui/meta/Friends.svelte', '<script lang="ts">\n  import { x } from \'./index.ts\';\n</script>'],
      // A sibling whose name only shares a lazy directory's prefix is not in it.
      ['app/yields.ts', "import { x } from '../ui/metadata.ts';"],
      // The purchase flow by `import()` and its module's type (lever P), its types anywhere.
      [
        'app/game.ts',
        "type M = Pick<typeof import('../purchase/flow.ts'), 'createPurchaseFlow'>;\nconst m = () => import('../purchase/flow.ts');",
      ],
      ['ui/state.svelte.ts', "import type { PurchaseState } from '../purchase/flow.ts';"],
      // GM8a D12: a lazy glob is an `import()` per match; an eager one from inside the lazy directory stays in it; an
      // eager one whose head no lazy scope starts with, nor lies under one, matches none.
      ['app/yields.ts', "const m = import.meta.glob('../puzzles/ui/*.svelte');"],
      [
        'app/yields.ts',
        "const m = import.meta.glob('../puzzles/ui/*.svelte', { import: 'default' });\n" +
          "const n = import.meta.glob('../puzzles/ui/*.svelte', { eager: false });",
      ],
      ['puzzles/ui/index.ts', "const m = import.meta.glob('./*.svelte', { eager: true });"],
      ['app/yields.ts', "const m = import.meta.glob('../ui/state*.ts', { eager: true });"],
    ],
  ],
  [
    'rules-lazy',
    [
      // The listed importer, and the rules half among itself and with the kernel.
      ['explore/controller.ts', "import { reduce } from '../mechanics/rules/core.ts';\nimport { admitSection } from '../mechanics/rules/search.ts';"],
      ['mechanics/rules/search.ts', "import { reduce } from './core.ts';\nimport { worldIndex } from '../../explore/reduce.ts';"],
      // Erased: a type import, or a type query, loads nothing.
      ['app/yields.ts', "import type { SearchResult } from '../mechanics/rules/search.ts';"],
      ['explore/reconcile.ts', "import type { SearchResult } from '../mechanics/rules/search.ts';\ntype D = import('../mechanics/rules/core.ts').Draft;"],
      // A sibling whose name only shares the directory's prefix is not the rules half.
      ['story/chapters.ts', "import { x } from '../mechanics/rulesets.ts';"],
      // A type UI loads its play half; the play halves among themselves and with the data halves.
      ['puzzles/ui/CodeLock.svelte', "<script lang=\"ts\">\n  import { CODE_PLAY } from '../play/code.ts';\n</script>"],
      ['puzzles/play/order.ts', "import { shapeProblem } from '../rules/index.ts';\nimport { x } from './code.ts';"],
      // Erased: a type import loads nothing; a sibling sharing the directory's prefix is not a play half.
      ['puzzles/session.ts', "import type { X } from './play/code.ts';"],
      ['puzzles/session.ts', "import { x } from './playback.ts';"],
      // The families import the cue root action; the engine loads the stage by `import()`, or names its types.
      ['ui/explore/ExploreView.svelte', "<script lang=\"ts\">\n  import { cueRoot } from '../../cues/root.ts';\n</script>"],
      ['ui/puzzles/PuzzleHost.svelte', "<script lang=\"ts\">\n  import { cueRoot } from '../../cues/root.ts';\n</script>"],
      ['puzzles/ui/CodeLock.svelte', "<script lang=\"ts\">\n  import { cueRoot } from '../../cues/root.ts';\n</script>"],
      ['app/yields.ts', "const m = import('../cues/stage/index.ts');"],
      ['app/yields.ts', "import type { CuePlan } from '../cues/stage/player.ts';"],
      // The stage among itself and with the pure three; a sibling file sharing the root action's name is not it.
      ['cues/stage/index.ts', "import { createCuePlayer } from './player.ts';"],
      ['cues/stage/player.ts', "import { LAYER_MOTIONS } from '../visible.ts';"],
      ['app/yields.ts', "import { x } from '../cues/root.tsx';"],
    ],
  ],
  [
    'runner-enter',
    [
      [YIELD_RUNTIME_FILE, 'const r = runner.enter(then, projection);'],
      ['story/runner.ts', 'class R { enter(k: string): void {} }'],
      ['app/game.ts', '// GameSession never calls runner.enter( itself: the yields runtime does.\nexport const x = 1;'],
    ],
  ],
  [
    'waapi',
    [
      ['cues/stage/player.ts', 'const a = el.animate(kf, { duration: ms, fill });'],
      ['ui/value-motion.ts', 'el.animate(kf, 200);'],
      ['ui/toast-motion.ts', 'el.animate([{opacity: 0}, {opacity: 1}], 200);'],
      // Svelte's `animate:` directive is no call.
      ['ui/A.svelte', '<div animate:flip></div>'],
    ],
  ],
  [
    'svelte-action',
    [
      // A bound root; `use:` spelled in a comment, a text, an attribute value and a script string.
      ['ui/App.svelte', '<div class="app" bind:this={rootEl}></div>'],
      ['ui/explore/ExploreView.svelte', '<!-- use:cueRoot -->\n<p title="module:use:said">use:said</p>'],
      ['ui/A.svelte', "<script lang=\"ts\">\n  const key = 'module:use:said';\n</script>\n<p>{key}</p>"],
    ],
  ],
  [
    'pixi-env',
    [
      // Input stays off the stage; an array filter is no Pixi filter; the controller's own Application and init.
      ['scene/controller.ts', "app.stage.eventMode = 'none';"],
      ['scene/executor.ts', 'const ok = list.filter((x) => x.ok);'],
      ['scene/controller.ts', 'const app = new Application();\nawait app.init(appOptions(host, resolution));'],
      // The accessibility layer's own options (D6), not an `accessible*` member.
      ['scene/controller.ts', 'const o = { accessibilityOptions: { enabledByDefault: false, activateOnTab: false } };'],
      // A DOM listener for the GPU context, and Pixi's texture upload, are no pointer API and no `.init(`.
      ['scene/controller.ts', "canvas.addEventListener('webglcontextlost', onLost);\ncanvas.style.touchAction = 'none';"],
      ['scene/controller.ts', 'app.renderer.texture.initSource(source);'],
      // A comment and a string name the environment loader and entry point without importing or calling either.
      ['scene/controller.ts', "// never loadEnvironmentExtensions(\nconst src = 'pixi.js/browser';"],
    ],
  ],
  // The controller makes the targets and the meshes, beside the GPU ledger that counts them (D28).
  ['render-texture', [['scene/controller.ts', 'const t = RenderTexture.create({ width: w, height: h, resolution: 1 });']]],
  ['mesh-create', [['scene/controller.ts', 'const m = new MeshPlane({ texture });']]],
  [
    'gpu-target',
    [
      // Near misses: an array filter, a sprite's options, a string.
      ['scene/executor.ts', 'const kept = records.filter((r) => r.live);'],
      ['scene/controller.ts', 'const s = new Sprite({ texture: t });'],
      ['ui/x.ts', "const label = 'filters';"],
    ],
  ],
  [
    'scene-lazy',
    [
      // The controller's import(), a type from the kit, and the kit's own imports.
      ['scene/controller.ts', "const m = await import('./motion/index.ts');"],
      ['scene/executor.ts', "import type { Motion } from './motion/index.ts';"],
      ['scene/motion/breath.ts', "import { ease } from './ease.ts';"],
    ],
  ],
];

for (const [rule, fixtures] of ALLOW) {
  test(`arch: ${rule} allows fixtures`, () => {
    for (const [file, source] of fixtures) {
      expect(violations({ [file]: source }), `${file}: ${source}`).toEqual([]);
    }
  });
}
