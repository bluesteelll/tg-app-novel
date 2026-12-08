// The asset ids a decoded catalog defines, through the `srcs` side channel (lane R1c; RULINGS 268, 269). R1's shape
// keeps every image namespace's record placeholder-typed: a `src` entry is carried by `AssetCatalog.srcs`, keyed by
// asset id (`cg/<id>`, `char/<char>/<expr>`, `prop/<id>`, `cover/<id>`), so its id is not a key of its record and an
// `Object.hasOwn` on that record calls real art undefined. Every tool-side reader asks here instead. Tool-only: nothing
// under `client/src/**` imports this module, so the entry closure cannot move (S-R1c-a). Pure, no node:*.
import type { AssetCatalog } from '../../src/story/catalog.ts';

/** Whether the catalog defines `id` as a `src` entry (its own PNG, `assets/src/<id>.png`). */
export function isSrcId(c: AssetCatalog, id: string): boolean {
  const srcs = c.srcs;
  return srcs !== undefined && Object.hasOwn(srcs, id);
}

/** A prop: a placeholder of `catalog.prop`, or a `src` still (a loop prop keeps its key whichever form it takes). */
export function hasProp(c: AssetCatalog, id: string): boolean {
  return Object.hasOwn(c.prop, id) || isSrcId(c, `prop/${id}`);
}

/** A cg: a placeholder of `catalog.cg`, or a `src` one. */
export function hasCg(c: AssetCatalog, id: string): boolean {
  return Object.hasOwn(c.cg, id) || isSrcId(c, `cg/${id}`);
}

/** A story cover: a placeholder of `catalog.cover`, or a `src` one. */
export function hasCover(c: AssetCatalog, name: string): boolean {
  return Object.hasOwn(c.cover, name) || isSrcId(c, `cover/${name}`);
}

/**
 * A character: the decoder writes its key for every decoded character whatever its expressions are (an all-`src`
 * character decodes to an empty `exprs` record), so the record alone answers and no `srcs` arm is needed here.
 */
export function hasChar(c: AssetCatalog, char: string): boolean {
  return Object.hasOwn(c.chars, char);
}

/** Whether `expr` of `char` is real art: a `src` entry, which `chars.<char>.exprs` does not hold. */
export function isSrcExpr(c: AssetCatalog, char: string, expr: string): boolean {
  return isSrcId(c, `char/${char}/${expr}`);
}
