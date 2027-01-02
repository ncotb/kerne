# Backlog

Known work not yet scheduled. Work that belongs to one package is in that package's `docs/dev-notes.md`, under "Backlog"; this list holds the rest: new formats, work across packages, the tests', and open questions.

<!--typst-begin-exclude-->
Contents:

* [Each package's](#each-packages)
* [Formats](#formats)
* [Geometry and tessellation](#geometry-and-tessellation)
* [The server and its clients](#the-server-and-its-clients)
* [Tests and checks](#tests-and-checks)
* [Dependencies](#dependencies)
* [Documentation](#documentation)
* [Open questions](#open-questions)
* [Evaluated, not taken](#evaluated-not-taken)
<!--typst-end-exclude-->

## Each package's

- STEP: [step-parser](../packages/step-parser/docs/dev-notes.md) (large files, Part 21 edition 3), [step-schemas](../packages/step-schemas/docs/dev-notes.md) (dictionaries, WHERE rules), [step-import](../packages/step-import/docs/dev-notes.md) (PMI, attributes, materials, SHUOs, tessellated extras, styles).
- The model and the scene: [cad-brep](../packages/cad-brep/docs/dev-notes.md) (the canonical model's rules not built, baked copies' consumers), [cad-scene](../packages/cad-scene/docs/dev-notes.md) (adaptive deflection, maximum chord, levels of detail in use).
- Our kernel: [tess-kerne](../packages/tess-kerne/docs/dev-notes.md), [cad-heal](../packages/cad-heal/docs/dev-notes.md), [cad-geom](../packages/cad-geom/docs/dev-notes.md), [cad-oracle](../packages/cad-oracle/docs/dev-notes.md).
- The other backends: [kerne-occt](../packages/kerne-occt/docs/dev-notes.md), [kerne-smlib](../packages/kerne-smlib/docs/dev-notes.md).
- Exporters: [gltf-export](../packages/gltf-export/docs/dev-notes.md), [3mf-export](../packages/3mf-export/docs/dev-notes.md).
- The viewer: [kerne-gui](../packages/kerne-gui/docs/dev-notes.md).

## Formats

The research behind these is in [`file_format_research.md`](file_format_research.md).

- **OCCT BREP and FreeCAD**, import and export through the B-rep model: our BREP parser into the model, BREP written by our own writer or by OCCT after the native builder (file_format_research.md, "OCCT BREP"); OCCT documents (`.xbf`) with them; then QIF; IGES's MSBO form if IGES is taken up.
- **Our own scene format**, writing and reading a whole scene exactly: its B-rep and analysis buffers, the mesh slots, every persistent id and the counter (`plans/2026-12-10-persistent-ids-plan.md`, step 7, and step 10's path form for scene nodes). The evaluation, `plans/2026-12-10-scene-format-evaluation.md`, leans to JSON plus raw buffers in a zip container; a plan is written from it when the format is taken up.

## Geometry and tessellation

- An on-demand check for geometric self-intersection, of meshes and of B-reps (faces crossing each other or themselves), apart from meshing; meshing checks topology only (oriented manifold per closed shell).
- Native backends for Node (the CLI and other Node consumers), beside the WebAssembly modules every host runs today: a Node-API binding over each backend's C API (the functions the WebAssembly glue calls), lifting WebAssembly's 4 GB limit on a part and and running at native speed (tess-kerne keeps about 160-190 bytes per triangle, so a part past roughly 15-20M triangles fits only natively). What it takes: prebuilt binaries per platform for npm, the WebAssembly modules the fallback where none is prebuilt; the backends in child processes rather than worker threads, since a native crash ends the process where a WebAssembly trap is caught (kerne-workers); a native OCCT build beside the WebAssembly one; the mesh cache's key naming the build, as native and WebAssembly results may differ in their last bits; the corpus checks run on both.
- A strict mode for bit-identical results across platforms, at a cost in speed and complexity ([tess-kerne's dev notes](../packages/tess-kerne/docs/dev-notes.md): what differs and the fixes measured; [cad-geom's](../packages/cad-geom/docs/dev-notes.md)).

## The server and its clients

`kerne-cli serve` and the viewer as its client ([kerne-cli's README](../packages/kerne-cli/README.md), [kerne-gui's dev notes](../packages/kerne-gui/docs/dev-notes.md)).

- **A client's own choice of what it looks at:** which of a part's meshes a client draws when the shared target isn't rendering, fetched on demand; and, considered with it, meshes made for one client at another profile than the shared one (coarse for a phone), the server keeping a rendering mesh per profile in use.
- **A follow mode:** a client following another's camera, and its section, the cameras relayed by the server at a bounded rate.
- **The server fetching a model from an address a client names:** off unless the operator turns it on with an option naming the address prefixes allowed (redirects kept inside them, the size and time bounded), as one more kind of source, the protocol otherwise unchanged. Any address at all is not wanted: a client could then have the server ask its own network.
- **Recordings on the session's commands:** the viewer's recorder records what its user did, not the session's commands, so a server's log (`--log`) can't be replayed as a recording, nor a recording made as a client replayed against a server. With the recorder on commands, one stream would serve both.
- **Roles and more than one session:** read-only clients, each user's selection in its own colour, other users' pointers and cameras; several sessions in one server process (today: run two servers), and sessions that outlast the process.
- **Slow or intermittent clients,** beyond the box a lost connection puts up and the join that follows.
- **More compression:** blobs are sent as brotli (`Content-Encoding`), about a third of their size. meshoptimizer's lossless vertex and index codecs under it would make meshes smaller still, by an amount not measured on thin meshes, for an encode step on the server and a decode step in each client; zstd compresses several times faster for a little more size, where browsers take it; the events' JSON isn't compressed. About... shows a scene's size decoded, not what crossed the network (`PerformanceResourceTiming.encodedBodySize` has it).
- **Undoing an open, at once:** it opens the source before again, read and meshed afresh but for the mesh cache; the server could keep the last scene's events and blobs under a budget.
- **A client's rough edges:** a page in a background tab shows a scene opened meanwhile only once it's in front; a client asking for a second edge detection run during its own first is refused (the standalone viewer replaces the first), since a cancel could stop another user's work.

## Tests and checks

- The mcad-step catalog (`scripts/mcad-catalog.ts`) has each file's size, hash, schema, unit, parts, faces, bounding sphere, triangles per profile, errors, warnings and meshing time; still to add: edges, solids and surface kinds, the bounding box, the oracle's total area and the volume where closed, the faces that fail and which backend meshed what share, and triangles for the other targets. Each is a `VERSION` bump (every entry computed again), with its meshing time measured on an idle host.

- **kerne-cli: a part failing its target for its mesh alone, on the best-effort path:** no test's file has a closed shell whose mesh stays open (or not oriented) after the join, so `convert`'s summary's `parts.notManifold` under best effort (read before the failing parts' levels go) has no test; a planted read after them survives. A cube with a face dropped from its closed shell isn't judged closed, so it doesn't serve. Add the case when a natural fixture turns up (a corpus file, or a model from the join's or the fill's tests).
- **products_occt's differences from OCCT, classified:** its log lists files with B-rep vertices not found among OCCT's mesh vertices (some all of them: `bug33261.stp`, `bug24383_224013.stp`, `trj4_s1-ai-214.stp`) and files occt-import-js fails on; each is our placement or unit, OCCT's reading, or the input's, and until they're classified as data the check is a survey that doesn't fail on them.
- `backend_speed.ts` and `cache_check.ts` run again and their logs committed, with low power mode off and the CPU idle.
- Planted runs counted apart from the results, as heal_again's (plants as extra work, on copies, counted only as planted and seen), so a planted run is also a reference run and needs no `PLANTED RUN` banner. Cheap where the plant goes into an in-memory copy before a pure judgement, or acts on results after meshing (the copy judged beside the real one): brep_corpus, area_model, brep_geometry, pcurve_corpus, geom2d_corpus, geom_curves, classify_corpus, unit_scale, oracle_corpus, kerne_corpus, manufacturing_corpus, coverage_corpus. Not cheap where the plant changes what a backend meshes or writes, so a second pass doubles the backend's work: native_route, step_route, step_roundtrip, roundtrip_corpus, bake_occt. heal_effect's plant fails every part's healing, a different run by nature.
- **A planted run on a sub-list fails its own verdict:** heal_again (PLANT=1, its log's environment) on a short list of files reports "planted run failed: N of 0 plants seen" (6 of 0 on 5 files, 0 of 0 on 1) and exits 1, whatever the healings found; the full list reconciles. A run split into lists needs its plants counted across them, or PLANT=0 on each and one planted run.
- **`test/runner.test.ts`'s "runFiles within MEM_BUDGET" fails now and then under a full `npm test`:** once, the files' noted starts and ends began `['+f3', '-f3', '+f5']` where it asserts `['+f3', '-f3', '+f1']` (the 60, the largest that fits, third); run alone it passed every time, and the full suite again passed. Find whether the runner can start the 50 before the 60 under load (a real ordering bug) or only the noted order can differ (the assertion too strict), and fix that one.
- **firetherm (`bug29979_firetherm_12.step`) meshes 2.4 x faster inside a full convert_corpus run than alone:** at the same `--workers 1`, with the same 1777298 GLB triangles and no part to the fallback, its parts' meshing time (the summary's `work`) is 164 s in the full run against 397 s alone (`kerne-cli convert`, or convert_corpus on a list of it alone at `CHILDREN=1`), its healing about the same (514 s against 456 s); its wall time 237 s against 576 s. Not the judge (stubbed out, the outputs byte-identical) nor the build (native and wasm alike alone). Find what differs (the order the parts reach the worker, what the run's other files leave warm, the native workers' processes) before taking either as firetherm's time. The runs, their per-file summaries and scripts are in `workdir/2026-12-15-firetherm-meshing/` (local to the host that made them).
- **step_route counts faces healing turned on purpose as inverted:** `orientShells` turning a sewn shell's faces outward shows in (d) as faces inverted against OCCT's meshing of the file's own subset (`wgehaeuse_surface`: about 1000 faces, every one of its 36 sewn shells outward). Telling them apart from real inversions needs the healed model's own record of which faces healing turned, read by the check, not a guess in the check. Whether healing should record turned faces is its own question (cad-heal).

## Dependencies

- `npm audit`'s moderate advisories on glob and minimatch, reached through kerne-gui's `vite-plugin-pwa` (via `workbox-build`): the fix is `vite-plugin-pwa` 1.1.0, a breaking change for the viewer's build, to be tried with the viewer's browser check.
- **The native bindings' loader, one copy per package:** `nativeFile`, `triesNative`, `workerIsolation`, `loadNative` and `bindingOf` are written out in each of tess-kerne's, kerne-smlib's and kerne-occt's `src/index.ts` (cad-geom's and cad-oracle's `src/core.ts` the first two and the loading), the same but for the file's name, the binding's calls `bindingOf` checks and the diagnostic's code. A helper shared by the five (in cad-scene, which they all depend on) would keep them alike; it touches every package with a binding, so it waits for a quiet moment.

## Documentation

- A live documentation site: a subset of the Markdown documents published, with PDFs of them made by `scripts/md2pdf.sh` (Typst, pinned) as the viewer's builds once made the README's and the STEP tutorial's.

## Open questions

- JT's "combining formats" clause, as it applies to converting JT to glTF or 3MF (`file_format_research.md`, which has the formats' other open questions).
- The STEP schemas' open questions are in [step-schemas' dev notes](../packages/step-schemas/docs/dev-notes.md).

## Evaluated, not taken

**Kernels as tessellation backends.** Each was read (and BRL-CAD run) and not taken; the full evaluations are in `git show V0.4.1:docs/backends.md`.

- **BRL-CAD** (`libbrep`'s CDT through `step-g`; LGPL-2.1 only, usable as `kerne-occt` is, a separate LGPL package): not pursued. A native spike over the corpus: its fast mesher meshes most of the faces OCCT fails, but `step-g` loses 18 % of faces in conversion, gets over a thousand analytic faces' geometry wrong (as `ON_RevSurface`s), and the fast mesher doesn't honour the requested tolerance; the rigorous one meshes all or nothing per B-rep and refused most. No clean subsystem compiles alone (STEPcode, `libbu` and its base libraries). What would reopen it: a wrapper building openNURBS B-reps from our model (skipping `step-g` and STEPcode), with the fast mesher holding the tolerance; its `trim_sample` callbacks let a host give two backends the same edge discretization, for a per-face fallback without cracks.
- **Solid Core** (tangency-labs, a Rust port of SMLib, Apache-2.0): about 900 k lines of safe Rust checked against the C++, `wasm32-unknown-unknown` a target, its own STEP reader and tessellator, API 0.0.x; its builder keeps faces' STEP ids but doesn't expose them. Undecided, not measured on our corpus (it would need face ids exposed, or our model's builder ported to it). Its log of SMLib defects (over a thousand entries) is worth reading for kerne-smlib.
- **SINTEF's GoTools, SISL and TTL** (read, nothing built): SISL has NURBS curves and surfaces but no trimmed faces, B-rep or meshing; GoTools has trimmed faces (`CurveOnSurface`, a home for p-curve-only edges) but meshes for viewing only (a grid in (u, v), no chord height or angle, faces not sharing boundary points); TTL is a 2D constrained Delaunay building block with plain floating-point predicates and no refinement. All three are AGPL-3.0-or-later with a section 7(b) term requiring "the producer line" in every data file made with them, which would reach every mesh and export: a question for counsel before any use beyond an oracle in checks. Reopen for an oracle (cad-geom's dev notes), not a backend.

**Prior art** (commits in `third_party/README.md`); none is a dependency except OCCT and stepcode.

- **web-ifc** (C++ -> WASM, MPL-2.0): fast browser Part 21 parser for IFC and trimmed NURBS; the closest architectural analogue.
- **verb** (MIT): NURBS, no trimmed surfaces. **tinyspline** (MIT), **tinynurbs** (BSD-3): NURBS evaluation. **SolveSpace** (GPL): reference only. **cdt2d**, **poly2tri.js**, **earcut**: 2D triangulation.
- **SFA** (NIST, Tcl) walks product structure through closed IFCsvr and tessellates through STP2X3D (OCCT).
- Other OCCT WASM packages: `occt-wasm`, `@bitbybit-dev/occt`, `opencascade.js`.
- Not obtainable: the CAx-IF round-robin files (members only) and the ISO standards; the corpus stands in for the first, the EXPRESS schemas and OCCT's behaviour for the second.
