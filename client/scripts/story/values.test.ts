// The per-player build half's tests (per-player §4): the emitted domain of a type whose device shows no full-length
// configuration before input. This file's later commits add the lints' own tests beside it.
import { expect, test } from 'vitest';

import { PUZZLE_TYPES } from '../../src/puzzles/rules/index.ts';
import type { PuzzleTypeData } from '../../src/puzzles/rules/index.ts';
import type { ChapterId, PuzzleLocalId } from '../../src/story/staging.ts';
import { decodeWorldSource, toServer } from '../../src/world/decode.ts';

/** A fixture type whose device shows no full-length configuration before input: `startShown` is null. */
const CHIME: PuzzleTypeData<string, unknown> = Object.freeze({
  type: 'chime',
  check: 'commit',
  goal: 'secret',
  presentation: 'overlay',
  wrong: 'posted',
  commit: 'control',
  decodeParams: (raw: unknown) => ({ ok: true, value: raw }) as const,
  answerShape: () => ({ len: 3, max: 9 }),
  initial: () => [0, 0, 0],
  startShown: () => null,
});

const t = (id: string, ru: string): { id: string; ru: string } => ({ id, ru });

test('values: a null startShown adds no exclude', () => {
  // A pin: green on arrival, seen red on the mutation "`startShown` is always appended".
  const raw = {
    format: 1,
    items: {},
    docs: {},
    sections: {},
    puzzles: {
      chime: {
        type: 'chime',
        title: t('ch1.chime.t1tl', 'Колокольчики'),
        prompt: t('ch1.chime.p1rm', 'Три звона.'),
        closeup: null,
        params: {},
        maxAttempts: null,
        giveUp: false,
        perPlayer: { positions: [[0, 9], [0, 9], [0, 9]], distinct: false, exclude: [[1, 2, 3]] },
        hints: [],
      },
    },
  };
  const types = [...PUZZLE_TYPES, CHIME];
  const r = decodeWorldSource(raw, { types });
  if (!r.ok) {
    throw new Error(`invariant: the fixture decodes with its types: ${JSON.stringify(r.error)}`);
  }
  const entry = toServer(r.value, {}, 'ch1' as ChapterId, undefined, { types }).puzzles['chime' as PuzzleLocalId];
  // The type shows no start configuration, so the emitted domain keeps exactly the source's excludes.
  expect(entry !== undefined && 'perPlayer' in entry ? entry.perPlayer.exclude : null).toEqual([[1, 2, 3]]);
});
