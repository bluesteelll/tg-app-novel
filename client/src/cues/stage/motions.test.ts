// The motion gate (engine plan §8.5): every cue key has a motion a player sees, the frame's end motions fit inside its
// outro, and the data the stage and its later lanes read stays coupled.
import { expect, test } from 'vitest';

import { EMPTY_WORLD_STATE } from '../../explore/state.ts';
import type { WorldState } from '../../explore/state.ts';
import { KERNEL_FACT_KINDS, SILENT_FIELDS } from '../../mechanics/contract.ts';
import type { AnchorKey, FactKind, MechanicId, StateName } from '../../mechanics/contract.ts';
import { SCENE_MOTIONS, sceneMotionIdOf } from '../../scene/motion/scene-motions.ts';
import type { MotionNode, SceneTargets } from '../../scene/motion/scene-motions.ts';
import type { PuzzleLocalId } from '../../story/staging.ts';
import type { RoomId } from '../../world/types.ts';
import { MECHANIC_DATA } from '../../mechanics/data/index.ts';
import { MECHANIC_RULES } from '../../mechanics/rules/index.ts';
import type { PuzzleTypeData } from '../../puzzles/rules/index.ts';
import { CORE_CONTROLS, FRAME_OPEN_MS, MIN_VISIBLE_MS, MOVE_HOWS, PUZZLE_CUES, UI_STATE_CUES } from '../types.ts';
import type { ControlCue, Cue, CueEvent, CueKey, MoveHow, PuzzleCue, UiStateCue, VisualDiff } from '../types.ts';
import { keyframesVisible, LAYER_MOTIONS } from '../visible.ts';
import type { LayerMotion } from '../visible.ts';
import { CUE_MOTIONS, declaredControls, motionOf, SCENE_MOTION_IDS, UI_MOTIONS, uiMotion } from './motions.ts';
import type { MotionSpec, SceneMotionId, WithMotion } from './motions.ts';
import { PRESET_SITE, PRESETS } from './presets.ts';

type Motion = Omit<MotionSpec, 'byCause' | 'with'> | WithMotion;
type Keyed = readonly [label: string, spec: Motion];

/** The fact kinds the registries own (the kernel's and every module's), from the runtime tuples. */
function factKinds(): string[] {
  const owned = MECHANIC_DATA.flatMap((m): readonly string[] => m.owns.facts ?? []);
  return [...new Set<string>([...KERNEL_FACT_KINDS, ...owned])];
}

/** Every non-control key, built from the runtime tuples (never from `CUE_MOTIONS` itself). */
function nonControlKeys(): string[] {
  return [
    ...factKinds().flatMap((k) => [`fact:${k}:added`, `fact:${k}:removed`]),
    ...MOVE_HOWS.map((h) => `move:${h}`),
    ...MECHANIC_RULES.flatMap((r) => {
      const names: readonly string[] = r.cues;
      return names.map((c) => `module:${r.id}:${c}`);
    }),
    ...UI_STATE_CUES.map((n) => `ui-state:${n}`),
    ...PUZZLE_CUES.map((n) => `puzzle:${n}`),
  ];
}

/** Every control name: the core list and every type's and module's declared controls. */
function controls(): ControlCue[] {
  // A declared name is a `ControlCue` by derivation from the same registries.
  return [...CORE_CONTROLS, ...declaredControls().map((d) => d.name as ControlCue)];
}

/** A row's first motion, each cause variant and every `with` entry, each as its own spec. */
function specsOf(label: string, spec: MotionSpec): Keyed[] {
  const variants = Object.entries(spec.byCause ?? {}).map(([cause, v]): readonly [string, MotionSpec] => [`${label}~${cause}`, v]);
  return [[label, spec] as const, ...variants].flatMap(([l, s]): Keyed[] => [
    [l, s],
    ...(s.with ?? []).map((w, i): Keyed => [`${l} with ${i}`, w]),
  ]);
}

/** Every spec of every key: the rows, the control motions through `uiMotion`, and the gesture default. */
function everySpec(): Keyed[] {
  const rows: Readonly<Record<string, MotionSpec>> = CUE_MOTIONS;
  return [
    ...nonControlKeys().flatMap((k): Keyed[] => {
      const spec = rows[k];
      return spec === undefined ? [] : specsOf(k, spec);
    }),
    ...controls().flatMap((c) => specsOf(`ui:${c}`, uiMotion(c))),
    ...specsOf('ui gesture step', UI_MOTIONS.gesture),
  ];
}

const LAYERS = Object.entries(LAYER_MOTIONS) as readonly (readonly [string, LayerMotion])[];

test('cues: every cue key has a visible motion', () => {
  const rows: Readonly<Record<string, MotionSpec>> = CUE_MOTIONS;
  // Non-vacuous: the key set is the registries', and the table holds exactly it (a key the tuples build but the table
  // lacks, or a row no tuple names, is a divergence between the runtime tuples and the types).
  const keys = nonControlKeys();
  expect(keys.length).toBeGreaterThan(60);
  expect(Object.keys(rows).sort()).toEqual([...keys].sort());
  const problems: string[] = [];
  for (const [label, spec] of everySpec()) {
    if (!(spec.ms >= MIN_VISIBLE_MS)) {
      problems.push(`${label}: ms ${spec.ms} < ${MIN_VISIBLE_MS}`);
    }
    for (const preset of [spec.preset, spec.reduced]) {
      if (!keyframesVisible(PRESETS[preset])) {
        problems.push(`${label}: preset ${preset} invisible`);
      }
    }
  }
  for (const [name, layer] of LAYERS) {
    for (const [form, m] of [['', layer], [' reduced', layer.reduced]] as const) {
      if (!(m.ms >= MIN_VISIBLE_MS)) {
        problems.push(`LAYER_MOTIONS.${name}${form}: ms ${m.ms} < ${MIN_VISIBLE_MS}`);
      }
      if (!keyframesVisible(m.keyframes)) {
        problems.push(`LAYER_MOTIONS.${name}${form}: keyframes invisible`);
      }
    }
  }
  expect(problems).toEqual([]);
  // MR1's debt, printed on every run so each build log shows it (§8.5 "No no-op default exists").
  const all = [...keys.map((k) => rows[k]), ...controls().map((c) => uiMotion(c)), UI_MOTIONS.gesture];
  const pending = all.filter((s) => s?.scene === null).length;
  console.log(`scene motions pending: ${pending} of ${all.length} keys (MR1)`);
});

/** The properties reduced motion may change (opacity and colour) and the ones it never animates (travel). */
const CALM = ['opacity', 'color', 'backgroundColor'] as const;
const TRAVEL_PROPS = ['transform', 'translate', 'scale', 'rotate', 'offsetPath', 'offsetDistance'] as const;

test('cues: reduced motion keeps every key visible', () => {
  const problems: string[] = [];
  const check = (label: string, kf: readonly Keyframe[]): void => {
    if (!CALM.some((p) => new Set(kf.map((f) => String(f[p] ?? ''))).size > 1)) {
      problems.push(`${label}: changes no opacity or colour`);
    }
    for (const p of TRAVEL_PROPS) {
      if (kf.some((f) => f[p] !== undefined)) {
        problems.push(`${label}: animates ${p}`);
      }
    }
  };
  for (const [label, spec] of everySpec()) {
    check(`${label} reduced ${spec.reduced}`, PRESETS[spec.reduced]);
  }
  for (const [name, layer] of LAYERS) {
    check(`LAYER_MOTIONS.${name} reduced`, layer.reduced.keyframes);
  }
  expect(problems).toEqual([]);
});

const END_ROWS = ['puzzle:solved', 'puzzle:failed', 'puzzle:closed'] as const satisfies readonly CueKey[];

test("cues: a frame's end motion ends before its frame leaves", () => {
  const rows: Readonly<Record<string, MotionSpec>> = CUE_MOTIONS;
  const { frameOut } = LAYER_MOTIONS;
  const problems: string[] = [];
  for (const [key, spec] of Object.entries(rows)) {
    const end = (END_ROWS as readonly string[]).includes(key);
    for (const [label, m] of specsOf(key, spec)) {
      const holds = 'holdEnd' in m && m.holdEnd === true;
      const element = PRESET_SITE[m.preset] === 'element';
      if (end && element) {
        if (m.ms > frameOut.ms) {
          problems.push(`${label}: ${m.ms} ms > frameOut ${frameOut.ms} ms`);
        }
        // The reduced preset plays with the motion's own `ms` (§8.6).
        if (m.ms > frameOut.reduced.ms) {
          problems.push(`${label}: ${m.ms} ms > frameOut reduced ${frameOut.reduced.ms} ms`);
        }
        if (!holds) {
          problems.push(`${label}: an end motion without holdEnd`);
        }
      } else if (holds) {
        problems.push(`${label}: holdEnd outside an end row's element-site motion`);
      }
    }
  }
  expect(problems).toEqual([]);
});

test("motions: the puzzle frame's entrance lasts FRAME_OPEN_MS", () => {
  expect(LAYER_MOTIONS.in.ms).toBe(FRAME_OPEN_MS);
  expect(LAYER_MOTIONS.in.reduced.ms).toBeLessThanOrEqual(FRAME_OPEN_MS);
});

/** Each WorldState field with the fact kinds whose changes it carries; a silent field carries none (tsc: every field,
 *  and no other). */
const FIELD_FACTS = {
  format: [],
  section: [],
  room: [],
  lastRoom: [],
  visited: ['visited'],
  held: ['held'],
  used: ['used'],
  docs: ['doc'],
  taken: ['taken'],
  examined: ['examined'],
  slots: ['slot'],
  open: ['open'],
  fired: ['fired'],
  pendingStory: ['story'],
  puzzles: ['solved', 'failed', 'abandoned', 'attempt', 'hint', 'work'],
  unproved: [],
  flags: ['flag'],
} as const satisfies Record<keyof WorldState, readonly FactKind[]>;

test('cues: every world field is a fact kind or silent', () => {
  const table: Readonly<Record<string, readonly string[]>> = FIELD_FACTS;
  const silent: Readonly<Record<string, string>> = SILENT_FIELDS;
  const kinds = new Set(factKinds());
  // Non-vacuous: the real state's fields and the test's table, so a field either side adds is judged.
  const fields = [...new Set([...Object.keys(EMPTY_WORLD_STATE), ...Object.keys(table)])];
  expect(fields.length).toBeGreaterThan(15);
  const problems: string[] = [];
  for (const field of fields) {
    const facts = table[field] ?? [];
    const isSilent = Object.hasOwn(silent, field);
    if (facts.length > 0 && isSilent) {
      problems.push(`${field}: both a fact field and silent`);
    } else if (facts.length === 0 && !isSilent) {
      problems.push(`${field}: neither a fact kind field nor silent`);
    }
    for (const kind of facts) {
      if (!kinds.has(kind)) {
        problems.push(`${field}: ${kind} is no fact kind`);
      }
    }
  }
  expect(problems).toEqual([]);
  // The reverse direction: every registered fact kind is carried by some field, so a module's kind has its field.
  expect([...kinds].filter((kind) => !Object.values(table).some((facts) => facts.includes(kind)))).toEqual([]);
});

/** A fixture type that declares its controls, with its literal type kept (`satisfies`). */
const FIXTURE_TYPE = {
  type: 'fixture',
  check: 'commit',
  goal: 'secret',
  presentation: 'overlay',
  wrong: 'posted',
  commit: 'control',
  decodeParams: () => ({ ok: true, value: null }),
  answerShape: () => ({ len: 1, max: 1 }),
  initial: () => [0],
  startShown: () => null,
  controls: [
    { name: 'fixture-pull', on: 'pointerdown', motion: 'wobble', haptic: 'light' },
    { name: 'fixture-trace', on: 'gesture' },
  ],
} as const satisfies PuzzleTypeData<'fixture', null>;

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
/** The names a registry would derive `ControlCue` from (tsc: a widened `string` is a compile error here). */
const DERIVED: Equal<(typeof FIXTURE_TYPE)['controls'][number]['name'], 'fixture-pull' | 'fixture-trace'> = true;

test('cues: a declared control resolves its motion', () => {
  expect(DERIVED).toBe(true);
  const declared = FIXTURE_TYPE.controls;
  // A fixture type's names join `ControlCue` only through the registry; the test passes its type's controls.
  const pull = uiMotion('fixture-pull' as ControlCue, declared);
  expect(pull).toEqual({ ...UI_MOTIONS.control, preset: 'wobble', haptic: 'light' });
  // A gesture control without its own preset plays the gesture default.
  expect(uiMotion('fixture-trace' as ControlCue, declared)).toEqual(UI_MOTIONS.gesture);
  // A core control plays its override, or the control default.
  expect(uiMotion('bare-art', declared)).toBe(UI_MOTIONS.overrides['bare-art']);
  expect(uiMotion('puzzle-try', declared)).toBe(UI_MOTIONS.control);
  // With no list passed, a core control resolves through the registries' declarations to its override. Nothing here
  // pins which controls the registries declare: a type or module lane adds its own without touching this file.
  expect(uiMotion('ribbon-item')).toBe(UI_MOTIONS.overrides['ribbon-item']);
});

test('motions: a refused combine shakes both ribbon items with ONE error haptic', () => {
  const rows: Readonly<Record<string, MotionSpec>> = CUE_MOTIONS;
  // The module's keys from the rules registry (never from the table), so the check is not vacuous.
  const keys = MECHANIC_RULES.flatMap((r) => {
    const names: readonly string[] = r.cues;
    return r.id === 'combine' ? names.map((c) => `module:${r.id}:${c}`) : [];
  });
  expect(keys).toEqual(['module:combine:refused', 'module:combine:refused-with']);
  const specs = keys.map((key) => rows[key]);
  // Each shakes its own ribbon item: an element-site preset on the ribbon target (08b: both ribbon items shake).
  expect(specs.map((s) => [s?.preset, s?.target, s === undefined ? null : PRESET_SITE[s.preset]])).toEqual([
    ['shake', 'ribbon', 'element'],
    ['shake', 'ribbon', 'element'],
  ]);
  // One refusal, one error haptic (RULINGS 306): the player fires a haptic per cue, so only the selected item's cue,
  // emitted first, carries it.
  expect(specs.map((s) => s?.haptic)).toEqual(['error', null]);
  // No second motion and no cause variant that could carry another haptic.
  expect(specs.map((s) => [s?.with, s?.byCause])).toEqual([
    [undefined, undefined],
    [undefined, undefined],
  ]);
});

test('motions: a flag cue sweeps the stage', () => {
  // 08b: a flag names no hotspot, so its set sweeps the stage; its removal (a section reset) sweeps back.
  const rows: Readonly<Record<string, MotionSpec>> = CUE_MOTIONS;
  expect(Object.keys(rows).filter((key) => key.startsWith('fact:flag:'))).toEqual(['fact:flag:added', 'fact:flag:removed']);
  const cue = (change: 'added' | 'removed'): Cue => ({ kind: 'fact', fact: { kind: 'flag', id: 'f' }, change, cause: { verb: 'tap', at: null, item: null, via: null } });
  expect([motionOf(cue('added')), motionOf(cue('removed'))].map((m) => [m.preset, m.target])).toEqual([
    ['sweep', 'stage'],
    ['sweep-back', 'stage'],
  ]);
});

test("motions: a device's work presses its part and its outcome lands on its box", () => {
  // 08b: a part's new or old position (`fact:work:*`, id `<puzzle>.<index>=<v>`) presses the part, with no haptic: the
  // part's own press carries the light one (RULINGS 353 Q4). An arrival at an ended device plays on the device's box:
  // `done` glints, `jammed` jams with the error haptic, as `fact:failed:added` does.
  const rows: Readonly<Record<string, MotionSpec>> = CUE_MOTIONS;
  expect(Object.keys(rows).filter((key) => key.startsWith('fact:work:'))).toEqual(['fact:work:added', 'fact:work:removed']);
  const cue = (change: 'added' | 'removed'): Cue => ({ kind: 'fact', fact: { kind: 'work', id: 'dial.0=1' }, change, cause: { verb: 'device', at: null, item: null, via: null } });
  expect([motionOf(cue('added')), motionOf(cue('removed'))].map((m) => [m.preset, m.target, m.haptic])).toEqual([
    ['press', 'part', null],
    ['press', 'part', null],
  ]);
  // The module's keys from the rules registry (never from the table), so the check is not vacuous.
  const keys = MECHANIC_RULES.flatMap((r) => {
    const names: readonly string[] = r.cues;
    return r.id === 'devices' ? names.map((c) => `module:${r.id}:${c}`) : [];
  });
  expect(keys).toEqual(['module:devices:done', 'module:devices:jammed']);
  expect(keys.map((key) => [rows[key]?.preset, rows[key]?.target, rows[key]?.haptic])).toEqual([
    ['glint', 'box', null],
    ['jam', 'box', 'error'],
  ]);
});
// ---------------------------------------------------------------------------------------------------------------
// The scene half of the presenter (lane SH10, engine plan 8.5): every key and every control default names a scene
// motion, every named motion moves its target, and the id the scene derives from a live cue is the one its row names.

/** A spec's scene id, widened so a row and a tightened `byCause` variant are judged by one comparison. */
const sceneOf = (s: { readonly scene: SceneMotionId | null } | undefined): SceneMotionId | null => s?.scene ?? null;

/** The cue an emitter builds for a key; the ids are fixture strings, the brands are earned upstream. */
function cueOf(key: string): Cue {
  const [kind, a = '', b = ''] = key.split(':');
  switch (kind) {
    case 'fact':
      return { kind: 'fact', fact: { kind: a as FactKind, id: 'f' }, change: b as 'added' | 'removed', cause: { verb: 'tap', at: null, item: null, via: null } };
    case 'move':
      return { kind: 'move', from: 'a' as RoomId, to: 'b' as RoomId, via: null, how: a as MoveHow };
    case 'module':
      return { kind: 'module', module: a as MechanicId, name: b, at: null, item: null };
    case 'ui-state':
      return { kind: 'ui-state', name: a as UiStateCue, panel: null, item: null };
    case 'puzzle':
      return { kind: 'puzzle', puzzle: 'p' as PuzzleLocalId, name: a as PuzzleCue, index: null };
    default:
      return { kind: 'ui', control: a as ControlCue, item: null, index: null };
  }
}

/** A cue event for a key: the study drawer's diff, so a `fact` cue names a scene target the fake stage can hold. */
function eventOf(key: string): CueEvent {
  const diff: readonly VisualDiff[] = [{ at: 'study.drawer' as AnchorKey, from: null, to: 'open' as StateName }];
  return { cue: cueOf(key), box: { x: 120, y: 300, w: 80, h: 60 }, point: null, diff, el: null };
}

/** Targets that resolve everything, at rest: the gate reads the commands, never the stage. */
function fakeTargets(): SceneTargets {
  const node = (): MotionNode => ({ x: 0, y: 0, scale: 1, alpha: 1 });
  return { world: () => ({ x: 0, y: 0 }), bg: node, closeup: node, prop: node, face: () => ({ nod: 0, shake: 0 }) };
}

test('cues: no scene motion pending', () => {
  const rows: Readonly<Record<string, MotionSpec>> = CUE_MOTIONS;
  // The plan's goal is every cue key and every control default (I1): a `with` entry carries no `scene` at all, so it
  // is not in the set. Non-vacuous: the key set is the registries', and it is not small.
  const keyed: Array<readonly [string, MotionSpec | undefined]> = [
    ...nonControlKeys().map((k): readonly [string, MotionSpec | undefined] => [k, rows[k]]),
    ...controls().map((c): readonly [string, MotionSpec | undefined] => [`ui:${c}`, uiMotion(c)]),
    ['ui control default', UI_MOTIONS.control],
    ['ui gesture step', UI_MOTIONS.gesture],
  ];
  expect(keyed.length).toBeGreaterThan(60);
  const problems: string[] = [];
  for (const [label, spec] of keyed) {
    if (spec === undefined) {
      problems.push(`${label}: no row`);
      continue;
    }
    if (sceneOf(spec) === null) {
      problems.push(`${label}: scene is null`);
    }
    for (const [cause, variant] of Object.entries(spec.byCause ?? {})) {
      if (sceneOf(variant) === null) {
        problems.push(`${label}~${cause}: scene is null`);
      }
    }
  }
  for (const [name, spec] of Object.entries(UI_MOTIONS.overrides)) {
    if (sceneOf(spec) === null) {
      problems.push(`override ${name}: scene is null`);
    }
  }
  expect(problems).toEqual([]);
});

/** The source's camera bound (`scene-motions.ts` `PUSH_MAX_PX`); RULING 124 (d) fixes the push's clamp at 24 px. */
const PUSH_MAX_PX = 24;

test('cues: every scene motion moves its target', () => {
  const keys = nonControlKeys();
  const problems: string[] = [];
  for (const id of SCENE_MOTION_IDS) {
    // Non-vacuous: a key the registries build plays the id, and the fake targets resolve everything.
    const key = keys.find((k) => sceneMotionIdOf(eventOf(k)) === id);
    if (key === undefined) {
      problems.push(`${id}: no key plays it`);
      continue;
    }
    const e = eventOf(key);
    const cmds = SCENE_MOTIONS[id].build(e, fakeTargets());
    if (cmds.length === 0) {
      problems.push(`${id}: builds nothing`);
    }
    if (cmds.every((c) => c.from === c.to)) {
      problems.push(`${id}: every command is a no-op`);
    }
    for (const c of cmds) {
      if (!(c.ms >= MIN_VISIBLE_MS)) {
        problems.push(`${id}: ms ${c.ms} < ${MIN_VISIBLE_MS}`);
      }
      if (c.ms > 600) {
        problems.push(`${id}: ms ${c.ms} > 600 (D5)`);
      }
      // I3's answer, pinned: no id but `scene:push` writes the camera.
      if (c.target === 'world' && id !== 'scene:push') {
        problems.push(`${id}: writes the camera`);
      }
    }
    if (id === 'scene:push') {
      // RULING 124 (d): the camera term points at the event's box and is bounded. The far box judges the bound: the
      // share alone would overshoot the clamp there.
      const camera = (event: CueEvent, label: string): void => {
        const box = event.box;
        if (box === null) {
          problems.push(`${label}: the event names no box`);
          return;
        }
        const world = SCENE_MOTIONS[id].build(event, fakeTargets()).filter((c) => c.target === 'world');
        for (const axis of ['x', 'y'] as const) {
          const out = world.find((c) => c.prop === axis);
          if (out === undefined) {
            problems.push(`${label}: no world ${axis} term`);
            continue;
          }
          const centre = axis === 'x' ? box.x + box.w / 2 : box.y + box.h / 2;
          const delta = out.to - out.from;
          if (delta === 0) {
            problems.push(`${label}: world ${axis} does not move`);
          }
          if (Math.sign(delta) !== -Math.sign(centre)) {
            problems.push(`${label}: world ${axis} moves away from the box`);
          }
          if (Math.abs(delta) > PUSH_MAX_PX) {
            problems.push(`${label}: world ${axis} moves ${Math.abs(delta)} px, over the ${PUSH_MAX_PX} px bound`);
          }
        }
      };
      camera(e, id);
      camera({ ...e, box: { x: 2000, y: 2000, w: 80, h: 60 } }, `${id} (far box)`);
    }
  }
  expect(problems).toEqual([]);
});

test("cues: a cue's scene motion is the one its row names", () => {
  const rows: Readonly<Record<string, MotionSpec>> = CUE_MOTIONS;
  const keys = nonControlKeys();
  expect(keys.length).toBeGreaterThan(60);
  const problems: string[] = [];
  for (const key of keys) {
    const spec = rows[key];
    if (spec === undefined) {
      problems.push(`${key}: no row`);
      continue;
    }
    const id = sceneMotionIdOf(eventOf(key));
    if (spec.scene !== id) {
      problems.push(`${key}: the row names ${spec.scene}, the scene plays ${id}`);
    }
    for (const [cause, variant] of Object.entries(spec.byCause ?? {})) {
      if (variant.scene !== id) {
        problems.push(`${key}~${cause}: the variant names ${variant.scene}, the scene plays ${id}`);
      }
    }
  }
  for (const control of controls()) {
    if (uiMotion(control).scene !== 'scene:stage') {
      problems.push(`ui:${control}: the default names ${uiMotion(control).scene}`);
    }
    if (sceneMotionIdOf(eventOf(`ui:${control}`)) !== 'scene:stage') {
      problems.push(`ui:${control}: the scene plays another id`);
    }
  }
  expect(problems).toEqual([]);
});

test("cues: the camera push is a bounded share of the box's offset", () => {
  // PUSH_SHARE (`scene-motions.ts:51`) and the PUSH_MAX_PX clamp (`:52`, applied at `:85`) in one assertion: a box whose
  // centre is (340, 630) on a world term at rest pushes x by exactly -340 * 0.06 = -20.4 and y by -630 * 0.06 = -37.8,
  // which the clamp binds at -24. `outBack` emits out-and-back, so the second command of each pair returns to rest.
  const event: CueEvent = {
    cue: { kind: 'move', from: null, to: 'room' as RoomId, via: null, how: 'walk' },
    box: { x: 300, y: 600, w: 80, h: 60 },
    point: null,
    diff: [],
    el: null,
  };
  const world = SCENE_MOTIONS['scene:push'].build(event, fakeTargets()).filter((c) => c.target === 'world');
  // The clamp is what produces the y term: the share alone overshoots it.
  expect(-630 * 0.06).toBeLessThan(-24);
  expect(world.filter((c) => c.prop === 'x').map((c) => c.to)).toEqual([-340 * 0.06, 0]);
  expect(world.filter((c) => c.prop === 'y').map((c) => c.to)).toEqual([-24, 0]);
});
