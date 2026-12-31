# @ncotb/kerne-occt

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

OCCT tessellation backend for kerne: a part's B-rep model (or STEP) to meshes with face and edge ids, as WebAssembly.

**API reference:** [@ncotb/kerne-occt](https://ncotb.github.io/kerne/api/modules/_ncotb_kerne-occt.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

<!--typst-begin-exclude-->
Contents:

* [Install](#install)
* [Dependencies](#dependencies)
* [WebAssembly](#webassembly)
* [Usage](#usage)
* [How it works](#how-it-works)
* [More](#more)
* [License](#license)
<!--typst-end-exclude-->

## Install

```sh
npm install @ncotb/kerne-occt
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`cad-scene`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/README.md): the `Tessellator` interface it implements, the result and diagnostic types, and the oracle's measures for the native route.

Compiled into its WebAssembly module and its native binding:

- [OCCT](https://github.com/Open-Cascade-SAS/OCCT) 8.1 (LGPL-2.1 with the Open CASCADE exception): the B-rep kernel and mesher it wraps, built by `build-occt.sh` with our patches.
- [`cad-brep`](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md)'s C header: at build time: the native route reads the model's buffer to build OCCT's shapes.

Its tests also use [`cad-oracle`](https://github.com/ncotb/kerne/blob/main/packages/cad-oracle/README.md) and [`step-import`](https://github.com/ncotb/kerne/blob/main/packages/step-import/README.md).

## WebAssembly

Its WebAssembly module (`dist/kerne_occt.{mjs,wasm}`) and its native bindings (`dist/kerne_occt-<platform>-<arch>.node`, below) hold kerne's wrapper and Open CASCADE Technology, under LGPL-2.1 with the Open CASCADE exception (`LICENSE.txt`). This package carries the source needed to rebuild and relink them: the wrapper and the binding's glue (`native/`, `native/node/`), the patches to OCCT (`occt_patches/`) and the build scripts (`build-occt.sh`, `build.sh`); OCCT's own source is at https://github.com/Open-Cascade-SAS/OCCT. A binding rebuilt from changed sources loads in place of the package's with `init`'s `native` option (kerne's `docs/licensing.md`). Today it wraps OCCT's tessellation; it is to grow into a wrapper of more of OCCT.

In Node, the same wrapper and OCCT run natively where the binding is built (by default, or `runAs: 'native'`; `runAs: 'wasm'` keeps the WebAssembly module, which meshes as the viewer does): `T=native ./build-occt.sh` builds OCCT for the host with our patches (`build/occt-native-<platform>-<arch>/`, `-O2`, no fused multiply-adds, so its arithmetic is the module's, position-independent; `ARCH=x64` on an arm64 Mac for macOS's x64 build), then `./build.sh native` the Node-API binding (`native/node/kerne_occt_node.cpp` over the wrapper's C API; one binary per platform, whatever Node's version), both for macOS 13.5 or later by the pinned compiler (`scripts/native-target.sh`), as tess-kerne's and SMLib's. The two builds carry the same build id (`occt_build_id`, the module's inputs hash), so `info.version` and a cache's keys are the same for both, which `info.builds` (`occt: 'native'` or `'wasm'`) then tells apart; each result says which ran (`ranAs`). OCCT installs no signal handlers in either (`-UOCC_CONVERT_SIGNALS`): a fault natively ends the process. One thread of a process holds the binding (the wrapper's state is global, as is OCCT's STEP controller's): the first to load it, until every load of it on that thread has ended; any other thread gets the module, each result saying so (`occt.nativeUnavailable`, `loadFailed`). A native crash ends the process, so kerne-workers' Node pool runs the workers in child processes where `workerIsolation(options)`, exported here, says `'process'` (by default or with `runAs: 'native'`, the binding's file present). OCCT's printed messages are warnings on the part (`occt.printed`) from the module everywhere, and natively only in such a child process, whose output a call can own (the binding points the process's standard output and error at a file during it); natively anywhere else (the caller's process, a worker thread) OCCT prints to the process's output as it would, and the part carries none.

## Usage

`OcctTessellator` is a backend, a cad-scene `Tessellator`: give it one part's model (or STEP: a part's model as `step-export` writes it, or a subset of a file), get back its triangles with the face each came from. Usually it runs in a pool of workers ([`@ncotb/kerne-workers`](https://github.com/ncotb/kerne/tree/main/packages/kerne-workers)) behind a cache ([`@ncotb/tess-cache`](https://github.com/ncotb/kerne/tree/main/packages/tess-cache)), driven by cad-scene's `tessellateScene`.

The example uses `assembly.stp`, a STEP assembly, its shape representation #3812 a part (`as1-oc-214-mat.stp` in kerne's test corpus: [gkv311's OCCT dataset](https://github.com/gkv311/opencascade-dataset)).

```ts
import fs from 'node:fs';
import { buildSubset, parseStep } from '@ncotb/step-parser';
import { OcctTessellator } from '@ncotb/kerne-occt';

const file = parseStep(fs.readFileSync('assembly.stp'));
const data = buildSubset(file, [file.index.position(3812)]).bytes;   // a shape representation and its closure
{
  const tess = new OcctTessellator();
  await tess.init();                 // loads and compiles the module: from the file system in Node, by fetch elsewhere
  console.log(tess.info);            // name, version (with the module's hash), license, what it supports
  const r = await tess.tessellate({ format: 'step', data, rootId: 3812, linearDeflection: 0.1,
    angularDeflection: 0.5, edges: true, origin: [0, 0, 0] });   // deflection and origin in the file's units
  console.log(r.positions.length / 3, r.indices.length / 3, r.faces.length, r.edges?.length, r.diagnostics);
  console.log(tess.memoryBytes?.());  // the WebAssembly heap, which never shrinks
  tess.dispose();
}
```

It returns face and edge ids, edges (each with its polyline on the face triangulation, so edge points are mesh vertices, their kinds and dihedral angles), wireframe curves and points, and with `measures` each face's area, perimeter and soundness (below). Every result says, as an error, where its mesh is open along a model edge (cad-scene's `openEdges`, its edges read whether asked for or not).

**The routes.** By default (`route: 'native'`) it takes models (`format: 'cad-brep'`, the part's buffer) and builds OCCT's shapes from them directly, without writing or reading STEP, then heals and meshes them as OCCT's STEP reader does; it takes STEP too. A part with a kind it doesn't build (a composite curve as an edge's curve, which OCCT's reader doesn't read either) fails with an error naming it. A part that fails whole is a `mesh.partFailed` error, its `kind` by the wrapper's return code (`FAILURE_KINDS`: `readFailed`, `noShape`, `occtFailure`, `exception`, `builder`), its `backend` `OCCT` or, for the builder's refusal, `native builder` (its reason: not a model, a kind not built yet, or OCCT's failure). A call that aborts inside OCCT (a WebAssembly trap: an `abort()`, which no C++ handler catches) fails its part the same way, kind `aborted` (`partAborted`), and leaves the module's instance dead: the next call gets a new one. Each of the builder's warnings is a `build.warning`: its `kind`, the `entity` it's of (curve, edge, face, surface) and its id in `ids`, and the kind's `fields`; `src/builder.ts` says each in words (`builderWarnings`, `partFailed`). `new OcctTessellator({ route: 'step' })` takes STEP only: OCCT's reader on our writer's output, kept as the native route's oracle (`corpus_checks/native_route.ts`) and for a host's OCCT build without the builder. Put `step-export`'s `StepTessellator` in front of it (after any cache), since `tessellateScene` sends models; in front of a backend taking models it passes them through.

**A host's own build.** By default the backend loads the module beside its package (`dist/`). A host that already loads WebAssembly of its own can hand it its build instead (a sketch: `compiledModule` and `glueUrl` are the host's):

```ts
// The Emscripten glue (its factory, or the .mjs's URL) and the module (bytes, URL or compiled), from one build.
await occt.init({ glue: 'https://example.com/occt/host_occt.mjs', wasm: compiledModule,
  version: 'host-occt 2026.10' });
// In a worker pool, the same as the backend's options (URLs or a compiled module; a function can't be posted).
new PooledTessellator(new KernePool({
  backend: { module: import.meta.resolve('@ncotb/kerne-occt'), export: 'OcctTessellator',
    options: { glue: glueUrl, wasm: compiledModule, version: 'host-occt 2026.10' } } }));
```

- **An OCCT build must link our wrapper**, `native/occt_tess.cpp`, with the exports and settings [kerne's `third_party/README.md`](https://github.com/ncotb/kerne/blob/main/third_party/README.md#a-custom-occt-build-for-kerne-occt) lists (OCCT 8, `-fwasm-exceptions`, `-UOCC_CONVERT_SIGNALS`, a modular ES-module build, the wrapper's functions exported), as it is now: its id arrays are `uint32` with 0 for none (`occt_ids_u32` says so; a build whose ids are `int32` with -1 is refused). An OCCT module without it (`occt-import-js`, `opencascade.js`) can't be used: the backend calls the wrapper, not OCCT's classes. `init` checks the exports and fails naming what's missing.
- **The cache key:** `info.version`, which `tess-cache` keys include, names the module by a hash of its bytes, so a cache never answers from another build's results. A compiled `WebAssembly.Module` has no bytes to hash, so `version` is then required, and must change whenever the module does; with bytes, `version` replaces the default name and the hash is kept. (This Emscripten build ignores `Module.wasmBinary`: the module is handed over through `instantiateWasm`.)
- **What's shared** is the download and the compilation, not a running instance: each tessellator (each worker's, in a pool) instantiates the module with its own memory.

### The API

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_kerne-occt.html)** has every exported name with its signature and description, generated from the sources.

**Where to start:** [`OcctTessellator`](https://ncotb.github.io/kerne/api/classes/_ncotb_kerne-occt.OcctTessellator.html) is the backend, a cad-scene `Tessellator`: `init` loads its module (or a host's build, [`OcctInitOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_kerne-occt.OcctInitOptions.html)) and `tessellate` meshes one part's model or STEP; it usually runs in `@ncotb/kerne-workers`' pool, driven by cad-scene's `tessellateScene`. The rest are its options ([`OcctOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_kerne-occt.OcctOptions.html), the route [`OcctRoute`](https://ncotb.github.io/kerne/api/types/_ncotb_kerne-occt.OcctRoute.html)), what a host's build must export ([`REQUIRED_EXPORTS`](https://ncotb.github.io/kerne/api/variables/_ncotb_kerne-occt.REQUIRED_EXPORTS.html)), and how the wrapper's failures, warnings and printed messages become diagnostics ([`partFailed`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-occt.partFailed.html), [`builderWarnings`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-occt.builderWarnings.html), [`FAILURE_KINDS`](https://ncotb.github.io/kerne/api/variables/_ncotb_kerne-occt.FAILURE_KINDS.html)) ([How it works](#how-it-works)).

## How it works

- **The native route** (`native/occt_build.cpp`): a part's model built into OCCT's shapes through its API, then the STEP reader's default shape processing (healing: [cad-heal's `docs/reference-healers.md`](https://github.com/ncotb/kerne/blob/main/packages/cad-heal/docs/reference-healers.md)) and the same meshing. Healing's result depends on how the shapes were built, so the builder matches what OCCT's STEP translator hands healing: shapes built at 1e-7 with the part's uncertainty as healing's `Tolerance3d`, `MaxTolerance3d` as the reader sets it, loops' wires marked closed, B-spline data as the reader takes it (a closed B-spline face's surface in periodic form), a surface made for each face (not shared by faces on one surface), edges, loops and p-curves made as the translator makes them, an unbounded p-curve given its coedge's range (else its edge curve's). Faces several solids share (AP209's) keep their ids.
- **The STEP route:** OCCT's reader with `read.step.product.mode` off (an unshared `SHAPE_REPRESENTATION` is a root only then); the root's length unit computed (`STEPConstruct_UnitContext::ComputeFactors`) and passed to `SetSystemLengthUnit`, so output is in file units (millimetres for `step-export`'s output). Face ids from `TransferBRep::ShapeResult` for every `StepShape_FaceSurface`, after shape fixing (which splits faces, so an id can repeat); geometric sets' surfaces likewise; edge ids from `StepShape_EdgeCurve`; curve ids from the set's element, a `COMPOSITE_CURVE` before its segments' curves.
- **Meshing:** `BRepMesh_IncrementalMesh`; the origin subtracted in double precision. Edges: `TopExp::MapShapesAndUniqueAncestors(shape, EDGE, FACE)`, each edge's `Poly_PolygonOnTriangulation` on its first face, else its `Polygon3D`, else its vertex; dihedral angles from the faces' mesh normals. Edges without an id are OCCT's own (poles, seams added to periodic faces).
- **Which vertices are one point** (`splitOf`, by topology, `occt_split_of`): each edge's points on each of its faces' triangulations (`Poly_PolygonOnTriangulation`, a degenerate edge without one its vertex), and the vertices of those faces' meshes at one of them as output, are one point: a seam's two sides and a pole's copies among them, and a model vertex's copies through the edges at it. Positions are compared only among an edge's faces, never across the part, so shells touching at a point, or faces meeting at a point no edge joins, stay apart (cad-scene's `touchingConformance`). A module built before has no `occt_split_of`; the adapter then makes classes by position (`splitByPosition`).
- **Measures** (`measures` in the request): per face its healed pieces' `BRepGProp` area and length, `valid` when `BRepCheck_Analyzer` passes every piece; the adapter adds the thread's area oracle's areas (cad-scene's `oracleMeasures`).
- **Messages:** OCCT's printed messages are collected per call (so they can't reach `kerne-cli convert -o -`'s output) and kept per part as warnings, `occt.printed` (the text, less the asterisks around it; at most 10 messages and 1,000 characters in all, the characters past that counted in `charsLeftOut`), and the messages past those counted in one `occt.printedLeftOut` warning.
- **Memory:** linear memory never shrinks but is reused, so the heap grows only to the largest part so far; a pool recycles a worker above its limit. Natively, `memoryBytes()` is the worker process's resident memory in a kerne-workers worker process (else 0), for its process limit.
- **The build** (`build-occt.sh`, about 12 minutes, then `build.sh`, seconds): OCCT 8.1 at `-Os` (`-O2`, `-O3` and LTO are no faster and larger), `-UOCC_CONVERT_SIGNALS` (else the link is invalid WebAssembly: LLVM's `setjmp`/`longjmp` lowering of `OCC_CATCH_SIGNALS`), `CMAKE_CXX_FLAGS_RELEASE` set (else OCCT appends `-O3`), `-DNo_Exception` as OCCT's release libraries have it (the wrapper too, so OCCT's inline checks behave alike in both and the linker never picks between differing copies of an inline function). Our patches (`occt_patches/`, unified diffs applied to the worktree `build/occt-src/`, reset each run; one that doesn't apply stops the build; each with a header giving the bug, the evidence and the check, and named in the backend's version). The build is reproducible: `__FILE__` mapped to `occt/` (`-ffile-prefix-map`) and `LC_ALL=C` (globs sort by the locale, and the static libraries' link order changes the module), with the pinned Emscripten.
- **The probe** (`native/occt_probe.cpp`, `build-probe.sh` -> `dist/occt_probe.mjs`, for checks, never published): OCCT's points on a bare representation's faces and edges at given parameters, by STEP id, read without shape processing; or (`occt_probe_build`) a part's model built by the native builder, unhealed. Used by `corpus_checks/step_roundtrip.ts` and `corpus_checks/native_route.ts`.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages. Notes for working on this package (OCCT's quirks and what we do about them, probing, the backlog): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/kerne-occt/docs/dev-notes.md), in the repository.

## License

LGPL-2.1-only with the Open CASCADE exception (`LICENSE.txt`); the rest of kerne is AGPL-3.0-only. Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/kerne-occt.
