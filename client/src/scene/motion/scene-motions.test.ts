// The scene-motion table's gate (lane SH10, cut 4.1 test 4): every named id has a builder and every builder is named,
// so a typo'd id or a dead builder cannot ship. The union is the one the cue table writes ids from.
import { expect, test } from 'vitest';

import { SCENE_MOTION_IDS } from '../../cues/stage/motions.ts';
import { SCENE_MOTIONS } from './scene-motions.ts';

test('scene-motions: every named id has a builder and every builder is named', () => {
  // Non-vacuous: the union is not empty, and it is the one `cues/stage/motions.ts` writes rows from.
  expect(SCENE_MOTION_IDS.length).toBe(4);
  expect(Object.keys(SCENE_MOTIONS).sort()).toEqual([...SCENE_MOTION_IDS].sort());
  for (const id of SCENE_MOTION_IDS) {
    expect(typeof SCENE_MOTIONS[id].build).toBe('function');
  }
});