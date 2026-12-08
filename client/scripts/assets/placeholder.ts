// Placeholder art (PROTOTYPE-PLAN K23, RULINGS 4): one deterministic SVG per catalog image, at its namespace's
// canonical size, in its hue, labelled with its asset id. Characters get a silhouette and props a disc, both on a
// transparent canvas, so they composite like real sprites. The SVG then takes the path real art takes (encode.ts).
// Pure: no clock, no randomness; the same entry always gives the same string.
import { ASSET_ID_RE } from '../../src/story/catalog.ts';
import type { CatalogImage } from '../../src/story/catalog.ts';
import type { Box } from '../../src/story/shots.ts';
import type { AssetId } from '../../src/story/staging.ts';

/** The image namespaces; an asset id's first segment. `sheet`, `face`, `talk`: a shot's packed files (shots §2.6). */
export type ImageKind = 'bg' | 'cg' | 'char' | 'prop' | 'cover' | 'sheet' | 'face' | 'talk';

const IMAGE_KINDS: readonly ImageKind[] = ['bg', 'cg', 'char', 'prop', 'cover', 'sheet', 'face', 'talk'];

/** The packing bound of a shot file (principle 4: no side over 2048 px); the packer sizes each file inside it. */
const PACKED = { w: 2048, h: 2048 } as const;

/**
 * PP "Budgets" (bg/cg exactly 1080×2048, sprites 768×1536), PUZZLES-PLAN X11 (props), STORIES-PLAN Y15 (covers), shots
 * §4.4 (sheet, face and talk files: at most 2048 per side, budget.ts `DIMS`).
 */
export const CANONICAL_SIZE: Readonly<Record<ImageKind, { readonly w: number; readonly h: number }>> = {
  bg: { w: 1080, h: 2048 },
  cg: { w: 1080, h: 2048 },
  char: { w: 768, h: 1536 },
  prop: { w: 512, h: 512 },
  cover: { w: 360, h: 640 },
  sheet: PACKED,
  face: PACKED,
  talk: PACKED,
};

/** The image namespace of an asset id, or null for audio (`bgm/`, `sfx/`): the one image-kind predicate. */
export function imageKind(id: AssetId): ImageKind | null {
  const ns = id.slice(0, id.indexOf('/'));
  return IMAGE_KINDS.find((k) => k === ns) ?? null;
}

function hsl(hue: number, saturation: number, lightness: number): string {
  return `hsl(${hue} ${saturation}% ${lightness}%)`;
}

/** The label: the asset id itself, so no free text is drawn (nothing to escape, nothing to localize). */
function label(id: AssetId, x: number, y: number, size: number, fill: string): string {
  return `<text x="${x}" y="${y}" text-anchor="middle" font-family="sans-serif" font-size="${size}" fill="${fill}">${id}</text>`;
}

/** Shapes per namespace, in integer coordinates of the canonical canvas. */
function shapes(kind: ImageKind, id: AssetId, hue: number, w: number, h: number): string[] {
  const cx = Math.round(w / 2);
  const font = Math.round(w / 14);
  switch (kind) {
    case 'bg':
    case 'cover': {
      const floor = Math.round(h * 0.62);
      return [
        `<rect x="0" y="0" width="${w}" height="${h}" fill="${hsl(hue, 40, 32)}"/>`,
        `<rect x="0" y="${floor}" width="${w}" height="${h - floor}" fill="${hsl(hue, 35, 22)}"/>`,
        label(id, cx, Math.round(h / 2), font, hsl(hue, 30, 92)),
      ];
    }
    case 'cg': {
      const inset = Math.round(w / 40);
      return [
        `<rect x="0" y="0" width="${w}" height="${h}" fill="${hsl(hue, 45, 28)}"/>`,
        `<rect x="${inset}" y="${inset}" width="${w - 2 * inset}" height="${h - 2 * inset}" fill="none" stroke="${hsl(hue, 40, 70)}" stroke-width="${Math.round(inset / 2)}"/>`,
        label(id, cx, Math.round(h / 2), font, hsl(hue, 30, 92)),
      ];
    }
    case 'char': {
      const headY = Math.round(h * 0.18);
      const headR = Math.round(w * 0.17);
      const shoulder = Math.round(h * 0.31);
      const left = Math.round(w * 0.2);
      const right = w - left;
      const chest = Math.round(h * 0.42);
      return [
        `<circle cx="${cx}" cy="${headY}" r="${headR}" fill="${hsl(hue, 45, 55)}"/>`,
        `<path d="M ${left} ${h} L ${left} ${chest} Q ${left} ${shoulder} ${cx} ${shoulder} Q ${right} ${shoulder} ${right} ${chest} L ${right} ${h} Z" fill="${hsl(hue, 45, 45)}"/>`,
        label(id, cx, Math.round(h * 0.62), font, hsl(hue, 30, 94)),
      ];
    }
    case 'prop': {
      const r = Math.round(w * 0.47);
      return [
        `<circle cx="${cx}" cy="${cx}" r="${r}" fill="${hsl(hue, 55, 50)}" stroke="${hsl(hue, 50, 25)}" stroke-width="${Math.round(w / 64)}"/>`,
        label(id, cx, cx + Math.round(font / 3), font, hsl(hue, 30, 95)),
      ];
    }
    case 'sheet':
    case 'face':
    case 'talk':
      // A packed shot file is drawn by renderPacked from its members; here only its label on a transparent canvas.
      return [label(id, cx, Math.round(h / 2), font, hsl(hue, 30, 50))];
    default: {
      const unreachable: never = kind;
      return unreachable;
    }
  }
}

/** The smallest label font a packed file draws, px: big enough to render pixels, so two files never share bytes. */
export const PACKED_LABEL_MIN_FONT = 6;
/** The label's width per character, in ems (a sans-serif averages about 0.55). */
const LABEL_EM_PER_CHAR = 0.6;

/** The packed file's label font: as large as its canvas allows, never under the minimum (the packer sizes for it). */
export function packedLabelFont(id: string, w: number, h: number): number {
  return Math.max(PACKED_LABEL_MIN_FONT, Math.min(Math.floor(h / 2), Math.floor(w / (LABEL_EM_PER_CHAR * id.length)), 96));
}

/** The narrowest even canvas that holds `id`'s label at the minimum font (the packer's lower bound on a file's width). */
export function packedLabelWidth(id: string): number {
  return 2 * Math.ceil((LABEL_EM_PER_CHAR * PACKED_LABEL_MIN_FONT * id.length) / 2);
}

/**
 * A packed shot file's placeholder SVG (shots §4.2 step 8): each member a flat rect in its fill at its frame, on a
 * transparent canvas, then the file's own id as its label (L5 M3: two files of one geometry and hue differ in bytes).
 */
export function renderPacked(
  id: AssetId,
  w: number,
  h: number,
  members: readonly { readonly frame: readonly [number, number, number, number]; readonly fill: string }[],
): string {
  const rects = members.map(({ frame: [x, y, mw, mh], fill }) => `<rect x="${x}" y="${y}" width="${mw}" height="${mh}" fill="${fill}"/>`);
  const font = packedLabelFont(id, w, h);
  const body = [...rects, label(id, Math.round(w / 2), Math.round(h / 2 + font / 3), font, 'hsl(0 0% 96%)')].join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;
}

/** One rect a placeholder plate paints for a face-view cast member: its box on the plate and its flat CSS fill. */
export type PlateFace = { readonly box: Box; readonly fill: string };

/** One face rect, in the same flat form `renderPacked` gives a packed member. */
function faceRect({ box: [x, y, w, h], fill }: PlateFace): string {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`;
}

/**
 * The placeholder SVG of one catalog image, and its pixel size (the root's width/height, 72 dpi in sharp). `faces`
 * (R0): the rest head and hair of a shot's face-view cast, which the runtime plans no layer for at rest; every
 * namespace's `shapes()` ends with its label, so they are drawn under it. An empty list is the two-argument string.
 */
export function renderPlaceholder(id: AssetId, entry: CatalogImage, faces: readonly PlateFace[] = []): { svg: string; w: number; h: number } {
  const kind = imageKind(id);
  if (kind === null || !ASSET_ID_RE.test(id)) {
    throw new Error(`invariant: ${id} is an image asset id before it is drawn`);
  }
  const { w, h } = CANONICAL_SIZE[kind];
  const drawn = shapes(kind, id, entry.placeholder.hue, w, h);
  const body = (faces.length === 0 ? drawn : [...drawn.slice(0, -1), ...faces.map(faceRect), ...drawn.slice(-1)]).join('');
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`, w, h };
}
