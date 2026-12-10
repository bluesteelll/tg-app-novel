<script lang="ts">
  import type { Glyph, ItemId } from '../world/types.ts';
  import { GLYPH_PATHS, GLYPH_VIEWBOX } from './glyphs.ts';
  import atlas from './item-art/item-atlas.webp?no-inline';

  // These five items are introduced in free chapters. Images for other items stay on the chapter asset path.
  const FRAMES = new Map<string, number>([
    ['medal_sun', 0],
    ['medal_moon', 1],
    ['medal_star', 2],
    ['brass_key', 3],
    ['fuse', 4],
  ]);

  let { item, glyph, size }: { item: ItemId; glyph: Glyph; size: number } = $props();
  const frame = $derived(FRAMES.get(item));
  let loaded = $state(false);
</script>

<span class="item-art" style:inline-size={size + 'px'} style:block-size={size + 'px'}>
  <svg class="glyph" class:covered={loaded && frame !== undefined} viewBox={GLYPH_VIEWBOX} aria-hidden="true"><path d={GLYPH_PATHS[glyph]} /></svg>
  {#if frame !== undefined}
    <img src={atlas} alt="" loading="lazy" decoding="async" class:ready={loaded} style:left={-(frame * 100) + '%'}
      onload={() => (loaded = true)} onerror={() => (loaded = false)} />
  {/if}
</span>

<style>
  .item-art {
    position: relative;
    display: inline-block;
    flex: none;
    overflow: hidden;
  }

  .glyph {
    display: block;
    width: 100%;
    height: 100%;
    fill: currentColor;
    fill-rule: evenodd;
  }

  .covered {
    visibility: hidden;
  }

  img {
    position: absolute;
    top: 0;
    width: 500%;
    max-width: none;
    height: 100%;
    visibility: hidden;
    pointer-events: none;
  }

  .ready {
    visibility: visible;
  }
</style>
