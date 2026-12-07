// The ambient sources (docs/plans/shots §5.7, lane SH9): a flicker, a loop and a particle pool over the render
// loop's clocks, with the randomness fixed and the mode the test sets. Every source writes once when it is made, so
// the stage shows it before the loop's first tick.
import { expect, test } from 'vitest';

import type { AmbientMode, AmbientSource, AmbientTime } from '../render-loop.ts';
import type { Box, Member } from '../../story/shots.ts';
import type { AssetId } from '../../story/staging.ts';
import { MAX_LOOP_FPS, flickerSource, loopSource, particlesSource } from './ambient.ts';
import type { FlickerRig, LoopRig, ParticleState, ParticlesRig } from './ambient.ts';

/** A seeded generator (mulberry32): varied draws, the same on every run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MEMBER: Member = { file: 'sheet/lighthouse' as AssetId, frame: [0, 0, 64, 64], at: [0, 0, 64, 64] };
const FLICKER: FlickerRig = { kind: 'flicker', member: MEMBER, amp: 0.4, hz: 3, z: 'front' };
const LOOP: LoopRig = { kind: 'loop', frames: [MEMBER, MEMBER, MEMBER, MEMBER], fps: 4, z: 'back' };
const RECT: Box = [100, 200, 300, 400];
const PARTICLES: ParticlesRig = { kind: 'particles', preset: 'rain', sprite: MEMBER, rect: RECT, count: 12 };

const REDUCED: AmbientMode = { frozen: false, reduced: true, idle: false, covered: false };
const LIVE: AmbientMode = { frozen: false, reduced: false, idle: false, covered: false };
const at = (t: number): AmbientTime => ({ t, tc: t });

test('ambient: a loop steps its frames at its fps', () => {
  const writes: number[] = [];
  const s: AmbientSource = loopSource(LOOP, (i) => writes.push(i));
  // The first write is the one the source makes when it is made: frame 0, before any tick.
  expect(writes).toEqual([0]);
  expect(s.continuous()).toBe(false);
  expect(s.layer).toBe('stage');
  const frameMs = 1_000 / LOOP.fps;
  expect(s.nextChangeMs(at(0))).toBeCloseTo(frameMs, 6);
  const shown = (t: number): number | undefined => {
    s.step(at(t));
    return writes.at(-1);
  };
  expect([shown(0), shown(frameMs - 1), shown(frameMs), shown(frameMs * 2), shown(frameMs * 3), shown(frameMs * 4)]).toEqual([0, 0, 1, 2, 3, 0]);
  // A walk over the changes it announces visits every frame in order and wraps.
  const walked: Array<number | undefined> = [];
  let t = 0;
  for (let i = 0; i < 9; i += 1) {
    walked.push(shown(t));
    t += s.nextChangeMs(at(t)) ?? frameMs;
  }
  expect(walked).toEqual([0, 1, 2, 3, 0, 1, 2, 3, 0]);
  // The cap (05a §5.7: fps <= 12): a rig asking for more steps at the cap.
  const fast: number[] = [];
  const capped: AmbientSource = loopSource({ ...LOOP, fps: 60 }, (i) => fast.push(i));
  const cappedMs = capped.nextChangeMs(at(0)) ?? 0;
  expect(cappedMs).toBeCloseTo(1_000 / MAX_LOOP_FPS, 6);
  capped.step(at(cappedMs));
  expect(fast.at(-1)).toBe(1);
});

test('ambient: a flicker stays within its amplitude', () => {
  const writes: number[] = [];
  const s: AmbientSource = flickerSource(FLICKER, (a) => writes.push(a));
  expect(s.layer).toBe('top');
  expect(s.continuous()).toBe(true);
  expect(s.nextChangeMs(at(0))).toBeNull();
  for (let t = 0; t <= 6_000; t += 16) {
    s.step(at(t));
  }
  expect(Math.min(...writes)).toBeGreaterThanOrEqual(0);
  expect(Math.max(...writes)).toBeLessThanOrEqual(FLICKER.amp);
  // It breathes: the walk covers most of the amplitude.
  expect(Math.max(...writes)).toBeGreaterThan(FLICKER.amp * 0.6);
  expect(Math.min(...writes)).toBeLessThan(FLICKER.amp * 0.4);
  // No clock and no randomness: the same times read the same alphas on another source.
  const again: number[] = [];
  const other: AmbientSource = flickerSource(FLICKER, (a) => again.push(a));
  for (let t = 0; t <= 6_000; t += 16) {
    other.step(at(t));
  }
  expect(again).toEqual(writes);
});

test('ambient: particles respawn inside their rect', () => {
  const writes: Array<readonly ParticleState[]> = [];
  const s: AmbientSource = particlesSource(PARTICLES, (list) => writes.push(list), seeded(7));
  const inside = (p: ParticleState): boolean => p.x >= RECT[0] && p.x <= RECT[0] + RECT[2] && p.y >= RECT[1] && p.y <= RECT[1] + RECT[3];
  // The pool the source writes when it is made, before any tick.
  expect(writes).toHaveLength(1);
  expect(writes[0]).toHaveLength(PARTICLES.count);
  expect(writes[0]?.every(inside)).toBe(true);
  for (let t = 0; t <= 8_000; t += 16) {
    s.step(at(t));
  }
  // Rain falls out of the rect and comes back inside it: every write is inside, and the pool really respawned.
  expect(writes.every((list) => list.every(inside))).toBe(true);
  const last = writes.at(-1) ?? [];
  expect(last).toHaveLength(PARTICLES.count);
  expect(last.some((p) => p.gen > 0)).toBe(true);
  // The cap (05a §5.7: count <= 48).
  const capped: Array<readonly ParticleState[]> = [];
  const many: AmbientSource = particlesSource({ ...PARTICLES, count: 96 }, (list) => capped.push(list), seeded(7));
  expect(capped[0]).toHaveLength(48);
  expect(many.continuous()).toBe(true);
});

test('ambient: reduced motion halves flicker and stops particles', () => {
  const walk = (mode: AmbientMode): number[] => {
    const out: number[] = [];
    const s: AmbientSource = flickerSource(FLICKER, (a) => out.push(a));
    s.setMode(mode);
    for (let t = 0; t <= 4_000; t += 16) {
      s.step(at(t));
    }
    // The first write is the one the source made before the mode was set.
    return out.slice(1);
  };
  const full = walk(LIVE);
  const half = walk(REDUCED);
  expect(Math.max(...full)).toBeLessThanOrEqual(FLICKER.amp);
  expect(Math.max(...half)).toBeLessThanOrEqual(FLICKER.amp / 2);
  expect(half).toEqual(full.map((a) => a / 2));

  const writes: Array<readonly ParticleState[]> = [];
  const p: AmbientSource = particlesSource(PARTICLES, (list) => writes.push(list), seeded(3));
  p.step(at(500));
  expect(p.setMode(REDUCED)).toBe(true);
  // Off: the pool is emptied once and nothing steps it again.
  expect(writes.at(-1)).toEqual([]);
  expect(p.continuous()).toBe(false);
  expect(p.nextChangeMs(at(1_000))).toBeNull();
  const after = writes.length;
  for (let t = 1_000; t <= 3_000; t += 16) {
    p.step(at(t));
  }
  expect(writes.length).toBe(after);
  // Back to live: the pool runs again.
  expect(p.setMode(LIVE)).toBe(true);
  p.step(at(3_500));
  expect(writes.at(-1)).toHaveLength(PARTICLES.count);
});
