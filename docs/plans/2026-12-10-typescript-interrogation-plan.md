# Plan: the TypeScript interrogation

The backlog item ([`docs/backlog.md`](../backlog.md), "Geometry and tessellation"): "The TypeScript interrogation still sampled, moved onto cad-geom or kept with its limits stated". To be done after the 0.5.0 release. The findings below are from own-tessellator 89fdacf8 (2026-12-10) and the Lead's answers that day; check them against the branch the work starts from. Updated 2026-12-12 against viewer-refinement 9bd58f06, after its 0.5.0 merge: `Brep.outline` is gone (7977480e), and cad-geom's dependency on cad-brep is a runtime one.

<!--typst-begin-exclude-->
Contents:

* [Status](#status)
* [What is sampled, and who calls it](#what-is-sampled-and-who-calls-it)
* [What cad-geom already has (the Lead)](#what-cad-geom-already-has-the-lead)
* [Dependencies](#dependencies)
* [Decisions](#decisions)
* [Steps](#steps)
<!--typst-end-exclude-->

## Status

- The item is open. It hasn't changed since d86de86f, and cad-brep's dev notes still say "this layer stays sampled".
- No lane has work in flight or planned on any of the code below (the Lead). A sphere-guard test merged on 2026-12-10 reads cad-scene's `area-oracle.ts` as a reference.
- A failure is on record: off a surface, `nearestParams`'s Gauss-Newton can stop at its first sample (undamped steps). On a wavy bicubic surface it left a point 1.37 away 2e-4 farther than a dense search finds (cad-brep's dev notes).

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

Not yet checked: whether `invertCurve`'s batch form covers `edgeParams`' trim use as is.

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
4. **Whether `corpus_checks/area_oracle.ts` stays independent.** It is a reference checked against the others. Moving it onto cad-geom would make the checks judge cad-geom by cad-geom. The rule "expectations written independently" argues for keeping it sampled, with its limits stated. The same question applies to cad-scene's area oracle, now that cad-oracle exists: retire it, or keep it as a second opinion. To ask.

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
