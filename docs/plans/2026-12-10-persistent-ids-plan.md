# Plan: persistent unique integer ids for everything referable

Written 2026-12-10 on viewer-refinement (after 6f0feb03). The goal: every referable thing in a scene (scene nodes, B-rep rows, mesh faces and lines) has an integer id that is unique, never reused, and kept across our own save and load and across our own edits, so references to them (view links, recordings, selections, a future kernel's operation history) can be persistent within one scene's life. How other open source CAD systems name faces, edges and vertices persistently is surveyed in the appendix.

<!--typst-begin-exclude-->
Contents:

* [Scope and caveats (the user's)](#scope-and-caveats-the-users)
* [Where ids are today (findings)](#where-ids-are-today-findings)
* [Decisions to make (each to the user, one at a time)](#decisions-to-make-each-to-the-user-one-at-a-time)
* [Decided (the user)](#decided-the-user)
* [Steps](#steps)
* [Tests and checks](#tests-and-checks)
* [Appendix: persistent naming in open source CAD](#appendix-persistent-naming-in-open-source-cad)
<!--typst-end-exclude-->

## Scope and caveats (the user's)

- **Within one scene's life:** a file imported once, then healed, edited by our own (future) kernel operations, and saved and loaded in our own format (`2026-12-10-scene-format-evaluation.md`: the lean is JSON plus raw buffers in a zip container).
- **Importing a foreign file again** (taken up since, in `2027-01-01-persistent-references-plan.md`, which replaces this caveat) (STEP or any other format) is not expected to give the same ids as the first import: CAD systems renumber on every export, and even the same file read again gets ids only as stable as the importer's rules. Mitigation: avoid workflows that import a file again. Best-effort topological matching of a new import against an old one is possible in principle but is not part of this plan, and is to be avoided if at all possible.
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

1. **The scope of uniqueness.** Decided (b): "Decided (the user)", below.
2. **What the first ids are.** Decided (a): "Decided (the user)", below.
3. **Where the counter lives.** Decided (a): "Decided (the user)", below.
4. **Ids for mesh-only parts.** Decided (a): "Decided (the user)", below.

## Decided (the user)

- **Ids per part** (decision 1, the user, 2026-12-13): a B-rep row's id is unique within its part's model; parts and scene nodes (components, placements, materials, layers) have scene-wide ids of their own; a reference to a row is (part id, row id), plus the placement path where a part is placed more than once. Workers healing and meshing a part need nothing from outside it, so a part's bytes (its mesh cache key, its analysis buffer's tie) don't depend on the rest of the scene; merging offsets part and node ids only. Alternatives:
  - (a) scene-wide, one counter for every id, with a live counter shared by the workers (`SharedArrayBuffer` and `Atomics`, or messages to the main thread): ids would depend on the workers' timing, breaking same-input-same-bytes and moving cache keys, and the browser needs cross-origin isolation for shared memory, which GitHub Pages can't set;
  - (a) with deterministic blocks of ids reserved per part: gaps, a rerun where a part exhausts its block, and a part's bytes depending on its place in the scene.
- **The source's ids first** (decision 2, the user, 2026-12-13): rows keep the source's ids (STEP `#` numbers, as today), and each part's counter starts above the file's largest `#`. Meshes, colours, diagnostics, the viewer's names and paths, and people keep seeing STEP ids; step-export keeps writing rows under them. Under ids per part, an entity reached by two parts' shape representations gives a row in each part with the same id, which is no collision (references carry the part id). Alternative:
  - (b) number every row ourselves, densely from 1 per part, keeping the source's id beside each row (a second column, or the copy table's role widened): one meaning for an id whatever the source, but every consumer that shows or keys by STEP id (viewer paths and saved links, recordings, colours, diagnostics, step-export) moves to the source column.

- **The counter in the B-rep buffer** (decision 3, the user, 2026-12-13): a next-id column in the buffer's `part` row; the scene-wide counter for parts and scene nodes lives in the scene. The counter travels with the buffer (to workers, through cad-heal and the backends, into our zip format and the JSON dump), so code holding only a buffer makes fresh ids without reusing a retired one. A layout change (cad-brep's `layout.ts`, the generated C headers, a version bump every reader checks); each edit of a buffer raises the counter, and validateBrep checks every id is below it. Alternative:
  - (b) the counter beside the buffer, in cad-scene's `Part` (`part.nextId`), passed with the buffer to workers and healing and returned with their results: no layout change, the buffer's bytes as they are, but every tool taking a bare buffer (cad-heal, step-export, `BrepBuilder`, a JSON dump, a third party) needs the counter passed separately, a buffer alone can't stop a retired id's reuse, and our zip format writes the counter as a field of its own beside each part.
- **Mesh-only parts' ids from a counter too** (decision 4, the user, 2026-12-13): a mesh-only part's faces and lines (glTF, 3MF, three.js, AP242 tessellated) get persistent ids as B-rep rows do: the source's where it has them (AP242's `#`, our extras' written ids), else from the part's counter above them, unique in the part and never reused; the counter in the scene's `Part`, since such a part has no B-rep buffer. Picks, paths, colours and diagnostics address a mesh-only face as a B-rep face; code that indexes a face by its id (the viewer's paths for imported meshes and their saved links, the importers' tests) moves to looking it up. Alternative:
  - (b) places as ids (0, 1, 2...; lines none), a mesh-only part's face ids positions rather than persistent ids, persistent ids only for B-rep rows and scene nodes: no change to the importers, the viewer or saved links, but such a face can't be referred to across edits (one dropped or added renumbers the rest), two rules for ids by kind of part, and id 0 legal there and not in a B-rep.
- **Ids only for what the source names or partitions** (decision 5, the user, 2026-12-24, narrowing decision 4 and replacing the round trip's "an edge gets an id as soon as it's made"): a mesh-only part's faces and lines have ids (and the viewer's tree nodes) only at the level its format partitions the mesh (glTF primitives, 3MF colour groups, STL solids, OBJ groups and materials, AP242 tessellated faces; a line or points object the source holds), never per triangle, segment or point. Mesh-made edges on B-rep parts (a backend's seam, a bare surface's boundary, any edge no model row names) are not referable: no id, no tree node, no path, no pick of their own; the viewer doesn't draw them by default (a setting shows them) and draws them unlike B-rep edges (gray where those are black). Alternatives:
  - (a) every mesh-made edge given an id from the model's counter as it's made (as built on t2-edge-ids): pickable and kept on a round trip, but ids made per mesh collide between a part's meshes (rendering, analysis, the file's), or depend on the order the meshes were made if one counter serves them all.
  - (b) faces and lines of mesh-only parts numbered at any level the mesh offers: finer references, but a mesh without partitions gives a node per triangle or segment.
- **The counter never lowered, re-healing included** (decision 3's rule, the user, 2026-12-13): healing a healed model again (with other options) keeps the counter the first healing raised, so an id once given is never given to another row. Since healing works on the current model (`docs/plans/2026-12-14-current-model-healing-plan.md`, the user, 2026-12-13), nothing restores an older model, so this holds without anything done for it; cad-heal's tests still compare a healing again with healing afresh by `freshIdsApart` (`test/util.ts`). The mesh cache keys a request by the model's bytes (tess-cache's `cacheKey`), so a re-healed model misses where it hit before; that's right as well as acceptable, since meshes carry face ids and a hit would label faces with the other model's fresh ids. Alternative:
  - (a) re-healing restores the source's counter (the analysis keeping it), so healing a healed model gives the bytes healing its source gives: re-healing stays a pure function of the source and its options, and the cache hits as before; but a fresh id the first healing gave may go to a different row the second time (where other options' fixes make other rows), so a selection or reference kept across the re-heal would name another entity, the reuse the counter exists to prevent.

## Steps

1. **Measure first:** over the corpus (`third_party.txt`, the demos), count rows with id 0 by table and why; count STEP entities that reach two parts (decision 2); count fresh ids that collide across parts today. A corpus check of its own, kept, so the counts are watched afterwards (it should end at zero rows without ids, zero collisions).
2. **The counter** (after decisions 1 and 3): a never-decreasing next id, `u32`, an error (not a wrap) on exhaustion, in the buffer's `part` row. Every site that makes a row takes its id from it: `BrepBuilder`'s fresh ids (replacing `firstFreshId`'s default of max + 1); the canonical form's rows made without a source (rule 3's poly loop sides and their line curves); the importer's rows with no STEP entity of their own (a curve-bounded surface's vertices and coedges, from its boundary curves; the second and later shells a declared shell comes out as by topology, each with a copy row whose source is the declared shell); cad-heal's (`coincident.ts`, `mendTouches` and every fix that makes a row: the p-curves it fits, the vertices its topology fixes make, split pieces with copy rows). ids_corpus's first log (before this step) has the rows without ids that these sites make: 2D curves and vertices from healing; vertices and coedges of curve-bounded surfaces and a split shell from the importer. After this step it reads zero rows without an id, and validateBrep holds it as an invariant: a row of a table with an id column whose id is 0, or not below the counter, is an error with a code of its own, so a new row-making site that forgets fails a test. Done in two parts: first without the layout change (cad-brep's `withFreshIds`, applied at the builder's `finish` and at healing's exit, from `firstFreshId`; an item given no id takes its row's, as the importer gives it, since backends report an item by its id, else its row's; `brep.noId`, an error), then the column, which `withFreshIds` and the builder take their next id from.
3. **Ids for every referable row:** curves, surfaces, vertices, edges, coedges, loops, faces, shells, bodies, items; `faceUse` and `member` stay without (references to them go through the face and the shell). validateBrep: every such row has an id, unique (in the scope chosen), and below the counter. As built: unique across the part's tables, but an item carrying the id of the row it refers to (as the importer gives it), so an id alone names a row within its part, as a copy row's does; a second row with an id is `brep.duplicateId`, an error, found by one sort of the part's ids rather than a hash keyed per row. Test fixtures that numbered each table from 1 were renumbered.
4. **Scene node ids:** an `id` on components, placements (occurrences and part references), parts, materials and layers, from the counter at import; `sources` stays beside it as the provenance. cad-scene's validation checks them like the rows'. As built: one counter for every node kind (`Scene.nextId`), so a node's id is unique whatever its kind; importers (step-import, glTF, 3MF) and `SceneBuilder.finish` give the ids in one pass at the end (`giveSceneIds`, scene-ids.ts), keeping ids already given and raising the counter above them; `leafParts` gives a leaf's placements their occurrences' ids, `rigidPlacements`' copies (components, their placements, stretched parts) take fresh ids where the scene has a counter, and a part stretched in place keeps its own. `validate` (`sceneProblems`: `idMissing`, `idInvalid`, `idDuplicate`, `idPastCounter`) checks that every node has an id below the counter where the scene has one, and always that an id present is valid and unshared (one sort). Our extras don't carry the ids yet: writing them and reading them back (the counter above them) is step 5's. Decided (the user, 2026-12-19): the id optional in the types (`id?: number`), importers and SceneBuilder giving every node one and validate making a node without one an error, so hand-built scenes keep working; a scene without a counter is one built by hand, its ids not required. Rejected: the id required in the types (every site that makes a node changed: 27 in the library, about 259 in tests and corpus checks, 17 in kerne-gui).
5. **Importers:** step-import (decision 2), glTF, three.js and 3MF (decision 4; with our extras, the written ids as they are, the counter above them), AP242 tessellated faces. As built so far: our extras (glTF, and 3MF with an item per placed part) carry every written node's id (components, occurrences, parts, placements; materials by index in the scene's extras) and the counter, read back as written, nodes the file adds numbered above it; files without our extras, and 3MF as components (no tree), numbered afresh. AP242 tessellated faces, edges and curves keep their STEP ids. Mesh-only parts' faces and lines from files without ids, and the derived edges the AP242 importer makes without one, get decision 4's counter per part with the viewer's step 10, in one change, so the viewer's links to faces move once. As built on t2-mesh-ids (to land with step 10): the counter `Part.nextId` (a part without a B-rep model), given by cad-scene's `giveMeshIds` at every importer's end (glTF, 3MF, STL, OBJ, step-import's tessellated parts): ids the source has kept, the rest from the counter above them and above `firstFreshId`; faces first (importers number them from 1 in their order, a mesh of triangles in no face given one), then edges, curves and points, so a file without ids has its faces 1 to n, position + 1, and its lines after them; our extras carry the counter (`partNextId`); `validate` checks them (`meshIdMissing`, `meshIdInvalid`, `meshIdPastCounter`, `meshIdShared`: unique across kinds within the part, a kind repeating an id allowed). Under decision 5: edges of mesh-only parts keep the source's id or none (AP242's derived edges none), a glTF line or points primitive takes one id, OBJ's lines and points one per group and material; mesh-made edges on B-rep parts have none, and `meshIdMissing` is for faces, curves and points only.
6. **Edits keep ids:** the rule cad-brep's README already states ("Editing a part in a scene"), enforced: a surviving row keeps its id; a split's first piece keeps it and the others get fresh ids with copy-table rows (as healing's splits do now); a removed row's id is retired, never reused (the counter never decreases). Healing's fixes checked against it, each with a test; the future kernel operations held to it. As built so far: cad-brep's `idEdits(before, after)` lists how an edit breaks the rule (the counter lowered; an id below the old counter that its table didn't have: a retired one given again, or one moved from another table; a fresh copy row of nothing there was), an item holding its row's id left out, one with any other id held to the rule, so an item keeping a row's id once it names another row (edgeSew's loose faces' items, once each named its face's body, found by the corpus, not the fixtures, whose items had ids of their own) is said; enforced in tests only (no call at healPart's exit): cad-heal's fixtures healed with each fix alone and all together, no problems asserted, and each fix shown to act on some fixture.
7. **Our own format** (the zip container; in the backlog with the format itself, `docs/backlog.md`, "Formats"): writes the counter and every id, reads them back exactly; a round-trip test (`read(write(s))` deep-equal) covers them. Loading never lowers the counter.
8. **Merging:** loading a second file into a scene offsets all its ids (rows in its B-rep buffers through `writeBrep`, mesh face and line sources, copy tables, scene node ids, `sources` untouched) above the scene's counter, then raises the counter. Renumbering changes the models' bytes: their analysis buffers' hash tie is made again (or the analysis renumbered too), and the mesh cache misses (or the cached results renumbered alike). As built, by decision 1 (ids per part): only scene node ids are offset (`appendScene`, cad-scene's append.ts); B-rep rows', meshes' and copy tables' ids are their part's own and stay, so no model's bytes change.
9. **step-export:** writes rows under their ids as now; under scope (a) there are no collisions left to renumber. As built, under ids per part (decision 1) two parts may still hold one id, and a STEP file's numbers are one space: the first part written keeps it and the others' rows take new numbers past the largest, as before (step-export's `stepIds`), deterministically by the writing order. Entities without ids (points, directions) stay the writer's own.
10. **The viewer:** paths below a part name every face, edge, curve, point and vertex by id (no more `edge:2` by position); scene nodes could be named by id too in our own format's files (a path form of their own, beside today's names, which foreign files still need). Ties in with the backlog item for stale paths (`packages/kerne-gui/docs/dev-notes.md`: a file hash and a path rules version in saved paths). As built (with t2-mesh-ids): the viewer's detail paths were already `<kind>#<source>`, so with every importer giving ids (step 5) mesh-only parts' faces, edges, curves and points are named by id with no change to the path rules; `<kind>:k` remains only for a mesh made without the importers. A path saved before that named a mesh-only face by its number in the file (`face#k`) lands on the face whose id is k, usually another; by decision, no mapping and no path rules version (the code is alpha). Scene nodes by id: not done.
11. **Docs:** cad-brep's README (ids: every row, the counter, the scope), cad-scene's (node ids, merging), cad-heal's (fresh ids from the counter), each importer's, CLAUDE.md's Decisions if the scope becomes one of them.

## Tests and checks

- Unit tests per step, expectations written independently: ids unique and present in every table after import, canonicalization, healing and merging; the counter above every id; a removed row's id never given again (an edit that removes the largest, then one that adds).
- Planted bugs: the counter reset to max + 1, a fresh id taken twice, a merge offset left out of one table, a canonical row left without an id.
- The corpus check from step 1, its log committed.
- The viewer's browser check for paths by id.

## Appendix: persistent naming in open source CAD

A survey made on 2026-11-14, before this plan, of how open source CAD systems keep references to faces, edges and vertices across rebuilds. Web research only: no code was built or run. Items marked (unverified) rest on one secondary source.

### FreeCAD (realthunder's element map, merged for 1.0, Nov 2024)

- Every shape carries a tag (the owning object's ID) and an optional element map from mapped names to `Face3`, `Edge7` and the like. Many names may map to one element; each name maps to one element.
- Names come from OCCT's `BRepBuilderAPI_MakeShape` history, in four passes: 1. names of unchanged elements are copied; 2. modified and generated elements are named from their sources, `<src>;:M<i>` or `;:G<i>`, with further sources in brackets, an opcode (`FUS`, `XTR`, `FLT`...) and `;:T<tag>:<len>:<type>`; 3. unnamed children of named parents become `<parent>;:U<i>`; 4. unnamed parents whose children are all named become `<child>;:L(<children>)`. Example: `Edge2;:G1(2_Edge3:2,3_Edge4:2);XTR;:T1:4:F`.
- Names grow with history, so they're hashed segment by segment through a per-document `StringHasher` (`#a8;:M#a7;RFI;:T2:2:F`).
- A link (`PropertyLinkSub`) stores both the mapped name and the plain one (`Face10`). On recompute it looks up the mapped name and rewrites the plain one. Files stay readable by older versions.
- Sketch geometry has persistent IDs, so faces of pads are named from sketch edges.
- Limits, from its own docs:
  - Splits are numbered in OCCT's reporting order.
  - Recovering a lost name (`getRelatedElements`) is a heuristic that needs the user.
  - Deep history works poorly.
  - About 30% slower recompute and 27% larger files on one test.
  - Fillets and chamfers are still the weak spot; FreeCAD 1.1 is still fixing regressions in this code.
- Sources: https://github.com/realthunder/FreeCAD_assembly3/wiki/Topological-Naming, https://github.com/realthunder/FreeCAD_assembly3/wiki/Topological-Naming-Algorithm, https://wiki.freecad.org/Topological_naming_problem

### SolidCraft (tangency-labs/solidcraft, Rust)

- Its first scheme was geometric: matching sample points, with split pieces numbered by their centres. It was replaced because it silently reattached references after splits, merges and shrinks.
- The kernel now reports per-operation history (`crates/kernel/src/history.rs`): each result face's origins and how it changed (kept, trimmed, split, merged, blend), and each edge's origin edge or the faces whose meeting made it.
- `crates/doc/src/lineage.rs` and `history_names.rs` compose these into readable, feature-scoped names:
  - `F<feature>:side:<sketch curve>`, `:start`, `:end`;
  - `F<f>:blend(<edge>)`, `F<f>:inner(<face>)`;
  - pattern copies `<name>@F<pattern>.<instance>`;
  - faces of a linked part `F<import>:link:<digest>`, the digest a hash of the face's name in the source part; a linked STEP file's faces are numbered, the numbers carried across its revisions by geometry (`2027-01-01-persistent-references-plan.md`).
- **Splits and merges:**
  - Pieces of a split face are told apart by their neighbours, as in `F2:top#[F2:side:l4,F4:side:l4]`. Failing that they get ordinals `#k`, marked unverified.
  - A merged face takes the common parent's name and keeps the others as aliases.
  - Edges are named `<faceA>|<faceB>`, with `~k` when the same pair meets more than once. Lumps are ordered by their least face name, not the kernel's order.
- **Resolution** (`name_lookup.rs`): exact name, then the single face answering by merge or as a bounded piece, then the piece nearest the stored point (reported), else lost.
  - Since PR #9567 a lost reference asks the user to reselect, instead of falling back to geometry.
  - An edge resolves as the one edge between its two resolved faces.
- **Open problems, PR #7990** (a design proposal accepted as plan of record, partly built by 2026-11-06):
  - Lineage fallback: search only the faces the reference's own feature made.
  - A suppressed maker means the pick waits, not that it's lost.
  - Structured names instead of strings, which today break on `|` and grow with every split.
  - Ordinals from the feature's definition instead of the kernel's face order. Extrude caps named `bottom#k` resolve differently under truck and SMLib (#5198).
  - A split pick resolving to all its pieces.
  - Body identity apart from display name.
  - Count every resolution by class (exact, merged, pieces, lineage, geometry, lost) and drive "geometry" to zero. One measurement: of 60 later features after an insert, 0 exact, 19 by position, 25 refused, 16 silently wrong.
- Their test: every name a corpus design stores still resolves, and two builds name alike.
- Sources: https://docs.solidcraft.io/dev/naming.html, https://github.com/tangency-labs/solidcraft/pull/7990, ROADMAP.md, CONTRIBUTING.md

### Others

- **SolveSpace:** each group has a `remap` table from (source entity, copy tag) to a handle, made once and kept across regenerations (`Group::Remap`). Tags include `REMAP_TOP`, `REMAP_BOTTOM`, `REMAP_LINE_TO_FACE`, `REMAP_PT_TO_LINE` and pattern copy numbers. Generated entities have stable IDs by construction, but only those derived from sketch entities. B-rep faces of booleans aren't referable, and there are no fillets. This is naming by generation rule, not by history.
- **Dune 3D:** SolveSpace's model with OCCT solids. Sketch-level references are SolveSpace's remap. Fillet and chamfer groups store `std::set<unsigned int> m_edges` (`group_local_operation.hpp`), which are plain edge indices.
- **SALOME SHAPER** (on OCCT's OCAF `TNaming`): results stored as `TNaming_NamedShape` evolutions (primitive, generated, modify, delete). A selection is stored as a small expression (`Selector_Algo`):
  - primitive (found on a label);
  - modification of base shapes;
  - intersection of higher-level shapes (an edge as faces' intersection);
  - filter by neighbours;
  - weak name (a geometric index, the last resort);
  - container.
  - Names are strings (`Selector_NameGenerator`) and appear in Python dumps.
  - It's the closest open implementation of the academic approach. https://docs.salome-platform.org/latest/tui/SHAPER/Selector__Algo_8h_source.html
- **OCCT `TNaming`/`TNaming_Selector`:** that underlying machinery, available to any OCAF application. FreeCAD doesn't use it.
- **Zoo KCL** (language open, engine closed):
  - References are explicit in code. Tags on sketch segments name the side faces they sweep, `tagStart`/`tagEnd` the caps, and `tag = $f` names a face a feature makes.
  - An edge is named by its adjacent faces (`sideFaces = [...]`) or by `getOppositeEdge`, `getNextAdjacentEdge`, `getCommonEdge`.
  - The user does the naming, so the program text is the persistent reference.
- **build123d / CadQuery:** no stored references. Edges are selected by geometric query (`>Z`, sort and filter) or by history of the last operation (`Select.NEW`, `Select.LAST`, `new_edges`). Their stance is that code with queries avoids the problem.
- **Others:**
  - OpenSCAD and BRL-CAD are CSG with no face references.
  - SALOME GEOM uses sub-shape indices.
  - Fornjot, CADmium and truck have nothing found. Fornjot has no fillets; CADmium (unverified) is dormant.
  - Ondsel's work was merged back into FreeCAD.

### Literature the open implementations follow

- Kripac 1997, the Topological ID System (Autodesk's).
- Capoyleas, Chen, Hoffmann 1996, generic naming in generative modelling.
- Marcheix & Pierra 2002, persistent naming of shells.
- Bidarra et al. 2005, the case for persistent parametric entities over topological references.
- Farjana & Han 2018, a review of persistent identification mechanisms.
- Common pieces: name by creating feature plus a sketch or role identifier; name edges and vertices by their adjacent faces; tell split pieces apart by neighbours; geometric matching as the last, flagged resort.

### Bearing on kerne

- Imported STEP has no history, only entity IDs and names. The only persistent names it can offer are positional (face index in a part's model) or geometric digests, which is what SolidCraft does for linked designs.
- If B-rep operations come (booleans: CLAUDE.md, Decisions, Scope), the transferable design is:
  - kernel-reported history per operation (kept, modified, split, merged, generated from), not after-the-fact matching;
  - structured, feature-scoped names composed from it;
  - edges as face pairs;
  - neighbour qualifiers for pieces;
  - each resolution classed and reported as a diagnostic, never a silent geometric guess.

### SolidCraft in detail (source read at 2286194, 2026-11-14)

- Files: `crates/doc/src/persistent_name.rs` (grammar, typed values), `naming.rs` (edge and vertex names), `name_lookup.rs` (resolution), `solidcore-tess/src/mesher/mod.rs` (edge -> faces).
- Only faces have names of their own, kept or composed through history. Edge and vertex names are derived, worked out again on every evaluation from the face names and the topology.
- **Edges:** an edge is named by the names of the faces it bounds, sorted and joined with `|`. Each face appears once, so a seam or an open boundary names one face, and a non-manifold edge names three or more. Several edges with the same faces get `~k`, numbered by their tessellated centroids along the longest axis of their spread. That is geometric, and is reported as not verified.
- **Resolution:** an exact name first. Otherwise matching by faces, which considers only edges with exactly two faces, so a seam or boundary edge resolves by its exact name or not at all. A `~k` name with one candidate left is taken only when the stored point still lies on it.
- **Vertices:** named by the sorted names of their incident faces (all faces of all edges at the vertex), `~k` by position. Mesh bodies have none. A construction reference to a vertex also saves the names of the edges meeting there (format 28).
- **Else:** blend faces nest the rounded edge's name (`F5:blend(A|B)`); split pieces nest neighbour face names. Features are referred to by id (`F<n>`), sketches by id, sketch curves by id inside side-face names, profiles by sets of curve ids, and bodies by display name (#5308 open).
