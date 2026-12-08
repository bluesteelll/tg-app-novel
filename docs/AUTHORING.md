# Authoring guide

> How to write chapters, puzzle worlds, stories and story meta for tg-app-novel, and get
> `npm --prefix client run story` green.

This guide is the writers' contract. The tag reference is [STAGING-DSL.md](STAGING-DSL.md): this guide links to it
for every tag and lint rule and never adds a rule of its own. Where it restates a rule, it names the DSL section.
Facts here describe the tree at `e5ce724` unless a section names a later commit. Since L15 integration (L15a
`e94c786`, L15b `fbcfd38`) the app plays the chapters: run it in a browser as in
[the local-dev runbook](runbooks/local-dev.md). The story gate's seeded playthroughs stay the fast way to check a story
([Reading the story gate's output](#reading-the-story-gates-output)).

Examples use English placeholder text. Real chapters are written in Russian (the ink text *is* the Russian text).
Every snippet the guide calls valid passes the story gate: it is part of one small story whose files are listed in
full under [Complete example](#complete-example), or it is a change to that story the text describes. Every snippet
the guide calls invalid is such a change, shown with the exact findings the gate prints for it.

## Before you start

### What you edit and what you do not

| You edit | You do not edit |
|---|---|
| `story/chapters.json`, `story/stories.json`, `story/meta.json` | `assets/catalog.json` (an asset you need is an asset request in your narrative report) |
| `story/<ch>/*.ink`, `story/<ch>/world.json`, `story/common/globals.ink`, `story/shots.json` | anything under `client/`, `server/`, `docs/` |
| `story/cast.json`, `story/locales/**`, `story/retired-ids.txt`, `story/lint-allow.json` | the generated `client/src/story-gen/` and `server/content/` (the gate rewrites them) |

### Running the story gate

Install the client packages once, then run the gate from the repository root:

```powershell
npm --prefix client ci
npm --prefix client run story
```

Three flags rewrite or tighten the run ([story.ts:9](../client/scripts/story.ts#L9)):

```powershell
npm --prefix client run story -- --fix-ids        # write a fresh ID into every line that lacks one
npm --prefix client run story -- --sync-locales   # add an empty en entry for every new ID
npm --prefix client run story -- --strict         # every warning (W) becomes an error (E)
```

The gate prints every finding, never only the first, and exits 1 while any error remains
([story.ts:795-800](../client/scripts/story.ts#L795)). It writes its outputs only on a run with no error
([story.ts:728-729](../client/scripts/story.ts#L728)).

## Part 1: chapters and ink

### Chapters and `story/chapters.json`

A chapter is one compiled ink story. `story/chapters.json` lists every chapter in play order
([STAGING-DSL §9](STAGING-DSL.md#9-chapters-and-stories)):

```json
[
  { "id": "ch1", "entry": "ch1/main.ink", "paid": false, "next": "ch2" },
  { "id": "ch2", "entry": "ch2/main.ink", "paid": true, "productId": "chapter:ch2", "next": null }
]
```

The decoder ([catalog.ts:452](../client/src/story/catalog.ts#L452)) and the gate enforce, all as `catalog/chapters`:
- `id` is `ch<N>` (`ch1`, `ch2`, `ch10`) and unique; `entry` is exactly `<id>/main.ink`;
- a paid chapter has a `productId`, a free chapter has none, and no two chapters share one;
- `next` names a later chapter of the list, or is `null` ([story.ts:570-573](../client/scripts/story.ts#L570)).

**Free and paid.** A free chapter compiles into the public app bundle. A paid chapter compiles only into
`server/content/`, which the server hands out after an entitlement check (CLAUDE.md principle 0). Two rules keep a
paid chapter's text out of the bundle:
- write a paid chapter's text only in its own directory, never in a free chapter's file;
- a free chapter may never `INCLUDE` a file of a paid chapter: that text would compile into the public JSON. The
  gate stops it with `ink/include` (below, and [STAGING-DSL §9](STAGING-DSL.md#9-chapters-and-stories) "Isolation").

There is no paywall tag. The story never mentions prices or purchase; the game shows the paywall when the next
chapter is paid and not owned (the paywall: L14b overlay-menus, shown by the game since L15a).

### The entry file and the ink subset

Each chapter has one entry file, `story/<ch>/main.ink`. Its top level holds only `INCLUDE`s, chapter-local `VAR` /
`CONST` declarations and one divert to the first knot, and its first line is `INCLUDE ../common/globals.ink`
(`ink/entry`, [STAGING-DSL §9](STAGING-DSL.md#9-chapters-and-stories)). The example's paid chapter:

```ink
INCLUDE ../common/globals.ink
-> archive

=== archive ===
# scene: archive
# bgm: mystery
The archive smells of old paper. #id:ch2.archive.p4pr
{ g_trust_ally > 0:
    ally: I knew I could count on you. #id:ch2.archive.c0nt
- else:
    ally: Let us see what your word is worth. #id:ch2.archive.w0rd
}
* [Tell her the truth #id:ch2.archive.t3ll]
    -> archive_truth
* [Keep quiet #id:ch2.archive.q01t]
    -> archive_silence

=== archive_truth ===
ally: Thank you for telling me. #id:ch2.truth.th4k
-> END

=== archive_silence ===
ally: Then we are done here. #id:ch2.silence.d0ne
-> END
```

The project uses a subset of ink. The full table, with the reason for each ban, is
[STAGING-DSL §10](STAGING-DSL.md#10-the-ink-subset). The bans a writer meets first:
- no inline logic in a line (`{var}`, `{a|b}`): write whole alternative lines, each with its own ID (`text/inline-logic`);
- no glue `<>` (`text/glue`); no text and a divert on one line (`text/divert-on-line`);
- no tunnels, threads, `LIST`, `EXTERNAL`, knot parameters or variable diverts (`ink/forbidden`);
- `-> DONE` only directly after a `puzzle` / `explore` tag line ([the yield block](#the-yield-block)); a chapter ends
  at `-> END`;
- never divert into a stitch or labelled gather of another knot: enter every knot at its top
  (`graph/entry-below-top`).

Shared variables live in `story/common/globals.ink`. Every `VAR` there is a `g_`-prefixed scalar, and the prefix is
forbidden anywhere else (`vars/global-prefix`). Declaring `VAR g_seen_box = false` in `ch1/main.ink` prints:

```text
E story/ch1/main.ink:3 vars/global-prefix 'g_seen_box': the g_ prefix belongs to common/globals.ink only (§9)
```

At a chapter's end the runtime carries every `g_` value into the next chapter of the story
([STAGING-DSL §9](STAGING-DSL.md#9-chapters-and-stories) "Globals = the carry set").

### Line IDs and `--fix-ids`

Every text line and every choice with text carries exactly one line ID: `#id:<chapter>.<knot>.<suffix>`, for example
`#id:ch2.archive.p4pr` ([STAGING-DSL §4](STAGING-DSL.md#4-line-ids-localization-and-position--principle-8), regex
[tags.ts:59](../client/src/story/tags.ts#L59)). The ID is the line's identity for translation, saves and
statistics:
- the chapter part is the chapter whose files hold the line (`id/chapter-prefix`);
- the knot part is only a hint, assigned once: moving the line to another knot keeps its ID;
- the suffix is 4 characters of `0-9a-z`, assigned once;
- IDs are unique across every chapter of every story (`id/duplicate`), and a deleted line's ID is never reused
  ([Removing a line](#removing-a-line-retired-ids)).

A choice's ID goes **inside** the brackets: `* [Keep quiet #id:ch2.archive.q01t]`
([STAGING-DSL §3](STAGING-DSL.md#3-where-tags-go)).

A line without an ID fails the gate. Adding `Dust hangs in the light.` under the archive's first line prints:

```text
E story/ch2/main.ink:8 id/missing a text line needs an id tag (§4)
```

`--fix-ids` writes a fresh ID into every line the lint reports as `id/missing`, then lints
([story.ts:243-296](../client/scripts/story.ts#L243)). It never touches an existing ID. On that line it reports
`fix-ids: 1 ids added in 1 files` and leaves `Dust hangs in the light. #id:ch2.archive.<new suffix>`, followed by
`loc/missing-en` until the en table has the entry ([Locale tables](#locale-tables-ru-and-en)).

Two limits to know:
- **Move a misplaced ID first.** `--fix-ids` does not move an ID you wrote in the wrong place; it adds a second one.
  `* [Keep quiet] #id:ch2.archive.q01t` (the ID after `]`) fails with `id/missing`, `tag/after-choice-bracket` and
  `loc/orphan-en`. Run `--fix-ids` on it and the line becomes
  `* [Keep quiet #id:ch2.archive.<new>] #id:ch2.archive.q01t`, and the gate prints `tag/after-choice-bracket` (the
  old ID), `loc/missing-en` (the new one) and `loc/orphan-en` (the old one's entry). Move the ID inside the brackets
  by hand, then run the tool.
- **A file no chapter includes is not checked.** A `.ink` file that no chapter's entry file reaches through
  `INCLUDE` is not compiled, and a duplicate ID inside it is not reported. A copy of `#id:ch2.archive.p4pr` in an
  unincluded `story/ch1/spare.ink` passes with `0 errors`. Included by `ch1/main.ink`, the same file prints
  `id/duplicate`, `id/chapter-prefix`, `graph/unreachable-knot` and `loc/missing-en`. Delete scratch files, or include
  them.

`--fix-ids` also writes IDs into world texts that lack one ([The world file](#the-world-file)). A text lacks one
when it has no `id` key at all, `{ "ru": "…" }` ([fix.ts:210](../client/scripts/story/fix.ts#L210)); an empty
`"id": ""` is `id/format`, and `--fix-ids` leaves it alone (`fix-ids: 0 ids added in 0 files`): delete the key, or
write the text's old ID back if it had one. The tool cannot know an old ID: a text that lost its ID gets it back by hand
([The world file](#the-world-file), "A world text that lost its ID"). A
world file the tool adds an ID to comes back as two-space JSON, one value per line
([fix.ts:220-222](../client/scripts/story/fix.ts#L220)): the example's 65-line `ch1/world.json` becomes 260 lines,
so expect a large diff. The IDs it treats
as taken are every ID-shaped string of the ink files, the world files, the en tables and `retired-ids.txt`
([story.ts:248-260](../client/scripts/story.ts#L248)); `story/meta.json` is not read (see
[Choices are statistics](#choices-are-statistics)).

### Speakers and `story/cast.json`

A dialogue line starts with a speaker prefix: the speaker ID, a colon, one space, the text. A line without a prefix
is narration ([STAGING-DSL §5](STAGING-DSL.md#5-speakers)):

```ink
=== study_voice ===
voice: Is anyone there? #id:ch1.study.v01c
# explore: house
-> DONE
```

Every speaker is a key of `story/cast.json`, which maps it to its sprite character or to `null`:

```json
{
  "ally": { "char": "ally" },
  "stranger": { "char": "stranger" },
  "voice": { "char": null }
}
```

The prefix does not change the sprite (use a `show` tag), a choice never has a prefix (`speaker/in-choice`), and the
name plate comes from the locale table `names`, never from the prefix. `keeper:` is a character in
`assets/catalog.json` but not a speaker in `cast.json`, so `keeper: Is anyone there?` prints:

```text
E story/ch1/main.ink:32 speaker/unknown speaker 'keeper' is not in story/cast.json (§5)
```

A new speaker needs a `cast.json` entry and its name in both `story/locales/ru/story.json` and
`story/locales/en/story.json` (`loc/missing-name`). Its `char`, if not `null`, must be a character of the asset
catalog (`catalog/assets`).

### Staging tags

Tags stage the scene: `scene`, `bg`, `show`, `hide`, `cg`, `bgm`, `sfx`, `wait`, the shot kinds `face`, `cam`,
`think`, `anim`, `fx` (DSL v3: a face change, a camera framing, a thought line, a character's one-shot motion, a
screen effect; all five parsed and checked today; on today's sprite stage a `face` crossfades the character's
expression, and on a shot chapter a timed `face` in a batch with no `scene` that keeps the shot on stage (no `bg`, or a `t=cut` onto it) is a patch over the old drawing, and in a `bg t=crossfade` onto the shot on stage (a take) it is the layer crossfade; in every other batch the faces change with the stage, at once, so the `face`'s `ms` is not used: STAGING-DSL §6 `face`), plus the two yield tags `puzzle` and `explore`.
Changed by RULINGS 365, 367, 374 (as of `172e47e`; docs lane `docs-errata-21`, group A): `cam` is drawn since SH6 (`b0ef547`), and so is the exact dissolve of a
`bg: <shot> t=crossfade` between two shots of a shot chapter; `think` is SH7's and `anim` and `fx` are SH8's, so those three
are still parsed and checked only. A `cam: push` ignores reduced motion until SH7 (OPEN-QUESTIONS Q71). A worked example of the
SH6 tags is [STAGING-DSL §14.5](STAGING-DSL.md#145-worked-example-the-lamp-knot-of-ch4-sh6): the lamp knot of
`story/ch4/main.ink` takes a wide shot, a close shot with a `cam: push to=keeper`, an insert plate, and a crossfade back to the
close shot (the exact dissolve), with a `face: keeper smile` that changes with it. Its art is paid content of ch4, served only after an entitlement check.
Changed by RULINGS 381, 392 (as of `ec3500a`; docs lane `docs-errata-22a`, group A): `think` is drawn since SH7: a thought line keeps the speaker's mouth still
(`client/src/scene/motion/animator.ts:17`, `:98`) and cues no listener (`client/src/scene/executor.ts:2020-2032`;
`client/src/app/game.ts:626-637` passes `think`); `anim` and `fx` stay SH8's, so those two are still parsed and checked
only; the push honours reduced motion: a camera move lands at its end (`executor.ts:198-202`, used `:1229`).
The parser's list is `TAG_KINDS` ([tags.ts:29](../client/src/story/tags.ts#L29)); the syntax, options,
defaults and conflicts of each are in [STAGING-DSL §6](STAGING-DSL.md#6-tags) and
[§7](STAGING-DSL.md#7-batches-and-execution-order). The habits that keep a chapter green and cheap:
- put scene-setting tags on their own lines at the top of a knot, as `archive` does above
  ([STAGING-DSL §3](STAGING-DSL.md#3-where-tags-go));
- tags are literal and lowercase: `# BG: Cafe` is `tag/syntax`, a `{` inside a tag is `tag/dynamic`;
- only the line ID goes inside choice brackets (`tag/in-choice`), and nothing but a divert follows `]`
  (`choice/text-after`, `tag/after-choice-bracket`);
- reuse backgrounds, and open a knot that brings new art with a `scene` tag line: the build checks each knot's
  working set against the memory budget (`budget/knot-set`, [STAGING-DSL §8](STAGING-DSL.md#8-assets-and-preloading)).
  `npm --prefix client run build` enforces it, not `story`.

### Characters only in shots, never in a CG

As of SH11's tree (`1a13581`), a character in a shot chapter is a member of a shot's **cast**, declared in the shot list
`story/shots.json` ([STAGING-DSL §14.1](STAGING-DSL.md#141-the-shot-list-storyshotsjson)); the sprite tags are gone from
such a chapter: a sprite tag has no place in it — a `show:` or a `hide:` in a chapter that shows a shot with a
cast is `shot/sprite-in-shot-chapter` (E)
([lint.ts:260](../client/scripts/story/shots/lint.ts#L260)). A chapter whose every shot is cast-less stays a legacy
chapter and may keep its sprites ([STAGING-DSL §14.1](STAGING-DSL.md#141-the-shot-list-storyshotsjson), "Legacy and shot
chapters").

The tags that change a character read the cast, not the sprite list:

| Tag | What it needs | Code |
|---|---|---|
| `# face: <char> <expr>` | `<char>` is a cast member of a shot that may be in effect after the batch's cut, and its `view` is `face` | `shot/char-absent` (E), `shot/back-view` (E) ([lint.ts:180](../client/scripts/story/shots/lint.ts#L180), `:185`, `:187`) |
| `# anim: <char> <motion>` | the same member; `hop` and `bounce` need one with `figure: true` | `shot/char-absent` (E), `shot/motion-unsupported` (E) |
| `# cam: push to=<char>` | the same member | `shot/char-absent` (E), `shot/back-view` (E) |

A CG is the other thing, and it has no cast: a `cg:` is a full-screen overlay plate, rig-less, for objects only — a
puzzle close-up, a letter, a photo ([STAGING-DSL §6](STAGING-DSL.md#cg): "a full-screen illustration above the
characters"; [shots §2.3](plans/shots/02-shot-model.md#23-rooms-and-zoom-views)). Its asset is one image of the `cg`
namespace ([STAGING-DSL §8](STAGING-DSL.md#8-assets-and-preloading)), and no tag names a character on it.

**A drawn moment with characters is a shot, never a CG** ([shots §2.3](plans/shots/02-shot-model.md#23-rooms-and-zoom-views),
rev. 2 m8): the romance "CG" of a classic VN is a `bg:` to a shot with `frame: two` or `close` and a cast, so its faces
blink and breathe. That one is an authoring rule, not a lint — the build cannot see what a CG depicts. A character baked
into a CG plate is static: no expression, no talk, and no `face:` can reach it, because a `face:` names a cast member
and a CG has none. Stage the moment as a shot and let the cast carry the faces.

A room is a shot too, and it may carry a cast: `lighthouse`, ch3's room shot, draws the keeper, and the `face:` tags of
that knot change his expression in the room ([story/shots.json](../story/shots.json);
[story/ch3/main.ink](../story/ch3/main.ink)).

### Front planes in rooms

A room is a shot with `frame: room` ([STAGING-DSL §14.1](STAGING-DSL.md#141-the-shot-list-storyshotsjson)), drawn from a
1080 × 2048 plate ([The safe frame and target sizes](#the-safe-frame-and-target-sizes)). The lint `shot/room-frame` (E)
refuses a world room whose bg the shot list declares with another frame
([lint.ts:234](../client/scripts/story/shots/lint.ts#L234)).

A room shot may carry planes ([shots §2.3](plans/shots/02-shot-model.md#23-rooms-and-zoom-views)): a `front: true` plane
draws in the shot's front root above the props — a chair back, a window frame — and every other plane draws in the shot
root below the props. A front plane that covers a hotspot rect of that room is a warning, `shot/plane-over-hotspot` (W)
([lint.ts:238](../client/scripts/story/shots/lint.ts#L238)): the tap still works, because the hotspot buttons are DOM
children of the stage box, drawn over the canvas.

A plane is not an ink tag. It comes from the shot's source art — the layers of its `shot.json` — and a cast member's
`figure: true` is cut out as a plane only so that `anim: hop | bounce` can move it
([STAGING-DSL §14.1](STAGING-DSL.md#141-the-shot-list-storyshotsjson)). A room that needs a plane is therefore an asset
request, like a missing background.

On today's tree the check has nothing to iterate: the shot pass computes no planes and hands the lint an empty map
([story.ts:1065](../client/scripts/story.ts#L1065); the lint's own note, "none on this tree: no shot has sources yet",
[lint.ts:53](../client/scripts/story/shots/lint.ts#L53)). No committed shot lists a `figure: true` member, so no room
shot carries a plane yet.

### The entry step and its levers

What a session waits for before its first line is one row of the build's budget gate: `entry step images <ch>`
(`budget/entry-step`, E; `npm --prefix client run build` enforces it, not `story` —
[STAGING-DSL §14.3](STAGING-DSL.md#143-shot-lint-codes), [§8](STAGING-DSL.md#8-assets-and-preloading)). The row counts:

- the largest entry alternative of any step or room — one per possible top image: a CG, or a shot's plate, sheet and
  face files in effect with the room's props and, in a legacy chapter, the sprites; talk files are motion and are never
  awaited — at the half-tier AVIF bytes;
- plus the chapter files the first line awaits: story, meta, manifest, the public world and the en table, brotli
  ([chapters.ts:210](../client/src/story/chapters.ts#L210)).

The limit is 279,000 B, derived from the 6 s time-to-first-line budget: `(6,000 - 4,059 - 231 - 61 - 150 - 100) ms ×
200 B/ms = 279,800 B`, floored to 1,000 B; the row prints that derivation
([budget.ts:1488](../client/scripts/budget.ts#L1488), `:1508`).

A failing row prints its two levers ([budget.ts:1500](../client/scripts/budget.ts#L1500)):

```text
levers: shot.json q for that step's shots (both tiers); the chapter's own files
```

- **`q`** is the AVIF quality of a shot's own files, declared in its `shot.json` (default 50, floor 40)
  ([extract.ts:32](../client/scripts/assets/extract.ts#L32), `:40`, `:41`). It is the art half of the row: it lowers that
  shot's files at both tiers and the picture's quality with them, so it travels as an asset request, not as an ink
  change.
- **The chapter's own files** are the story, meta, manifest, world and en bytes. They grow with the text — the en table
  holds every line's source and its translation — and with the chapter's shots, which the manifest lists, so shorter
  lines and fewer texts are the writer's half of the row.

No lever removes a face state, a close-up or a framing (shots §5.11): when the row fails, the staging stays as it is and
the bytes come down.

### Pacing on a phone

The game is read in portrait on a phone. Two warnings of
[STAGING-DSL §11](STAGING-DSL.md#11-what-the-story-lint-enforces) set the limits:
- `text/long`: a line over 160 graphemes, about four phone lines, prints `text/long 161 graphemes (over 160)`. Split it
  into two lines, each with its own ID;
- `choice/too-many`: a choice block of more than 4 options prints
  `choice/too-many more than 4 choices in one block (portrait UI)`.

Both are warnings, so `story` stays green, but `--strict` (release builds) turns them into errors. The gate has no
rule for Russian typography (quotes, dashes, `ё`).

### Locale tables (ru and en)

Russian is the ink text; English lives in one table per chapter, `story/locales/en/<ch>.json`
([STAGING-DSL §4](STAGING-DSL.md#4-line-ids-localization-and-position--principle-8)). Each entry keys a line ID to the
Russian source it was translated from and the English text, without the speaker prefix:

```json
{
  "ch2.archive.p4pr": { "ru": "The archive smells of old paper.", "en": "The archive smells of old paper." },
  "ch2.archive.t3ll": { "ru": "Tell her the truth", "en": "Tell her the truth" }
}
```

In the example the source is an English placeholder, so `ru` and `en` read the same; in a real chapter `ru` holds the
Russian line. The real tables are [story/locales/en/ch1.json](../story/locales/en/ch1.json) beside
[story/ch1/main.ink](../story/ch1/main.ink).

The workflow for a new line:
1. Write the line with its ID (or run `--fix-ids`). The gate prints `loc/missing-en … (run --sync-locales)`.
2. Run `--sync-locales`. It appends `{ "ru": "<current source>", "en": "" }` for each new ID and reports
   one line per chapter, here `sync-locales: ch1 +0 entries` and `sync-locales: ch2 +1 entries`; the gate now prints
   `loc/empty-en`. The tool rewrites the table as two-space
   JSON ([fix.ts:278](../client/scripts/story/fix.ts#L278)).
3. Fill in `en`.

The checks ([locales.ts:175-201](../client/scripts/story/locales.ts#L175)):

| Code | Sev | When | Fix |
|---|---|---|---|
| `loc/missing-en` | E | an ID has no entry | `--sync-locales`, then fill `en` |
| `loc/empty-en` | E | `en` is blank | write the translation |
| `loc/stale-en` | W | the entry's `ru` differs from the current ink text | update `en`, then copy the new text into `ru` |
| `loc/orphan-en` | E | an entry whose ID no line uses | retire the ID ([Removing a line](#removing-a-line-retired-ids)) |
| `loc/missing-name` | E | a speaker, chapter or story without its name, title or teaser in ru or en | add it to both `story.json` tables |

Editing `The archive smells of old paper.` to `The archive smells of dust and old paper.` keeps the ID and prints a
warning, not an error:

```text
W story/locales/en/ch2.json:2 loc/stale-en 'ch2.archive.p4pr': the entry's ru "The archive smells of old paper." is not the source "The archive smells of dust and old paper." (update en, then copy the new ru)
```

Names, chapter titles, story titles and teasers live in `story/locales/ru/story.json` and
`story/locales/en/story.json`, sections `names`, `chapters`, `stories`, `teasers`; every key is required in both
languages. These four sections are public by design: the public chapter catalog carries them, paid chapters' titles
included.

### Assets and `assets/catalog.json`

A tag names an asset by its catalog name, never by a file: `# bg: hall`, `# show: ally neutral at=left`,
`# bgm: calm`. The namespaces are `bg`, `char/<char>/<expr>`, `cg`, `bgm`, `sfx`, plus `prop` (named only by world
data) and `cover` (named only by `stories.json`) ([STAGING-DSL §8](STAGING-DSL.md#8-assets-and-preloading),
[catalog.ts:388](../client/src/story/catalog.ts#L388)). A name the catalog lacks fails:

```text
E story/ch2/main.ink:7 tag/unknown-asset 'bg: garden': bg 'garden' is not in assets/catalog.json
```

Writers do not edit [assets/catalog.json](../assets/catalog.json). A missing background, sprite, expression, sound,
prop or cover is an asset request in your narrative report.

### Character and prop canvases

Two rules for whoever delivers character and prop art (pass them on with an asset request; as merged, M1
`f1b707d`; [MEMORY-PLAN.md](MEMORY-PLAN.md) section 13):

- **The expressions of one character share one canvas, and every character and prop canvas has even sides.** The
  asset tool refuses anything else, so `npm --prefix client run assets` and `npm --prefix client run build` fail
  ([manifest.ts:273-297](../client/scripts/assets/manifest.ts#L273), `canvasProblems`, printed by
  [assets.ts:590-595](../client/scripts/assets.ts#L590)), with these message shapes:

  ```text
  assets: char/<char>/<expr>: canvas <w>×<h> has an odd side (char and prop canvases are even)
  assets: char/<char>: expressions on different canvases (char/<char>/<expr> <w>×<h>, char/<char>/<expr> <w>×<h>)
  ```

- **Deliver every character on the canonical 768 × 1536 canvas.** This is guidance, not a gate: the build fails
  only a character canvas larger than 768 × 1536 ([budget.ts:199-205](../client/scripts/budget.ts#L199)). A smaller
  canvas still costs the character on screen. The scene never draws a character larger than its file
  ([layout.ts:51-56](../client/src/scene/layout.ts#L51)), so on a large phone a character on a 1024-px-tall canvas
  stands at about 69 % of the height of one on the canonical canvas (MEMORY-PLAN 4.C, the character canvas rule).
  It would also get no half-resolution tier on low-end phones (Planned (M3c)).

Keep the transparent margin around the figure as it is: the asset tool cuts every character and prop file to its
visible pixels plus 2 px and stores where that box sat on the canvas, so the sprite still stands where the full canvas
puts it ([encode.ts:18](../client/scripts/assets/encode.ts#L18), `TRIM_MARGIN`; `encodeImage` :174;
[ARCHITECTURE.md](ARCHITECTURE.md#texture-memory-and-the-context-loss-revive)). Backgrounds, CGs and covers are never
cut.

### Removing a line: retired IDs

An ID is never reused, because saves, translations and statistics point at it
([STAGING-DSL §4](STAGING-DSL.md#4-line-ids-localization-and-position--principle-8)). To remove a line:
1. Delete the line from the ink. The gate prints
   `loc/orphan-en 'ch2.archive.p4pr' names no line of ch2: retire it (§4)`.
2. Append the ID to `story/retired-ids.txt`, one per line:

   ```text
   ch2.archive.p4pr
   ```

3. Delete its entry from `story/locales/en/<ch>.json`. The gate is green again.

An ID in `retired-ids.txt` that still appears in ink fails:

```text
E story/ch2/main.ink:7 id/retired 'ch2.archive.p4pr' is in story/retired-ids.txt: a retired ID is never reused (§4)
```

A line in `retired-ids.txt` that is not a line ID is `id/format` ([locales.ts:157](../client/scripts/story/locales.ts#L157)).
To keep saves working after a story update, prefer adding lines to deleting them, disable a choice with `{false}`
rather than delete it (but not the last way into an `-> END` knot: see `play/ending-not-reached` under
[Reading the story gate's output](#reading-the-story-gates-output)), and never rename a knot that shipped
([STAGING-DSL §9](STAGING-DSL.md#9-chapters-and-stories) "Saves and story edits").

### Reading the story gate's output

A green run of the [complete example](#complete-example) prints:

```text
story: ch1 free knots 5 lines 9 version f909db9e3c3cc824
story: ch2 paid knots 3 lines 7 version cdaeb1ee4149c609
world: ch1: 1 section, 2 rooms, 2 puzzles, softlock OK (14 states)
world: ch2: none
stories: manor (ch1 → ch2), endings 2
meta: manor endings 2, achievements 3; choices ch1 2/1, ch2 2/1
play: ch1: 200 runs, knots 5/5, endings 1/1 (seeds 1-200, defaults; ended 200, yielded 0, failed 0; pz_box 1,3; pz_desk 1)
play: ch2: 200 runs, knots 3/3, endings 2/2 (seeds 1-200, ch1 carries; ended 200, yielded 0, failed 0)
story: 0 errors, 0 warnings
```

The lines, in print order ([story.ts:771-799](../client/scripts/story.ts#L771)):

| Line | Says |
|---|---|
| `fix-ids:` / `sync-locales:` | what the two flags wrote (only with the flag) |
| `story: <ch> <tier> knots N lines N version <hex>` | the chapter compiled; `story: <ch> failed` when it did not |
| `world: <ch>: …` | the world: `none`, `not checked (world/schema)`, `not checked (catalog/assets)` (the asset catalog did not decode), or its sections, rooms, puzzles and the soft-lock verdict ([World lint codes](#world-lint-codes-and-soft-lock-counterexamples)) |
| `stories: <id> (<chain>), endings N` | one per story: its chapters in order and its declared endings |
| `meta: …` | per story its titled endings and achievements, then per chapter `<options>/<points>` ([Choices are statistics](#choices-are-statistics)); `meta: not checked (catalog/stories)` or `meta: invalid (catalog/meta)` instead |
| `play: <ch>: …` | the seeded playthroughs (below) |
| `E` / `W <file>:<line> <code> <message>` | one finding; line `0` means the whole file |
| `story: N errors, N warnings` | the total; exit 1 when N errors > 0 |

**Seeded playthroughs** ([STAGING-DSL §11](STAGING-DSL.md#11-what-the-story-lint-enforces) "Seeded playthroughs" and its `play/*`
rows). The gate plays each chapter 200 times (seeds 1-200), choosing at random, with a cap of 5,000 steps per run
([playthrough.ts:35-37](../client/scripts/story/playthrough.ts#L35)). In a chapter with a world, a run plays through
each yield with a random puzzle outcome or a random walk over the rooms. The `play:` line reads
`runs, knots visited/total, endings reached/total (seeds, start; ended, yielded, failed; pz_<puzzle> outcomes seen)`
([playthrough.ts:622-630](../client/scripts/story/playthrough.ts#L622)):
- the start is `defaults`, or `<previous chapter> carries` when the chapter continues from the one before it, or
  `defaults: <previous chapter> left no carry` when no run of the previous chapter carried values into this one, for
  example because every run ended in a declared ending
  ([playthrough.ts:624](../client/scripts/story/playthrough.ts#L624));
- `ended` counts the runs that reached an `-> END`, `yielded` the runs that stopped at a yield because the chapter has
  no world, and `failed` the runs that hit an error or the step cap
  ([playthrough.ts:4-5](../client/scripts/story/playthrough.ts#L4)). In a healthy chapter `ended` equals the run
  count, so `yielded 0` is normal: a chapter with a world plays through its yields, and a yield in a chapter without
  a world is already `puzzle/unknown` or `explore/unknown-section`, which keeps the chapter from being played
  ([The play gate](#reading-the-story-gates-output), below);
- `pz_<puzzle> 1,3` lists the outcome codes the runs saw (1 solved, 2 failed, 3 abandoned, [Projection variables](#projection-variables)).

Each run checks that tags parse, the line has an ID with an en entry and the speaker is in the cast. Two coverage
findings follow the runs ([playthrough.ts:594-602](../client/scripts/story/playthrough.ts#L594)):
- a knot no run entered is `play/knot-not-visited`, unless `story/lint-allow.json` lists it with a reason;
- a knot that writes `-> END` and in which no run ended is `play/ending-not-reached`. `story/lint-allow.json` cannot
  silence it.

An allowlist entry has this shape (in the example every knot is visited, so this entry changes nothing; it shows the
format):

```json
{ "play/knot-not-visited": { "ch1.study_voice": "entered only through the study's onEnter event" } }
```

Each key is `<chapter>.<knot>` of a listed chapter, and each reason a non-empty string; a malformed entry is itself a
`play/knot-not-visited` finding ([playthrough.ts:138-192](../client/scripts/story/playthrough.ts#L138)).

An ending knot that no run can reach keeps the gate red. Disabling the archive's only way into `archive_silence`,
`* {false} [Keep quiet #id:ch2.archive.q01t]`, prints:

```text
E story/ch2/main.ink:22 play/knot-not-visited knot 'archive_silence': no seeded run entered it (200 runs; story/lint-allow.json lists a knot with a reason)
E story/ch2/main.ink:22 play/ending-not-reached knot 'archive_silence' writes -> END, but no seeded run ended in it (200 runs)
```

An allowlist entry for `ch2.archive_silence` removes the first line only. Keep at least one live path into every
knot that writes `-> END`.

**The play gate.** A chapter is played only when it compiled and the earlier stages left no error in its files or its
world, and its predecessor was played ([story.ts:479-500](../client/scripts/story.ts#L479)). Otherwise its line reads
`play: <ch>: not played (<reason>)`, the reason being `not compiled`, `errors in its sources` or
`<previous chapter> was not played`. It is not a finding of its own: fix the errors above it and the chapter plays
again. A `play/…` finding therefore always means a problem only a run can see.

## Part 2: worlds (puzzles and exploration)

A chapter may have a world, `story/<ch>/world.json`: items, documents, puzzles and exploration sections (rooms with
hotspots). Ink hands control to the world with a yield tag and gets it back at the top of a knot. The format is
PUZZLES-PLAN "World data"; the decoder is [world/decode.ts](../client/src/world/decode.ts) and the lint is
[scripts/story/world.ts](../client/scripts/story/world.ts).

### The world file

The example's world (in full under [Complete example](#complete-example)) has one item, one document, two puzzles
and one section of two rooms. The top level has exactly five keys:

```text
{ "format": 1, "items": { … }, "docs": { … }, "puzzles": { … }, "sections": { … } }
```

Its `items` and `docs` (JSON snippets in this part are fragments of that file):

```json
"items": {
  "key": { "name": { "id": "ch1.key.n4me", "ru": "Brass key" },
           "desc": { "id": "ch1.key.d3sc", "ru": "A small key with a worn ring." }, "glyph": "key" }
},
"docs": {
  "note": { "title": { "id": "ch1.note.t1tl", "ru": "A folded note" },
            "body": [ { "id": "ch1.note.b0dy", "ru": "The desk opens with the year the house was built." } ] }
}
```

The decoder's rules ([decode.ts:1-5](../client/src/world/decode.ts#L1); the `world/schema`, `world/duplicate-id` and
`world/unknown-asset` rows of [STAGING-DSL §11](STAGING-DSL.md#11-what-the-story-lint-enforces), second table):
- `format` is `1`. Every key of the format is required, except `take.then` and `lock.onOpen` (default `[]`).
  Nullable keys are still written: `"sfx": null`, `"prop": null`, `"look": null`, `"lock": null`,
  `"puzzle": null`, `"closeup": null`, `"maxAttempts": null`, `"bgm": null`.
- An unknown key is an error, so a typo such as `onenter` is `world/schema`, not a silently empty trigger.
- Ids (items, docs, puzzles, sections, rooms, hotspots) match `[a-z][a-z0-9_]*`. Room ids are unique across the
  chapter's sections (`world/duplicate-id`); a hotspot id is unique within its room.
- An item's `glyph` is one of `sun`, `moon`, `star`, `key`, `letter`, `book`, `gear`, `coin`
  ([types.ts:33](../client/src/world/types.ts#L33)).
- Every player-facing text is `{ "id": "<line ID>", "ru": "<text>" }`. The ID's knot part is the id of the item,
  document, puzzle or section that owns the text, which is what `--fix-ids` writes
  ([fix.ts:225](../client/scripts/story/fix.ts#L225)). World texts get en entries like ink lines; `--sync-locales`
  covers them, and `id/*` and `loc/*` apply to them (STAGING-DSL §11, the line under the second table, and
  [§4](STAGING-DSL.md#4-line-ids-localization-and-position--principle-8)).
- Asset names come from the catalog: room `bg`, hotspot `prop`, puzzle `closeup` (a `cg`), section `bgm`, exit `sfx`
  (`world/unknown-asset`).

**Fix the world's own error first.** A world that does not decode is not checked further: the `world:` line reads
`not checked (world/schema)`, its yields add no edges to the knot graph and its texts count as no lines
([story.ts:304-330](../client/scripts/story.ts#L304)). Any of the decoder's four codes stops the decode
([world.ts:210-225](../client/scripts/story/world.ts#L210)):
- `world/schema`. A stray `"requires": ["key"]` on a puzzle prints
  `world/schema puzzles.box.requires: unknown key …`;
- `world/hint-count`, more than 3 hint tiers. A fourth hint on `box` prints
  `E story/ch1/world.json:16 world/hint-count puzzles.box.hints: 4 hints: at most 3 tiers (X18)`;
- `id/missing` or `id/format` on a world text. Removing the clock label's ID prints
  `E story/ch1/world.json:41 id/missing sections.house.rooms.hall.hotspots.2.label.id: missing: every world text carries a line ID (STAGING-DSL §4)`.

The last two print no `world/schema` finding, but the `world:` line still reads `not checked (world/schema)`. In the
example each one is followed by `graph/no-end`, two `graph/unreachable-knot` and a `loc/orphan-en … retire it` for
each of the world's en entries. Those findings vanish with the world's error. **Do not retire those IDs**: the lines
still exist.

**A world text that lost its ID: put the old ID back.** The text's entry is among those orphans, with the same `ru`.
For the clock label it is `'ch1.house.l6ck'`, the entry `{ "ru": "Clock", … }`. Write that ID back into the text by
hand. Do not run `--fix-ids` on it: the tool gives the text a fresh ID, and the gate then prints
`loc/missing-en 'ch1.house.<new>'` and `loc/orphan-en 'ch1.house.l6ck' … retire it`. The text would lose its en
translation, and its old ID would be retired for nothing. If you already ran the tool, replace `ch1.house.<new>` with
`ch1.house.l6ck` in the world file: the gate is green again. Use `--fix-ids` only for a text that never had an ID.

### Hotspot kinds

A room is `{ bg, title, onEnter, hotspots }`. A hotspot is `{ id, kind, rect, label, … }`; its kind decides the rest
([decode.ts:321-372](../client/src/world/decode.ts#L321)):

| Kind | Extra keys | On tap |
|---|---|---|
| `look` | `look` (a text), `then` | shows the text; runs `then` once |
| `take` | `gives` (`{ "item": … }` or `{ "doc": … }`), `prop`, optional `then` | once: into the inventory; the prop disappears; runs `then` once |
| `exit` | `to` (`{ "room": … }` or `{ "story": "<knot>" }`), `lock`, `sfx` | locked: the lock; open: move to the room, or leave the section into the knot |
| `object` | `lock`, `then`, `look`, `prop` | locked: the lock; open: runs `then` once |

Every kind also takes an optional `when` (Changed by RULINGS 328 (as of `f6487fc`; docs lane `docs-errata-19`, group A, fix round 1); as merged, GM5f `402d4d8`): a gating condition, the hotspot's presence. The hotspot is
shown, tapped, filled and used only while the condition holds; no `when`, or `when: null`, is always present
([data/flags.ts:26-27](../client/src/mechanics/data/flags.ts#L26)). See **Flags** under [Effects and the once
rule](#effects-and-the-once-rule).

The study's three hotspots: an exit, an object and a take (the hall's `clock` is the example's `look`):

```json
{ "id": "to_hall", "kind": "exit", "rect": [100, 1200, 250, 400],
  "label": { "id": "ch1.house.l3th", "ru": "Back to the hall" },
  "to": { "room": "hall" }, "lock": null, "sfx": null },
{ "id": "desk", "kind": "object", "rect": [450, 1100, 400, 300],
  "label": { "id": "ch1.house.l4dk", "ru": "Desk" }, "look": null, "prop": null,
  "lock": { "slots": [], "puzzle": "desk",
            "locked": { "id": "ch1.house.k2lk", "ru": "The drawer has a dial lock." }, "onFail": [] },
  "then": [ { "give": "key" } ] },
{ "id": "note", "kind": "take", "rect": [500, 500, 200, 200],
  "label": { "id": "ch1.house.l5nt", "ru": "A note" },
  "gives": { "doc": "note" }, "prop": "note" }
```

Exits between rooms come in pairs: a room→room exit needs an exit back (`world/one-way-exit`), and stays inside its
own section (`world/cross-section-exit`; both are rows of [STAGING-DSL §11](STAGING-DSL.md#11-what-the-story-lint-enforces), second
table). An exit `{ "story": "<knot>" }` is how the player **leaves** the section; every section needs one the player
can always reach (the soft-lock check, below).

**Zoom views** (Changed by RULINGS 286, 292, 296, 300, 304 (as of `48489b7`; docs lane `docs-errata-18`, group A); as
merged, GM4 `d695053` and GM4u `aac7a97`). A room with `"view": { "of": "<room id>" }` is a **view** of the room `of`,
its parent: a full-screen close-up the player enters through an ordinary exit of the parent. A view is a full room
otherwise (its own `bg`, `title`, `onEnter` and hotspots). The key is strict: exactly `of`, a room id; anything else is
`world/schema` at `<room>.view` ([data/view.ts:20-45](../client/src/mechanics/data/view.ts#L20)). The demo's first
view is ch1's `desk_view`: the study's exit `to_desk` enters it, and it has no exit back and no hotspot
([story/ch1/world.json:121-123](../story/ch1/world.json#L121), `:142`):

```json
{ "id": "to_desk", "kind": "exit", "rect": [450, 700, 400, 250],
  "label": { "id": "ch1.manor.l012", "ru": "Look over the desk" },
  "to": { "room": "desk_view" }, "lock": null, "sfx": null }
```

```json
"desk_view": { "bg": "room", "title": { "id": "ch1.manor.r004", "ru": "Writing desk" },
               "onEnter": [], "hotspots": [], "view": { "of": "study" } }
```

- **In and out.** Only the parent has an exit into a view (`world/view-entry`). A view's exits lead back to its parent
  or into its own child views; a story exit is allowed (`world/view-exits`). A view of a view is the deepest
  (`world/view-depth`), and a parent is a room of the view's own section (`world/view-section`). A section never
  starts in a view: a `start` naming one is `world/view-entry` at `sections.<section>.start` (RULINGS 296). The four
  codes are in [Module and type lint codes](#module-and-type-lint-codes).
- **No exit back needed.** An exit into a view, at any depth, needs no exit back: `world/one-way-exit` skips it
  ([world.ts:601-606](../client/scripts/story/world.ts#L601)). The player leaves a view with Telegram's Back button or
  the leave control in the room's bar; both run `leave-view`, one level up to the parent. A view of a view cannot have
  an exit back to its parent view (`world/view-entry`), so it leaves by `leave-view` only.
- **`leave-view` ignores locks.** A locked exit back from a view does not hold the player, so a view is never a trap.
- **Back walks the way the player came.** Back in a view leaves one level per press. After a zoom-out, Back from the
  parent walks the path the player took to the parent, never back into the view. A reload inside a view resumes there
  and offers Back.
- **Enter every view from its parent.** A view no exit enters builds with `world/unreachable` (W) only. If a story
  update removes a view's only entering exit, every save standing in that view **restarts its section** on load (the
  area-reset toast) and loses that section's progress (RULINGS 300).
- **A free view costs no states** (Changed by RULINGS 316, 317, 323, 326 (as of `f6487fc`; docs lane `docs-errata-19`,
  group A); as merged, GM5q `5142d5d`). The soft-lock gate counts a view together with its parent, as one **place**,
  when all of these hold ([search.ts:105-128](../client/src/mechanics/rules/search.ts#L105), `placesOf`):
  - its only way in is a parent's exit with no lock and no `when`;
  - its `onEnter` is empty;
  - it has no exit except into its own child views (an exit back to the parent, or a story exit, makes it a place of
    its own);
  - no gating condition (a `use` rule's, a recipe's or a hotspot's `when`) reads `visited` of it.

  A free view of a free view joins the same place. A view that is not free costs states as a room does (about x2.8-2.9
  at 2 per room). An exit back from a view is allowed, but it un-frees the view; Back and the leave control already
  lead out of every view. A free view still adds its hotspots' moves to the work bound ("World lint codes" below). In
  the story log ch1's `desk_view` is free: ch1 counts 406 places, 540 states without the quotient.
  Two engine conditions also hold today and need nothing from you: no mechanic takes a tap before core does (a `tap`
  hook), and the view module is registered (it offers `leave-view`).
- **Art.** A view's `bg` is a room background; in a shot chapter its shot has frame `room` (`shot/room-frame`,
  [STAGING-DSL §14.3](STAGING-DSL.md#143-shot-lint-codes)). The budget pairs a view with its parent: a view's
  neighbours are its parent first, then the rooms of its exits ([STAGING-DSL §8](STAGING-DSL.md#8-assets-and-preloading),
  `room-set`).

### Locks and slots

A lock sits on an `exit` or an `object`: `{ slots, puzzle, locked, onOpen?, onFail }` (PUZZLES-PLAN "Lock"):
- `slots` (each `{ "accepts": "<item>" }`) fill in any order, and each fill stays;
- when every slot is filled, the lock's `puzzle` (if any) opens; solved opens the lock, failed runs `onFail`;
- `locked` is the text the lock panel shows;
- `onOpen` runs once when the lock first opens, whatever opened it.

The example's front door is a one-slot lock without a puzzle:

```json
{ "id": "front_door", "kind": "exit", "rect": [420, 700, 300, 600],
  "label": { "id": "ch1.house.l2fd", "ru": "Front door" },
  "to": { "story": "house_out" }, "sfx": "door",
  "lock": { "slots": [ { "accepts": "key" } ], "puzzle": null,
            "locked": { "id": "ch1.house.k1lk", "ru": "Locked. The keyhole is small and brass." },
            "onFail": [] } }
```

The lint's lock rules ([world.ts:633-703](../client/scripts/story/world.ts#L633); their rows of
[STAGING-DSL §11](STAGING-DSL.md#11-what-the-story-lint-enforces), second table):
- a puzzle belongs to at most one lock (`world/puzzle-multi-lock`), and a lock's puzzle is never also yielded by a
  `puzzle` tag (`puzzle/in-section`);
- a lock's puzzle has no Give up (`world/giveup-in-section`);
- a lock's puzzle with `maxAttempts` needs a non-empty `onFail` (`world/fail-without-effect`; since GM5f a `set` counts,
  "Flags" below);
- an `order` puzzle's `pieces` are exactly the lock's slot items (`world/order-pieces`);
- an item obtained in one section is never required by a lock or puzzle of another (`world/cross-section-item`).

### Effects and the once rule

An effect is an object with exactly one key ([decode.ts:230-247](../client/src/world/decode.ts#L230); the
`world/cross-section-effect` and `world/unknown-ref` rows of STAGING-DSL §11, second table):
- `{ "give": "<item>" }`;
- `{ "unlock": "<room>.<hotspot>" }`: opens that hotspot's lock by force; only a hotspot of the same section
  (`world/cross-section-effect`);
- `{ "story": "<knot>" }`: runs that knot, an **event knot** ([Event knots](#event-knots)).
- `{ "set": "<flag>" }` (Changed by RULINGS 328 (as of `f6487fc`; docs lane `docs-errata-19`, group A, fix round 1); as merged, GM5f `402d4d8`): sets a declared flag ([data/flags.ts:115-120](../client/src/mechanics/data/flags.ts#L115)).
  It stands in a room's `onEnter`, a hotspot's `then` and a lock's `onOpen` or `onFail`, and only the declaring
  section's effects may set it (`world/flag-scope`). A `use` rule's `do` refuses it
  ([data/use.ts:52-53](../client/src/mechanics/data/use.ts#L52): `world/schema`, "not an effect with exactly one key
  of give, unlock, story"), and a recipe has no effect list. A trigger whose only effect is a `set` fires once, like
  any other. **Flags** below has the rules.

Effects live in triggers: a room's `onEnter`, the `then` of a `look`, `take` or `object` hotspot, and a lock's
`onOpen` and `onFail`. **Every trigger fires at most once** (PUZZLES-PLAN "Effects"). Re-entering the study does not
run `study_voice` again; tapping an opened desk does not give a second key. An item or document is given in one
section only (`world/cross-section-effect`).

**Recipes** (Changed by RULINGS 306, 307, 310, 312 (as of `48489b7`; docs lane `docs-errata-18`, group A); as merged,
GM5 `5190235`; no committed chapter has one yet). The optional top-level key `recipes` lists item combinations: the
player selects an item in the ribbon and taps another one onto it, in either order
([data/combine.ts:14-25](../client/src/mechanics/data/combine.ts#L14)):

```json
"recipes": [ { "a": "lens", "b": "frame", "gives": "spyglass",
                "say": { "id": "ch1.recipes.s1py", "ru": "The lens clicks into the frame." } } ]
```

- `keep` (default `[]`) lists the inputs that stay held, a tool; at most one of the two: a recipe always uses up an
  input (`world/schema` otherwise). `when` (default `null`) is a condition of the recipe's section; `say` (default
  `null`) is a toast on every run. The first recipe of the pair whose `when` holds runs; with none, both items shake
  and nothing changes.
- A recipe's inputs come from one section, and its product has no other giver: no take, trigger, `use` rule or other
  recipe, in any section, gives it, and no lock of another section accepts it (`world/recipe-scope`; [Module and type
  lint codes](#module-and-type-lint-codes)). The player may combine anywhere, in any section.
- A recipe's `say` needs its line ID by hand: `--fix-ids` skips it, because the text sits under no item, document,
  puzzle or section, and the gate reports `id/missing` at it.
- A recipe multiplies the states the soft-lock check explores ([World lint codes and soft-lock
  counterexamples](#world-lint-codes-and-soft-lock-counterexamples), the per-section budget).

**Flags** (Changed by RULINGS 327-329, 331, 333, 334 (as of `f6487fc`; docs lane `docs-errata-19`, group A); as merged,
GM5f `402d4d8`; no committed chapter declares one yet). A flag is a named fact that a trigger sets and nothing clears
but its section's reset. Declare it with its section at the world's top, set it with a `set` effect in any trigger,
and gate a hotspot on it with `when` ([data/flags.ts:18-30](../client/src/mechanics/data/flags.ts#L18)):

```json
"flags": { "lamp_lit": { "section": "house" } }
```

```json
{ "id": "switch", "kind": "object", "rect": [100, 400, 200, 200], "label": { "id": "ch1.house.l020", "ru": "Switch" },
  "look": null, "prop": null, "lock": null, "then": [ { "set": "lamp_lit" } ] }
```

```json
{ "id": "oil", "kind": "take", "rect": [500, 900, 200, 200], "label": { "id": "ch1.house.l021", "ru": "Oil can" },
  "gives": { "item": "oil" }, "prop": "oil", "when": { "flag": "lamp_lit" } }
```

- **One section per flag.** Only the effects of the declaring section set it, and only that section's gating
  conditions (a hotspot's `when`, a `uses.when`, a recipe's `when`) read it (`world/flag-scope`); a visual `is` rule
  or a clue may read any flag of the chapter. An undeclared flag anywhere is `world/flag-unknown-ref`
  ([Module and type lint codes](#module-and-type-lint-codes)). Ink reads it as `fl_<flag>` (Projection variables).
- **`when` is presence.** While its condition does not hold, the hotspot is not there: no tap, no insert, no `use`, no
  picture, no hit area, no way back through it. A `when` may read `held` or `not`, so a hotspot can disappear again:
  an open lock panel then closes, and Back stops walking through an exit that went away. The reveal button shows
  hotspots, so a hotspot that a flag brings in with no prop or picture state of its own gives the player no visible
  sign: give it a prop or an `is` state.
- **Cost.** A flag read only by pictures (an `is` rule or a decor) costs no states. A flag a gating condition reads
  can multiply the section's states: two such flags measured x1.95-3.12 states and x1.98-3.60 work at ch1's density.
- **A clue that ANDs a flag with another fact** (`{ "all": [ { "flag": "f" }, { "held": "x" } ] }`) can be refused by
  `world/clue-reachable` while no gating rule reads the flag, like a clue on `examined` or `visited`
  ([clues.ts:113-119](../client/scripts/story/mechanics/clues.ts#L113), `unseenClues`). A clue on the flag alone works.
- **A lock's `onFail` that only sets a flag** counts as an effect for `world/fail-without-effect`; the soft-lock check
  still judges whether the flag opens a way on.

**Changing flags in a shipped world** (old saves meet the new world at load):
- **Adding a `set`.** A trigger that had an effect in the old version left a record when it ran, so a save that ran
  it gets the flag at load, on an object's `then` too
  ([writer.ts:56-60](../client/src/mechanics/rules/writer.ts#L56), [reconcile.ts:59-60](../client/src/explore/reconcile.ts#L59);
  a trigger the load re-arms to give back a lost gift sets the flag when it runs again). A trigger that was empty in
  the old version left no record. On a take's `then`, a look's `then`, a room's `onEnter`, a lock's `onOpen` or a lock
  puzzle's `onFail`, a save that already passed that event still gets the flag at load. On an object's `then` it gets
  it at its next tap of the object (an `unlock` can open an object without its `then`, so there is no event to read);
  where old saves that cannot return must have the flag, put the `set` on a trigger with an event. Changed by RULINGS
  331 (as of `f6487fc`; docs lane `docs-errata-19`, group A, fix round 2). A `set` beside a `give`, `unlock`
  or `story` on a trigger the save passed while it was empty follows that trigger: it runs again at its next event, or
  the section restarts.
- **Moving or removing a setter** clears the flag where no current setter has run, and a save that already used what
  the flag gates then restarts its section. To move a setter, keep the old `set` beside the new one: a flag stays while
  any current setter has run.
- **Attaching a puzzle to a lock in an update** (a once-linear puzzle, or one moved from another lock) credits its old
  failures: a save that failed it gets the lock's `onFail` flags at load and resumes with that lock's puzzle already
  failed; an `onFail` `give`, `unlock` or `story` follows its record (the section restarts). For a fresh lock, give the
  lock a new puzzle id.

### The safe frame and target sizes

A room is drawn from a 1080×2048 source image ([cover.ts:14](../client/src/geom/cover.ts#L14)), so hotspot rects are
`[x, y, w, h]` in those source pixels, integers with x, y ≥ 0 and w, h > 0
([decode.ts:278-289](../client/src/world/decode.ts#L278)). The lint checks each rect
([world.ts:547-569](../client/scripts/story/world.ts#L547); the same rows of
[STAGING-DSL §11](STAGING-DSL.md#11-what-the-story-lint-enforces), second table):

| Code | Sev | Rule |
|---|---|---|
| `world/hotspot-frame` | E | the whole rect lies inside the safe frame x 80–1000, y 160–1760 ([cover.ts:17](../client/src/geom/cover.ts#L17)), the part visible on every phone shape |
| `world/hotspot-small` | W | each side is at least 150 source px, about a 44 CSS px tap target |
| `world/hotspot-overlap` | W | rects of one room do not overlap |
| `world/props-per-room` | E | at most 8 props in a room |

Moving the clock's rect from `[700, 250, 250, 250]` to `[700, 100, 250, 250]` prints:

```text
E story/ch1/world.json:40 world/hotspot-frame hall.clock [700, 100, 250, 250] leaves the safe frame x 80–1000, y 160–1760
```

### Puzzles and hint ladders

A puzzle is `{ type, title, prompt, closeup, params, maxAttempts, giveUp, solution, hints }`. There are two types
([code.ts](../client/src/puzzles/rules/code.ts), [order.ts](../client/src/puzzles/rules/order.ts)). Changed by
RULINGS 351, 359 (as of `b0b1b41`; docs lane `docs-errata-20`, group A): there are **four** types: GM7p's `path`
([path.ts](../client/src/puzzles/rules/path.ts), merged `8be35a0`) and GM7g's `grid`
([grid.ts](../client/src/puzzles/rules/grid.ts), merged `9dc5765`) joined them
([`PUZZLE_TYPES`, rules/index.ts:52](../client/src/puzzles/rules/index.ts#L52)):

| Type | `params` | Answer and `solution` | Start state |
|---|---|---|---|
| `code` | `{ "dials": 2..6 }` | one digit 0–9 per dial | all zeros |
| `order` | `{ "pieces": [2..5 distinct item ids] }` | the piece index per slot, a permutation | the listed order |
| `path` | `{ "cols": 2..7, "rows": 2..7, "ends": [a, b], "blocked": [cells] }`; cells are numbered row by row (`row * cols + col`); `ends` are two distinct cells, `blocked` distinct cells that are not ends | the cells in drawn order, from the lower-numbered end: `cols x rows - blocked` entries | no cell drawn |
| `grid` | `{ "rows": 2..6, "cols": 2..6, "symbols": max(rows, cols)..6, "given": [rows x cols entries] }`; `given` lists every cell row by row, 0 for a blank, else the given symbol 1..`symbols` | one symbol per cell, row by row, the givens kept | the givens, blanks empty |

**`path` and `grid` are reach types** (Changed by RULINGS 351, 359 (as of `b0b1b41`; docs lane `docs-errata-20`,
group A)): the screen shows the goal, the answer posts itself once it reaches the goal, and there is no wrong answer.
So a `path` or `grid` puzzle has no "wrong" Try and no `maxAttempts` (`world/attempts-without-wrong`); Try only
re-posts a reached answer while one awaits ([PuzzleHost.svelte:42-43](../client/src/ui/puzzles/PuzzleHost.svelte#L42)).
If the player's tab holds an older version of the world, the server refuses the post. When the update kept the
puzzle's answer shape, the puzzle returns to its start and the sticky update toast asks the player to reopen the game
([yields.ts:1189-1197](../client/src/app/yields.ts#L1189)). The shape is all the server checks: the answer's length
and its largest value ([server/src/puzzles/mod.rs:78-85](../server/src/puzzles/mod.rs#L78)); a `path` posts
`cols x rows - blocked` cells, each below `cols x rows`, a `grid` `rows x cols` symbols, each at most `symbols`. When
the update changed the shape so that the stale answer no longer fits (for example, a row or column added to or taken
from either type, a `path` cell blocked or unblocked, a `grid`'s `symbols` lowered), the server answers 400 and the
frame shows "offline" with no toast, and Try re-posts into the same 400
([yields.ts:1209-1212](../client/src/app/yields.ts#L1209)); the fix is GM8d's (`carry.md` "GM7p carries", N1). A swap
of `rows` and `cols` keeps both numbers, so it gets the toast.
The rules, checked at build time by each type's lint half
([puzzles/path.ts](../client/scripts/story/puzzles/path.ts), [puzzles/grid.ts](../client/scripts/story/puzzles/grid.ts)):

- **`path`:** one line from one end to the other through **every** open cell exactly once, by steps to a side
  neighbour (no diagonals). There is no checkpoint param: the line visits every open cell. The build searches for
  every such line and needs exactly one. A puzzle with none is `world/reach-solution` "has no solution". Today the
  message names no cause; look for the two common ones (Solver F2). Either the colours do not fit: colour the cells
  like a chessboard; a line alternates colours, so with an even open count the two colours must hold equally many open
  cells and the two ends must differ in colour, and with an odd one one colour must hold exactly one more open cell and
  both ends must be on it ([puzzles/path.ts:34-48](../client/scripts/story/puzzles/path.ts#L34)). Or a cell is a dead end: an open cell that is not
  an end and has fewer than two open neighbours. Naming the cause in the message is planned (GM8d, `carry.md` "GM7p
  carries").
- **`grid`:** fill every blank with a symbol 1..`symbols` so that no symbol is twice in a row or a column; the givens
  stay. `symbols` is at least the longer side (a line of n cells needs n distinct symbols). The build needs exactly one
  fill. Two givens that clash in a line give `world/reach-solution` "has no solution" with no cell or symbol named
  (`carry.md` "GM7g carries", solver N1, for the grid files' next holder); check the givens' rows and columns by hand.
  The numerals 1..6 and the cells' look are placeholders until GM8d's art.
- **Both:** two or more solutions, or a search that stopped at its bound of 1,000,000 steps, are
  `world/unique-solution`. `solution` must equal the one the build finds, else `world/solution` prints it; a `path`
  is written from its lower-numbered end
  ([puzzles/path.ts:147-155](../client/scripts/story/puzzles/path.ts#L147)).

- `maxAttempts` is `null` or 1–9; at the limit the outcome is `failed` ([decode.ts:489-502](../client/src/world/decode.ts#L489)).
- `giveUp: true` offers Give up (outcome `abandoned`); only for a puzzle no lock carries.
- `solution` must fit the type and differ from the start state (`world/solution`, `world/solution-initial`).
  These rules and the hint, title and id rules below are rows of
  [STAGING-DSL §11](STAGING-DSL.md#11-what-the-story-lint-enforces), second table.
- `closeup` is a `cg` of the catalog or `null`.

`solution` and `hints` never reach the player's device: the build writes them only to
`server/content/puzzles/<ch>.json`, and the public world carries the hint count (PUZZLES-PLAN X7). Hint texts are
still written into the en table like any world text.

**Writing a hint ladder.** A puzzle has 0–3 hint tiers; a fourth is `world/hint-count`
([decode.ts:544-549](../client/src/world/decode.ts#L544)). Each tier is a text with an ID. A hint without an `id` is
`id/missing`, like any world text ([world.ts:196-197](../client/scripts/story/world.ts#L196)), although the
STAGING-DSL §11 `world/hint-count` row names that case too. Write them as a ladder: a nudge (where to look), a direction (what to use), the solution. The example's `box`:

```json
"box": { "type": "code", "title": { "id": "ch1.box.t1tl", "ru": "The box" },
         "prompt": { "id": "ch1.box.p1rm", "ru": "Three dials, each from 0 to 9." },
         "closeup": null, "params": { "dials": 3 }, "maxAttempts": null, "giveUp": true,
         "solution": [4, 1, 7],
         "hints": [ { "id": "ch1.box.h1aa", "ru": "The numbers are written somewhere in the hall." },
                    { "id": "ch1.box.h2bb", "ru": "Look at the clock above the stairs." },
                    { "id": "ch1.box.h3cc", "ru": "The code is 4-1-7." } ] }
```

A puzzle title has at most 18 graphemes in `ru` ([world.ts:46](../client/scripts/story/world.ts#L46)). Retitling
`desk` to `The drawer of the old oak desk` (and its en entry's `ru` with it) prints:

```text
E story/ch1/world.json:19 world/title-long puzzle 'desk': the title is 30 graphemes, at most 18 (the hint invoice title)
```

A puzzle id may not end in `_hints` (`world/id-reserved`): `pz_<id>_hints` is a projection name.

**A device puzzle in a view room** (Changed by RULINGS 363, 366, 368, 372 (as of `172e47e`; docs lane `docs-errata-21`, group A); GM8h, `4471fbf`). A puzzle of a view type that
sits behind the `device` key of a view room (the `devices` module, [STAGING-DSL §11](STAGING-DSL.md#11-what-the-story-lint-enforces))
is drawn inside the room, in the room's place, and not as a sheet over the story. Its bar is anchored to the top of that place and
carries Hint, Retry after a failed chunk and, only after an offline reply, Try; the hint ladder opens as a sheet; and the QuickBar is hidden while the view is up.
You write nothing for this beyond the `device` key and the puzzle's own data. No registered puzzle type is a view type yet: GM8a
registers the first, and GM8d the first world that holds a device, so no chapter can author one today.

### The yield block

Ink hands control to the host with a **yield block**: a `puzzle` or `explore` tag alone on a tag-only line, and
`-> DONE` on the very next source line ([STAGING-DSL §6 `puzzle`](STAGING-DSL.md#puzzle),
[`explore`](STAGING-DSL.md#explore)). Staging tag lines above it join the yield step.

A linear puzzle, then the `then=` knot it returns to:

```ink
=== hall ===
# scene: hall
# show: ally neutral at=left
# bgm: calm
ally: Someone left a box on the stairs. #id:ch1.hall.b0x1
# puzzle: box then=hall_after
-> DONE
```

Exploration, until the player leaves through an exit `{ "story": … }`:

```ink
=== search ===
ally: The study door is open. #id:ch1.search.d00r
# explore: house
-> DONE
```

- `puzzle:` names a puzzle of the chapter's world no lock carries (`puzzle/unknown`, `puzzle/in-section`); `then=`
  names a knot of the chapter (`puzzle/then-unknown`).
- `explore:` names a section of the world (`explore/unknown-section`).
- A yield tag in a chapter without a world is `puzzle/unknown` / `explore/unknown-section`.

A blank line between the tag and `-> DONE` breaks the block twice:

```text
E story/ch1/main.ink:11 yield/shape 'puzzle: box then=hall_after': the next line must be '-> DONE' (§6)
E story/ch1/main.ink:13 ink/forbidden '-> DONE' only directly after a puzzle or explore line; chapters end at '-> END' (§10)
```

### Event knots

A `{ "story": "<knot>" }` effect names an **event knot** of the section. The game runs it, then returns to the rooms.
An event knot ([graph.ts:746-767](../client/scripts/story/graph.ts#L746);
[STAGING-DSL §6 `explore`](STAGING-DSL.md#explore) "Effect", and the `explore/*` rows of STAGING-DSL §11, second
table):
- ends in its own section's yield, `# explore: <section>` then `-> DONE` (`explore/event-return`);
- never writes `-> END`, and diverts only to other event knots of the same section (`explore/event-escape`).

`study_voice` (under [Speakers](#speakers-and-storycastjson)) is the study's `onEnter` event. Ending it with `-> END`
instead of its yield prints both codes:

```text
E story/ch1/main.ink:31 explore/event-escape event knot 'study_voice' of section house writes '-> END': it returns with '# explore: house' (§6)
E story/ch1/main.ink:31 explore/event-return event knot 'study_voice' of section house never yields '# explore: house' back to the rooms (§6)
```

A knot named by an exit `{ "story": … }` is a **leave** knot, not an event knot: it continues the chapter and may end
it with `-> END`, as `house_out` does in the example.

### Projection variables

Ink never reads the world directly. When the game re-enters ink (at a `then=` knot, an event knot, a leave knot), it
writes these values first, each only if the chapter declares a `VAR` of that name
([project.ts:15](../client/src/explore/project.ts#L15), PUZZLES-PLAN X2). The `pz_*` pair is in
[STAGING-DSL §6 `puzzle`](STAGING-DSL.md#puzzle) "Effect"; the type rule is `world/var-type`, STAGING-DSL §11, second
table:

| VAR | Type | Value |
|---|---|---|
| `pz_<puzzle>` | int | 0 none, 1 solved, 2 failed, 3 abandoned |
| `pz_<puzzle>_hints` | int | hint tiers opened in this run |
| `it_<item>` | bool | the item was ever obtained |
| `dc_<doc>` | bool | the document was found |
| `fl_<flag>` | bool | the flag is set (Changed by RULINGS 327, 334 (as of `f6487fc`; docs lane `docs-errata-19`, group A): GM5f, any declared flag of the chapter; an ink `VAR` of an undeclared flag is never written) |

Declare them in the chapter's entry file with the right type, and read them like any variable:

```ink
INCLUDE ../common/globals.ink
VAR pz_box = 0
VAR dc_note = false
-> hall
```

```ink
=== hall_after ===
{ pz_box == 1:
    ally: It opened. There is a map inside. #id:ch1.hall.m4p1
- else:
    ally: Leave it. Let us look around instead. #id:ch1.hall.l3v1
}
```

A wrong type fails: `VAR dc_note = 0` prints
`world/var-type VAR dc_note is declared int: the projection writes a bool (X2)`. The seeded playthroughs write the
same projection ([playthrough.ts:414-422](../client/scripts/story/playthrough.ts#L414)), which is how
`pz_box 1,3` reaches the `play:` line. In the game the yield router writes them through `StoryRunner.enter`
([yields.ts:814](../client/src/app/yields.ts#L814); L13 story-runtime, L15a).

### World lint codes and soft-lock counterexamples

The full list of `world/*`, `puzzle/*` and `explore/*` codes is the second table of
[STAGING-DSL §11](STAGING-DSL.md#11-what-the-story-lint-enforces). The one that needs reading skill is
`world/softlock`.

For each section the gate explores every state a player can reach and proves that each one can still reach a leave
([softlock.ts:61-135](../client/scripts/story/softlock.ts#L61)). The `world:` line reports
`softlock OK (<n> states)`, or `softlock FAIL (<k> of <n> sections)`. A failure prints a path from the section's
entry to the first stuck state. Changed by RULINGS 323 (as of `f6487fc`; docs lane `docs-errata-19`, group A): the
path is the shortest in steps between **places** (a free zoom view and its parent count as one place, see "Zoom
views"), not in taps. The free moves into and out of such a view are printed as ordinary steps (`tap <parent>.<exit>`,
`leave view <room>`), so a printed path can be longer in taps than the shortest one. Every printed path is a legal
playthrough that ends stuck.

Give the example's `desk` three attempts and an `onFail` that does not open it (`"maxAttempts": 3`,
`"onFail": [ { "story": "study_voice" } ]`):

```text
E story/ch1/world.json:25 world/softlock section house: a reachable state cannot reach a leave (stuck in study): tap hall.to_study → return from study_voice → tap study.desk → desk failed
```

Read it left to right: the player taps the hall's exit to the study, sits through the event `study_voice`, opens the
desk's puzzle and fails it. The drawer never opens, the key never appears, and the front door stays locked. Fix the
path, not the symptom: here `"onFail": [ { "unlock": "study.desk" } ]` forces the drawer open on failure, and the
gate reports `softlock OK (26 states)`. The steps are `tap <room>.<hotspot>`, `insert <room>.<hotspot> <item>`,
`return from <knot>` and `<step> → <puzzle> closed|solved|failed|abandoned`; as merged (GM3, GM4, GM5) also
`use <item> on <target>`, `leave view <room>` and `combine <a> + <b>`
([softlock.ts:29-59](../client/scripts/story/softlock.ts#L29), `describe`). A playthrough's step names `leave-view` as
`leave-view (current room)` ([playthrough.ts:121-125](../client/scripts/story/playthrough.ts#L121), `stepName`).

A section with more than 5,000 states is `world/state-cap`: split it into smaller sections
([reduce.ts:28](../client/src/explore/reduce.ts#L28)). An item, document, room or puzzle no reachable state touches is
`world/unreachable` (W). Both are rows of [STAGING-DSL §11](STAGING-DSL.md#11-what-the-story-lint-enforces), second table, like
`world/softlock`.

Changed by RULINGS 317, 318, 323, 326 (as of `f6487fc`; docs lane `docs-errata-19`, group A): `world/state-cap` has
**two bounds**, and whichever a section passes first fires
([softlock.ts:92-96](../client/scripts/story/softlock.ts#L92); the work bound `RESUME_WORK_PER_STATE`,
[search.ts:535](../client/src/mechanics/rules/search.ts#L535)):
- **more than 5,000 places.** A place is what the gate counts as one state: a free zoom view counts with its parent
  ("Zoom views"). The message: `section <s>: more than 5000 states (RESUME_STATE_CAP), too large to prove at resume
  (X9); split it into sections`.
- **more than 40,000 successor evaluations** (8 per place of the cap). One evaluation is one move a player could make
  in one reachable state: a tap on each hotspot shown, an insert of each held item a slot takes, a `use`, a combine, a
  puzzle's close and each of its outcomes; a free view adds its own hotspots' moves to its parent's place. The message:
  `section <s>: more than 40000 successor evaluations (8 per state of RESUME_STATE_CAP), too large to prove at resume
  (X9); split it into sections`.

Splitting the section helps only when its rooms are many. When one dense room or one place (a room and its free views)
is the load, splitting does not help: fewer hotspots, fewer inserts a slot accepts, or fewer views in that room do.
Neither message prints the count it reached.

**A per-section budget** (Changed by RULINGS 309 (as of `48489b7`; docs lane `docs-errata-18`, group A); Changed by
RULINGS 316, 317, 322, 326 (as of `f6487fc`; docs lane `docs-errata-19`, group A): MEASURED with the place quotient,
GM5q `5142d5d`, spike P2 on eight seeds at ch1's density: 3 rooms, 11 hotspots, 2 locks; `p2q.md` of its lane). In
places and in work:

| A section like that with | Places | Work (successor evaluations) |
|---|---|---|
| nothing more | 406-528 | 1,321-1,741 |
| free zoom views at 2 per room | 406-528 (the same: each view folds into its room) | 3,625-4,525 (about x2.6-2.7: a view's hotspots still cost moves) |
| one recipe (two takes and a product) | 1,868-2,300 | 7,012-8,428 |
| free views at 2 per room **and** one recipe | 1,868-2,300 | 18,580-21,868 (at most 55 % of the 40,000) |

A free view adds no places, but it adds work: at 2 free views per room a place costs about 9 evaluations (9.5-10 with
a recipe), against 2.4-4.1 per state without a free view. So with views the work bound, not the place count, is
the one a dense section meets first: at about 9.5-10 per place it passes 40,000 near 4,000-4,200 places (an
extrapolation; no measured section stopped there). Views that are not free (see "Zoom views") still multiply places
by about x2.8-2.9, as before GM5q. The real ch1 with one recipe went from 540 to 1,284 states before GM5q (measured);
with the place quotient about 965 places and about 4,200 work are estimates, not measurements.

The `softlock OK (<n> states)` line counts places only, never work
([story.ts:411](../client/scripts/story.ts#L411)), so it does not show how close a section is to the work bound. Keep
a section with views and a recipe near the table's last row, or below it.

### Module and type lint codes

STAGING-DSL §11 lists the codes of `LINT_CODES` only. The mechanics engine's world passes and the puzzle types declare
their own codes, outside that table, so a new mechanic never edits it
([engine §3.2](plans/engine/03-module-contract.md#32-the-two-halves-and-the-registries), "Lint codes"). The gate prints
them like any other finding. As merged at `837b1ed` (every one is an error, E); Changed by RULINGS 217, 292, 312 (as
of `48489b7`; docs lane `docs-errata-18`, group A): the rows from `world/use-unknown-ref` on are GM3's `use`, GM4's
`view` and GM5's `combine`, and `world/keep-consumed` is a warning (W); Changed by RULINGS 327, 334 (as of `f6487fc`; docs
lane `docs-errata-19`, group A): the two `world/flag-*` rows are GM5f's `flags` (`FLAGS_LINT`, both E); Changed by
RULINGS 351, 354, 359, 361 (as of `b0b1b41`; docs lane `docs-errata-20`, group A): the three reach codes
(`REACH_CODES`, GM7p, all E) are `clues`' too, the answer bound is 64 (GM7g), and the ten rows from
`world/view-type-site` on are GM8i's `devices` (`DEVICES_LINT`, all E):

| Code | Registered by | What the gate refuses |
|---|---|---|
| `world/renamed-target` | `core` ([mechanics/core.ts:12](../client/scripts/story/mechanics/core.ts#L12)) | a `renamed` chain that ends at an id this world does not have |
| `world/renamed-source` | `core` | a `renamed` source id that is still in this world |
| `world/renamed-cycle` | `core` | a `renamed` chain that returns to itself |
| `world/renamed-puzzles` | `core` | any `renamed.puzzles` entry (refused until per-player GM6c1b re-keys stored puzzles) |
| `world/clue-declared` | `clues` ([mechanics/clues.ts:29](../client/scripts/story/mechanics/clues.ts#L29)) | a secret-goal puzzle that a lock holds and that declares no clue |
| `world/reach-has-clue` | `clues` | a clue on a puzzle whose goal the screen shows |
| `world/clue-reachable` | `clues` | a clue that names no fact of this world, or holds in no state of the lock's section reached before the puzzle is solved or failed |
| `world/unique-solution` | `clues` ([mechanics/clues.ts:40](../client/scripts/story/mechanics/clues.ts#L40), `REACH_CODES`) | a reach puzzle (`path`, `grid`) with two or more solutions, or whose solution search stopped at its bound before it proved one |
| `world/reach-solution` | `clues` | a reach puzzle with no solution (the search ran to its end), a `solve` the device's own rule does not reach or would post in another order, a start that already reaches, or a type whose lint half lacks `solve`, `reached` or `canonical` |
| `world/attempts-without-wrong` | `clues` | `maxAttempts` on a puzzle whose type has no wrong answer (`path`, `grid`): the count never moves |
| `world/answer-len` | `puzzle-shape` ([puzzles/shape.ts:21](../client/scripts/story/puzzles/shape.ts#L21)) | a puzzle whose posted answer is outside 1..64 entries (1..16 before GM7g; a reach type without a `solve` is measured by its answer shape) |
| `world/cross-section-cond` | `conditions` ([mechanics/conditions.ts:24](../client/scripts/story/mechanics/conditions.ts#L24)) | a gating condition atom naming an id outside its section (since GM5f a hotspot's `when` is a gating condition of its section too) |
| `world/visual-only-atom` | `conditions` | a visual-only module atom inside a gating condition |
| `world/cond-size` | `conditions` | a condition deeper than 4 or with more than 16 atoms (clues included) |
| `world/text-unwalked` | `texts` ([mechanics/texts.ts:76](../client/scripts/story/mechanics/texts.ts#L76)) | a text inside a module's data that no text walker returns |
| `world/use-unknown-ref` | `use` ([mechanics/use.ts:69](../client/scripts/story/mechanics/use.ts#L69)) | a `use` rule naming an item, hotspot or knot this world or chapter does not have |
| `world/use-cross-section` | `use` | a `use` rule whose item, gift or `unlock` belongs to another section, or whose gift another section's lock requires (X15) |
| `world/keep-consumed` | `use` | (W) a slot that keeps its item held while another rule consumes that item |
| `world/view-depth` | `view` ([mechanics/view.ts:16](../client/scripts/story/mechanics/view.ts#L16)) | a view of a view of a view (an `of` chain longer than 2), or any cycle of `of` |
| `world/view-section` | `view` | a view whose `of` is a room of another section |
| `world/view-entry` | `view` | an exit into a view from any room but its `of` (so a view of a view has no exit back to its parent view); a section `start` that is a view |
| `world/view-exits` | `view` | an exit of a view to a room other than its `of` or its own child view (a story exit is allowed) |
| `world/recipe-unknown-ref` | `combine` ([mechanics/combine.ts:34](../client/scripts/story/mechanics/combine.ts#L34)) | a recipe naming an item the world does not have |
| `world/recipe-scope` | `combine` | a recipe whose inputs no one section gives; a product with another giver (a take, a trigger, a `use` rule or another recipe, in any section); a product another section's lock accepts (X15) |
| `world/flag-unknown-ref` | `flags` ([mechanics/flags.ts:29](../client/scripts/story/mechanics/flags.ts#L29)) | a flag declared with a section the world lacks; a `set`, or a `flag` atom at any condition site, naming an undeclared flag |
| `world/flag-scope` | `flags` | a `set` in a trigger of another section than the flag's; a `flag` atom in a gating condition (a hotspot `when`, a `uses.when`, a recipe `when`) of another section than the flag's |
| `world/view-type-site` | `devices` ([mechanics/devices.ts:28](../client/scripts/story/mechanics/devices.ts#L28)) | a view-type puzzle on no lock, on a lock with slots, or on a lock that is no view room's device; a `device` key on a room that is no view |
| `world/device-type` | `devices` | a device hotspot with no lock, a lock with slots or a lock with no puzzle; a device puzzle that is not of a view type |
| `world/device-parts-frame` | `devices` | registered with no check yet: the check (every part inside the band) is GM8a's, with the first view type |
| `world/device-closeup` | `devices` | a view-type puzzle with a `closeup` |
| `world/device-failed-state` | `devices` | a device puzzle with `maxAttempts` when neither a decor state of its room nor a state of the device hotspot reads `{ "failed": <puzzle> }` (a jammed device must look jammed) |
| `world/device-object` | `devices` | a device hotspot that is not an `object`, or that carries `uses` |
| `world/device-when` | `devices` | a device hotspot with a `when` |
| `world/device-alone` | `devices` | another lock with a puzzle in a device's room |
| `world/device-unlock` | `devices` | an `unlock` of a device hotspot in any trigger list (`onEnter`, `then`, `onOpen`, `onFail`, a `use` rule's `do`) |
| `world/device-part` | `devices` | a `part` atom (a hotspot's or a decor's state `is`) naming a puzzle other than its room's device, an `index` at or past the device's part count, or an `is` above the part's range |

The registry is `MECHANIC_LINTS` ([mechanics/index.ts:62](../client/scripts/story/mechanics/index.ts#L62), ten passes since GM5f,
eleven since GM8i's `DEVICES_LINT`). The
puzzle types' own tables in `PUZZLE_LINTS` ([puzzles/index.ts:42](../client/scripts/story/puzzles/index.ts#L42)) are
empty for all four types: the `world/solution*` codes are STAGING-DSL §11's, and `path` and `grid` report through the
reach codes above. A device's `device` key, `part` atom and their rules: [STAGING-DSL §11](STAGING-DSL.md#11-what-the-story-lint-enforces),
"Devices". The test `story: module and type
lint codes are unique and none is a DSL code` ([world.test.ts:971](../client/scripts/story/world.test.ts#L971)) keeps
each code in one table. This table is written by hand; no test compares it with the registries.

## Part 3: stories

### `story/stories.json`

A story is a chain of chapters. `story/stories.json` lists the stories; the array order is the order of the cards on
Home ([STAGING-DSL §9](STAGING-DSL.md#9-chapters-and-stories) "Stories"):

```json
[
  {
    "id": "manor",
    "first": "ch1",
    "cover": "cover/manor",
    "endings": {
      "truth": { "chapter": "ch2", "knot": "archive_truth" },
      "silence": { "chapter": "ch2", "knot": "archive_silence" }
    }
  }
]
```

The rules, all `catalog/stories` ([stories.ts:87](../client/scripts/story/stories.ts#L87)):
- each entry has exactly `id`, `first`, `cover`, `endings`; `id` matches `^[a-z][a-z0-9_]{0,23}$` and is unique;
- **a story is the `next` chain from `first`**: every chapter of `chapters.json` lies on exactly one story's chain;
- **the first chapter is free**, and no chapter's `next` names it;
- `cover` is a `cover/<name>` the asset catalog lists. A new cover is an asset request, like any asset.

**Chapter ids are game-unique.** A second story does not restart at `ch1`: it starts at the next free `ch<N>`. The
`stories:` line then reads `stories: tide (ch3), endings 0`. To add story `tide` after `manor`:

```json
{ "id": "ch3", "entry": "ch3/main.ink", "paid": false, "next": null }
```

appended to `story/chapters.json`, and appended to `story/stories.json`:

```json
{ "id": "tide", "first": "ch3", "cover": "cover/tide", "endings": {} }
```

plus `story/ch3/main.ink`, `story/locales/en/ch3.json`, and the `ch3` title and the `tide` title and teaser in both
`story.json` tables.

### Declaring an ending

An ending is a knot that ends the story. Declare it in `stories.json` under the story's `endings`:
`"<name>": { "chapter": "<ch>", "knot": "<knot>" }`, the name matching `^[a-z][a-z0-9_]{0,31}$`. The gate checks it
against the knot graph ([stories.ts:219](../client/scripts/story/stories.ts#L219)):
- the chapter lies on the story's chain (a mid-story bad ending is allowed);
- the knot writes `-> END`, has no successor knot and carries no `puzzle` / `explore` tag; one ending per knot;
- a chapter with a `next` keeps at least one `-> END` knot that is no ending, or no player could reach the next
  chapter.

`archive_truth` and `archive_silence` above qualify. Declaring `"silence": { "chapter": "ch2", "knot": "archive" }`
instead prints:

```text
E story/stories.json:0 catalog/stories 0.endings.silence.knot: ch2 knot 'archive' writes no -> END: an ending knot ends the chapter
E story/stories.json:0 catalog/stories 0.endings.silence.knot: ch2 knot 'archive' leads on to archive_silence, archive_truth: an ending knot has no successor
```

Every declared ending needs a title in `story/meta.json` ([Part 4](#part-4-story-meta)).

### "The End" and "To be continued"

- **A declared ending.** After its `-> END` the player sees "The End", not the next chapter, and the run carries
  nothing into a next chapter. The seeded playthroughs drop such a run's carries too
  ([story.ts:520-523](../client/scripts/story.ts#L520)).
- **An `-> END` that is no ending, in a chapter with a `next`.** The next chapter follows, or the paywall when it is
  paid and not owned.
- **An `-> END` that is no ending, in a chapter with `next: null`.** "To be continued".

The screens are built (L14b overlay-menus, STORIES-PLAN Y14) and shown by the game since L15a.

### Shared cast and globals

`story/cast.json` and `story/common/globals.ink` serve every story. A carry flows only along a story's chain: the
first chapter of a story starts from the declared defaults
([STAGING-DSL §9](STAGING-DSL.md#9-chapters-and-stories)). Name a new global after its story,
`g_<story>_<name>`; this is a convention, not a lint rule. The demo's globals on `385d52f` are `g_manor_trust`,
`g_manor_promise`, `g_tide_trust_keeper` and the older `g_gate_forced`
([story/common/globals.ink](../story/common/globals.ink)). A `g_` value one chapter
writes and no listed chapter reads is the warning `vars/write-only`.

### Titles, teasers and invoice titles

A story's title and teaser are its entries in the `stories` and `teasers` sections of both `story.json` tables; a
teaser is one sentence for the story's card. A chapter's title is its `chapters` entry. All are required in ru and en
(`loc/missing-name`).

**A paid chapter's title is its invoice title**: 1–32 code points in `ru` and in `en`
([stories.ts:30](../client/scripts/story/stories.ts#L30)). Renaming `ch2` to `Chapter 2: What the archive keeps`
prints:

```text
E story/locales/en/story.json:0 catalog/stories chapters.ch2: paid chapter ch2's title is 33 characters; it is the invoice title, 1-32 code points
```

### Rules that protect players' saves

- **Never move a shipped chapter to another story.** Saves are keyed by story.
- Never rename a shipped knot, and never reuse a line ID ([Removing a line](#removing-a-line-retired-ids)).
- Never reuse a shipped chapter id for different content: saves record the chapter id
  ([0001_init.sql:68](../server/migrations/0001_init.sql#L68)), and a paid chapter's product is `chapter:<id>`
  ([catalog.rs:26](../server/src/catalog.rs#L26)), so its buyers' entitlements follow the id. This is advice, not a
  lint rule.
- **A world id renamed after shipping goes into the world's `renamed` key**, an optional sixth top-level key: per kind
  (`items`, `docs`, `rooms`, `sections`, `hotspots`), the old id -> the new one, so a saved world follows the rename
  ([world/types.ts:121-136](../client/src/world/types.ts#L121); [engine §5.3](plans/engine/05-world-data-and-save-format.md#53-renamed-the-client-half-lane-gm2b)).
  **A room's rename moves no hotspot:** list `"<old room>.<id>": "<new room>.<id>"` under `hotspots` for every
  hotspot the room keeps. No lint can see a forgotten entry; a save then loses that hotspot's progress. The four
  `world/renamed-*` codes are in [Module and type lint codes](#module-and-type-lint-codes); `flags` and `puzzles`
  entries are refused for now. Changed by RULINGS 327, 331, 334 (as of `f6487fc`; docs lane `docs-errata-19`,
  group A, fix rounds 1 to 3); as merged, GM5f `402d4d8`: a `flags` entry is accepted when its target is a declared flag
  ([core.ts:39-40](../client/scripts/story/mechanics/core.ts#L39)), and the load maps a saved flag through it
  ([reconcile.ts:196](../client/src/explore/reconcile.ts#L196)). **A flag rename changes no flag an old save
  ends with**, with or without the entry: the load sets each declared flag exactly when one of its setters has run,
  whatever the save's flag list says ([flags.ts:161-173](../client/src/mechanics/data/flags.ts#L161),
  `normalizeFlags`). Without the entry the old id is only listed in the load's dropped report
  as `flags:<old>`, which the player never sees ([resume.ts:77](../client/src/story/resume.ts#L77)). List a renamed
  flag in `renamed.flags` anyway: the entry keeps the flag's place in the saved flag list and keeps that report clean.
  `puzzles` entries stay refused (`world/renamed-puzzles`, R-E4).
- **Never remove a shipped recipe or change its `gives`** (Changed by RULINGS 310 (as of `48489b7`; docs lane
  `docs-errata-18`, group A)). An old save past the recipe restarts that section when the player next resumes or
  enters it (the area-reset toast), and the old product stays in hand as an orphan nothing uses. To rename a product,
  add a `renamed.items` entry (above): the save follows the rename.

## Part 4: story meta

### `story/meta.json`

`story/meta.json` holds, per story, the titles of its declared endings and its achievements, with their texts inline
in ru and en ([STAGING-DSL §9 "Story meta"](STAGING-DSL.md#story-meta)). No ink tag carries meta. The example's:

```json
{
  "manor": {
    "endings": {
      "truth": { "ru": "The truth is spoken", "en": "The truth is spoken" },
      "silence": { "ru": "A secret kept", "en": "A secret kept" }
    },
    "achievements": {
      "box_no_hints": {
        "hidden": false,
        "when": { "puzzle": "ch1.box", "hints": 0 },
        "name": { "ru": "Clockwatcher", "en": "Clockwatcher" },
        "desc": { "ru": "Open the box on the stairs without a hint.", "en": "Open the box on the stairs without a hint." }
      },
      "honest": {
        "hidden": false,
        "when": { "choice": "ch2.archive.t3ll" },
        "name": { "ru": "Honest answer", "en": "Honest answer" },
        "desc": { "ru": "Tell her the truth in the archive.", "en": "Tell her the truth in the archive." }
      },
      "both_ways": {
        "hidden": true,
        "when": { "allEndings": true },
        "name": { "ru": "Both ways", "en": "Both ways" },
        "desc": { "ru": "Reach every ending of the story.", "en": "Reach every ending of the story." }
      }
    }
  }
}
```

The rules, all `catalog/meta` ([meta.ts:373](../client/scripts/story/meta.ts#L373)):
- the keys are story ids of `stories.json`; each value has exactly `endings` and `achievements`. A story that
  declares no ending may be absent; a missing file counts as `{}`.
- **Every declared ending needs a title**: `endings` has exactly the story's declared ending names. Dropping the
  `silence` title prints `catalog/meta manor.endings.silence: missing`.
- An achievement has exactly `hidden` (a boolean, reserved for a later list of every achievement), `when`, `name` and
  `desc`. The object order of `achievements` is the display order.

**Meta texts are server-only.** Never put an ending title or an achievement text into ink or a locale table. The gate
writes them only to `server/content/meta.json`. The build's leak scan looks for every meta text of 12 or more code
points in the built app (`client/dist/`) and fails on a hit; it treats no meta text as public
([scan-dist.ts:298-319](../client/scripts/scan-dist.ts#L298)). The story gate does not compare meta texts with ink or
locale text.

### Conditions

`when` is one condition: an object with exactly one key. `hints` appears only beside `puzzle`, and only as `0`
([meta.ts:121-258](../client/scripts/story/meta.ts#L121)):

| Condition | Met when |
|---|---|
| `{ "ending": "<name>" }` | that ending of this story was reached |
| `{ "endings": n }` | n distinct endings of this story were reached (1 ≤ n ≤ its ending count) |
| `{ "allEndings": true }` | every ending the story declares was reached |
| `{ "choice": "<line ID>" }` | that option was picked: the ID of a choice with text in a chapter of the story's chain |
| `{ "chapter": "<ch>" }` | that chapter of the chain was completed |
| `{ "puzzle": "<ch>.<puzzle>" }`, optionally `"hints": 0` | that puzzle of a chapter of the chain was solved; with `hints: 0`, without a hint tier |
| `{ "all": [ … ] }` | 2–4 conditions of the kinds above (no nested `all`) all hold |

What the gate does not judge: a reference into a chapter that did not compile or a world that did not decode. That
chapter's own error already fails the run. A `choice` that names a narration line instead of a choice fails:
`'ch2.archive.p4pr' is not a choice with text of ch2`.

### Text limits and the build's `meta-empty` rule

Every text is `{ "ru": …, "en": … }`, both present and non-blank ([meta.ts:21](../client/scripts/story/meta.ts#L21)):

| Text | Code points |
|---|---|
| ending title | 1–40 |
| achievement `name` | 1–40 |
| achievement `desc` | 1–140 |

An `en` name of 41 code points prints `catalog/meta manor.achievements.honest.name.en: 41 code points (1-40)`.

**At least one meta text needs 12 or more code points while a story declares an ending.** The build's leak scan
fingerprints every meta text of 12+ code points and fails closed when it finds none. The story gate cannot see this
rule. With the tree's one-ending story `manor`, this `story/meta.json` passes `npm --prefix client run story`:

```json
{
  "manor": {
    "endings": { "end": { "ru": "Правда", "en": "The truth" } },
    "achievements": {}
  }
}
```

and then `npm --prefix client run build` exits 1 with:

```text
scan: fingerprints meta-empty manor declare endings and story/meta.json has no text of 12+ code points
```

([scan-dist.ts:313-317](../client/scripts/scan-dist.ts#L313)). Give at least one ending title or description 12 code
points or more; the example's `Open the box on the stairs without a hint.` is one.

### Achievement ids

- Ids match `^[a-z][a-z0-9_]{0,31}$`, at most 50 per story ([meta.ts:19-21](../client/scripts/story/meta.ts#L19)).
- **An id is never reused for a different achievement**: a player's unlock is stored under its id. To retire an
  achievement, delete its entry and never give its id to a new one. No file lists retired achievement ids, so the
  gate cannot catch a reuse.
- **Uniqueness is structural, not checked.** JSON keeps only the last of two equal keys. Two `"honest"` entries in
  one story pass the gate, and the `meta:` line counts one: `achievements 2` where you wrote three. Check that count.

### Choices are statistics

A choice's line ID is also its statistics identity: the game records which option a player picked by that ID
(LS3 server-stats, LS4 stats-client, L15a; [game.ts:2020](../client/src/app/game.ts#L2020); [STAGING-DSL §9 "Story meta"](STAGING-DSL.md#story-meta), META-PLAN
M1). So:
- **keep the ID when you edit the option's text**;
- **retire the ID when you remove the option** ([Removing a line](#removing-a-line-retired-ids)), never reuse it.

This matters for `choice` achievements in particular. `--fix-ids` does not treat an ID named only in
`story/meta.json` as taken ([story.ts:248-260](../client/scripts/story.ts#L248)). If you delete an option and do
not retire its ID, a later `--fix-ids` may hand the same ID to a new line, and the achievement then silently points
at it. Retiring the ID prevents that.

A **choice point** is the options of one weave level of one knot or stitch, up to a gather of that depth or less, a
knot header or a stitch header. Deeper options form their own points, and fallback choices are no options
([meta.ts:324-333](../client/scripts/story/meta.ts#L324)). The `meta:` line counts them per chapter as
`<options>/<points>`: `choices ch1 2/1, ch2 2/1` means each chapter has two options in one point; a chapter that did
not compile shows `-` ([story.ts:366-369](../client/scripts/story.ts#L366)).

## Complete example

These files, on top of the tree's `story/cast.json`, `story/common/globals.ink`, `story/lint-allow.json`, both
`story/locales/*/story.json` tables, an empty `story/retired-ids.txt` and `assets/catalog.json` (all as at
`e5ce724`), pass the story gate with the output under [Reading the story gate's output](#reading-the-story-gates-output).
The example's global `g_trust_ally` is the one `globals.ink` declared at `e5ce724`; today's file declares the demo's
globals instead ([Shared cast and globals](#shared-cast-and-globals)), so a copy of the example on a newer tree
declares `VAR g_trust_ally = 0` in its own `globals.ink`.

`story/chapters.json` and `story/stories.json`: as under [Chapters](#chapters-and-storychaptersjson) and
[`story/stories.json`](#storystoriesjson). `story/ch2/main.ink`: as under
[The entry file](#the-entry-file-and-the-ink-subset). `story/meta.json`: as under [Part 4](#storymetajson).

### `story/ch1/main.ink`

```ink
INCLUDE ../common/globals.ink
VAR pz_box = 0
VAR dc_note = false
-> hall

=== hall ===
# scene: hall
# show: ally neutral at=left
# bgm: calm
ally: Someone left a box on the stairs. #id:ch1.hall.b0x1
# puzzle: box then=hall_after
-> DONE

=== hall_after ===
{ pz_box == 1:
    ally: It opened. There is a map inside. #id:ch1.hall.m4p1
- else:
    ally: Leave it. Let us look around instead. #id:ch1.hall.l3v1
}
* [Search the house together #id:ch1.hall.s3ch]
    ~ g_trust_ally = 1
    -> search
* [Search it alone #id:ch1.hall.a1on]
    -> search

=== search ===
ally: The study door is open. #id:ch1.search.d00r
# explore: house
-> DONE

=== study_voice ===
voice: Is anyone there? #id:ch1.study.v01c
# explore: house
-> DONE

=== house_out ===
# scene: street
{ dc_note:
    I keep the note in my pocket. #id:ch1.out.n0te
- else:
    I close the door behind me. #id:ch1.out.d0or
}
-> END
```

### `story/ch1/world.json`

```json
{
  "format": 1,
  "items": {
    "key": { "name": { "id": "ch1.key.n4me", "ru": "Brass key" },
             "desc": { "id": "ch1.key.d3sc", "ru": "A small key with a worn ring." }, "glyph": "key" }
  },
  "docs": {
    "note": { "title": { "id": "ch1.note.t1tl", "ru": "A folded note" },
              "body": [ { "id": "ch1.note.b0dy", "ru": "The desk opens with the year the house was built." } ] }
  },
  "puzzles": {
    "box": { "type": "code", "title": { "id": "ch1.box.t1tl", "ru": "The box" },
             "prompt": { "id": "ch1.box.p1rm", "ru": "Three dials, each from 0 to 9." },
             "closeup": null, "params": { "dials": 3 }, "maxAttempts": null, "giveUp": true,
             "solution": [4, 1, 7],
             "hints": [ { "id": "ch1.box.h1aa", "ru": "The numbers are written somewhere in the hall." },
                        { "id": "ch1.box.h2bb", "ru": "Look at the clock above the stairs." },
                        { "id": "ch1.box.h3cc", "ru": "The code is 4-1-7." } ] },
    "desk": { "type": "code", "title": { "id": "ch1.desk.t1tl", "ru": "The desk drawer" },
              "prompt": { "id": "ch1.desk.p1rm", "ru": "Four brass dials." },
              "closeup": "drawer", "params": { "dials": 4 }, "maxAttempts": null, "giveUp": false,
              "solution": [1, 8, 4, 7], "hints": [] }
  },
  "sections": {
    "house": {
      "start": "hall", "bgm": "tension",
      "rooms": {
        "hall": {
          "bg": "hall", "title": { "id": "ch1.house.h4ll", "ru": "Hall" }, "onEnter": [],
          "hotspots": [
            { "id": "to_study", "kind": "exit", "rect": [100, 1200, 250, 400],
              "label": { "id": "ch1.house.l1st", "ru": "To the study" },
              "to": { "room": "study" }, "lock": null, "sfx": "door" },
            { "id": "front_door", "kind": "exit", "rect": [420, 700, 300, 600],
              "label": { "id": "ch1.house.l2fd", "ru": "Front door" },
              "to": { "story": "house_out" }, "sfx": "door",
              "lock": { "slots": [ { "accepts": "key" } ], "puzzle": null,
                        "locked": { "id": "ch1.house.k1lk", "ru": "Locked. The keyhole is small and brass." },
                        "onFail": [] } },
            { "id": "clock", "kind": "look", "rect": [700, 250, 250, 250],
              "label": { "id": "ch1.house.l6ck", "ru": "Clock" },
              "look": { "id": "ch1.house.c10k", "ru": "The clock stopped at 4:17." }, "then": [] }
          ]
        },
        "study": {
          "bg": "study", "title": { "id": "ch1.house.s7dy", "ru": "Study" },
          "onEnter": [ { "story": "study_voice" } ],
          "hotspots": [
            { "id": "to_hall", "kind": "exit", "rect": [100, 1200, 250, 400],
              "label": { "id": "ch1.house.l3th", "ru": "Back to the hall" },
              "to": { "room": "hall" }, "lock": null, "sfx": null },
            { "id": "desk", "kind": "object", "rect": [450, 1100, 400, 300],
              "label": { "id": "ch1.house.l4dk", "ru": "Desk" }, "look": null, "prop": null,
              "lock": { "slots": [], "puzzle": "desk",
                        "locked": { "id": "ch1.house.k2lk", "ru": "The drawer has a dial lock." }, "onFail": [] },
              "then": [ { "give": "key" } ] },
            { "id": "note", "kind": "take", "rect": [500, 500, 200, 200],
              "label": { "id": "ch1.house.l5nt", "ru": "A note" },
              "gives": { "doc": "note" }, "prop": "note" }
          ]
        }
      }
    }
  }
}
```

### `story/locales/en/ch1.json`

```json
{
  "ch1.hall.b0x1": { "ru": "Someone left a box on the stairs.", "en": "Someone left a box on the stairs." },
  "ch1.hall.m4p1": { "ru": "It opened. There is a map inside.", "en": "It opened. There is a map inside." },
  "ch1.hall.l3v1": { "ru": "Leave it. Let us look around instead.", "en": "Leave it. Let us look around instead." },
  "ch1.hall.s3ch": { "ru": "Search the house together", "en": "Search the house together" },
  "ch1.hall.a1on": { "ru": "Search it alone", "en": "Search it alone" },
  "ch1.search.d00r": { "ru": "The study door is open.", "en": "The study door is open." },
  "ch1.study.v01c": { "ru": "Is anyone there?", "en": "Is anyone there?" },
  "ch1.out.n0te": { "ru": "I keep the note in my pocket.", "en": "I keep the note in my pocket." },
  "ch1.out.d0or": { "ru": "I close the door behind me.", "en": "I close the door behind me." },
  "ch1.key.n4me": { "ru": "Brass key", "en": "Brass key" },
  "ch1.key.d3sc": { "ru": "A small key with a worn ring.", "en": "A small key with a worn ring." },
  "ch1.note.t1tl": { "ru": "A folded note", "en": "A folded note" },
  "ch1.note.b0dy": { "ru": "The desk opens with the year the house was built.", "en": "The desk opens with the year the house was built." },
  "ch1.box.t1tl": { "ru": "The box", "en": "The box" },
  "ch1.box.p1rm": { "ru": "Three dials, each from 0 to 9.", "en": "Three dials, each from 0 to 9." },
  "ch1.box.h1aa": { "ru": "The numbers are written somewhere in the hall.", "en": "The numbers are written somewhere in the hall." },
  "ch1.box.h2bb": { "ru": "Look at the clock above the stairs.", "en": "Look at the clock above the stairs." },
  "ch1.box.h3cc": { "ru": "The code is 4-1-7.", "en": "The code is 4-1-7." },
  "ch1.desk.t1tl": { "ru": "The desk drawer", "en": "The desk drawer" },
  "ch1.desk.p1rm": { "ru": "Four brass dials.", "en": "Four brass dials." },
  "ch1.house.h4ll": { "ru": "Hall", "en": "Hall" },
  "ch1.house.l1st": { "ru": "To the study", "en": "To the study" },
  "ch1.house.l2fd": { "ru": "Front door", "en": "Front door" },
  "ch1.house.k1lk": { "ru": "Locked. The keyhole is small and brass.", "en": "Locked. The keyhole is small and brass." },
  "ch1.house.l6ck": { "ru": "Clock", "en": "Clock" },
  "ch1.house.c10k": { "ru": "The clock stopped at 4:17.", "en": "The clock stopped at 4:17." },
  "ch1.house.s7dy": { "ru": "Study", "en": "Study" },
  "ch1.house.l3th": { "ru": "Back to the hall", "en": "Back to the hall" },
  "ch1.house.l4dk": { "ru": "Desk", "en": "Desk" },
  "ch1.house.k2lk": { "ru": "The drawer has a dial lock.", "en": "The drawer has a dial lock." },
  "ch1.house.l5nt": { "ru": "A note", "en": "A note" }
}
```

### `story/locales/en/ch2.json`

```json
{
  "ch2.archive.p4pr": { "ru": "The archive smells of old paper.", "en": "The archive smells of old paper." },
  "ch2.archive.c0nt": { "ru": "I knew I could count on you.", "en": "I knew I could count on you." },
  "ch2.archive.w0rd": { "ru": "Let us see what your word is worth.", "en": "Let us see what your word is worth." },
  "ch2.archive.t3ll": { "ru": "Tell her the truth", "en": "Tell her the truth" },
  "ch2.archive.q01t": { "ru": "Keep quiet", "en": "Keep quiet" },
  "ch2.truth.th4k": { "ru": "Thank you for telling me.", "en": "Thank you for telling me." },
  "ch2.silence.d0ne": { "ru": "Then we are done here.", "en": "Then we are done here." }
}
```

## Common mistakes

| Mistake | What the gate prints | Fix |
|---|---|---|
| A free chapter includes a file of a paid chapter (`INCLUDE ../ch2/notes.ink` in `ch1/main.ink`) | `ink/include` twice: the file is outside `ch1/` and `common/`, and "free chapter ch1 includes a file of paid chapter ch2; it would compile into the public JSON (principle 0)" | keep each chapter's text in its own directory; shared declarations go to `common/globals.ink` |
| A new line without an ID | `id/missing` | `--fix-ids`, then `--sync-locales`, then fill `en` |
| An ID after `]` on a choice | `id/missing`, `tag/after-choice-bracket`, `loc/orphan-en` | move the ID inside the brackets, then run the tools |
| Inline logic, `{g_trust_ally}` in a line | `text/inline-logic` (and `loc/stale-en`, since the text changed) | write whole alternative lines in a conditional block |
| A deleted line, its en entry left | `loc/orphan-en … retire it` | append the ID to `retired-ids.txt`, delete the entry |
| A meta text copied into ink or a locale table | nothing at `story` time; the build's leak scan fails once such a text of 12+ code points is in the built app | meta texts live only in `story/meta.json` |
| Only short meta texts | nothing at `story` time; `npm run build` fails with `meta-empty` | at least one meta text of 12+ code points |
| A blank line inside a yield block | `yield/shape` and `ink/forbidden` | `-> DONE` on the line right after the tag |
| A world key misspelt, a fourth hint, or a world text without a valid ID | `world/schema`, `world/hint-count`, `id/missing` or `id/format`, then graph errors and `loc/orphan-en … retire it` that follow from it | fix the world's error first; retire nothing. A text that had an ID gets that ID back by hand ([Fix the world's own error first](#the-world-file)) |

## Next steps

- [STAGING-DSL.md](STAGING-DSL.md) - every tag, the batch order, the asset and preload rules, the full lint table.
- [FEATURE_MAP.md](FEATURE_MAP.md) - where each part of the story tool and the game lives.
- [ARCHITECTURE.md](ARCHITECTURE.md) - why paid chapters, hints and meta texts never reach a free build.
- Before a release, run `npm --prefix client run story -- --strict` and `npm --prefix client run build`.
