# @ncotb/kerne-smlib

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

SMLib tessellation backend for kerne: a part's B-rep model to meshes with face and edge ids and exact face areas, as WebAssembly.

**API reference:** [@ncotb/kerne-smlib](https://ncotb.github.io/kerne/api/modules/_ncotb_kerne-smlib.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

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
npm install @ncotb/kerne-smlib
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`cad-scene`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/README.md): the `Tessellator` interface it implements, the result and diagnostic types, and the oracle's measures.

Compiled into its WebAssembly module:

- SMLib from [usd-brep](https://github.com/NVIDIA-Omniverse/usd-brep) (Apache-2.0): the B-rep kernel and mesher it wraps, built by `build-smlib.sh`.
- [`cad-brep`](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md)'s C header: at build time: the model's buffer read to build SMLib's B-rep.

Its tests also use [`cad-brep`](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md), [`kerne-occt`](https://github.com/ncotb/kerne/blob/main/packages/kerne-occt/README.md), [`step-import`](https://github.com/ncotb/kerne/blob/main/packages/step-import/README.md) and [`kerne-workers`](https://github.com/ncotb/kerne/blob/main/packages/kerne-workers/README.md).

## WebAssembly

Its WebAssembly module (`dist/kerne_smlib.{mjs,wasm}`) holds kerne's wrapper (AGPL-3.0-only) and SMLib, Solid Modeling Solutions' kernel on Piegl and Tiller's NLib, as NVIDIA publishes it in USD BRep (https://github.com/NVIDIA-Omniverse/usd-brep, 1.0.1, Apache-2.0: `LICENSE-SMLib.txt`): booleans, fillets, sweeps, offsets, a healer, exact mass properties and a tessellator, and no STEP or IGES reader. Today it wraps SMLib's tessellation; it is to grow into a wrapper of more of SMLib. The module is about 3.2 MB.

## Usage

`SmlibTessellator` is a backend, a cad-scene `Tessellator`, used as [`@ncotb/kerne-occt`](https://github.com/ncotb/kerne/tree/main/packages/kerne-occt)'s `OcctTessellator` is (its README has an example, and how a host hands a backend its own build: the init options are the same, `glue`, `wasm`, `version`). It takes models only (`format: 'cad-brep'`), so `StepTessellator` passes them through. It's kerne's default fallback backend, for the parts tess-kerne fails (`kerne-cli convert --fallback`, the viewer's Fallback), and a backend of its own (`kerne-cli convert -b smlib`, the viewer's Backend; a pool by its module and export, `@ncotb/kerne-smlib`, `SmlibTessellator`).

It returns face and edge ids (as the model has them, `uint32` with 0 for none), edges with kinds and dihedral angles, wireframe curves and points, and with `measures` exact face measures: SMLib's areas (`SmApiFaceComputeArea`, to 1e-6 relative) and perimeters (`SmApiEdgeComputeLength`, seams counted twice); faces without an id aren't measured. Options:

- `heal` (default true): SMLib's healer runs as the B-rep is built (what it does: [cad-heal's `docs/reference-healers.md`](https://github.com/ncotb/kerne/blob/main/packages/cad-heal/docs/reference-healers.md)).
- `times` (an init option, default false): each result's `smlib.times`, SMLib's own milliseconds building, meshing and measuring; off, results are the same each run.
- `scale` (a power of two from 1 up): the whole part built with its lengths times the scale, results at the part's own size (measures divided back, the transforms carrying the inverse). SMLib has absolute constants, so which faces mesh depends on the size of the numbers; not a default.

**Diagnostics:** "N faces failed to mesh" is an error (`mesh.facesFailed`, its data the count and the faces' ids), counting the faces the builder left out too (the builder's warnings say why), and so is "N edges along which the meshes of the faces they join don't meet" (`mesh.openEdges`, the edges' ids); a part with triangles isn't failed by either (cad-scene's `failedPart`). The retry's count and the folds removed are info (`smlib.retried`, `smlib.folded`). The same counts are fields of `result.smlib` (cad-scene's `SmlibStats`): `failures` and `leftOut` apart, `retried`, `improved`, `folded`, `unjoined`. A part that fails whole is a `mesh.partFailed` error, its `kind` by the wrapper's return code (`FAILURE_KINDS`: `builder`, the builder's refusal, its `backend` `SMLib builder`; `exception`, a throw; `outOfMemory`). Each of the builder's warnings is a `build.warning`: its `kind` (why), `left` (what it left out: faces, curve items, wire edges, loose surfaces, faces without loops, coedges), the `ids` of those, and the kind's `fields` (a curve's or surface's kind, a status); `src/builder.ts` says each kind in words, and turns the wrapper's diag into diagnostics (`builderWarnings`, `partFailed`, `meshDiagnostics`). SMLib's tessellator's statuses other than success are a warning (`smlib.tessellateStatus`: each status with how many of the part's calls returned it, and the faces whose call was theirs alone, a face meshed again alone; a shell's call names none). What the builder doesn't build yet is left out with a warning: edges with p-curves only, faces SMLib refuses on degenerate or unplaceable edges, unbounded geometry (a plane face without loops, loose planes and lines), and kinds no file we've seen has (edges on composite or offset curves, Part 42's swept surfaces, offset surfaces SMLib refuses).

**Memory:** about 6 kB a triangle (the tessellator's own B-rep copy and poly B-rep): a part of 450,000 triangles takes 2.8 GB. The module may grow to 4 GB; past that, or past about 2 GB where SMLib isn't sound in WebAssembly (it traps), the part fails with "out of memory". At the fine profile a few very large parts run out.

**The memory budget:** SMLib has no point cap, and runs out of memory inside one call for a shell, so the part's memory is estimated before meshing, from the expected triangles the request carries (`expectedTriangles`: each face's, as tess-kerne counted them meshing the same part, which cad-scene's `FallbackTessellator` passes on from its primary's triage records under a target), times SMLib's triangles per expected triangle by surface kind (`KIND_RATIO`, each face's and surface item's kind read from the model by `surfaceKinds`; a kind it lacks, its largest), times `BYTES_PER_TRIANGLE` (the module's peak per such triangle). A request without counts, or without one for every face and surface item of the model, has no budget, and is meshed as asked. The budget is the request's `memoryBudget`, else the `memoryBudget` init option, else WebAssembly's 4 GB less half a GB (`DEFAULT_MEMORY_BUDGET`), as tess-kerne's; 0 is none. Within it the part is meshed as asked; past it, once at a coarser linear deflection, grown by how far the estimate is over (expected triangles going about as 1/d) and 5 % more (`smlib.memoryCoarsened`, a warning: the budget, the deflection from and to, the estimate there by that rule); where by that rule even a hundredth of the part's size (`COARSEST`, of the counts' `partSize`) doesn't fit, the part is refused (`smlib.memoryRefused`, an error, no triangles). Nothing is estimated again: where the angle rules a face's count, coarsening doesn't lower it, and SMLib meshes past the budget, as it would without one.

### The API

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_kerne-smlib.html)** has every exported name with its signature and description, generated from the sources.

**Where to start:** [`SmlibTessellator`](https://ncotb.github.io/kerne/api/classes/_ncotb_kerne-smlib.SmlibTessellator.html) is the backend, a cad-scene `Tessellator` taking models only: `init` loads its module (or a host's build, [`SmlibInitOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_kerne-smlib.SmlibInitOptions.html)) and `tessellate` meshes one part's model; it is usually the fallback behind cad-scene's `FallbackTessellator`, in `@ncotb/kerne-workers`' pool. The rest are its options ([`SmlibOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_kerne-smlib.SmlibOptions.html)), the memory budget ([`planBudget`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-smlib.planBudget.html), [`surfaceKinds`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-smlib.surfaceKinds.html), [`DEFAULT_MEMORY_BUDGET`](https://ncotb.github.io/kerne/api/variables/_ncotb_kerne-smlib.DEFAULT_MEMORY_BUDGET.html)), and how the wrapper's diag becomes diagnostics ([`partFailed`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-smlib.partFailed.html), [`meshDiagnostics`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-smlib.meshDiagnostics.html), [`FAILURE_KINDS`](https://ncotb.github.io/kerne/api/variables/_ncotb_kerne-smlib.FAILURE_KINDS.html)) ([How it works](#how-it-works)).

## How it works

- **The builder** (`native/smlib_build.cpp`) fills SMLib's flattened B-rep tables and calls `SmBrep::MakeTopologyFromData`, which links the topology and heals, the healer's last steps making each coedge's (u, v) trim from its 3D edge and the surface; the model's p-curves aren't passed. One SMLib B-rep per shell (in SMLib's open-sheet form, which takes faces whatever their orientation), face item, natural-bounds face or loose surface. Each surface is built from the model's placement and radii, the face's domain from its boundary's box in Part 42's (u, v) (`AdjustSTEPUVDomain`, `ConvertDomainFromSTEPToNURBS`); edges take their intervals from their vertices. Where SMLib can't take a kind as the model has it, the builder converts it exactly (spindle tori as revolutions, hyperbolas and parabolas as rational Bezier arcs, closed B-splines extended across their seams, a cone face round its axis closed by its apex) or builds the face around the limitation (a sphere whose boundary passes a pole built about another axis).
- **Orientation:** SMLib winds polygons about its surface's normal; the builder records per face whether to turn its triangles over, by the model face's sense against SMLib's normal.
- **The retry:** the healer is needed but spoils some faces' meshes in their shells, so every face's mesh area is judged against SMLib's exact area (without `measures` measured to 1e-3, and to 1e-6 again for a face off it, since the coarse area can be many times a dense B-spline's: `remeasured` and `remeasuredFine` in `result.smlib` count those and the ones no longer off), and a face that fails (as `faceFailures` judges, or over 5 % off), or that the healer removes, is built again alone and unhealed, then with SMLib's edge-length target at a half, a quarter and an eighth of its size, then healed, then with the model's lengths times 1024, healed and unhealed, until one passes, the closest mesh kept (`smlib.retried` and `improved` count them).
- **Joining faces meshed apart** (`stitch`): SMLib's tessellator has no fixed-boundary mode, so a face meshed alone has other points along its edges than its neighbours. The wrapper joins them afterwards, a placed item at a time, by topology and exact copies: each edge's ends take the earliest meshing's vertex, then the meshings' points along the edge are put in one order and each side's boundary segments split at the points it lacks (the triangle on each into a fan). Every point is one meshing's own, copied, so both sides have the same numbers; nothing moves but corners. A closed shell is never joined to another shell along an edge they share. Open edges are counted by position over the whole mesh, in single precision minus the origin, as output. Pairs of triangles on the same three points wound opposite ways (folds) are removed, with an info diagnostic. Each edge's polyline is the earliest meshing's side alone, so cad-scene's join gets one path.
- **Which vertices are one point** (`splitOf`, by topology): after the stitch, the vertices of one model edge's sides (every face's use of it, in every meshing) at one position as output are one point, and a model vertex's copies join through the edges at it. Positions are compared only along an edge, never across the part, so shells touching at a point, or two faces meeting at a point no edge joins, stay apart (each fan its own class, as cad-scene's `touchingConformance` checks). An edge the stitch couldn't join leaves its sides' points apart, open by topology as by position.
- **The build** (`build-smlib.sh`, about 1.5 minutes, then `build.sh`, seconds): SMLib and SM_API (235 files) into one static library, for Emscripten (`-Os -fwasm-exceptions`) or natively (`T=native`, for probes); oneTBB, its only dependency, replaced by a serial stand-in (`native/tbb/`). Each library's `inc/` must come first for its own files (both have a `StdAfx.h`). Reproducible: `LC_ALL=C` (its objects are archived in a glob's order) and the repository mapped to `kerne/` (`-ffile-prefix-map`), with the pinned Emscripten. The builder resets SMLib's shared tolerance context before each build and B-rep, so a part's mesh doesn't depend on what its worker built before.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages. Notes for working on this package (SMLib's quirks and the builder's workarounds, tolerances and scale, the triangulator, what isn't built, how it does on the corpus): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/kerne-smlib/docs/dev-notes.md), in the repository. SMLib's own `.agents/` notes (`skills/smlib-brep-model/references/brep-format.md` above all) document its B-rep model.

## License

AGPL-3.0-only (`LICENSE.txt`), with SMLib's Apache-2.0 license beside the module (`LICENSE-SMLib.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/kerne-smlib.
