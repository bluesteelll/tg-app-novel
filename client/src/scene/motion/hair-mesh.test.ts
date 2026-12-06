// A hair lock's bend about its root (docs/plans/shots §5.6, S18; lane SH8): the lock's 5 x 8 lattice and its rotation
// about `CastRig.hair[].pivot`, pure, so it runs in node with no Pixi and no GSAP. The offsets are stored as float32
// (they are a mesh's position buffer), so every comparison here is close to 1e-4 px, never exact.
import { expect, test } from 'vitest';

import type { Box } from '../../story/shots.ts';
import { HAIR_BEND_RAD, HAIR_COLS, HAIR_PERIOD_MS, HAIR_ROWS, hairBend, hairOffsets, hairRootRow } from './hair-mesh.ts';

/** A lock hanging from the head: its box, and a pivot near its top edge - never the box centre (M-SH8k reads the pivot). */
const BOX: Box = [200, 460, 200, 120];
const PIVOT: readonly [number, number] = [280, 470];
/** Vertex (i, j) of the lattice the module documents: (x + i w / 4, y + j h / 7), index j x cols + i. */
const rest = (i: number, j: number): readonly [number, number] => [BOX[0] + (i * BOX[2]) / (HAIR_COLS - 1), BOX[1] + (j * BOX[3]) / (HAIR_ROWS - 1)];
const offsetAt = (o: Float32Array, i: number, j: number): readonly [number, number] => {
  const k = j * HAIR_COLS + i;
  return [o[2 * k] ?? 0, o[2 * k + 1] ?? 0];
};

test("hair-mesh: a lock's grid is 5 x 8 vertices over its member's box", () => {
  expect([HAIR_COLS, HAIR_ROWS]).toEqual([5, 8]);
  const o = hairOffsets(BOX, PIVOT, 0.05);
  expect(o).toHaveLength(HAIR_COLS * HAIR_ROWS * 2);
  // The tip row is the furthest from the root row, so it takes the whole bend: its last vertex is its rest position in
  // the box's lattice, rotated about the pivot. That pins both the lattice and the rotation's centre.
  const [x, y] = rest(HAIR_COLS - 1, HAIR_ROWS - 1);
  const [dx, dy] = [x - PIVOT[0], y - PIVOT[1]];
  const [cos, sin] = [Math.cos(0.05), Math.sin(0.05)];
  const at = offsetAt(o, HAIR_COLS - 1, HAIR_ROWS - 1);
  expect(at[0]).toBeCloseTo(dx * cos - dy * sin - dx, 4);
  expect(at[1]).toBeCloseTo(dx * sin + dy * cos - dy, 4);
});

test('hair-mesh: a lock bends about its pivot and its root row does not move', () => {
  const o = hairOffsets(BOX, PIVOT, 0.05);
  const root = hairRootRow(BOX, PIVOT);
  // The lattice row nearest the pivot is the root: its vertices keep their rest positions exactly.
  for (let i = 0; i < HAIR_COLS; i += 1) {
    expect(offsetAt(o, i, root)).toEqual([0, 0]);
  }
  // Every vertex is a rotation about the pivot, so it keeps its distance from it.
  for (let j = 0; j < HAIR_ROWS; j += 1) {
    for (let i = 0; i < HAIR_COLS; i += 1) {
      const [x, y] = rest(i, j);
      const [ox, oy] = offsetAt(o, i, j);
      expect(Math.hypot(x + ox - PIVOT[0], y + oy - PIVOT[1])).toBeCloseTo(Math.hypot(x - PIVOT[0], y - PIVOT[1]), 3);
    }
  }
  // The bend grows with the row's distance from the root: the lock curves to its tip.
  const swing = (j: number): number => Math.hypot(...offsetAt(o, 0, j));
  for (let j = root + 1; j < HAIR_ROWS; j += 1) {
    expect(swing(j)).toBeGreaterThan(swing(j - 1));
  }
});

test("hair-mesh: a lock's bend is zero at rest and follows the hair phase", () => {
  expect(hairBend(0)).toBe(0);
  expect([...hairOffsets(BOX, PIVOT, 0)].every((v) => v === 0)).toBe(true);
  // The peak is a quarter period in, and a phase shifts the whole curve by that much time.
  expect(hairBend(HAIR_PERIOD_MS / 4)).toBeCloseTo(HAIR_BEND_RAD, 12);
  const phase = 1.1;
  expect(hairBend(1_234, phase)).toBeCloseTo(hairBend(1_234 + (phase * HAIR_PERIOD_MS) / (2 * Math.PI)), 12);
});
