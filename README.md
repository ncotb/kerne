<!--
This file is GitHub-flavoured Markdown: GitHub and browser Markdown viewers render it as it is, and `scripts/md2pdf.sh README.md` makes a PDF of it with Typst (see scripts/md2pdf.typ). The PDF gets a title page with a detailed table of contents from the comment that follows the title, and leaves out the short contents list below, which is between the two "typst-...-exclude" comments.
-->

# kerne

<!--raw-typst
#outline()
#pagebreak()
-->

<!--typst-begin-exclude-->
Contents:

* [Introduction](#introduction)
* [Building From Source](#building-from-source)
* [Installing](#installing)
* [Command-Line Tools](#command-line-tools)
* [Viewer](#viewer)
* [Architecture](#architecture)
* [Packages](#packages)
* [Testing](#testing)
* [Backlog](#backlog)
* [Contributing](#contributing)
* [License](#license)
<!--typst-end-exclude-->


## Introduction

kerne is a foundation layer for mechanical CAD: it wraps MCAD kernels (today OCCT and SMLib, beside our own tessellator, tess-kerne) for use in Node.js and, as WebAssembly, in the browser, mediated by its own scene and B-rep data structures. It is the first codebase of [ncotb](https://github.com/ncotb) ("new CAD on the block").

Beside being a library with an API, kerne is itself a Swiss army knife for the file formats and kernels it supports, through two entry points with about the same features: the command-line tool `kerne-cli`, and a GUI, to grow out of today's [viewer](#viewer), already named kerne in its package, `kerne-gui`. kerne-gui is usable on its own, and will also expose an extensibility API, so that it can be the foundation of new GUIs.

Today it reads CAD files into memory, heals them, tessellates them, optionally visualizes them, and converts them. That means [STEP](docs/step_tutorial.md) (ISO 10303-21 files including AP203, AP214 and AP242), glTF/GLB and 3MF, imported into the kerne scene model, healed, tessellated, visualized and/or exported to any of those formats.

**[Live demo](https://ncotb.github.io/kerne/)**: the [viewer](#viewer), in the browser, on your own STEP, glTF or 3MF files. Nothing is uploaded; it works offline once loaded. Or open one of the demo models there (click a picture), or any of the others in its **Load Demo or URL...**, from our [mcad-step test dataset](https://huggingface.co/datasets/ncotb/mcad-step):

| [![The Open Hardware Mobile Manipulator](kerne-ohmm.png)](https://ncotb.github.io/kerne/?model=demo/ohmm-ap242.step) | [![The Rapid Prototyped Biped](kerne-rpbp.png)](https://ncotb.github.io/kerne/?model=demo/rpbp-ap242.step) | [![The LightArm actuator in a section view, its cut faces hatched in each part's colour](kerne-lightarm.jpg)](https://ncotb.github.io/kerne/?model=https%3A%2F%2Fhuggingface.co%2Fdatasets%2Fncotb%2Fmcad-step%2Fresolve%2Fmain%2Fmodels%2Flightarm.stpZ#camera=42.435494%2C-161.604145%2C125.459294%2C-9.500001%2C0%2C52.8%2C-0.12917%2C0.371808%2C0.919279%2C202.005903&cut=y%3A0%3Aflip&caps=1&tree=1&detail=0&pick=part&instances=0) |
|:---:|:---:|:---:|
| [`ohmm`](https://ncotb.github.io/kerne/?model=demo/ohmm-ap242.step): 71 parts | [`rpbp`](https://ncotb.github.io/kerne/?model=demo/rpbp-ap242.step): 50 parts | [`lightarm`](https://ncotb.github.io/kerne/?model=https%3A%2F%2Fhuggingface.co%2Fdatasets%2Fncotb%2Fmcad-step%2Fresolve%2Fmain%2Fmodels%2Flightarm.stpZ#camera=42.435494%2C-161.604145%2C125.459294%2C-9.500001%2C0%2C52.8%2C-0.12917%2C0.371808%2C0.919279%2C202.005903&cut=y%3A0%3Aflip&caps=1&tree=1&detail=0&pick=part&instances=0): 55 parts |

| [![The viewer showing an engine and gearbox: the model tree on the left with two assemblies hidden and a piston selected, the piston's details over the view (its exact area by the oracle, its mesh's volume, triangles and edges), the view cube and axes, and the controls on the right](kerne-vw.jpg)](https://ncotb.github.io/kerne/?model=https%3A%2F%2Fhuggingface.co%2Fdatasets%2Fncotb%2Fmcad-step%2Fresolve%2Fmain%2Fmodels%2Fautomotive-engine.stpZ#camera=-582.45607%2C-1355.483399%2C911.725742%2C128.066131%2C-644.961199%2C201.203542%2C0.408248%2C0.408248%2C0.816497%2C1420.257937%2C0%2C-113.620635&cut=none&caps=1&tree=1&detail=0&pick=part&instances=0&hide=Engine+and+Gearbox+full+Assembly%2FEngine+Shroud+and+Tin+%3C1%3E&hide=Engine+and+Gearbox+full+Assembly%2FGenerator+Assembly+%3C1%3E&select=Engine+and+Gearbox+full+Assembly%2FEngine+plus+Flywheel+%3C1%3E%2FPiston+and+pneul+%3C2%3E%2Fpiston) |
| --- |
| [`automotive-engine`](https://ncotb.github.io/kerne/?model=https%3A%2F%2Fhuggingface.co%2Fdatasets%2Fncotb%2Fmcad-step%2Fresolve%2Fmain%2Fmodels%2Fautomotive-engine.stpZ#camera=-582.45607%2C-1355.483399%2C911.725742%2C128.066131%2C-644.961199%2C201.203542%2C0.408248%2C0.408248%2C0.816497%2C1420.257937%2C0%2C-113.620635&cut=none&caps=1&tree=1&detail=0&pick=part&instances=0&hide=Engine+and+Gearbox+full+Assembly%2FEngine+Shroud+and+Tin+%3C1%3E&hide=Engine+and+Gearbox+full+Assembly%2FGenerator+Assembly+%3C1%3E&select=Engine+and+Gearbox+full+Assembly%2FEngine+plus+Flywheel+%3C1%3E%2FPiston+and+pneul+%3C2%3E%2Fpiston) by Christian Stark, live in the viewer from the mcad-step dataset. |

In more detail:

- **a STEP parser and writer** in pure TypeScript with no runtime dependencies: lossless, schema-aware, tolerant of real-world files, and fast (about 230 MB/s to index, 140 MB/s to decode);
- **a scene model**: the assembly tree with transforms and instancing, names, part numbers, units, colours and layers, as the file states them and as well as they can be recovered from imperfect files;
- **a B-rep model**: each part's exact geometry (curves, surfaces, topology) in one format-neutral buffer that every backend, exporter and kernel operation reads, built at import from STEP's Part 42 geometry;
- **our own area and volume oracle** (`cad-oracle`): exact lengths, areas, volumes and moments by integration over the exact curves and surfaces, never a mesh, each value with an a posteriori error and a status; point classification against closed shells and which side of its shell a face faces; and judging any tessellator's meshes (ours included, sharing none of its code) against the exact geometry;
- **our own B-rep healer** (`cad-heal`): a pass on each part's model that repairs what CAD systems tolerate (p-curves off their edges or missing, tolerances smaller than their gaps, stray poles, coincident edges, vertices standing for two points, loops open at a pole, shells facing into their material), each fix with its diagnostic and opt-out; unlike OCCT's and SMLib's healers it acts on the scene's own model, so every consumer, the exporters included, sees the same repairs, and it orients shells by exact signed volume and point classification rather than one ray, keeping the source's values beside its changes;
- **our own customizable tessellator** (`tess-kerne`, the default) with more capability than OCCT's or SMLib's: every edge meshed once and shared, so faces meet exactly; spacing guaranteed from the curves' and surfaces' derivative bounds rather than sampled; faces meshed by constrained Delaunay refinement against an anisotropic metric, with a minimum angle; meshing targets (rendering, manufacturing, analysis) whose limits it is held to; poles, folds and thin faces handled; and a verdict per face (meshed, kept with a defect, failed), so a fallback backend can replace just the faces it fails;
- **a worker pool for healing and tessellation** (`kerne-workers`, worker threads in Node and Web Workers in browsers), and in the future other kernel operations: parts run in parallel across cores with timeouts (by CPU time where there is one), memory limits that recycle a worker, and a mesh cache (`tess-cache`: in memory, on disk or in IndexedDB) keyed by the part and the request;
- **WebAssembly builds of OCCT and SMLib** behind the same per-part interface, as additional options for tessellation, and in the future other kernel operations: SMLib (NVIDIA's usd-brep, Apache-2.0; the default fallback, for the parts or faces tess-kerne fails) and our own build of OCCT 8.1 (optional, with its patches);
- **exporters** to glTF/GLB, 3MF and STEP (each part's exact geometry, from its B-rep model, with its meshes beside it as an option), and **importers** of STEP, glTF/GLB and 3MF: our own files with extras come back as the scene they were written from, other files as their own tree of parts and assemblies;
- **a command-line tool**, `kerne-cli`, with the subcommands `convert` (STEP to glTF, GLB, 3MF or STEP), `serve` (one CAD session served to kerne viewers as its clients) and `step2json` (STEP to JSON, lossless or semantic);
- **a full-featured visualizer** (`kerne-gui`) with interactive 3D and tree views: an orthographic camera with trackball controls, a view cube and axes, the assembly tree with hiding, revealing, picking and selection with details (exact areas and volumes beside the mesh's), appearance overrides, section planes with caps, healing and meshing settings, export to every format kerne writes, screenshots, links that reproduce a view, and recording and replay; on desktops, phones and tablets, as an offline-first progressive web app (nothing is uploaded).

Version 0.6.0, alpha (the packages on npm under `@ncotb` are at 0.6.0: see [Installing](#installing)), for Node 24.6 or later; a checkout runs the TypeScript sources directly (see [Building From Source](#building-from-source)). More input formats are in the [backlog](#backlog).

```sh
kerne-cli convert bracket.step -o bracket.glb # STEP to GLB: tess-kerne, SMLib for what it fails, 0.1 mm, all cores
kerne-cli convert assembly.stp -o assembly.3mf --3mf-assembly
kerne-cli step2json -m semantic --instances --pretty part.stp -o part.json
```

```ts
import fs from 'node:fs';
import { exportView, tessellateScene } from '@ncotb/cad-scene';
import { glb } from '@ncotb/gltf-export';
import { importStep } from '@ncotb/step-import';
import { OcctTessellator } from '@ncotb/kerne-occt';

const { scene } = await importStep(fs.readFileSync('bracket.step'));   // the assembly, parts, colours, ...
const occt = new OcctTessellator();
await occt.init();
const { diagnostics } = await tessellateScene(scene, occt);   // the medium profile: 0.1 mm, 15 degrees
occt.dispose();
const { bytes } = await glb(scene, exportView(scene));     // each part's finest level: here, ours
fs.writeFileSync('bracket.glb', bytes);
```

(`npm install @ncotb/step-import @ncotb/cad-scene @ncotb/kerne-occt @ncotb/gltf-export`; in a checkout the workspace resolves the names.)

Each package's README documents it; [`CHANGELOG.md`](CHANGELOG.md) lists the releases; [`docs/step_tutorial.md`](docs/step_tutorial.md) is a tutorial on STEP AP203/214/242 in practice.

## Building From Source

On macOS or Linux (the build scripts are bash; Windows is untested).

### What You Need First

None of these comes with the repository. `source env.sh` (below) checks every one of them and prints the commands to install or update what's missing, for macOS (Homebrew) or Linux (apt or dnf).

| Tool | Version | Needed for |
|---|---|---|
| Node.js | 24.6 or later | everything: the sources run as TypeScript through Node's type stripping (24.6 for `Worker.cpuUsage`, by which `kerne-workers` times a request) |
| npm | (with Node) | the workspace and the dev dependencies |
| git | 2.25+ | the fetch scripts |
| curl, unzip | any | the fetch scripts (the NIST corpus packages are zips) |
| CMake | 3.10+ | configuring the OCCT build |
| make | any | building OCCT |
| Emscripten (emsdk) | 6.0.12 exactly, fetched | compiling OCCT, SMLib, our wrappers and our own C++ to WebAssembly; it brings its own clang, so the OCCT build needs no other C++ compiler. Not installed on the system: `scripts/fetch-emsdk.sh` installs the pinned emsdk and Emscripten into `third_party/emsdk/` (about 1.7 GB), which `env.sh` and the build scripts use whatever `emcc` the shell has |
| a C/C++ toolchain for the host (Xcode command-line tools, or gcc) | any | `npm test`, which builds the C++ tests of `cad-geom`, `cad-oracle` and `tess-kerne` to run natively (under AddressSanitizer and UBSan), and SMLib's native build (`T=native`) |
| python3 with `venv` | 3.8+, optional | extracting the JT, QIF and IGES specifications' text; the `VBernstein` patch's tests |
| Typst | 0.15.1, fetched | `scripts/md2pdf.sh` (PDFs of the Markdown documents); not installed on the system: `scripts/fetch-typst.sh` fetches the official binary and the Typst packages it uses, pinned and checksummed, into `third_party/typst/` (`md2pdf.sh` does so itself on first use) |

The toolchains that make the WebAssembly modules are pinned exactly, so every host builds the same bytes from the same sources (each module's build: `packages/kerne-occt/README.md`, `packages/kerne-smlib/README.md`).

### Steps

```sh
git clone https://github.com/ncotb/kerne.git
cd kerne
source env.sh                        # checks the tools; sets up Emscripten's environment in this shell,
                                     # and puts node_modules/.bin (kerne-cli) on PATH
npm install                          # dev dependencies (TypeScript, three, the validators) and the workspace links
third_party/pull.sh                  # OCCT, stepcode, SMLib, Eigen and reference documents, at pinned versions
scripts/fetch-emsdk.sh               # the pinned Emscripten into third_party/emsdk/ (~1.7 GB)
packages/kerne-occt/build-occt.sh     # OCCT's static libraries for WebAssembly (~6-12 minutes, ~850 MB)
packages/kerne-occt/build.sh          # our OCCT wrapper, linked: packages/kerne-occt/dist/kerne_occt.{mjs,wasm}
packages/kerne-occt/build-probe.sh    # (for step_roundtrip.ts, native_route.ts) OCCT's points by id: dist/occt_probe.*
packages/kerne-smlib/build-smlib.sh   # SMLib's static library for WebAssembly (~1.5 minutes; T=native for the host)
packages/kerne-smlib/build.sh         # the SMLib backend, linked: packages/kerne-smlib/dist/kerne_smlib.{mjs,wasm}
packages/cad-geom/build.sh module    # the interrogation core: packages/cad-geom/dist/cad_geom.{mjs,wasm} (test: C++ tests)
packages/tess-kerne/build.sh module  # our tessellator, the default backend: packages/tess-kerne/dist/tess_kerne.{mjs,wasm}
packages/cad-oracle/build.sh module  # exact measures: packages/cad-oracle/dist/cad_oracle.{mjs,wasm} (test: C++ tests)
npm test                             # the C++ test binaries built (if changed), then the package tests
npm run typecheck
```

Every build script does nothing when what it builds is current, its inputs' contents unchanged since it was built (`scripts/check-dist.ts` keeps the records; `FORCE=1` rebuilds), so running them all again after a pull rebuilds only what the pull changed.

Then the tool runs as a command: `kerne-cli convert model.step -o model.glb`. `npm install` links it into `node_modules/.bin`, which `env.sh` puts on your `PATH` (at its end, so the dev dependencies' tools there, such as `tsc`, don't shadow ones you have installed). Without `env.sh`, run it as `npx kerne-cli ...` from inside the repository, or as `node packages/kerne-cli/bin/kerne-cli.ts ...`. The parser, importer, scene and exporters need none of the native builds; only tessellation does (one backend is enough: `kerne-cli convert -b occt --fallback none` with OCCT alone, without tess-kerne and SMLib, the defaults otherwise); healing and the exact measures need `cad-geom`'s and `cad-oracle`'s modules.

To run the [corpus checks](docs/testing.md#corpus-checks) (scripts that run the code over 517 real-world STEP files, against OCCT and the output formats' own validators), also fetch the [test corpus](docs/testing.md#the-test-corpus) (about 1.5 GB):

```sh
test_corpus/third_party/pull.sh
```

Then run any check, for example `node corpus_checks/writer_corpus.ts`; [`corpus_checks/README.md`](corpus_checks/README.md) describes each one.

**The documents** are GitHub-flavoured Markdown, readable as they are on GitHub and in browser Markdown viewers (such as [markdown-viewer](https://github.com/simov/markdown-viewer), with its MathJax option on). `scripts/md2pdf.sh README.md` (or any other document) makes a PDF with Typst, with no other tools: no pandoc, LaTeX or browser; it fetches Typst, pinned, the first time (`scripts/fetch-typst.sh`). PDFs aren't committed: `npm run docs-pdf` (`scripts/docs-pdf.ts`) makes every document's, in a tree like the repository's under `workdir/docs-pdf/`, their links to each other and to the API reference going to each other's PDFs and pages; the viewer's deploy publishes them beside it (`pdf/`, with the libraries' API reference, `npm run api-docs`, at `api/`, and the C and C++ headers' at `api/c/`), and its dev server serves the local copies at `/pdf/` and `/api/`. Diagrams are SVG images made from Mermaid source kept in the Markdown beside them (`scripts/diagrams.ts`, which says how they're written; `npm run diagrams` renders what's changed, `npm run diagrams -- --watch` as you edit, and the pre-commit hook before each commit), so every viewer shows the same drawing; math is LaTeX (`$...$`, `$$...$$`); how a document is written for the PDF is in `scripts/md2pdf.typ`.

Details: [`third_party/README.md`](third_party/README.md) (the pinned dependencies), [`test_corpus/README.md`](test_corpus/README.md), [`corpus_checks/README.md`](corpus_checks/README.md).

**The OCCT build** (`build-occt.sh`: the toolkits it builds, its flags, our patches to OCCT in `occt_patches/`): [`packages/kerne-occt/README.md`](packages/kerne-occt/README.md#how-it-works).

## Installing

The packages are on npm under the `@ncotb` scope (`@ncotb/step-import`, `@ncotb/cad-scene`, `@ncotb/kerne-cli`, ...). **They are alpha**: no stable API, no compatibility between versions, not yet meant for others to depend on. ES modules only, Node 24.6 or later:

```sh
npm install @ncotb/kerne-cli     # the kerne-cli command
npm install @ncotb/kerne-gui-build   # with it, the viewer kerne-cli serve serves (optional)
npx kerne-cli convert model.step -o model.glb
```

Each package holds its TypeScript sources (`src/`), the JavaScript and declarations compiled from them (`lib/`, with maps back to the sources) and its WebAssembly modules (`dist/`); tess-kerne, cad-geom and cad-oracle also hold their Node-API bindings there, one per platform (`<name>-<platform>-<arch>.node`: macOS arm64 and x64, Linux arm64 and x64 on glibc), and in Node load this host's by its name, else the WebAssembly module (Windows, musl's Linux, browsers). Every platform's binary ships inside each package, with no per-platform packages and nothing built at install: the alternative, optional per-platform packages chosen by `os` and `cpu` (each install downloading only its own binary), means a package per platform and module to publish and keep in step, and npm's optional-dependency quirks. A browser app bundles them with Vite and [`@ncotb/vite`](packages/vite/README.md), which kerne-gui uses too: it stubs `node:fs` and `node:path`, makes workers modules, keeps kerne's packages out of the dev server's pre-bundling (which breaks how they find their workers and modules), precaches the modules for offline use and writes a build's `licenses.md`. A repository working on kerne alongside its own links a local checkout (`npm link`, or a `file:` dependency): the repository's own `package.json` files point at the sources, so the linked packages run from them with no build.

**Publishing** (rare, apart from the viewer's deployment): `npm run publish-npm` from any machine with the full checkout, the modules built and the corpus, logged in to npm as an `@ncotb` publisher (`npm login`), giving npm's 2FA as it asks. It refuses unless the tree is clean and HEAD is the release's pushed tag (`V<version>`); stages every package (`scripts/npm-stage.ts`: `.npm/packages/`; each binding in `dist/` staged only where its record, `<file>.inputs`, is the tree's inputs hash, so another platform's, built on its own host by `build.sh native` and copied into `dist/` with its record, is checked as this host's is; a stale, unrecorded or unknown binding, or one of another platform, refuses staging), runs the release check (`npm run npm-check`, `scripts/npm-check.ts`: the packages packed and installed into a scratch project, every export imported in Node, every binding there for darwin-arm64 (`REQUIRED_PLATFORMS`; another platform's missing only warned of, its installs loading the WebAssembly module, slower) and this host's loaded by default, a consumer's TypeScript typechecked against the declarations, the installed `kerne-cli convert` and `kerne-cli step2json` run, and a page built with Vite and `@ncotb/vite` meshing a STEP file in a worker pool in headless Chrome), then publishes in dependency order, skipping versions already on npm. npm can't rename a package, and a published one can't in practice be taken back, so a package renamed, merged into another or removed is listed in `scripts/npm-retired.json` with a message saying where it went (`{"@ncotb/old": "renamed @ncotb/new"}`), in the commit that takes it out of the workspace: after publishing, each listed package on npm is deprecated with its message (still installable, every install warned), once. A package of the scope on npm that's neither in the workspace nor listed stops the run before anything is published. `-- --dry-run` does it all with `npm publish --dry-run`, saying what it would deprecate.

## Command-Line Tools

`kerne-cli` takes a subcommand: `kerne-cli convert` converts STEP, glTF/GLB, 3MF, STL or OBJ to glTF/GLB, 3MF, STL, OBJ or STEP, meshing a STEP file's B-reps with a backend in a pool of workers through a mesh cache (the other formats' meshes pass through); `kerne-cli serve` serves one CAD session to any number of kerne viewers as its clients, the server holding the scene and doing the work; `kerne-cli step2json` writes a STEP file as JSON, lossless (raw) or semantic (products, placements, units, styles); `kerne-cli pack` and `kerne-cli unpack` turn kerne's own file's pair into one packed file and back; `kerne-cli --help` lists them, and `kerne-cli <subcommand> --help` gives each one's options. [`packages/kerne-cli`](packages/kerne-cli/README.md) documents every option, what each format holds, and the command as functions.

```sh
npx kerne-cli convert model.step -o model.glb   # in a checkout, or with @ncotb/kerne-cli installed
npx kerne-cli step2json -m semantic model.step -o model.sem.json
```

## Viewer

`kerne-gui` (`packages/kerne-gui`) is kerne's interactive three.js viewer for debugging, prototyping and inspecting models: a single-page web app, usable offline once loaded, live at <https://ncotb.github.io/kerne/>. It opens STEP, glTF, GLB and 3MF through kerne's own packages, meshing STEP in Web Workers part by part, with an assembly tree, picking and details, section planes, appearance overrides (hiding, revealing, transparency), depth-peeled transparency (transparent parts blended in true depth order, not sorted per object, so overlapping ones don't pop in and out as the view turns), ambient occlusion, a rendering benchmark, export to every format kerne writes, and an automation interface for scripts.

```sh
npm run viewer -- start              # a dev server in the background (http://localhost:5180/); or npx kerne-gui start
npm run viewer -- open part.glb      # starts it if needed, then opens the file in the default browser
```

Running, the keyboard shortcuts, driving it from links and scripts, recording and replaying, building and deploying, phones and https: [`packages/kerne-gui/README.md`](packages/kerne-gui/README.md).

## Architecture

### Package Dependencies

An npm workspace of 33 packages, in seven groups and five on their own (two of those, `kerne-optree` and `kerne-file`, drawn as one box). Arrows point from a group to the groups it uses; the two diagrams after it open the larger groups, package by package.

![The packages in seven groups](docs/diagrams/packages.svg)

**The formats and STEP reading.** Every importer makes a scene and every exporter writes one; STEP's read and write the parts' B-rep models too, and `step-import` heals them at the end of an import.

![The formats and STEP reading](docs/diagrams/formats-and-step-reading.svg)

**Tessellation and geometry.** The applications mesh through a cache and a worker pool, whose workers load the backends' modules and cad-oracle's (kerne-workers itself depends on tess-kerne alone); dashed arrows are C++ compiled into a module (cad-geom's library in tess-kerne's and cad-oracle's). Not drawn (the diagram's layout can't take another arrow): cad-scene depends on cad-oracle too, for its kinds of why a measure or an orientation is unknown and their words, never its module.

![Tessellation and geometry](docs/diagrams/tessellation-and-geometry.svg)

- **`step-parser`:** Layers 1 to 3 of STEP reading, the Part 21 writer and raw JSON. **`step-schemas`:** the EXPRESS dictionaries, generated from stepcode's EXPRESS schemas. **`lexical-json`:** JSON that keeps integers and reals apart.
- **`cad-brep`:** a part's B-rep (curves, surfaces, topology) as one typed buffer, with its builder, views, validation, geometry and JSON, and a C header for backends and kernels ([its README](packages/cad-brep/README.md)); `step-import` builds it. **`step-export`:** a part's B-rep model written as STEP, what OCCT is to mesh from the model.
- **`cad-scene`:** the scene model, the tessellator interface, `tessellateScene`, `exportView`, the mesh helpers, and `sceneFromTree`, the core of the importer of glTF (and of 3MF files with our extras). **`gltf-import`:** glTF and GLB to a scene. **`3mf-import`:** 3MF to a scene. **`stl-import`:** STL, binary or ASCII, to a scene. **`obj-import`:** Wavefront OBJ, with its MTL materials, to a scene. **`importers`:** every importer behind one format table, for the applications: a file's format by its extension, the files it names beside it, its scene.
- **`kerne-cli`:** the command, with `convert`, `serve`, `step2json`, `pack` and `unpack` (see [Command-Line Tools](#command-line-tools)). **`kerne-gui`:** the interactive viewer (see [Viewer](#viewer)), on the importers, the tessellation packages and three.js. **`kerne-gui-build`:** the viewer's build as a package, which `kerne-cli serve` serves where it's installed. **`vite`** (`@ncotb/vite`): the Vite preset browser apps build with. **`kerne-optree`:** the operation tree a scene is made by: its text, its rules of order, its edits, and the executor that runs it into a scene. **`kerne-file`:** kerne's own file, the container of an operation tree's text and the blobs it is run with. **`kerne-session`:** what several views of one model share (its operation tree, overrides, selection and settings), changed by commands, told as numbered events, with undo and redo; the viewer holds one for itself. **`kerne-pipeline`:** what the viewer's model worker does (a model imported, healed and meshed, meshed again, its edges found, exported) for any host, the viewer's or a server's, and a session's pipeline over it, an operation tree's imports made into fragments, and kerne's own file saved and loaded. **`cad-kinematics`:** rigid motions (the exponential and logarithm maps of SO(3) and SE(3), screw interpolation), which the viewer's camera moves along.
- **The tessellation packages:** `kerne-workers` runs any backend in a pool of workers with a time limit, `tess-cache` keeps a backend's results (memory, a directory or IndexedDB), and cad-scene's `FallbackTessellator` combines two backends.
- **The backends:** `tess-kerne` is our own tessellator, in C++ as WebAssembly; `kerne-occt` is our build of OCCT 8.1 (`third_party/OCCT`) as WebAssembly; `kerne-smlib` is our C++ wrapper over SMLib (NVIDIA's usd-brep, `third_party/usd-brep`), likewise, building each part's model into SMLib's B-rep.
- **`cad-geom`, `cad-oracle`, `cad-heal`:** shape interrogation in C++ (compiled into `tess-kerne`'s and `cad-oracle`'s modules too, and a module of its own), exact measures, and healing of B-rep models, which `step-import` runs at the end of an import.

- **No runtime dependencies** outside kerne in any package but these: `gltf-export` and `gltf-import` use glTF-Transform (MIT) and the Draco (Apache-2.0) and meshoptimizer (MIT) codecs, and `3mf-export` and `3mf-import` fflate (MIT), and `kerne-gui` three.js, Vite and their plugins.
- **The EXPRESS dictionaries** are generated by `step-schemas`' own EXPRESS parser from the AP203, AP214 and AP242 schemas in stepcode (`third_party/stepcode`, fetched by `third_party/pull.sh`), and committed as JSON (`packages/step-schemas/dict/`). Generating them is a development step (`npm run gen -w @ncotb/step-schemas`, needed only to change them); stepcode is needed neither to build nor to run. The dictionaries themselves are needed at run time, and ship in the `step-schemas` package: Layer 2 (`openModel`) loads the one a file's `FILE_SCHEMA` names, plus AP242 as the fallback for unknown entities, by dynamic JSON imports, so only those are fetched (in a browser, a bundler makes them separate chunks). Everything that binds names needs them: the semantic layer, the importer, `kerne-cli step2json -m semantic` and `kerne-cli convert`; Layer 1 (scanning, decoding, the writer, raw JSON) doesn't.
- **`cad-scene` is the hub:** the scene model, the tessellator interface, the tessellation driver and the export view. Importers produce scenes, backends implement its interface, exporters consume scenes; none of them knows the others.
- **Licenses:** everything is AGPL-3.0-only (versions and commits prior to 0.2.0 were Apache-2.0 except where noted) except `kerne-occt`, which keeps OCCT's LGPL-2.1 (with the Open CASCADE exception) isolated in one package (`kerne-smlib` includes Apache-2.0 code, SMLib, which AGPL allows), and the demo models, the [mcad-step dataset](https://huggingface.co/datasets/ncotb/mcad-step) on Hugging Face, each under its own license (named in its file's header and the dataset's `ATTRIBUTION.md`).

### The Data Model: Scenes and B-rep Models

What kerne loads a file into, and what everything else works on, is two data structures in memory, independent of any file format and any kernel:

- **The scene** (`cad-scene`): the assembly tree (components defined once and placed by occurrences with rigid transforms), its parts (each one shape: exact geometry, meshes (read from the file, or made for a target: rendering, manufacturing, analysis, export), or both), materials, layers, per-instance overrides, bounds and file metadata, all in millimetres. Importers produce it, exporters consume it, and `tessellateScene` drives a kernel backend over its parts. [`packages/cad-scene/README.md`](packages/cad-scene/README.md#the-scene-model).
- **The B-rep model** (`cad-brep`): each part's exact geometry, its curves, surfaces and topology parsed at import into one typed buffer, by ISO 10303-42's parameterizations in a canonical form, with each entity's source id; what every kernel backend (tess-kerne, OCCT, SMLib), healing, the exact measures and the STEP writer read, through TypeScript views or a C header. [`packages/cad-brep/README.md`](packages/cad-brep/README.md).

The two meet in a part's `brep`, and in the ids: faces' and edges' ids in the B-rep model are what meshes, colours, measures, picking and diagnostics name them by. Kernels connect through cad-scene's `Tessellator` interface, one request per part carrying its model's bytes; tessellation is the one kernel operation today.

How each format is read into the scene, how its parts are tessellated (the stack of fallback, cache, worker pool and backend, and the meshes' repairs and judging) and how scenes are written: [`packages/cad-scene/README.md`](packages/cad-scene/README.md#files-importing-and-exporting).

## Packages

All packages are ES modules with TypeScript types. Matrices are column-major `Float64Array`s (as three.js and glTF). Each is summarized here with links to its README, which documents its API, and its dev notes where it has them, and its direct dependencies (those its tests alone use left out). Each package's README says why it has each dependency.

### `step-parser`

The STEP (Part 21) parser in three layers, each usable alone: Layer 1 the file as Part 21 (an index of every instance, instances decoded on demand, the writer, raw JSON, subsets), Layer 2 the file against its schema, Layer 3 what the file means (products, assemblies and placements, units, styles, validation properties). [README](packages/step-parser/README.md), [dev notes](packages/step-parser/docs/dev-notes.md). Depends on [`lexical-json`](#lexical-json) and [`step-schemas`](#step-schemas).

### `step-schemas`

The EXPRESS dictionaries for AP203, AP214 and AP242, generated from stepcode's schemas: entities' attributes in Part 21 order, types, selects and enumerations. [README](packages/step-schemas/README.md), [dev notes](packages/step-schemas/docs/dev-notes.md). No dependencies (stepcode is needed only to generate the dictionaries again).

### `lexical-json`

JSON that keeps integers and reals apart by how they are written, as Part 21 does (`5` and `5.0` differ): step-parser's raw JSON, and format-agnostic. [README](packages/lexical-json/README.md). No dependencies.

### `cad-brep`

One part's B-rep as one `ArrayBuffer` (curves, surfaces and topology as typed-array tables), its builder, views, validation, geometry and JSON, the analysis buffer beside it, and C headers for native readers. [README](packages/cad-brep/README.md), [dev notes](packages/cad-brep/docs/dev-notes.md). No dependencies.

### `cad-geom`

Shape interrogation on B-rep models in C++ compiled to WebAssembly: curves and surfaces evaluated, bounded, inverted and measured, p-curves projected, and the face queries (classification, nesting, creases) the mesher and the oracle share. [README](packages/cad-geom/README.md), [dev notes](packages/cad-geom/docs/dev-notes.md). Depends on [`cad-brep`](#cad-brep) (its C headers too, at build time); compiled in: [Eigen](https://gitlab.com/libeigen/eigen)'s headers.

### `cad-oracle`

Exact measures of B-rep models (edge lengths, areas, moments, fluxes, point classification against shells) by integration over the exact geometry. [README](packages/cad-oracle/README.md), [dev notes](packages/cad-oracle/docs/dev-notes.md). Depends on [`cad-brep`](#cad-brep) (its C headers too, at build time); compiled in: [`cad-geom`](#cad-geom)'s library and [Eigen](https://gitlab.com/libeigen/eigen)'s headers.

### `cad-kinematics`

Rigid motions: the exponential and logarithm maps of SO(3) and SE(3), and screw interpolation between poses, which the viewer's camera moves along. [README](packages/cad-kinematics/README.md). No dependencies.

### `cad-heal`

Healing of B-rep models before anything else sees them. [README](packages/cad-heal/README.md), [dev notes](packages/cad-heal/docs/dev-notes.md). Depends on [`cad-brep`](#cad-brep), [`cad-geom`](#cad-geom), [`cad-oracle`](#cad-oracle) and [`cad-scene`](#cad-scene).

### `cad-scene`

The scene model every importer produces and every exporter consumes, the `Tessellator` interface backends implement, `tessellateScene` to drive one over a scene (the meshing profiles, the repairs, faces that fail to mesh), and `exportView` for exporters. [README](packages/cad-scene/README.md), [dev notes](packages/cad-scene/docs/dev-notes.md). Depends on [`cad-brep`](#cad-brep) and [`cad-oracle`](#cad-oracle).

### `step-import`

STEP to a scene (`importStep`): components, occurrences, parts with their B-rep models, AP242 tessellated geometry, materials, layers, names, optionally healed. [README](packages/step-import/README.md), with what it does with files, [dev notes](packages/step-import/docs/dev-notes.md). Depends on [`step-parser`](#step-parser), [`cad-brep`](#cad-brep), [`cad-scene`](#cad-scene), [`cad-heal`](#cad-heal) and [`cad-geom`](#cad-geom) (its types only).

### `step-export`

A part's B-rep model as STEP (`stepPart`), and a whole scene as a STEP file (`exportStep`): what `step-import` reads, written back. [README](packages/step-export/README.md), [dev notes](packages/step-export/docs/dev-notes.md). Depends on [`step-parser`](#step-parser), [`cad-brep`](#cad-brep) and [`cad-scene`](#cad-scene).

### `gltf-import`

glTF 2.0 (GLB, or `.gltf` with its buffers) to a scene, through glTF-Transform, Draco and meshopt decoded: our files with extras back as they were written, others as their own tree. [README](packages/gltf-import/README.md). Depends on [`cad-scene`](#cad-scene), [`@gltf-transform/core`](https://www.npmjs.com/package/@gltf-transform/core), [`@gltf-transform/extensions`](https://www.npmjs.com/package/@gltf-transform/extensions), [`draco3dgltf`](https://www.npmjs.com/package/draco3dgltf) and [`meshoptimizer`](https://www.npmjs.com/package/meshoptimizer).

### `3mf-import`

3MF (core, the Materials extension's colours, the Production extension's model parts) to a scene, by our own streaming zip and XML readers: our files with extras back as they were written, others as their build's items and components. [README](packages/3mf-import/README.md). Depends on [`cad-scene`](#cad-scene) and [`fflate`](https://www.npmjs.com/package/fflate).

### `obj-import`

Wavefront OBJ, with its MTL materials, to a scene: a root assembly of the file's objects, each a part, each group and material a face, polygons triangulated (fanned where convex, else ear-clipped), lines and points as curves and points, normals by a crease angle (cad-scene's `buildMesh`), read from the bytes in one pass; metres and Y up by default (turned to the scene's Z up), since OBJ states neither, other units and axes as options. [README](packages/obj-import/README.md). Depends on [`cad-scene`](#cad-scene).

### `stl-import`

STL, binary or ASCII, to a scene: one part, its facets welded, a face per ASCII `solid`, normals by a crease angle (cad-scene's `buildMesh`), read from the bytes in one pass; units and the up axis as options, since STL states neither. [README](packages/stl-import/README.md). Depends on [`cad-scene`](#cad-scene).

### `tess-kerne`

Our own tessellator, a `Tessellator` in C++ as WebAssembly on `cad-geom`'s interrogation: kerne's default backend. [README](packages/tess-kerne/README.md), [dev notes](packages/tess-kerne/docs/dev-notes.md). Depends on [`cad-scene`](#cad-scene) and [`cad-brep`](#cad-brep) (its C headers too, at build time); compiled in: [`cad-geom`](#cad-geom)'s library and [Eigen](https://gitlab.com/libeigen/eigen)'s headers.

### `kerne-occt`

A `Tessellator` on OCCT 8.1 (LGPL-2.1, our build and patches): give it one part's model, get back its triangles with the face each came from, edges, wireframe curves and points, and measures. Its native route builds OCCT's shapes from the model; its STEP route reads our written STEP, as its oracle. [README](packages/kerne-occt/README.md), [dev notes](packages/kerne-occt/docs/dev-notes.md). Depends on [`cad-scene`](#cad-scene); compiled in: [OCCT](https://github.com/Open-Cascade-SAS/OCCT), and [`cad-brep`](#cad-brep)'s C header at build time.

### `kerne-smlib`

A `Tessellator` on SMLib (NVIDIA's usd-brep, Apache-2.0), as `kerne-occt` is on OCCT: exact face areas, healed faces meshed again alone, faces meshed apart joined exactly; kerne's default fallback. [README](packages/kerne-smlib/README.md), [dev notes](packages/kerne-smlib/docs/dev-notes.md). Depends on [`cad-scene`](#cad-scene); compiled in: SMLib from [usd-brep](https://github.com/NVIDIA-Omniverse/usd-brep), and [`cad-brep`](#cad-brep)'s C header at build time.

### `kerne-workers`

Any backend in a pool of workers (`worker_threads` in Node, module Web Workers in browsers): a timeout per request on wall or CPU time, workers replaced after a trap or above a memory limit, results' buffers transferred; the same workers run jobs (cad-heal's healing, cad-scene's tidying); `KernePool` the pool, `PooledTessellator` the `Tessellator` over it. [README](packages/kerne-workers/README.md), [dev notes](packages/kerne-workers/docs/dev-notes.md). Depends on [`cad-scene`](#cad-scene), [`cad-brep`](#cad-brep), [`cad-oracle`](#cad-oracle) and [`tess-kerne`](#tess-kerne).

### `tess-cache`

A `Tessellator` in front of another that keeps its results, keyed by a SHA-256 of the backend's version (with its module's hash), the request and the model: in memory, a directory (Node) or IndexedDB (browsers), compressed, evicted by GreedyDual-Size-Frequency, failures cached but not timeouts. [README](packages/tess-cache/README.md), [dev notes](packages/tess-cache/docs/dev-notes.md). Depends on [`cad-scene`](#cad-scene).

### `gltf-export`

The scene and its export view as glTF/GLB, in chunks, deterministically: Draco or meshopt compression, GPU instancing. [README](packages/gltf-export/README.md), [dev notes](packages/gltf-export/docs/dev-notes.md). Depends on [`cad-scene`](#cad-scene), [`@gltf-transform/core`](https://www.npmjs.com/package/@gltf-transform/core), [`@gltf-transform/extensions`](https://www.npmjs.com/package/@gltf-transform/extensions), [`draco3dgltf`](https://www.npmjs.com/package/draco3dgltf) and [`meshoptimizer`](https://www.npmjs.com/package/meshoptimizer).

### `3mf-export`

The scene and its export view as 3MF, in chunks, deterministically: an item per placed part or the assembly as components. [README](packages/3mf-export/README.md), [dev notes](packages/3mf-export/docs/dev-notes.md). Depends on [`cad-scene`](#cad-scene) and [`fflate`](https://www.npmjs.com/package/fflate).

### `obj-export`

The scene's export view as Wavefront OBJ and its MTL, in chunks, deterministically: an object per placed part named by its placed name, a group per face and `usemtl` per material, positions in world coordinates (OBJ can't instance) with the mesh's normals, edges and curves as lines and points as points where the view keeps them, each number its shortest float32 text; metres and Y up by default, as obj-import reads it. [README](packages/obj-export/README.md). Depends on [`cad-scene`](#cad-scene).

### `stl-export`

The scene's export view as STL, binary or ASCII, in chunks, deterministically: every placed part's triangles in world coordinates, a facet normal each, in the export unit (default millimetres). [README](packages/stl-export/README.md). Depends on [`cad-scene`](#cad-scene).

### `importers`

Every importer behind one format table, for the hosts that open any model file (kerne-cli, the viewer): `INPUT_FORMATS` (each format's extensions, whether its parts are B-reps, whether a file names others beside it), `formatOf` a file name's format, `resourcesNamed` the files a .gltf (its buffers) or an OBJ (its MTL files) names, and `importModel` its scene by its format's importer. [README](packages/importers/README.md). Depends on [`step-import`](#step-import), [`gltf-import`](#gltf-import), [`3mf-import`](#3mf-import), [`stl-import`](#stl-import), [`obj-import`](#obj-import) and [`cad-scene`](#cad-scene).

### `kerne-optree`

The operation tree: the ordered, grouped operations a scene is made by, with a rollback bar and suppression; its line-oriented ASCII text, read without knowing any operation type and written in one canonical form; which operation needs which, from the names in their lines; and its edits (insert, move, remove, group, copy), each making another tree or saying why not; and the executor, which runs a tree into a scene over cad-scene's editor, keeping checkpoints so a change replays little. [README](packages/kerne-optree/README.md). Depends on [`cad-scene`](#cad-scene).

### `kerne-file`

kerne's own file: a zip archive of an operation tree's text (stored as it is) and blobs named by kind and key, as one packed file or as the text with its binary beside it; packed and unpacked without inflating anything, the same content the same bytes, zip64 where sizes need it. [README](packages/kerne-file/README.md). Depends on fflate.

### `kerne-session`

What several views of one model share, without I/O: the operation tree and its edits, the overrides, the selection, the meshing settings and edge detection's values, changed by commands that are checked, applied and told as numbered events, with undo and redo, and a short list of events that brings a joining view up to date. The viewer holds one for itself. [README](packages/kerne-session/README.md). Depends on [`kerne-optree`](#kerne-optree).

### `kerne-pipeline`

A model's work for any host: imported, healed and meshed as a stream of events, meshed again under other settings, its mesh edges found and exported, with the meshing settings and their readers and the pools and cache taken from the host (the viewer's model worker, a server); and `createPipeline`, a session's pipeline (kerne-session's `Pipeline`) over it, saying its events with what grows with a part put in a blob store by hash (`encodeBlob`, `encodeMesh`). [README](packages/kerne-pipeline/README.md). Depends on [`cad-scene`](#cad-scene), [`cad-brep`](#cad-brep), [`cad-heal`](#cad-heal), [`importers`](#importers), [`step-export`](#step-export), [`gltf-export`](#gltf-export), [`3mf-export`](#3mf-export), [`stl-export`](#stl-export), [`obj-export`](#obj-export), [`kerne-optree`](#kerne-optree), [`kerne-file`](#kerne-file), [`kerne-session`](#kerne-session), [`kerne-workers`](#kerne-workers), [`tess-cache`](#tess-cache) and [`tess-kerne`](#tess-kerne).

### `kerne-cli`

The command and its subcommands (see [Command-Line Tools](#command-line-tools)), also as functions (`kerneCli(argv, io)`, `convert(argv, io)`, `serve(argv, io, opts)`, `step2json(argv, io)`, `pack(argv, io)`, `unpack(argv, io)`). [README](packages/kerne-cli/README.md). Depends on [`step-parser`](#step-parser), [`step-import`](#step-import), [`step-export`](#step-export), [`cad-scene`](#cad-scene), [`cad-heal`](#cad-heal), [`tess-kerne`](#tess-kerne), [`kerne-occt`](#kerne-occt), [`kerne-smlib`](#kerne-smlib), [`kerne-workers`](#kerne-workers), [`tess-cache`](#tess-cache), [`importers`](#importers), [`gltf-export`](#gltf-export), [`3mf-export`](#3mf-export), [`stl-export`](#stl-export), [`obj-export`](#obj-export), [`kerne-file`](#kerne-file) and [`kerne-session`](#kerne-session); `serve` on `ws` and `node-forge` (pinned), and on [`kerne-gui-build`](#kerne-gui-build) for the viewer it serves, an optional peer.

### `kerne-gui`

The viewer, kerne's GUI (see [Viewer](#viewer)): a single-page progressive web app on three.js. [README](packages/kerne-gui/README.md), [dev notes](packages/kerne-gui/docs/dev-notes.md). Depends on [`step-import`](#step-import), [`step-export`](#step-export), [`gltf-import`](#gltf-import), [`3mf-import`](#3mf-import), [`gltf-export`](#gltf-export), [`3mf-export`](#3mf-export), [`cad-brep`](#cad-brep), [`cad-scene`](#cad-scene), [`cad-heal`](#cad-heal), [`cad-kinematics`](#cad-kinematics), [`kerne-session`](#kerne-session), [`kerne-pipeline`](#kerne-pipeline), [`tess-kerne`](#tess-kerne), [`kerne-occt`](#kerne-occt), [`kerne-smlib`](#kerne-smlib), [`kerne-workers`](#kerne-workers), [`tess-cache`](#tess-cache), [`@ncotb/vite`](#vite), [`three`](https://www.npmjs.com/package/three), [`n8ao`](https://www.npmjs.com/package/n8ao), [`postprocessing`](https://www.npmjs.com/package/postprocessing), [`@headless-tree/core`](https://www.npmjs.com/package/@headless-tree/core), [`modern-screenshot`](https://www.npmjs.com/package/modern-screenshot), [`draco3dgltf`](https://www.npmjs.com/package/draco3dgltf), [`vite`](https://www.npmjs.com/package/vite), [`vite-plugin-pwa`](https://www.npmjs.com/package/vite-plugin-pwa) and [`@vitejs/plugin-basic-ssl`](https://www.npmjs.com/package/@vitejs/plugin-basic-ssl).

### `kerne-gui-build`

The viewer's build as a package (`@ncotb/kerne-gui-build`), for `kerne-cli serve` installed from npm to serve: installed beside `kerne-cli`, by choice, it's found with no option. The repository holds no build in it: staging for npm builds the viewer into it. [README](packages/kerne-gui-build/README.md). No dependencies.

### `vite`

`@ncotb/vite`: the Vite preset a browser app bundles kerne's packages with (see [Installing](#installing)). [README](packages/vite/README.md). Depends on [`vite`](https://www.npmjs.com/package/vite), as a peer dependency.

## Testing

The package tests (`npm test`, `npm run typecheck`), the browser checks, and the corpus checks that run the code over 517 real-world STEP files against OCCT and each output format's own reader or validator: [`docs/testing.md`](docs/testing.md), with the test corpus.

## Backlog

Known work not yet scheduled: each package's in its `docs/dev-notes.md` ("Backlog"), the rest (new formats, work across packages, the viewer, the tests, open questions) in [`docs/backlog.md`](docs/backlog.md). Other CAD systems, kernels, libraries and datasets, with their licenses and what kerne does with them: [`docs/related.md`](docs/related.md).

## Contributing

Pull requests are welcome; see [`CONTRIBUTING.md`](CONTRIBUTING.md). Their authors sign the [Contributor License Agreement](CLA.md) once, by a comment on their first pull request, which a GitHub Action (`.github/workflows/cla.yml`) asks for and records.

## License

The GNU Affero General Public License, version 3 only (AGPL-3.0-only, [`LICENSE.txt`](LICENSE.txt), since 0.2.0: versions and commits prior to 0.2.0 were Apache-2.0 except where noted, and remain available under it), except `packages/kerne-occt`, which is LGPL-2.1 with the Open CASCADE exception, as OCCT is ([`packages/kerne-occt/LICENSE.txt`](packages/kerne-occt/LICENSE.txt)), and the demo models, which aren't in the repository: they're the [mcad-step dataset](https://huggingface.co/datasets/ncotb/mcad-step) on Hugging Face, each under its own license, named in its file's header and the dataset's `ATTRIBUTION.md` (Marsette Vona's own under CC BY-SA 4.0). The other code we build against keeps its own license: OCCT LGPL-2.1, stepcode BSD-3-Clause, SMLib (usd-brep) Apache-2.0, glTF-Transform and fflate MIT. The code here is written independently, using OCCT as a reference and test oracle only, not translated from it.
