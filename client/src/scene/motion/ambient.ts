// The ambient sources (docs/plans/shots §5.7, lane SH9): a shot's flicker, a loop's frames and a particle pool as pure
// `AmbientSource` factories over the render loop's clocks. No Pixi, no GSAP, no DOM and no clock of its own: the executor
// owns the sprites and hands each source the write it needs, and a pool's randomness is injected. Every source writes
// its state once when it is made, so the stage shows it at build before the loop's first tick. `sway` is not built here
// (RULING 201 (d) Q5): the executor registers no source for it.
import type { AmbientSource, AmbientTime } from '../render-loop.ts';
import type { AmbientRig } from '../../story/shots.ts';

export type FlickerRig = Extract<AmbientRig, { readonly kind: 'flicker' }>;
export type LoopRig = Extract<AmbientRig, { readonly kind: 'loop' }>;
export type ParticlesRig = Extract<AmbientRig, { readonly kind: 'particles' }>;

/** A loop steps at most this many frames a second (05a §5.7). */
export const MAX_LOOP_FPS = 12;
/** A particle pool holds at most this many sprites (05a §5.7). */
export const MAX_PARTICLES = 48;
/** Reduced motion runs a flicker at half its amplitude (05a §5.7). */
export const REDUCED_FLICKER = 0.5;

/** One pool sprite: where it sits (plate px), how strongly it shows, and how many times its slot has respawned. */
export type ParticleState = {
  readonly x: number;
  readonly y: number;
  readonly alpha: number;
  readonly scale: number;
  readonly gen: number;
};

/** A lattice value in [0, 1) for the integer `n`: a hash of the index, so a flicker needs no randomness of its own. */
function hash(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/** Smooth noise in [0, 1] at `u`: the lattice values either side, smoothstep between them. */
function noise(u: number): number {
  const i = Math.floor(u);
  const f = u - i;
  const s = f * f * (3 - 2 * f);
  return hash(i) + (hash(i + 1) - hash(i)) * s;
}

/** The alpha a flicker shows at `tc` (ms): `amp · noise(t · hz)`, halved under reduced motion. */
export function flickerAlpha(rig: FlickerRig, tc: number, reduced = false): number {
  return rig.amp * (reduced ? REDUCED_FLICKER : 1) * noise((tc / 1_000) * rig.hz);
}

/**
 * A light member's alpha breathing inside its amplitude. `reduced`: the mode the stage is built under, so the write the
 * source makes when it is made is already the reduced one; a later flip is written by the next drawn tick.
 */
export function flickerSource(rig: FlickerRig, write: (alpha: number) => void, reduced = false): AmbientSource {
  let isReduced = reduced;
  write(flickerAlpha(rig, 0, isReduced));
  return {
    layer: rig.z === 'front' ? 'top' : 'stage',
    continuous: () => true,
    step: (time: AmbientTime) => write(flickerAlpha(rig, time.tc, isReduced)),
    nextChangeMs: () => null,
    setMode: (m) => {
      if (m.reduced === isReduced) {
        return false;
      }
      isReduced = m.reduced;
      return true;
    },
  };
}

/**
 * A loop's frames stepped at its fps (at most MAX_LOOP_FPS), a discrete source: it announces the ms to its next frame
 * and the loop draws one frame there. Reduced motion holds frame 0 and announces nothing.
 */
export function loopSource(rig: LoopRig, write: (index: number) => void): AmbientSource {
  const frames = rig.frames.length;
  const frameMs = 1_000 / Math.min(MAX_LOOP_FPS, Math.max(1, rig.fps));
  let isReduced = false;
  const indexAt = (t: number): number => (frames === 0 ? 0 : Math.floor(t / frameMs) % frames);
  write(0);
  return {
    layer: rig.z === 'front' ? 'top' : 'stage',
    continuous: () => false,
    step: (time: AmbientTime) => write(isReduced ? 0 : indexAt(time.t)),
    nextChangeMs: (time: AmbientTime) => (isReduced || frames < 2 ? null : frameMs - (time.t % frameMs)),
    setMode: (m) => {
      if (m.reduced === isReduced) {
        return false;
      }
      isReduced = m.reduced;
      if (isReduced) {
        write(0);
      }
      return true;
    },
  };
}

type Particle = { x: number; y: number; vx: number; vy: number; age: number; life: number; scale: number; gen: number };

/** Per preset: the drift (plate px a second), the life (s) and the edge of the rect a sprite enters at. */
const PRESET = {
  dust: { vx: [-12, 12], vy: [-6, 6], life: [6, 12], edge: 'any' },
  rain: { vx: [-30, 30], vy: [900, 1_400], life: [1.2, 2.4], edge: 'top' },
  snow: { vx: [-25, 25], vy: [40, 90], life: [5, 10], edge: 'top' },
  embers: { vx: [-25, 25], vy: [-150, -60], life: [1.5, 3.5], edge: 'bottom' },
} as const;

/**
 * A pool of `count` sprites (at most MAX_PARTICLES) drifting by the rig's preset inside `rect`: a sprite that leaves
 * the rect or outlives its life respawns inside it, at the preset's edge. Reduced motion is off: the pool is emptied
 * once and nothing steps it again.
 */
export function particlesSource(rig: ParticlesRig, write: (list: readonly ParticleState[]) => void, rng: () => number = Math.random): AmbientSource {
  const preset = PRESET[rig.preset];
  const [x0, y0, w, h] = rig.rect;
  const between = (range: readonly [number, number]): number => range[0] + (range[1] - range[0]) * rng();
  const spawn = (p: Particle): void => {
    p.x = x0 + rng() * w;
    p.y = preset.edge === 'top' ? y0 + rng() * h * 0.05 : preset.edge === 'bottom' ? y0 + h - rng() * h * 0.05 : y0 + rng() * h;
    p.vx = between(preset.vx);
    p.vy = between(preset.vy);
    p.life = between(preset.life);
    p.age = 0;
    p.scale = 0.6 + rng() * 0.8;
    p.gen += 1;
  };
  const outside = (p: Particle): boolean => p.x < x0 || p.x > x0 + w || p.y < y0 || p.y > y0 + h;
  const state = (p: Particle): ParticleState => ({
    x: p.x,
    y: p.y,
    // In over the first 15% of its life, out over the last 35%.
    alpha: Math.min(1, p.age / (0.15 * p.life)) * Math.min(1, (p.life - p.age) / (0.35 * p.life)),
    scale: p.scale,
    gen: p.gen,
  });
  const count = Math.min(MAX_PARTICLES, Math.max(0, Math.floor(rig.count)));
  const pool: Particle[] = Array.from({ length: count }, () => {
    const p: Particle = { x: 0, y: 0, vx: 0, vy: 0, age: 0, life: 1, scale: 1, gen: 0 };
    spawn(p);
    p.gen = 0;
    return p;
  });
  const show = (): void => write(pool.map(state));
  let isReduced = false;
  let last: number | null = null;
  show();
  return {
    layer: 'stage',
    continuous: () => !isReduced,
    step: (time: AmbientTime) => {
      if (isReduced) {
        return;
      }
      const dt = last === null ? 0 : Math.max(0, (time.tc - last) / 1_000);
      last = time.tc;
      for (const p of pool) {
        p.age += dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.age >= p.life || outside(p)) {
          spawn(p);
        }
      }
      show();
    },
    nextChangeMs: () => null,
    setMode: (m) => {
      if (m.reduced === isReduced) {
        return false;
      }
      isReduced = m.reduced;
      // Off: the pool is emptied once, and the stage's sprites are hidden by the executor. Back on: it shows at once.
      if (isReduced) {
        write([]);
      } else {
        show();
      }
      return true;
    },
  };
}
