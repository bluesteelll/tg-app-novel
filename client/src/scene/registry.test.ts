import { expect, test, vi } from 'vitest';

import type { HalfFile, ImageEntry, Result, SizeTier, Trim } from '../story/catalog.ts';
import type { Box } from '../story/shots.ts';
import type { AssetId } from '../story/staging.ts';
import { textureGeometry } from './layout.ts';
import type { TextureGeometry } from './layout.ts';
import { createImageLoader } from './loader.ts';
import { HARD_CAP_BYTES, STEADY_CAP_BYTES, TRANSIENT_CAP_BYTES, createAssetRegistry, pixiFrames } from './registry.ts';
import type { Decoded, FrameCut, GeneratedId, HeldFile, HoldImage, LabelSpec, LoadError, LoadImage } from './registry.ts';

// ---------------------------------------------------------------------------------------------------------------
// A fake loader with deferred results: every call is recorded with its URL, file bytes, signal and geometry, and every
// Decoded counts its release() calls by URL. Byte-faithful (MEMORY-PLAN M2): a Decoded keeps the bytes of the file it
// was called with, as the real loader keeps the fetched Blob, reports the harness's GPU generation when its load settles
// (1 unless a test raises it), and records every revive, which succeeds at once unless the test holds them.

type Tex = { readonly url: string };
type Call = {
  url: string;
  bytes: number;
  signal: AbortSignal;
  geometry: TextureGeometry;
  resolve(r: Result<Decoded<Tex>, LoadError>): void;
  done: boolean;
};
type Revive = { url: string; gen: number; signal: AbortSignal; settle(r: Result<void, LoadError>): void; done: boolean };
/** An in-place upgrade (lane SH5b): the full file's URL and the geometry's resolution, settled on demand. */
type Upgrade = { url: string; resolution: number; signal: AbortSignal; settle(r: Result<void, LoadError>): void; done: boolean };

const BG = 8_847_360; // 1080 × 2048 × 4
const PROP = 1_048_576; // 512 × 512 × 4
/** The AVIF fixture file: what each record keeps once live and reserves while in flight (M2). */
const F = 100;

const asId = (s: string): AssetId => s as AssetId; // test fixture ids: the brand is earned by the manifest decoder
const image = (name: string, w: number, h: number, trim?: Trim): ImageEntry => ({
  kind: 'image',
  w,
  h,
  decodedBytes: w * h * 4,
  avif: { url: `/assets/${name}.avif`, bytes: 100 },
  webp: { url: `/assets/${name}.webp`, bytes: 120 },
  ...(trim === undefined ? {} : { trim }),
});
const bg = (name: string): ImageEntry => image(name, 1080, 2048);
const prop = (name: string): ImageEntry => image(name, 512, 512);

function harness(variant: 'avif' | 'webp' = 'avif', tier: SizeTier = 'full') {
  const calls: Call[] = [];
  const revives: Revive[] = [];
  const upgrades: Upgrade[] = [];
  const released = new Map<string, number>();
  /** The generation a load that settles now was uploaded under (the controller's, MEMORY-PLAN 4.A). */
  let gen = 1;
  let reviveMode: 'auto' | 'hold' = 'auto';
  const sizes = new Map<string, { w: number; h: number }>();
  const load: LoadImage<Tex> = (ref, signal, geometry) =>
    new Promise((resolve) => {
      calls.push({ url: ref.url, bytes: ref.bytes, signal, geometry, resolve, done: false });
    });
  const registry = createAssetRegistry<Tex>({ load, variant, tier });
  const decoded = (url: string, w: number, h: number, keptBytes: number): Decoded<Tex> => {
    const d: Decoded<Tex> = {
      texture: { url },
      w,
      h,
      keptBytes,
      gen,
      open: () => false,
      revive: (to, signal) =>
        new Promise((resolve) => {
          const r: Revive = {
            url,
            gen: to,
            signal,
            done: false,
            settle(result) {
              if (r.done) {
                return;
              }
              r.done = true;
              // As the loader: a revive that settles after its abort uploads nothing.
              if (result.ok && !signal.aborted) {
                d.gen = to;
              }
              resolve(result);
            },
          };
          revives.push(r);
          if (reviveMode === 'auto') {
            r.settle({ ok: true, value: undefined });
          }
        }),
      // As the loader's swap: on success the texture keeps its identity and takes the full file's size and bytes; one
      // aborted first swaps nothing.
      upgrade: (ref, geometry, signal) =>
        new Promise((resolve) => {
          const u: Upgrade = {
            url: ref.url,
            resolution: geometry.resolution,
            signal,
            done: false,
            settle(result) {
              if (u.done) {
                return;
              }
              u.done = true;
              if (signal.aborted) {
                resolve({ ok: false, error: { kind: 'aborted' } });
                return;
              }
              const size = sizes.get(ref.url);
              if (result.ok && size !== undefined) {
                d.w = size.w;
                d.h = size.h;
                d.keptBytes = ref.bytes;
              }
              resolve(result);
            },
          };
          upgrades.push(u);
        }),
      release: () => released.set(url, (released.get(url) ?? 0) + 1),
    };
    return d;
  };
  const callsOf = (url: string): Call[] => calls.filter((c) => c.url === url);
  /** Resolves a call with its manifest size (or `size`) and its file's bytes kept (or `kept`), once. */
  const succeed = (call: Call, size = sizes.get(call.url), kept = call.bytes): void => {
    if (call.done || size === undefined) {
      return;
    }
    call.done = true;
    call.resolve({ ok: true, value: decoded(call.url, size.w, size.h, kept) });
  };
  const succeedAll = (): void => {
    for (const call of [...calls]) {
      succeed(call);
    }
  };
  /** Registers the entry's files (and its half's) for the fake's decode size. */
  const note = (entry: ImageEntry): ImageEntry => {
    for (const f of entry.half === undefined ? [entry] : [entry, entry.half]) {
      sizes.set(f.avif.url, { w: f.w, h: f.h });
      sizes.set(f.webp.url, { w: f.w, h: f.h });
    }
    return entry;
  };
  /** Acquires `name` (its entry, and its half's, registered for the fake's decode size) and returns the pending result. */
  const acquire = (name: string, entry: ImageEntry, holder: string, priority: 'visible' | 'preload', signal?: AbortSignal) => {
    note(entry);
    return registry.acquire(asId(name), holder, signal === undefined ? { entry, priority } : { entry, priority, signal });
  };
  /** The same with `preview` (lane SH5b): a new record starts from the entry's half on a full-tier registry. */
  const preview = (name: string, entry: ImageEntry, holder: string, priority: 'visible' | 'preload' = 'visible') =>
    registry.acquire(asId(name), holder, { entry: note(entry), priority, preview: true });
  /** Settles every held revive so far with `r`; returns how many. */
  const settleRevives = (r: Result<void, LoadError> = { ok: true, value: undefined }): number => {
    const open = revives.filter((x) => !x.done);
    for (const x of open) {
      x.settle(r);
    }
    return open.length;
  };
  return {
    registry,
    calls,
    revives,
    upgrades,
    released,
    callsOf,
    succeed,
    succeedAll,
    acquire,
    preview,
    decoded,
    settleRevives,
    setGen: (g: number): void => {
      gen = g;
    },
    setReviveMode: (m: 'auto' | 'hold'): void => {
      reviveMode = m;
    },
  };
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const releasedOf = (released: Map<string, number>, name: string): number => released.get(`/assets/${name}.avif`) ?? 0;
const noAbort = (): AbortSignal => new AbortController().signal;
/** What a promise settled with so far (null: not yet), read without awaiting it. */
function seen<V>(p: Promise<V>): { value: V | null } {
  const s: { value: V | null } = { value: null };
  void p.then((v) => {
    s.value = v;
  });
  return s;
}
const ZERO = { live: 0, bytes: 0, pending: 0, overCap: 0, keptBytes: 0, keptMismatch: 0, openBitmaps: 0, stale: 0, reviveFailed: 0 };
const FAILED: Result<void, LoadError> = { ok: false, error: { kind: 'decode', detail: 'corrupt file' } };

// ---------------------------------------------------------------------------------------------------------------

test('registry_returns_to_baseline', async () => {
  const h = harness();
  const a = h.acquire('bg/a', bg('a'), 'scene:bg', 'visible');
  const b = h.acquire('bg/b', bg('b'), 'preload:k1', 'preload');
  const c = h.acquire('char/x/y', image('x_y', 768, 1536), 'next:ch2', 'preload');
  const a2 = h.acquire('bg/a', bg('a'), 'preload:k1', 'preload');
  h.succeedAll();
  for (const r of await Promise.all([a, b, c, a2])) {
    expect(r.ok).toBe(true);
  }
  expect(h.calls.length).toBe(3);
  expect(h.registry.stats().live).toBe(3);

  h.registry.release(asId('bg/a'), 'scene:bg');
  h.registry.release(asId('bg/a'), 'scene:bg');
  h.registry.releaseHolder('preload:');
  h.registry.releaseHolder('next:');

  expect([...h.released.values()].reduce((n, k) => n + k, 0)).toBe(3);
  expect(h.released).toEqual(
    new Map([
      ['/assets/a.avif', 1],
      ['/assets/b.avif', 1],
      ['/assets/x_y.avif', 1],
    ]),
  );
  expect(h.registry.stats()).toEqual({ live: 0, bytes: 0, pending: 0, overCap: 0, keptBytes: 0, keptMismatch: 0, openBitmaps: 0, stale: 0, reviveFailed: 0 });
});

test('registry_caps', async () => {
  // (a) The room case (PUZZLES-PLAN X13): a room on stage, then three neighbour rooms preloaded before any load
  // resolves. The in-flight reservation makes the third over the steady cap at admission.
  const h = harness();
  const room = [h.acquire('bg/room0', bg('room0'), 'scene:bg', 'visible')];
  for (const p of ['p1', 'p2', 'p3', 'p4']) {
    room.push(h.acquire(`prop/${p}`, prop(p), `scene:prop:${p}`, 'visible'));
  }
  h.succeedAll();
  for (const r of await Promise.all(room)) {
    expect(r.ok).toBe(true);
  }
  expect(h.registry.stats().bytes).toBe(BG + 4 * PROP + 5 * F); // 13,042,164
  const a = h.acquire('bg/a', bg('a'), 'room:a', 'preload');
  expect(h.registry.stats().bytes).toBe(21_889_624);
  const b = h.acquire('bg/b', bg('b'), 'room:b', 'preload');
  expect(h.registry.stats().bytes).toBe(30_737_084);
  const c = h.acquire('bg/c', bg('c'), 'room:c', 'preload');
  h.succeedAll();
  expect(await c).toMatchObject({ ok: false, error: { kind: 'over-cap', capBytes: 33_554_432, needBytes: BG + F } });
  expect(h.callsOf('/assets/c.avif').length).toBe(0);
  expect((await a).ok).toBe(true);
  expect((await b).ok).toBe(true);
  expect(h.registry.stats()).toEqual({ live: 7, bytes: 30_737_084, pending: 0, overCap: 0, keptBytes: 7 * F, keptMismatch: 0, openBitmaps: 0, stale: 0, reviveFailed: 0 });

  // (b) Visible admission up to the hard cap: five backgrounds and their files = 44,237,300 B.
  const v = harness();
  const five = ['v1', 'v2', 'v3', 'v4', 'v5'].map((n) => v.acquire(`bg/${n}`, bg(n), `scene:${n}`, 'visible'));
  v.succeedAll();
  for (const r of await Promise.all(five)) {
    expect(r.ok).toBe(true);
  }
  expect(v.registry.stats().bytes).toBe(44_237_300);

  // (c) Over the hard cap, a visible load first evicts every preload-priority holder, then fits.
  const e = harness();
  const pre = e.acquire('bg/p', bg('p'), 'preload:k1', 'preload');
  const four = ['v1', 'v2', 'v3', 'v4'].map((n) => e.acquire(`bg/${n}`, bg(n), `scene:${n}`, 'visible'));
  e.succeedAll();
  expect((await pre).ok).toBe(true);
  for (const r of await Promise.all(four)) {
    expect(r.ok).toBe(true);
  }
  // Joining a resident entry costs no bytes and is never refused, even above the steady cap.
  const join = e.acquire('bg/v1', bg('v1'), 'preload:k2', 'preload');
  expect((await join).ok).toBe(true);
  expect(e.calls.length).toBe(5);
  expect(e.registry.stats().bytes).toBe(44_237_300);
  const fifth = e.acquire('bg/v5', bg('v5'), 'scene:v5', 'visible');
  e.succeedAll();
  expect((await fifth).ok).toBe(true);
  expect(releasedOf(e.released, 'p')).toBe(1);
  expect(releasedOf(e.released, 'v1')).toBe(0);
  expect(e.registry.stats()).toEqual({ live: 5, bytes: 44_237_300, pending: 0, overCap: 0, keptBytes: 5 * F, keptMismatch: 0, openBitmaps: 0, stale: 0, reviveFailed: 0 });
});

test('registry: visible load over hard cap after eviction is refused', async () => {
  const h = harness();
  const p1 = h.acquire('prop/p1', prop('p1'), 'preload:k1', 'preload');
  const vs = ['v1', 'v2', 'v3', 'v4', 'v5'].map((n) => h.acquire(`bg/${n}`, bg(n), `scene:${n}`, 'visible'));
  h.succeedAll();
  expect((await p1).ok).toBe(true);
  for (const r of await Promise.all(vs)) {
    expect(r.ok).toBe(true);
  }
  expect(h.registry.stats().bytes).toBe(45_285_976);
  // 45,285,976 + 8,847,460 = 54,133,436 > 50,331,648; evicting p1 leaves 53,084,760, still over.
  const v6 = h.acquire('bg/v6', bg('v6'), 'scene:v6', 'visible');
  h.succeedAll();
  expect(await v6).toMatchObject({ ok: false, error: { kind: 'over-cap', capBytes: 50_331_648, liveBytes: 44_237_300 } });
  expect(h.registry.stats().bytes).toBe(44_237_300);
  expect(h.registry.stats().overCap).toBe(1);
  expect(releasedOf(h.released, 'p1')).toBe(1);
  expect(h.callsOf('/assets/v6.avif').length).toBe(0);
});

test('registry: a visible load over the hard cap evicts room and next preloads', async () => {
  // Eviction goes by priority, not by holder name: preload.ts takes `room:*` and `next:*` at preload priority too.
  for (const holder of ['room:a', 'next:ch2']) {
    const h = harness();
    const pre = h.acquire('bg/r', bg('r'), holder, 'preload');
    const four = ['v1', 'v2', 'v3', 'v4'].map((n) => h.acquire(`bg/${n}`, bg(n), `scene:${n}`, 'visible'));
    h.succeedAll();
    expect((await pre).ok).toBe(true);
    for (const r of await Promise.all(four)) {
      expect(r.ok).toBe(true);
    }
    // 5 BG live = 44,237,300; a fifth visible BG needs 53,084,760 > 50,331,648 unless the preload goes.
    const fifth = h.acquire('bg/v5', bg('v5'), 'scene:v5', 'visible');
    h.succeedAll();
    expect({ holder, ok: (await fifth).ok }).toEqual({ holder, ok: true });
    expect(releasedOf(h.released, 'r')).toBe(1);
    expect(h.registry.stats()).toEqual({ live: 5, bytes: 44_237_300, pending: 0, overCap: 0, keptBytes: 5 * F, keptMismatch: 0, openBitmaps: 0, stale: 0, reviveFailed: 0 });
  }
});

test('registry: releaseHolder of preload:k1 keeps preload:k10', async () => {
  const h = harness();
  const k1 = h.acquire('bg/k1', bg('k1'), 'preload:k1', 'preload');
  const k10 = h.acquire('bg/k10', bg('k10'), 'preload:k10', 'preload');
  h.succeedAll();
  expect((await k1).ok).toBe(true);
  expect((await k10).ok).toBe(true);
  h.registry.releaseHolder('preload:k1');
  expect(h.registry.stats().live).toBe(1);
  expect(releasedOf(h.released, 'k1')).toBe(1);
  expect(releasedOf(h.released, 'k10')).toBe(0);
  h.registry.releaseHolder('preload:');
  expect(releasedOf(h.released, 'k10')).toBe(1);
});

test('registry: image over 2048 px or off its manifest size is refused', async () => {
  const h = harness();
  const wide = h.acquire('bg/wide', image('wide', 4096, 1024), 'scene:bg', 'visible');
  h.succeedAll();
  expect(await wide).toMatchObject({ ok: false, error: { kind: 'too-large', w: 4096, h: 1024 } });
  expect(h.callsOf('/assets/wide.avif').length).toBe(0);

  // The manifest says 512×512, the file decodes 1080×2048: the caps counted the wrong bytes.
  const lying = h.registry.acquire(asId('prop/lie'), 'scene:prop:lie', { entry: prop('lie'), priority: 'visible' });
  const call = h.callsOf('/assets/lie.avif')[0];
  expect(call).toBeDefined();
  if (call !== undefined) {
    h.succeed(call, { w: 1080, h: 2048 });
  }
  expect(await lying).toMatchObject({ ok: false, error: { kind: 'decode' } });
  expect(releasedOf(h.released, 'lie')).toBe(1);
  expect(h.registry.stats()).toEqual({ live: 0, bytes: 0, pending: 0, overCap: 0, keptBytes: 0, keptMismatch: 0, openBitmaps: 0, stale: 0, reviveFailed: 0 });
});

// MEMORY-PLAN 4.B: the placeholder sprite's alpha box, stored 466×1394, at (151, 142) on its 768×1536 canvas.
const ALLY_TRIM: Trim = { canvasW: 768, canvasH: 1536, x: 151, y: 142 };

test("registry: a trimmed entry's handle reports its canvas", async () => {
  // charPlacement sizes a character on the canvas (RULINGS 35): the handle reports it, the caps count stored px.
  const h = harness();
  const got = h.acquire('char/ally/neutral', image('ally_neutral', 466, 1394, ALLY_TRIM), 'scene:char:ally', 'visible');
  h.succeedAll();
  const r = await got;
  if (!r.ok) {
    throw new Error(`invariant: the stored-size decode succeeds: ${JSON.stringify(r.error)}`);
  }
  expect(r.value.h).toBe(1536);
  expect(r.value.w).toBe(768);
  expect(h.registry.stats()).toEqual({ live: 1, bytes: 466 * 1394 * 4 + F, pending: 0, overCap: 0, keptBytes: F, keptMismatch: 0, openBitmaps: 0, stale: 0, reviveFailed: 0 });
});

test("registry: load receives the entry's geometry", async () => {
  const h = harness();
  const ally = h.acquire('char/ally/neutral', image('ally_neutral', 466, 1394, ALLY_TRIM), 'scene:char:ally', 'visible');
  const street = h.acquire('bg/street', bg('street'), 'scene:bg', 'visible');
  expect(h.callsOf('/assets/ally_neutral.avif')[0]?.geometry).toEqual({
    canvas: { w: 768, h: 1536 },
    orig: { x: 0, y: 0, w: 768, h: 1536 },
    trim: { x: 151, y: 142, w: 466, h: 1394 },
    resolution: 1,
  });
  expect(h.callsOf('/assets/street.avif')[0]?.geometry).toEqual({
    canvas: { w: 1080, h: 2048 },
    orig: { x: 0, y: 0, w: 1080, h: 2048 },
    trim: null,
    resolution: 1,
  });
  h.succeedAll();
  expect((await ally).ok && (await street).ok).toBe(true);
});

test('registry: variant follows the avif probe', async () => {
  const webp = harness('webp');
  const w = webp.acquire('bg/x', bg('x'), 'scene:bg', 'visible');
  expect(webp.calls.map((c) => c.url)).toEqual(['/assets/x.webp']);
  webp.succeedAll();
  expect((await w).ok).toBe(true);

  const avif = harness('avif');
  const a = avif.acquire('bg/x', bg('x'), 'scene:bg', 'visible');
  expect(avif.calls.map((c) => c.url)).toEqual(['/assets/x.avif']);
  avif.succeedAll();
  expect((await a).ok).toBe(true);
});

test('registry: abort frees the reservation', async () => {
  const h = harness();
  const ctl = new AbortController();
  const pending = h.acquire('bg/a', bg('a'), 'scene:bg', 'visible', ctl.signal);
  expect(h.registry.stats()).toEqual({ live: 0, bytes: 8_847_460, pending: 1, overCap: 0, keptBytes: 0, keptMismatch: 0, openBitmaps: 0, stale: 0, reviveFailed: 0 });
  ctl.abort();
  // The loader resolves anyway, late: that texture is destroyed at once and nothing is counted.
  h.succeedAll();
  await flush();
  expect(h.registry.stats().bytes).toBe(0);
  expect(h.registry.stats().pending).toBe(0);
  expect(h.registry.stats().live).toBe(0);
  expect(await pending).toMatchObject({ ok: false, error: { kind: 'aborted' } });
  expect(h.calls[0]?.signal.aborted).toBe(true);
  expect(releasedOf(h.released, 'a')).toBe(1);
});

test('registry: a late settle acts only on its own load', async () => {
  for (const late of ['aborted', 'decoded'] as const) {
    const h = harness();
    // L1 under holder A, released while in flight (aborted); then L2 for the same id under holder B.
    const first = h.acquire('bg/x', bg('x'), 'preload:k1', 'preload');
    h.registry.release(asId('bg/x'), 'preload:k1');
    const second = h.acquire('bg/x', bg('x'), 'preload:k3', 'preload');
    expect(h.calls.length).toBe(2);
    const [l1, l2] = h.calls;
    expect(l1?.signal.aborted).toBe(true);
    expect(h.registry.stats()).toEqual({ live: 0, bytes: 8_847_460, pending: 1, overCap: 0, keptBytes: 0, keptMismatch: 0, openBitmaps: 0, stale: 0, reviveFailed: 0 });

    // L1 settles late: as the real FetchAsset reports an aborted fetch, or as a decode the loader finished anyway.
    if (late === 'aborted') {
      l1?.resolve({ ok: false, error: { kind: 'aborted' } });
    } else if (l1 !== undefined) {
      h.succeed(l1);
    }
    await flush();
    expect(h.registry.stats()).toEqual({ live: 0, bytes: 8_847_460, pending: 1, overCap: 0, keptBytes: 0, keptMismatch: 0, openBitmaps: 0, stale: 0, reviveFailed: 0 });
    expect(await first).toMatchObject({ ok: false, error: { kind: 'aborted' } });

    if (l2 !== undefined) {
      h.succeed(l2);
    }
    const got = await second;
    expect(got.ok).toBe(true);
    expect(h.registry.stats()).toEqual({ live: 1, bytes: 8_847_460, pending: 0, overCap: 0, keptBytes: F, keptMismatch: 0, openBitmaps: 0, stale: 0, reviveFailed: 0 });
    expect(releasedOf(h.released, 'x')).toBe(late === 'decoded' ? 1 : 0);
    h.registry.releaseHolder('preload:');
    expect(releasedOf(h.released, 'x')).toBe(late === 'decoded' ? 2 : 1);
    expect(h.registry.stats()).toEqual({ live: 0, bytes: 0, pending: 0, overCap: 0, keptBytes: 0, keptMismatch: 0, openBitmaps: 0, stale: 0, reviveFailed: 0 });
  }
});

test('registry_caps_count_kept_bytes', async () => {
  // MEMORY-PLAN M2 commit 2: admission reserves decoded + file bytes. The registry counts the manifest's decodedBytes
  // as given, so one entry carries the whole 32 MiB - 100 B here.
  const atCap = (file: number): ImageEntry => ({ ...image('big', 2048, 2048), decodedBytes: 33_554_432 - 100, avif: { url: '/assets/big.avif', bytes: file } });
  const over = harness();
  const refused = over.acquire('bg/big', atCap(200), 'preload:k1', 'preload');
  over.succeedAll();
  expect(await refused).toMatchObject({ ok: false, error: { kind: 'over-cap', capBytes: 33_554_432, needBytes: 33_554_532, liveBytes: 0 } });
  expect(over.calls.length).toBe(0);
  // Control: decoded + file exactly at the steady cap is admitted.
  const fits = harness();
  const got = fits.acquire('bg/big', atCap(100), 'preload:k1', 'preload');
  expect(fits.registry.stats().bytes).toBe(33_554_432);
  fits.succeedAll();
  expect((await got).ok).toBe(true);
});

test('registry: a kept blob is counted at its real size', async () => {
  // The admission reserves the manifest's file bytes; once live the record counts what the loader kept. A host that
  // rewrote the file (another size) is counted as it is and reported, never refused (MEMORY-PLAN 4.A, critique O8).
  const h = harness();
  const got = h.acquire('bg/a', bg('a'), 'scene:bg', 'visible');
  const call = h.callsOf('/assets/a.avif')[0];
  if (call === undefined) {
    throw new Error('invariant: the acquire started a load');
  }
  h.succeed(call, undefined, 300);
  expect((await got).ok).toBe(true);
  expect(h.registry.stats()).toEqual({ live: 1, bytes: BG + 300, pending: 0, overCap: 0, keptBytes: 300, keptMismatch: 1, openBitmaps: 0, stale: 0, reviveFailed: 0 });
  h.registry.release(asId('bg/a'), 'scene:bg');
  expect(h.registry.stats()).toEqual({ live: 0, bytes: 0, pending: 0, overCap: 0, keptBytes: 0, keptMismatch: 1, openBitmaps: 0, stale: 0, reviveFailed: 0 });
});

// ---------------------------------------------------------------------------------------------------------------
// MEMORY-PLAN M2 commit 3: the revive (4.A, section 8 A2, "Revive failure", "Identity rule").

/** Acquires each `bg/<name>` under `scene:<name>` (visible) and lets every load settle; returns the handles. */
async function liveBgs(h: ReturnType<typeof harness>, names: readonly string[], priority: 'visible' | 'preload' = 'visible') {
  const got = names.map((n) => h.acquire(`bg/${n}`, bg(n), priority === 'visible' ? `scene:${n}` : `preload:${n}`, priority));
  h.succeedAll();
  const out = [];
  for (const r of await Promise.all(got)) {
    if (!r.ok) {
      throw new Error(`invariant: the fixture loads: ${JSON.stringify(r.error)}`);
    }
    out.push(r.value);
  }
  return out;
}
const urlsOf = (revives: readonly Revive[]): string[] => revives.map((r) => `${r.url}@${r.gen}`);

test('registry: revive brings every record of an older generation once', async () => {
  const h = harness();
  await liveBgs(h, ['a', 'b', 'c']);
  expect(h.registry.stats().stale).toBe(0);
  const r = h.registry.revive(2, noAbort());
  expect(await r.visible).toBe('done');
  expect(await r.all).toBe('done');
  expect(urlsOf(h.revives)).toEqual(['/assets/a.avif@2', '/assets/b.avif@2', '/assets/c.avif@2']);
  expect(h.registry.stats()).toEqual({ ...ZERO, live: 3, bytes: 3 * (BG + F), keptBytes: 3 * F });
  // A second revive to the same generation finds nothing stale.
  expect(await h.registry.revive(2, noAbort()).all).toBe('done');
  expect(h.revives.length).toBe(3);
});

test('registry: revive skips a record uploaded under the current generation', async () => {
  const h = harness();
  await liveBgs(h, ['old']);
  h.setGen(2); // the next load uploads under the restored context's generation
  await liveBgs(h, ['new']);
  expect(await h.registry.revive(2, noAbort()).all).toBe('done');
  expect(h.revives.filter((r) => r.url === '/assets/new.avif').length).toBe(0);
  expect(urlsOf(h.revives)).toEqual(['/assets/old.avif@2']);
  expect(h.registry.stats().stale).toBe(0);
});

test('registry: revive serves visible holders first', async () => {
  const h = harness();
  // The preload-only record is inserted first.
  await liveBgs(h, ['p'], 'preload');
  await liveBgs(h, ['v']);
  h.setReviveMode('hold');
  const r = h.registry.revive(2, noAbort());
  const visible = seen(r.visible);
  const all = seen(r.all);
  await flush();
  // One at a time: the visible record first, the preload-only record only after the visible pass.
  expect(urlsOf(h.revives)).toEqual(['/assets/v.avif@2']);
  h.settleRevives();
  await flush();
  expect(visible.value).toBe('done');
  expect(all.value).toBe(null);
  expect(urlsOf(h.revives)).toEqual(['/assets/v.avif@2', '/assets/p.avif@2']);
  h.settleRevives();
  await flush();
  expect(all.value).toBe('done');
});

test('registry: acquire on a record not yet revived waits for it', async () => {
  const h = harness();
  const [, , z] = await liveBgs(h, ['x', 'y', 'z']);
  h.setReviveMode('hold');
  void h.registry.revive(2, noAbort());
  await flush();
  expect(urlsOf(h.revives)).toEqual(['/assets/x.avif@2']);
  const join = seen(h.acquire('bg/z', bg('z'), 'preload:k1', 'preload'));
  await flush();
  expect(join.value).toBe(null);
  h.settleRevives();
  await flush();
  // The record an acquire waits on moves to the front: z before y.
  expect(urlsOf(h.revives)).toEqual(['/assets/x.avif@2', '/assets/z.avif@2']);
  expect(join.value).toBe(null);
  h.settleRevives();
  await flush();
  expect(join.value).toEqual({ ok: true, value: z });
  expect(join.value?.ok === true ? join.value.value : null).toBe(z);
});

test('registry: a failed revive ends the record and fails its waiting acquire', async () => {
  const h = harness();
  await liveBgs(h, ['a']);
  h.setReviveMode('hold');
  const r = h.registry.revive(2, noAbort());
  await flush();
  const waiting = h.acquire('bg/a', bg('a'), 'preload:k1', 'preload');
  h.settleRevives(FAILED);
  expect(await waiting).toMatchObject({ ok: false, error: { kind: 'decode', id: 'bg/a', detail: 'corrupt file' } });
  expect(await r.visible).toBe('done');
  expect(await r.all).toBe('done');
  // Out of the map whatever its holders: its texture destroyed, its kept file dropped.
  expect(h.registry.current(asId('bg/a'))).toBe(null);
  expect(releasedOf(h.released, 'a')).toBe(1);
  expect(h.registry.stats()).toEqual({ ...ZERO, reviveFailed: 1 });
});

test('registry: a revive that misses its deadline ends the record', async () => {
  vi.useFakeTimers();
  try {
    const h = harness();
    await liveBgs(h, ['p'], 'preload');
    await liveBgs(h, ['v']);
    h.setReviveMode('hold'); // a re-decode that never settles
    const r = h.registry.revive(2, noAbort());
    const visible = seen(r.visible);
    const all = seen(r.all);
    // Literal advances pin REVIVE_DEADLINE_MS at 3000 (MEMORY-PLAN 4.A: 6 x the 500 ms visible-revive threshold); a
    // move of the value is a declared pin move here.
    await vi.advanceTimersByTimeAsync(2999);
    expect(visible.value).toBe(null);
    expect(h.registry.current(asId('bg/v'))).not.toBe(null);
    await vi.advanceTimersByTimeAsync(1);
    expect(visible.value).toBe('done');
    expect(h.registry.current(asId('bg/v'))).toBe(null);
    expect(h.revives[0]?.signal.aborted).toBe(true);
    expect(releasedOf(h.released, 'v')).toBe(1);
    // The background record's deadline counts from its own start, at the end of the visible pass.
    expect(urlsOf(h.revives)).toEqual(['/assets/v.avif@2', '/assets/p.avif@2']);
    await vi.advanceTimersByTimeAsync(2999);
    expect(all.value).toBe(null);
    await vi.advanceTimersByTimeAsync(1);
    expect(all.value).toBe('done');
    expect(h.registry.stats()).toEqual({ ...ZERO, reviveFailed: 2 });
  } finally {
    vi.useRealTimers();
  }
});

test('registry: the visible pass has one deadline counted from its start', async () => {
  vi.useFakeTimers();
  try {
    const h = harness();
    await liveBgs(h, ['a', 'b', 'c']);
    h.setReviveMode('hold');
    const r = h.registry.revive(2, noAbort());
    const visible = seen(r.visible);
    await vi.advanceTimersByTimeAsync(2000);
    expect(urlsOf(h.revives)).toEqual(['/assets/a.avif@2']);
    h.settleRevives(); // a is revived 2000 ms into the pass
    await vi.advanceTimersByTimeAsync(0);
    expect(urlsOf(h.revives)).toEqual(['/assets/a.avif@2', '/assets/b.avif@2']);
    await vi.advanceTimersByTimeAsync(999); // 2999 ms from the start of the pass
    expect(visible.value).toBe(null);
    await vi.advanceTimersByTimeAsync(1); // 3000 ms: the pass deadline, not b's own 3000 ms from 2000
    expect(visible.value).toBe('done');
    expect(h.registry.current(asId('bg/a'))).not.toBe(null);
    expect(h.registry.current(asId('bg/b'))).toBe(null);
    expect(h.registry.current(asId('bg/c'))).toBe(null);
    // c, reached after the expiry, is ended without a decode started for it (MEMORY-PLAN 4.A: one at a time).
    expect(urlsOf(h.revives)).toEqual(['/assets/a.avif@2', '/assets/b.avif@2']);
    expect(h.registry.stats().reviveFailed).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

test('registry: an acquire after a failed revive starts a new record', async () => {
  const h = harness();
  const [first] = await liveBgs(h, ['a']);
  h.setReviveMode('hold');
  const r = h.registry.revive(2, noAbort());
  await flush();
  h.settleRevives(FAILED);
  expect(await r.visible).toBe('done');
  const again = h.acquire('bg/a', bg('a'), 'scene:a', 'visible');
  expect(h.callsOf('/assets/a.avif').length).toBe(2);
  h.succeedAll();
  const got = await again;
  if (!got.ok) {
    throw new Error(`invariant: the new record loads: ${JSON.stringify(got.error)}`);
  }
  expect(got.value).not.toBe(first);
  expect(h.registry.current(asId('bg/a'))).toBe(got.value);
});

test('registry: an aborted revive fails no record', async () => {
  // `deactivated`: the revive is aborted through its signal; the records stay stale for the next one.
  const h = harness();
  const [a] = await liveBgs(h, ['a', 'b']);
  h.setReviveMode('hold');
  const ctl = new AbortController();
  const r = h.registry.revive(2, ctl.signal);
  await flush();
  expect(h.revives.length).toBe(1);
  ctl.abort();
  expect(h.revives[0]?.signal.aborted).toBe(true);
  // The loader answers its own abort.
  h.settleRevives({ ok: false, error: { kind: 'aborted' } });
  expect(await r.visible).toBe('aborted');
  expect(await r.all).toBe('aborted');
  await flush();
  expect(h.registry.stats()).toEqual({ ...ZERO, live: 2, bytes: 2 * (BG + F), keptBytes: 2 * F, stale: 2 });
  expect(h.registry.current(asId('bg/a'))).toBe(a);
  expect(releasedOf(h.released, 'a')).toBe(0);
  // `activated`: a new revive under the same generation brings both.
  h.setReviveMode('auto');
  expect(await h.registry.revive(2, noAbort()).all).toBe('done');
  expect(h.registry.stats()).toMatchObject({ live: 2, stale: 0, reviveFailed: 0 });
});

test('registry: revive ignores an entry released mid-revive', async () => {
  for (const late of [{ ok: true, value: undefined }, FAILED] as const) {
    const h = harness();
    await liveBgs(h, ['a']);
    h.setReviveMode('hold');
    const r = h.registry.revive(2, noAbort());
    await flush();
    h.registry.release(asId('bg/a'), 'scene:a');
    expect(releasedOf(h.released, 'a')).toBe(1);
    // The revive settles after the release: it acts on nothing.
    h.settleRevives(late);
    expect(await r.visible).toBe('done');
    expect(await r.all).toBe('done');
    expect(releasedOf(h.released, 'a')).toBe(1);
    expect(h.registry.stats()).toEqual(ZERO);
  }
});

test("registry: current names a live record's handle and nothing else", async () => {
  const h = harness();
  const pending = h.acquire('bg/a', bg('a'), 'scene:a', 'visible');
  expect(h.registry.current(asId('bg/a'))).toBe(null);
  h.succeedAll();
  const first = await pending;
  if (!first.ok) {
    throw new Error('invariant: the fixture loads');
  }
  expect(h.registry.current(asId('bg/a'))).toBe(first.value);
  h.registry.release(asId('bg/a'), 'scene:a');
  expect(h.registry.current(asId('bg/a'))).toBe(null);
  // A later record of the id has another handle.
  const [second] = await liveBgs(h, ['a']);
  expect(second).not.toBe(first.value);
  expect(h.registry.current(asId('bg/a'))).toBe(second);
  // A failed revive ends it: nothing is current.
  h.setReviveMode('hold');
  const r = h.registry.revive(2, noAbort());
  await flush();
  h.settleRevives(FAILED);
  expect(await r.visible).toBe('done');
  expect(h.registry.current(asId('bg/a'))).toBe(null);
  expect(h.registry.current(asId('bg/none'))).toBe(null);
});

test('registry: a revived record keeps its handle', async () => {
  const h = harness();
  const [a] = await liveBgs(h, ['a']);
  expect(await h.registry.revive(2, noAbort()).all).toBe('done');
  expect(h.revives.length).toBe(1);
  // The same texture re-uploaded in place: every view bound to the handle stays valid.
  expect(h.registry.current(asId('bg/a'))).toBe(a);
  const join = await h.acquire('bg/a', bg('a'), 'preload:k1', 'preload');
  expect(join.ok ? join.value : null).toBe(a);
});

test('registry: state reports live, pending and none', async () => {
  // What the scheduler reads to join a record at once (QO19): the record's own state, never a flight list's.
  const h = harness();
  const state = (name: string): string => h.registry.state(asId(name));
  expect(state('bg/a')).toBe('none');
  const a = h.acquire('bg/a', bg('a'), 'scene:a', 'visible');
  expect(state('bg/a')).toBe('pending');
  h.succeedAll();
  expect((await a).ok).toBe(true);
  expect(state('bg/a')).toBe('live');
  // Not yet revived (stale) is still live, and the read moves no stats field.
  h.setReviveMode('hold');
  const r = h.registry.revive(2, noAbort());
  const before = h.registry.stats();
  expect(before.stale).toBe(1);
  expect(state('bg/a')).toBe('live');
  expect(state('bg/none')).toBe('none');
  expect(h.registry.stats()).toEqual(before);
  h.settleRevives();
  expect(await r.all).toBe('done');
  h.registry.release(asId('bg/a'), 'scene:a');
  expect(state('bg/a')).toBe('none');
  // Withdrawn in flight by its only holder's signal.
  const c = new AbortController();
  const b = h.acquire('bg/b', bg('b'), 'preload:k1', 'preload', c.signal);
  expect(state('bg/b')).toBe('pending');
  c.abort();
  expect((await b).ok).toBe(false);
  expect(state('bg/b')).toBe('none');
  // A load that fails.
  const f = h.acquire('bg/f', bg('f'), 'scene:f', 'visible');
  const call = h.callsOf('/assets/f.avif')[0];
  if (call === undefined) {
    throw new Error('invariant: the acquire started a load');
  }
  call.resolve({ ok: false, error: { kind: 'fetch', error: { kind: 'http', status: 500 } } });
  expect(await f).toMatchObject({ ok: false, error: { kind: 'fetch' } });
  expect(state('bg/f')).toBe('none');
  // A preload refused over the steady cap.
  const big: ImageEntry = { ...image('big', 2048, 2048), decodedBytes: 33_554_432 };
  expect(await h.acquire('bg/big', big, 'preload:k1', 'preload')).toMatchObject({ ok: false, error: { kind: 'over-cap' } });
  expect(state('bg/big')).toBe('none');
  expect(h.registry.stats()).toEqual(ZERO);
});

test('registry: visible and all settle aborted when the revive is aborted', async () => {
  const h = harness();
  await liveBgs(h, ['p'], 'preload');
  await liveBgs(h, ['v']);
  h.setReviveMode('hold');

  // By its signal during the visible pass: both passes.
  const c1 = new AbortController();
  const r1 = h.registry.revive(2, c1.signal);
  await flush();
  c1.abort();
  expect(await r1.visible).toBe('aborted');
  expect(await r1.all).toBe('aborted');
  h.settleRevives({ ok: false, error: { kind: 'aborted' } });

  // By its signal after the visible pass: that pass keeps 'done'.
  const c2 = new AbortController();
  const r2 = h.registry.revive(2, c2.signal);
  await flush();
  h.settleRevives();
  expect(await r2.visible).toBe('done');
  await flush();
  expect(urlsOf(h.revives).at(-1)).toBe('/assets/p.avif@2');
  c2.abort();
  expect(await r2.all).toBe('aborted');
  h.settleRevives({ ok: false, error: { kind: 'aborted' } });

  // By a newer call: the older revive's passes settle 'aborted', the newer one runs.
  const r3 = h.registry.revive(3, noAbort());
  await flush();
  const r4 = h.registry.revive(4, noAbort());
  expect(await r3.visible).toBe('aborted');
  expect(await r3.all).toBe('aborted');
  const r4all = seen(r4.all);
  for (let i = 0; i < 10 && r4all.value === null; i++) {
    h.settleRevives();
    await flush();
  }
  expect(await r4.visible).toBe('done');
  expect(r4all.value).toBe('done');
  expect(h.registry.stats()).toMatchObject({ live: 2, stale: 0, reviveFailed: 0 });
});

test('registry: a revive with no stale record settles done at once', async () => {
  // The `activated` restart (section 9): nothing stale, no timer, no revive call.
  const h = harness();
  h.setGen(2);
  await liveBgs(h, ['a']);
  const r = h.registry.revive(2, noAbort());
  const settled: string[] = [];
  void r.visible.then((e) => settled.push(`visible:${e}`));
  void r.all.then((e) => settled.push(`all:${e}`));
  await Promise.resolve();
  expect(settled).toEqual(['visible:done', 'all:done']);
  expect(h.revives).toEqual([]);
});

test('registry: a revive that settles in time leaves no deadline timer pending', async () => {
  vi.useFakeTimers();
  try {
    const h = harness();
    await liveBgs(h, ['p'], 'preload');
    await liveBgs(h, ['v']);
    const r = h.registry.revive(2, noAbort());
    expect(await r.visible).toBe('done');
    expect(await r.all).toBe('done');
    expect(vi.getTimerCount(), 'a settled revive must not leave a 3000 ms deadline timer pending').toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

// MEMORY-PLAN 4.C, §7 row "M3c half": a LOW registry loads, counts and lays out each entry's half file.

/** `entry`'s half: half its stored px per side, in its own small files. */
const halved = (name: string, entry: ImageEntry, avif = 40, webp = 48): ImageEntry => {
  const half: HalfFile = {
    w: entry.w / 2,
    h: entry.h / 2,
    decodedBytes: (entry.w / 2) * (entry.h / 2) * 4,
    avif: { url: `/assets/${name}-half.avif`, bytes: avif },
    webp: { url: `/assets/${name}-half.webp`, bytes: webp },
  };
  return { ...entry, half };
};

test('registry: a LOW registry counts the half file', async () => {
  const h = harness('avif', 'half');
  const char = halved('x_y', image('x_y', 768, 1536));
  const pending = h.acquire('char/x/y', char, 'scene:x', 'visible');
  // The load fetches the half, laid out at resolution 0.5 on the full canvas.
  expect(h.calls.map((c) => c.url)).toEqual(['/assets/x_y-half.avif']);
  expect(h.calls[0]?.geometry).toEqual({ canvas: { w: 768, h: 1536 }, orig: { x: 0, y: 0, w: 768, h: 1536 }, trim: null, resolution: 0.5 });
  // In flight it reserves the half's decoded bytes and file: 384 × 768 × 4 + 40.
  expect(h.registry.stats().bytes).toBe(1_179_648 + 40);
  h.succeedAll();
  const live = await pending;
  // The handle reports the canvas, so the layout is the full tier's (I4).
  expect(live.ok ? { w: live.value.w, h: live.value.h } : live.error).toEqual({ w: 768, h: 1536 });
  expect(h.registry.stats()).toMatchObject({ live: 1, bytes: 1_179_648 + 40, keptBytes: 40, keptMismatch: 0 });
  // An entry without a half loads its full file on the half tier.
  const plain = h.acquire('bg/a', bg('a'), 'scene:bg', 'visible');
  expect(h.calls.map((c) => c.url)).toEqual(['/assets/x_y-half.avif', '/assets/a.avif']);
  expect(h.calls[1]?.geometry.resolution).toBe(1);
  h.succeedAll();
  expect((await plain).ok).toBe(true);
  expect(h.registry.stats().bytes).toBe(1_179_648 + 40 + BG + F);
});

test('registry: demote applies to records started later', async () => {
  const h = harness('avif', 'half');
  const a = h.acquire('bg/a', halved('a', bg('a')), 'scene:a', 'visible');
  h.succeedAll();
  const first = await a;
  expect(h.callsOf('/assets/a-half.avif')).toHaveLength(1);
  h.registry.demote();
  // A record started after the demotion loads its full file.
  const b = h.acquire('bg/b', halved('b', bg('b')), 'scene:b', 'visible');
  expect(h.calls.map((c) => c.url)).toEqual(['/assets/a-half.avif', '/assets/b.avif']);
  h.succeedAll();
  expect((await b).ok).toBe(true);
  // A second holder joining the live half record makes no load call and gets the same handle; it still counts its half.
  const joining = h.acquire('bg/a', halved('a', bg('a')), 'preload:k1', 'preload');
  expect(h.calls.map((c) => c.url), 'joining the live half record makes no load call').toEqual(['/assets/a-half.avif', '/assets/b.avif']);
  const join = await joining;
  expect(join.ok && first.ok ? join.value === first.value : join).toBe(true);
  expect(h.registry.stats()).toMatchObject({ live: 2, bytes: 540 * 1024 * 4 + 40 + BG + F });
  expect(h.released.get('/assets/a-half.avif') ?? 0, 'the live half record is not ended').toBe(0);
});

// ---------------------------------------------------------------------------------------------------------------
// Preview records and the in-place upgrade (shots §5.8 "Entry at the half tier", lane SH5b): a chapter entry's
// visible files start from their half on a full-tier registry and are upgraded to the full file in the same texture.

/** A bg's half: 540 × 1024 × 4, and its file (halved's 40 B). */
const HALF_BG = 540 * 1024 * 4;
const HF = 40;
const ok = <V>(r: Result<V, unknown>): V => {
  if (!r.ok) {
    throw new Error(`invariant: ok, got ${JSON.stringify(r.error)}`);
  }
  return r.value;
};

test("registry: a preview record starts from the entry's half file", async () => {
  const h = harness();
  const p = h.preview('bg/a', halved('a', bg('a')), 'scene:bg');
  expect(h.calls.map((c) => c.url)).toEqual(['/assets/a-half.avif']);
  expect(h.calls[0]?.geometry.resolution).toBe(0.5);
  h.succeedAll();
  const handle = ok(await p);
  // Laid out on the full canvas (I4); it counts the half, and it is listed as a preview.
  expect({ w: handle.w, h: handle.h }).toEqual({ w: 1080, h: 2048 });
  expect(h.registry.stats()).toMatchObject({ live: 1, bytes: HALF_BG + HF, keptBytes: HF });
  expect(h.registry.previews()).toEqual([{ id: asId('bg/a'), visible: true }]);
});

test('registry: a preview joins a live or in-flight full record as it is', async () => {
  const h = harness();
  // A live full record (a handover's landed `next:` preload) stays full: no fetch.
  const a = halved('a', bg('a'));
  const full = h.acquire('bg/a', a, 'next:ch2', 'preload');
  h.succeedAll();
  const first = ok(await full);
  const joined = h.preview('bg/a', a, 'scene:bg');
  expect(ok(await joined)).toBe(first);
  expect(h.registry.previews()).toEqual([]);
  // An in-flight full record lands full, with its one fetch.
  const b = halved('b', bg('b'));
  const flying = h.acquire('bg/b', b, 'scene:b', 'visible');
  const late = h.preview('bg/b', b, 'scene:cg');
  h.succeedAll();
  expect(ok(await late)).toBe(ok(await flying));
  // A preview joined by a full acquire stays a preview.
  const c = halved('c', bg('c'));
  const half = h.preview('bg/c', c, 'scene:c');
  h.succeedAll();
  await half;
  const other = h.acquire('bg/c', c, 'preload:win:bg/c', 'preload');
  await other;
  expect(h.calls.map((x) => x.url)).toEqual(['/assets/a.avif', '/assets/b.avif', '/assets/c-half.avif']);
  expect(h.registry.previews()).toEqual([{ id: asId('bg/c'), visible: true }]);
});

test('registry: an upgrade keeps the texture handle and counts the full file', async () => {
  const h = harness();
  const handle = ok(await (async () => {
    const p = h.preview('bg/a', halved('a', bg('a')), 'scene:bg');
    h.succeedAll();
    return p;
  })());
  const up = h.registry.upgrade(asId('bg/a'));
  expect(h.upgrades.map((u) => [u.url, u.resolution])).toEqual([['/assets/a.avif', 1]]);
  h.upgrades[0]?.settle({ ok: true, value: undefined });
  expect(await up).toEqual({ ok: true, value: true });
  // The same handle and texture: nothing re-points a sprite.
  expect(h.registry.current(asId('bg/a'))).toBe(handle);
  expect(h.registry.current(asId('bg/a'))?.texture).toBe(handle.texture);
  // The full file's decoded bytes and its file are counted; the record is no preview any more.
  expect(h.registry.stats()).toMatchObject({ live: 1, bytes: BG + F, keptBytes: F, pending: 0 });
  expect(h.registry.previews()).toEqual([]);
  // A second upgrade of a full record does nothing.
  expect(await h.registry.upgrade(asId('bg/a'))).toEqual({ ok: true, value: false });
  expect(h.upgrades).toHaveLength(1);
});

test('registry: an upgrade over HARD is refused and the half stays live', async () => {
  const h = harness();
  // Two preload holders (admitted under 32 MiB first) an eviction would free: an upgrade evicts nothing.
  for (const n of ['e', 'g']) {
    void h.acquire(`bg/${n}`, bg(n), `preload:k:${n}`, 'preload');
  }
  for (const n of ['b', 'c', 'd']) {
    void h.acquire(`bg/${n}`, bg(n), `scene:${n}`, 'visible');
  }
  const p = h.preview('bg/a', halved('a', bg('a')), 'scene:bg');
  h.succeedAll();
  const handle = ok(await p);
  const before = 5 * (BG + F) + HALF_BG + HF;
  expect(h.registry.stats().bytes).toBe(before);
  // The full file (8,847,360 + 100) on top of 46,449,180 B passes 48 MiB: refused, no try made.
  const up = h.registry.upgrade(asId('bg/a'));
  expect([h.registry.state(asId('bg/e')), h.registry.state(asId('bg/g'))]).toEqual(['live', 'live']);
  expect(h.upgrades).toEqual([]);
  expect(await up).toEqual({
    ok: false,
    error: { kind: 'over-cap', id: asId('bg/a'), needBytes: BG + F, liveBytes: before, capBytes: HARD_CAP_BYTES },
  });
  expect(h.registry.current(asId('bg/a'))).toBe(handle);
  expect(h.registry.previews()).toEqual([{ id: asId('bg/a'), visible: true }]);
  expect([h.registry.state(asId('bg/e')), h.registry.state(asId('bg/g'))]).toEqual(['live', 'live']);
  // "Visible loads refused" counts no upgrade.
  expect(h.registry.stats()).toMatchObject({ bytes: before, overCap: 0, live: 6 });
});

test('registry: a session on the half tier ignores preview', async () => {
  const h = harness('avif', 'half');
  const p = h.preview('bg/a', halved('a', bg('a')), 'scene:bg');
  h.succeedAll();
  await p;
  // The half tier already loads the half; the record is no preview, so nothing upgrades it.
  expect(h.calls.map((c) => c.url)).toEqual(['/assets/a-half.avif']);
  expect(h.registry.previews()).toEqual([]);
  expect(await h.registry.upgrade(asId('bg/a'))).toEqual({ ok: true, value: false });
  expect(h.upgrades).toEqual([]);
  // An entry with no half loads its full file as before.
  const plain = h.preview('bg/b', bg('b'), 'scene:b');
  h.succeedAll();
  await plain;
  expect(h.calls.map((c) => c.url)).toEqual(['/assets/a-half.avif', '/assets/b.avif']);
  expect(h.registry.previews()).toEqual([]);
});

test('registry: an upgrade evicts nothing, and a preview with no visible holder must fit the steady cap', async () => {
  const h = harness();
  for (const n of ['b', 'c', 'd']) {
    void h.acquire(`bg/${n}`, bg(n), `preload:k:${n}`, 'preload');
  }
  const p = h.preview('bg/a', halved('a', bg('a')), 'preload:win:bg/a', 'preload');
  h.succeedAll();
  await p;
  const before = 3 * (BG + F) + HALF_BG + HF;
  expect(h.registry.previews()).toEqual([{ id: asId('bg/a'), visible: false }]);
  // No visible holder: the full file must fit 32 MiB (28,754,260 + 8,847,460 does not); nothing is evicted for it.
  const refused = h.registry.upgrade(asId('bg/a'));
  expect(['bg/b', 'bg/c', 'bg/d'].map((id) => h.registry.state(asId(id)))).toEqual(['live', 'live', 'live']);
  expect(h.upgrades).toEqual([]);
  expect(await refused).toMatchObject({ ok: false, error: { kind: 'over-cap', capBytes: STEADY_CAP_BYTES } });
  // With a visible holder it is admitted under 48 MiB, and still evicts no preload holder.
  await h.acquire('bg/a', halved('a', bg('a')), 'scene:bg', 'visible');
  const up = h.registry.upgrade(asId('bg/a'));
  expect(h.upgrades).toHaveLength(1);
  expect(['bg/b', 'bg/c', 'bg/d'].map((id) => h.registry.state(asId(id)))).toEqual(['live', 'live', 'live']);
  expect(h.registry.stats().bytes).toBe(before + BG + F);
  h.upgrades[0]?.settle({ ok: true, value: undefined });
  expect(await up).toEqual({ ok: true, value: true });
  expect(h.registry.stats().bytes).toBe(4 * (BG + F));
});

test('registry: an upgrade in flight counts the half and the full file, is pending, and an end returns both', async () => {
  const h = harness();
  const p = h.preview('bg/a', halved('a', bg('a')), 'scene:bg');
  h.succeedAll();
  await p;
  expect(h.registry.stats()).toMatchObject({ bytes: HALF_BG + HF, pending: 0 });
  const up = h.registry.upgrade(asId('bg/a'));
  // The half stays counted beside the full file's reservation; the upgrade is a pending load, outside `loading`.
  expect(h.registry.stats()).toMatchObject({ live: 1, bytes: HALF_BG + HF + BG + F, pending: 1 });
  expect(h.registry.loading(asId('bg/a'))).toBe(false);
  // A second call joins the one in flight.
  const again = h.registry.upgrade(asId('bg/a'));
  expect(h.upgrades).toHaveLength(1);
  // The record ends with its last holder: the upgrade is aborted and both reservations return.
  h.registry.release(asId('bg/a'), 'scene:bg');
  expect(h.upgrades[0]?.signal.aborted).toBe(true);
  expect(h.registry.stats()).toEqual(ZERO);
  h.upgrades[0]?.settle({ ok: true, value: undefined });
  expect(await up).toMatchObject({ ok: false, error: { kind: 'aborted' } });
  expect(await again).toMatchObject({ ok: false, error: { kind: 'aborted' } });
  expect(h.registry.stats()).toEqual(ZERO);
});

test('registry: a failed upgrade leaves the half live, and three failures end the tries', async () => {
  const h = harness();
  const p = h.preview('bg/a', halved('a', bg('a')), 'scene:bg');
  h.succeedAll();
  const handle = ok(await p);
  const fails: Result<void, LoadError>[] = [FAILED, { ok: false, error: { kind: 'fetch', error: { kind: 'http', status: 500 } } }, FAILED];
  for (const [i, f] of fails.entries()) {
    const up = h.registry.upgrade(asId('bg/a'));
    expect(h.upgrades).toHaveLength(i + 1);
    h.upgrades[i]?.settle(f);
    expect((await up).ok).toBe(false);
    // The half stays live and listed; the reservation returns.
    expect(h.registry.current(asId('bg/a'))).toBe(handle);
    expect(h.registry.previews()).toEqual([{ id: asId('bg/a'), visible: true }]);
    expect(h.registry.stats()).toMatchObject({ bytes: HALF_BG + HF, pending: 0 });
  }
  // Three failures: no fourth try.
  const fourth = h.registry.upgrade(asId('bg/a'));
  expect(h.upgrades).toHaveLength(3);
  expect(await fourth).toEqual({ ok: true, value: false });
});

test('registry: an upgrade not answered within 20 s ends as a failed try and leaves the half live', async () => {
  vi.useFakeTimers();
  try {
    const timeout = { ok: false, error: { kind: 'fetch', id: asId('bg/a'), error: { kind: 'network', detail: 'timeout' } } };
    // Arm 1: the deadline aborts the upgrade and returns its reservation at once; its answer is a failed try. Literal
    // advances pin UPGRADE_DEADLINE_MS at 20,000; a move of the value is a declared pin move here.
    const h = harness();
    const p = h.preview('bg/a', halved('a', bg('a')), 'scene:bg');
    h.succeedAll();
    const handle = ok(await p);
    const up = h.registry.upgrade(asId('bg/a'));
    expect(h.registry.stats().pending).toBe(1);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(h.upgrades[0]?.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.upgrades[0]?.signal.aborted).toBe(true);
    expect(h.registry.stats().pending).toBe(0);
    // The loader answers the abort (the fake: `aborted`, its signal being aborted).
    h.upgrades[0]?.settle({ ok: true, value: undefined });
    expect(await up).toEqual(timeout);
    expect(h.registry.previews()).toEqual([{ id: asId('bg/a'), visible: true }]);
    expect(h.registry.current(asId('bg/a'))).toBe(handle);
    // Arm 2: two more, each past its own deadline, spend the tries: no fourth loader call.
    for (const i of [1, 2]) {
      const again = h.registry.upgrade(asId('bg/a'));
      expect(h.upgrades).toHaveLength(i + 1);
      await vi.advanceTimersByTimeAsync(20_000);
      h.upgrades[i]?.settle({ ok: true, value: undefined });
      expect(await again).toEqual(timeout);
    }
    expect(await h.registry.upgrade(asId('bg/a'))).toEqual({ ok: true, value: false });
    expect(h.upgrades).toHaveLength(3);
    // Arm 3: an answer inside the deadline wins, and its timer is cleared.
    const s = harness();
    const q = s.preview('bg/a', halved('a', bg('a')), 'scene:bg');
    s.succeedAll();
    await q;
    const fine = s.registry.upgrade(asId('bg/a'));
    await vi.advanceTimersByTimeAsync(19_999);
    s.upgrades[0]?.settle({ ok: true, value: undefined });
    expect(await fine).toEqual({ ok: true, value: true });
    expect(vi.getTimerCount(), 'an answered upgrade must not leave its 20 s deadline timer pending').toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.registry.stats()).toMatchObject({ live: 1, pending: 0 });
    expect(s.registry.previews()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

test('registry: an upgraded record shed to its file decodes again from the full file at the full geometry', async () => {
  // Cut §1.3's stored-box invariant across a shed: the upgrade re-points the record's file, its geometry and (on a
  // load-only registry) its held file, so a later decode is the full file at resolution 1, never the half's.
  const h = harness();
  const a = halved('a', bg('a'));
  const p = h.preview('bg/a', a, 'scene:bg');
  h.succeedAll();
  ok(await p);
  // A warm holder (a step window's warm item) joins the live preview.
  expect((await h.registry.acquire(asId('bg/a'), 'preload:win:bg/a', { entry: a, priority: 'warm' })).ok).toBe(true);
  const up = h.registry.upgrade(asId('bg/a'));
  h.upgrades[0]?.settle({ ok: true, value: undefined });
  expect(await up).toEqual({ ok: true, value: true });
  // The visible holder leaves: the upgraded record is no preview, so it sheds to its (full) file.
  h.registry.release(asId('bg/a'), 'scene:bg');
  expect(h.registry.state(asId('bg/a'))).toBe('held');
  // The image comes back: decoded again from the held full file, at the full geometry.
  const again = h.acquire('bg/a', a, 'scene:bg2', 'visible');
  const last = h.calls[h.calls.length - 1];
  expect([last?.url, last?.geometry.resolution]).toEqual(['/assets/a.avif', 1]);
  h.succeedAll();
  ok(await again);
});

test('registry: a preview not yet revived is not upgraded', async () => {
  const h = harness();
  const p = h.preview('bg/a', halved('a', bg('a')), 'scene:bg');
  h.succeedAll();
  ok(await p);
  // A revive to generation 2 that is aborted before it brought the record there: the record stays stale, no revive runs.
  h.setReviveMode('hold');
  const ac = new AbortController();
  h.registry.revive(2, ac.signal);
  ac.abort();
  expect(h.registry.stats().stale).toBe(1);
  const up = h.registry.upgrade(asId('bg/a'));
  expect(h.upgrades).toHaveLength(0);
  expect(await up).toEqual({ ok: true, value: false });
  // Once a revive brings it to the generation, it is upgraded.
  h.setReviveMode('auto');
  expect(await h.registry.revive(2, noAbort()).all).toBe('done');
  void h.registry.upgrade(asId('bg/a'));
  expect(h.upgrades).toHaveLength(1);
});

test('registry: a revive aborts an upgrade in flight and the half stays live', async () => {
  const h = harness();
  const p = h.preview('bg/a', halved('a', bg('a')), 'scene:bg');
  h.succeedAll();
  const handle = ok(await p);
  const up = h.registry.upgrade(asId('bg/a'));
  h.setReviveMode('hold');
  const run = h.registry.revive(2, noAbort());
  expect(h.upgrades[0]?.signal.aborted).toBe(true);
  // While the revive runs, no upgrade starts.
  expect(await h.registry.upgrade(asId('bg/a'))).toEqual({ ok: true, value: false });
  h.upgrades[0]?.settle({ ok: true, value: undefined });
  expect(await up).toMatchObject({ ok: false, error: { kind: 'aborted' } });
  h.settleRevives();
  expect(await run.all).toBe('done');
  expect(h.registry.current(asId('bg/a'))).toBe(handle);
  expect(h.registry.previews()).toEqual([{ id: asId('bg/a'), visible: true }]);
  expect(h.registry.stats()).toMatchObject({ live: 1, bytes: HALF_BG + HF, pending: 0 });
  // After it, the upgrade runs again.
  void h.registry.upgrade(asId('bg/a'));
  expect(h.upgrades).toHaveLength(2);
});

test('registry: a preview record whose last decoding holder leaves ends, so a warm holder never decodes its half', async () => {
  const h = harness();
  const a = halved('a', bg('a'));
  const p = h.preview('bg/a', a, 'scene:bg');
  h.succeedAll();
  await p;
  expect(await h.registry.acquire(asId('bg/a'), 'preload:warm:bg/a', { entry: a, priority: 'warm' })).toEqual({ ok: true, value: null });
  h.registry.release(asId('bg/a'), 'scene:bg');
  // No shed to the half file: the record ends, and the next ask loads the full file.
  expect(h.registry.state(asId('bg/a'))).toBe('none');
  expect(h.registry.stats()).toEqual(ZERO);
  const next = h.acquire('bg/a', a, 'scene:bg', 'visible');
  h.succeedAll();
  await next;
  expect(h.calls.map((c) => c.url)).toEqual(['/assets/a-half.avif', '/assets/a.avif']);
});

test('registry: previewing makes the acquires inside it previews, and only those', async () => {
  const h = harness();
  const inside = h.registry.previewing(() => h.acquire('bg/a', halved('a', bg('a')), 'scene:bg', 'visible'));
  const after = h.acquire('bg/b', halved('b', bg('b')), 'scene:b', 'visible');
  // The scope marks the stage's takes (visible acquires); a background acquire inside it is no preview.
  const preload = h.registry.previewing(() => h.acquire('bg/c', halved('c', bg('c')), 'preload:k', 'preload'));
  // A run that throws still ends the scope.
  expect(() =>
    h.registry.previewing(() => {
      throw new Error('a bug inside the scope');
    }),
  ).toThrow('a bug inside the scope');
  const last = h.acquire('bg/d', halved('d', bg('d')), 'scene:d', 'visible');
  h.succeedAll();
  await Promise.all([inside, after, preload, last]);
  expect(h.calls.map((c) => c.url)).toEqual(['/assets/a-half.avif', '/assets/b.avif', '/assets/c.avif', '/assets/d.avif']);
  expect(h.registry.previews()).toEqual([{ id: asId('bg/a'), visible: true }]);
});

// ---------------------------------------------------------------------------------------------------------------
// Frames (docs/plans/shots §5.1 "Ownership", lane SH4): sub-textures cut from a record's texture, owned by the record.
// A stand-in texture mimics Pixi's (Texture.mjs:145-157): `destroy(s)` destroys its source only when `s` is true.

type Source = { readonly resolution: number; alive: boolean; readonly log: string[] };
type FTex = { readonly source: Source; readonly frame: unknown; destroy(destroySource?: boolean): void };

/** A registry over a loader that decodes at once; every Decoded.release() logs whether its source was still alive. */
function framed(frames: FrameCut<FTex> | undefined, tier: SizeTier = 'full') {
  const log: string[] = [];
  const load: LoadImage<FTex> = (ref, _signal, geometry) => {
    const source: Source = { resolution: geometry.resolution, alive: true, log };
    const texture: FTex = {
      source,
      frame: null,
      destroy(s) {
        if (s === true) {
          source.alive = false;
          log.push(`source destroyed by ${ref.url}`);
        }
      },
    };
    const d: Decoded<FTex> = {
      texture,
      w: geometry.resolution === 0.5 ? 540 : 1080,
      h: geometry.resolution === 0.5 ? 1024 : 2048,
      keptBytes: ref.bytes,
      gen: 1,
      open: () => false,
      revive: () => Promise.resolve({ ok: true, value: undefined }),
      release: () => {
        log.push(`release ${ref.url} (source ${source.alive ? 'alive' : 'destroyed'})`);
        texture.destroy(true);
      },
    };
    return Promise.resolve({ ok: true, value: d });
  };
  const registry = createAssetRegistry<FTex>({ load, variant: 'avif', tier, ...(frames === undefined ? {} : { frames }) });
  const sheet = halved('sheet_s', bg('sheet_s'));
  const take = async (holder = 'scene:sheet') => {
    const r = await registry.acquire(asId('sheet/s'), holder, { entry: sheet, priority: 'visible' });
    if (!r.ok) {
      throw new Error(`invariant: the fixture sheet loads (${r.error.kind})`);
    }
    return r.value;
  };
  return { registry, log, take };
}

/** A recording cut: each frame is a stand-in over the base's source; dispose logs its box. */
function recordingCut(log: string[]): FrameCut<FTex> & { readonly cuts: Box[] } {
  const cuts: Box[] = [];
  return {
    cuts,
    cut(base, box) {
      cuts.push(box);
      return { source: base.source, frame: box, destroy: () => {} };
    },
    dispose(frame) {
      log.push(`dispose ${JSON.stringify(frame.frame)}`);
    },
  };
}

const B1: Box = [0, 0, 200, 120];
const B2: Box = [200, 0, 160, 200];

test("registry: a sheet's frames die with its record", async () => {
  const log: string[] = [];
  const f = framed(recordingCut(log));
  const h = await f.take();
  const made = f.registry.frames(h, [B1, B2]);
  expect(made.ok ? made.value.map((t) => t.frame) : made.error).toEqual([B1, B2]);
  // A second holder keeps the record and its frames.
  await f.take('preload:k');
  f.registry.release(asId('sheet/s'), 'scene:sheet');
  expect(log).toEqual([]);
  // The last release: every frame disposed exactly once, before the record's texture is released.
  f.registry.release(asId('sheet/s'), 'preload:k');
  expect([...log, ...f.log]).toEqual([
    'dispose [0,0,200,120]',
    'dispose [200,0,160,200]',
    'release /assets/sheet_s.avif (source alive)',
    'source destroyed by /assets/sheet_s.avif',
  ]);
  // destroy() ends a live record the same way.
  log.length = 0;
  f.log.length = 0;
  const again = await f.take();
  expect(f.registry.frames(again, [B1]).ok).toBe(true);
  f.registry.destroy();
  expect([...log, ...f.log.slice(0, 1)]).toEqual(['dispose [0,0,200,120]', 'release /assets/sheet_s.avif (source alive)']);
});

test('registry: a frame of an ended record is refused', async () => {
  const f = framed(recordingCut([]));
  const h = await f.take();
  f.registry.release(asId('sheet/s'), 'scene:sheet');
  expect(f.registry.frames(h, [B1])).toEqual({ ok: false, error: { kind: 'decode', id: 'sheet/s', detail: 'frames of a record that is not current' } });
  // A newer record of the id: the old handle is still refused, the new one cuts.
  const fresh = await f.take();
  expect(fresh).not.toBe(h);
  expect(f.registry.frames(h, [B1]).ok).toBe(false);
  expect(f.registry.frames(fresh, [B1]).ok).toBe(true);
  // A registry without a cut refuses every frame.
  const bare = framed(undefined);
  const b = await bare.take();
  expect(bare.registry.frames(b, [B1])).toEqual({ ok: false, error: { kind: 'decode', id: 'sheet/s', detail: 'no frame cut' } });
});

test('registry: a frame is cut once per box', async () => {
  const log: string[] = [];
  const cut = recordingCut(log);
  const f = framed(cut);
  const h = await f.take();
  const first = f.registry.frames(h, [B1]);
  const second = f.registry.frames(h, [B1, B2]);
  expect(cut.cuts).toEqual([B1, B2]);
  expect(first.ok && second.ok ? first.value[0] === second.value[0] : 'refused').toBe(true);
  f.registry.release(asId('sheet/s'), 'scene:sheet');
  expect(log).toEqual(['dispose [0,0,200,120]', 'dispose [200,0,160,200]']);
});

// W1 (RULINGS 279): pixiFrames over recording Texture / Rectangle stand-ins.
type Rect4 = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
function standIns() {
  const rects: Rect4[] = [];
  const textures: Array<{ source: Source; frame: Rect4 }> = [];
  class Rectangle {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    constructor(x: number, y: number, w: number, h: number) {
      this.x = x;
      this.y = y;
      this.w = w;
      this.h = h;
      rects.push({ x, y, w, h });
    }
  }
  class Texture {
    readonly source: Source;
    readonly frame: Rectangle;
    constructor(o: { source: Source; frame: Rectangle }) {
      this.source = o.source;
      this.frame = o.frame;
      textures.push({ source: o.source, frame: { x: o.frame.x, y: o.frame.y, w: o.frame.w, h: o.frame.h } });
    }
    /** As Pixi's: the source goes only with `destroy(true)`. */
    destroy(destroySource = false): void {
      if (destroySource) {
        this.source.alive = false;
        this.source.log.push('source destroyed by a frame');
      }
    }
  }
  return { rects, textures, cut: pixiFrames({ Texture, Rectangle }) };
}

test("registry: a half record's frame is cut at the member's full-px box", async () => {
  const pixi = standIns();
  const f = framed(pixi.cut, 'half');
  const h = await f.take();
  // The record loaded the half file: its source has resolution 0.5, so its width is already in full px (Pixi).
  expect(h.texture.source.resolution).toBe(0.5);
  expect(f.registry.frames(h, [[300, 400, 160, 200]]).ok).toBe(true);
  expect(pixi.rects).toEqual([{ x: 300, y: 400, w: 160, h: 200 }]);
  expect(pixi.textures).toEqual([{ source: h.texture.source, frame: { x: 300, y: 400, w: 160, h: 200 } }]);
  expect(pixi.textures[0]?.source).toBe(h.texture.source);
});

test("registry: a frame's dispose leaves its record's source alive", async () => {
  const pixi = standIns();
  const f = framed(pixi.cut);
  const h = await f.take();
  expect(f.registry.frames(h, [B1, B2]).ok).toBe(true);
  f.registry.release(asId('sheet/s'), 'scene:sheet');
  // No frame destroyed the shared source; the record's own release did, after them.
  expect(f.log).toEqual(['release /assets/sheet_s.avif (source alive)', 'source destroyed by /assets/sheet_s.avif']);
});

// ---------------------------------------------------------------------------------------------------------------
// The warm form (docs/plans/shots §5.8, lane SH5a): a registry over a fake `hold` whose fetches and held-file decodes
// are deferreds recording their signals; fetches, decodes, every Decoded's release() and every held file's drop() are
// counted by URL. A decode keeps its held file's bytes, as the real one keeps the Blob it borrows.

type HoldCall = { url: string; bytes: number; signal: AbortSignal; resolve(r: Result<HeldFile<Tex>, LoadError>): void; done: boolean };
type DecodeCall = { url: string; bytes: number; signal: AbortSignal; resolve(r: Result<Decoded<Tex>, LoadError>): void; done: boolean };

function holding(tier: SizeTier = 'full') {
  const fetches: HoldCall[] = [];
  const decodes: DecodeCall[] = [];
  const released = new Map<string, number>();
  const dropped = new Map<string, number>();
  const revived: string[] = [];
  const sizes = new Map<string, { w: number; h: number }>();
  const bump = (m: Map<string, number>, url: string): void => {
    m.set(url, (m.get(url) ?? 0) + 1);
  };
  const hold: HoldImage<Tex> = (ref, signal) =>
    new Promise((resolve) => {
      fetches.push({ url: ref.url, bytes: ref.bytes, signal, resolve, done: false });
    });
  const registry = createAssetRegistry<Tex>({ hold, variant: 'avif', tier });
  const held = (url: string, bytes: number): HeldFile<Tex> => ({
    bytes,
    decode: (signal) =>
      new Promise((resolve) => {
        decodes.push({ url, bytes, signal, resolve, done: false });
      }),
    drop: () => bump(dropped, url),
  });
  const texture = (url: string, w: number, h: number, keptBytes: number): Decoded<Tex> => {
    const d: Decoded<Tex> = {
      texture: { url },
      w,
      h,
      keptBytes,
      gen: 1,
      open: () => false,
      revive: (to) => {
        revived.push(`${url}@${to}`);
        d.gen = to;
        return Promise.resolve({ ok: true, value: undefined });
      },
      release: () => bump(released, url),
    };
    return d;
  };
  const url = (name: string): string => `/assets/${name}.avif`;
  /** The first unsettled call of `name`, marked settled. */
  const open = <C extends { url: string; done: boolean }>(list: C[], name: string): C => {
    const c = list.find((x) => x.url === url(name) && !x.done);
    if (c === undefined) {
      throw new Error(`invariant: ${name} has a call in flight`);
    }
    c.done = true;
    return c;
  };
  const note = (entry: ImageEntry): ImageEntry => {
    for (const f of entry.half === undefined ? [entry] : [entry, entry.half]) {
      sizes.set(f.avif.url, { w: f.w, h: f.h });
    }
    return entry;
  };
  return {
    registry,
    fetches: (name?: string): number => fetches.filter((c) => name === undefined || c.url === url(name)).length,
    fetchUrls: (): string[] => fetches.map((c) => c.url),
    decodes: (name: string): number => decodes.filter((c) => c.url === url(name)).length,
    released: (name: string): number => released.get(url(name)) ?? 0,
    dropped: (name: string): number => dropped.get(url(name)) ?? 0,
    revived,
    fetchSignal: (name: string): AbortSignal | undefined => fetches.filter((c) => c.url === url(name)).at(-1)?.signal,
    decodeSignal: (name: string): AbortSignal | undefined => decodes.filter((c) => c.url === url(name)).at(-1)?.signal,
    acquire: (id: string, entry: ImageEntry, holder: string, priority: 'visible' | 'preload') => registry.acquire(asId(id), holder, { entry: note(entry), priority }),
    warm: (id: string, entry: ImageEntry, holder = `preload:warm:${id}`) => registry.acquire(asId(id), holder, { entry: note(entry), priority: 'warm' }),
    /** The fetch of `name` lands: its file held at the manifest's bytes, or at `bytes`. */
    land: (name: string, bytes?: number): void => {
      const c = open(fetches, name);
      c.resolve({ ok: true, value: held(c.url, bytes ?? c.bytes) });
    },
    fetchFails: (name: string): void => open(fetches, name).resolve({ ok: false, error: { kind: 'fetch', error: { kind: 'http', status: 500 } } }),
    /** The decode of `name` settles: a texture of its manifest size (or `size`) keeping the held file's bytes. */
    decoded: (name: string, size?: { w: number; h: number }): void => {
      const c = open(decodes, name);
      const s = size ?? sizes.get(c.url) ?? { w: 0, h: 0 };
      c.resolve({ ok: true, value: texture(c.url, s.w, s.h, c.bytes) });
    },
    decodeFails: (name: string): void => open(decodes, name).resolve({ ok: false, error: { kind: 'decode', detail: 'corrupt file' } }),
    /** Lands every fetch and settles every decode in flight, until none is left. */
    settleAll: async (): Promise<void> => {
      for (let i = 0; i < 4; i += 1) {
        for (const c of fetches.filter((x) => !x.done)) {
          c.done = true;
          c.resolve({ ok: true, value: held(c.url, c.bytes) });
        }
        await flush();
        for (const c of decodes.filter((x) => !x.done)) {
          const s = sizes.get(c.url) ?? { w: 0, h: 0 };
          c.done = true;
          c.resolve({ ok: true, value: texture(c.url, s.w, s.h, c.bytes) });
        }
        await flush();
      }
    },
  };
}

const W = 'preload:warm:prop/w';
const P = 'preload:win:prop/w';

test('registry: a warm record keeps the file and no texture', async () => {
  const h = holding();
  const got = seen(h.warm('prop/w', prop('w')));
  expect(h.fetches('w')).toBe(1);
  // In flight it reserves its file only: a warm holder never decodes.
  expect(h.registry.stats().bytes).toBe(F);
  h.land('w');
  await flush();
  expect(got.value).toEqual({ ok: true, value: null });
  expect(h.decodes('w')).toBe(0);
  expect(h.registry.state(asId('prop/w'))).toBe('held');
  expect(h.registry.current(asId('prop/w'))).toBe(null);
  expect(h.registry.stats()).toEqual({ ...ZERO, bytes: F, keptBytes: F });
});

test('registry: a visible join decodes a warm record without a fetch', async () => {
  const h = holding();
  void h.warm('prop/w', prop('w'));
  expect(h.fetches('w')).toBe(1);
  h.land('w');
  await flush();
  const v = h.acquire('prop/w', prop('w'), 'scene:prop', 'visible');
  expect([h.fetches('w'), h.decodes('w')]).toEqual([1, 1]);
  expect(h.registry.state(asId('prop/w'))).toBe('pending');
  h.decoded('w');
  expect((await v).ok).toBe(true);
  expect(h.registry.state(asId('prop/w'))).toBe('live');
  expect(h.registry.stats()).toEqual({ ...ZERO, live: 1, bytes: PROP + F, keptBytes: F });
});

test('registry: a live record sheds to warm when only warm holders remain', async () => {
  const h = holding();
  void h.warm('prop/w', prop('w'), W);
  expect(h.fetches('w')).toBe(1);
  h.land('w');
  await flush();
  const p = h.acquire('prop/w', prop('w'), P, 'preload');
  h.decoded('w');
  expect((await p).ok).toBe(true);
  h.registry.release(asId('prop/w'), P);
  // The texture goes and the file stays, counted at its bytes again: nothing fetched, nothing dropped.
  expect(h.registry.state(asId('prop/w'))).toBe('held');
  expect([h.released('w'), h.dropped('w')]).toEqual([1, 0]);
  expect(h.registry.current(asId('prop/w'))).toBe(null);
  expect(h.registry.stats()).toEqual({ ...ZERO, bytes: F, keptBytes: F });
  // The next ask decodes the held file again.
  const v = h.acquire('prop/w', prop('w'), 'scene:prop', 'visible');
  h.decoded('w');
  expect((await v).ok).toBe(true);
  expect([h.fetches('w'), h.decodes('w')]).toEqual([1, 2]);
  // The last holder drops the file.
  h.registry.release(asId('prop/w'), 'scene:prop');
  h.registry.release(asId('prop/w'), W);
  expect([h.released('w'), h.dropped('w')]).toEqual([2, 1]);
  expect(h.registry.stats()).toEqual(ZERO);
});

test('registry: a visible admission evicts warm holders of other records after preloads', async () => {
  // A warm file of 7,000,000 B: a preload prop + it (under STEADY) + four visible bgs = 43,438,516; a fifth bg needs
  // 8,847,460 more (52,285,976 > HARD); the preload's eviction leaves 51,237,300, still over; the warm holder's 44,237,300.
  const fat = (bytes: number): ImageEntry => ({ ...bg('fat'), avif: { url: '/assets/fat.avif', bytes } });
  const h = holding();
  const pre = h.acquire('prop/p', prop('p'), 'preload:k', 'preload');
  void h.warm('bg/fat', fat(7_000_000));
  const four = ['v1', 'v2', 'v3', 'v4'].map((n) => h.acquire(`bg/${n}`, bg(n), `scene:${n}`, 'visible'));
  expect(h.fetches()).toBe(6);
  await h.settleAll();
  for (const r of await Promise.all([...four, pre])) {
    expect(r.ok).toBe(true);
  }
  expect(h.registry.stats().bytes).toBe(43_438_516);
  const fifth = h.acquire('bg/v5', bg('v5'), 'scene:v5', 'visible');
  expect([h.released('p'), h.dropped('fat'), h.registry.state(asId('bg/fat'))]).toEqual([1, 1, 'none']);
  await h.settleAll();
  expect((await fifth).ok).toBe(true);
  expect(h.registry.stats()).toEqual({ ...ZERO, live: 5, bytes: 5 * (BG + F), keptBytes: 5 * F });

  // Preloads first: when their eviction is enough, the warm file stays held.
  const k = holding();
  const pre2 = k.acquire('bg/p', bg('p'), 'preload:k', 'preload');
  void k.warm('bg/fat', fat(1_000_000));
  const four2 = ['v1', 'v2', 'v3', 'v4'].map((n) => k.acquire(`bg/${n}`, bg(n), `scene:${n}`, 'visible'));
  await k.settleAll();
  for (const r of await Promise.all([...four2, pre2])) {
    expect(r.ok).toBe(true);
  }
  // 45,237,300 + 8,847,460 = 54,084,760 > HARD; without the preload bg 45,237,300 fits.
  const fifth2 = k.acquire('bg/v5', bg('v5'), 'scene:v5', 'visible');
  expect([k.released('p'), k.dropped('fat'), k.registry.state(asId('bg/fat'))]).toEqual([1, 0, 'held']);
  await k.settleAll();
  expect((await fifth2).ok).toBe(true);
  expect(k.registry.stats().overCap).toBe(0);
});

test('registry: a visible ask of a held record over the hard cap never evicts its own warm holder', async () => {
  // A held file of 7,000,000 B + four visible bgs = 42,389,840; its decode needs 8,847,360 more (51,237,200 > HARD).
  // Without its own file it would fit (44,237,200), but the ask would then wait on an ended record and never settle.
  const fat: ImageEntry = { ...bg('fat'), avif: { url: '/assets/fat.avif', bytes: 7_000_000 } };
  const h = holding();
  void h.warm('bg/fat', fat);
  const four = ['v1', 'v2', 'v3', 'v4'].map((n) => h.acquire(`bg/${n}`, bg(n), `scene:${n}`, 'visible'));
  await h.settleAll();
  for (const r of await Promise.all(four)) {
    expect(r.ok).toBe(true);
  }
  expect(h.registry.stats().bytes).toBe(42_389_840);
  const ask = seen(h.acquire('bg/fat', fat, 'scene:fat', 'visible'));
  await flush();
  expect(ask.value).toEqual({ ok: false, error: { kind: 'over-cap', id: 'bg/fat', needBytes: BG, liveBytes: 42_389_840, capBytes: 50_331_648 } });
  expect([h.registry.state(asId('bg/fat')), h.dropped('fat'), h.fetches('fat'), h.decodes('fat')]).toEqual(['held', 0, 1, 0]);
  expect(h.registry.stats()).toMatchObject({ bytes: 42_389_840, overCap: 1 });
});

test('registry: a context loss revives no warm record', async () => {
  const h = holding();
  void h.warm('prop/w', prop('w'));
  const v = h.acquire('bg/a', bg('a'), 'scene:a', 'visible');
  expect(h.fetches()).toBe(2);
  await h.settleAll();
  expect((await v).ok).toBe(true);
  expect(await h.registry.revive(2, noAbort()).all).toBe('done');
  // The held file has no texture to bring to the new generation.
  expect(h.revived).toEqual(['/assets/a.avif@2']);
  expect(h.registry.state(asId('prop/w'))).toBe('held');
  expect(h.registry.stats()).toMatchObject({ live: 1, stale: 0 });
});

test('registry: state reports live, pending, held and none', async () => {
  const h = holding();
  const state = (id: string): string => h.registry.state(asId(id));
  expect(state('prop/w')).toBe('none');
  void h.warm('prop/w', prop('w'));
  expect(h.fetches('w')).toBe(1);
  // Warm holders only: held, its fetch in flight or its file at rest.
  expect(state('prop/w')).toBe('held');
  void h.acquire('prop/p', prop('p'), 'preload:k', 'preload');
  expect(state('prop/p')).toBe('pending');
  h.land('w');
  h.land('p');
  await flush();
  // A non-warm holder whose decode is in flight: pending.
  expect([state('prop/w'), state('prop/p')]).toEqual(['held', 'pending']);
  void h.acquire('prop/w', prop('w'), P, 'preload');
  expect(state('prop/w')).toBe('pending');
  h.decoded('w');
  h.decoded('p');
  await flush();
  expect([state('prop/w'), state('prop/p')]).toEqual(['live', 'live']);
  h.registry.releaseHolder('preload:');
  expect([state('prop/w'), state('prop/p')]).toEqual(['none', 'none']);
});

test('registry: stats count a warm fetch in flight as pending and a held file at rest as kept and warm only', async () => {
  const h = holding();
  void h.warm('prop/w', prop('w'));
  expect(h.fetches('w')).toBe(1);
  // A warm fetch in flight is a load in flight; its file is reserved as kept bytes (no texture, no decode).
  expect(h.registry.stats().pending).toBe(1);
  expect(h.registry.stats()).toEqual({ ...ZERO, bytes: F, pending: 1, keptBytes: F });
  h.land('w', 150);
  await flush();
  // At rest: no load in flight, the file counted at the Blob's size, as kept bytes and as warm; no texture bytes.
  const s = h.registry.stats();
  expect(s.pending).toBe(0);
  expect(s.keptBytes).toBe(150);
  expect(s.bytes - s.keptBytes).toBe(0);
  expect(h.registry.warmStats()).toEqual({ warm: 1, warmBytes: 150 });
});

test('registry: a shed while the decode is in flight returns its reservation at once and keeps the bytes held', async () => {
  const h = holding();
  void h.warm('prop/w', prop('w'), W);
  expect(h.fetches('w')).toBe(1);
  h.land('w');
  await flush();
  const p = seen(h.acquire('prop/w', prop('w'), P, 'preload'));
  expect(h.registry.stats().bytes).toBe(F + PROP);
  const signal = h.decodeSignal('w');
  h.registry.release(asId('prop/w'), P);
  // The same turn: the decode aborted, its reservation returned, the file held.
  expect(signal?.aborted).toBe(true);
  expect(h.registry.stats().bytes).toBe(F);
  expect(h.registry.state(asId('prop/w'))).toBe('held');
  expect(h.registry.stats().pending).toBe(0);
  await flush();
  expect(p.value).toMatchObject({ ok: false, error: { kind: 'aborted' } });
  // The aborted decode settles late: its texture is released at once, the record stays held.
  h.decoded('w');
  await flush();
  expect(h.released('w')).toBe(1);
  expect(h.registry.state(asId('prop/w'))).toBe('held');
  // A visible ask decodes the held file: no second fetch.
  const v = h.acquire('prop/w', prop('w'), 'scene:prop', 'visible');
  h.decoded('w');
  expect((await v).ok).toBe(true);
  expect([h.fetches('w'), h.decodes('w'), h.registry.state(asId('prop/w'))]).toEqual([1, 2, 'live']);
});

test('registry: a shed while the fetch is in flight returns the decode reservation and holds the file when it lands', async () => {
  const h = holding();
  const p = seen(h.acquire('prop/w', prop('w'), P, 'preload'));
  expect(h.fetches('w')).toBe(1);
  expect(h.registry.stats().bytes).toBe(F + PROP);
  void h.warm('prop/w', prop('w'), W);
  h.registry.release(asId('prop/w'), P);
  // The same turn: the decode reservation returned; the fetch goes on for the warm holder.
  expect(h.registry.stats().bytes).toBe(F);
  expect(h.registry.state(asId('prop/w'))).toBe('held');
  expect(h.registry.stats().pending).toBe(1);
  expect(h.fetchSignal('w')?.aborted).toBe(false);
  h.land('w');
  await flush();
  expect(p.value).toMatchObject({ ok: false, error: { kind: 'aborted' } });
  expect([h.registry.state(asId('prop/w')), h.registry.stats().pending, h.decodes('w')]).toEqual(['held', 0, 0]);
  const v = h.acquire('prop/w', prop('w'), 'scene:prop', 'visible');
  h.decoded('w');
  expect((await v).ok).toBe(true);
  expect([h.fetches('w'), h.decodes('w')]).toEqual([1, 1]);
});

test('registry: a failed fetch fails every waiter and ends the record', async () => {
  const h = holding();
  const p = seen(h.acquire('prop/x', prop('x'), 'preload:k', 'preload'));
  expect(h.fetches('x')).toBe(1);
  const v = seen(h.acquire('prop/x', prop('x'), 'scene:x', 'visible'));
  const w = seen(h.warm('prop/x', prop('x')));
  h.fetchFails('x');
  await flush();
  for (const r of [p, v, w]) {
    expect(r.value).toMatchObject({ ok: false, error: { kind: 'fetch' } });
  }
  expect(h.registry.state(asId('prop/x'))).toBe('none');
  expect(h.registry.stats()).toEqual(ZERO);
  expect(h.decodes('x')).toBe(0);
  // No mark: a later ask fetches again.
  void h.acquire('prop/x', prop('x'), 'preload:k', 'preload');
  expect(h.fetches('x')).toBe(2);
});

test('registry: a failed decode ends the record and a background ask never fetches the file again', async () => {
  const h = holding();
  const p = seen(h.acquire('prop/x', prop('x'), 'preload:k', 'preload'));
  expect(h.fetches('x')).toBe(1);
  h.land('x');
  await flush();
  h.decodeFails('x');
  await flush();
  expect(p.value).toMatchObject({ ok: false, error: { kind: 'decode' } });
  expect([h.registry.state(asId('prop/x')), h.dropped('x'), h.registry.stats().bytes]).toEqual(['none', 1, 0]);
  // Marked undecodable: a background ask is refused at once, with no fetch.
  const again = seen(h.acquire('prop/x', prop('x'), 'preload:k', 'preload'));
  const warm = seen(h.warm('prop/x', prop('x')));
  await flush();
  expect(h.fetches('x')).toBe(1);
  expect(again.value).toMatchObject({ ok: false, error: { kind: 'decode' } });
  expect(warm.value).toMatchObject({ ok: false, error: { kind: 'decode' } });
  // A visible ask tries the file again, and its success lifts the mark.
  const v = h.acquire('prop/x', prop('x'), 'scene:x', 'visible');
  expect(h.fetches('x')).toBe(2);
  h.land('x');
  await flush();
  h.decoded('x');
  expect((await v).ok).toBe(true);
  expect(h.registry.state(asId('prop/x'))).toBe('live');
  h.registry.release(asId('prop/x'), 'scene:x');
  void h.acquire('prop/x', prop('x'), 'preload:k', 'preload');
  expect(h.fetches('x')).toBe(3);
});

test('registry: a failed decode with a warm holder ends the record and drops the held file', async () => {
  const h = holding();
  void h.warm('prop/x', prop('x'));
  const p = seen(h.acquire('prop/x', prop('x'), 'preload:k', 'preload'));
  expect(h.fetches('x')).toBe(1);
  h.land('x');
  await flush();
  h.decodeFails('x');
  await flush();
  expect(p.value).toMatchObject({ ok: false, error: { kind: 'decode' } });
  // Ended whatever its holders: never back to held.
  expect(h.registry.state(asId('prop/x'))).toBe('none');
  expect(h.dropped('x')).toBe(1);
  expect(h.registry.warmStats()).toEqual({ warm: 0, warmBytes: 0 });
  expect(h.registry.stats().bytes).toBe(0);
  const later = seen(h.warm('prop/x', prop('x')));
  await flush();
  expect(h.fetches('x')).toBe(1);
  expect(later.value).toMatchObject({ ok: false, error: { kind: 'decode' } });
});

test('registry: a held file decoded off its manifest size is refused', async () => {
  const h = holding();
  const p = seen(h.acquire('prop/lie', prop('lie'), 'preload:k', 'preload'));
  expect(h.fetches('lie')).toBe(1);
  h.land('lie');
  await flush();
  // The manifest says 512×512, the file decodes 1080×2048: the caps counted the wrong bytes.
  h.decoded('lie', { w: 1080, h: 2048 });
  await flush();
  expect(p.value).toEqual({ ok: false, error: { kind: 'decode', id: 'prop/lie', detail: 'decoded 1080x2048, manifest 512x512' } });
  expect([h.released('lie'), h.dropped('lie')]).toEqual([1, 1]);
  expect(h.registry.stats()).toEqual(ZERO);
});

test('registry: a held file of another size is counted as it is and reported once', async () => {
  const h = holding();
  void h.warm('prop/w', prop('w'));
  expect(h.fetches('w')).toBe(1);
  h.land('w', 300);
  await flush();
  expect(h.registry.stats()).toMatchObject({ bytes: 300, keptMismatch: 0 });
  const v = h.acquire('prop/w', prop('w'), 'scene:a', 'visible');
  h.decoded('w');
  expect((await v).ok).toBe(true);
  expect(h.registry.stats()).toMatchObject({ live: 1, keptBytes: 300, keptMismatch: 1 });
  // Shed to the warm holder and decoded again: the same record, reported once.
  h.registry.release(asId('prop/w'), 'scene:a');
  expect(h.registry.state(asId('prop/w'))).toBe('held');
  const again = h.acquire('prop/w', prop('w'), 'scene:b', 'visible');
  h.decoded('w');
  expect((await again).ok).toBe(true);
  expect(h.registry.stats().keptMismatch).toBe(1);
});

test('registry: a decode aborted by a shed that fails late leaves the file held', async () => {
  const h = holding();
  void h.warm('prop/w', prop('w'), W);
  expect(h.fetches('w')).toBe(1);
  h.land('w');
  await flush();
  void h.acquire('prop/w', prop('w'), P, 'preload');
  h.registry.release(asId('prop/w'), P);
  // The aborted decode fails late: it ends nothing and marks nothing.
  h.decodeFails('w');
  await flush();
  expect(h.registry.state(asId('prop/w'))).toBe('held');
  expect(h.dropped('w')).toBe(0);
  void h.acquire('prop/w', prop('w'), P, 'preload');
  expect([h.fetches('w'), h.decodes('w')]).toEqual([1, 2]);
});

test('registry: an undecodable half file leaves the full file free after demote', async () => {
  // The mark is the file's URL: the demoted record's full file is another URL.
  const h = holding('half');
  const entry = halved('a', prop('a'));
  const p = seen(h.acquire('prop/a', entry, 'preload:k', 'preload'));
  expect(h.fetches('a-half')).toBe(1);
  h.land('a-half');
  await flush();
  h.decodeFails('a-half');
  await flush();
  expect(p.value).toMatchObject({ ok: false, error: { kind: 'decode' } });
  h.registry.demote();
  void h.acquire('prop/a', entry, 'preload:k', 'preload');
  expect(h.fetches()).toBe(2);
  expect(h.fetchUrls()).toEqual(['/assets/a-half.avif', '/assets/a.avif']);
  expect(h.registry.state(asId('prop/a'))).toBe('pending');
});

test('registry: a warm join of a live record is never refused, on a load-only registry too', async () => {
  // Review M2 (lane SH5b rider R2): the join path comes before the warm refusal of a registry with no `hold`.
  const h = harness();
  const x = h.acquire('prop/x', prop('x'), 'preload:k', 'preload');
  h.succeedAll();
  expect((await x).ok).toBe(true);
  const joined = await h.registry.acquire(asId('prop/x'), 'preload:warm:prop/x', { entry: prop('x'), priority: 'warm' });
  expect(joined).toEqual({ ok: true, value: null });
  expect(h.registry.state(asId('prop/x'))).toBe('live');
  // Both holders stay: the warm one keeps the record (shed to its file) once the decoding one leaves.
  h.registry.release(asId('prop/x'), 'preload:k');
  expect(h.registry.state(asId('prop/x'))).toBe('held');
  h.registry.release(asId('prop/x'), 'preload:warm:prop/x');
  expect(h.registry.state(asId('prop/x'))).toBe('none');
  // A new warm record is refused at once: a load-only registry has no file to hold.
  const fresh = await h.registry.acquire(asId('prop/y'), 'preload:warm:prop/y', { entry: prop('y'), priority: 'warm' });
  expect(fresh).toMatchObject({ ok: false, error: { kind: 'decode' } });
  expect(h.calls.map((c) => c.url)).toEqual(['/assets/x.avif']);
});

test('registry: the real loader holds a file at its fetched size', async () => {
  // loader.ts's hold form over a fake FetchAsset: no bitmap is made until a decode, so it runs here as in the WebView.
  const hold = createImageLoader({ fetchAsset: async () => ({ ok: true, value: new Blob([new Uint8Array(1234)]) }), upload: () => null });
  const got = await hold({ url: '/assets/x.avif', bytes: 999 }, noAbort());
  if (!got.ok) {
    throw new Error(`invariant: the fake fetch succeeds, got ${got.error.kind}`);
  }
  // The caps count the fetched Blob, never the manifest's bytes.
  expect(got.value.bytes).toBe(1234);
  // A dropped file has no Blob left: its decode settles aborted before any bitmap is asked for.
  got.value.drop();
  const geometry: TextureGeometry = { canvas: { w: 512, h: 512 }, orig: { x: 0, y: 0, w: 512, h: 512 }, trim: null, resolution: 1 };
  expect(await got.value.decode(noAbort(), geometry)).toEqual({ ok: false, error: { kind: 'aborted' } });
  // Through the registry, a warm record counts that size too.
  const registry = createAssetRegistry({ hold, variant: 'avif', tier: 'full' });
  const warm = seen(registry.acquire(asId('prop/x'), 'preload:warm:prop/x', { entry: prop('x'), priority: 'warm' }));
  await flush();
  expect(warm.value).toEqual({ ok: true, value: null });
  expect(registry.warmStats()).toEqual({ warm: 1, warmBytes: 1234 });
});

test("registry: the real loader's upgrade swaps the full file into the same texture at its stored box, and refuses a file of another size", async () => {
  // Pixi's own ImageSource and Texture over createImageBitmap stand-ins, sized by the Blob's length (lane SH5b, §1.3).
  type Bitmap = { width: number; height: number; closed: boolean; close(): void };
  const sized = new Map<number, { w: number; h: number }>();
  const bitmaps: Bitmap[] = [];
  vi.stubGlobal('createImageBitmap', (b: Blob): Promise<Bitmap> => {
    const s = sized.get(b.size);
    if (s === undefined) {
      return Promise.reject(new Error(`no bitmap for a ${b.size} B file`));
    }
    const bm: Bitmap = {
      width: s.w,
      height: s.h,
      closed: false,
      close() {
        bm.closed = true;
      },
    };
    bitmaps.push(bm);
    return Promise.resolve(bm);
  });
  try {
    const arms = [
      { label: 'untrimmed', entry: halved('u', image('u', 512, 512)) },
      // The ally's shape: a stored box (256 × 512) on a larger canvas (768 × 1536).
      { label: 'trimmed', entry: halved('t', image('t', 256, 512, { canvasW: 768, canvasH: 1536, x: 256, y: 1024 })) },
    ];
    let size = 10;
    const blob = (w: number, h: number): Blob => {
      size += 1;
      sized.set(size, { w, h });
      return new Blob([new Uint8Array(size)]);
    };
    for (const { label, entry } of arms) {
      const half = entry.half;
      if (half === undefined) {
        throw new Error('invariant: the fixture has a half');
      }
      const files = new Map([
        [half.avif.url, blob(half.w, half.h)],
        [entry.avif.url, blob(entry.w, entry.h)],
        ['/assets/wrong.avif', blob(entry.w + 2, entry.h)],
      ]);
      const hold = createImageLoader({
        fetchAsset: (url) => {
          const b = files.get(url);
          return Promise.resolve(b === undefined ? { ok: false, error: { kind: 'http', status: 404 } } : { ok: true, value: b });
        },
        upload: () => 1,
      });
      const held = ok(await hold(half.avif, noAbort()));
      const d = ok(await held.decode(noAbort(), textureGeometry(entry, 'half')));
      expect(typeof d.upgrade, `${label}: the real loader's decoded texture upgrades`).toBe('function');
      if (d.upgrade === undefined) {
        return;
      }
      const upgrade = d.upgrade.bind(d);
      const texture = d.texture;
      const source = texture.source;
      const shape = () => ({
        size: [source.width, source.height],
        frame: [texture.frame.x, texture.frame.y, texture.frame.width, texture.frame.height],
        orig: [texture.orig.x, texture.orig.y, texture.orig.width, texture.orig.height],
        trim: texture.trim === undefined ? null : [texture.trim.x, texture.trim.y, texture.trim.width, texture.trim.height],
      });
      const before = shape();
      const halfBitmap = source.resource as unknown as Bitmap;
      expect([source.pixelWidth, source.pixelHeight]).toEqual([half.w, half.h]);
      const full = textureGeometry(entry, 'full');
      // A file of another size than the stored box: refused, nothing swapped, its bitmap closed.
      expect(await upgrade({ url: '/assets/wrong.avif', bytes: 1 }, full, noAbort())).toMatchObject({ ok: false, error: { kind: 'decode' } });
      expect(source.resource as unknown as Bitmap).toBe(halfBitmap);
      expect(bitmaps.at(-1)?.closed).toBe(true);
      // The full file: the same texture and source, resized in place to the stored box at resolution 1.
      expect(await upgrade(entry.avif, full, noAbort())).toEqual({ ok: true, value: undefined });
      const fullBitmap = bitmaps.at(-1);
      expect(d.texture).toBe(texture);
      expect(texture.source).toBe(source);
      expect(source.resource as unknown as Bitmap).toBe(fullBitmap);
      expect(shape(), `${label}: the source keeps its stored box, the texture its frame, orig and trim`).toEqual(before);
      expect([source.pixelWidth, source.pixelHeight]).toEqual([entry.w, entry.h]);
      expect(source.pixelWidth * source.pixelHeight * 4, `${label}: the GPU allocation is the counted full decode`).toBe(entry.decodedBytes);
      expect(source.resolution).toBe(1);
      expect([halfBitmap.closed, fullBitmap?.closed]).toEqual([true, true]);
      const fullSize = files.get(entry.avif.url)?.size;
      expect([held.bytes, d.keptBytes, d.w, d.h]).toEqual([fullSize, fullSize, entry.w, entry.h]);
    }
    expect(arms[1]?.entry.decodedBytes).toBe(524_288);
  } finally {
    vi.unstubAllGlobals();
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Transient reservations (CH D14 / D15 and §5.4, shots §5.5 step 1, QO16; lane SH6 D3): a transition target's bytes
// held outside the records, inside the 16 MiB band above STEADY and under HARD with the records; a reservation over
// HARD evicts every preload-priority holder at once (warm included) and checks once more. Visible loads and visible
// upgrades count the reservations; preloads are admitted on records only.

test('registry: a transient reservation admits against HARD and its band', async () => {
  // The band: 9.0 MiB, then the 7.0 MiB left of it, fill it exactly; one byte more is refused, evicting nothing.
  const h = harness();
  const pre = h.acquire('bg/p', bg('p'), 'preload:k', 'preload');
  h.succeedAll();
  expect((await pre).ok).toBe(true);
  const a = ok(h.registry.reserve('flat:dissolve', 9_437_184));
  const b = ok(h.registry.reserve('flat:patch', 7_340_032));
  expect(TRANSIENT_CAP_BYTES).toBe(HARD_CAP_BYTES - STEADY_CAP_BYTES);
  expect(TRANSIENT_CAP_BYTES).toBe(16_777_216);
  expect(h.registry.reserveStats()).toEqual({ reservations: 2, reservedBytes: TRANSIENT_CAP_BYTES });
  expect(h.registry.reserve('flat:patch', 1)).toEqual({
    ok: false,
    error: { kind: 'over-cap', needBytes: 1, liveBytes: TRANSIENT_CAP_BYTES, capBytes: TRANSIENT_CAP_BYTES },
  });
  expect(h.registry.state(asId('bg/p'))).toBe('live');
  // A reservation is no record: the records' bytes, the live count and the visible refusals ignore it.
  expect(h.registry.stats()).toMatchObject({ live: 1, bytes: BG + F, overCap: 0 });
  h.registry.unreserve(a);
  h.registry.unreserve(b);
  expect(h.registry.reserveStats()).toEqual({ reservations: 0, reservedBytes: 0 });
  // HARD: five visible plates (44,237,300) take 5,000,000 more; 2,000,000 more passes 48 MiB with nothing to evict.
  const k = harness();
  const five = ['v1', 'v2', 'v3', 'v4', 'v5'].map((n) => k.acquire(`bg/${n}`, bg(n), `scene:${n}`, 'visible'));
  k.succeedAll();
  for (const r of await Promise.all(five)) {
    expect(r.ok).toBe(true);
  }
  const c = ok(k.registry.reserve('flat:dissolve', 5_000_000));
  expect(k.registry.reserve('flat:patch', 2_000_000)).toEqual({
    ok: false,
    error: { kind: 'over-cap', needBytes: 2_000_000, liveBytes: 49_237_300, capBytes: HARD_CAP_BYTES },
  });
  expect(k.registry.reserveStats()).toEqual({ reservations: 1, reservedBytes: 5_000_000 });
  k.registry.unreserve(c);
  ok(k.registry.reserve('flat:patch', 2_000_000));
  expect(k.registry.reserveStats()).toEqual({ reservations: 1, reservedBytes: 2_000_000 });
  expect(k.registry.stats()).toMatchObject({ live: 5, bytes: 44_237_300, overCap: 0 });
});

test('registry: a reservation over HARD evicts preload holders first', async () => {
  // 09d:22-24's records: a visible 16.562 MiB and a visible 12.703 MiB, a preload-only 11.262 MiB and two warm-held
  // files, 44,495,640 B; a 9.0 MiB reservation passes HARD on them (53,932,824). Every preload-priority holder goes at
  // once, the warm ones included although the preload alone would make room (D3); the visible records stay.
  const sized = (name: string, bytes: number): ImageEntry => ({ ...bg(name), avif: { url: `/assets/${name}.avif`, bytes: bytes - BG } });
  const h = holding();
  const pre = h.acquire('bg/p', sized('p', 11_809_063), 'preload:k', 'preload');
  void h.warm('bg/w1', sized('w1', BG + 1_000_000));
  void h.warm('bg/w2', sized('w2', BG + 1_000_000));
  const vs = [h.acquire('bg/v1', sized('v1', 17_366_516), 'scene:v1', 'visible'), h.acquire('bg/v2', sized('v2', 13_320_061), 'scene:v2', 'visible')];
  await h.settleAll();
  for (const r of await Promise.all([pre, ...vs])) {
    expect(r.ok).toBe(true);
  }
  expect(h.registry.stats().bytes).toBe(44_495_640);
  expect(['bg/p', 'bg/w1', 'bg/w2'].map((id) => h.registry.state(asId(id)))).toEqual(['live', 'held', 'held']);
  ok(h.registry.reserve('flat:dissolve', 9_437_184));
  expect([h.released('p'), h.dropped('w1'), h.dropped('w2')]).toEqual([1, 1, 1]);
  expect(['bg/p', 'bg/w1', 'bg/w2', 'bg/v1', 'bg/v2'].map((id) => h.registry.state(asId(id)))).toEqual(['none', 'none', 'none', 'live', 'live']);
  expect([h.released('v1'), h.released('v2')]).toEqual([0, 0]);
  expect(h.registry.reserveStats()).toEqual({ reservations: 1, reservedBytes: 9_437_184 });
  expect(h.registry.stats()).toMatchObject({ live: 2, bytes: 30_686_577, overCap: 0 });
});

test('registry: a refused reservation falls back', async () => {
  // Still over HARD after the eviction: refused, nothing reserved, no visible refusal counted (its fallback runs). The
  // eviction happened all the same (one at-once eviction, then one check), and the visible records stay.
  const h = harness();
  const pre = h.acquire('bg/p', bg('p'), 'preload:k', 'preload');
  const four = ['v1', 'v2', 'v3', 'v4'].map((n) => h.acquire(`bg/${n}`, bg(n), `scene:${n}`, 'visible'));
  h.succeedAll();
  for (const r of await Promise.all([pre, ...four])) {
    expect(r.ok).toBe(true);
  }
  expect(h.registry.reserve('flat:dissolve', 16_000_000)).toEqual({
    ok: false,
    error: { kind: 'over-cap', needBytes: 16_000_000, liveBytes: 35_389_840, capBytes: HARD_CAP_BYTES },
  });
  expect(h.registry.reserveStats()).toEqual({ reservations: 0, reservedBytes: 0 });
  expect(releasedOf(h.released, 'p')).toBe(1);
  expect(h.registry.stats()).toMatchObject({ live: 4, bytes: 35_389_840, overCap: 0 });
});

test('registry: a visible load counts live reservations against the hard cap', async () => {
  // Four visible plates (35,389,840) and a 9.0 MiB reservation: a fifth plate (8,847,460) fits the records alone, not
  // the records and the reservation (53,674,484 > HARD), so it is refused until the reservation ends.
  const h = harness();
  const four = ['v1', 'v2', 'v3', 'v4'].map((n) => h.acquire(`bg/${n}`, bg(n), `scene:${n}`, 'visible'));
  h.succeedAll();
  for (const r of await Promise.all(four)) {
    expect(r.ok).toBe(true);
  }
  const r = ok(h.registry.reserve('flat:dissolve', 9_437_184));
  expect(await h.acquire('bg/v5', bg('v5'), 'scene:v5', 'visible')).toEqual({
    ok: false,
    error: { kind: 'over-cap', id: asId('bg/v5'), needBytes: BG + F, liveBytes: 44_827_024, capBytes: HARD_CAP_BYTES },
  });
  expect(h.callsOf('/assets/v5.avif')).toHaveLength(0);
  expect(h.registry.stats().overCap).toBe(1);
  h.registry.unreserve(r);
  const fifth = h.acquire('bg/v5', bg('v5'), 'scene:v5', 'visible');
  h.succeedAll();
  expect((await fifth).ok).toBe(true);
  expect(h.registry.stats()).toMatchObject({ live: 5, bytes: 44_237_300 });
});

test('registry: a preload is admitted on records only while a reservation is live', async () => {
  // Two visible plates (17,694,920) and a 16,000,000 B reservation are past STEADY together (33,694,920); a preload
  // plate fits STEADY on the records (26,542,380), so it is admitted: a transient never refuses a preload (CH:650).
  const h = harness();
  const two = ['v1', 'v2'].map((n) => h.acquire(`bg/${n}`, bg(n), `scene:${n}`, 'visible'));
  h.succeedAll();
  for (const r of await Promise.all(two)) {
    expect(r.ok).toBe(true);
  }
  ok(h.registry.reserve('flat:dissolve', 16_000_000));
  const pre = h.acquire('bg/p', bg('p'), 'preload:k', 'preload');
  h.succeedAll();
  expect((await pre).ok).toBe(true);
  expect(h.registry.stats()).toMatchObject({ live: 3, bytes: 26_542_380, overCap: 0 });
  expect(h.registry.reserveStats()).toEqual({ reservations: 1, reservedBytes: 16_000_000 });
});

test('registry: an upgrade of a visible record counts live reservations', async () => {
  // A visible preview beside three visible plates (28,754,260): its full file (8,847,460) fits HARD on the records, not
  // with a 13,000,000 B reservation (50,601,720), so the upgrade is refused (no try) until the reservation ends.
  const h = harness();
  const three = ['b', 'c', 'd'].map((n) => h.acquire(`bg/${n}`, bg(n), `scene:${n}`, 'visible'));
  const p = h.preview('bg/a', halved('a', bg('a')), 'scene:bg');
  h.succeedAll();
  for (const r of await Promise.all([...three, p])) {
    expect(r.ok).toBe(true);
  }
  const r = ok(h.registry.reserve('flat:dissolve', 13_000_000));
  expect(await h.registry.upgrade(asId('bg/a'))).toEqual({
    ok: false,
    error: { kind: 'over-cap', id: asId('bg/a'), needBytes: BG + F, liveBytes: 41_754_260, capBytes: HARD_CAP_BYTES },
  });
  expect(h.upgrades).toEqual([]);
  h.registry.unreserve(r);
  const up = h.registry.upgrade(asId('bg/a'));
  expect(h.upgrades).toHaveLength(1);
  h.upgrades[0]?.settle({ ok: true, value: undefined });
  expect(await up).toEqual({ ok: true, value: true });
  // A preview with no visible holder answers to STEADY on its records only, as a preload does: 19,906,800 + 8,847,460
  // fits it, although the records and a 16,000,000 B reservation are past it.
  const k = harness();
  const two = ['b', 'c'].map((n) => k.acquire(`bg/${n}`, bg(n), `scene:${n}`, 'visible'));
  const q = k.preview('bg/a', halved('a', bg('a')), 'preload:win:bg/a', 'preload');
  k.succeedAll();
  for (const x of await Promise.all([...two, q])) {
    expect(x.ok).toBe(true);
  }
  ok(k.registry.reserve('flat:dissolve', 16_000_000));
  const steady = k.registry.upgrade(asId('bg/a'));
  expect(k.upgrades).toHaveLength(1);
  k.upgrades[0]?.settle({ ok: true, value: undefined });
  expect(await steady).toEqual({ ok: true, value: true });
});

test('registry: unreserve is idempotent', () => {
  const h = harness();
  const a = ok(h.registry.reserve('flat:dissolve', 1_000));
  const b = ok(h.registry.reserve('flat:patch', 2_000));
  h.registry.unreserve(a);
  h.registry.unreserve(a);
  expect(h.registry.reserveStats()).toEqual({ reservations: 1, reservedBytes: 2_000 });
  h.registry.unreserve(b);
  h.registry.unreserve(b);
  expect(h.registry.reserveStats()).toEqual({ reservations: 0, reservedBytes: 0 });
  // The next reservation is a new id: an old one's late unreserve leaves it alone.
  const c = ok(h.registry.reserve('flat:dissolve', 3_000));
  expect(c).not.toBe(a);
  h.registry.unreserve(a);
  expect(h.registry.reserveStats()).toEqual({ reservations: 1, reservedBytes: 3_000 });
});

// ---------------------------------------------------------------------------------------------------------------
// Generated records (labels on the art, lane GM6d1): a record drawn from a spec, with no file to fetch and none to
// keep. Its bytes are the decoded canvas (w x h x 4), admitted under the same caps as an image record.

/** One drawn label texture: what it was drawn from, the generations it was redrawn for, and its release count. */
type Drawn = { readonly spec: LabelSpec; readonly res: number; readonly texture: Tex; readonly revives: number[]; released: number };

/** A registry whose only generated records come from `draw`; `load` never resolves (no image record is made). */
function labelRegistry(draw?: (spec: LabelSpec, res: number, signal: AbortSignal) => Promise<Result<Decoded<Tex>, LoadError>>, tier: SizeTier = 'full') {
  const drawn: Drawn[] = [];
  const generate = draw ?? ((spec, res) => {
    const d: Drawn = { spec, res, texture: { url: `gen:${spec.style}:${spec.w}x${spec.h}:${spec.text}` }, revives: [], released: 0 };
    drawn.push(d);
    const decoded: Decoded<Tex> = {
      texture: d.texture,
      w: spec.w,
      h: spec.h,
      keptBytes: 0,
      gen: 1,
      open: () => false,
      // As the label loader: the texture is redrawn in place from the spec, so it is the same texture object. The
      // redraw lands when its promise does, so the record is stale between the revive's call and its settle.
      revive: (to) => {
        d.revives.push(to);
        return Promise.resolve().then(() => {
          decoded.gen = to;
          return { ok: true, value: undefined };
        });
      },
      release: () => {
        d.released += 1;
      },
    };
    return Promise.resolve({ ok: true, value: decoded });
  });
  const registry = createAssetRegistry<Tex>({ load: () => Promise.resolve({ ok: false, error: { kind: 'decode', detail: 'no fixture' } }), variant: 'avif', tier, generate });
  return { registry, drawn };
}

const genId = (s: string): GeneratedId => s as GeneratedId; // test fixture ids: the brand is earned by the label model
const BRASS: LabelSpec = { text: 'CODE', style: 'brass', w: 240, h: 96 };
const BRASS_ID = genId('gen/label/brass/240x96@1/CODE');
/** A label of the largest side the registry admits: 2048 x 2048 x 4 = 16,777,216 B; two of them beside a 92,160 B label fit HARD. */
const HUGE: LabelSpec = { text: 'X', style: 'ink', w: 2048, h: 2048 };
const HUGE_BYTES = 2048 * 2048 * 4;

test('registry: a generated record counts its bytes under the caps', async () => {
  const { registry, drawn } = labelRegistry();
  const a = ok(await registry.acquireGenerated(BRASS_ID, 'scene:label:#1', { spec: BRASS, priority: 'visible' }));
  // The caps count the decoded canvas, and the record is drawn at the tier's resolution (full: 1).
  expect(registry.stats()).toEqual({ live: 1, bytes: 92_160, pending: 0, overCap: 0, keptBytes: 0, keptMismatch: 0, openBitmaps: 0, stale: 0, reviveFailed: 0 });
  expect(registry.generated()).toEqual({ live: 1, bytes: 92_160 });
  expect([drawn.length, drawn[0]?.res, drawn[0]?.spec]).toEqual([1, 1, BRASS]);
  // The id names its content: a second holder joins the record - the same handle, no second draw, no second byte.
  const b = ok(await registry.acquireGenerated(BRASS_ID, 'scene:label:#2', { spec: BRASS, priority: 'visible' }));
  expect(b).toBe(a);
  expect(drawn.length).toBe(1);
  expect(registry.stats().bytes).toBe(92_160);
  // Admission under the caps: beside the brass label, two of the largest label fit HARD (92,160 + 2 x 16,777,216 =
  // 33,646,592 of 50,331,648); a third is refused and counts nothing.
  for (const n of [1, 2]) {
    ok(await registry.acquireGenerated(genId(`gen/label/ink/2048x2048@1/X${n}`), `scene:label:#${n + 2}`, { spec: { ...HUGE, text: `X${n}` }, priority: 'visible' }));
  }
  expect(registry.stats()).toMatchObject({ live: 3, bytes: 2 * HUGE_BYTES + 92_160, overCap: 0 });
  const refused = await registry.acquireGenerated(genId('gen/label/ink/2048x2048@1/X3'), 'scene:label:#5', { spec: { ...HUGE, text: 'X3' }, priority: 'visible' });
  expect(refused).toEqual({
    ok: false,
    error: { kind: 'over-cap', id: genId('gen/label/ink/2048x2048@1/X3'), needBytes: HUGE_BYTES, liveBytes: 2 * HUGE_BYTES + 92_160, capBytes: HARD_CAP_BYTES },
  });
  expect(drawn.length).toBe(3);
  expect(registry.stats()).toMatchObject({ live: 3, bytes: 2 * HUGE_BYTES + 92_160, overCap: 1 });
  expect(registry.generated()).toEqual({ live: 3, bytes: 2 * HUGE_BYTES + 92_160 });
});

test('registry: a generated record revives by redrawing', async () => {
  const { registry, drawn } = labelRegistry();
  const a = ok(await registry.acquireGenerated(BRASS_ID, 'scene:label:#1', { spec: BRASS, priority: 'visible' }));
  expect(registry.stats().stale).toBe(0);
  const pass = registry.revive(2, noAbort());
  // Brought to the later generation, the record is stale until its own revive redraws it.
  expect(registry.stats().stale).toBe(1);
  expect([await pass.visible, await pass.all]).toEqual(['done', 'done']);
  expect(drawn[0]?.revives).toEqual([2]);
  // In place: the same texture and the same handle, never a second record and never a second release.
  expect(registry.current(BRASS_ID)).toBe(a);
  expect(a.texture).toBe(drawn[0]?.texture);
  expect(registry.stats()).toEqual({ live: 1, bytes: 92_160, pending: 0, overCap: 0, keptBytes: 0, keptMismatch: 0, openBitmaps: 0, stale: 0, reviveFailed: 0 });
  // A second revive to the same generation has nothing to redraw.
  const again = registry.revive(2, noAbort());
  expect([await again.visible, await again.all]).toEqual(['done', 'done']);
  expect(drawn[0]?.revives).toEqual([2]);
  expect(drawn[0]?.released).toBe(0);
});

test("registry: a generated record's release ends it with its holder", async () => {
  const { registry, drawn } = labelRegistry();
  const a = ok(await registry.acquireGenerated(BRASS_ID, 'scene:label:#1', { spec: BRASS, priority: 'visible' }));
  ok(await registry.acquireGenerated(BRASS_ID, 'scene:label:#2', { spec: BRASS, priority: 'visible' }));
  // One holder leaving keeps the record: the other label view draws the same texture.
  registry.release(BRASS_ID, 'scene:label:#1');
  registry.release(BRASS_ID, 'scene:label:#1');
  expect([registry.stats().live, registry.current(BRASS_ID)]).toEqual([1, a]);
  expect(drawn[0]?.released).toBe(0);
  // The label model's own holder family ends it: the texture is released once and the handle is never current again.
  registry.releaseHolder('scene:label:');
  expect(registry.stats()).toEqual({ live: 0, bytes: 0, pending: 0, overCap: 0, keptBytes: 0, keptMismatch: 0, openBitmaps: 0, stale: 0, reviveFailed: 0 });
  expect(registry.generated()).toEqual({ live: 0, bytes: 0 });
  expect([drawn[0]?.released, registry.current(BRASS_ID)]).toEqual([1, null]);
  // A later acquire of the ended id draws a new record.
  const next = ok(await registry.acquireGenerated(BRASS_ID, 'scene:label:#3', { spec: BRASS, priority: 'visible' }));
  expect(drawn.length).toBe(2);
  expect(next).not.toBe(a);
});

test('registry: a generated record keeps no file bytes', async () => {
  const { registry } = labelRegistry();
  ok(await registry.acquireGenerated(genId('gen/label/ink/200x80@1/A'), 'scene:label:#1', { spec: { text: 'A', style: 'ink', w: 200, h: 80 }, priority: 'visible' }));
  // `bytes - keptBytes` is what the controller reports as texture bytes (MEMORY-PLAN M2): a generated record has no
  // file to keep, so every byte it counts is a texture byte.
  const s = registry.stats();
  expect([s.bytes, s.keptBytes, s.bytes - s.keptBytes]).toEqual([64_000, 0, 64_000]);
  expect(registry.generated()).toEqual({ live: 1, bytes: 64_000 });
  expect(registry.warmStats()).toEqual({ warm: 0, warmBytes: 0 });
  // The half tier draws at 0.5: the record's own bytes stay the canvas's (the caps count the same figure).
  const half = labelRegistry(undefined, 'half');
  ok(await half.registry.acquireGenerated(genId('gen/label/ink/200x80@0.5/A'), 'scene:label:#1', { spec: { text: 'A', style: 'ink', w: 200, h: 80 }, priority: 'visible' }));
  expect([half.drawn[0]?.res, half.registry.stats().bytes, half.registry.stats().keptBytes]).toEqual([0.5, 64_000, 0]);
});
