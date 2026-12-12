# Plan: meshes by purpose, replacing levels of detail

The user's redesign of a part's meshes (2026-12-11): a part's levels (`Part.lods`, `Lod`, `MeshedBy`, `addLod`, `chooseLod`) give way to the meshes read from the file and one mesh per purpose (rendering, manufacturing, analysis, export), each mesh carrying the parameters it was made with and the model it was made from. Chosen by triage on full face records, tessellated only where nothing read from the file will do. The current implementation and its problems are audited in [`2026-12-10-lod-audit.md`](2026-12-10-lod-audit.md). The findings below are from viewer-refinement f76e9e38 (2026-12-11). Check them against the branch the work starts from.

## Order

1. [`2026-12-10-target-always-plan.md`](2026-12-10-target-always-plan.md) first: every tessellation has a target, so every tessellated mesh has a slot.
2. [`2026-12-11-finish-meshDeviationJudge-plan.md`](2026-12-11-finish-meshDeviationJudge-plan.md): full face records for every mesh, the file's and the foreign backends' included. This plan's record changes (section 2) and that plan's sampled flag are one change. Its "sampled" becomes a value of the check enum here, not a separate column.
3. This plan.

## Decided (the user, 2026-12-11)

### 1. Types

**`TessellationParameters`**, what a tessellated mesh was made with:
- `primaryBackend`, `fallbackBackend`: `kerne | occt | smlib`; the fallback optional (none);
- `primaryBackendVersion`, `fallbackBackendVersion`;
- `target`: `rendering | manufacturing | analysis` (no `none`: the always-target plan comes first);
- `deflectionLimitMillimeters`, `surfaceAngleLimitDegrees`, `edgeAngleLimitDegrees`, `minTriCornerLimitDegrees`;
- `keepFailingFaces`;
- `capCeiling`, `memoryBudget`: tess-kerne keeps a face that reaches its point cap, coarser, rather than failing it; the ceiling depends on the device (2M triangles a face on phones and tablets, 10M on desktops), and the memory budget lowers caps the same way.

Not included:
- what the target derives (`maxEdge`, the stretch caps and budgets), which stay functions of the target alone. Changing those functions is a redeploy, and a redeploy clears the cache;
- the timeout, which decides nothing deterministically. Whether the fallback meshes a part depends on the machine's load, and the mesh says which faces it took (`facesFromFallback`).

Degrees are stored as the settings give them. The conversion to radians for the backends rounds as `profileSettings` does today, so a setting read back compares equal.

**`Mesh`** gains what `Lod` held:
- `provenance: 'file' | 'tessellated'` (was `Lod.from: 'source' | 'tessellated'`);
- `tessParams?: TessellationParameters`, absent exactly where `provenance` is `'file'`. It subsumes `Lod.linearDeflection`, `angularDeflection`, `edgeAngularDeflection`, `target`, `minAngle` and `backend`;
- `sourceBrepHash?: string`: the model and analysis it was made from, or for a file mesh judged against a model, those. Absent where there's no B-rep (hashing: below);
- `faceTriageRecords: FaceRecords` (was `Lod.records`);
- `facesFromFallback?: 'all' | number[]` (was `Lod.meshedBy`);
- `withheldFaces?: number[]` (was `Lod.withheld`).

A file mesh's stated accuracy (STEP's `CHORDAL_DEVIATION`, `ANGULAR_DEVIATION`, today `Lod.linearDeflection` and `angularDeflection` on a source level) has no place in these fields. Keep it as `Mesh.statedAccuracy`, or drop it now that every mesh is measured. To ask when building.

**`Part.lods`** gives way to:
- `meshesFromFile?: Mesh[]`: every mesh the importer read for the part;
- `meshForRendering?`, `meshForManufacturing?`, `meshForAnalysis?`, `meshForExport?`: each a reference to a mesh of `meshesFromFile` or a tessellated one.

**`Measures`** gains `sourceBrepHash`: the model the measures are of. A part's file meshes are judged against its unhealed model and a tessellation is made from the healed one, so the measures name theirs.

`Lod`, `MeshedBy`, `addLod` and `chooseLod` are removed.

### 2. Face records

- `deviation` -> `maxSurfaceDeflectionMillimeters`; `normalAngle` (radians today) -> `maxSurfaceAngleDeviationDegrees`. Each always has a value where it can be found, `NaN` where it can't.
- `deviationCheck` -> `deflectionCheck`; `normalCheck` -> `surfaceAngleCheck`.
- `CHECK` becomes `measured | bounded | sampled | unmeasured | not-applicable`:
  - **`bounded`**: the value is an upper bound on the face's worst (tess-kerne's derivative bounds, exact on spheres); under the limit it proves a pass.
  - **`sampled`**: the value is a lower bound (the judge's samples, tess-kerne's sampled faces and its normals); over the limit it proves a failure.
  - **`unmeasured`**: no triangles, a surface not evaluated, every sample at a pole.
  - **`not-applicable`**: no B-rep, so the mesh is the shape (deviation and angle 0 by definition, but said so, not measured as 0).
- Judging moves out of the records into triage, which takes the limits of its calling context. Records hold measurements only. tess-kerne reports its worst value where it now reports "passed" without one (its acceptance test computes them anyway).
- `belowMinAngle` is removed: triage counts triangles under the limit in effect, skipping the count where the records' `minAngle` (the face's smallest triangle angle; units to state in cad-scene's README) is already at or above it.
- `expected` and `expectedSource` are removed: triage estimates each face's expected triangles under the profile and target in effect from tess-kerne's size metric (`expectedCounts`), memoized by model hash and parameters. Triage then runs where tess-kerne's module is: the pool's workers.
- cad-scene's README states each field's unit. `RECORDS_VERSION` is bumped; tess-cache's entries of older versions miss.

### 2b. Manifold checks: misoriented edges apart, and vertices (added 2026-12-11)

The three manifold checks are all by edges:
- cad-scene's `manifoldProblems` (`src/mesh.ts`: 3MF export's `model` objects, `stepconv_corpus`);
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
  - A vertex can also be non-manifold across faces, where shells touch at a point, so the part's joined mesh gets the same vertex check. Whether a part that's a closed solid with two shells touching at a vertex is an error under each target is a decision for the user.
- **`manifoldProblems`:**
  - the vertex check added;
  - its result as data (counts by kind), not text. Today it returns strings, which 3MF export puts in its message and `stepconv_corpus` counts. Data keeps the rule that nothing decides by text, and the message is built from it.
- **`closesUp`:** the vertex check for caps (a section through a touching vertex) only if a case shows it matters. Its job is whether a mesh closes up, which edges already decide.
- **`corpus_checks/manifold_corpus.ts`:** counts the new kinds per backend; how many corpus meshes have non-manifold vertices measured before deciding the targets' levels.
- **Tests:** two tetrahedra sharing a vertex (passes the edge checks today, must fail the vertex check); a fan split at a vertex within one face; a Moebius strip (misoriented, not overused); a cube with one triangle turned (misoriented, orientable). Planted bugs: the fan walk stopping at the first fan, misoriented counted as overused, a shared vertex across faces missed.

This part doesn't depend on the slots, so it can be built ahead of the rest of this plan, with its own `RECORDS_VERSION` bump.

### 3. Triage's choice

- The best mesh under a target and the limits in effect: the coarsest that meets them (fewest triangles), not the finest; then today's order of criteria.
- **A part without a B-rep** (glTF, three.js, 3MF, STEP tessellations alone) keeps the best of its file meshes even where it fails, with diagnostics saying what it fails. There's nothing else to draw or write. This must agree with the always-target plan's `--exclude-failing-parts` and `--exclude-failing-faces`.

### 4. Loading (the viewer and the CLI) and Mesh again (the viewer)

0. The importers put every mesh read into `meshesFromFile`. glTF, GLB and three.js give exactly one a part, 3MF at most one, STEP zero or more beside at most one B-rep.
1. **Choosing from the file's meshes.** For each part, triage picks from `meshesFromFile`, by their records and the profile in effect (the settings' or the arguments' deflection and surface angle), at most one for each of `meshForRendering`, `meshForManufacturing` and `meshForAnalysis`.
   - Records for a B-rep part's file meshes need the judge and the oracle against its model (pool jobs), so such parts show nothing until judged. The user accepts that: STEP files with both are uncommon, and our own exports will carry their records (finish-meshDeviationJudge, section 6).
   - A part without a B-rep is drawn at once. Its diagnostics follow when its records are made.
2. **The CLI's export mesh.** `meshForExport` is the slot of `--target` (or its default), which may be empty.
3. **Healing and tessellating** only the parts with a B-rep and no `meshForRendering` (the viewer) or `meshForExport` (the CLI).
   - Healing first, where it's on and the model isn't currently healed with these fixes and this healing version (cad-brep's `healingOf`; healing off puts a healed model back).
   - On Mesh again, a tessellated `meshForRendering` is kept as it is if and only if its `tessParams` match the settings exactly and its `sourceBrepHash` equals the current model's. Step 1 runs again first, from `meshesFromFile`, under the new settings.
4. **Measures without tessellating.** Parts not tessellated may still need oracle measures: in the viewer every part with a B-rep; in the CLI a part with a B-rep whose measures go in the output.
   - A new pool job type heals (as in step 3) and measures, without meshing.
   - The measures name their model (`Measures.sourceBrepHash`).

The CLI writes each part's `meshForExport`; the viewer draws each part's `meshForRendering`.

### 5. The viewer's exports

- **The modal.** The export dialog gets a **B-rep meshing...** button below the format selector. It opens a dialog with a copy of the B-Rep Meshing settings, started from the viewer's own, with the target set as the CLI's default sets it:
  - rendering for glTF, GLB and three.js JSON;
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

- **Keys and metadata.** A store holds meshes made under one `TessellationParameters`, its top-level metadata. Its keys are the hashes of the models and their analyses (below).
- **Clearing.** A store whose parameters differ from the request's is cleared whole. In the viewer, switching profiles clears it, which the user wants.
- **Failures aren't cached:** a failure may be a transient timeout on a loaded machine. A usable mesh is cached whichever backend made it, whatever the timeout was.
- **The corpus rounds** order their checks so those meshing at one set of parameters run together (the six at the coarse profile, then `stepconv_corpus` at medium), since a change of parameters clears the round's store.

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
   - `validate` checks the invariants: `tessParams` exactly on tessellated meshes; a slot refers to a file mesh or a tessellated one.
2. **Records and triage** (section 2, with finish-meshDeviationJudge):
   - the fields and enum;
   - judging in triage by its context's limits;
   - expected counts by tess-kerne's size metric in the workers;
   - the coarsest-first choice;
   - the rule for parts without a B-rep.
   - the manifold checks (section 2b), unless built ahead.
3. **The importers:** step-import, 3mf-import, cad-scene's `tree-import.ts` (glTF, three.js) fill `meshesFromFile` and stop making levels. Our extras' level metadata (glTF, three.js, 3MF's `ours.ts`) is read into `tessParams` and records.
4. **The pool:**
   - the judge-and-records job for file meshes;
   - the heal-and-measure job (no meshing);
   - healing by `healingOf` against the settings.
5. **The CLI** (stepconv): steps 1-4 of section 4; `--json` and the summary name each part's export mesh and where it came from.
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
   - STEP export writes `meshForExport`, and with section 6 of finish-meshDeviationJudge its records.
8. **tess-cache** (section 6):
   - the store's parameters as metadata, keys by model hash, cleared on change;
   - no failures;
   - the format tag bumped;
   - the corpus rounds ordered.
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
   - the corpus checks that read levels (`export_view`, `roundtrip_corpus`, `step_roundtrip`, `stepconv_corpus`, `unit_scale`) and their logs.
10. **Docs:** cad-scene's README (Part, Mesh, the slots, records, triage, tessellating), kerne-cli's, kerne-gui's README and dev notes, tess-cache's, step-import's and the 3MF, glTF and three.js packages' (what they read into `meshesFromFile`). CLAUDE.md's Decisions where they name levels.

**What reads levels today** (files using `lods`, `Lod`, `addLod`, `chooseLod` or `MeshedBy`): cad-scene 12, kerne-gui 5, step-export 2, step-import 1, kerne-cli 1, 3mf-import 1, corpus checks 5.

## Who does it

The work overlaps the Lead's own-tessellator lanes (cad-scene's tessellation, the pool, the corpus checks, tess-kerne's reporting) without being theirs. To be organized when it starts: the Lead's lanes the library and tess-kerne, this session the viewer, or another arrangement.

## Backlog from this plan

- glTF and 3MF export writing part by part, so `meshForExport` is cleared per part (section 5).
- SharedArrayBuffer through a cross-origin-isolating service worker (coi-serviceworker). The viewer's URL loads already go through CORS (`fetch`), and Hugging Face sends CORS headers, so what it costs is cross-origin embeds without CORS headers. Safari needs the `require-corp` mode. Untested; independent of this plan.
