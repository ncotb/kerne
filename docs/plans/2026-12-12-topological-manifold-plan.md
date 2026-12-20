# Manifold meshes by topology, not by a weld

A work plan (after 0.5.0). The user approved the direction on 2026-12-12; the decisions marked below are still theirs. No library is imported and nothing here is specific to any one consumer: the aim is that a mesh in memory says, by data, which of its vertices are one point, so that "manifold" is a property of its index topology rather than the answer of a check that welds by position.

<!--typst-begin-exclude-->
Contents:

* [The problem](#the-problem)
* [The representation](#the-representation)
* [Steps](#steps)
* [Decisions for the user](#decisions-for-the-user)
* [Not in this plan](#not-in-this-plan)
<!--typst-end-exclude-->

## The problem

A mesh in memory (`Mesh`, `TessellationResult`) is split at every face boundary: each face has its own vertices, with its own surface normals, so a cube is 24 vertices and, as an index buffer, six disconnected squares. Split vertices are right for shading and for single-index formats (glTF, three.js, GPU buffers). But every "is it manifold, is it closed" answer today comes from welding by exact position first: cad-scene's `weld` (mesh.ts) behind `manifoldProblems`, the open edges (open-edges.ts), the records (records.ts), orientation (orient.ts), the 3MF exporter, and the viewer's closure test (kerne-gui closure.ts). So:

- a consumer that judges manifoldness from the index buffer alone (booleans, remeshers, half-edge structures) sees our closed parts as open;
- a check that welds can't tell a mesh whose faces share points by construction from one that is closed only because positions happen to coincide;
- the topology the tessellator knew (which boundary points are the same edge sample) is thrown away and recovered by comparing floats.

## The representation

A new optional field on `Mesh` and on `TessellationResult`, the same in both:

- **`splitOf?: Uint32Array`**: one entry per vertex, the index of the vertex it is a split of (its class's representative, which stands for the point). A vertex that stands for itself maps to itself.
- **Invariants:**
  - idempotent: `splitOf[splitOf[i]] === splitOf[i]`;
  - each class's representative is its smallest index, for determinism;
  - every vertex in a class has exactly the same position (the same float32 bits, -0 and 0 as one);
  - vertices in one class may differ in every other attribute (normal, face).
- **Three states, by which fields are present:**
  - `splitOfBy` and `splitOf`: classes computed, and some vertex is a split of another;
  - `splitOfBy` without `splitOf`: classes computed and every vertex its own (the identity), not stored to save memory; a producer that finds no splits drops the array and keeps `splitOfBy`;
  - neither: unknown (rare; consumers that need topology then weld by position as today, said in data).
- **On `TessellationResult`, required:** every Tessellator, ours or one plugged in through the public interface, returns the classes: `splitOfBy` is required in the type and `splitOf` present unless the identity. Only `Mesh`, which imports produce too, has the unknown state.
- **`splitOfBy?: 'topology' | 'position'`**: how the classes were made, a field beside `splitOf`. `topology` means from the model: the tessellator's knowledge of edge and vertex samples, or the join's pairing. `position` means by welding exact positions, for meshes without a model (imports).
- **What it gives:** the merged topology is `splitOf[indices[k]]` for each corner, from which any consumer derives what it needs (pairs of vertices to merge, a welded index buffer, a half-edge structure) in one linear pass.
- **Scale:**
  - one `Uint32Array` the length of the vertex count: no `Map` or `Set`, no `number[]`;
  - built in linear time, and in the pool's workers wherever the mesh is made there;
  - the topology checks over the merged indices use cad-scene's `KeyIndex` or a sort of typed keys, as the edge checks do now.

## Steps

Each step with tests written independently of the code (expected classes worked out by hand on small models: a cube, a cylinder with its seam, a sphere with its poles, a part with a void, a sheet), mutation checks, and the gate.

### 1. The field and its helpers (cad-scene)

- **The type:** `splitOf?` and `splitOfBy?` on `Mesh` (three states); on `TessellationResult` `splitOfBy` required and `splitOf?` (absent only for the identity), part of the Tessellator contract; documented in cad-scene's README (Mesh's fields, the Tessellator interface) with the invariants. Every producer of a `TessellationResult` changes with it: tess-kerne, kerne-occt, kerne-smlib, `FallbackTessellator`, the pool's and the cache's tessellators, step-export's and kerne-cli's, and the test fakes (about 40 test files build results). Until a backend gives classes by topology (steps 2 and 5), its TypeScript layer welds by position (`position`), so the type holds from this step on.
- **A conformance test any Tessellator can run** (exported from cad-scene's tests for backends outside the repository): on the hand-worked models (cube, cylinder with its seam, sphere with its poles, a part with a void, a sheet) the result has `splitOfBy`, `splitOf` passes `checkSplitOf` (or is absent and the mesh has no coincident vertices to explain), and the closed models are closed by topology where `splitOfBy` is `topology`. Run on tess-kerne, OCCT, SMLib, the fallback and the pool.
- **Validation:** `checkSplitOf(mesh)` returns diagnostics as codes and data: not idempotent, a representative that isn't its class's smallest index, positions that differ within a class, out of range. Used by tests and by an opt-in debug check, not on every mesh.
- **Derived views, all linear:**
  - `mergedIndices(mesh)`: each corner's representative;
  - `mergePairs(mesh)`: the vertices that don't stand for themselves, with their representatives;
  - `topologyProblems(mesh)`: as `manifoldProblems`, but on the merged indices, with no weld.
  The `ManifoldProblem` codes are reused, with a field saying which notion answered (`by: 'topology' | 'position'`).
- **Carried through every mesh operation:** `scaleMesh`, `dropDegenerate`, `orientShells`, merging a part's meshes, slicing, transforms. An operation that renumbers vertices renumbers `splitOf`. One that can't keep it drops it, and says so in a diagnostic, not silently.

### 2. tess-kerne emits it by topology

- **The source of the classes:** a face's boundary points are samples of model edges (and model vertices), so two faces' points from the same edge sample, or at the same model vertex, are one class by construction.
- **How:** tess-kerne records each boundary point's edge and sample index (or its vertex) as it meshes, and builds `splitOf` from those keys in the module. The C API gains `tc_split_of` (a uint32 per vertex); the TypeScript layer passes it into the result.
- **Seams and poles:** a seam's two sides within one face are one class; a pole's points (a fan's apex, repeated per triangle where the face does) are one class.
- **Tests:** classes on the cube, cylinder, sphere and void part, worked out by hand. A planted bug that drops a seam's pairing, or pairs across a sliver's two edges, must fail them.

### 3. The join, zip and fill keep it

- **The exact join** (join.ts) pairs boundary samples across faces when it snaps them, so it merges their classes (the snap already moves them to one position). Where a result's classes are by position, the join's pairs are by topology but the rest aren't, so the result stays `position`.
- **The seam zip** (zip.ts) and **the sliver fill** (fill.ts) add points and triangles: each new point gets its class from the edge sample it was made from.
- **The per-face fallback's composites** (fallback.ts) renumber vertices from two results: classes are merged across the seam between primary and fallback faces by the join's pairing.
- **As built** (`splitAfterTouch`, `faceNeighbours` in split.ts): rather than threading each pairing out of the three repairs, each records the points it moved or added, and each such point is made one with the points at its exact position (after the move) in its own face or a face sharing a model edge with it. The repairs move a point only onto its partner's position, so this is the pairing; a whole-result weld is never made, so two shells touching at a point, or two faces meeting only at a vertex no edge joins, stay apart. The composites keep both sides' classes where both are by topology, and the seam between them is closed by the join's points moved there. Linear in the vertices, with the faces' neighbours in a `KeyIndex` of pairs. Then each class whose fans are of different faces is split per fan (`splitPerFan`: faces sharing an edge elsewhere can meet again at a point), as the mesh-slots plan's 2b asks.
- **T-junctions:** where one face's boundary has a sample its neighbour lacks, no class can close the edge. That's an open edge by topology, reported as such (a mesh with a T-junction is not manifold by index, whatever its positions). Count how often this happens before deciding anything (step 6).

### 4. The checks answer by topology

- **Topology first:** `manifoldProblems`' callers, the open edges, the records' boundary measures, orientation and the judge use `topologyProblems` and the merged indices where `splitOf` is present. They fall back to the position weld only where it's absent, saying which (`by`).
- **Where the two answers differ** (a mesh closed by position but open by topology, from coincident points the model didn't pair, or the reverse), that's a finding: a diagnostic with code and data. The corpus check in step 6 counts them.
- **The criteria:** crit-manifold and crit-oriented are judged by topology where `splitOf` is present (cad-scene's targets.ts and the README's table say which).
- **Two gaps target-always found** (cad-scene's dev notes, backlog; todo tests in cad-scene): a face wound against its neighbours isn't seen by the face records, since crit-manifold counts open edges and not misoriented ones (so the fallback isn't asked, and the shell check then fails the part under manufacturing); and crit-manifold is measured before the join, so a T-junction the join closes still sends the part to the fallback under manufacturing. This step closes both: misoriented edges counted in the records (`recordSewn` marking them), and crit-manifold judged on the mesh after the join.

### 5. The other producers and consumers

- **Backends:**
  - **OCCT and SMLib populate it in their wrappers** (the Tessellator contract), from data the wrappers already have, with no new backend call:
    - **kerne-occt** (`occt_tess.cpp`): each model edge's polygon on each adjacent face's triangulation (`PolygonOnTriangulation`, already read for the edges' polylines and angles) gives the edge's node indices in that face, and the face's first vertex maps them to the result's. The k-th nodes of an edge's polygons on its faces are one class (the wrapper already pairs them so for the edges' angles, where the counts agree); a model vertex's nodes are joined through the two edges of each face that meet there (a union-find over the vertices). Where an edge's polygons disagree in count, or a polygon is missing, its nodes are matched by exact position among that edge's faces only. A seam's two sides within one face and a degenerate edge's nodes the same way.
    - **kerne-smlib** (`smlib_tess.cpp`): each face's use of each model edge (`Side`: its boundary segments as vertex pairs of the face's mesh, by meshing) is already collected for the stitch; after the stitch, the vertices of an edge row's sides at the same position are one class, model vertices through the union-find as for OCCT.
    - Both are by topology: a position is compared only among the sides of one model edge, never across the part, so two shells touching at a point stay apart. The fallback, a plain weld of the whole result by position in the wrapper or its TypeScript layer (`position`), is what step 1 starts from; the join upgrades only the pairs it makes.
    - The kerne-occt wrapper is built on the lead's host (no OCCT build here); kerne-smlib's links here.
    - **As built, kerne-occt** (`occt_tess.cpp`'s `meshShape`, both routes; `occt_split_of`): rather than pairing the k-th nodes of an edge's polygons (which needs their counts to agree, and a seam's second polygon), each edge's polygon nodes on each adjacent face, and every vertex of those faces' meshes at one of their positions as output, are one class (a degenerate edge without a polygon: its vertex); positions compared only among an edge's faces. Built and checked on the lead's host. Its planted bugs all caught but one: the degenerate edge's fallback, as OCCT's mesher gives a meshed face's degenerate edges a polygon (every one on the test models and on 110 parts of 60 corpus files), so no test reaches it. The union-find's final flatten is proven by cad-brep's `hexPyramid` (in cad-scene's conformance checks), whose faces' order joins the apex's copies as two groups before one; it catches SMLib's too.
    - **As built, kerne-smlib** (`smlib_tess.cpp`, `smlib_split_of`): after the stitch, each model edge's sides' vertices at one position as output (single precision) one class, model vertices through the edges at them, as above. A face's own repeated points off its edges are left apart (a link for them changed nothing on a 60-file subset: manifold_corpus's edges apart within one face count them). With it SMLib's results are `topology`; cad-brep's `cornerSquares` (two faces of one open shell touching at a corner, which SMLib meshes together, unlike shells) proves positions aren't compared across edges.
- **Pool and cache:**
  - kerne-workers transfers `splitOf` with the other arrays;
  - tess-cache stores it, and its key or version changes so cached meshes without it are made again.
- **Imports without a model** (glTF without the extension of step 7, three.js, AP242 tessellated, the mesh importers) set `splitOf` by welding exact positions once, at import, with `splitOfBy: 'position'`. 3MF is different: its file holds one vertex per point, so its indices are the topology. The importer's crease-angle split records its classes as `topology` (step 7).
- **Exporters:**
  - the 3MF exporter takes the merged indices instead of welding (3MF stores one vertex per point); as built, by a mesh's classes where `splitOfBy` is `topology`, else welded by position and said (`export.weldedByPosition`);
  - glTF and three.js write split vertices as now; the classes in files are step 7.
- **The viewer** (kerne-gui, the viewer agent's): its closure test reads `splitOf` where present; the lead tells the viewer agent what changes and makes only lines the merge needs.

### 6. Measure, then tighten

- **A corpus check, `topology_corpus`:** over the corpus and the demo models, at medium and fine and the three targets. Per backend and per part it counts:
  - parts manifold by topology;
  - parts manifold by position only, and why (unpaired coincident points, T-junctions, fallback seams, fills);
  - classes with differing positions (must be 0);
  - the time and memory the field adds.
  The log is committed, with planted bugs proving the check.
- **As built:** a section of `manufacturing_corpus` (one run for both, no second pass over the corpus), at its medium profile and the manufacturing target, each backend alone (no fallback, so no fallback seams), per part checked: closed by the classes, by position, both or neither; the edges paired by position that the classes keep apart, by where (within a face; between faces sharing a model edge, a pairing missed; between faces sharing none, points that only coincide); T-junctions are open both ways and not told apart from other open edges; classes whose positions differ; `splitOf`'s bytes beside the meshes' (its time isn't separable from the producer's and isn't measured). Planted bugs `unpair` and `move`, and `topologyCounts` tested on hand-worked triangles (test/manufacturing_corpus.test.ts). Fine, the other targets and the fallback's seams are further runs of it when the counts ask for them.
- **From its counts,** the fixes that close the gaps (most likely in the join, the fallback's seams and the fill), each its own step.

### 7. The classes in files

No library is involved: these are the formats' own ways of holding the topology.

- **3MF needs no extension.** Its core specification already stores a mesh with one vertex per point, and puts colours and texture coordinates per triangle corner. So a 3MF mesh is the welded topology by construction.
  - **The importer:** today it splits vertices by crease angle for normals; it records each split vertex's class from the file's own index, `splitOfBy: 'topology'`.
  - **The exporter:** writes `splitOf`'s merged indices instead of welding by position (step 5). Where a part's `splitOf` is by position or absent, it welds as now and says so.
  - 3MF core holds no normals, so normals are rebuilt on import, as now.
- **glTF: `EXT_mesh_manifold`,** a vendor extension (Khronos's repository, extensions/2.0/Vendor; status "Complete"; by Manifold's author). It is what the user remembered: it carries exactly this split-vertex topology, for glTF, not 3MF; its README says its definition of manifold is "the same definition as used in the 3D Manufacturing Format (3MF)".
  - **Its model:** the mesh's primitives stay as they are for rendering. A `manifoldPrimitive` is added beside them: `TRIANGLES`, only a `POSITION` attribute (the same accessor the others use), no material. Its indices, usually a sparse accessor over the others' index buffer view, give the merged topology. `mergeIndices` and `mergeValues` say which vertices merge into which, and merged vertices MUST have identical positions. The result MUST be an oriented 2-manifold: each halfedge paired with exactly one other in the opposite order.
  - **For other loaders:** a file with it is still plain glTF 2.0 and renders as before; only the topology is extra, and small (the merges along property boundaries only).
  - **The exporter:** writes it from `splitOf` where a part's mesh is manifold by topology (an option, off by default as extras are). The extension requires a mesh's primitives to share one accessor per attribute and one index buffer view, which may change how gltf-export lays out a part's faces. Its compatibility with Draco (which reorders vertices) and meshopt is to check before choosing defaults.
  - **The importer:** reads it into `splitOf`, `splitOfBy: 'topology'`, and falls back to the position weld without it.
- **As built (glTF):** gltf-export's `manifold` option (kerne-cli's `--gltf-manifold`), off by default, writes the extension on each part mesh by topology that merges to an oriented 2-manifold: the manifold indices a dense accessor in the primitives' index buffer view (each primitive's own accessor is written apart, so a sparse one over them would need their layout to be one), `mergeIndices` and `mergeValues` only where a corner changes; the other parts said in `export.manifoldLeftOut`. Draco is refused (`GltfError` `manifoldDraco`): it numbers each primitive's vertices apart, so the primitives no longer share `POSITION`. meshopt works: the merges are written in its vertex order. Used, not required. gltf-import reads it into the primitives' `splitOf`, `splitOfBy: 'topology'`, with `TreeMesh.vertexSource` naming the shared accessor so `splitConcat` keeps the classes when a part's primitives are joined; a broken entry is `import.manifoldIgnored` and welded.
- **three.js export:** whether it can carry the classes (in `userData`, as our extras) is to decide with the user.
- **Tests:** a round trip of a model's mesh through 3MF and through glTF with the extension keeps `splitOf` class for class, and a file from another producer with the extension (Manifold's own converter's output, if its license allows a fixture) reads as its spec says.

## Decisions for the user

One at a time, when the work starts:

1. **The field's name, and how the classes were made:** decided (the user, 2026-12-13). The name is `splitOf` (vertex i is a split of `splitOf[i]`), over `splitOf` (short, but says "same" without saying what is, though normals and faces differ within a class), `pointOf` (names the shared point, but reads as an index into a separate point array) and `mergeTo` (EXT_mesh_manifold's vocabulary, but names an action where the split vertices are kept on purpose). How the classes were made is a field, `splitOfBy`, on Mesh and TessellationResult, over a diagnostic where they're made (no new field, but Mesh carries no diagnostics, so once meshes are merged, cached or exported each consumer would have to find the producer's diagnostic to decide whether to weld).
2. **Required or optional:** decided (the user, 2026-12-13): optional. Absent means unknown; consumers then weld by position and say so (`splitOfBy`), and an operation that can't keep `splitOf` yet drops it with a diagnostic. Over (a) required on every mesh from a model, a missing one a bug and tessellateScene making it by the join where a backend doesn't (consumers could rely on topology and a loss would fail a test, but every mesh operation would have to keep it before step 1 ends, with no drop-and-say escape, and `join: false` would still have to pair edges), and (c) optional in the type but required of our own path (tessellateScene, FallbackTessellator, tess-kerne, OCCT, SMLib) by tests and the corpus check (our meshes guaranteed topological, but consumers still need the weld path and the requirement isn't visible in the type). Today `join: false` is used only in tests, and there are no third-party backends. Refined (the user, 2026-12-13): `splitOf` is populated and kept wherever it can be, in the three states of the representation above (populated, the identity unstored, unknown), unknown meant to be rare: tess-kerne gives the classes by topology, OCCT and SMLib by the widened join (samples it can't pair their own class), meshes without a model by welding exact positions at import (`position`), so unknown is left only where a producer skips both. Refined again (the user, 2026-12-13): the classes are part of the Tessellator contract, for ours and for any plugged in through the public interface: `splitOfBy` required on `TessellationResult`, `splitOf` present unless the identity; `Mesh` keeps the three states. kerne-occt and kerne-smlib populate them in their wrappers (step 5's options: by topology from each wrapper's own per-edge data, else a weld by position the join upgrades where it pairs), and a conformance test any Tessellator can run checks it (step 1).
3. **Imports:** decided (the user, by decision 2's refinement of 2026-12-13): meshes without a model get classes by welding exact positions once, at import (`position`), over none (only model meshes manifold by topology). As built: `classesByPosition` at the end of `sceneFromTree` (glTF) and of step-import (AP242 tessellated); 3MF's own vertices as `topology` (3mf-import's crease split), carried through `TreeMesh`'s `splitOf` and `splitOfBy`.
4. **When the two answers differ:** decided (the user, 2026-12-19): a part closed by position but not by topology fails crit-manifold under the manufacturing and analysis targets. Rejected: only warning, at least until step 6's counts are known. As built: `shellDefects` judges a mesh whose classes are by topology on its classes, not a weld (classes by position, or none, still welded: the same answer), so edges whose faces only coincide are open there, `mesh.notManifold`'s `apart` counting those another open edge meets the other way round at the same positions; the part check is an error where crit-manifold is (manufacturing, analysis), a warning under rendering, and the fallback's trigger the same.
5. **Files:** decided (the user, 2026-12-19): glTF export writes `EXT_mesh_manifold` only when asked, an option off by default with a CLI flag. Rejected: by default for parts closed by topology; not at all. three.js export is moot (no three.js exporter).

## Not in this plan

- Importing or calling any boolean or mesh library, or code specific to one.
- Holding meshes welded in memory with attributes per corner instead of per vertex (option (b) in docs/plans/2026-12-10-after-0.5.0-plan.md): `splitOf` keeps today's split vertices and adds the topology beside them.
- Zero-area stitch triangles along creases (option (c)).
