// The scene-motion chunk's root (lane SH7, D1): the face animator, which the scene controller import()s after the
// session's first applied step; nothing reaches it statically from outside this directory (arch rule `scene-lazy`).
// SH8 adds the plate warp's pure vertex math beside it; SH10 adds the cue table's scene motions; SH9 the ambient sources.
import * as ambient from './ambient.ts';
import { createFaceAnimator, TALK_MAX_MS } from './animator.ts';
import type { MotionKit } from './animator.ts';
import * as hair from './hair-mesh.ts';
import * as sceneMotions from './scene-motions.ts';
import * as warp from './warp.ts';

/**
 * The kit the controller's `import()` hands the executor, widened by SH8: the plate warp's vertex math and a hair
 * lock's bend beside the face animator, and SH9's ambient sources (§5.7). The new members are optional, so a kit that
 * predates them (a test's fake) still fits `setMotion`; the executor reaches them only through the kit, never by
 * importing this directory.
 */
export type ShotMotionKit = MotionKit & {
  readonly warp?: typeof warp;
  readonly hair?: typeof hair;
  readonly sceneMotions?: typeof sceneMotions;
  readonly ambient?: typeof ambient;
};

export const motionKit: ShotMotionKit = { face: createFaceAnimator, talkMaxMs: TALK_MAX_MS, warp, hair, sceneMotions, ambient };
