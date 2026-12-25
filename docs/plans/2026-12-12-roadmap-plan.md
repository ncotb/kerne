# Roadmap: the order of the open work plans

Written 2026-12-12 by the Lead, for after the small items of [`2026-12-10-after-0.5.0-plan.md`](2026-12-10-after-0.5.0-plan.md) land on one integration tree. It orders the other open plans by what each needs from the others, groups what the lanes can build at the same time, and ends with the faces tess-kerne still leaves to the fallback (the appendix). Each plan keeps its own steps and decisions; this one only says when.

<!--typst-begin-exclude-->
Contents:

* [The plans](#the-plans)
* [The order](#the-order)
* [Appendix: faces tess-kerne still leaves to the fallback](#appendix-faces-tess-kerne-still-leaves-to-the-fallback)
<!--typst-end-exclude-->

## The plans

| Plan | What | Needs first | Packages it changes most |
|---|---|---|---|
| [target-always](2026-12-10-target-always-plan.md) | every tessellation has a target; `none` removed | nothing | cad-scene (`fallback.ts`, `tessellate.ts`), kerne-cli, the corpus checks |
| [finish-meshDeviationJudge](2026-12-11-finish-meshDeviationJudge-plan.md) | `crit-distance` and `crit-angle` for every mesh with a B-rep, foreign and file meshes included | nothing for the judge; its records (section 1) merge with the slots' | cad-geom or tess-kerne (C++), kerne-workers |
| [mesh-slots](2026-12-11-mesh-slots-plan.md) | a part's meshes by purpose, replacing levels | target-always, then the judge's records | cad-scene, the importers, the pool, kerne-cli, the viewer, the exporters, tess-cache |
| [topological-manifold](2026-12-12-topological-manifold-plan.md) | `splitOf`: manifold by index topology, not by a weld | nothing for steps 1-3; its checks (step 4) go with the slots' manifold checks (section 2b); its files (step 7) after the slots' exporters | cad-scene, tess-kerne, the exporters |
| [typescript-interrogation](done/2026-12-10-typescript-interrogation-plan.md) | cad-brep's sampled TypeScript geometry moved onto cad-geom | nothing | cad-brep, cad-geom, cad-scene (outlines) |
| [persistent-ids](2026-12-10-persistent-ids-plan.md) | ids unique and kept across our save, load and edits | nothing for its measuring and counter; its mesh ids touch what the slots change | cad-brep (builder), cad-heal, step-import, the viewer's picking |
| [native-node-backends](2026-12-12-native-node-backends-plan.md) | native builds in Node instead of WebAssembly | nothing for steps 1-3 (step 3, the process isolation, moved before the slots' pool changes by the user's choice) | tess-kerne, kerne-smlib, kerne-occt, cad-geom, kerne-workers, npm staging |
| [parity](2026-12-08-parity-plan.md) | the viewer's and the CLI's workflows the same; `stepconv` renamed `kerne-cli` | the kerne-workers rename (one rename after the other); its phase 4 (the target at export) after the slots | kerne-cli, cad-scene, the viewer |
| [api-docs](2026-12-10-api-docs-plan.md) | generated API documentation for every library package | its toolchain decision; each package's docs after that package's API settles | every package's sources (TSDoc) |
| [scene-format evaluation](2026-12-10-scene-format-evaluation.md) | our own exact scene format | not in the roadmap: in the backlog (`docs/backlog.md`, "Formats") by the user's choice (2026-12-23); an evaluation, not yet a plan, which must write the slots and the persistent ids | step-export or a new package |
| [mesh-formats-and-subtrees](2026-12-12-mesh-formats-and-subtrees-plan.md) | three.js JSON removed (A); tree paths and `subScene` in cad-scene (B, C); the viewer's sub-tree menus and partial loads (D); kerne-cli's `--subtree` (E); STL and OBJ import and export (F-H) | A after the `kerne-cli` rename; F-H after the slots | threejs-import and -export (removed), cad-scene, kerne-cli, the viewer, the corpus checks, new stl and obj packages |
| [load-independent-checks](done/2026-12-13-load-independent-checks-plan.md) | the browser checks and one corpus check that pass or fail by the host's load made deterministic (conditions, the viewer's own clock, timings relative to the host), and a harness that runs checks under a set load | its two decisions (the loaded run in the gate; `bug24024`'s timeout) | kerne-gui's browser check, one corpus check and the worker limits (step 7) |
| [tess-kerne-failures](2026-12-12-tess-kerne-failures-plan.md) | a round on the faces tess-kerne still leaves to the fallback (the appendix) | late in the roadmap (wave 4), the user's choice; its list refreshed when it starts | tess-kerne, cad-geom's face API, cad-heal |

## The order

### Wave 0: the base (the Lead, serial)

1. The integration tree of the small items, gated once with the corpus; the corpus logs they move rerun overnight (heal_again, brep_corpus, unit_scale, geom_curves, step_roundtrip, geom2d, and the fallback runs of the appendix).
2. The kerne-workers rename, while no branch is open against the packages it touches.
3. The parity plan's phase 1 (`stepconv` to `kerne-cli`), right after, by whoever the user gives the parity plan; the two renames one after the other.

The renames come before wave 1 so that no lane's branch has to merge across them.

### Wave 1: independent work, in parallel

No two of these change the same files much, so the lanes can build them at once and merge each when it passes its gate.

| Work | Lane (by what each lane owns) | Why now |
|---|---|---|
| target-always, all of it | sandbox4 (cad-scene's tessellation and fallback), the viewer agent for its viewer step | it gates the slots |
| finish-meshDeviationJudge: the judge (sections 2, 3 and 5's judge tests), and its decision (C++ in tess-kerne or cad-geom's own module) | sandbox3 (cad-geom, tess-kerne native) | the slots need full records; the judge is the long part and touches nothing the slots change |
| topological-manifold steps 1-3 (the field, tess-kerne's `tc_same_as`, the join, zip, fill and fallback) | a9, with sandbox3 for `tc_same_as` | adds a field and fills it; nothing reads it yet, so it can't break the slots |
| typescript-interrogation (done) | T5 (it built the floor's outlines path) | cad-brep and cad-geom only; it shrinks what the slots must carry |
| native-node-backends steps 1-2 (measure; Node-API for tess-kerne) | a9 after the manifold steps, or the lane free first | new files beside the WebAssembly route; nothing switches to them yet |
| native-node-backends step 3 (process isolation in the pool), moved up from wave 3 by the user's choice (2026-12-13), with decision 4's default flip a commit of its own after its gate | a9 | the lane was free and step 3's decisions were made; a merge across the slots' pool changes in wave 2 is accepted |
| persistent-ids steps 1-2 (measure; the counter), with its decisions | sandbox4 after target-always | the builder and healing, which a9 and sandbox4 just changed: best done while they're fresh |
| mesh-formats-and-subtrees A-E (three.js JSON removed first, merged right after the `kerne-cli` rename and before target-always's kerne-cli changes; then tree paths, `subScene`, the viewer's menus, `--subtree`) | the viewer agent | A touches kerne-cli's tests most, and leaves the slots one importer and one exporter fewer to move |
| api-docs decision 1 (the toolchain) and its generation setup | the viewer agent | new files only; filling the docs waits for each API to settle | (decision 1 taken: TypeDoc on a pinned TypeScript 6 of its own)
| load-independent-checks steps 1-6 and 8 (the harness, then each load-dependent browser check made deterministic) | the viewer agent | kerne-gui's tests only; beside or before the viewer's other wave-1 work |
| load-independent-checks step 7 (`bug24024`'s meshing timeout in roundtrip_corpus), after its decision 2 | a lane (the corpus checks and the worker limits) | small; its own branch |

Every plan's decisions go to the user one at a time, before its lane starts: target-always and the judge's first, since they gate the slots.

### Wave 2: the mesh slots (everyone)

The mesh slots plan with what joins it:
- the judge's records (finish-meshDeviationJudge section 1) as one change with the slots' records (its section 2), "sampled" a value of the check enum;
- the manifold plan's checks by topology (its step 4) with the slots' manifold checks (section 2b): one rewrite of the manifold checks, not two;
- the persistent-ids plan's mesh face and line ids, if its decisions are taken by then, since the slots rewrite the meshes those ids live on.

It touches the most packages, so it goes alone: the lanes take the library and tess-kerne (types, records and triage, importers, pool, exporters, tess-cache; its steps 1-4, 7-8), the viewer agent the viewer (step 6), the CLI step 5 whoever has the parity plan. The plan's own "Who does it" is settled then.

### Wave 3: what builds on the slots, in parallel

Done 2026-12-24 (own-tessellator, gated at combined-gate 4d683c51), except where a row says otherwise: OCCT native included; cad-heal's cornerSplit off by default for its cost (cad-heal's dev notes, Backlog); our own scene format in the backlog.

| Work | Lane | Needs |
|---|---|---|
| native-node-backends steps 4-8 (cad-geom and the oracle, SMLib, OCCT, npm packaging, the corpus on both builds; step 3 moved to wave 1) | a9; step 6 (OCCT) sandbox3, required in this roadmap by the user's choice (2026-12-23) | the slots' pool changes |
| topological-manifold steps 5-7 (other producers and consumers, `topology_corpus`, 3MF and `EXT_mesh_manifold`) | T5 and sandbox4 | the slots' exporters |
| persistent-ids steps 3 on (edits keep ids, the viewer picks by them), except step 7 (our own format), in the backlog with the format | sandbox4, the viewer agent | the slots' meshes |
| parity phases 2-5 (alignments, every input format in kerne-cli, the target at export, appearance overrides) | the viewer agent or a lane | the slots' `meshForExport` (phase 4) |
| mesh-formats-and-subtrees F-H (STL and OBJ import and export, with their checks), with parity phase 3 | the viewer agent or a lane | written once against the slots' `meshesFromFile` and `meshForExport` |
| api-docs: filling TSDoc package by package | the viewer agent, the lanes for their packages | each package's API settled |

### Wave 4: tess-kerne's remaining failures

The [tess-kerne-failures](2026-12-12-tess-kerne-failures-plan.md) round, late by the user's choice (2026-12-12): other work first. Its failure list is refreshed again when it starts (the appendix below dates from before the slots), and its decisions taken then.

### Release points

A release after wave 1 (target-always, the judge, the manifold field, the TypeScript interrogation) is natural, since the slots change the API most; and another after wave 2. The user decides.

## Appendix: faces tess-kerne still leaves to the fallback

A baseline from the latest logs; refreshed from the integration tree by `coverage_corpus` and `kerne_models` over `third_party.txt` and `demos.txt`, one at a time, in the overnight queue after the gate. The refresh replaces this appendix.

### The corpus (`third_party.txt`: 517 files, 3,258 parts, 86,142 faces)

From `coverage_corpus.log` (own-tessellator 9cefb365, 2026-12-07, healed, medium): tess-kerne alone leaves 120 faces without triangles (0.14%), 9 parts of them whole; the fallback then meshes them, apart from faces where SMLib fails too (`as1_motor.step` #1070's).

| Cause | Faces | Where | What might change it |
|---|---|---|---|
| part over 120 s of CPU | 76 | three parts whole: `as1_motor.step` #1070 (18 faces), `bm2_ec_exhaust-A.stp` #9 (58), `bug28366_fuselage.stp` #368 | the time spent in split rounds; t1-clamped; the memory budget's coarsening doesn't apply to time |
| boundary crossing itself in (u, v) | 23 | B-splines in `Median_cx-fs01_bicycle.stp` #2775 (6) and others; planes, a torus (`OCC8228.stp`), a cylinder | t1-offdomain's projection where the p-curve is off the domain; else healing's p-curve repair |
| boundary coincident or through its own point | 9 | planes, B-splines, a sphere; `bug25013_25013face.stp` #4157 | healing |
| winding round a period with no pole to cut to | 3 | cylinders in `Checking_Fixture_Clamping.STEP` #5594 | tess-kerne's cut rule |
| a seam's side unsettled | 3 | a sphere, a torus (`trj4_k1_geo-pe-*`, `bm2_pe_t4-A`) | tess-kerne's seam rule |
| holes or loops without extent, an edge not sampled, no triangles | 6 | planes | each its own case |

The five one-face parts of `bug26451_Test_STEP.stp` (faces #18555, #19169, #19941, #20203, #20441) are among the boundary crossings; healing meshes three of them since (`heal_effect_kerne.log`). On the release tree, `convert_corpus.log` (2026-12-11, with targets) shows what the fallback took in the end: 5 parts whole (2 with no triangles, 3 timed out) and 6 faces in 3 parts.

### The demo models (`demos.txt`: 29 files, 219,853 faces)

From `kerne_models.log` (the same run): tess-kerne alone fails 49 faces, and the fallback meshes every one (no holes).

| File | Faces | Surface | Cause |
|---|---|---|---|
| `cr10-printer.stpZ` | 27 | B-spline | its boundary in (u, v) crossing itself (24) or through its own point (3) |
| `ftc-23511-decode.stpZ` | 18 | cylinder | no cut crossing each winding loop once away from a pole |
| `ftc-23511-decode.stpZ` | 3 | B-spline | its edge loops all within the tolerance of a pole |
| `aquarium.stpZ` | 1 | cylinder | no cut crossing each winding loop once away from a pole |

Two families account for nearly all of them: boundaries crossing themselves in (u, v) (B-splines, 27 here and 23 in the corpus) and winding loops with no cut away from a pole (cylinders, 19 here and 3 in the corpus). With the three timed-out parts, those are the work tess-kerne has left.
