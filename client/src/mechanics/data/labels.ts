// Module `labels`' data half (per-player §6.2, §6.5): a room's `labels` - small texts drawn on the art, each on the
// room's bg or on one of its anchors, in a style of its own. Engine half: decoded at chapter load into
// `world.mods.labels`, written back by `encode` for emission and the version hash. Function declarations and types
// only: mechanics/data/index.ts builds the entry from them. Its data is plain JSON. A label reads no fact and gates
// nothing: the producer sends the room's set and the executor holds an anchored label until its anchor is on stage.
// Pure.
import type { WorldState } from '../../explore/state.ts';
import type { LabelStyleId } from '../../scene/executor.ts';
import type { Result } from '../../story/catalog.ts';
import type { LineId, Rect } from '../../story/staging.ts';
import type { RoomId, WorldText } from '../../world/types.ts';
import type { AnchorKey, DecodeCtx, Issue, IssueReport, KernelWorld, OwnedAt, OwnedRaw } from '../contract.ts';

/**
 * The styles a label may name, as this lock's own source of truth: `satisfies` reddens `check` when the scene's union
 * drops one, and `decode` refuses a style outside it, so a typo is a story-gate error and never a device-only failure.
 */
export const LABEL_STYLES = ['brass', 'ink', 'chalk'] as const satisfies readonly LabelStyleId[];

/** One label of a room: its id (unique in the room), the anchor it sits on, its box in room source px, its text, its style. */
export type LabelSource = {
  readonly id: string;
  readonly on: 'bg' | AnchorKey;
  readonly rect: Rect;
  readonly text: WorldText;
  readonly style: LabelStyleId;
};

export type LabelsData = {
  /** Each room's labels, in source order; a room without labels is absent. */
  readonly rooms: Readonly<Record<RoomId, readonly LabelSource[]>>;
  /** Each owned place's source path, by `<place>:<id>` (`OwnedAt.path`): `encode` writes every value back there. */
  readonly paths: Readonly<Record<string, string>>;
};

type Obj = Readonly<Record<string, unknown>>;

const ID_RE = /^[a-z][a-z0-9_]*$/;
const KEYS = ['id', 'on', 'rect', 'text', 'style'];

function isObject(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The kernel's strict keys: each key outside `known` and each of `need` missing is reported; not an object reads as {}. */
function keysOf(v: unknown, path: string, report: IssueReport, known: readonly string[], need: readonly string[] = known): Obj {
  if (!isObject(v)) {
    report(path, 'shape', `not an object of ${known.join(', ')}`);
    return {};
  }
  for (const k of Object.keys(v)) {
    if (!known.includes(k)) {
      report(`${path}.${k}`, 'shape', `unknown key (expected ${known.join(', ')})`);
    }
  }
  for (const k of need) {
    if (!Object.hasOwn(v, k)) {
      report(`${path}.${k}`, 'shape', 'missing');
    }
  }
  return v;
}

/** An id (the kernel's pattern): a label's own id, unique in its room (the story gate's `world/label-id`). */
function idOf(v: unknown, path: string, report: IssueReport): string {
  if (typeof v !== 'string' || !ID_RE.test(v)) {
    report(path, 'id', `not an id ${ID_RE.source}`);
  }
  return v as string; // an id unless reported above (the result is dropped then)
}

/** `'bg'` or an anchor key; whether that anchor is one of the room's is the story gate's (`world/label-anchor`). */
function onOf(v: unknown, path: string, report: IssueReport): 'bg' | AnchorKey {
  if (typeof v !== 'string' || v === '') {
    report(path, 'shape', "not a string: 'bg' or an anchor key");
    return 'bg';
  }
  return v as 'bg' | AnchorKey;
}

/** Integer source px of the 1080×2048 room space, as the kernel's `rect`: x, y ≥ 0 and w, h > 0. */
function rectOf(v: unknown, path: string, report: IssueReport): Rect {
  if (!Array.isArray(v) || v.length !== 4 || !v.every((n: unknown, i) => Number.isInteger(n) && (n as number) >= (i < 2 ? 0 : 1))) {
    report(path, 'shape', 'not [x, y, w, h] in integers, x, y ≥ 0, w, h > 0');
  }
  return v as Rect; // a rect unless reported above (the result is dropped then)
}

function styleOf(v: unknown, path: string, report: IssueReport): LabelStyleId {
  const style = LABEL_STYLES.find((s) => s === v);
  if (style === undefined) {
    report(path, 'shape', `not one of ${LABEL_STYLES.join(', ')}`);
    return LABEL_STYLES[0];
  }
  return style;
}

function labelOf(v: unknown, path: string, ctx: DecodeCtx, report: IssueReport): LabelSource {
  const o = keysOf(v, path, report, KEYS);
  const has = (k: string): boolean => Object.hasOwn(o, k);
  return {
    id: has('id') ? idOf(o['id'], `${path}.id`, report) : '',
    on: has('on') ? onOf(o['on'], `${path}.on`, report) : 'bg',
    rect: has('rect') ? rectOf(o['rect'], `${path}.rect`, report) : [0, 0, 1, 1],
    text: has('text') ? ctx.text(o['text'], `${path}.text`, report) : { id: '' as LineId, ru: '' },
    style: has('style') ? styleOf(o['style'], `${path}.style`, report) : LABEL_STYLES[0],
  };
}

/** Strict keys, every issue reported, each at its source path. An empty `labels` list is the default. */
export function decodeLabels(raw: OwnedRaw, ctx: DecodeCtx): Result<LabelsData, Issue[]> {
  const error: Issue[] = [];
  const report: IssueReport = (path, reason, detail) => {
    error.push({ path, reason, detail });
  };
  const rooms: Record<string, readonly LabelSource[]> = {};
  const paths: Record<string, string> = {};
  for (const a of raw) {
    const list = a.raw['labels'];
    if (!Array.isArray(list)) {
      report(`${a.path}.labels`, 'shape', 'not an array of labels');
      continue;
    }
    if (list.length === 0) {
      continue; // the default: nothing to draw, nothing to write back
    }
    rooms[a.id] = list.map((v: unknown, i) => labelOf(v, `${a.path}.labels.${i}`, ctx, report));
    paths[`room:${a.id}`] = a.path;
  }
  return error.length > 0 ? { ok: false, error } : { ok: true, value: { rooms, paths } };
}

/** The inverse of `decodeLabels`: a world without `labels` keys encodes [], so its body is unchanged. */
export function encodeLabels(d: LabelsData): OwnedRaw {
  return Object.entries(d.rooms).map(([id, labels]): OwnedAt => ({ place: 'room', id, path: d.paths[`room:${id}`] ?? '', raw: { labels } }));
}

/** It keeps no fact and no slice: a label is drawn, never a condition. */
export function normalizeLabels(_w: KernelWorld, s: WorldState): WorldState {
  return s;
}
