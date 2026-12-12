# Plan: persistent unique integer ids for everything referable

Written 2026-12-10 on viewer-refinement (after 6f0feb03). The goal: every referable thing in a scene (scene nodes, B-rep rows, mesh faces and lines) has an integer id that is unique, never reused, and kept across our own save and load and across our own edits, so references to them (view links, recordings, selections, a future kernel's operation history) can be persistent within one scene's life.

## Scope and caveats (the user's)

- **Within one scene's life:** a file imported once, then healed, edited by our own (future) kernel operations, and saved and loaded in our own format (`2026-12-10-scene-format-evaluation.md`: the lean is JSON plus raw buffers in a zip container).
- **Importing a foreign file again** (STEP or any other format) is not expected to give the same ids as the first import: CAD systems renumber on every export, and even the same file read again gets ids only as stable as the importer's rules. Mitigation: avoid workflows that import a file again. Best-effort topological matching of a new import against an old one is possible in principle but is not part of this plan, and is to be avoided if at all possible.
- **Merging** two or more files (STEP, other formats, or our own) into one scene: the first file keeps its ids; the second and later get theirs reassigned as they're loaded (offset above the scene's counter). Doing such a merge again after any source file changed is not supported, as above.

## Where ids are today (findings)

- **B-rep rows** (cad-brep): a `u32` id column on `curve`, `surface`, `vertex`, `edge`, `coedge`, `loop`, `face`, `shell`, `body` and `item` (0: none). step-import fills them with the STEP entity's `#` number (`brep.ts`'s `id()`; a `#0` is an error). No id column on `faceUse`, `member`, the `part` row or the `pool`.
- **Rows without an id:** poly loops' sides (`canonical.ts` rule 3: line edges and their line curves made by `addLine`, id 0); any other row the canonical form or a source makes without a source entity.
- **Fresh ids,** in three places, none keeping a counter:
  - cad-brep's `BrepBuilder` (`firstFreshId`; default one above the largest id it was given). step-import passes the file's largest `#` + 1 (`largestIdOf`), the same for every part of the file. These number baked copies and rule 12's second halves.
  - cad-heal's `coincident.ts`: one above every id in that part's model, its copy table included.
  - The copy table (`copy`: fresh id, source id, instance path) records every fresh id's source, so `brepSourceOf` shows people the original.
- **Consequences:** fresh ids are unique within a part only (every part of a file starts its fresh ids at the same number), and can be reused (a new fresh id is one above the largest present, so removing the row with the largest reuses its number).
- **Scene nodes** (cad-scene): components, placements (occurrences, part references), parts, materials and layers have no id of their own: `sources` (a list of `{ format, id }`, the STEP entities they came from) and their place in the scene's arrays.
- **Meshes:** `Mesh.faces[].source` and edges', curves' and points' `source` (or `null`) are the B-rep's face and edge ids where there is a B-rep; AP242 tessellated faces' STEP ids.
- **Other importers without our extras** (glTF, three.js, 3MF): faces numbered 0, 1, 2... within each part, edges and curves `source: null`, scene nodes' `sources` empty (3MF: its objects' and materials' resource ids). With our extras, the written ids come back as they were.
- **step-export** writes each row under its own id where that number is still free in the file, else a new number above the largest; entities without an id (points, directions, the rows above) get new numbers on every export.
- **The viewer** picks by ids of its own, made again for every picking pass (`pick-ids.ts`: placements depth-first, faces by their place in the mesh, items by their place in their object); the model's ids are only for names (`edge #12`) and paths (`faces/face#78`; an edge without an id is `edges/edge`, several `edge:2`, `edge:3` by their place).

## Decisions to make (each to the user, one at a time)

1. **The scope of uniqueness.**
   - (a) Scene-wide: one counter for the scene; every id unique across all parts and scene nodes. A reference is one number (plus the placement path where a part is placed more than once). Merging is one offset. But parts are healed and edited in parallel in workers, so fresh ids need coordinating: a block of ids reserved per job, its unused rest left as a gap (or returned), or rows numbered in the worker and renumbered after (which changes the model's bytes, so its analysis buffer's hash tie and the mesh cache key move with it).
   - (b) Per part: ids unique within a part's model, each part (and scene node) with a scene-wide id; a reference is (part id, row id). Workers need nothing from outside the part. Merging offsets only part and node ids. Two numbers in every reference.
2. **What the first ids are.**
   - (a) Keep the source's ids as the first ids (STEP `#` numbers, as today), the counter starting above the file's largest: meshes, colours, diagnostics and people keep seeing STEP ids. Needs a check that no STEP entity lands in two parts (two shape representations sharing an entity would give two rows one id; under scope (a) that's a collision).
   - (b) Number everything ourselves, keeping the source's id beside each row (a second column, or the copy table's role widened). Clean uniqueness; every consumer that shows or keys by STEP id changes.
3. **Where the counter lives:** in the scene (scope (a)), or in each B-rep buffer's `part` row plus the scene for scene nodes (scope (b)); a layout change either way (cad-brep's `layout.ts`, the generated C headers, every reader's version check).
4. **Ids for mesh-only parts** (glTF, three.js, 3MF, AP242 tessellated): faces and lines numbered from the counter at import, in place of 0, 1, 2... and `null`.

## Steps

1. **Measure first:** over the corpus (`third_party.txt`, the demos), count rows with id 0 by table and why; count STEP entities that reach two parts (decision 2); count fresh ids that collide across parts today. A corpus check of its own, kept, so the counts are watched afterwards (it should end at zero rows without ids, zero collisions).
2. **The counter** (after decisions 1 and 3): a never-decreasing next id, `u32`, an error (not a wrap) on exhaustion. `BrepBuilder` takes it (replacing `firstFreshId`'s default of max + 1); cad-heal's `coincident.ts` takes it instead of computing `top + 1`; the canonical form's new rows take fresh ids from it (poly loops' sides and their curves, and any other row made without a source).
3. **Ids for every referable row:** curves, surfaces, vertices, edges, coedges, loops, faces, shells, bodies, items; `faceUse` and `member` stay without (references to them go through the face and the shell). validateBrep: every such row has an id, unique (in the scope chosen), and below the counter.
4. **Scene node ids:** an `id` on components, placements (occurrences and part references), parts, materials and layers, from the counter at import; `sources` stays beside it as the provenance. cad-scene's validation checks them like the rows'.
5. **Importers:** step-import (decision 2), glTF, three.js and 3MF (decision 4; with our extras, the written ids as they are, the counter above them), AP242 tessellated faces.
6. **Edits keep ids:** the rule cad-brep's README already states ("Editing a part in a scene"), enforced: a surviving row keeps its id; a split's first piece keeps it and the others get fresh ids with copy-table rows (as healing's splits do now); a removed row's id is retired, never reused (the counter never decreases). Healing's fixes checked against it, each with a test; the future kernel operations held to it.
7. **Our own format** (the zip container): writes the counter and every id, reads them back exactly; a round-trip test (`read(write(s))` deep-equal) covers them. Loading never lowers the counter.
8. **Merging:** loading a second file into a scene offsets all its ids (rows in its B-rep buffers through `writeBrep`, mesh face and line sources, copy tables, scene node ids, `sources` untouched) above the scene's counter, then raises the counter. Renumbering changes the models' bytes: their analysis buffers' hash tie is made again (or the analysis renumbered too), and the mesh cache misses (or the cached results renumbered alike).
9. **step-export:** writes rows under their ids as now; under scope (a) there are no collisions left to renumber. Entities without ids (points, directions) stay the writer's own.
10. **The viewer:** paths below a part name every face, edge, curve, point and vertex by id (no more `edge:2` by position); scene nodes could be named by id too in our own format's files (a path form of their own, beside today's names, which foreign files still need). Ties in with the backlog item for stale paths (`packages/kerne-gui/docs/dev-notes.md`: a file hash and a path rules version in saved paths).
11. **Docs:** cad-brep's README (ids: every row, the counter, the scope), cad-scene's (node ids, merging), cad-heal's (fresh ids from the counter), each importer's, CLAUDE.md's Decisions if the scope becomes one of them.

## Tests and checks

- Unit tests per step, expectations written independently: ids unique and present in every table after import, canonicalization, healing and merging; the counter above every id; a removed row's id never given again (an edit that removes the largest, then one that adds).
- Planted bugs: the counter reset to max + 1, a fresh id taken twice, a merge offset left out of one table, a canonical row left without an id.
- The corpus check from step 1, its log committed.
- The viewer's browser check for paths by id.
