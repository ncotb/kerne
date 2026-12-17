# Plan: finish meshDeviationJudge

Goal: every mesh of a part with a B-rep gets the full set of target criteria, all but `crit-self-intersection`. tess-kerne's meshes have that already. Meshes from OCCT, SMLib or an input file (STEP tessellations linked to a B-rep) get `crit-distance` and `crit-angle` from cad-geom's `meshDeviationJudge`, extended to measure the angle and made fast, with `FaceRecords` saying their values were sampled. A mesh with no B-rep (glTF, three.js, 3MF, a STEP tessellation alone) keeps `crit-distance` and `crit-angle` unmeasured: there's no surface to measure against.

The findings below are from viewer-refinement 38eeabb5 (2026-12-11). Check them against the branch the work starts from. It interacts with the level-of-detail redesign the user is preparing ([`2026-12-11-mesh-slots-plan.md`](2026-12-11-mesh-slots-plan.md), its appendix the audit of today's levels) and with [`2026-12-10-target-always-plan.md`](2026-12-10-target-always-plan.md) (records whenever there's a target).

<!--typst-begin-exclude-->
Contents:

* [Status today](#status-today)
* [1. Recording that values were sampled](#1-recording-that-values-were-sampled)
* [2. The judge: distance and angle](#2-the-judge-distance-and-angle)
* [3. Performance](#3-performance)
* [4. Where it runs](#4-where-it-runs)
* [5. Tests](#5-tests)
* [6. Records in our STEP exports](#6-records-in-our-step-exports)
* [Docs to change with the work](#docs-to-change-with-the-work)
* [Out of scope](#out-of-scope)
<!--typst-end-exclude-->

## Status today

- **The criteria** (cad-scene's README, "Target criteria"): `crit-complete`, `crit-manifold`, `crit-oriented`, `crit-area`, `crit-distance`, `crit-angle`, `crit-turned`, `crit-folds`, `crit-smallest-angle`, `crit-longest-edge`, `crit-triangles`, `crit-degenerate`, `crit-self-intersection`. cad-scene's `faceRecords` (`cad-scene/src/records.ts`) measures all but `crit-distance`, `crit-angle` and `crit-self-intersection` on any backend's result. `crit-self-intersection` is checked nowhere (`corpus_checks/manufacturing_corpus.ts` samples it, a corpus check only).
- **tess-kerne** reports its own `crit-distance` and `crit-angle` (`TessellationResult.reported`, taken by `records.ts`'s `takeReported`). Its acceptance test computes them anyway, so they cost nothing extra:
  - Distance is sampled (centroid, sides' middles), then bounded where a bound is tight. Some faces are sampled only, counted by its "sampled" diagnostic, not in the records.
  - Normals are always sampled (tess-kerne's dev notes, "accept(): the deviation", "The normals stay sampled").
- **OCCT and SMLib:** `deviationCheck` and `normalCheck` are `CHECK.unchecked`, documented as "a foreign backend's, trusted". The decision (cad-scene's dev notes): "`judgeDeviation` off by default, the backend's own deflection trusted: to revisit now that tess-kerne is the primary". Cost wasn't the recorded reason.
- **Source meshes** (`Lod.from === 'source'`) get no records at all: records are made only for tessellateScene's results.
- **`meshDeviationJudge`** (`cad-geom/src/deviation.ts`):
  - For one face, it takes each triangle's centroid and three side midpoints (no corners), finds each one's nearest point on the untrimmed surface with `Geometry.invertSurface` over the whole domain, and returns the worst distance: a lower bound.
  - Midpoints shared by neighbouring triangles are inverted twice. It's called face by face, so a part's faces each scan `r.faces` and the model's face table.
  - Distance only.
- **Who uses it: tests only.**
  - Its only consumer is `FallbackTessellator` with `judgeDeviation` (off by default), through cad-scene's `setDeviationJudge`. No host calls that (the viewer, stepconv, the workers, the corpus checks); only cad-scene's and cad-geom's tests do.
  - Even when on, it fills no records. It only decides whether the per-face fallback takes another backend's mesh of a face tess-kerne kept past its limits.
- **Where records are made for foreign backends:** in the pool's workers, `kerne-workers/src/serve.ts`'s `withRecords`. It already loads tess-kerne lazily (`recordHelper`, "a few MB of WebAssembly") for the part's size and expected counts. tess-kerne's module is linked with cad-geom's library (`tess-kerne/build.sh`), so the judge's C++ is already in a module the workers load for records.
- **Caching:** tess-cache keys records by `RECORDS_VERSION` (4). A cached result with older records is meshed again where records are asked for (`tess-cache/src/cache.ts`).

## 1. Recording that values were sampled

`CHECK` today: `unchecked`, `measured` (the worst found; passes where within), `lowerBound` (stopped at the first point past the limit), `passed` (nothing past, no value), `failedUnmeasured`. The judge's value is the worst at its samples: a lower bound on the face's worst, whether it passes or not.

Decided by the user (2026-12-13): **new `CHECK` codes**, shaped to become the mesh-slots plan's enum in wave 2 (`measured | bounded | sampled | unmeasured | not-applicable`, its section 2), so that wave 2's change is a rename or a merge, not a redesign. The new code is `sampled` (5): the worst at the judge's samples, a value always present, a lower bound on the face's worst (wave 2's `sampled` under its own name; `lowerBound` merges into it then). tess-kerne's sampled faces take it where they report a value. The risk of codes (a consumer testing `=== CHECK.measured` reads a sampled value as no value) is met by one helper for "has a value" (`hasValue(check)`) used by every consumer (classify, `compareFaces`, the corpus checks), each tested with a sampled value, and a plant dropping `sampled` from the helper caught. The viewer reads no codes: it shows the `face.verdict` message, built from `CriterionFinding`, which gains `sampled` for the builder's words.

The alternative, not taken: **a new column**, `sampled: Uint8Array` per face, bits for `crit-distance` and `crit-angle`, `CHECK` keeping only how the value relates to the limit (one meaning per field, but one more column through the JSON, the cache and every consumer, and two fields to read for a value's standing).

Then: `RECORDS_VERSION` goes to 5 (cached records measured without the judge are meshed again where records are asked), `recordsJson` and `recordsFromJson` carry it, and the README's `FaceRecords` and `CHECK` tables say it.

Classifying under a target (`classify`): a sampled value past the limit is as much a failure as a measured one, since a sample never overstates. A sampled pass is a pass that may miss a point between samples. The viewer's face details should show "sampled" beside the value.

## 2. The judge: distance and angle

In `cad-geom/src/deviation.ts`, or in C++ (section 4):

- **Angle:** `invertSurface` returns each sample's (u, v) (`params`). One more batch call, `surfaceNormal(surface, params)`, gives the unit normals. The facet normal is computed once a triangle. The angle is `acos(clamp(dot(facet, sense x surfaceNormal)))`, worst per face. This is the criterion as records define it ("angle between facet and surface normals").
- **Orientation**, decided by the user (2026-12-13): **against the sense**, `acos(dot(facet, sense x N))`, 0 to 180 degrees, with the face's sense (`face.sameSense`, `cad-brep/src/layout.ts`) passed to the judge with each face. The same quantity tess-kerne measures, and the only criterion that sees a face wound backwards on an open sheet or with normals shipped to match; a face shipped reversed in a closed shell fails `crit-oriented` and `crit-angle` both. A test checks that the sense reaches the judge right after `orientResult` and `orientShells` turn a face or a shell (the judged angle small after the turn, near 180 degrees without it), with a plant (the turn ignored, or the sense dropped) caught. Not taken: the angle to the unoriented normal (at most 90 degrees, flipped facets left to `crit-turned` and `crit-folds`), simpler and one criterion per defect, but a facet turned over reads as its supplement and a backwards open face is caught by nothing.
- **Faces whose shell `orientResult` turned**, decided by the user (2026-12-13): records are made on the mesh as shipped and a judged angle can't be turned afterwards (the worst of pi less each angle isn't pi less the worst), so the turned faces are judged again on the turned mesh, **against the model's sense where healing oriented the shells** (`shellsOriented`: the senses are right, so the backend's winding was what was wrong); elsewhere a turned face's `crit-angle` is unchecked (the source's senses may be what was wrong), its `crit-distance` kept; unchecked too where no judge is loaded on the thread that tidies. Every backend's turned faces alike, tess-kerne's reported angle included. Not taken: (A) judged against the model's sense everywhere (an unhealed shell inside out, meshed by its senses and turned right, would fail `crit-angle` on a mesh physically right); (B) judged against the turned side (a backend's wrong winding, fixed by the turn, would still fail).
- **Poles and apexes:** skip samples whose normal status isn't ok or whose inversion is flagged `atSingularity` (`Inversions.flags` 4). At apex-like rows tess-kerne judges fans by distance alone (its `acceptDeviation`); match it.
- **Thin triangles turned only where certain**, decided by the user (2026-12-13): the 90 deg edge kept, a thin triangle counted only where the sign of its facet normal's dot with the surface's is certain against a bound on its error (float32 corners, the cross product of near-parallel edges, the double products, the surface normal's error); a sample within the bound is of uncertain side, neither counted nor exempt, a reason of its own in the tallies. Not taken: a margin past 90 deg, since any number only moves the edge.
- **The tolerance in the angle criterion**, decided by the user (2026-12-13): **(b) each corner's own tolerance**: a corner within its tolerance of the surface is taken at its foot for its facets, the tolerance an edge's where the corner is on an edge (its curve within the edge's tolerance), a vertex's at a vertex, the part's elsewhere (inside the mesh, or on no such edge or vertex). bug24055_8MTF-75LS05 #93397's five planes (#6626, #8442, #9209, #10110, #10686: a boundary vertex 0.0100 off at the model's 0.01 on triangles 0.02 to 0.06 mm across, 27 to 60 deg) read 0 deg. tess-kerne to follow, so the two rules agree again. Not taken: (a) the part's tolerance in the thin floor only (tess-kerne's documented rule), which charges a gap the model allows to the mesh.
- **Thin triangles:** tess-kerne exempts triangles thinner than its refinement floor from the angle, since a sliver's float32 facet normal is noise (tess-kerne's dev notes, "Facet normals on thin triangles"). The judge needs the same exemption, the floor computed as tess-kerne does, or it fails sound meshes on slivers. A facet turned against the surface past 90 degrees should still count, as tess-kerne's does.
- **Corners**, decided by the user (2026-12-13): **interior vertices count toward the worst; boundary vertices only seed** the other samples' feet, provided the boundary test costs little: its work counted, and timed quietly on a few large parts against the judge's total; past a few percent, the judge falls back to vertices only seeding (B below), with the numbers told. A boundary vertex's distance is the model's gap (an edge within its tolerance of the surface), so counting it would charge the mesh with the model's defect; an interior vertex's distance shows a misplaced point. The boundary gap reaches the worst through the boundary sides' midpoints whatever the choice. The boundary test without a `KeyIndex`: results don't mark which vertices came from edges (`edgePositions` are positions, only on request), but over each face's triangles, a vertex's "next" corners and "previous" corners are the same set around a closed fan, so their XOR and their sum (each per vertex) cancel there and leave the fan's two ends at a boundary vertex: one pass over the triangles, two counters per vertex. A seam's vertices (its mesh edges used twice) read as interior and carry the seam edge's own gap, as its midpoints do. Not taken: (A) every vertex counts (simplest, but charges the model's gap past the tolerance); (B) vertices only seed (no gap counted, but a misplaced interior point is seen only through its neighbours' samples, which average it with good corners).
- **Creases:** a triangle straddling a C0 crease inside a face gets a real, large angle. That's a finding, not noise.
- **Faces that fail to judge** (no triangles, no surface, every sample unresolved) stay unchecked, not passed.
- **The interface:** `DeviationJudge.worst` returns one number. It becomes a whole-part call returning per-face columns (`deviation`, `normalAngle`, their checks and sampled flags), one pass over the result instead of a scan per face.

## 3. Performance

Measure before choosing: the judge on tess-kerne's results for the a9 corpus parts and the demo models, time per part against meshing time, on one host in its standard power state (`node scripts/host.ts`). Then:

- **Shared samples once.** A side midpoint is shared by the two triangles beside it, and each vertex by about six. Dedupe by the side's two vertex indices in a `KeyIndex` (no `Map` per triangle: CLAUDE.md, "Scale"). Each triangle reads its samples' results by index. Backends ship each face's vertices shared within the face, so this halves the midpoints. The angle still needs each triangle's own facet normal against the sample's surface normal, so an angle is computed per (sample, triangle), but the inversion once per sample.
- **Seeded local feet instead of global inversion.** Invert the vertices first (globally, or seeded where the backend gives (u, v)). Then find each midpoint's and centroid's foot by a local search from its corners' mean (u, v) (cad-geom's `faceLocalFoot` or a Newton step), falling back to the global inversion only where the local one fails or lands far. This is likely the largest gain, since a global inversion searches the whole domain.
- **Batching:** one native call per face (or per part), not per sample; no JS arrays of samples (`number[]` today) for large faces: typed arrays.
- **Closed forms:** planes, cylinders, cones, spheres and tori have exact feet and normals. If cad-geom's inversion doesn't already shortcut them, do so here; most faces of mechanical parts are these.
- **A budget:** the judge runs within the worker's limits. Where it runs past a part's share, the faces not reached stay unchecked, said in a diagnostic (coded), never a failure of the part.

Slowness matters less than it would have: tess-kerne is the default primary and meshes nearly every part itself, so the judge runs on the fallback's faces and on source meshes only. STEP files with both B-reps and tessellations are rare, except re-imports of our own exports (section 6).

## 4. Where it runs

- **Foreign backends' results:** in `withRecords` (`kerne-workers/src/serve.ts`), beside `faceRecords`, wherever records are asked (any target: `tessellate.ts`, `records = opts.records || !!target`). Two ways:
  - (a) **C++ in tess-kerne's module**, a new C entry point (say `tc_judge_mesh`) beside `tc_expected_counts`. The workers load that module for records already, it has cad-geom inside, and the samples never cross into JS.
  - (b) **cad-geom's own module** (`dist/cad_geom.{mjs,wasm}`) through `meshDeviationJudge` as now. A second module to load in each worker, and the JS sample loop.

  Decided by the user (2026-12-13): **(c) C++ in cad-oracle's module**, a new C entry beside its area judge, wrapped in cad-oracle's `judge.ts`: the package whose job is judging meshes against exact geometry, independent of every tessellator, loaded in the workers already (for measures), with cad-geom inside so the samples never cross into JS. tess-kerne's thin-triangle floor is restated there in its own code, written from tess-kerne's documented formula (its README and dev notes), not from its code, so the judge-vs-tess-kerne corpus check stays independent. Where records are asked without measures, the worker loads cad-oracle's module for the judge. cad-oracle's C API version goes up.

  Not taken: (a), which would reuse tess-kerne's floor and local feet but make our tessellator the judge of its rivals and share its bugs with the check against it; (b), a third module per worker with the sample loop in JS, whose speed fixes would go into cad-geom's C API anyway.
- **On by default, the old hooks gone**, decided by the user (2026-12-13): the judge fills foreign meshes' `crit-distance` and `crit-angle` in `withRecords` wherever records are made (every target), and the fallback's triage (`byTarget`, by records alone since target-always removed `judgeDeviation`) reads them as it reads tess-kerne's, from the merge on. Before the merge, this item runs section 5's corpus review (the judge against tess-kerne's values, then foreign meshes' fail rates per target), and its numbers decide whether it lands. It changes outcomes: the fallback's choices, the faces withheld (after target-always, `kerne-cli convert` is best effort by default, so a withheld foreign face leaves the face out; `--all-or-nothing` exits 4, `--strict` 3) and the viewer's errors. The hooks with no caller go: cad-scene's `deviation.ts` (`DeviationJudge`, `setDeviationJudge`, `deviationJudge`) and `MeshProblem` `'pastDeflection'` (its message builder, its tests, `kerne_models.ts`'s label, `coverage_corpus.test.ts`'s list), and cad-geom's `meshDeviationJudge`, replaced by cad-oracle's judge (CHANGELOG, breaking, both packages). Not taken: behind a switch, off by default, turned on after the review (nobody's outcomes change at the merge, but a switch to carry through the request, the pool and the cache key, and remove later).
- **Source meshes linked to a B-rep** (STEP tessellations merged into a B-rep part), decided by the user (2026-12-13): **judged in the mesh-slots plan's step 4** (wave 2), its judge-and-records job for file meshes, on `meshesFromFile` with `Measures.sourceBrepHash`. This item makes cad-oracle's judge entry take any given mesh and model (not only a tessellation result), so that job only adds the job. Until then such meshes stay unrecorded (STEP files with both are rare, our own exports re-imported among them). Not taken: the job in this item on today's source levels (every mesh with a B-rep judged from wave 1, but built on `Lod`, `addLod` and source levels, which wave 2 removes, so its plumbing rewritten within weeks).
- **Meshes with no B-rep:** records without `crit-distance` and `crit-angle` (unchecked). The other criteria can be measured on them too, by the same job without a model (`crit-area` unverified, `crit-triangles` without an expected count). That's in scope only if the LOD redesign wants records on every level.

## 5. Tests

- **The judge** against independent expectations:
  - Analytic meshes with known deviation and normal angle: a cylinder's chords (sagitta r(1 - cos(theta/2)), angle theta/2), a sphere's octant facets, a cone's apex fan (skipped), a torus's inner half, a B-spline patch against dense sampling.
  - A mesh turned over (orientation handling); a sliver (the thin exemption); a crease (counted).
  - Shared samples inverted once: count the inversions (a counting test, not wall time).
  - Planted bugs: corners left out, sense ignored, midpoints not shared, the exemption off, the worst taken as the first.
- **Records:** the sampled flag set for the judge's values and for tess-kerne's sampled faces; `RECORDS_VERSION` 5 round trips through `recordsJson`; tess-cache refuses version 4 records where records are asked.
- **The fallback:** the per-face fallback's choice by records' `crit-distance` (its existing `judgeDeviation` tests, converted).
- **A corpus check:** the judge on tess-kerne's own results against tess-kerne's reported values. Where tess-kerne bounds a value, the judge's sampled value must not exceed it; where both sample, they should agree closely. This is the oracle check for the judge, and finds where either is wrong. Then the judge on SMLib's and OCCT's results over the corpus: how often foreign meshes now fail `crit-distance` or `crit-angle` under each target. That changes the fallback's choices and what the viewer shows as errors, and should be reviewed before it's on by default.

## 6. Records in our STEP exports

Decided by the user (2026-12-13): **built with the mesh-slots plan (wave 2)**, writer and reader together: its step 5's STEP export of `meshForExport` writes the records, its step 3's importer reads them back (and its step 4's job skips file meshes whose records are ours and whose digest matches), one round-trip test proving both. The three decisions below are taken then; the slots plan's steps 3 and 5 point here. Not taken: built in this item on today's export (records carried at once, but a writer without a reader until wave 2, on a level choice wave 2 replaces). What follows is kept as the input to that work.

Today (`step-export/src/tessellated.ts`, `export.ts`):
- With `meshes: true` (AP242), one level per part: a B-rep part's first tessellated level, else its finest; a mesh-only part's finest.
- Accuracy parameters: `CHORDAL_DEVIATION` and `ANGULAR_DEVIATION` only, where the level has them (for our meshes the requested deflections, not measured ones).
- Named as the part; tied to the B-rep by a plain `SHAPE_REPRESENTATION_RELATIONSHIP`, with `geometric_link` on each face.
- Its own context, no uncertainty; no validation properties; no extras of any kind.
- A re-import therefore has a mesh with two numbers and no records. With this plan, the importer's pass (section 4) would judge it again.

### Standard ways to carry what we know

From the AP242 schema and the CAx-IF recommended practices in `third_party/mbx-if-recpractices/`:

1. **More accuracy parameters**, on `TESSELLATED_SHAPE_REPRESENTATION_WITH_ACCURACY_PARAMETERS`: `MAXIMUM_EDGE_LENGTH` (the analysis target's `maxEdge` x the part's size), and the two ratios where we know them. Standard and readable by anyone, but only per representation, and only these five kinds.
2. **The alternative-shape markers** (Alternative Shapes 1.0, section 5): the mesh's `SHAPE_DEFINITION_REPRESENTATION` with `NAME_ATTRIBUTE('alternative shape representation', ...)`, the representation's name a label (`LOD_1`). Standard; says which shape is main, nothing about quality.
3. **Tessellated validation properties per representation** (3D Tessellated Geometry 1.1, section 8; attached to the representation as a complex entity with `characterized_representation`, Alternative Shapes, section 5): facet count, area, centre point, bounding box. Standard, and other systems check them; part-level aggregates, not our per-face criteria.
4. **User-defined attributes** (User Defined Attributes 1.8): `GENERAL_PROPERTY` + `PROPERTY_DEFINITION` + `GENERAL_PROPERTY_ASSOCIATION`, the value a representation of `DESCRIPTIVE_REPRESENTATION_ITEM` (text) or `VALUE_REPRESENTATION_ITEM` / `MEASURE_REPRESENTATION_ITEM` (numbers with units). The target can be the product, an occurrence, or a `SHAPE_ASPECT` tied to one geometric item by `GEOMETRIC_ITEM_SPECIFIC_USAGE` (section 6.3.3: one item per GISU in AP242). This is the standard's container for arbitrary key-value data, so our records fit in it, in either of two shapes:
   - **(a) Per face:** a `SHAPE_ASPECT` + GISU per `TESSELLATED_FACE`, a UDA per criterion with typed measures. Fully standard and readable as attributes by other systems, but heavy: about a dozen entities per face and criterion, so tens of thousands of entities for a part with a few thousand faces, and the file grows several times.
   - **(b) Per mesh:** one `SHAPE_ASPECT` + GISU on the tessellated solid or shell (or the representation, as `characterized_representation`), one UDA named, say, `kerne face records`, its value our records as text: `recordsJson` with `RECORDS_VERSION`, split across several `DESCRIPTIVE_REPRESENTATION_ITEM`s in one representation so no string is large. The entities are standard; the content is ours (other systems show or ignore an attribute of opaque text). The level's other settings (`edgeAngularDeflection`, `minAngle`, `backend`, `target`, `meshedBy`, `withheld`), which our glTF and three.js extras carry, go in the same way.

   Rows must be tied to faces by reference, not by number: a re-import numbers faces by the file's instance ids. Key each row by the tessellated face's position in its shell's or solid's `items`, or write a GISU per face after all. Records go with a digest of the mesh and model bytes they were measured on, so a file edited by another system after our export reads as unmeasured, not as wrong records.

### Decisions for the user (taken with the mesh-slots plan, wave 2)

**Decided (the user, 2026-12-16, M0):**
- **Containers:** all four: 1, the accuracy parameters (measured values, as section 1's stated-accuracy decision says: the worst deviation and angle, `MAXIMUM_EDGE_LENGTH` the measured longest edge); 2, the alternative-shape markers; 3, the tessellated validation properties; 4(b), our records per mesh as one text attribute, rows keyed by each face's position in its shell, with the digest of the mesh and model they were measured on. Alternative: 4(a), an attribute per face and criterion (fully standard, the file several times larger).
- **Extras:** containers 1-3 written by default as standard metadata; 4 only with extras on, so a default export's re-import judges its meshes again. Alternatives: all four only with extras (the rule uniform, the standard containers lost by default); all four by default (re-imports of our files skip judging, an exception to the extras rule).
- **Meshes per part:** one, `meshForExport` (the export target's); the re-import puts it in `meshesFromFile`. Alternative: every distinct filled slot, each its own representation marked by 2 (triage picking per target on re-import without meshing; the file larger, several alternatives shown by other systems).

As they were put:

- Which of 1-4 to write: 1-3 are plain standard practice and cheap; 4(b) is the one that carries the records.
- **The "extras off by default in every exporter" decision** (CLAUDE.md): records in STEP are extras, so a re-import has them only where the export turned extras on. Alternatives: keep the rule (re-imports judge again unless extras were on); or treat measured quality as part of the mesh, not an extra.
- Several levels per part in STEP (today one), which the LOD redesign may want: each its own representation, marked by 2, carrying 1, 3 and 4(b).

## Docs to change with the work

- cad-scene's README: the criteria table (`crit-distance`, `crit-angle` for every backend), `FaceRecords` (the sampled flag), `CHECK`, the deviation judge, the per-face fallback.
- cad-scene's dev notes: the decision replacing "the backend's own deflection trusted".
- cad-geom's README (the judge), kerne-workers' README (records), tess-kerne's README (`reported`, a judge entry point if section 4 (a)).
- step-export's and step-import's READMEs if section 6 goes ahead.

## Out of scope

`crit-self-intersection`; meshes with no B-rep's `crit-distance` and `crit-angle`; changing tess-kerne's own measuring.
