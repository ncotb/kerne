# Plan: the TypeScript interrogation

The backlog item, now closed ([`docs/backlog.md`](../../backlog.md), "Geometry and tessellation"): "The TypeScript interrogation still sampled, moved onto cad-geom or kept with its limits stated". To be done after the 0.5.0 release. The findings below are from own-tessellator 89fdacf8 (2026-12-10) and the Lead's answers that day; check them against the branch the work starts from. Updated 2026-12-12 against viewer-refinement 9bd58f06, after its 0.5.0 merge: `Brep.outline` is gone (7977480e), and cad-geom's dependency on cad-brep is a runtime one.

<!--typst-begin-exclude-->
Contents:

* [Status](#status)
* [What is sampled, and who calls it](#what-is-sampled-and-who-calls-it)
* [What cad-geom already has (the Lead)](#what-cad-geom-already-has-the-lead)
* [Dependencies](#dependencies)
* [Decisions](#decisions)
* [Callers of the break](#callers-of-the-break)
* [Steps](#steps)
<!--typst-end-exclude-->

## Status

- **Done.** Decisions 1-6 are built, and the backlog item is closed. The commits:
  - e3409309: cad-brep's searches leave it (decisions 2 and 6): `nearestParam`, `nearestParams`, `edgeParams`, `Patch` and `PATCH_TREE_MIN` to cad-geom's TypeScript layer, and the builder's private sampled search with its ambiguity guard;
  - 7220f8f4: `faceOutlines` (with `FaceOutlines`, `MAX_OUTLINE_POINTS`, `OutlineOptions`) moved to cad-scene, each edge's parameters cad-geom's `Geometry.edgeParams`;
  - 2f404f4f: cad-scene's crit-area bulge on cad-geom's `invertCurve` over each edge's parameters;
  - b7be063a: step-export's edges with vertices and no range trimmed at cad-geom's `Geometry.edgeParams`;
  - bba7c15c: cad-scene's area oracle retired (decision 4), the independent reference in cad-oracle's `test/reference/`;
  - d1a820f1: cad-geom's `edgeParams` gives an edge with a 3D curve and no vertex at an end its curve's domain by its sense (decision 5);
  - 64a7ac20: step 8's corpus logs (brep_geometry, geom_curves, oracle_corpus, smlib_occt).
- **step-import's two judgements stay where they are** (the user's decision): which of a seam's two p-curves each use takes, and whether two p-curves on one surface coincide. They run while the file is read, before a model exists for cad-geom, and they evaluate at fixed parameters without a search. Their limits are stated in step-import's dev notes: the side test at the middle parameter, and 5 points of a bounded range or 3 of an unbounded one.
- A failure was on record before the move: off a surface, the sampled `nearestParams`'s Gauss-Newton could stop at its first sample (undamped steps). On a wavy bicubic surface it left a point 1.37 away 2e-4 farther than a dense search finds (cad-brep's dev notes).

## What is sampled, and who calls it

| Function | Where | Callers |
|---|---|---|
| `nearestParam` | cad-brep `src/geometry.ts` | cad-brep's own curve evaluators (their `param` fallback), `corpus_checks/brep_geometry.ts` |
| `nearestParams` | cad-brep `src/geometry.ts` | cad-scene `src/bulge.ts`; corpus checks `brep_geometry`, `kerne_corpus`, `smlib_occt` |
| `edgeParams` | cad-brep `src/geometry.ts` | `faceOutlines`, cad-scene `src/area-oracle.ts`, step-export `src/geometry.ts`, corpus checks `brep_geometry`, `geom_curves`, `oracle_corpus` |
| `faceOutlines` | cad-brep `src/outlines.ts` | cad-scene `src/tessellate.ts` only (`outlined`: the outlines of the faces that fail to mesh, from the part's model, on `tessellateScene`'s calling thread after the pool's work, where `outlines` is asked) |
| seam p-curve choice, coinciding p-curves | step-import `src/brep.ts` | the importer: which of a seam's two p-curves each use takes (a side test at the middle parameter), and whether two p-curves on one surface coincide (compared at 5 points of a bounded range, 3 of an unbounded one) |
| the area oracle | cad-scene `src/area-oracle.ts` | its own evaluations, through `edgeParams` |
| `area_oracle.ts` | `corpus_checks/` | its own evaluators and `nearestParam`, independent of cad-brep |

**Where the search hides:** each curve evaluator's `param` method (point to parameter) answers by formula for lines, circles, ellipses, hyperbolas and parabolas. B-splines, and any finite curve without a formula, fall back to `nearestParam`. For surfaces the split is already outside the evaluators: callers use `s.params` where a surface has a formula, else `nearestParams`. cad-brep's builder uses the evaluators only for points and ranges, never the search.

## What cad-geom already has (the Lead)

| Sampled | cad-geom / cad-oracle |
|---|---|
| `nearestParam` | `invertCurve` (global, within a range, to a tolerance) |
| `nearestParams` | `invertSurface` (within a box), `faceLocalFoot` |
| `edgeParams` | `Geometry.edgeParams`, native: cad-heal's fixes already call it |
| seam and p-curve judgements | `classifyOnFace`, `facePieces`, `edgeParams`, `projectionRecord` |
| the area oracle | cad-oracle's face areas, with stated errors |

**Checked (step 2, 2026-12-15, on t5-develop 3666706e):** every 4th corpus file up to 10 MB (128 files, 305 parts), the probes and their output in `workdir/2026-12-15-interrogation-step2/`.

- **`edgeParams`:** `Geometry.edgeParams` against cad-brep's on every edge (about 46,000). On the models as imported (healed) they agree everywhere: 9 differ by under 1e-7 relative, the sampled search the less accurate (up to 7e-8 mm in the points). Unhealed, 48 edges (all in `wgehaeuse_surface`) have a 3D curve and no vertices: cad-brep (and tess-kerne's `edges.cpp`) give them the curve's range by the edge's sense, cad-geom `noPcurveRange`, which cad-heal relies on (its `segmentJoin` runs first for that reason). cad-geom now gives them the curve's range too (decision 5).
- **`nearestParams`:** `invertSurface` over the surface's domain against it, on every surface without a closed-form inverse, at its faces' vertices and at those moved off the surface along its normal by 1 % of the part's size. On the surface: the same distance or cad-geom nearer everywhere (32 nearer, by a few 1e-6 mm). Off it: cad-geom nearer at 2290 of 9349 points, the sampled search missing by up to 0.19 mm (`trj5_s1-in-214` surface #1303); cad-brep nearer at 38, by about 1e-5 mm, each where cad-geom says ambiguous, and on `bug25823_280612` the nearer foot not among its alternatives either; cad-geom `noConvergence` at 4 (`bug25287_bad_tess_face_plus`). The callers' points are on or near their surfaces (curve points, mesh vertices), where cad-geom is never farther.
- **Curves' `param` fallback:** cad-scene's `bulge.ts` finds each boundary sample's nearest curve point by `param`, the sampled `nearestParam` for B-splines; moved onto `invertCurve` over each edge's parameters (`Geometry.edgeParams`), one search per edge for all of a face's samples, and its surface normal's parameters onto `Geometry.nearestParams`. `chordBulge` runs where records are made, in the pool's workers too, so they load cad-geom beside cad-oracle (`oracleHere`); its cache holds the model's `Geometry`, opened on the first face measured, and is disposable.
- **step-import's seam judgements:** no search: the seam's choice evaluates both p-curves at the middle parameter, the coincidence test at 5 points of a bounded range. They run while the file is read, before there is a model for cad-geom to open, so they stay as they are.

## Dependencies

- **No cycles today in code that runs** (every package's `src/` imports followed). The only cycle runs through test files: step-import -> cad-heal (runtime), cad-heal -> step-export (`test/scene.ts`), step-export -> step-import (`test/export.test.ts`, `test/readback.ts`). These are devDependencies, harmless.
- **cad-brep -> cad-geom would be a cycle in code that runs:**
  - cad-geom's `src/index.ts` imports `BrepFormatError` from cad-brep.
  - cad-oracle imports the analysis helpers and `sha256WordsJs` from it.
- **cad-geom reads the buffer in C++, not through cad-brep's TypeScript.** `cad_brep.h` is generated from cad-brep's `layout.ts`, and a test checks it is current. That is a build-time dependency of cad-geom (and cad-oracle) on cad-brep, in the same direction as the runtime one. That is accepted: one direction, cad-geom reading cad-brep's format.
- cad-geom's `package.json` lists cad-brep as a runtime dependency, matching `src/index.ts`'s import (fixed in the 0.5.0 merge, 52e36a06).
- **No cycle for the other callers:**
  - cad-scene already depends on cad-oracle;
  - step-import already depends on cad-geom, and `import.ts` already takes a `GeomModule` for healing.

## Decisions

1. **How callers get the module: decided (the user, 2026-12-13), a handle loaded at startup.** cad-geom is loaded once (`init` is async), then called through a synchronous accessor that throws its own error class with a code (not ready) when called before loading. App startup time is not a concern. The alternatives were:
   - (b) the module passed in, as step-import's `import.ts` takes a `GeomModule` for healing: explicit, so the types catch a missing module, but every signature on the path gains a parameter that callers thread through;
   - (c) the sampled TypeScript kept for callers that must have no dependencies, with its limits stated: no new dependency there, but two implementations with different answers, and the recorded `nearestParams` failure stays wherever it applies.

   With (a), a host that forgets to load fails at its first call, by the error's code, rather than at type-check, so every host loads it at startup (step 1) and the tests check the not-ready error (step 7).
2. **How to avoid cad-brep -> cad-geom: decided (the user, 2026-12-13), the functions move up a level.** `nearestParam`, `nearestParams`, `edgeParams` and `faceOutlines` leave cad-brep, its curve evaluators keep `param` only where a formula gives it, and callers move; dependencies stay one-way and plain, and the API break is accepted (alpha). The alternative was (b) cad-brep declaring an interface of the searches that each host fills in at startup: the API and every caller stay put, but correctness depends on wiring a new host can forget beside decision 1's load, the dependency is still there behind a registration, and a forgotten one fails at run time (or, falling back to sampling, answers differently without a word).
3. **Where the moved functions go: decided (the user, 2026-12-13), split.** The searches (`nearestParam`, `nearestParams`, any wrapper of `Geometry.edgeParams`) go into cad-geom's TypeScript layer, beside the module they call; `faceOutlines` goes into cad-scene beside its one caller (`tessellate.ts`). cad-scene gains a dependency on cad-geom, which it needs for `bulge.ts` and `tessellate.ts` whichever home; step-export one too, for `edgeParams`. The alternatives were:
   - (a) everything in cad-geom's TypeScript layer: the interrogation with its module, and a caller wanting a search without the scene model doesn't pull in cad-scene; but `faceOutlines` (display polylines for faces that failed to mesh) is a meshing concern, not interrogation;
   - (b) everything in cad-scene: the outlines' and `bulge.ts`'s callers already there, and step-export already depends on cad-scene; but geometric searches in the scene package, so anything wanting one (cad-heal, the corpus checks) pulls in the scene layer.
4. **The area oracles: decided (the user, 2026-12-13).**
   - **`corpus_checks/area_oracle.ts` stays sampled and independent of cad-geom, its limits stated.** It is the reference the oracle checks judge the others by, and moving it onto cad-geom would judge cad-geom by cad-geom ("expectations written independently"). It gets its own copy of the integral, which it now shares with cad-scene's `area-oracle.ts`. The alternative was (b) moving it onto cad-geom's searches: one search implementation in the repository, but a cad-geom bug could agree with itself and pass. **Where it lives (the user, 2026-12-13):** the independent reference, the file side (`corpus_checks/area_oracle.ts`'s reading of the STEP file) and the model side (`modelFaceArea`, with its own sampled edge parameters), with the integral, moves into cad-oracle's `test/reference/`, beside the tests that judge cad-oracle by it; the corpus checks import it from there, as `heal_again` imports cad-heal's test utilities and `step_roundtrip` step-export's `test/compare.ts`. A package test never imports from `corpus_checks/`. The alternative was dropping the model side (less code kept, but cad-oracle's tests and the corpus checks would compare against the file-side reference alone, which can't see faces healing changed).
   - **cad-scene's area oracle is retired: cad-oracle is the only one.** Every host that judges meshes loads it at startup, and a judge without it fails by its code rather than falling back. One oracle with stated errors, no second set of evaluators, and its `edgeParams` use goes. The alternatives were (b) keeping it as a second opinion and each thread's default, moved onto cad-geom's `edgeParams` (hosts without cad-oracle still judge analytic faces, but two oracles to keep and the second no longer independent), and (c) keeping it sampled outside the move (independent, but a sampled search left in cad-scene, named with its limits).

5. **An edge with a 3D curve and no vertex at an end: decided (the user, 2026-12-15), cad-geom's native `edgeParams` gives it its curve's domain by its sense** (none where that's unbounded), the rule cad-brep's `edgeParams` and tess-kerne's `edges.cpp` already follow: one rule everywhere. The face API's answers for such edges change (they were `noPcurveRange`, which cad-heal's `segmentJoin` relied on), so cad-heal's order and comment are checked again by its lane, and heal_effect and heal_again are made again once, after the edge-curve merge. The alternative was (b) the moved TypeScript `edgeParams` adding the rule over the native answer: the face API and healing untouched, but the two answers differing for such edges.
6. **cad-brep's own parameters at runtime: decided (the user, 2026-12-16), a private sampled search in cad-brep with an ambiguity guard.** The builder needs a point's parameter on a curve without a closed form in two places: `acrossJunction` (an edge's vertices on a closed B-spline, to split it at the junction) and trimmed curves' point trims (`curveRange`). These run inside the builder, synchronously, with no host module. cad-brep keeps a sampled search for them, not exported and used by nothing else, its limits stated. Where a second local minimum is also within tolerance of the point (the curve passes the point twice, so which one the source meant can't be told), the search gives no parameter rather than pick one, and the builder says so with a diagnostic (code and data). `nearestParam`, `nearestParams` and `edgeParams` leave cad-brep as decision 2 says, and the evaluators' public `param` no longer falls back to sampling: it gives a parameter only where a formula does. The alternatives were (b) the builder taking an inverter from its host (cad-geom's, through the C API: a builder that can't run without a loaded module, and new C API work) and (c) keeping the sampled fallback in `param` and removing only the exports (every evaluator's `param` still sampled, silently choosing on ambiguous points).

## Callers of the break

Every import of what leaves, on own-tessellator 9b7a69e9 (import statements parsed, not words matched: `faceOutlines` is also a `Mesh` field, read by cad-scene and kerne-gui, which stays; cad-heal's and cad-oracle's `edgeParams` are already cad-geom's). Nothing may be left on a removed export: step 8's typecheck and `npm test` find what this list misses.

**Leaving cad-brep** (`nearestParam`, `nearestParams`, `edgeParams`, `Patch`, `PATCH_TREE_MIN`, `faceOutlines`, `FaceOutlines`, `MAX_OUTLINE_POINTS`, `OutlineOptions`):

| Importer | Names | Moves to |
|---|---|---|
| cad-scene `src/bulge.ts` | `nearestParams` | cad-geom's search |
| cad-scene `src/tessellate.ts` | `faceOutlines` | cad-scene's own (decision 3), on cad-geom's `edgeParams` |
| cad-scene `src/area-oracle.ts` | `edgeParams` | goes with the oracle (decision 4) |
| step-export `src/geometry.ts` | `edgeParams` | cad-geom's `Geometry.edgeParams`; step-export gains cad-geom |
| corpus checks `brep_geometry` | `edgeParams`, `nearestParam`, `nearestParams` | cad-geom's |
| corpus checks `geom_curves`, `oracle_corpus` | `edgeParams` | cad-geom's |
| corpus checks `kerne_corpus`, `smlib_occt` | `nearestParams` | cad-geom's |
| cad-brep tests: `geometry.test.ts`, `transform.test.ts`, `outlines.test.ts`, `reference/integrate.ts` | the searches, `faceOutlines`, `edgeParams` | the search tests to cad-geom's (with the `nearestParams` failure on record), the outline tests to cad-scene; `reference/integrate.ts` keeps its own sampled parameters (a test reference) |
| cad-scene `test/lod.test.ts`, kerne-gui `test/model-load.test.ts`, step-import `test/import.test.ts` and `test/outlines.test.ts` | `faceOutlines` | cad-scene's |
| cad-oracle `test/oracle.test.ts` | `edgeParams` | cad-geom's |

**Leaving cad-scene with its oracle** (decision 4): the oracle itself (`modelFaceArea`, `trustedArea`, `TS_AREA_ORACLE`, `ORACLE_DENSITY`, `ORACLE_RELATIVE`, the integral and its types) goes. The plumbing stays: `AreaOracle`, `FaceArea`, `setAreaOracle`, `areaOracle`, `oracleAreas`, `oracleMeasures`, and the judging levels `ORACLE_DISAGREE` and `ORACLE_REPLACE`. `oracleAreas` with no oracle set throws its own error class with a code (not set) instead of falling back.

| Importer | Names | Moves to |
|---|---|---|
| `corpus_checks/area_oracle.ts` | the integral, its types and helpers, `modelFaceArea`, `trustedArea` | cad-oracle's `test/reference/` (decision 4): the file side, the model side with its own sampled edge parameters, and the integral; `area_oracle.ts` stays a check that imports it |
| corpus checks `oracle_corpus`, `area_model`, `kerne_corpus`, `smlib_occt`; cad-oracle `test/oracle.test.ts`; `test/area_oracle.test.ts` | `modelFaceArea`, `trustedArea` (the model's areas as an independent reference) | cad-oracle's `test/reference/` |
| cad-scene `test/oracle.test.ts` (the sphere guard and the others), `test/fallback.test.ts` | `modelFaceArea`, `TS_AREA_ORACLE`, `setAreaOracle` | to the reference's tests, or cad-oracle set |
| cad-scene `src/fallback.ts` (`badFaces`) | `oracleAreas` | stays; on a thread without cad-oracle it now throws (not set) |
| kerne-workers `src/serve.ts` | `setAreaOracle` | stays (it sets cad-oracle's) |
| backends and tests using `oracleMeasures` | `oracleMeasures` | stay; tests that measure on their own thread set cad-oracle |

**Hosts that load at startup** (decision 1's cad-geom handle; cad-oracle where meshes are judged on that thread): kerne-gui's main thread and its model worker (outlines of failed faces are made where `tessellateScene` runs, and `badFaces` judges there for in-process backends); kerne-cli; kerne-workers' worker (already loads cad-oracle); the tests and the corpus checks (a shared helper each). step-import already takes cad-geom's module for healing (`geomModule`, default `init()`): it reads the handle instead.

## Steps

1. **The handle.** In cad-geom: a function that loads the module once, and a synchronous accessor that throws its own error class with a code (not ready) when called before loading. Every host loads it at startup:
   - the viewer's main thread and its model worker;
   - whatever calls `tessellateScene` with outlines (`faceOutlines` runs there, not in the pool's workers);
   - kerne-cli/stepconv;
   - the tests and the corpus checks.
2. **Check the API covers the uses.** `invertCurve`'s batch form against `edgeParams`' trims; `invertSurface`/`faceLocalFoot` against the `nearestParams` callers; the seam and coinciding judgements against `classifyOnFace`/`projectionRecord`. Anything missing gets added in cad-geom first.
3. **Lifetime.** A cad-geom `Geometry` is per model buffer and must be disposed (wasm memory). `faceOutlines` is called once per part, by `tessellateScene`'s `outlined` on the faces that failed, so a `Geometry` can be opened for that call and disposed after it. The other callers (`bulge.ts`, `area-oracle.ts`, step-export's `geometry.ts`) each work on one model at a time: the same pattern, unless profiling says a part's `Geometry` should be kept for several calls.
4. **Move.** Move `edgeParams` (replaced by `Geometry.edgeParams`), `nearestParams`, `nearestParam` and `faceOutlines` to their new home (decision 3). cad-brep's curve evaluators lose the sampled fallback: `param` stays where a formula gives it, and callers needing more ask cad-geom. Keep in cad-brep: the layout, builder, decoding, validation, JSON, transforms, bake, canonical form, analysis buffer, and the evaluators (points, derivatives, ranges, formula inverses).
5. **Callers.**
   - cad-scene: `tessellate.ts` (`faceOutlines`), `bulge.ts` (`nearestParams`), `area-oracle.ts` (`edgeParams`; decision 4).
   - step-export: `geometry.ts` (`edgeParams`).
   - step-import: `brep.ts`'s two judgements.
   - Corpus checks: `brep_geometry`, `geom_curves`, `oracle_corpus`, `kerne_corpus`, `smlib_occt`.
6. **Fix `package.json`s** to match the imports the moves add.
7. **Tests.**
   - Expectations independent of cad-geom: closed forms, dense searches, OCCT.
   - Planted bugs one at a time.
   - The nearestParams failure on record as a test that now passes.
   - A test that a call before loading throws the not-ready error, by its code.
8. **Checks.**
   - `npm test` and typecheck.
   - The affected corpus checks, their logs compared with the last committed ones, and each difference classified.
   - The viewer's browser check (dev and BUILD=1) for outlines of faces that fail to mesh, then the Safari check.
   - Note: step-export's output can change in last bits where `edgeParams` moves to native code; meshes don't depend on `faceOutlines`.
9. **Docs.**
   - cad-brep: README (what moved, the evaluators' `param` scope) and dev notes (drop "this layer stays sampled"; keep the patch-search note only if the code stays).
   - cad-geom: README and dev notes, for the handle.
   - The new home's README.
   - step-import's dev notes, for the two judgements.
   - CLAUDE.md's repository table, if a file moves between packages.
   - Remove the backlog item, or narrow it to whatever stays sampled with its limits stated.
