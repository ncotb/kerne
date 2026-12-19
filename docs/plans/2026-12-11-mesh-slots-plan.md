# Plan: meshes by purpose, replacing levels of detail

The user's redesign of a part's meshes (2026-12-11): a part's levels (`Part.lods`, `Lod`, `MeshedBy`, `addLod`, `chooseLod`) give way to the meshes read from the file and one mesh per purpose (rendering, manufacturing, analysis, export), each mesh carrying the parameters it was made with and the model it was made from. Chosen by triage on full face records, tessellated only where nothing read from the file will do. The current implementation and its problems are audited in the appendix. The findings below are from viewer-refinement f76e9e38 (2026-12-11), brought up to own-tessellator 27fb276d (2026-12-16; the appendix stays as it was audited). The user approved the split of the work, its order and its merge points on 2026-12-16 ("Who does it").

<!--typst-begin-exclude-->
Contents:

* [Order](#order)
* [Decided (the user, 2026-12-11)](#decided-the-user-2026-12-11)
* [sourceBrepHash covers the model and its analysis (the user, 2026-12-11)](#sourcebrephash-covers-the-model-and-its-analysis-the-user-2026-12-11)
* [Steps (after the order above)](#steps-after-the-order-above)
* [Step 6 against today's viewer](#step-6-against-todays-viewer)
* [Who does it](#who-does-it)
* [Backlog from this plan](#backlog-from-this-plan)
* [Appendix: audit of mesh levels of detail (Part.lods) as implemented](#appendix-audit-of-mesh-levels-of-detail-partlods-as-implemented)
<!--typst-end-exclude-->

## Order

1. [`2026-12-10-target-always-plan.md`](2026-12-10-target-always-plan.md) first: every tessellation has a target, so every tessellated mesh has a slot.
2. [`2026-12-11-finish-meshDeviationJudge-plan.md`](2026-12-11-finish-meshDeviationJudge-plan.md): full face records for every mesh, the file's and the foreign backends' included. Mostly built by 2026-12-16: cad-oracle's mesh judge measures every backend's faces in the records (`setMeshJudge`; `CHECK.sampled`, `CHECK.noJudge`). What remains of it is done within this plan: records for file meshes (none today: records are made only for tessellateScene's results) in steps 2 and 4, and its section 6 (records in our STEP exports) in step 7.
3. This plan, by the merge points in "Who does it".

## Decided (the user, 2026-12-11)

### 1. Types

**`TessellationParameters`**, what a tessellated mesh was made with:
- `primaryBackend`, `fallbackBackend`: `kerne | occt | smlib`; the fallback optional (none);
- `primaryBackendVersion`, `fallbackBackendVersion`;
- `target`: `rendering | manufacturing | analysis` (no `none`: the always-target plan comes first);
- `deflectionLimitMillimeters`, `surfaceAngleLimitDegrees`, `edgeAngleLimitDegrees`, `minTriCornerLimitDegrees`;
- `keepFailingFaces`;
- not `capCeiling` or `memoryBudget` (decided by the user, 2026-12-16, M0; below).

Not included:
- what the target derives (`maxEdge`, the stretch caps and budgets), which stay functions of the target alone. Changing those functions is a redeploy, and a redeploy clears the cache;
- the timeout, which decides nothing deterministically. Whether the fallback meshes a part depends on the machine's load, and the mesh says which faces it took (`facesFromFallback`).

**The cap ceiling and the memory budget (decided by the user, 2026-12-16, M0).** tess-kerne keeps a face that reaches its point cap, coarser, rather than failing it; the ceiling depends on the device (2M triangles a face on phones and tablets, 10M on desktops), and the memory budget lowers caps the same way (SMLib coarsens a part's faces to fit it, or refuses the part). Neither is in a mesh's `tessParams`, so neither decides the keep rule, nor is either in a cache entry's key: a capped or coarsened mesh is cached and kept like any other, its diagnostics and records saying so (`kerne.memoryCapped`, `smlib.memoryCoarsened`). Instead the limits in effect are part of a cache store's parameters (section 6): where either effectively changes (its resolved value, an unset one compared as the backend's default actually used), the whole store is cleared, as on a redeploy. `capCeiling` therefore leaves tess-kerne's `meshOptions` (an entry's key) for the store's parameters. A phone's and a desktop's caches never meet (one browser's IndexedDB each). Alternatives: both recorded as asked in `tessParams`, unset meaning the default, compared by the keep rule and the store (a budget set by a caller separating meshes that are nearly always identical, reversing the cache's rule); the budget left out and the ceiling recorded as asked (a mesh capped under a small budget kept after it grows); each recorded only where it acted, a capped mesh remade when the limit in effect is larger (the backends reporting per part whether a limit acted, and a rule beyond equality).

Degrees are stored as the settings give them. The conversion to radians for the backends rounds as `profileSettings` does today, so a setting read back compares equal.

**`Mesh`** gains what `Lod` held:
- `provenance: 'file' | 'tessellated'` (was `Lod.from: 'source' | 'tessellated'`);
- `tessParams?: TessellationParameters`, required where `provenance` is `'tessellated'`; on a file mesh, present only where the file recorded them (a re-import of our own export: our extras or STEP records), with `provenance` staying `'file'`, and section 4's choice compares them with the profile in effect. **Decided (the user, 2026-12-18):** this. Alternatives: a separate field for the parameters a file states, `tessParams` kept to tessellated meshes (the rule strict, a second field of the same type); dropped on read (a file mesh chosen by its records alone, the parameters written only for other readers). It subsumes `Lod.linearDeflection`, `angularDeflection`, `edgeAngularDeflection`, `target`, `minAngle` and `backend`;
- `sourceBrepHash?: string`: the model and analysis it was made from, or for a file mesh judged against a model, those. Absent where there's no B-rep (hashing: below);
- `faceTriageRecords: FaceRecords` (was `Lod.records`);
- `facesFromFallback?: 'all' | number[]` (was `Lod.meshedBy`);
- `withheldFaces?: number[]` (was `Lod.withheld`).

A file mesh's stated accuracy (STEP's `CHORDAL_DEVIATION`, `ANGULAR_DEVIATION`, today `Lod.linearDeflection` and `angularDeflection` on a source level) has no place in these fields. **Decided (the user, 2026-12-16, M0):** it's kept as `Mesh.statedAccuracy` (chordal, angular) on file meshes, read and shown in Details only, never written and deciding nothing. STEP export writes each mesh's worst measured deviation and angle over its faces' records as its accuracy parameters, only where every face is measured or bounded (none where one is only sampled or unmeasured), for file meshes and ours alike: our tessellations write the measured worst, not the deflection asked. Alternatives: writing the file's claim back on a re-export of an unchanged file mesh (the source's statement kept, but written under our name unverified); dropping it altogether (as decided, without showing it).

**`Part.lods`** gives way to:
- `meshesFromFile?: Mesh[]`: every mesh the importer read for the part;
- `meshForRendering?`, `meshForManufacturing?`, `meshForAnalysis?`, `meshForExport?`: each a reference to a mesh of `meshesFromFile` or a tessellated one.

**`Measures`** gains `sourceBrepHash`: the model the measures are of. Every B-rep part is healed before its file meshes are judged or chosen (the user's decision, 2026-12-18), so a file mesh is judged against the healed model a tessellation is made from; the measures still name theirs, as a part healed again names another model.

**A file mesh's faces that healing dropped.** Healing adds no faces but drops some (sliverCollapse, finDrop, flatPieceDrop), so a file mesh may have triangles on a face the healed model lacks. They stay in the mesh, a row of their own in its records, unjudged (area unverified, distance and angle unmeasurable) and failing nothing (the user's decision, 2026-12-18; `judge-mesh.test.ts`). The alternatives: drop them from the mesh with a diagnostic (the mesh matches the healed model, but no longer shows what the file holds); or disqualify the mesh (no file mesh with such faces fills a slot, so the part is tessellated). Faces of the healed model the file mesh doesn't cover are holes (crit-complete), as for any face without triangles.

`Lod`, `addLod` and `chooseLod` are removed. `MeshedBy` stays as the tessellation result's (the fallback gives it on every result); only its use on `Lod` goes.

### 2. Face records

- `deviation` -> `maxSurfaceDeflectionMillimeters`; `normalAngle` (radians today) -> `maxSurfaceAngleDeviationDegrees`. Each always has a value where it can be found, `NaN` where it can't.
- `deviationCheck` -> `deflectionCheck`; `normalCheck` -> `surfaceAngleCheck`. For rendering, `deflectionCheck` judges against the floored deflection, the one the backend was asked for. A part SMLib's memory budget coarsened is judged against the target's deflection (floored for rendering), not the coarsened one it asked SMLib for, so a coarsened mesh can't pass its own lowered bar.
- `CHECK` becomes `measured | bounded | sampled | unmeasured | not-applicable`:
  - **`bounded`**: the value is an upper bound on the face's worst (tess-kerne's derivative bounds, exact on spheres); under the limit it proves a pass.
  - **`sampled`**: the value is a lower bound (the judge's samples, tess-kerne's sampled faces and its normals); over the limit it proves a failure.
  - **`unmeasured`**: no triangles, a surface not evaluated, every sample at a pole.
  - **`not-applicable`**: no B-rep, so the mesh is the shape (deviation and angle 0 by definition, but said so, not measured as 0).
- Judging moves out of the records into triage, which takes the limits of its calling context. Records hold measurements only. tess-kerne reports its worst value where it now reports "passed" without one (its acceptance test computes them anyway).
- crit-area (the user, 2026-12-17): `areaClass` stays in the records, the one judgement they keep, judged at the mesh's own deflection, the one its `tessParams` give (as `deflectionCheck`: floored for rendering, the one the backend was asked for); triage reads it. A mesh's parameters are fixed for life, so its area verdict can't change. A mesh that fails its own target isn't kept for a looser one: where another purpose needs a mesh (rendering, say), the part is tessellated under that purpose's target. No reuse of failed meshes across targets is built. Alternatives: (b) records hold only measurements (the face's area, the oracle's area, perimeter and trust, and the boundary chords' bulge for every face over by more than 10 %, since its window depends on the deflection), triage judging with its context's deflection: context-free records, more bulge measuring in the workers; (c) as (b), the bulge stored only where measured within the window of the mesh's own deflection, triage falling back to d x P where it's NaN.
- `belowMinAngle` is removed: triage counts triangles under the limit in effect, skipping the count where the records' `minAngle` (the face's smallest triangle angle; units to state in cad-scene's README) is already at or above it.
- `expected` and `expectedSource` are removed: triage estimates each face's expected triangles under the profile and target in effect from tess-kerne's size metric (`expectedCounts`), memoized by model hash and parameters. Triage then runs where tess-kerne's module is: the pool's workers. **Decided (the user, 2026-12-17): a triage job per part in the pool's workers**, the counting inside it. Its body is cad-scene's `triagePart` (`src/triage.ts`: the part's model and mesh parameters, its records, the target and deflections in; each face's classes, the counts per criterion and the expected counts used out), taking the counts the mesh's backend reported (tess-kerne's own) where given, else counting with the `count` the worker passes (tess-kerne's `expectedCountsJob`, which cad-scene can't import). Who builds what: cad-scene's lane the body and the callers' switch (`tessellateScene`'s `judgeByTarget`, `FallbackTessellator`, kerne-cli's convert); the pool lane the job (kerne-workers: the message, dispatch, limits, cancellation, `PoolError` codes) and its transfer; the viewer's worker the viewer's lane, at step 6. `expected` and `expectedSource` stay in the records until the job lands, then go. Alternatives: (a) a counting hook on the tessellator, the pool answering with `EXPECTED_COUNTS_JOB`, triage staying on the calling thread; (c) crit-triangles by the backend's own report only, no count where SMLib alone meshed a part or for file meshes.
- `CHECK` today (2026-12-16) has seven values: `unchecked`, `measured`, `lowerBound`, `passed`, `failedUnmeasured`, `sampled` and `noJudge` (no mesh judge on the thread: a host's choice, not a face's). How they map (decided by the user, 2026-12-16, M0): six values, `unmeasured` split from `unmeasurable`:
  - **`unmeasured`**: nobody measured it, so it can be judged later without meshing again: a thread without a mesh judge (today's `noJudge`; the part-level diagnostic for such a host stays), and a check not run (a turned face's angle on an unhealed model, `orient.ts`'s `judgeTurned`, today `unchecked`).
  - **`unmeasurable`**: a measurement was attempted and can't be made: the mesh judge's NaN for a face (no evaluable surface, every sample at a pole; `records.ts`'s `takeJudged`, today `unchecked`), or the judge refusing the face.
  - `measured`, `bounded`, `sampled` and `not-applicable` as above. tess-kerne's `passed` and `failedUnmeasured` go (it reports its value), its `lowerBound` becomes `sampled`, and its `measured` splits into `measured` (exact) and `bounded` (a derivative bound) as it knows per face.
  - A face without triangles (the user, 2026-12-16): its distance and angle checks are `not-applicable`; crit-complete reports the missing face.
  - tess-kerne's angle (the user, 2026-12-16): tess-kerne keeps each face's worst facet angle and reports it, `bounded` or `measured` (today it says only passed or failed: the mesher didn't keep the angle). Part of step 2's tess-kerne half.
  Alternatives: `noJudge` folded into one `unmeasured` with everything else that has no value (the records not telling a check never run from one that can't be made); `noJudge` kept as a value of its own beside `unmeasured` (one more value for every consumer).
- cad-scene's README states each field's unit. `RECORDS_VERSION` (6 on 2026-12-16) is bumped; tess-cache's entries of older versions miss.

### 2b. Manifold checks: misoriented edges apart, and vertices (added 2026-12-11)

The three manifold checks are all by edges:
- cad-scene's `manifoldProblems` (`src/mesh.ts`: 3MF export's `model` objects, `convert_corpus`);
- the records' `crit-manifold` (`records.ts`: `nonManifoldEdges`, per face, welded by position);
- the viewer's `closesUp` (`kerne-gui/src/closure.ts`, section caps).

Each requires every edge used twice to be used once each way. That is coherent orientation, so a non-orientable mesh (a Moebius strip) can't pass. What they miss or lump together:
- **Misoriented edges are lumped in.** `nonManifoldEdges` counts edges used three or more times together with edges used twice the same way. A non-orientable mesh and an orientable one with some triangles wound wrong look alike. `manifoldProblems` counts them apart, as text.
- **Vertices aren't checked.** Two sheets touching at one vertex (two cones tip to tip, two cubes sharing a corner) have every edge used twice, once each way, and pass all three.

Changes, with section 2's record changes (one `RECORDS_VERSION` bump):
- **`FaceRecords`:**
  - `nonManifoldEdges` split into `overusedEdges` (three or more uses) and `misorientedEdges` (twice the same way);
  - a new `nonManifoldVertices`: vertices whose triangles in the face form more than one fan, found by sorting half-edges by their start and walking each vertex's fan (linear after the sort; typed keys, no `Map` per vertex). The names are to confirm.
  - `crit-manifold` counts all three; triage and Details say which.
- **Across faces, the sewn part:**
  - `unsewnEdges` stays.
  - **Touching shells (decided by the user, 2026-12-16, M0).** Two things apart:
  - A vertex that's non-manifold in the mesh's index topology (one vertex class, by `splitOf`, whose triangles form more than one fan) is a defect: crit-manifold, an error under manufacturing and analysis, nothing under rendering. A mesh we call topologically manifold must be so, for slicers and kernels.
  - Two shells touching at a point is geometric incidence (one position, separate vertex classes), like self-intersection: not checked, not a criterion.
  - So every producer gives each fan at a B-rep vertex shared by two shells its own vertex class: tess-kerne, the join, zip and fill, and the fallback, our SMLib and OCCT wrappers by the same rule. The mesh is then topologically manifold with coincident positions, which 3MF and glTF's `EXT_mesh_manifold` can carry as our model does.
  - Classes made by position (`splitOfBy` 'position': imports without a model, and the unknown state where consumers weld) are split into one class per fan, so coincidence without a shared edge always reads as touching; a true non-manifold vertex in such a source goes unreported, accepted.
  - 2b's count in `manufacturing_corpus` measures how often the producers merge such vertices today.
  - **As built, the producers outside tess-kerne** (cad-scene's split.ts): `fansOf(merged, vertexCount)` numbers each corner's fan (corners at a vertex joined through an undirected edge they share there, an overused or misoriented one too, an edge with both ends at the vertex joining nothing) and lists the vertices of more than one; linear, by a counting sort of the corners and a stamp per vertex, and on a face's range by a sort of its corners, so nothing is sized by the whole mesh (its `work` counts the elements made and corners walked, and a test holds a call per face over a part linear). The vertex check is to count with it. `splitPerFan` splits a class of several fans into one per fan, fans through one vertex index kept one (no vertex is made), and by topology fans of one face kept one (a face's own mesh meeting itself at a point stays a defect). `splitByPosition(positions, indices)` splits every class per fan, so OCCT's and SMLib's wrappers (their classes by position until the topology plan's step 5), the fallback's mixed composites and the weld where classes are unknown give touching shells' fans apart; the join, zip and fill split per fan after making the points they moved one with their neighbours'. Tested on cad-brep's `cornerCubes` and `tipCones` (two shells, and one pinched shell) through the repairs, the composite and tessellateScene (cad-scene's `test/fans.test.ts`) and through SMLib and OCCT (`touchingConformance`); tess-kerne's own classes still join the pinched shell's fans (its tests' todo, and SMLib's as its fallback).
  - **Found on the way:** with both shells' copies of a shared corner off it within the snap distance, the join moves one shell's back and then skips the other's edges there (`cornersApartSnap`), comparing the corners by position across the shells; in cad-scene's dev notes' backlog.
  - What STEP can say of either case is open, a question for step 7.
  - Alternatives: an error under manufacturing and analysis for touching shells (a part valid as designed failing with no repair); a warning for them; decided after counting them. For position-made classes: their multi-fan vertices reported as a weaker kind of their own, or counted as defects.
- **`manifoldProblems`:**
  - the vertex check added;
  - its result as data (counts by kind), not text. Today it returns strings, which 3MF export puts in its message and `convert_corpus` counts. Data keeps the rule that nothing decides by text, and the message is built from it.
- **`closesUp`:** the vertex check for caps (a section through a touching vertex) only if a case shows it matters. Its job is whether a mesh closes up, which edges already decide.
- **`corpus_checks/manufacturing_corpus.ts`:** counts the new kinds per backend; how many corpus meshes have non-manifold vertices measured before deciding the targets' levels.
- **Tests:** two tetrahedra sharing a vertex (passes the edge checks today, must fail the vertex check); a fan split at a vertex within one face; a Moebius strip (misoriented, not overused); a cube with one triangle turned (misoriented, orientable). Planted bugs: the fan walk stopping at the first fan, misoriented counted as overused, a shared vertex across faces missed.

This part doesn't depend on the slots, so it can be built ahead of the rest of this plan, with its own `RECORDS_VERSION` bump. It overlaps [`2026-12-12-topological-manifold-plan.md`](2026-12-12-topological-manifold-plan.md), whose `splitOf` (which vertices of a mesh are one point) is built: these checks count by `splitOf` where a mesh has it, and weld by position only where it hasn't, as that plan's consumers do. **As built (the checks):** the records' `overusedEdges`, `misorientedEdges`, `nonManifoldVertices` (within the face, by `fansOf` on its triangles' merged indices) and `pinchedVertices` (across faces: the whole mesh's multi-fan vertices where the face's own triangles form one fan), measured again on the joined result by `recordSewn`, `RECORDS_VERSION` 7; crit-manifold counts the vertices only where it's an error; `manifoldProblems` gains `nonManifoldVertices` (it already returned data); `manufacturing_corpus` counts each backend's parts with such vertices by their classes (`PLANT=pinch`). Tests in cad-scene's `test/manifold-records.test.ts`.

### 3. Triage's choice

- The best mesh under a target and the limits in effect: the coarsest that meets them (fewest triangles), not the finest; then today's order of criteria.
- **A part without a B-rep** (glTF, 3MF, STEP tessellations alone) keeps the best of its file meshes even where it fails, with diagnostics saying what it fails. There's nothing else to draw or write. This must agree with kerne-cli convert's `--all-or-nothing` and `--keep-failing-faces` (the always-target plan's flags as built).
  - **Under `--all-or-nothing` (the user, 2026-12-18):** such a part whose kept file mesh has a face in error under the target fails the run as a B-rep part does (exit 4, nothing written): `chooseFileMeshes`' `failing`, which convert's `failingParts` counts with `--all-or-nothing`; best effort (the default) writes it as it is, said in its target.summary. Alternative: (b) best effort for such parts even under `--all-or-nothing` (written, the run passing), since there's nothing else to write for them.

### 4. Loading (the viewer and the CLI) and Mesh again (the viewer)

0. The importers put every mesh read into `meshesFromFile`. glTF and GLB give exactly one a part, 3MF at most one, STEP zero or more beside at most one B-rep.
1. **Choosing from the file's meshes.** For each part, triage picks from `meshesFromFile`, by their records and the profile in effect (the settings' or the arguments' deflection and surface angle; for rendering, the deflection after its floor, 1e-5 x the diagonal of the B-rep's vertex box, so a mesh from the file isn't refused for missing a deflection no backend would be asked for), at most one for each of `meshForRendering`, `meshForManufacturing` and `meshForAnalysis`.
   - **A file mesh's `tessParams` in the choice (the lead, 2026-12-18; on the user's objection list):** the records decide, by triage under the target at the limits in effect; where a file mesh carries `tessParams`, its deflection and surface angle must also be no looser than those in effect (a finer one qualifies), since its crit-area verdict was judged at its own deflection. Without `tessParams` the records alone decide. Alternatives: (b) a file mesh with `tessParams` qualifying only where they equal the settings exactly (Mesh again's keep rule), as well as passing its records; (c) the records deciding alone, a mesh made under a target as strict or stricter preferred over one made under a looser.
   - **As built:** cad-scene's `chooseFileMeshes` (`file-choice.ts`; README, "A file's meshes"), with sandbox4's rules: `wantsFallback` per face, a B-rep part's records covering every face of its model with distance and angle measured, coarsest first. A file mesh without records is judged first (`judgeFileMeshes`, on step 4's judge job: `poolJudge` in the pool, `judgeMeshJob` with `--workers 0`), against the model as healed (step 3); one whose judging fails stays without records (`pool.judgeFailed`), so a B-rep part is tessellated. kerne-cli convert heals, judges, then chooses, before `partsToMesh`.
   - Records for a B-rep part's file meshes need the judge and the oracle against its model (pool jobs), so such parts show nothing until judged. The user accepts that: STEP files with both are uncommon, and our own exports will carry their records (finish-meshDeviationJudge, section 6).
   - A part without a B-rep is drawn at once. Its diagnostics follow when its records are made.
2. **The CLI's export mesh.** `meshForExport` is the slot of `--target` (or its default), which may be empty.
3. **Healing and tessellating** only the parts with a B-rep and no `meshForRendering` (the viewer) or `meshForExport` (the CLI).
   - Healing first, where it's on and the model isn't currently healed with these fixes and this healing version (cad-brep's `healingOf`; healing off puts a healed model back).
   - **Heal every B-rep part, and choose no mesh until its B-rep is healed (the user, 2026-12-18):** kerne-cli convert heals every B-rep part first, then judges its file meshes against the healed models (`judgeFileMeshes`), chooses (`chooseFileMeshes`), and tessellates `partsToMesh`, not healed again (`healingOf` says they are). The measures of a part written with a file's mesh are of the healed model. Healing no longer overlaps meshing (no `partFeed` between them). Alternatives: (a) heal only the parts to mesh, after choosing against the models as imported; (b) heal every part but keep a choice made against the unhealed models.
   - On Mesh again, a tessellated `meshForRendering` is kept as it is if and only if its `tessParams` match the settings exactly and its `sourceBrepHash` equals the current model's. Step 1 runs again first, from `meshesFromFile`, under the new settings.
4. **Measures without tessellating.** Parts not tessellated may still need oracle measures: in the viewer every part with a B-rep; in the CLI a part with a B-rep whose measures go in the output.
   - A new pool job type heals (as in step 3) and measures, without meshing.
   - The measures name their model (`Measures.sourceBrepHash`).

The CLI writes each part's `meshForExport`; the viewer draws each part's `meshForRendering`.

### 5. The viewer's exports

- **The modal.** The export dialog gets a **B-rep meshing...** button below the format selector. It opens a dialog with a copy of the B-Rep Meshing settings, started from the viewer's own, with the target set as the CLI's default sets it:
  - rendering for glTF and GLB;
  - manufacturing otherwise (3MF; STEP with meshes).

  The button is disabled for STEP without meshes, which tessellates nothing. Its overrides don't change the viewer's settings. They're kept for the session (later exports start from them), never across sessions.
- **The export's meshes.** Whether or not the dialog is opened, its values decide each part's `meshForExport`:
  1. the best (by triage) of the part's `meshForRendering`, `meshForManufacturing` and `meshForAnalysis` that meets the export's target and profile, whatever backend made it;
  2. else the best of its `meshesFromFile` not already in those slots;
  3. else the part is tessellated under the export's settings, into `meshForExport`.
- **Memory over keeping export meshes.**
  - Each `meshForExport` is cleared once the export no longer needs it, its tessellation running alongside the writing so a part's mesh lives only as long as it must.
  - STEP export already writes part by part (a generator). glTF (glTF-Transform holds the whole document) and 3MF (a zip) clear every slot when the export ends; making them write part by part is backlogged.

### 6. The mesh cache (tess-cache stays, reworked)

- **Keys and metadata.** Only the limits in effect (the resolved cap ceiling and memory budget, section 1) are a store's metadata, one record per backend (a primary and its fallback share a store, each behind its own cache). Everything else that makes a mesh (the backend's name and version, the deflections and the target's limits, the init options that change meshes, the cache format) stays in the entry's key, with the hash of the model and its analysis (below), so switching profiles or targets clears nothing.
- **Clearing.** Where a backend's limits in effect differ from its record's (or there's no record), its entries are deleted, every version's; other backends' are kept.
- **Failures aren't cached:** a failure may be a transient timeout on a loaded machine. A usable mesh is cached whichever backend made it, whatever the timeout was.
- **The corpus rounds** need no order: a change of parameters clears nothing, so the checks at the coarse profile and `convert_corpus` at medium keep their entries side by side (the round's limits are the same throughout).

## `sourceBrepHash` covers the model and its analysis (the user, 2026-12-11)

`sourceBrepHash` (on meshes and on measures) and the cache's keys hash a part's model and its analysis together, as tess-cache's `cacheKey` does today (header, payload, analysis). A model without an analysis hashes as such.

Why not the model alone: the analysis isn't determined by the model buffer. Part of it is derived from the model (measured tolerances, ranges, adjacency, areas). Part of it is history the healed model can't tell:
- the source's values healing replaced (`givenPcurve`, `givenRange`, given tolerances);
- `PROVENANCE`;
- the traced coedges;
- the source model where the topology changed;
- the fixes that ran, and `strayPole`'s poles.

That history is what lets healing again, or healing off, start from the source's values, and it sits in the analysis because cad-brep's model holds only what its source says. Each healing writes a new analysis (nothing is mutated in place). A healed model put back as its source has the source's bytes but an analysis with a `fixes`-0 healing row, unlike the never-healed source, and tess-kerne reads the difference.

The alternative, moving the history into the model buffer, was not taken: it would change cad-brep's rule, its layout and C headers, cad-heal and every backend's reader.

## Steps (after the order above)

1. **cad-scene: the types.**
   - `TessellationParameters`, the `Mesh` fields, the `Part` slots and `Measures.sourceBrepHash`, in `scene.ts`.
   - `tessellateScene` writes the slot of its target. A caller wanting `meshForExport` sets it.
   - `validate` checks the invariants: `tessParams` on every tessellated mesh (optional on a file mesh); a slot refers to a file mesh or a tessellated one.
2. **Records and triage** (section 2, with finish-meshDeviationJudge):
   - the fields and enum;
   - judging in triage by its context's limits;
   - expected counts by tess-kerne's size metric in the workers;
   - the coarsest-first choice;
   - the rule for parts without a B-rep.
   - the manifold checks (section 2b), unless built ahead.
3. **The importers:** step-import, 3mf-import, cad-scene's `tree-import.ts` (glTF) fill `meshesFromFile` and stop making levels. Our extras' level metadata (glTF's, read by `measures.ts`'s `levelFrom`; 3MF's `ours.ts`) is read into `tessParams` and records.
   - step-import reads back the records our STEP export writes (finish-meshDeviationJudge section 6, with step 5's writer): rows tied to faces by reference, checked by the digest of the mesh and model they were measured on, so a file another system edited reads as unmeasured.
   - **As built, step-import:** each tessellation read is a file mesh in `meshesFromFile`, the same mesh as its source level (levels kept until M4), a B-rep part's included; ACCURACY_PARAMETERS its `statedAccuracy`; our records (`readMeshRecords`, keyed by the B-rep's representation where the mesh is of one) its `tessParams`, `faceTriageRecords`, `facesFromFallback` and `withheldFaces`; refused records `import.meshRecordsRefused` (`why`), the mesh kept without them. Round trips in step-export's `records.test.ts`.
   - **As built, glTF and 3MF:** each part's mesh is also its file mesh, the same mesh as its level (levels kept until M4): cad-scene's `tree-import.ts` for our glTF, and our 3MF through `sceneFromTree`, the other glTF paths and `import3mf`'s objects. In our files with extras, the part's `mesh` extras (`meshRecordsFromJson`) give its `tessParams`, `statedAccuracy`, `faceTriageRecords`, `facesFromFallback` and `withheldFaces`, faces by their ids; records of another `RECORDS_VERSION` (`why` `recordsVersion`) or not records (`format`) are `import.meshRecordsRefused`, the mesh kept without them. Other files' meshes are file meshes without records. Tests in gltf-import's and 3mf-import's.
4. **The pool:**
   - the judge-and-records job for file meshes (cad-oracle's judge entry takes any mesh and model, ready for it: finish-meshDeviationJudge, decision 6);
   - the heal-and-measure job (no meshing);
   - healing by `healingOf` against the settings.
5. **The CLI** (`kerne-cli convert`): steps 1-4 of section 4; `--json` and the summary name each part's export mesh and where it came from.
   - **As built, the summary:** `ConvertSummary.exportMeshes` (`ExportMeshRef`, `exportMeshesOf`), under a target, each part's mesh as the export view writes it: tessellated (its backend and version, the fallback backend and how many faces it made, or `all`), from the file, or none; faces withheld counted. `--summary-json` writes it an entry a line; the text counts them. Read from the written meshes, not the slot, so it says what the output holds while `exportView` still chooses levels (step 7). convert asks `tessellateScene` for `meshForExport` and clears it on failing parts, which nothing in convert reads after (the export view chooses levels until step 7).
   - **As built, the readers:** the parts failing the target, those with faces withheld, the faces withheld by criterion (reclassified at the deflections in the export mesh's `tessParams`) and the parts not a manifold read each part's `meshForExport`, not its levels (`failingParts`, `withheldOf`, `notManifoldParts`). Planted bugs that survive, explained: the failing parts' `meshForExport` kept (nothing reads it after, until `exportView` takes it in step 7); `withheldOf` counting faces not withheld (every face in error under the target is withheld, and with `--keep-failing-faces` none is and the mesh is skipped); `exportMeshesOf` taking `tessParams` without checking `provenance` (`validate` requires them together).
   - **As built, section 4's step 3 (what heals and meshes):** `partsToMesh`, the parts with a B-rep and no `meshForExport`, given as `parts` to `tessellateScene`, which leaves every other part as it is; every B-rep part is healed before the choice (section 4's step 3). Section 4's step 4: the measures go into the output only through glTF's and 3MF's extras, so with `--extras` and either format the B-rep parts written with a file's mesh are measured without meshing (cad-scene's `measureScene`, `poolMeasurer` in the pool, before it's disposed).
6. **The viewer:**
   - loading and Mesh again (section 4);
   - the B-rep meshing export dialog and its session overrides (section 5);
   - which side holds what: `meshesFromFile` and the slots moved between the worker and the page by the existing transfer, like models (`handOver`, `takeBack`); one copy, owned by one side. Decide which side holds each slot at rest;
   - `meshForExport` cleared after use;
   - the recorder and replay (meshing settings, the export dialog's overrides);
   - Details (each mesh's provenance, parameters and records; the measures' model).
7. **The exporters:**
   - `exportView` takes each part's `meshForExport` (no `chooseLod`);
   - our extras write `tessParams` and records;
   - STEP export writes `meshForExport`, and with section 6 of finish-meshDeviationJudge its records (decided there: built here, writer and reader together). Its three decisions were taken at M0 (the user, 2026-12-16; recorded in finish-meshDeviationJudge's section 6): all four containers; the accuracy parameters, markers and validation properties by default and our records only with extras; one mesh per part, `meshForExport`.
   - **As built, the records' format and STEP containers (4(b)):** cad-scene's `mesh-records.ts` holds the format both ways (JSON for the glTF and 3MF extras, faces by id; text for STEP, a line at a time, faces by key, with `RECORDS_VERSION` and a digest, read whole or refused with a `MeshRecordsRefusal`); step-parser's `graphDigest` (SHA-256 of the instances reached from the roots, references as the order first reached, reals as doubles, ids numbered in typed arrays: linear, its growth test counting the work) and `faceKeys` (`<shell>.<face>`, shells in the order the representation's items reach them); step-export's `records.ts` writes the attribute (a `SHAPE_ASPECT` and `GEOMETRIC_ITEM_SPECIFIC_USAGE` on the tessellated solid or shell, `PROPERTY_DEFINITION`, `GENERAL_PROPERTY` `kerne mesh records`, its value `DESCRIPTIVE_REPRESENTATION_ITEM`s of at most 32 KiB each) with extras, for the mesh written where it is `meshForExport`, B-rep parts' faces keyed in the B-rep's shells (so withheld faces have keys) and the digest over both representations; a face without a place drops the records with `export.recordsUnkeyed`. step-import's `readMeshRecords(reader, meshRep, keyedRep)` reads them back, each face as its instance's id. STEP export writes `meshForExport` where it has triangles, else the levels as before. `exportView` writes each part's `meshForExport` where it has one (an empty one draws nothing), else `chooseLod`'s level; `partExtras` (glTF and 3MF) writes the slot's records as `mesh` (`meshRecordsJson`) where the mesh written is the slot and it has some, else the level's `level`. Containers 2 and 3 (step-export): the mesh beside a B-rep in the B-rep's context and marked an alternative shape of its product (`SHAPE_DEFINITION_REPRESENTATION` + `NAME_ATTRIBUTE('alternative shape representation')`, Alternative Shapes 5.1; the plain relationship kept for the faces' links); every mesh's tessellated validation properties (facets, area with an area unit of the context's length squared, area-weighted centre, bounding box) on its own product's shape, as the TVP practice's agreement has them at the part level (none for a component's own part; none per item); the facet count written as an integer, where the practice writes it with a decimal point, since step-parser's binding checks it against the subtype's INTEGER. Container 1 (step-export's `accuracy.ts`, `measuredAccuracy`): `meshForExport`'s accuracy parameters are what its records prove over the faces written (withheld faces not counted): `CHORDAL_DEVIATION` the worst of each face's `maxSurfaceDeflectionMillimeters` where `measured` or `bounded`; `ANGULAR_DEVIATION` the same of `maxSurfaceAngleDeviationDegrees`, in radians; `MAXIMUM_EDGE_LENGTH` the longest edge. Each is stated only where every face written proves it (`sampled`, `unmeasured`, `unmeasurable` or `notApplicable` on one face, a face with no record or triangles in no face: not stated), and only where positive; the deflections asked are never written for the slot. Levels other than the slot write their deflections as before. Planted bugs that survive, explained: a complex instance's part count left out of the digest (the encoding is prefix-free without it: a part begins with its type's length, never a tag byte); the digest's table let fill before growing (results the same, and under files' dense ids the hash spreads keys so evenly that even a full table probes little).
8. **tess-cache** (section 6):
   - the limits in effect as each backend's record in the store, its entries deleted where they change; the keys as before (the model and analysis hash, the request's other parameters);
   - no failures;
   - the format tag bumped;
   - the corpus rounds: no order needed (section 6).
9. **Tests and checks:**
   - every test of levels rewritten, expectations derived independently;
   - planted bugs:
     - a stale mesh kept after a heal setting changed;
     - the finest mesh chosen over a coarser one that meets the limits;
     - a part without a B-rep left undrawn;
     - a file mesh used for export without meeting its target;
     - `meshForExport` kept after an export;
     - a store not cleared on a parameter change;
     - a failure cached;
   - the browser check's cases (Mesh again, export with and without the dialog);
   - the corpus checks that read levels (`export_view`, `roundtrip_corpus`, `step_roundtrip`, `convert_corpus`, `unit_scale`) and their logs.
10. **Docs:** cad-scene's README (Part, Mesh, the slots, records, triage, tessellating), kerne-cli's, kerne-gui's README and dev notes, tess-cache's, step-import's and the 3MF and glTF packages' (what they read into `meshesFromFile`). CLAUDE.md's Decisions where they name levels.

**What reads levels** (files using `lods`, `Lod`, `addLod`, `chooseLod` or `MeshedBy`; own-tessellator 27fb276d, 2026-12-16): cad-scene 13, corpus checks 7, kerne-gui 5, step-export 2, step-import 1, kerne-cli 1, 3mf-import 1. `chooseLod` also reads a part's model, under a target with a deflection floor, where the part's B-rep has one.

**Since the plan was written** (to 2026-12-16): three.js import and export are gone; `stepconv` is `kerne-cli convert`; the pool is kerne-workers'; the memory budget left tess-cache's key (a budget that coarsens nothing doesn't separate meshes), which `TessellationParameters.memoryBudget` would put back in a store's parameters (an M0 decision); a part's failed faces are outlined by cad-scene's `faceOutlines` on cad-geom, which step 6's failure path uses; healing works on the current model and `healingOf` (cad-brep) says how a model is healed, which section 4's step 3 needs.

## Step 6 against today's viewer

Read against viewer-refinement 1ea97790 (2026-12-13), before steps 1-4 exist. What step 6 needs from them, and what the plan leaves open.

### Where the viewer reads levels today

- **Display at load** (`viewer.ts`, the scene event): `chooseLod(part, wantedOf(settings))` for every placed part, so a STEP part with AP242 tessellated geometry shows the file's mesh until ours comes. Becomes `meshForRendering`.
- **A part that fails on Mesh again** (`viewer.ts`, the remesh's mesh event): `chooseLod` over whatever levels remain, which is how audit findings 1 and 2 reach the screen. Becomes: step 1 of section 4 (`meshForRendering` from `meshesFromFile`), else the failure's face outlines, else nothing.
- **Export** (`model-worker.ts`): a scene of one level per part, the page's displayed mesh with `chooseLod`'s metadata, then `exportModel(scene, wanted, ...)`. Becomes section 5's choice of `meshForExport`.
- **Edge finding** (`model-load.ts`'s `edgeJobs`): file levels without edges, chosen by `chooseLod`. Becomes the parts whose `meshForRendering` is a file mesh without edges.
- **What meshed what** (`model-load.ts`'s `meshedByOf`): `lods.find(l => l.mesh === m)?.meshedBy`. Becomes the mesh's `facesFromFallback`.
- **Transfers** (`levelBuffers`, `postable`): every level's buffers to the page. Becomes `meshesFromFile`'s.
- `wantedOf` and `LodWanted` (`tessellation.ts`, `export-model.ts`) go; a settings-to-`TessellationParameters` function takes their place.

### What step 6 needs from steps 1-4

- **Step 1:** how a caller of `tessellateScene` names the slot it fills (`meshForExport` for the export), and what a failed part leaves in that slot: cleared, so no older mesh stands for it (audit finding 1).
- **Step 1:** `TessellationParameters` with a value for "the backend's default" in `capCeiling` and `memoryBudget`. The viewer sets `capCeiling` only on phones and tablets, and no `memoryBudget` at all, so the keep rule (section 4, step 3) would otherwise compare an absent value with a resolved one.
- **Step 1:** the backends' versions known before meshing, so Mesh again can decide what to keep. Today they're known once the pool is made (`Tessellation.get`).
- **Step 1 or 8:** a part's `sourceBrepHash` that the worker can read without hashing the model on its own thread. tess-cache's key already hashes the model and analysis in the pool, so this could be returned with the mesh and kept on the part.
- **Step 2:** triage callable with a target and limits given by the caller, not only `tessellateScene`'s. The export (section 5) asks under the export's target, and Mesh again under the new settings.
- **Step 2:** where triage runs (settled, 2026-12-17): in the pool, as the triage job per part (section 2), while the viewer's worker holds the scene. A choice from `meshesFromFile` becomes a pool job per part, and the export's choice too.
- **Step 4:** the judge job for file meshes, returning records the worker attaches to each file mesh, and the heal-and-measure job, whose measures the page needs for Details as it gets `measures` with each mesh event today.

### Gaps and questions for when it's built

1. **Who holds meshes at rest.** Today the page holds them: each mesh event transfers the buffers, the worker's level is left with detached arrays but its metadata, and the export lends the page's meshes back (`msg.meshes`). Models follow the same rule, with stand-ins that throw (`lentModel`). The simplest fit is to keep that rule: the page holds every slot's buffers and `meshesFromFile`'s; the worker keeps each mesh's metadata (`provenance`, `tessParams`, `sourceBrepHash`, records, `facesFromFallback`, `withheldFaces`) with lent stand-ins for its arrays. Mesh again's keep rule then needs only metadata, and the export takes the slot's buffers back as it does now. **Decided (the user, 2026-12-16, M0):** this proposal. The page holds the buffers of every slot and of `meshesFromFile`; the worker keeps each mesh's metadata with lent stand-ins, borrowing a mesh back for its jobs. What the page keeps:
   - always the drawn mesh (`meshForRendering`) and the file meshes (a file mesh can't be remade: the input's bytes are freed before meshing);
   - under memory pressure, `meshForExport` dropped first (it's cleared after each export anyway), then `meshForManufacturing` and `meshForAnalysis` (remade on demand, mostly from the cache); what counts as pressure is step 6's to settle;
   - Mesh again replaces `meshForRendering` only once the new mesh has arrived, so the part stays drawn; a part whose remesh fails falls back to section 4's step 1 (a file mesh), else its outlines, never the old tessellation; the other slots are kept only while their `tessParams` and `sourceBrepHash` match.

   Alternatives: the worker holding every buffer and the page a copy of each drawn mesh (no borrowing, two copies of what's drawn); the page holding what it draws and the worker the rest (one copy and no borrowing, but two transfer paths as meshes change sides); for the remesh, clearing `meshForRendering` when it starts (lower peak memory, parts vanishing until their mesh comes).
2. **Records on the page.** Details is to show each mesh's records, which today stay in the worker (the page gets only diagnostics). Either the mesh event carries the records (typed arrays, transferred), or Details asks the worker per part. The first is simpler; records are about as many numbers as faces, small beside the mesh.
3. **A B-rep part's file mesh while it's judged** (the user, 2026-12-13): no placeholder. A mesh is shown only once it's been validated, so a B-rep part's file mesh stays hidden until the judge has run and triage has chosen it, as section 4 says. Today's viewer shows it at once; step 6 removes that.
4. **The export's progress.** An export that tessellates (section 5, choice 3) needs meshing progress in the export dialog, which today shows only a beat each second.
5. **The recorder.** The export dialog's B-rep meshing overrides need a recorded event and an automation parameter; the meshing settings already are.
6. **The browser check** reads levels only through the viewer, so its cases change with what's shown, not with the types: the "offline" and "sub-trees" checks and anything that counts parts shown at load.

## Who does it

Decided by the user, 2026-12-16: the work split by the lanes' ownership, and the additive route below.

| Who | Steps |
|---|---|
| cad-scene's healing and tessellation lane, and cad-brep | 1 (the types, `validate`); 2's cad-scene half (the records' fields and units, the `CHECK` mapping, judging moved into triage, coarsest-first, parts without a B-rep); 2b, by `splitOf`; cad-scene's README in 10 |
| tess-kerne, cad-geom and cad-oracle lane | 2's tess-kerne half (its worst values reported where it says "passed" today; `expectedCounts` callable by triage in the workers); the judge entry for file meshes (cad-oracle) |
| Integration, pool and corpus lane | 3 (the importers, our extras into `tessParams` and records); 4 (the pool's judge-and-records and heal-and-measure jobs, healing by `healingOf`); 8 (tess-cache); 7 (`exportView` without `chooseLod`, the extras, STEP's writer with its reader in step-import); 9's tests, corpus checks and logs; removing levels at M4 |
| kerne-cli (the parity plan's lane) | 5 |
| The viewer's lane | 6 |

**The additive route.** Step 1 adds the slots, `meshesFromFile`, `TessellationParameters` and the `Mesh` fields beside `Part.lods`, and `tessellateScene` fills both; every reader moves to the slots in its own step; `Lod`, `addLod`, `chooseLod` and `MeshedBy`'s use on `Lod` are removed last, at M4, in one commit. Every merge point is then a tree that builds and passes, at the cost of both representations living together until M4. The alternative, the plan as first written (levels removed in step 1), is one breaking merge across every file that reads levels, with no passing tree between M1 and M3.

**Order and merge points.**

- **M0, the user's decisions** before any code: a file mesh's stated accuracy (decided: shown only, section 1); `memoryBudget` and `capCeiling` (decided: a store's parameters, section 1); the mapping of today's `CHECK` values (decided: six values, section 2); whether a closed part with shells touching at a vertex is an error under each target (decided: touching isn't a criterion, a topologically non-manifold vertex is, 2b); which side holds meshes at rest in the viewer (decided: the page, step 6's first gap); finish-meshDeviationJudge's three STEP decisions (decided: all four containers, records only with extras, one mesh per part). M0 is complete.
- **Phase A** (in parallel, from M0): 2b (its own `RECORDS_VERSION` bump); tess-kerne's reporting and `expectedCounts`.
- **M1** (a gate): step 1 merged, additively.
- **Phase B** (in parallel): step 2 (both halves); steps 3, 4 and 8.
- **M2** (a gate, and the logs of the corpus checks that read levels): the library complete, levels still present.
- **Phase C** (in parallel): steps 5, 6 and 7.
- **M3** (a gate and the viewer's browser check).
- **M4:** levels removed (one commit across packages); step 9's corpus logs regenerated; step 10's docs, each by its lane; CLAUDE.md's Decisions where they name levels.

### M4: removing levels from the library (sandbox4, 2026-12-18; nothing removed before step 6)

Every place outside kerne-gui and the corpus checks (a9's) that writes or reads levels (`Part.lods`, `Lod`, `TessellatedLod`, `addLod`, `chooseLod`, `LodWanted`, `levelJson`/`levelFrom`), at own-tessellator ec34a20b, and what replaces it. The tests that build or read levels (51 files) are rewritten with them, expectations derived again (step 9).

| Where | What it does with levels | What replaces it |
|---|---|---|
| cad-scene `scene.ts` | `Part.lods`, `Lod`, `TessellatedLod`; `Mesh.faceTriageRecords`' doc points at `Lod.records` | removed; `Mesh` holds what a level held: `tessParams` (deflections, angles, backends, target), `faceTriageRecords`, `facesFromFallback`, `withheldFaces`, `statedAccuracy`, `provenance`. **Gap:** `Lod.expectedFrom` (where triage took crit-triangles' counts) has no `Mesh` field; kerne-cli's summary reads it. Add `Mesh.expectedFrom` (or a field of `tessParams`) before M4 |
| cad-scene `lod.ts` | `addLod`, `chooseLod`, `LodWanted`; `dropSourceDegenerate` over source levels and `meshesFromFile` | `addLod` and `chooseLod` removed (tessellateScene writes its slot; exportView takes `meshForExport`); `dropSourceDegenerate` kept over `meshesFromFile` alone, moved to `mesh.ts` |
| cad-scene `tessellate.ts` | builds a `TessellatedLod` per part and `addLod`s it; on failure filters out the same backend's level | the slot of its target, and `meshForExport` where asked (already written); a failed part clears the slot it would have written (no level to filter). `TessellateResult.meshes` stays |
| cad-scene `tessellator.ts` | `MeshedBy` documented as the result's and Lod's | **`MeshedBy` stays** (the plan's "removed at M4" is only its use on `Lod`): FallbackTessellator gives it on every result and tessellateScene turns it into `Mesh.facesFromFallback` and `tessParams`' backends; its doc loses `Lod` |
| cad-scene `fallback.ts` | `MeshedBy` on its results | unchanged |
| cad-scene `export.ts` | `exportView`: `meshForExport`, else `chooseLod`'s level; `ExportViewOptions extends LodWanted`; each look's `lod` | `meshForExport` only (a part without one draws nothing, as a failed part does); the options lose `LodWanted`'s deflections and target; the look loses `lod` (its `mesh` is the slot) |
| cad-scene `measures.ts` | `levelJson`/`levelFrom` (extras `level`: deflections, `minAngle`, backend); `partExtras(part, lod, ...)` writes `level` and the box from the level's mesh | `levelJson`/`levelFrom` removed: the extras' `mesh` (`meshRecordsJson`, with `tessParams`) already says how the mesh was made; `partExtras(part, opts)` takes the box from `opts.mesh`. Files of ours with only `level` (earlier versions) then read without `tessParams`: alpha, no compatibility owed, but say so in the release notes |
| cad-scene `tree-import.ts` (glTF) | a source level per part; our files' level with `levelFrom` | `meshesFromFile` only (already filled beside); `ourFileMesh` reads `tessParams` from the extras' `mesh` |
| cad-scene `bounds.ts` | `boxMeshes` boxes every level's mesh; `partBox` takes the first level's box | over `meshesFromFile` and the slots (a mesh boxed once wherever it's held); `partBox` from the part's drawn mesh (`meshForRendering`, else `meshForExport`, else the first file mesh), else the vertex box |
| cad-scene `mesh.ts` | `partMeshesMapped` maps levels with the file meshes and slots (scaling, rigid copies) | the same without `lods` |
| cad-scene `sub-scene.ts` | copies a part's `lods` | copies `meshesFromFile` (the slots are references into it or tessellated meshes, copied as they are) |
| cad-scene `index.ts` | exports `addLod`, `chooseLod`, `LodWanted`, `levelJson`, `levelFrom`, `Lod`, `TessellatedLod` | removed from the exports |
| step-import `import.ts` | `fileMesh` makes a source level beside `meshesFromFile`; `accuracy()` builds a `Partial<Lod>` from ACCURACY_PARAMETERS; a tessellation beside a B-rep pushes its level onto the B-rep part | `meshesFromFile` only; `accuracy()` returns `StatedAccuracy` directly (already `statedAccuracy`); the merged tessellation goes only into `meshesFromFile` |
| 3mf-import `index.ts` | a source level per part | `meshesFromFile` only |
| step-export `export.ts` | `meshLevel` (the first tessellated level that draws, else the first); `stepAccuracy(part, lod)`; ids above the file's over every level's mesh; records for the level written where it is `meshForExport` | `meshForExport` only (one mesh per part, the M0 decision); `stepAccuracy(part)` on it; the largest id over `meshesFromFile` and the slots; records always the slot's |
| step-export `tessellated.ts` | `stepMesh(part, lod, opts)` | `stepMesh(part, mesh, opts)` |
| gltf-export, 3mf-export | `partExtras(part, look.lod, ...)` | `partExtras(part, { mesh: look.mesh, ... })` |
| kerne-cli `convert.ts` | clears a failing part's `lods`; the summary's `expectedFrom` from the level holding the export mesh | clears `meshForExport` alone (already); `expectedFrom` from the mesh (the gap above) |
| cad-heal | none | unchanged |

**What the exporters write without levels (the user, 2026-12-18):**
- **STEP:** no meshes unless the caller asks, every caller alike: `exportStep`'s `meshes: { target }`, the target the meshes are for (a name not one of `TARGETS`' throws: a caller's bug); kerne-cli's `--step-meshes`, which passes the target in effect. With it, each part's `meshForExport` (a B-rep part's beside its B-rep, a part without one's as its shape); without it, a part without a B-rep isn't written (`export.partNotWritten`, `why: 'meshesNotAsked'`). The target does nothing else (on the user's list: a stricter check of `meshForExport`'s `tessParams` against it is the alternative). `meshes: true` stays until the viewer passes its export's target.
- **glTF and 3MF:** only `meshForExport`; a placed part without one is left out with `export.partNotWritten` (`why: 'nothingToDraw'`), no fallback to its file meshes (glTF's bare node for a part failing its target stays, said by `target.partsFailing`).
- Alternatives: (a) the caller sets `meshForExport` (convert choosing for a mesh-only part with no target), the exporters as planned; (b) the exporters falling back to a part's first file mesh that draws where it has no `meshForExport`; (c) the exporters strictly on the slot, mesh-only parts dropped from STEP without a fallback. The decision is (c) for glTF and 3MF, and for STEP an opt-in that requires a target.

Order within the one M4 commit: the `Mesh.expectedFrom` gap first (its own commit before M4, with its test, since the summary must not lose it); then the readers (exportView, the exporters, bounds, convert), then the writers (the importers, tessellateScene), then the types and exports, so typecheck names anything missed.

Where it stands (a9, 2026-12-18): the readers, the importers and tessellateScene are off levels on a9-m4 (lod.ts gone, `dropSourceDegenerate` in mesh.ts over `meshesFromFile`, `exportView` on `meshForExport` alone, `levelJson`/`levelFrom` gone, every test reading levels moved to the slots); the types commit (`Part.lods`, `Lod`, `TessellatedLod`) waits for kerne-gui's browser and Safari checks to stop calling `chooseLod` and passing deflections to `exportView`.

## Backlog from this plan

- glTF and 3MF export writing part by part, so `meshForExport` is cleared per part (section 5).
- SharedArrayBuffer through a cross-origin-isolating service worker (coi-serviceworker). The viewer's URL loads already go through CORS (`fetch`), and Hugging Face sends CORS headers, so what it costs is cross-origin embeds without CORS headers. Safari needs the `require-corp` mode. Untested; independent of this plan.

## Appendix: audit of mesh levels of detail (`Part.lods`) as implemented

Written 2026-12-10 on viewer-refinement (at 1d0078b1), by reading the code; nothing here was run. Line numbers are at that commit.

### The data

`Part.lods: Lod[]` (cad-scene `scene.ts`). Each `Lod` has:
- `mesh`;
- `from`: `'source'` (the input file's mesh) or `'tessellated'` (ours);
- for tessellated levels, the settings: `linearDeflection`, `angularDeflection`, `edgeAngularDeflection`, `minAngle`, `backend` (name and version, as text), `target` (the target's name, if any);
- what the meshing found: `meshedBy` (which backend meshed which faces, under the fallback), `records` (triage), `withheld` (faces in error left out).

A level records nothing about which model (B-rep buffer) or analysis it was made from.

Two functions in `lod.ts` manage the array:
- **`addLod(part, lod)`:** a tessellated level replaces an existing one with the same backend, the same `minAngle` and target, and the same deflections to within a relative 1e-9. Otherwise the level is inserted, finest first by `linearDeflection`, levels without one last.
- **`chooseLod(part, wanted)`:**
  1. the last-added tessellated level whose deflections, `minAngle` and target match `wanted` exactly;
  2. else the coarsest level not coarser than `wanted`;
  3. else the finest level;
  4. else `lods[0]`.

### How levels get there

#### From input files: at most one source level per part

| Importer | Levels |
|---|---|
| step-import | AP242 tessellated geometry: one source level. Where the tessellated representation is linked to a B-rep part, its mesh is put on that B-rep part (`import.ts:458`), which then has a B-rep and a source level. |
| glTF, three.js (`tree-import.ts:460`, `:557`) | one source level per part from the file's mesh. |
| Our own glTF/three.js files with extras (`tree-import.ts:323`) | one level, its settings restored from our extras' `level` (`levelFrom`, `measures.ts`): deflections, `minAngle`, backend. The target, records, withheld faces and `meshedBy` aren't written, so they don't come back. The level is added only if the part has none yet. |
| 3mf-import | one source level per part. |

No importer reads several levels of one part from one file.

#### From tessellation

`tessellateScene` (`tessellate.ts:615-629`) meshes every part that has a B-rep, including parts that already have a source level, and for each part:
- **Meshed:** the result is added with `addLod`, carrying the call's settings and target. Under the fallback, a part gets one composed level, its faces' backends in `meshedBy`.
- **Failed:** any tessellated level of the same backend and settings is removed, since it would otherwise stand for this run's result. This filter compares the deflections with `===`, while `addLod`'s replacement allows a relative 1e-9.

Other changes to levels:
- stepconv clears the levels of parts that fail (`kerne-cli`, `stepconv.ts:687`).
- Scaling (`mesh.ts:32`) and rigid copies (`rigid.ts:111`) transform every level's mesh; a copy's levels keep their settings.

Nothing else adds or removes levels. In particular, healing (cad-heal's `healScene`, the viewer's `healIn`) replaces a part's model and analysis but leaves its levels alone.

### When a part has more than one level

1. **STEP with both a B-rep and an AP242 tessellated mesh for a part:** the source level, plus our tessellated level once it's meshed.
2. **The viewer after meshing again with different settings.** The model worker keeps the last scene (`model-worker.ts`'s `last`). Each remesh (profile, deflections, smallest angle, target, backend, healing) calls `tessellateScene` on that same scene, so each new combination of settings adds a level. The old levels stay in the worker's memory for the life of the load, unless the same combination is meshed again (replaced) or fails (removed).
3. **Library callers calling `tessellateScene` more than once** on a scene with different settings.

stepconv meshes once per run: at most a source level plus one tessellated level.

### How levels are chosen and used

Every consumer picks a single level, almost all with `chooseLod`; none uses several at once.

| Consumer | What it does |
|---|---|
| The viewer's display (`viewer.ts:1770`) | each part's level for the current settings (`wantedOf(settings)`). During loading, a STEP part's source level is displayed until our tessellated level arrives. |
| The viewer, a part that failed (`viewer.ts:1910`) | "as a load shows it": `chooseLod` over whatever levels remain. |
| The viewer, parts without a B-rep (`model-load.ts:299`) | their source level. |
| The viewer's export (`model-worker.ts:85-93`) | a scene with exactly one level per part, the one the page displays (`chooseLod` with the page's settings, the page's mesh); failed parts get none. |
| The exporters (`exportView`, `export.ts:100`) | `chooseLod` with the options' deflections, else the finest level. |
| stepconv's summary and `--json` (`levelOf`, `stepconv.ts:836`) | not `chooseLod`: the tessellated level with exactly the run's settings and target, for its records and withheld faces (`failingParts`, `withheld`). |

No code switches levels by distance, screen size or zoom. Beyond progressive display of STEP's source mesh, the only use of a second level is as a fallback when the wanted one is missing.

### A level's settings against the mesh cache's key

They're different records of a meshing, and neither contains the other.

| | Level (`Lod`) | Cache key (tess-cache `cacheKey`, `cache.ts:67`) |
|---|---|---|
| backend | name and version, as text | name and version, plus a hash of the cache format, name and version (the prefix) |
| deflections, edge angle, smallest angle | yes | yes (the edge angle as `edgeAngle(req)` resolves it) |
| target | its name | no: no backend reads it. The meshing limits it implies are keyed instead: `maxEdge`, the stretch caps, widths and budgets, `flipShape` |
| the model | no | yes: a SHA-256 over the request's payload (`req.data`, the part's B-rep buffer or STEP file, every byte, ids included) |
| the analysis | no | yes, if the backend declares `readsAnalysis` (only tess-kerne): healing's analysis buffer (healed p-curves' provenance, tolerances it couldn't repair) |
| payload format, root id, origin, memory budget, init options that change meshes (`meshOptions`) | no | yes |
| records, withheld faces, `meshedBy` | yes | no (the cached result carries the records) |
| fallback | one level for the composed result | one entry per backend request; the joining, filling and orienting after it aren't cached |

The key identifies its input by content: a changed model gives a different key, so the cache can't return a mesh made from an older model. A level identifies only its settings.

### Findings

1. **A level can outlive the model it was made from.** Healing replaces a part's model without touching its levels. A level whose settings exactly match the current ones is replaced by meshing again, but `chooseLod`'s fallbacks (steps 2-4) take any level. So in the viewer, when a part fails under new settings after a healing change, the part displays, and exports, an older level made from the model as it was healed before. This follows from the code (the failure path at `viewer.ts:1910`, the export at `model-worker.ts:91`); it hasn't been reproduced. cad-brep's README ("Editing a part in a scene") asks editors to drop tessellated levels when a model changes; healing doesn't.
2. **A failed part can display a level made under other settings or another target** for the same reason, even when the model is unchanged. Example: a part that meshes under rendering but fails under manufacturing keeps showing its rendering mesh. Whether that's wanted ("as a load shows it") isn't stated anywhere it'd be checked; the export then writes that mesh under the new settings' name.
3. **Accumulation in the viewer.** Each distinct remesh setting adds a level per part that the worker keeps for the load's life. Only one is ever displayed. On large models this is memory held for nothing, unless the settings are switched back (and then the mesh cache would serve them too).
4. **Our extras round-trip a level only partly.** The target, records, withheld faces and `meshedBy` are lost, so a reloaded level never matches `chooseLod`'s exact step 1 under a target (its `target` is absent): reloads go through steps 2-4.
5. **Two equality rules.** Replacing (`addLod`) compares deflections to within a relative 1e-9; removing a failed part's level (`tessellate.ts:627`) and stepconv's `levelOf` compare them with `===`. Settings that differ only in their last bits would be replaced but not removed.
6. **Levels are effectively "the current mesh plus a placeholder".** There's no multi-resolution use: one source level (a placeholder for STEP, the only mesh otherwise) and the tessellation for the current settings. Every consumer wants one level, picked by the current settings.
