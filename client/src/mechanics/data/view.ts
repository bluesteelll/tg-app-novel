// Module `view`'s data half (engine plan §6.3): a room's `view: { of }` makes it a zoom view of the room `of`, entered
// through an ordinary exit of `of` and left back to it (`leave-view`, the rules half). Engine half: decoded at chapter
// load into `world.mods.view`, written back by `encode` for emission and the version hash. Function declarations and
// types only: mechanics/data/index.ts builds the entry from them. Its data is plain JSON. A view keeps no fact and no
// slice: where the player stands is the kernel's `room`, and how a move entered it is the move's, never state. Pure.
import type { WorldState } from '../../explore/state.ts';
import type { Result } from '../../story/catalog.ts';
import type { HotspotId, RoomId } from '../../world/types.ts';
import type { Issue, KernelWorld, OwnedAt, OwnedRaw } from '../contract.ts';

export type ViewData = {
  /** Each view room's parent room, in source order; a room that is no view is absent. */
  readonly of: Readonly<Record<RoomId, RoomId>>;
  /** Local face id to its direct parent's object id, for rooms that declare inspection faces. */
  readonly inspect?: Readonly<Record<RoomId, Readonly<Record<string, HotspotId>>>>;
  /** Each view room's source path (`OwnedAt.path`): `encode` writes its `view` back there. */
  readonly paths: Readonly<Record<RoomId, string>>;
};

const ID_RE = /^[a-z][a-z0-9_]*$/;

/** Decode the parent room and optional local inspection faces. The build checks both ends of each reference. */
export function decodeView(raw: OwnedRaw): Result<ViewData, Issue[]> {
  const error: Issue[] = [];
  const of: Record<string, RoomId> = {};
  const paths: Record<string, string> = {};
  const inspect: Record<string, Record<string, HotspotId>> = {};
  for (const a of raw) {
    const path = `${a.path}.view`;
    const v = a.raw['view'];
    if (typeof v !== 'object' || v === null || Array.isArray(v)) {
      error.push({ path, reason: 'shape', detail: 'not a { of } object' });
      continue;
    }
    const fields = v as Readonly<Record<string, unknown>>; // a JSON object, checked above
    const extra = Object.keys(fields).filter((k) => k !== 'of' && k !== 'inspect');
    if (extra.length > 0) {
      error.push({ path, reason: 'shape', detail: `unknown key ${extra.join(', ')} (expected of, inspect)` });
    }
    const parent = fields['of'];
    if (typeof parent !== 'string' || !ID_RE.test(parent)) {
      error.push({ path, reason: 'id', detail: `of: not a room id ${ID_RE.source}` });
      continue;
    }
    of[a.id] = parent as RoomId; // an id by the pattern; its room is the story gate's (`world/unknown-ref`)
    paths[a.id] = a.path;
    if (Object.hasOwn(fields, 'inspect')) {
      const faces = fields['inspect'];
      if (typeof faces !== 'object' || faces === null || Array.isArray(faces)) {
        error.push({ path: `${path}.inspect`, reason: 'shape', detail: 'expected an object mapping local hotspot ids to parent hotspot ids' });
        continue;
      }
      const ids: Record<string, HotspotId> = {};
      for (const [face, target] of Object.entries(faces)) {
        if (!ID_RE.test(face) || typeof target !== 'string' || !ID_RE.test(target)) {
          error.push({ path: `${path}.inspect.${face}`, reason: 'id', detail: 'both inspection ids must be local hotspot ids' });
        } else {
          ids[face] = target as HotspotId; // checked against the id pattern
        }
      }
      inspect[a.id] = ids;
    }
  }
  return error.length > 0 ? { ok: false, error } : { ok: true, value: { of, paths, ...(Object.keys(inspect).length ? { inspect } : {}) } };
}

/** The inverse of `decodeView`: a world with no view encodes [], so its body and version are unchanged. */
export function encodeView(d: ViewData): OwnedRaw {
  return Object.entries(d.of).map(([id, of]): OwnedAt => {
    const room = id as RoomId; // a decoded view room id
    const inspect = d.inspect && Object.hasOwn(d.inspect, id) ? d.inspect[room] : undefined;
    return { place: 'room', id, path: d.paths[room] ?? '', raw: { view: inspect === undefined ? { of } : { of, inspect } } };
  });
}

/** It keeps no fact and no slice. */
export function normalizeView(_w: KernelWorld, s: WorldState): WorldState {
  return s;
}
