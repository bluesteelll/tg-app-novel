// Module `carry`'s data half (engine plan §6.6): a giving world's `items.<id>.carry: true` marks an item it may carry
// out of its chapter; a receiving world's top-level `inherits: [{ id, required }]` names the items its chapter starts
// with, each required (held in every start) or optional (held or not). Engine half: decoded at chapter load into
// `world.mods.carry`, written back by `encode` for emission and the version hash. Function declarations and types only:
// mechanics/data/index.ts builds the entry from them; it imports nothing from data/conditions.ts, so it is off the
// registry's load cycle. Its data is plain JSON. Whether a carry holds across the chapters (story/items.json, the giver's
// paths and leaves) is the story gate's (client/scripts/story/mechanics/carry.ts). It keeps no fact and no slice. Pure.
import type { WorldState } from '../../explore/state.ts';
import type { Result } from '../../story/catalog.ts';
import type { ItemId } from '../../world/types.ts';
import type { Issue, KernelWorld, OwnedAt, OwnedRaw } from '../contract.ts';

/** One inherited item: `required` holds it in every start of the receiver; an optional one is held or not. */
export type Inherit = { readonly id: ItemId; readonly required: boolean };

export type CarryData = {
  /** The items this world marks `carry: true`, in source order. */
  readonly marks: readonly ItemId[];
  /** The items its chapter inherits, in source order. */
  readonly inherits: readonly Inherit[];
};

const ID_RE = /^[a-z][a-z0-9_]*$/;
const KEYS = ['id', 'required'];

/** Strict: a mark is `true` only, `inherits` a list of exactly `{ id, required }` with no repeated id; every issue at its
 *  path. */
export function decodeCarry(raw: OwnedRaw): Result<CarryData, Issue[]> {
  const error: Issue[] = [];
  const marks: ItemId[] = [];
  const inherits: Inherit[] = [];
  const seen = new Set<string>();
  for (const a of raw) {
    if (a.place === 'item') {
      if (a.raw['carry'] === true) {
        marks.push(a.id as ItemId); // an item place's id is its decoded key
      } else {
        error.push({ path: `${a.path}.carry`, reason: 'shape', detail: 'not true (omit the key)' });
      }
      continue;
    }
    const list = a.raw['inherits'];
    if (!Array.isArray(list)) {
      error.push({ path: 'inherits', reason: 'shape', detail: 'not an array' });
      continue;
    }
    list.forEach((v: unknown, n) => {
      const path = `inherits.${n}`;
      if (typeof v !== 'object' || v === null || Array.isArray(v)) {
        error.push({ path, reason: 'shape', detail: 'not an { id, required } object' });
        return;
      }
      const e = v as Readonly<Record<string, unknown>>; // an object, checked above
      for (const k of Object.keys(e).filter((x) => !KEYS.includes(x))) {
        error.push({ path: `${path}.${k}`, reason: 'shape', detail: 'unknown key (expected id, required)' });
      }
      const id = e['id'];
      const required = e['required'];
      if (typeof id !== 'string' || !ID_RE.test(id)) {
        error.push({ path: `${path}.id`, reason: 'id', detail: `not an item id ${ID_RE.source}` });
      } else if (seen.has(id)) {
        error.push({ path: `${path}.id`, reason: 'shape', detail: `'${id}' repeats` });
      } else {
        seen.add(id);
        if (typeof required !== 'boolean') {
          error.push({ path: `${path}.required`, reason: 'shape', detail: 'not a boolean' });
        } else {
          inherits.push({ id: id as ItemId, required }); // an id by the pattern; its item is the story gate's
        }
      }
    });
  }
  return error.length > 0 ? { ok: false, error } : { ok: true, value: { marks, inherits } };
}

/** The inverse of `decodeCarry`: a world that carries nothing encodes [], so its body and version are unchanged. */
export function encodeCarry(d: CarryData): OwnedRaw {
  const marks = d.marks.map((id): OwnedAt => ({ place: 'item', id, path: `items.${id}`, raw: { carry: true } }));
  return d.inherits.length === 0 ? marks : [...marks, { place: 'world', id: '', path: '', raw: { inherits: d.inherits } }];
}

/** It keeps no fact and no slice: the chapter start's items are the runtime's (§6.6). */
export function normalizeCarry(_w: KernelWorld, s: WorldState): WorldState {
  return s;
}

/**
 * The items a chapter carries out of its world: the ones it holds that the world marks `carry: true`, in held order. A
 * chapter without a world carries nothing. An item the chapter itself inherited and re-marks is included: the decoder
 * puts every marked item place into `marks`, so a chain keeps its item.
 */
export function carriedOut(w: KernelWorld | null, s: WorldState): readonly ItemId[] {
  return w === null ? [] : s.held.filter((id) => w.mods.carry.marks.includes(id));
}

/**
 * The world a receiving chapter starts with: the inherited items that were carried out of the giver, plus every
 * required one, in `inherits` order. Nothing to hold - no world, or no `inherits` - answers `empty` itself, the
 * shared frozen constant its caller passes, so a start allocates nothing and can never write through the constant.
 * The constant is a parameter (fork F12): a value import of `explore/state.ts` here makes the bundler hoist that
 * module into a chunk of its own, which the engine chunk then imports statically (`scan: engine-static-deps`).
 */
export function chapterStartWorld(w: KernelWorld | null, carried: readonly ItemId[], empty: WorldState): WorldState {
  if (w === null || w.mods.carry.inherits.length === 0) {
    return empty;
  }
  return { ...empty, held: w.mods.carry.inherits.filter((e) => e.required || carried.includes(e.id)).map((e) => e.id) };
}

/**
 * A required inherited item a save lacks joins `held`, whatever the world's version: the save is one play produced
 * before the item became required, or one that dropped it. A spent item (in `used`) never comes back, and an optional
 * one is never forced on a save. Nothing to add answers `s` itself, so a resume allocates nothing and cannot double-add.
 */
export function rearmCarried(w: KernelWorld, s: WorldState): WorldState {
  const add = w.mods.carry.inherits.filter((e) => e.required && !s.held.includes(e.id) && !s.used.includes(e.id)).map((e) => e.id);
  return add.length === 0 ? s : { ...s, held: [...s.held, ...add] };
}
