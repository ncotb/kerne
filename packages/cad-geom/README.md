# @ncotb/cad-geom

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Shape interrogation for kerne's B-rep models (evaluation, inversion, projection, bounds, 2D classification), as a C++ library compiled to WebAssembly.

**API reference:** [@ncotb/cad-geom](https://ncotb.github.io/kerne/api/modules/_ncotb_cad-geom.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

<!--typst-begin-exclude-->
Contents:

* [Install](#install)
* [Dependencies](#dependencies)
* [WebAssembly](#webassembly)
* [API](#api)
* [Documentation](#documentation)
* [Architecture](#architecture)
* [License](#license)
<!--typst-end-exclude-->

## Install

```sh
npm install @ncotb/cad-geom
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`cad-brep`](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md): the buffer format its C++ reads, through cad-brep's generated C headers (`cad_brep.h`, `cad_analysis.h`) at build time; at run time `BrepFormatError`, thrown for a buffer it refuses.

Compiled into its WebAssembly module:

- [Eigen](https://gitlab.com/libeigen/eigen) (MPL-2.0, header-only): the linear algebra of its solvers, limited to an allow-list of modules that `build.sh` enforces.

## WebAssembly

Its WebAssembly module (`dist/cad_geom.{mjs,wasm}`) is built from the C++ in kerne's `packages/cad-geom` with Eigen's headers (MPL-2.0).

## API

Shape interrogation on B-rep models, C++ compiled to WebAssembly (`build.sh module` builds `dist/cad_geom.{mjs,wasm}`; its design rules are in [`docs/dev-notes.md`](docs/dev-notes.md)): every curve kind evaluated to second derivatives, bounded, inverted globally and measured, surfaces at the level their lane has reached.

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_cad-geom.html)** has every exported name with its signature and description, generated from the sources. Its C++ contracts, `native/include/cad_geom/`, are in [the C and C++ reference](https://ncotb.github.io/kerne/api/c/index.html).

**Where to start:** a host awaits [`init`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-geom.init.html) once at startup (or passes its own glue and module); a [`Geometry`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html) opens one model's buffer ([`open`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#open)) and answers each query for a curve or surface row over a batch of parameters or points, results in typed arrays; [`dispose`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#dispose) (or `using`) frees it.

What the package exports, by kind:

- **Loading the module:** [`init`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-geom.init.html) and its options ([`GeomInitOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-geom.GeomInitOptions.html)), and [`geomModule`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-geom.geomModule.html), the module a host loaded, for synchronous callers ([The C API and the TypeScript layer](#the-c-api-and-the-typescript-layer)).
- **Curves and surfaces:** evaluation, bounds, inversion and measures on a model's rows ([`evalCurve`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#evalcurve), [`invertCurve`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#invertcurve), [`arcLength`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#arclength), [`evalSurface`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#evalsurface), [`invertSurface`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#invertsurface), one point's nearest parameters, the searches cad-brep once sampled ([`nearestParam`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#nearestparam), [`nearestParams`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#nearestparams)), [`surfaceSingularities`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#surfacesingularities)), their results' types ([`CurveEvals`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-geom.CurveEvals.html), [`Inversions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-geom.Inversions.html)), statuses and certainties per item as codes ([`STATUS`](https://ncotb.github.io/kerne/api/variables/_ncotb_cad-geom.STATUS.html), [`CERTAINTY`](https://ncotb.github.io/kerne/api/variables/_ncotb_cad-geom.CERTAINTY.html)) ([The contracts](#the-contracts), [Rigor](#rigor)).
- **The part's size:** [`partSize`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#partsize), about its box's diagonal (`part_size.h`), the length tess-kerne's longest edge's limit is a fraction of: its one definition, which tess-kerne meshes by and a target judging any backend's mesh by that limit takes.
- **Elementary surfaces written as B-splines:** [`elementary`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#elementary) (`elementary.h`, `exactlyElementary`), a rational B-spline surface proven exactly a cylinder, cone, sphere or torus (as writers export them: a cylinder as a rational cubic semicircle swept along a line): a candidate fitted to the surface's samples, then its implicit equation in homogeneous coordinates substituted into each Bezier patch of the net, every Bernstein coefficient within a bound giving a residual, an upper bound on how far any point of the surface lies off the shape, accepted within `kElementaryResidual` (1e-9) of the shape's size. tess-kerne bounds such faces' distance by the shape's closed form.
- **Projection:** a 3D curve's p-curve on a surface ([`project`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#project), [`projectCoedge`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#projectcoedge), its result [`Pcurve`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-geom.Pcurve.html): what status ok promises, `seamTwin`, `within`), and how a trace stops ([`STOP_WHY`](https://ncotb.github.io/kerne/api/variables/_ncotb_cad-geom.STOP_WHY.html)) ([The contracts](#the-contracts)).
- **Faces:** 2D geometry on a face's loops, projecting the p-curves a model lacks ([`faceInfo`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#faceinfo), [`faceClosure`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#faceclosure), [`classifyOnFace`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#classifyonface), [`nestFace`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#nestface), [`selfIntersectFace`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#selfintersectface), [`facePieces`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#facepieces), [`faceCreases`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#facecreases), [`setProjectMissingPcurves`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#setprojectmissingpcurves)) ([The face API](#the-face-api)).
- **Errors:** a caller's bug, told apart by code ([`GeometryError`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.GeometryError.html), its data [`GeometryErrorData`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-geom.GeometryErrorData.html)); problems in a model are statuses, never throws.

C++ only so far: `intersectLine` (`surface.h`), a line against a surface within a tolerance, its crossings proven unique, tangencies and overlaps (a line lying in the surface) reported rather than resolved, for point classification.

```ts
import fs from 'node:fs';
import { Geometry, STATUS } from '@ncotb/cad-geom';

using g = await Geometry.open(fs.readFileSync('packages/cad-brep/test/reference/fixtures/curves-s1.cbr'));
const circle = 5;                                       // a circle of radius 2 in a tilted frame
const { lo, hi } = g.curveInfo(circle);                 // 0, 2 pi (period 2 pi)
const e = g.evalCurve(circle, [0, Math.PI / 2], 1);     // per parameter: the point, then C'
const inv = g.invertCurve(circle, e.values.subarray(0, 3), lo, hi, 1e-9);
inv.params[0], STATUS[inv.statuses[0]!], inv.flags[0];  // 0, 'ok', 1 (on the seam)
g.arcLength(circle, [0, Math.PI], 1e-12).value[0];      // 6.283185307179586
```

## Documentation

The design rules, with their alternatives, are in [`docs/dev-notes.md`](docs/dev-notes.md); the [kerne README](https://github.com/ncotb/kerne#readme) documents the other packages, the tools and the architecture.

## Architecture

cad-geom is kerne's interrogation core: the geometry every other piece of our own stack asks questions of. Given one part's B-rep model (cad-brep's buffer), it evaluates every curve and surface kind to second derivatives, bounds them, inverts points onto them globally, measures arc length, projects 3D curves to p-curves, and classifies points and loops in a face's (u, v). It is a C++20 library with no dependency but Eigen's headers (one source) and Shewchuk's predicates (vendored); `build.sh` builds it as a static library (`build/cad-geom-<target>/libcadgeom.a`) that other modules compile in (tess-kerne, cad-oracle), and as a WebAssembly module of its own (`dist/cad_geom.{mjs,wasm}`) for the TypeScript layer. It doesn't mesh, measure areas or heal: those are tess-kerne, cad-oracle and cad-heal, which build on it. Developers' notes (the rules as built, why, and what's open): [`docs/dev-notes.md`](docs/dev-notes.md), including how sound each query is and the libraries surveyed.

### The contracts

The headers in `native/include/cad_geom/` are the contracts; each has its implementation in `native/src/`.

| Header | What | Sources |
|---|---|---|
| `vec.h`, `result.h` | small vectors; what every query returns besides its value: `Status`, `Certainty` (unique, ambiguous, none), `Side` (in, out, on), `Estimate` (a value with an a posteriori error), `Provenance` | |
| `interval.h`, `dd.h` | interval arithmetic with outward rounding in software (WebAssembly has no rounding modes), for the bounds that must hold; double-double arithmetic by error-free transformations | header-only |
| `model.h` | a read-only, zero-copy view of a model buffer through cad-brep's generated `cad_brep.h` | header-only |
| `tolerance.h` | `Tolerances`: the 3D tolerance an edge or face is judged by, one rule for every consumer | `tolerance.cpp` |
| `curve.h` | `Curve` (evaluation, breaks, joints, bounds, derivative bounds, singular parameters), `makeCurve` for every curve kind, `invertCurve` (global), `arcLength`, `paramAtLength` | `curve.cpp`, `curve_conic.cpp`, `curve_spline.cpp`, `curve_compound.cpp` |
| `surface.h` | `Surface` (evaluation, normals, breaks, bounds, singularities), `makeSurface`, `closeInFact`, `invertSurface` (global), `localFoot`, `intersectLine` | `surface.cpp`, `surface_elementary.cpp`, `surface_spline.cpp`, `surface_compound.cpp`, `surface_closed.cpp`, `surface_line.cpp` |
| `numerics.h` | the B-spline toolkit (Piegl and Tiller: spans, basis, knot insertion, Bezier pieces, degree elevation), adaptive Gauss-Kronrod quadrature, Bernstein root isolation, 2D curve fitting with the error measured between samples | `numerics*.cpp` |
| `predicates.h` | exact `orient2d` and `incircle` | `predicates.cpp` over `native/third_party/predicates.c` |
| `geom2d.h` | 2D geometry in (u, v): curve-curve and self-intersection, signed area, a point against loops, loops' nesting, with periods and pole lines; the periods a loop meeting a pole takes off its winding (`poleUnwind`) | `geom2d.cpp` |
| `project.h` | `projectCurve`: a 3D curve to a p-curve, exact by a table where it can be, else traced by continuation and fitted; `offSurfaceLimit`; p-curves as numbers between modules | `project.cpp`, `project_exact.cpp`, `project_trace.cpp` |
| `creases.h`, `folds.h` | a face's C0 creases (iso-lines where the normal jumps) and folds (where S_u x S_v passes through zero), for meshers | `creases.cpp`, `folds.cpp` |
| `facet_rule.h` | the crit-angle rule every backend's mesh is judged by: which triangles a face's angle takes, which only where turned over, which it leaves out (tess-kerne's measure and cad-oracle's judge) | `facet_rule.cpp` |

`curve_impl.h`, `surface_impl.h` and `project_impl.h` are the implementations' shared internals (`CurveImpl`, `SurfaceImpl`), not contracts.

Three rules hold across them. No query hides an ambiguity or a failure in a single number: a foot comes with its certainty and alternatives, a point against a region can be on it, an intersection gives crossings, tangencies and overlaps. No derivative or difference is formed from absolute coordinates: each evaluator works relative to a local origin (a span's pole centroid, a placement's origin) and adds it to the point only, so parts far from the origin keep their precision. And a model is read as it is: a row that can't be made gives a status (`unsupported`, `invalidModel`), never a throw.

### Rigor

Floating point with a posteriori error estimates (`Estimate`: the error is expected, not guaranteed), interval arithmetic only for the bounds that prune global searches and guarantee deflections (`bound`, `derivBound`), and exact predicates where an answer is a sign. Global searches (`invertCurve`, `invertSurface`, `intersectLine`) are branch and bound on those bounds, then Newton or Gauss-Newton; `intersectLine` proves each crossing unique by interval Newton (Krawczyk's operator).

### The face API

On top of the contracts, `native/src/cad_geom_api.cpp` makes each face's loops in (u, v) the way every consumer is to see them: each coedge's p-curve range (derived from the edge's curve where the model gives none, as STEP never does), coedges without p-curves projected from their edges' curves (at the edge's tolerance, made once per coedge and kept, or given by another module), joints within the face's tolerance bridged, the surface closed as it closes in fact, its pole lines and periods. Classification, nesting, self-intersection and creases are asked of those loops. tess-kerne's mesher and cad-oracle (through `cad-oracle/native/src/geom_api.h`) call the same functions, so a mesh, an area and a ray see one face. Each sample of a coedge's p-curve ([`evalCoedge`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-geom.Geometry.html#evalcoedge)) has its own status: a parameter past what the p-curve covers, even by a rounding step (as one interpolated between a reversed range's ends can be), is `outOfDomain` and its values are no point (zeros, for a projected p-curve), while the call's status stays ok; pass a range's ends exactly, or check each sample's status.

### The C API and the TypeScript layer

`cad_geom_api.cpp` is also the module's C API: `cg_*` functions (every one exported; `build.sh` reads the list from that file), a model's buffer copied in once (`cg_model_new` takes ownership) and its curves and surfaces made on first use per row, every query over a batch of parameters or points into flat arrays, statuses and certainties as one byte each, lists of varying length into one scratch array valid until the next call. `cg_api_version` names the API; `src/index.ts` checks it at `init`.

`src/index.ts` wraps it: `init()` loads a build (or a host's module, `init({glue, wasm})`; a plain `init()`, without options, answers the thread's first module, whatever options loaded it, so code that loads it plainly (cad-heal's `healPart`, kerne-workers' workers) follows the build its host chose by loading first, and only where nothing was loaded yet the default), `geomModule()` the one loaded first, a `Geometry` holds one model's handle and turns each query's arrays into typed arrays and named statuses (`STATUS`, `CERTAINTY`, `SIDE`, ...), and `dispose()` (or `using`) frees it. The API is listed in the kerne README.

In Node, the same C++ runs natively where its binding is built (by default, or `runAs: 'native'`; `runAs: 'wasm'` keeps the WebAssembly module): `./build.sh native` builds the Node-API binding for the host, `dist/cad_geom-<platform>-<arch>.node` (`native/node/cad_geom_node.cpp`, over thunks `native/node/thunks.ts` writes from `cad_geom_api.cpp`: a typed array of each pointer's element type passed in place, the model's buffer copied for `cg_model_new` to own; one binary per platform, whatever Node's version). `ARCH=x64 ./build.sh native` builds macOS's x64 binding on an arm64 Mac, which can't load it (only an Intel Mac, or one with Rosetta, tests it). Every binding is built for macOS 13.5 or later (Node's own minimum; the compiler's default is the host's version, which older ones refuse to load) by the pinned compiler (`scripts/native-target.sh`: macOS's Apple clang and SDK, another refused unless `NATIVE_COMPILER=any`; Linux's not pinned yet), so the same sources and pin give the same bytes on any host. `src/core.ts` gives `src/index.ts` either build behind one interface. Where the binding asked for can't be loaded, the WebAssembly module answers and the loaded module says why (`nativeUnavailable`: no file, not Node, a failed load, another API version); unasked, only a binding there that fails to load or is of another version is said. Its answers are the module's but for libm's last bits. The C API's state is per thread, so worker threads each have their own; a native crash ends the process, where a WebAssembly trap throws.

### Building and testing

`./build.sh` builds the library (`T=wasm`, `T=wasm-lto` for modules linked with `-flto`, or `T=native`), `./build.sh module` the WebAssembly module, `./build.sh native` the Node-API binding, `./build.sh test` the C++ tests in `native/test/` (our own harness, `check.h`; `fixtures.ts` embeds cad-brep's test models and reference shapes as a header) natively under AddressSanitizer and UBSan and again as WebAssembly (`./build.sh test-build` builds them without running them, as `npm test` does first). Each mode does nothing when what it builds is fresh, its inputs' contents unchanged (kerne's `scripts/check-dist.ts`; `FORCE=1` rebuilds). Every build is reproducible with the pinned Emscripten, passes `-ffp-contract=off`, and refuses Eigen headers outside an allow-list of MPL-2.0 modules. `test/*.test.ts` test the TypeScript layer and run the native tests.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/cad-geom.
