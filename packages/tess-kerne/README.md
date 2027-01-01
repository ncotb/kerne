# @ncotb/tess-kerne

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Our own tessellator for kerne's B-rep models (edges meshed once, faces in (u, v) by constrained Delaunay refinement against a metric), as C++ compiled to WebAssembly.

**API reference:** [@ncotb/tess-kerne](https://ncotb.github.io/kerne/api/modules/_ncotb_tess-kerne.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

<!--typst-begin-exclude-->
Contents:

* [Install](#install)
* [Dependencies](#dependencies)
* [WebAssembly](#webassembly)
* [Architecture](#architecture)
* [API](#api)
* [Its part in triage](#its-part-in-triage)
* [Documentation](#documentation)
* [License](#license)
<!--typst-end-exclude-->

## Install

```sh
npm install @ncotb/tess-kerne
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`cad-scene`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/README.md): the `Tessellator` interface it implements, the result and diagnostic types, and the oracle's measures where asked for.
- [`cad-brep`](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md): the buffer format its C++ reads (cad-brep's C headers, at build time); at run time `BrepFormatError`.

Compiled into its WebAssembly module:

- [`cad-geom`](https://github.com/ncotb/kerne/blob/main/packages/cad-geom/README.md)'s library: the interrogation it meshes by: derivative bounds, projection and inversion, classification in (u, v), folds and creases.
- [Eigen](https://gitlab.com/libeigen/eigen) (MPL-2.0, header-only): through cad-geom.

Its tests also use [`cad-geom`](https://github.com/ncotb/kerne/blob/main/packages/cad-geom/README.md).

## WebAssembly

Its WebAssembly module (`dist/tess_kerne.{mjs,wasm}`) is built from the C++ in kerne's `packages/tess-kerne` and `packages/cad-geom` with Eigen's headers (MPL-2.0). In the repository, `./build.sh module` builds it, `./build.sh test` runs the C++ tests natively (under AddressSanitizer and UBSan) and as WebAssembly, `./build.sh test-build` builds them without running them (as `npm test` does first), and `./build.sh` alone builds the static library (`T=native` for the host's compiler); each does nothing when what it builds is fresh (kerne's `scripts/check-dist.ts`; `FORCE=1` rebuilds).

In Node, the same C++ runs natively where its binding is built (by default, or `runAs: 'native'`; `runAs: 'wasm'` keeps the WebAssembly module, which meshes as the viewer does to the bit): `./build.sh native` builds the Node-API binding for the host, `dist/tess_kerne-<platform>-<arch>.node` (`native/node/tess_kerne_node.cpp` over the same C API, at the module's optimization, with the running Node's Node-API headers; one binary per platform, whatever Node's version). `ARCH=x64 ./build.sh native` builds macOS's x64 binding on an arm64 Mac, which can't load it (only an Intel Mac, or one with Rosetta, tests it). Every binding is built for macOS 13.5 or later (Node's own minimum; the compiler's default is the host's version, which older ones refuse to load) by the pinned compiler (`scripts/native-target.sh`: macOS's Apple clang and SDK, another refused unless `NATIVE_COMPILER=any`; Linux's not pinned yet), so the same sources and pin give the same bytes on any host. It meshes as the module does, but not to the bit: libm's last bits may differ, and a refinement decision they tip can take a face to another mesh meeting the same criteria, of quite another size (on a sample of the corpus, 0.03 % fewer triangles in all, the median part's count 0.03 % apart, and a few faces with twice or half the module's). It has no 4 GB limit. The C API's state is per thread, so each of a pool's worker threads has its own; a native crash ends the process, where a WebAssembly trap fails only the part (kerne-workers' Node pool runs its workers as child processes where `workerIsolation(options)`, exported here, says `'process'`: by default or with `runAs: 'native'`, the binding's file present; a crash then ends only its child, where a backend made on the calling thread takes the process with it). A progress function that throws (or a worker being terminated) stops the call at the next progress, natively too. The binding also exports `testOnlyFault` (a real segfault, an abort, or a spin in native code), for kerne-workers' tests of worker processes (its `test/native-fault-backend.ts`); `src/index.ts` never calls it.

## Architecture

tess-kerne meshes one part at a time. A request (cad-scene's `TessellationRequest`) carries the part's B-rep model as a `cad-brep` buffer, the deflections in millimetres, an origin and, where healing ran, the part's analysis buffer (healed p-curves, tolerances grown past repair). `KerneTessellator` (`src/index.ts`) copies them into the WebAssembly module and calls its C API (`native/src/tess_kerne_api.cpp`), which runs `PartMesher` (`native/include/tess_kerne/part.h`) on cad-geom's interrogation core, compiled into the same module: surfaces and curves with their derivative bounds, projection and inversion, point classification in (u, v), the shared tolerance function, the folds and creases of a surface.

### Its place among kerne's packages

![Its place among kerne's packages](diagrams/its-place-among-kerne-s-packages.svg)

How the layers around it compose (the cache's key, the pool's limits, the fallback's judge) is in cad-scene's README (`tessellateScene`, the fallback) and kerne-workers' and tess-cache's; how meshes are judged and chosen is cad-scene's ("Its part in triage", below).

### How a part is meshed

![How a part is meshed](diagrams/how-a-part-is-meshed.svg)

1. **Surfaces and poles.** Each face's surface is taken as it closes in fact (a direction whose opposite sides meet within the tolerance is periodic, a side collapsed within it a pole line). Each pole (a sphere's pole, a cone's apex, a B-spline's collapsed row) gets a ring at one reach shared by every face that reaches it (`native/src/poles.cpp`). Inside the ring the face is fans to the pole, made outside the 2D mesher; the ring is a fixed boundary for the mesher.
2. **Edges, once.** Every model edge is sampled once in 3D (`edges.h`) and every face using it gets the same samples in its (u, v), so faces meshed apart meet exactly. The spacing is guaranteed rather than sampled: over each span the curve's derivative bounds hold the chord within the linear deflection, its tangent's turn within the edges' angle (by default half the faces': cad-scene's `profiles.ts`) and its length within what the face's triangles beside it need. A use's (u, v) comes from the source's p-curve, else from a projection of the edge's curve onto the surface, else from inversion of each sample. A face whose loops wind round a period gets a cut (a pseudo-edge); a face with no loops is its surface's natural extent where that closes (a whole sphere or torus); a face whose loops are all holes is its surface's natural extent less them.
3. **Each face in (u, v).** The face's criteria (`criteria.h`) give a local, anisotropic metric (sizes from the principal curvatures, the deflection and the angle, graded over a grid on the face's box) and decide whether a triangle is good enough in 3D (its deviation from the surface, its corners' normals against each other and the facet). The 2D mesher (`mesh2d.h`) builds a constrained Delaunay triangulation of the domain, its boundary fixed, and refines it with Steiner points until every triangle passes, its edges are within the metric's size and its smallest angle (in the metric) reaches `minAngle`. The first triangulation runs in a plane the face develops to (a cone's exact development, else the affine map of the face's mean first fundamental form), so its Delaunay choices are about right in 3D.
4. **Split rounds.** The mesher never splits the boundary: it returns the segments it wanted split, the part splits those edges in 3D (once, for every face that uses them) and meshes the faces they bound again, up to 48 rounds, ending when no face asks. Nothing is refined below the refinement floor, the larger of the part's tolerance and a tenth of the deflection.
5. **After the rounds.** A face whose mesh is far over its surface patch (long triangles across a thin, curved band) is meshed again with its metric's stretch capped; a narrow face whose boundary chords put its area off by more than 2% has the spans responsible split; a face whose thin facets tilt it over its patch is meshed again holding them to the angle; each of these runs more rounds for the neighbours. Then triangles turned against the surface are collapsed away where that's safe (each meshing already flips them where it can), and needles thinner than the floor are collapsed.
6. **Verdicts.** Each face ends meshed, kept with a defect, or failed. A face past its deflection (the larger of the deflection and the face's tolerance), with a triangle turned against its surface, or at its point cap is kept as meshed (manifold, on its edges' shared samples) where the defect is small, and said in a warning; past the limits it is kept too but marked, so a fallback backend can replace it. Faces with no valid domain in (u, v), unsupported surfaces (curve-swept and fixed-reference swept), and pole fans that fold over themselves fail with their cause.
7. **Output.** Each face's points are its boundary's samples (exactly its edges') then the mesher's; normals are the surface's (turned where the face's sense is false); triangles run counterclockwise about the face's normal; positions are float32 minus the request's origin. The result has faces (with their ids), edges (with their kinds and dihedral angles) and the model's loose curve and point items; a model's surface items (a geometric set's surfaces) are faces of their own over their natural extent. With `measures` the area oracle's areas come too, reusing the projections the mesh made; tess-kerne measures none of its own.

The rules behind each step, with the alternatives considered, are in [`docs/dev-notes.md`](docs/dev-notes.md).

## API

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_tess-kerne.html)** has every exported name with its signature and description, generated from the sources. The package has three entry points (`package.json`'s `exports`): [`@ncotb/tess-kerne`](https://ncotb.github.io/kerne/api/modules/_ncotb_tess-kerne.html) (`src/index.ts`: the tessellator), [`@ncotb/tess-kerne/options`](https://ncotb.github.io/kerne/api/modules/_ncotb_tess-kerne_options.html) (`src/options.ts`: option constants, importable without loading the module) and [`@ncotb/tess-kerne/causes`](https://ncotb.github.io/kerne/api/modules/_ncotb_tess-kerne_causes.html) (`src/causes.ts`: reading its diagnostics back, without the module).

**Where to start:** a [`KerneTessellator`](https://ncotb.github.io/kerne/api/classes/_ncotb_tess-kerne.KerneTessellator.html) is cad-scene's `Tessellator`: `init` it once with its options ([`KerneInitOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_tess-kerne.KerneInitOptions.html)), then `tessellate` each part's model; [`failedCauses`](https://ncotb.github.io/kerne/api/functions/_ncotb_tess-kerne_causes.failedCauses.html) and [`keptDefects`](https://ncotb.github.io/kerne/api/functions/_ncotb_tess-kerne_causes.keptDefects.html) read a result's failed and kept faces back from its diagnostics' data.

```ts
import { KerneTessellator } from '@ncotb/tess-kerne';

const t = new KerneTessellator();
await t.init({ minAngle: Math.PI / 18 });
const result = await t.tessellate({ format: 'cad-brep', data: model, linearDeflection: 0.1,
  angularDeflection: Math.PI / 12, edgeAngularDeflection: Math.PI / 24, edges: true });
```

In kerne the tessellator is usually run in a worker pool behind a cache and a fallback (`tessellateScene`, `kerne-cli convert`), not called directly.

What the package exports, by kind:

- **The tessellator:** [`KerneTessellator`](https://ncotb.github.io/kerne/api/classes/_ncotb_tess-kerne.KerneTessellator.html), its options ([`KerneInitOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_tess-kerne.KerneInitOptions.html), the defaults' constants [`STRETCH_BUDGET`](https://ncotb.github.io/kerne/api/variables/_ncotb_tess-kerne.STRETCH_BUDGET.html) and, from `./options`, [`DEFAULT_MIN_ANGLE_DEGREES`](https://ncotb.github.io/kerne/api/variables/_ncotb_tess-kerne_options.DEFAULT_MIN_ANGLE_DEGREES.html) and [`KEEP_FAILING`](https://ncotb.github.io/kerne/api/variables/_ncotb_tess-kerne_options.KEEP_FAILING.html)) and the package's [`VERSION`](https://ncotb.github.io/kerne/api/variables/_ncotb_tess-kerne.VERSION.html) ([`KerneTessellator`](#kernetessellator), [`init` options](#init-options-kerneinitoptions)).
- **Progress and the result's figures:** [`progressReporter`](https://ncotb.github.io/kerne/api/functions/_ncotb_tess-kerne.progressReporter.html) turns the module's progress (its phase, the face, the round) into cad-scene's `TessellationProgress` at most every so often, so a timeout names the face it stopped in; [`INSERTED_KINDS`](https://ncotb.github.io/kerne/api/variables/_ncotb_tess-kerne.INSERTED_KINDS.html) names `result.kerne.inserted`'s kinds ([The result](#the-result)).
- **Reading diagnostics back:** from `./causes`, each failed face's cause and its kind and each kept face's defects ([`failedCauses`](https://ncotb.github.io/kerne/api/functions/_ncotb_tess-kerne_causes.failedCauses.html), [`failedKinds`](https://ncotb.github.io/kerne/api/functions/_ncotb_tess-kerne_causes.failedKinds.html), [`keptDefects`](https://ncotb.github.io/kerne/api/functions/_ncotb_tess-kerne_causes.keptDefects.html)), from data only, never a message's words, so they work on cached results and a scene's diagnostics ([Diagnostics](#diagnostics)).
- **For hosts and pools:** how kerne-workers isolates its workers ([`workerIsolation`](https://ncotb.github.io/kerne/api/functions/_ncotb_tess-kerne.workerIsolation.html): child processes where the native build will mesh), the module's factory and a build's calls ([`KerneFactory`](https://ncotb.github.io/kerne/api/types/_ncotb_tess-kerne.KerneFactory.html), [`KerneCore`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_tess-kerne.KerneCore.html)), and the check that a loaded addon is tess-kerne's ([`bindingOf`](https://ncotb.github.io/kerne/api/functions/_ncotb_tess-kerne.bindingOf.html)) ([The C API](#the-c-api)).

### `KerneTessellator`

cad-scene's `Tessellator` interface.

- **`info`**: `{ name: 'tess-kerne', version, license: 'AGPL-3.0-only', formats: ['cad-brep'], supportsFaceIds: true, supportsEdges: true, supportsCurves: true, readsAnalysis: true }`. After `init`, `version` is `VERSION` and the build's id, `"0.4.1, <12 hex digits>"` (the first 6 bytes of the hash `scripts/check-dist.ts` records of the module's inputs: tess-kerne's, cad-geom's and cad-brep's native sources and the Emscripten pin; `build.sh` compiles it into both builds), or `init`'s `version`. The native build of the same sources has the same id, so a cache keys their meshes alike and serves either's to both (they may differ: "WebAssembly" above); the native compiler isn't among the inputs. Caches key on it, so a module built from other sources misses the cache. `init` also sets `meshOptions`, the options given that change meshes, by name (a cache keys on them: not the module's source, name and build, the counts, the cap ceiling or the memory budget), and `limits`, the cap ceiling and memory budget it meshes under as resolved (`{ capCeiling, memoryBudget }`, the defaults below where none is given), whose change makes a cache delete tess-kerne's entries (tess-cache's README).
- **`init(options?)`**: loads the module and keeps the options (below) for every later request. Throws a `TypeError` where `wasm` is a compiled `WebAssembly.Module` and no `version` is given (it has no bytes to hash), and an `Error` where the module's C API isn't the version this layer speaks (`tc_api_version`, 41: rebuild the module and its glue together); fetch and compile errors propagate. Calling it again loads a fresh module.
- **`tessellate(request, onProgress?)`**: meshes one part (below) and resolves to a `TessellationResult`. Throws where `init` wasn't called, or the request's `format` isn't `'cad-brep'`. A buffer that isn't a model gives no throw but a result with no triangles and the error diagnostic `tess-kerne: not a cad-brep model`; a part whose meshing runs out of memory past its faces (the rounds, the checks, the output) gives the same with `tess-kerne: out of memory meshing the part (...)`, the module usable for the next request (a face that runs out of memory fails alone: below). `onProgress` gets `TessellationProgress` reports (through `progressReporter`, at most one every 100 ms).
- **`expectedCountsJob(request)`** (exported; `EXPECTED_COUNTS_JOB` its job for kerne-workers' pool, `pool.run(EXPECTED_COUNTS_JOB, request)`): `expectedCounts` for triage wherever it runs, on a tess-kerne of the thread's own with its defaults, as `{ entityId, count }` (`Float64Array`s, in step); the last 16 answers kept by the request's key (the model's and analysis's SHA-256 and the parameters the counts depend on).
- **`expectedCounts(request)`**: each face's expected triangle count by id, as tess-kerne would cap its first meshing of the part with this tessellator's options and the request's deflections, limits and analysis (the cap's count, `PartOptions::expectedOnly`; triage's crit-triangles for any backend's mesh). Faces that fail before the count are left out (no count, not 0). Throws where `init` wasn't called or the buffer isn't a model. Costs about the edge phase of a meshing.
- **`partSize(data)`**: the part's size as tess-kerne estimates it (cad-geom's `partSize`, `part_size.h`: about its bounding box's diagonal, faces' surfaces included), the length `maxEdge` is a fraction of. Throws where `init` wasn't called or the buffer isn't a model.
- **`memoryBytes()`**: the module's memory in bytes (0 before `init`), for a pool to replace a worker that has grown: WebAssembly's linear memory never shrinks, so a worker that meshed a large part holds that memory until it's replaced. The native build's is the process's resident memory where it runs in a kerne-workers worker process (cad-scene's `workerProcessRss`), else 0: a native call frees its memory when it ends (its results once copied out; the analysis buffer is the caller's), but the allocator keeps what a large part needed, so only replacing the process gives it back (kerne-workers' `maxProcessMemoryBytes`).
- **`dispose()`**: drops the module; `init` again before further use.

### `init` options (`KerneInitOptions`)

Every option is set once for the tessellator and passed to the module before each call; each maps to a field of `PartOptions` in `native/include/tess_kerne/part.h`, which documents it in full.

| Option | Default | What |
|---|---|---|
| `glue` | `dist/tess_kerne.mjs` | the Emscripten glue: its factory (the `.mjs`'s default export, `KerneFactory`) or its URL |
| `wasm` | `dist/tess_kerne.wasm` | the module: its bytes, its URL, or a compiled `WebAssembly.Module` (then `version` is required) |
| `version` | the build's id | names the build in `info.version` |
| `runAs` | native where its file is there | which build meshes: `'wasm'`, the WebAssembly module; `'native'`, the Node-API binding for this platform (`dist/tess_kerne-<platform>-<arch>.node`, Node only), and where it can't be loaded the WebAssembly module, each result warned (`kerne.nativeUnavailable`). Unset: the binding where its file is there in Node and neither `wasm` nor `glue` is given, else the module, warned only where a binding there (or a `native` file given) fails to load or is of another API version. Each result's `ranAs` says which ran |
| `native` | dist's for this platform | the native binding's file, where the binding is tried |
| `minAngle` | 10 degrees (pi / 18) | the smallest angle refinement aims for in each face's triangles, in radians, in the metric; at most 30 degrees (more is clamped); 0 none. A request's `minAngle` overrides it |
| `maxEdge` | none | the longest a triangle's edge may be, as a fraction of each part's size (`partSize`); 0 none. A request's `maxEdge` overrides it |
| `elementaryStretchCap` | none | planes', cylinders', cones', spheres' and tori's size metric's stretch (long size over short) capped at this from their first meshing; under 1 none. Where it's under 1.5, a face whose metric expects more than 200,000 triangles is meshed at 1.5 instead, said in an info. A request's overrides it |
| `elementaryWidthSize` | none | the same faces' size (a triangle's target edge length in 3D) at most this times the face's width (the median distance across it, along the surface), so a narrow face's triangles lie across it; 0 none. A request's overrides it |
| `freeFormStretchCap` | none | every other kind's (B-splines, offsets, extrusions, revolutions) size metric's stretch capped at this from their first meshing, their point cap then 8 x their expected triangles, not 64 x; under 1 none. A request's overrides it |
| `elementaryStretchBudget`, `freeFormStretchBudget` | 200,000 each | expected triangles past which, under the caps above, an elementary face's cap is raised to at most 1.5 (an info) and a free-form face keeps its own stretch (a warning naming it, for the user: defeature it, or raise the budget); 0 none. A request's override them |
| `memoryBudget` | 3.5 GiB (the WebAssembly module); natively, half the machine's memory | the part's memory, in bytes (in `info.limits`, not a cache's key: tess-cache's README): before each face's meshing, what the part holds and the meshing may take, counted from triangles, and past it the face's point cap lowered to fit, the face stopping there (a warning naming the faces, for the user: defeature them, mesh at a lower stretch cap, or raise the budget); 0 none. Lower on phones. A pool doesn't divide it: each native worker gets half the machine's memory per part, however many workers there are. A request's overrides it; `tessellateScene`'s `memoryBudget` passes one to every part |
| `flipShape` | false | each face's interior sides flipped where that lowers its facets' tilt off the surface, then raises their least angle. A request's overrides it |
| `capFloor`, `capMultiple`, `capCeiling` | 200,000, 64, 10M | each face's point cap: max(floor, multiple x the triangles its size metric expects), at most the ceiling (kerne-gui passes 2M on phones and tablets; the ceiling in `info.limits`); 0 or less each its default |
| `maxPointsPerFace` | none | Steiner points per face at most, in place of the cap above (for tests and tuning) |
| `keepDefects` | true | keep a face with a small defect (a few turned triangles, a little past its deflection, at its point cap) rather than fail it, said in a warning; past the limits kept too, marked `pastLimits` |
| `checkDeviation` | true | after the rounds, a face farther from its surface than the larger of the deflection and its tolerance fails (or is kept, with `keepDefects`) |
| `failTurnedOver` | true | a face with a triangle turned against its surface fails (or is kept) |
| `freezeRings` | true | a pole ring's segments frozen in the mesher, refinement inserting beside them; false (for measuring, off the default path) lets refinement ask them split, which no one does: triangles beside the ring refused, said as `kerne.ringBlocked` |
| `failCapped` | true | a face whose refinement reached its point cap fails (or is kept) |
| `byInversion` | true | a triangle the deviation's sample or bound refuses is accepted where its distance from the surface by inversion at seven points is within the deflection (a sample, not a bound: the face said sampled, the triangles counted in `kerne.byInversion`) |
| `failFoldedFans` | true | a face whose pole fan folds over itself (not manifold once welded) fails |
| `consistentFans`, `apexCorners` | true, true | the rules that keep pole fans from folding: a fan's triangles all wound one way; at an apex, a far end's needle corner left out |
| `areaBalance` | 0.02 | the most a face's mesh area may gain or lose from its boundary's chords, a fraction of its area; 0 no limit |
| `thinTilt` | 2 | how far a triangle thinner than the refinement floor may tilt against its corners' normals, as a multiple of the angle, before it is refused (a tilted facet adds area); 0 no bound |
| `thinTiltBudget` | 2 | the bound per face at most this times its triangles without it: a face whose refinement under the bound passes it (its count measured again without the bound) is meshed without it, said in an info (`kerne.thinTiltDropped`); 0 no limit |
| `thinTiltBudgetFloor` | 0 | `thinTiltBudget` only for faces past this many triangles under the bound; 0 every face |
| `thinTiltRestore` | 0.05 | a face `thinTiltBudget` left without the bound that ends the rounds more than this over its patch (its mesh's area against the surface's under its triangles) gets the bound back and is meshed again under it; 0 never |
| `collapseNeedles` | true | collapse needles thinner than the refinement floor whose facet faces against all three corners' normals |
| `stepOverTangles` | true | step over each edge whose curve crosses itself beyond its tolerance (its samples between the crossings dropped, every face using it the same), with a warning naming the edge, its faces, the parameters and how far the mesh strays there |
| `fanUnderTolerance` | true | fan a face smaller than the part's tolerance from its boundary's own samples, and zip a face narrower than it that still fails between two sides of its loop, each said in a warning; false meshes them as any face |
| `meshCurls` | true | mesh a face whose loop curls round inside itself (crossing itself in 3D past the tolerance) as its two loops, the curl covered twice, said in a warning; false fails it |
| `develop` | true | each face's first triangulation in its developed plane; false meshes in (u, v) |
| `projectMissingPcurves` | true | uses without p-curves projected from their edge's curve; false places each sample by inversion |
| `countInsertions` | false | count the mesher's insertions by what queued them, in `result.kerne.inserted` (by `INSERTED_KINDS`); the same mesh, up to 2 x the time |
| `countAngles` | false | count each face's triangles under `minAngle` in the metric, said in an info diagnostic; the same mesh |
| `countRounds` | false | the part's split rounds, in `result.kerne.rounds`; the same mesh |
| `listPoles` | false | every face's poles, in `result.kerne.poles` (5 numbers each: face id, cad-geom's singularity kind, x, y, z absolute); the same mesh |
| `countExpected` | false | each meshed face's expected and meshed triangles, in `result.kerne.expected` (3 numbers each); the same mesh |
| `countStages` | false | the part's meshing by stage (`STAGES`, each inclusive), in `result.kerne.stages`: calls, milliseconds and triangles made; the counts the same every run, the times the host's; the same mesh |

`KEEP_FAILING` (from `./options`) is `{ failCapped: false, failTurnedOver: false, checkDeviation: false }`: init options that keep the faces tess-kerne would fail as meshed, for debugging (no fallback then meshes them). Meshes made so aren't to be cached beside normal ones: a cache keys on the request, not on init options.

`PartOptions` fields the TypeScript layer doesn't reach, at their defaults in the module: `maxSplitRounds` 48, `edgeAngle` (set from the request), `edgeSpacingScale` 1, `retryStretch` 16 and `retryRatio` 0.1, `retryNarrowSize` 2, `elementaryLensAngle` 0, `keepDeviation` 2, `keepTurned` 16, `keepTurnedShare` 0.01, `freezeCapped` true, `creases` true, `reuseVerdicts` true with `verdictBudget` 256 MiB, `keepSteiner` true, `chainSplits` true, `flipTurned` true, `collapseTurned` true, `flipShapePasses` 8 and `flipShapeTail` 1e-3, `outputOrigin` (the request's origin), `expectedOnly` (`expectedCounts`), and the test switches (`turnFirstFanTriangleForTests`); of `Deflections`, `byInversion` true.

### The request

`tessellate` reads these of cad-scene's `TessellationRequest`: `format` (`'cad-brep'` only), `data` (the part's model), `linearDeflection` and `angularDeflection` (mm, radians), `edgeAngularDeflection` (the most an edge's tangent may turn across a chord; absent, half the faces' angle: cad-scene's `edgeAngle`), `origin` (default [0, 0, 0]), `edges` (return the edges' polylines), `measures` (add the area oracle's areas), `analysis` (the healed model's analysis buffer: healed p-curves, tolerances past repair; a cache keys on it since `readsAnalysis` is true), and `minAngle`, `maxEdge`, `elementaryStretchCap`, `flipShape`, `thinTilt` (a target's meshing limits; each overrides `init`'s). `records` and `target` are read by the layers around it (kerne-workers, cad-scene), not by tess-kerne.

### The result

- **`positions`** (Float32, minus `origin`), **`normals`** (Float32, the surface's unit normals; at a pole its limit), **`indices`** (Uint32, three a triangle, counterclockwise about the face's normal), **`faces`** (`{ entityId, start, count }` per model face row, then the surface items' faces; a face that failed has `count` 0; `entityId` null where the source gave none). Each face has its own vertices (normals differ across edges); on a shared edge their positions are the same numbers.
- **`splitOfBy`** `'topology'` always, and **`splitOf`** (Uint32, a vertex each: its class's smallest index) unless no vertex is a split of another: which vertices are one point, by the model. Across faces, the points at one model vertex (one that ends an edge the face uses, at its exact point) are one where the faces are one fan there (joined through the edges at the vertex), a class per fan otherwise (two shells meeting only at the vertex, or one shell pinched there: the mesh stays manifold there, its fans' points coincident), and the points at one sample of one edge (a model edge or a pseudo-edge the mesher cut, a seam's two sides included); within a face, every point at one exact position (a crease's copies, a pole's fans). Points of two faces that only coincide in space, on different edges or vertices, stay apart, so two shells touching at a point aren't joined there.
- **`edges`** and **`edgePositions`** (with `edges`): a polyline per model edge, `{ entityId, start, count, kind, dihedral? }`, `kind` `'shared'`, `'seam'` or `'free'`, `dihedral` the angle between the faces' normals across it in radians where it has two faces. The edges are always meshed (the open-edges check needs them); `edges` only says whether they're returned.
- **`curves`** and **`curvePositions`**: the model's curve items and wire bodies' edges as polylines (`{ entityId, start, count }`), sampled within the deflections; a composite curve's segments each a polyline; unbounded curves left out, said in a warning. **`points`** and **`pointIds`**: the model's point items.
- **`defects`**: each face kept with a defect, `{ entityId, pastLimits, what }`, `what` in words (`"3 triangles turned, at its point cap"`, `"edge #2622 3.775 mm off its surface, past the limits"`).
- **`reportedEdges`** (with `edges`): `{ entityId: Uint32Array, bound: Float64Array }`, a row per edge id the polylines have in their order: an upper bound (mm) on the edge's polyline's distance from its 3D curve, for its triage record's crit-edge-distance (`bounded`), NaN where there is none or it isn't within the edge's limit (the larger of the linear deflection, the edge's tolerance and its vertices': the judge then samples it). Over each span between the final samples (after the moves and drops), the farthest of the curve's points at the span's ends and at its breaks inside it from the chord's line, plus the largest of each piece's s^2 max |C''| / 8 (s in parameter, cad-geom's derivative bound) and the ends' distances from the curve at their parameters (`EdgeMesh::chordBound`). NaN for an edge with no 3D curve (sampled through a p-curve) or with fewer than two samples.
- **`reported`**: each meshed face's own measures for its triage record, `{ entityId, deflectionCheck, maxSurfaceDeflectionMillimeters, surfaceAngleCheck, maxSurfaceAngleDeviationRadians, expected, angleExcluded }`: its triangles' worst distance from its surface (mm) and worst angle between a facet's normal and the surface's (radians), the angle over the triangles the crit-angle rule every backend is judged by takes (cad-geom's `facet_rule.h`, the rule in cad-oracle's `docs/dev-notes.md`: a thin one only where turned over), `angleExcluded` the count it leaves out (judged by distance alone), each with how it's known as cad-scene's `records.ts`'s `CHECK`: `measured` (exact: planes, and spheres' distance and angle), `bounded` (an upper bound from the surface's derivative bounds, given only where it's within the deflection or angle the face was meshed to, so it proves the face within them), `sampled` (the worst at samples, a lower bound: where the bound isn't within the limit or there is none, as near poles and on the kinds the criteria sample), or `unmeasurable` (no triangle with a facet and normals); `expected` the count its point cap meshed it to. Measured after the rounds over every triangle kept (`PartMesher`'s `measureFaces`, `native/src/measure.h`): about 2 % of meshing's time on large parts. The distance is between a point of a triangle and the surface's point at the same barycentric (u, v), plus how far its corners lie off the surface; the angle at those points, so the mesh judge's (at the nearest point) can differ by about the distance times the curvature.
- **`oracle`** (with `measures`): the area oracle's area, perimeter and error per face, measured through the projections this mesh made of uses without p-curves (`tc_projections`), so the oracle needn't project them again.
- **`diagnostics`**, below.

### Diagnostics

Each `{ severity, message, code, data }`, the code and its data cad-scene's (`codes.ts`; tess-kerne's own, `kerne.*`, in `kerne-codes.ts`, each message built from its data): what code reads, the message being for people. None throws. The run is in `result.kerne` too, as data (cad-scene's `KerneStats`: the failed faces with status, cause and its kind, and the figures the cause states as numbers (`KerneCauseFigures`: triangles turned, the deviation as a multiple of d, the edge or vertex off its surface, the cap), the faces unsplit, capped, unsettled, sampled, refused and loosened, those fanned or zipped under the tolerance (`fanned`, `stripped` with each one's width), and every other warning's and info's facts (the wireframe curves left out or unconverged, ring-blocked faces, the free-form and memory budgets' faces, graded faces, faces the thin tilt budget left without the bound, the angle counts, the global search's fallbacks by kind, tangles, folds, holes-only, against-sense and curled faces), the splits dropped, the projections, and the debug options' counts). In the order they're added:

| Severity | Message | When |
|---|---|---|
| error | `tess-kerne: <why>` (`mesh.partFailed`, its kind `notModel`, `outOfMemory` or `exception`, as `result.kerne.failedPart` too) | the call failed (`not a cad-brep model`, `out of memory meshing the part (...)`, `the part's meshing stopped by an exception (...)`); nothing else follows |
| error | `<n> faces failed to mesh: #id, ...` (`mesh.facesFailed`) | faces left without triangles (the first 10 ids; every one in its data) |
| info | `faces failed to mesh, by cause: <status>: <cause> <n> (#id, ...); ...` (`mesh.causes`) | each failed face's status (`ok`, `unsupported`, `outOfDomain`, `singular`, `noConvergence`, `invalidModel`), cause and its kind (`edges.h`'s `FaceCause` by name: `boundaryCrossing`, `edgeOffSurface`, `outOfMemory`, ...; `noTriangles` where it meshed to none); `failedCauses` and `failedKinds` read its data |
| warning | `<n> faces meshed with triangles their criteria still refuse: ...` (`kerne.refused`) | triangles left refused, by why (deviation in closed form, sampled, bounded or near a pole; a normal against the facet; normals apart), with those in a pole's fan |
| info | `<n> faces with triangles under the minimum angle: ...` (`kerne.thinTriangles`) | with `countAngles` |
| warning | `<n> wireframe curves left out, ...` (`kerne.curvesLeftOut`) / `... sampled past the deflection ...` (`kerne.curvesUnconverged`) | loose curves unbounded, not made, or whose sampling ran out |
| warning | `<n> faces still wanting their edges split when the rounds ran out` (`kerne.unsplit`) | |
| warning | `<n> faces with refinement blocked by a fixed ring segment: ...` (`kerne.ringBlocked`) | a face asked a pole ring's segment split (rings never are; none unless `freezeRings` is false) |
| warning | `<n> faces with split requests dropped ...` (`kerne.splitsDropped`) | a request no edge, crease or ring segment takes: a bug, said |
| warning | `face #id: meshed with long, thin triangles, as an even mesh of it would take about <n> triangles, past the free-form budget ...` (`kerne.overBudget`) | a free-form face `freeFormStretchBudget` left its own stretch, one warning each |
| warning | `tess-kerne meshed with its WebAssembly module, not its native build: ...` (`kerne.nativeUnavailable`) | the binding asked for (`runAs: 'native'`, or a `native` file) and not loaded, or by default there and failing to load or of another API version: `kind` (`missing`, `loadFailed`, `apiVersion`, `notNode`), `file`, the loader's `reason` |
| warning | `tess-kerne meshed the part without its analysis (healing's p-curves and tolerances): its N bytes are not an analysis buffer` (`kerne.analysisRefused`) | the request's `analysis` isn't one (at any byte offset it's read, copied where unaligned): `size`, its bytes |
| warning | `<n> faces whose point cap was lowered to fit the part's memory budget ...` (`kerne.memoryCapped`) | faces `memoryBudget` held back, each one's cap from and to |
| info | `<n> elementary faces whose size metric expected more triangles than the budget meshed at a larger stretch cap ...` (`kerne.graded`) | `elementaryStretchBudget`, each face's stretch |
| info | `<n> faces meshed without the thin facets' tilt bound, refining under it having grown them past the budget (thinTiltBudget): ...` (`kerne.thinTiltDropped`) | `thinTiltBudget`, each face's triangles under the bound and without it, and whether it got the bound back after the rounds (`thinTiltRestore`) |
| warning | `faces kept with defects: <n> (#id (defects), ...)` (`mesh.keptDefects`) | `keepDefects`; its data the result's `defects` (in words and numbers: triangles turned, deviation, capped, the edge or vertex off its surface); `keptDefects` reads them |
| info | `<n> faces meshed with their deviation from the surface sampled, not bounded ...` (`kerne.sampled`) | faces whose surface's derivative bounds weren't used |
| info | `<n> faces with triangles accepted by their distance from the surface by inversion, ...: #<id> (<count>), ...` (`kerne.byInversion`) | triangles the deviation's sample or bound refused, within the deflection at 7 points by inversion (`Deflections::byInversion`) |
| warning | `<n> faces with a seam whose side in (u, v) their neighbours didn't settle` (`kerne.unsettled`) | |
| warning | `<n> faces smaller than the part's tolerance fanned ... (fanUnderTolerance): #id, ...` (`kerne.fanned`) | |
| warning | `<n> faces narrower than the part's tolerance zipped between two sides of their boundary ... (fanUnderTolerance): #id (<w> mm wide), ...` (`kerne.stripped`) | |
| warning | `<n> faces overlapping themselves ... (meshCurls): #id, ...` (`kerne.curled`) | |
| warning | `<n> faces failed with refinement stopped at their point cap` (`kerne.capped`) | |
| info | `<n> uses without p-curves: ...` (`kerne.projections`) | where any use was projected within more than 0.05 x the deflection (fitted near its feet past it, or at the edge's tolerance) or inverted |
| info | `<n> faces whose boundary crossed itself in (u, v) ...: faces id, ...` (`kerne.loosened`) | the faces whose uses were fitted again at their edges' tolerance (`EdgeMesh::loosen`) |
| info | `<n> samples of uses traced sample by sample fell back on the global search ...` (`kerne.traceFallbacks`) | |
| warning | `<n> tangles of edges whose curve crosses itself beyond its tolerance stepped over ...` (`kerne.tangles`) | `stepOverTangles` (the default) |
| info | `<n> boundary folds repaired in <m> faces ...` (`kerne.folded`) | a boundary point convex in (u, v) but turning the other way in 3D, moved onto its neighbours' chord within the tolerance |
| info | `<n> faces bounded by holes only, meshed as their surface's natural extent less them ...` (`kerne.holesOnly`) | |
| info | `<n> faces whose winding loops no line crosses once each, cut along an iso-line's span between two adjacent crossings ...` (`kerne.segmentCut`) | a thread's run-out, or helices of opposite hands; the faces where the two tests of the face between the crossings disagreed named |
| warning | `<n> faces with a loop against the face's sense ...` (`kerne.againstSense`) | meshed as the face's sense has it |
| error | cad-scene's open-edges message | faces' meshes that don't meet along an edge they share |

### The C API

The module (`native/src/tess_kerne_api.cpp`, its functions exported with a leading underscore) holds one result at a time, valid until the next `tc_tessellate` or `tc_free`; buffers are copied in (a model needs 8-byte alignment, so the module copies it again). Settings persist across calls until set again.

- **`int tc_api_version()`**: 41.
- **Settings for the next calls** (each maps to `PartOptions`): `tc_set_project(on)`, `tc_set_check_deviation(on)`, `tc_set_max_points(points)` (under 1: the cap below), `tc_set_cap(floor, multiple, ceiling)` (each not positive: its default), `tc_set_min_angle(radians)` (negative or not finite: the default), `tc_set_max_edge(fraction)` (of the part's size; 0, negative or not finite: none), `tc_set_elementary_stretch_cap(cap)` (under 1 or not finite: none), `tc_set_elementary_width_size(k)`, `tc_set_free_form_stretch_cap(cap)`, `tc_set_stretch_budgets(elementary, freeForm)` (not positive or not finite: none), `tc_set_flip_shape(on)`, `tc_set_edge_angle(radians)` (0 none; negative or not finite: the faces' angle), `tc_set_count_insertions(on)`, `tc_set_count_angles(on)`, `tc_set_list_poles(on)`, `tc_set_give_projections(on)` (keep the projections made, for the oracle), `tc_set_count_expected(on)`, `tc_set_count_stages(on)`, `tc_set_fail_capped(on)`, `tc_set_fail_turned_over(on)`, `tc_set_develop(on)`, `tc_set_area_balance(limit)` and `tc_set_by_inversion(on)`, `tc_set_thin_tilt(k)` and `tc_set_thin_tilt_budget(k)`, `tc_set_thin_tilt_budget_floor(n)` (each negative: the default), `tc_set_collapse_needles(on)`, `tc_set_fan_under_tolerance(on)`, `tc_set_mesh_curls(on)`, `tc_set_freeze_rings(on)`, `tc_set_keep_defects(on)`, `tc_set_fail_folded_fans(on)`, `tc_set_fan_rules(consistent, corners)`, `tc_set_analysis(data, size)` (the analysis buffer, held by the caller until set again where it's 8-byte aligned, else copied; size 0 none; one that isn't an analysis buffer is not used, the result's diagnostics saying so: `kerne.analysisRefused`).
- **`int tc_tessellate(data, size, linear, angular, ox, oy, oz, wantEdges)`**: meshes the part, positions minus (ox, oy, oz). 0, or -1 where the bytes aren't a model (`tc_diag` then `{"error": ...}`).
- **The result**: `tc_num_vertices`, `tc_positions` and `tc_normals` (float, 3 a vertex), `tc_split_of` (uint32, 1 a vertex); `tc_num_indices`, `tc_indices`; `tc_num_faces`, `tc_faces` (3 uint32 a face row: id, first index, index count); `tc_num_edges`, `tc_edges` (4 a edge: id, first point, point count, kind 0 shared, 1 seam, 2 free), `tc_edge_angles` (a float an edge, -1 none), `tc_edge_bounds` (a double an edge, as `reportedEdges`' bound), `tc_num_edge_points`, `tc_edge_positions`; `tc_num_curves`, `tc_curves` (3 a curve), `tc_num_curve_points`, `tc_curve_positions`; `tc_num_points`, `tc_points`, `tc_point_ids`; `tc_num_reported`, `tc_reported` (7 doubles a face, as `reported`); `tc_num_projections`, `tc_projections` (with `tc_set_give_projections`); `tc_diag()` (a JSON object: the failed faces, their statuses and causes, and every list the diagnostics above are made from; its keys are listed above the function); `tc_free()` drops the result.
- **`double tc_part_size(data, size)`**: cad-geom's `partSize` (`Geometry.partSize` there), -1 if not a model.
- **`int tc_expected_counts(data, size, linear, angular)`**: each face's expected count with the current settings, into `tc_expected_out()` (2 doubles a face: id, count; 0 none); the number of faces, or -1 if not a model. The last `tc_tessellate` result is kept.
- **Progress**: the module calls `Module.tcProgress(phase, id, row, round, done, total)` where the host has set it (in WebAssembly only).

## Its part in triage

How meshes are judged and chosen by target (rendering, manufacturing, analysis), whoever made them, is cad-scene's: [its README](https://github.com/ncotb/kerne/tree/main/packages/cad-scene#targets-judging-meshes-and-the-fallback-triage). tess-kerne is the default primary backend there, and gives triage more than the others: it aims at the true limits each request carries (the deflections, the smallest angle, the longest edge, elementary faces' stretch cap, shape flips and the thin facets' tilt bound), reports its own distance and angle (crit-distance, crit-angle), which other backends leave unchecked, and records the count its cap meshed each face to, so it can't fail the triangle count (crit-triangles). It delivers its best manifold mesh of every face it can, with its record, and leaves the choice to triage.
## Documentation

The [kerne README](https://github.com/ncotb/kerne#readme) documents the packages (its "Packages" section), the tools and the architecture. This package's design rules, with their alternatives, and the design of triage are in [`docs/dev-notes.md`](docs/dev-notes.md).

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/tess-kerne.
