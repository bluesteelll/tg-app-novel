// Module `carry`'s runtime half (engine plan §6.6): the items a chapter carries out of its giver, the world a receiver
// starts with, and the required items a same-version save regains. Each test fails on its own line before the three
// functions exist, and each reads a world the app's own decoder produced, so a fixture cannot drift from the schema.
import { expect, test } from 'vitest';

import { EMPTY_WORLD_STATE } from '../explore/state.ts';
import type { WorldState } from '../explore/state.ts';
import { decodeWorldPublic, decodeWorldSource, toPublic } from '../world/decode.ts';
import type { ItemId } from '../world/types.ts';
import type { KernelWorld } from './contract.ts';
import { carriedOut, chapterStartWorld, rearmCarried } from './data/carry.ts';

// ---------------------------------------------------------------------------------------------------------------
// Fixture worlds, in the source format

type Json = Record<string, unknown>;
const txt = (id: string): Json => ({ id: `ch1.${id}.n001`, ru: id });

/**
 * A one-room world whose `items` are `items`, of which `marked` carry `carry: true`, and whose top-level `inherits` is
 * `inherits` (omitted when empty, as a world that inherits nothing writes none). The runtime form: what `ch.world` is.
 */
function world(items: readonly string[], marked: readonly string[], inherits: readonly { id: string; required: boolean }[]): KernelWorld {
  const raw: Json = {
    format: 1,
    items: Object.fromEntries(items.map((id) => [id, { name: txt(id), desc: txt(id), glyph: 'key', ...(marked.includes(id) ? { carry: true } : {}) }])),
    docs: {},
    puzzles: {},
    sections: { s: { start: 'hall', bgm: null, rooms: { hall: { bg: 'room', title: txt('hall'), onEnter: [], hotspots: [] } } } },
    ...(inherits.length === 0 ? {} : { inherits }),
  };
  const src = decodeWorldSource(raw);
  if (!src.ok) {
    throw new Error(`invariant: the fixture world decodes: ${JSON.stringify(src.error)}`);
  }
  const r = decodeWorldPublic({ ...structuredClone(toPublic(src.value)), version: '0123456789abcdef' });
  if (!r.ok) {
    throw new Error(`invariant: the public world decodes: ${JSON.stringify(r.error)}`);
  }
  return r.value;
}

const it = (s: string): ItemId => s as ItemId;
const state = (held: readonly string[], used: readonly string[] = []): WorldState => ({ ...EMPTY_WORLD_STATE, held: held.map(it), used: used.map(it) });

// ---------------------------------------------------------------------------------------------------------------
// The start world of a receiver

test('carry: the start world holds the required items and the carried optional ones', () => {
  // The receiver inherits an optional lamp, a required key and an optional coin; the giver marked the lamp and the key.
  const w = world(['key', 'lamp', 'coin'], ['key', 'lamp'], [
    { id: 'lamp', required: false },
    { id: 'key', required: true },
    { id: 'coin', required: false },
  ]);
  // (carried ∩ inherits) ∪ required(inherits), in `inherits` order: the carried lamp, then the required key.
  expect(chapterStartWorld(w, [it('lamp')], EMPTY_WORLD_STATE)).toEqual({ ...EMPTY_WORLD_STATE, held: ['lamp', 'key'] });
  // Nothing carried: the required key alone, so a new game at this chapter still holds it.
  expect(chapterStartWorld(w, [], EMPTY_WORLD_STATE).held).toEqual(['key']);
  // An item the receiver does not inherit is not held, whoever carried it.
  expect(chapterStartWorld(w, [it('lamp'), it('ghost')], EMPTY_WORLD_STATE).held).toEqual(['lamp', 'key']);
  // A start world is a fresh object: the shared frozen constant is never written through.
  expect(chapterStartWorld(w, [it('lamp')], EMPTY_WORLD_STATE)).not.toBe(EMPTY_WORLD_STATE);
});

test('carry: a receiver without inherits, or a chapter without a world, starts empty', () => {
  const bare = world(['key'], ['key'], []);
  // Non-vacuous: the giver marks the key, so only the missing `inherits` makes the start empty.
  expect(bare.mods.carry.marks).toEqual(['key']);
  expect(bare.mods.carry.inherits).toEqual([]);
  // The constant itself, not a copy of it: nothing to hold, so nothing is allocated and nothing can be written through.
  expect(chapterStartWorld(bare, [it('key')], EMPTY_WORLD_STATE)).toBe(EMPTY_WORLD_STATE);
  expect(chapterStartWorld(null, [it('key')], EMPTY_WORLD_STATE)).toBe(EMPTY_WORLD_STATE);
});

// ---------------------------------------------------------------------------------------------------------------
// What a chapter carries out, and what a same-version save regains

test('carry: carriedOut lists the held items the giving world marks', () => {
  const w = world(['key', 'lamp', 'coin'], ['key', 'coin'], []);
  // Held order, marks only: the lamp is held but unmarked, so it stays behind.
  expect(carriedOut(w, state(['key', 'lamp', 'coin']))).toEqual(['key', 'coin']);
  expect(carriedOut(w, state(['lamp']))).toEqual([]);
  // A chapter without a world carries nothing.
  expect(carriedOut(null, state(['key']))).toEqual([]);
});

test('carry: rearmCarried adds a required item absent from held and used', () => {
  const w = world(['key', 'lamp'], [], [
    { id: 'key', required: true },
    { id: 'lamp', required: false },
  ]);
  const s = state(['lamp']);
  const r = rearmCarried(w, s);
  // The required key joins the items already held; the optional lamp is not forced on anyone.
  expect(r).toEqual({ ...s, held: ['lamp', 'key'] });
  expect(r).not.toBe(s);
});

test('carry: rearmCarried never resurrects a spent item and is idempotent', () => {
  const w = world(['key'], [], [{ id: 'key', required: true }]);
  // Spent: the key is in `used`, so the save is one that used it and it must not come back.
  const spent = state([], ['key']);
  expect(rearmCarried(w, spent)).toBe(spent);
  // Armed once, then nothing left to add: the same object, so a second pass is free and cannot double-add.
  const armed = rearmCarried(w, state([]));
  expect(armed.held).toEqual(['key']);
  expect(rearmCarried(w, armed)).toBe(armed);
});
