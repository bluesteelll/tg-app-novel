// A hair lock's bend about its root (docs/plans/shots §5.6, S18; lane SH8): the lock's 5 x 8 lattice over its member's
// box and its rotation about `CastRig.hair[].pivot`, pure, so it runs in node with no Pixi and no GSAP. The mesh is
// made by the stage adapter and the executor's drive writes these offsets into it, over the render loop's continuous
// clock.
import type { Box } from '../../story/shots.ts';

/** The lock's lattice (S18 / CH D24): 5 x 8 vertices, vertex (i, j) at (x + i w / 4, y + j h / 7), index j x cols + i. */
export const HAIR_COLS = 5;
export const HAIR_ROWS = 8;
/**
 * SH8's defaults: the amplitude CH §7 gives is not in this repository and `08-spikes.md:7` routes every amplitude to
 * OQ12, so the lane ships a calm 2 deg on a 5.2 s period and says so.
 */
export const HAIR_BEND_RAD = (2 * Math.PI) / 180;
export const HAIR_PERIOD_MS = 5_200;

/** The bend in rad at `tc` ms on the loop's continuous clock; `phase` (rad) shifts the curve. */
export function hairBend(tc: number, phase = 0): number {
  return HAIR_BEND_RAD * Math.sin((2 * Math.PI * tc) / HAIR_PERIOD_MS + phase);
}

/** The lattice row nearest the pivot's y: the lock's root, the row that does not move. */
export function hairRootRow(box: Box, pivot: readonly [number, number]): number {
  const step = box[3] / (HAIR_ROWS - 1);
  return Math.min(HAIR_ROWS - 1, Math.max(0, Math.round((pivot[1] - box[1]) / step)));
}

/**
 * Every lattice vertex's offset under `bend` rad: x then y per vertex, index j x cols + i (what the mesh's positions
 * take). A row rotates about the pivot by the share of the bend its distance from the root row gives, so the root row
 * stays where the head holds it and the lock curves to its tip.
 */
export function hairOffsets(box: Box, pivot: readonly [number, number], bend: number): Float32Array {
  const out = new Float32Array(HAIR_COLS * HAIR_ROWS * 2);
  const root = hairRootRow(box, pivot);
  const reach = Math.max(1, HAIR_ROWS - 1 - root);
  for (let j = 0; j < HAIR_ROWS; j += 1) {
    const angle = (bend * (j - root)) / reach;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const y = box[1] + (j * box[3]) / (HAIR_ROWS - 1) - pivot[1];
    for (let i = 0; i < HAIR_COLS; i += 1) {
      const x = box[0] + (i * box[2]) / (HAIR_COLS - 1) - pivot[0];
      const k = j * HAIR_COLS + i;
      out[2 * k] = x * cos - y * sin - x;
      out[2 * k + 1] = x * sin + y * cos - y;
    }
  }
  return out;
}
