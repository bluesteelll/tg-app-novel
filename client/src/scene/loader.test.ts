import { expect, test, vi } from 'vitest';

import type { Result } from '../story/catalog.ts';
import { createLabelLoader } from './loader.ts';
import type { Decoded, LabelSpec } from './registry.ts';

// ---------------------------------------------------------------------------------------------------------------
// The label loader over a recording 2D context and a stand-in createImageBitmap: the canvas is created at call time
// (so the stubs installed here, after the import, are the ones it reads), drawn, turned into a bitmap and emptied.
// A stand-in bitmap reports 0 x 0 once closed, as a real ImageBitmap does.

type FakeContext = {
  font: string;
  textAlign: string;
  textBaseline: string;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetY: number;
  readonly drawn: Array<{ text: string; x: number; y: number }>;
  measureText(text: string): { width: number };
  fillText(text: string, x: number, y: number): void;
  strokeText(text: string, x: number, y: number): void;
};
type FakeCanvas = { width: number; height: number; readonly ctx: FakeContext; getContext(kind: string): FakeContext | null };
type FakeBitmap = { readonly width: number; readonly height: number; closed: boolean; close(): void };

/** `sizes`: every canvas as createImageBitmap saw it; `canvases`: every canvas made; `bitmaps`: every bitmap made. */
function labelEnv() {
  const canvases: FakeCanvas[] = [];
  const bitmaps: FakeBitmap[] = [];
  const sizes: Array<[number, number]> = [];
  const makeContext = (): FakeContext => {
    const ctx: FakeContext = {
      font: '',
      textAlign: '',
      textBaseline: '',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 0,
      shadowColor: '',
      shadowBlur: 0,
      shadowOffsetY: 0,
      drawn: [],
      // Half the font size per character: a stand-in for the browser's own metrics.
      measureText: (text) => ({ width: text.length * (Number.parseFloat(ctx.font) || 0) * 0.5 }),
      fillText: (text, x, y) => {
        ctx.drawn.push({ text, x, y });
      },
      strokeText: () => {},
    };
    return ctx;
  };
  const makeBitmap = (w: number, h: number): FakeBitmap => {
    const b: FakeBitmap = {
      closed: false,
      close() {
        b.closed = true;
      },
      get width() {
        return b.closed ? 0 : w;
      },
      get height() {
        return b.closed ? 0 : h;
      },
    };
    return b;
  };
  vi.stubGlobal('document', {
    createElement: (tag: string): FakeCanvas => {
      if (tag !== 'canvas') {
        throw new Error(`unexpected element ${tag}`);
      }
      const ctx = makeContext();
      // The HTML default size: the loader must size the canvas itself.
      const canvas: FakeCanvas = { width: 300, height: 150, ctx, getContext: () => ctx };
      canvases.push(canvas);
      return canvas;
    },
  });
  vi.stubGlobal('createImageBitmap', (canvas: FakeCanvas): Promise<FakeBitmap> => {
    sizes.push([canvas.width, canvas.height]);
    const b = makeBitmap(canvas.width, canvas.height);
    bitmaps.push(b);
    return Promise.resolve(b);
  });
  return { canvases, bitmaps, sizes };
}

const noAbort = (): AbortSignal => new AbortController().signal;
const ok = <V>(r: Result<V, unknown>): V => {
  if (!r.ok) {
    throw new Error(`invariant: ok, got ${JSON.stringify(r.error)}`);
  }
  return r.value;
};
const sourceOf = (d: Decoded<unknown>): { resource: unknown; resolution: number } =>
  (d.texture as unknown as { source: { resource: unknown; resolution: number } }).source;
const SPEC: LabelSpec = { text: 'CODE', style: 'brass', w: 240, h: 96 };

test('loader: a label canvas is emptied after its upload', async () => {
  const { canvases, bitmaps } = labelEnv();
  try {
    let gen = 1;
    const uploads: unknown[] = [];
    const load = createLabelLoader((source) => {
      uploads.push(source);
      return gen++;
    });
    const d = ok(await load(SPEC, 1, noAbort()));
    // An upload generation was reported: the texture is on the GPU, so the emptiness below is not a lie.
    expect(uploads.length).toBe(1);
    expect(d.gen).toBe(1);
    // The source's resource is a CLOSED bitmap (the image loader's own open() shape): the CPU copy is the spec.
    expect(d.open()).toBe(false);
    expect(sourceOf(d).resource).toBe(bitmaps[0]);
    expect(bitmaps[0]?.closed).toBe(true);
    // The text was drawn before the canvas was emptied.
    expect(canvases[0]?.ctx.drawn).toEqual([{ text: 'CODE', x: 120, y: 48 }]);
    // The canvas, which no Pixi object ever held, is 0 x 0 and dropped.
    expect(canvases.length).toBe(1);
    expect([canvases[0]?.width, canvases[0]?.height]).toEqual([0, 0]);
    // A revive redraws from the spec on a FRESH canvas, emptied in turn; the texture and the source stay the same.
    const texture = d.texture;
    expect(await d.revive(2, noAbort())).toEqual({ ok: true, value: undefined });
    expect(canvases.length).toBe(2);
    expect([canvases[1]?.width, canvases[1]?.height]).toEqual([0, 0]);
    expect(canvases[1]?.ctx.drawn).toEqual([{ text: 'CODE', x: 120, y: 48 }]);
    expect(d.texture).toBe(texture);
    expect(d.gen).toBe(2);
    expect(bitmaps.length).toBe(2);
    expect([bitmaps[1]?.closed, d.open()]).toEqual([true, false]);
    expect(sourceOf(d).resource).toBe(bitmaps[1]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('loader: a label texture is drawn at the tier resolution', async () => {
  const { canvases, sizes } = labelEnv();
  try {
    const load = createLabelLoader(() => 1);
    const full = ok(await load(SPEC, 1, noAbort()));
    // The full tier draws the canvas at the rect itself, and the source's resolution is 1.
    expect(sizes).toEqual([[240, 96]]);
    expect(sourceOf(full).resolution).toBe(1);
    expect([full.w, full.h, full.keptBytes]).toEqual([240, 96, 0]);
    expect(canvases[0]?.ctx.font).toBe('96px serif');
    // The half tier draws it at half the rect: the label is exactly as sharp as the art under it.
    const half = ok(await load(SPEC, 0.5, noAbort()));
    expect(sizes).toEqual([
      [240, 96],
      [120, 48],
    ]);
    expect(sourceOf(half).resolution).toBe(0.5);
    expect([half.w, half.h]).toEqual([120, 48]);
    expect(canvases[1]?.ctx.font).toBe('48px serif');
    expect(canvases[1]?.ctx.drawn).toEqual([{ text: 'CODE', x: 60, y: 24 }]);
  } finally {
    vi.unstubAllGlobals();
  }
});
