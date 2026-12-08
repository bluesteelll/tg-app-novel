// Module `labels`' build half (per-player §6.2, §6.5): its world lint - a room's labels are few, small, on an anchor
// the room draws, with an id of their own - and its text walker, which walks each label's text as a `read` line whose
// reach is the room it sits in. Build only and pure, no node:*: world.ts imports the registry and scan-dist.ts imports
// world.ts. Its imports from index.ts and lint.ts are `import type`; it never imports world.ts (index.ts's header).
import { hotspotKey, own } from '../../../src/explore/reduce.ts';
import type { LabelsData } from '../../../src/mechanics/data/labels.ts';
import { PUZZLE_RULES } from '../../../src/puzzles/rules/index.ts';
import type { PuzzleTypeData } from '../../../src/puzzles/rules/index.ts';
import type { PuzzleLocalId, Rect } from '../../../src/story/staging.ts';
import { placeholders } from '../../../src/world/values.ts';
import type { Hotspot, HotspotKey, RoomId } from '../../../src/world/types.ts';
import type { Finding, Severity } from '../lint.ts';
import type { WorldLint, WorldLintInput } from './index.ts';
import type { ModuleText, TextWalker } from './texts.ts';

/**
 * The per-room bound (§6.5): at most four labels, each at most 512 x 256 canonical px, so one room's labels are at
 * most 4 x 512 x 256 x 4 B = 2 MiB - the `LABELS_BOUND` the budget's step window charges per room window.
 */
export const MAX_LABELS_PER_ROOM = 4;
export const LABEL_MAX_W = 512;
export const LABEL_MAX_H = 256;
export const LABEL_BYTES_PER_PX = 4;
/** A generated record's id holds the text at most 64 chars (scene/registry.ts), so it never needs a hash. */
export const LABEL_MAX_TEXT = 64;
/** The mask of a placeholder whose puzzle nobody here knows (world/values.ts's `UNKNOWN_MASK`): three characters. */
const UNKNOWN_MASK_LEN = 3;

/** Every `world/label-*` code with its severity: all errors, so `npm run story` never ships a label no player can read. */
export const LABEL_CODES = {
  'world/label-size': 'E',
  'world/label-anchor': 'E',
  'world/label-id': 'E',
} as const satisfies Readonly<Record<string, Severity>>;
type LabelCode = keyof typeof LABEL_CODES;

/** One room's anchors (`visualsOf`'s `PropView.at`): its hotspots and its decor, by anchor key. */
type Anchors = { readonly hotspots: ReadonlyMap<string, Hotspot>; readonly decor: ReadonlyMap<string, Rect> };

/** Whether `a` lies inside `b`, both in room source px. */
function inside(a: Rect, b: Rect): boolean {
  return a[0] >= b[0] && a[1] >= b[1] && a[0] + a[2] <= b[0] + b[2] && a[1] + a[3] <= b[1] + b[3];
}

/**
 * The characters `text` renders to at its longest: each placeholder at its longest rendering (the answer's length
 * times the digits of its max, joined by '-' when the answer is not single-digit), an unknown puzzle as its mask.
 */
function renderedLength(text: string, shapeOf: (pid: string) => { readonly len: number; readonly max: number } | null): number {
  const parsed = placeholders(text);
  if (!parsed.ok) {
    return [...text].length; // `world/placeholder` refuses the text itself; the size rule never crashes on it
  }
  let out = 0;
  let cursor = 0;
  for (const span of parsed.value) {
    out += [...text.slice(cursor, span.start)].length;
    const shape = shapeOf(span.ph.puzzle);
    if (shape === null) {
      out += UNKNOWN_MASK_LEN;
    } else if (span.ph.index !== null) {
      out += String(shape.max).length;
    } else {
      out += shape.len * String(shape.max).length + (shape.max <= 9 ? 0 : shape.len - 1);
    }
    cursor = span.end;
  }
  return out + [...text.slice(cursor)].length;
}

/**
 * `labels`' lint of one world, in source order per room: `world/label-size` (the count, the box, the rendered text),
 * `world/label-id` (an id twice in one room) and `world/label-anchor` (`on` is `bg` or an anchor the room draws, never a
 * take hotspot's, and the rect lies inside that anchor's).
 */
export function labelsFindings(input: WorldLintInput): Finding[] {
  const out: Finding[] = [];
  const d = input.world.mods.labels;
  const report = (code: LabelCode, path: string, message: string): void => {
    out.push({ code, severity: LABEL_CODES[code], file: input.file, line: input.line(path), message: `${path}: ${message}` });
  };
  if (Object.keys(d.rooms).length === 0) {
    return out;
  }
  const w = input.world;
  const shapeOf = (pid: string): { readonly len: number; readonly max: number } | null => {
    const p = own(w.puzzles, pid as PuzzleLocalId);
    if (p === undefined) {
      return null;
    }
    const rules: PuzzleTypeData<string, unknown> = PUZZLE_RULES[p.type];
    return rules.answerShape(p.params);
  };
  /** Whether module `visual` gives the anchor states of its own: an object hotspot with no prop still draws then. */
  const drawsStates = (anchor: string): boolean => {
    const v = own(w.mods.visual.hotspots, anchor as HotspotKey);
    return v !== undefined && Object.keys(v.states).length > 0;
  };
  // The first definition of each room id wins (`world/duplicate-id` rejects the others).
  const rooms = new Map<RoomId, Anchors>();
  for (const s of Object.values(w.sections)) {
    for (const [id, r] of Object.entries(s.rooms)) {
      const rid = id as RoomId; // a key of a decoded section's rooms
      if (rooms.has(rid)) {
        continue;
      }
      const hotspots = new Map<string, Hotspot>();
      for (const h of r.hotspots) {
        hotspots.set(hotspotKey(rid, h.id), h);
      }
      const decor = new Map<string, Rect>();
      for (const x of own(w.mods.visual.decor, rid) ?? []) {
        decor.set(`${rid}~${x.id}`, x.rect);
      }
      rooms.set(rid, { hotspots, decor });
    }
  }
  for (const [id, labels] of Object.entries(d.rooms)) {
    const rid = id as RoomId; // a key of a decoded `rooms`
    const path = d.paths[`room:${id}`] ?? '';
    if (labels.length > MAX_LABELS_PER_ROOM) {
      report('world/label-size', path, `${labels.length} labels: at most ${MAX_LABELS_PER_ROOM} per room (§6.5)`);
    }
    const seen = new Map<string, number>();
    labels.forEach((label, i) => {
      const at = `${path}.labels.${i}`;
      const first = seen.get(label.id);
      if (first === undefined) {
        seen.set(label.id, i);
      } else {
        report('world/label-id', `${at}.id`, `'${label.id}' repeats label ${first} of this room: an id is unique per room (§6.5)`);
      }
      const w2 = label.rect[2];
      const h = label.rect[3];
      if (w2 > LABEL_MAX_W || h > LABEL_MAX_H) {
        report('world/label-size', `${at}.rect`, `${w2} x ${h} is over ${LABEL_MAX_W} x ${LABEL_MAX_H} canonical px (§6.5)`);
      }
      const rendered = renderedLength(label.text.ru, shapeOf);
      if (rendered > LABEL_MAX_TEXT) {
        report('world/label-size', `${at}.text`, `the rendered text is ${rendered} characters: at most ${LABEL_MAX_TEXT}, so a generated record's id never needs a hash (§6.5)`);
      }
      if (label.on === 'bg') {
        return;
      }
      const anchors = rooms.get(rid);
      const hotspot = anchors?.hotspots.get(label.on);
      const decor = anchors?.decor.get(label.on);
      if (hotspot !== undefined) {
        if (hotspot.kind === 'take') {
          report('world/label-anchor', `${at}.on`, `'${label.on}' is a take hotspot's anchor: the prop leaves the room when it is taken (§6.5)`);
        } else if (hotspot.kind !== 'object' || (hotspot.prop === null && !drawsStates(label.on))) {
          report('world/label-anchor', `${at}.on`, `'${label.on}' draws no picture: not an anchor of room ${rid} (§6.5)`);
        } else if (!inside(label.rect, hotspot.rect)) {
          report('world/label-anchor', `${at}.rect`, `the rect lies outside its anchor's rect ${JSON.stringify(hotspot.rect)} (§6.5)`);
        }
      } else if (decor !== undefined) {
        if (!inside(label.rect, decor)) {
          report('world/label-anchor', `${at}.rect`, `the rect lies outside its anchor's rect ${JSON.stringify(decor)} (§6.5)`);
        }
      } else {
        report('world/label-anchor', `${at}.on`, `'${label.on}' is no anchor of room ${rid}: 'bg' or a hotspot or decor anchor it draws (§6.5)`);
      }
    });
  }
  return out;
}

export const LABELS_LINT: WorldLint<LabelCode> = { id: 'labels', codes: LABEL_CODES, lint: labelsFindings };

/**
 * The labels' texts in source order: each a `read` line at its own source path, whose reach is the room it sits in -
 * the room is what puts a label on screen, and a label is a surface the player reads at leisure (a clue may name it).
 */
export const LABELS_TEXTS: TextWalker<LabelsData> = (_w, d, at) => {
  const out: ModuleText[] = [];
  for (const [id, labels] of Object.entries(d.rooms)) {
    const room = id as RoomId; // a key of a decoded `rooms`
    labels.forEach((label, i) => {
      out.push({ text: label.text, path: `${at.room(room)}.labels.${i}.text`, role: 'read', reach: [{ visited: room }] });
    });
  }
  return out;
};
