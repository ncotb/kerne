# Related Systems

Other CAD systems, kernels, libraries, tools and datasets related to kerne: ones it uses, ones it was checked against or evaluated, and ones worth knowing about. Each entry says what the thing is, its license and its cost where it has one. Prices are public list prices in December 2026 (US dollars unless noted) and change often; "unconfirmed" marks those read only from third parties. Where kerne uses or evaluated something, the entry says so; the details are in the notes it points to.

<!--typst-begin-exclude-->
Contents:

* [CAD Systems](#cad-systems)
  * [Open Source](#open-source)
  * [Commercial](#commercial)
* [Code-CAD](#code-cad)
* [Kernels](#kernels)
* [Libraries](#libraries)
  * [Used by kerne](#used-by-kerne)
  * [STEP and Other Formats](#step-and-other-formats)
  * [Geometry, Constraints and Differentiation](#geometry-constraints-and-differentiation)
  * [Meshing and Triangulation](#meshing-and-triangulation)
  * [Numerics and Spatial Indexes](#numerics-and-spatial-indexes)
  * [Viewers](#viewers)
* [Tools](#tools)
* [Standards, Specifications and File Formats](#standards-specifications-and-file-formats)
  * [STEP (ISO 10303)](#step-iso-10303)
  * [Implementer Guidance](#implementer-guidance)
  * [Other CAD Exchange Formats](#other-cad-exchange-formats)
  * [Mesh and Web Formats](#mesh-and-web-formats)
  * [Native and Kernel Formats](#native-and-kernel-formats)
  * [Codecs](#codecs)
  * [Documentation](#documentation)
* [Datasets](#datasets)
<!--typst-end-exclude-->

## CAD Systems

### Open Source

- [FreeCAD](https://github.com/FreeCAD/FreeCAD): the open-source parametric 3D modeler, on OCCT, in C++ and Python, with workbenches for parts, assemblies, FEM and more; the Ondsel fork's work was merged back into it. LGPL-2.1 (its wiki CC BY 3.0). Free. kerne plans an `.FCStd` importer (`docs/file_format_research.md`), and its topological naming was surveyed for persistent ids (`docs/plans/2026-12-10-persistent-ids-plan.md`), as was the [Assembly3](https://github.com/realthunder/FreeCAD_assembly3) workbench's naming algorithm.
- [SolveSpace](https://github.com/solvespace/solvespace): parametric 2D/3D CAD in C++ with its own constraint solver and NURBS surfaces. GPL-3.0. Free. Prior art, reference only.
- [Dune 3D](https://github.com/dune3d/dune3d): parametric 3D CAD combining SolveSpace's solver and approach with OCCT solids, in C++. GPL-3.0. Free. Surveyed for persistent naming.
- [SALOME](https://www.salome-platform.org/): CEA, EDF and Open Cascade's platform for numerical simulation (CAD in its GEOM and SHAPER modules, meshing, solver coupling, post-processing), on OCCT, in C++ and Python. LGPL-2.1. Free. Surveyed for persistent naming.
- [BRL-CAD](https://github.com/BRL-CAD/brlcad): a cross-platform CSG solid modeling system from the US Army, in C/C++ and Tcl. LGPL (some parts BSD or public domain). Free. Evaluated as a tessellation backend and not taken (`docs/backlog.md`).
- [SolidCraft](https://github.com/tangency-labs/solidcraft): parametric 3D CAD in Rust for the desktop and the web, automatable through MCP; from the same group as the Solid Core kernel. Apache-2.0. Free. Its persistent naming was studied in detail for kerne's.
- [Mitcad](https://github.com/mitcad/Mitcad): parametric desktop CAD (constrained sketches, a feature timeline, assemblies) in C++ and Rust that imports FreeCAD, Fusion, SolidCraft and Inventor files with their history, and IFC, Revit, DWG and Rhino files. MIT. Free.
- [MiniCAD](https://github.com/CHMOSE023/MiniCAD): 2D/3D CAD in C++20 on the SMLib kernel, with node-based 3D modeling and DWG reading, for Windows, Linux, Android and the browser. MIT. Free.
- [chili3d](https://github.com/xiangechen/chili3d): browser-based 3D CAD in TypeScript on OCCT compiled to WebAssembly, for parametric, direct and AI-assisted modeling. AGPL-3.0. Free.
- [mlightcad](https://github.com/mlightcad/mlightcad): a DXF/DWG viewer and editor in TypeScript that runs entirely in the browser, with an [example app](https://github.com/mlightcad/cad-editor-example) for its Vue component. MIT. Free.
- [jsketcher](https://github.com/xibyte/jsketcher): a parametric 2D and 3D modeler in JavaScript. A custom license, not OSI open source: MIT-like, but modifications must be contributed back to Autodrop3d with copyright assigned; commercial licenses from Autodrop3d. Free.
- [next.BREP.io](https://next.brep.io): Autodrop3d's unified mechanical and electronics CAD (history-based parametric modeling on an exact B-rep, sheet metal, assemblies, schematics, PCBs, wire harnesses, an MCP server), in Rust, in the browser and on the desktop; its kernel is under Kernels. Free to use; sponsorships from $10/month.
- [PaliCAD](https://palicad.braydennilsen.com): lightweight 3D CAD, direct modeling by default with opt-in parametric bodies and sketches, in Dart, for desktops and phones. Source available (its own license; its kernel, Pali Ijo, said to be MIT). iOS $6.99 once; the desktop alpha CAD 8.99 once or CAD 4.49/month through Patreon, which also gives the source.
- [IRIT](https://gershon.cs.technion.ac.il/irit): Gershon Elber's research environment for freeform geometric and solid modeling, scriptable, in C. Proprietary freeware. Free for non-commercial use; commercial use needs a license (price not listed). Surveyed for cad-geom (`packages/cad-geom/docs/dev-notes.md`).

### Commercial

- [Onshape](https://www.onshape.com): PTC's cloud-native parametric CAD with built-in data management, in the browser and on phones, on Parasolid. Proprietary. Free plan for non-commercial public documents; Standard $1,500 and Professional $2,500 a user a year; Enterprise by quote; free for education and startups. Most of kerne's demo models are public Onshape documents (`test_corpus/demos/ATTRIBUTION.md`), and its Parasolid-based exports are taken as correct in checks.
- [Autodesk Fusion](https://www.autodesk.com/products/fusion-360): cloud-connected CAD, CAM, CAE and PCB design, for Windows and macOS. Proprietary. $680/year or $85/month; free Fusion Starter for hobby, non-commercial use.
- [Autodesk Inventor](https://www.autodesk.com/products/inventor): Autodesk's desktop parametric mechanical CAD, for Windows. Proprietary. Subscription (price not checked). Seen as an IGES writer in kerne's samples.
- [SolidWorks](https://www.solidworks.com): Dassault Systemes' mainstream desktop parametric CAD, for Windows, on Parasolid. Proprietary. Standard $2,820, Professional $3,456, Premium $4,716 a year; the Makers edition $48/year for personal use. Its STEP files write tori with a negative major radius (`packages/step-import/README.md`).
- [CATIA](https://www.3ds.com/products/catia): Dassault Systemes' high-end CAD, now on the 3DEXPERIENCE platform. Proprietary. Design Engineering from $7,229 a year (Essential) to $28,986 (Elite); a student edition $60/year. Its files have coinciding p-curves on closed surfaces (`packages/cad-brep/README.md`).
- [Creo](https://www.ptc.com/en/products/creo): PTC's parametric CAD, the successor of Pro/ENGINEER, on premises or as Creo+ SaaS, for Windows. Proprietary. Subscription from about $3,190 a user a year (unconfirmed). Pro/ENGINEER's STEP files write negative-radius tori too.
- [Siemens NX](https://plm.sw.siemens.com/en-US/nx/): Siemens' high-end CAD, CAM and CAE, for Windows, on Parasolid. Proprietary. By quote; tiers from about $2,300 to $12,200 a year (unconfirmed). Its STEP files colour solids only by surface style (`packages/step-import/docs/dev-notes.md`).
- [Solid Edge](https://solidedge.siemens.com): Siemens' mid-range parametric and synchronous CAD, for Windows, on Parasolid. Proprietary. Subscription tiers (the top one from about $4,760 a year, unconfirmed); free Community and Student editions.
- [Rhino](https://www.rhino3d.com): McNeel's freeform NURBS modeler, for Windows and macOS. Proprietary. About $995 once (unconfirmed). Its file library, openNURBS, is under Kernels.
- [Alibre](https://www.alibre.com): low-cost desktop parametric CAD, for Windows. Proprietary. One-time licenses (price not checked). Its STEP files place assemblies in the swapped order (`packages/step-parser/README.md`).
- [PhysCAD](https://physcad.io): desktop CAD and CAM (3D sketching, drawings, toolpaths, G-code, machining simulation), for Windows, macOS and Linux, from a one-person company. Proprietary. $49.99 once, with a year of updates.
- [Aretu CAD](https://aretucad.com): AI-assisted parametric CAD with a portable C++ engine, Windows first. Proprietary. Provisionally GBP 9.99 once for version 1, the Windows beta free (the site calls its terms provisional).
- [Foremka](https://foremkacad.pl/en): free 3D CAD in the browser for 3D printing (sketch, make a solid, download it), on WebGL 2 and WebAssembly, no sign-up. License not stated. Free.

## Code-CAD

- [Curated Code CAD](https://learn.cadhub.xyz/blog/curated-code-cad): CadHub's survey of code-CAD tools (OpenSCAD, CadQuery, JSCAD, Curv, libfive, ImplicitCAD, SolidPython and many more).
- [OpenSCAD](https://openscad.org): the script-based CSG solid modeller, in C++. GPL-2.0 with an exception for CGAL. Free.
- [JSCAD](https://github.com/jscad/OpenJSCAD.org): parametric 2D/3D designs written in JavaScript, in the browser and on the command line. MIT. Free.
- [replicad](https://github.com/sgenoud/replicad): a TypeScript library for modeling with code in the browser, on OCCT compiled to WebAssembly. MIT. Free.
- [CadQuery](https://github.com/CadQuery/cadquery): parametric CAD scripting in Python on OCCT, with [CQ-editor](https://github.com/CadQuery/CQ-editor) its GUI. Apache-2.0. Free.
- [build123d](https://github.com/gumyr/build123d): parametric CAD in Python on OCCT, a successor of CadQuery's approach. Apache-2.0. Free. Could remake kerne's demo models.
- [CascadeStudio](https://zalo.github.io/CascadeStudio): live-scripted CAD in the browser, in JavaScript on OCCT. MIT. Free.
- [Zoo](https://zoo.dev): Zoo's (formerly KittyCAD) CAD with KCL, its modeling language; the [modeling app](https://github.com/KittyCAD/modeling-app) is open, the geometry engine a closed service. MIT (the app). Paid plans (price not checked). Its [diff viewer](https://github.com/KittyCAD/diff-viewer-extension) shows CAD model changes in GitHub (no license file: all rights reserved; free in the Chrome Web Store).
- [Curv](https://codeberg.org/doug-moen/curv): a language for 2D/3D implicit (F-rep) modeling with GPU rendering, colour and animation, in C++. Apache-2.0. Free.
- [libfive](https://libfive.com): F-rep solid modeling infrastructure (a kernel, a standard library, the Studio GUI), in C++. MPL-2.0 (the library), GPL-2.0-or-later (Studio). Free.
- [ImplicitCAD](https://github.com/Haskell-Things/ImplicitCAD): math-inspired programmatic CAD in Haskell (CSG, bevels, shells, G-code). AGPL-3.0. Free.

## Kernels

- [OCCT](https://github.com/Open-Cascade-SAS/OCCT): Open CASCADE Technology, the open-source B-rep kernel with data exchange, healing, meshing and visualization, in C++. LGPL-2.1 with the Open CASCADE exception. Free. kerne's optional backend (`packages/kerne-occt/`) and its reference and oracle; never translated (`docs/licensing.md`).
- [SMLib](https://github.com/NVIDIA-Omniverse/usd-brep): Solid Modeling Solutions' NURBS B-rep kernel (booleans, fillets, sweeps, healing, tessellation), on Piegl and Tiller's NLib, now NVIDIA's and open in its USD BRep release, in C++. Apache-2.0 (the old SMLib proprietary). Free. kerne's default fallback backend (`packages/kerne-smlib/`).
- [Solid Core](https://github.com/tangency-labs/solidcore): a Rust port of SMLib's CAD subset, deterministic, compiling to WebAssembly. Apache-2.0. Free. Evaluated, undecided (`docs/backlog.md`); its log of SMLib's defects is worth reading.
- [next.BREP.io kernel](https://github.com/mmiscool/next.BREP.io_RUST_BREP_KERNEL): next.BREP.io's exact B-rep kernel (analytic and NURBS), in Rust. Autodrop3d's license (changes contributed back with copyright assigned, or a commercial license, price not listed).
- [truck](https://github.com/ricosjp/truck): a B-rep kernel in Rust with NURBS, meshing and WebGPU rendering; [monstertruck](https://github.com/virtualritz/monstertruck) a fork of it. Apache-2.0. Free. Was a backend candidate, removed.
- [Fornjot](https://github.com/hannobraun/fornjot): an early-stage B-rep CAD kernel in Rust. 0BSD. Free. Surveyed for persistent naming.
- [SISL](https://github.com/SINTEF-Geometry/SISL) and [GoTools](https://github.com/SINTEF-Geometry/GoTools): SINTEF's NURBS libraries (SISL curves and surfaces, intersections, closest points; GoTools on it, with more geometry), in C and C++. AGPL-3.0 with an attribution term (commercial licenses from SINTEF). Free. Read, nothing built; SISL is the strongest candidate as a check oracle (`packages/cad-geom/docs/dev-notes.md`).
- [openNURBS](https://github.com/mcneel/opennurbs): McNeel's library for Rhino's 3DM files and NURBS geometry, in C++. McNeel's own permissive license. Free. Surveyed for cad-geom, not adopted (no closest point).
- [Parasolid](https://plm.sw.siemens.com/en-US/plm-components/parasolid/): Siemens' B-rep kernel, used by SolidWorks, NX, Solid Edge, Onshape and others. Proprietary. By quote; a 60-day commercial evaluation. The B-rep inside JT files; its sliver healing inspired cad-heal's.
- [ACIS](https://www.spatial.com): Spatial's (Dassault Systemes) B-rep kernel. Proprietary. By quote.
- [C3D](https://c3dlabs.com): C3D Labs' geometric kernel. Proprietary. By quote.

## Libraries

### Used by kerne

- [Eigen](https://gitlab.com/libeigen/eigen): header-only C++ linear algebra. MPL-2.0. Free. In cad-geom, cad-oracle and tess-kerne, limited to an allow-list of its modules; its unsupported [AutoDiffScalar](https://libeigen.gitlab.io/eigen/docs-nightly/unsupported/classEigen_1_1AutoDiffScalar.html) gives forward-mode automatic differentiation.
- [predicates.c](https://www.cs.cmu.edu/~quake/robust.html): Shewchuk's adaptive exact geometric predicates, in C. Public domain. Free. Vendored with a patch in cad-geom.
- [oneTBB](https://github.com/uxlfoundation/oneTBB): Intel's (now UXL's) C++ threading library. Apache-2.0. Free. SMLib's only dependency, replaced by a serial stand-in in kerne-smlib.
- [glTF-Transform](https://github.com/donmccurdy/glTF-Transform): reading, writing and processing glTF in TypeScript. MIT. Free. gltf-export's and gltf-import's.
- [Draco](https://github.com/google/draco): Google's mesh compression. Apache-2.0. Free. glTF's Draco codec.
- [meshoptimizer](https://github.com/zeux/meshoptimizer): mesh optimization and compression. MIT. Free. glTF's meshopt codec.
- [fflate](https://github.com/101arrowz/fflate): fast zip and deflate in JavaScript. MIT. Free. 3MF's zip.
- [lib3mf](https://github.com/3MFConsortium/lib3mf): the 3MF Consortium's reference library. BSD-2-Clause. Free. The 3MF tests' oracle (`packages/3mf-export/docs/dev-notes.md`).
- [glTF-Validator](https://github.com/KhronosGroup/glTF-Validator): Khronos' glTF validator. Apache-2.0. Free. The glTF tests' and corpus checks' validator.
- [three.js](https://github.com/mrdoob/three.js): the WebGL and WebGPU 3D library. MIT. Free. The viewer's renderer.
- [n8ao](https://github.com/N8python/n8ao): screen-space ambient occlusion for three.js, with [postprocessing](https://github.com/pmndrs/postprocessing) (Zlib) its peer. ISC. Free. The viewer's ambient occlusion.
- [Headless Tree](https://github.com/lukasbach/headless-tree): tree state for UIs. MIT. Free. The viewer's tree, behind an adapter.
- [modern-screenshot](https://github.com/qq15725/modern-screenshot): DOM to image. MIT. Free. The viewer's window screenshots, chosen over [html2canvas](https://github.com/niklasvh/html2canvas) (MIT), which reimplements CSS.
- [coi-serviceworker](https://github.com/gzuidhof/coi-serviceworker): a service worker that adds the cross-origin isolation headers static hosts can't send. MIT. Free. The viewer on GitHub Pages (`packages/kerne-workers/docs/dev-notes.md`).

### STEP and Other Formats

- [stepcode](https://github.com/stepcode/stepcode): formerly NIST's STEP Class Library: C++ and Python from EXPRESS schemas, Part 21 reading and writing. BSD-3-Clause. Free. The source of step-schemas' EXPRESS schemas.
- [occt-import-js](https://github.com/kovacsv/occt-import-js): OCCT's STEP, IGES and BREP import in WebAssembly. LGPL-2.1. Free. The OCCT oracle in kerne's corpus checks (`docs/testing.md`).
- [opencascade.js](https://github.com/donalffons/opencascade.js): OCCT's full API compiled to WebAssembly. LGPL-2.1. Free. Not usable for kerne without its own wrapper (`packages/kerne-occt/README.md`).
- [ruststep](https://github.com/ricosjp/ruststep): STEP in Rust, with the espr EXPRESS compiler. Apache-2.0. Free. A reference for step-schemas' generator and the Part 21 grammar.
- [web-ifc](https://github.com/ThatOpen/engine_web-ifc): That Open Company's IFC reader and writer in WebAssembly. MPL-2.0. Free. kerne's closest architectural analogue.
- [SFA](https://github.com/usnistgov/SFA): NIST's STEP File Analyzer and Viewer (spreadsheets, semantic validation and visualization of Part 21 files), in Tcl, for Windows. US public domain. Free. A reference for semantic checks.
- [STP2X3D](https://github.com/usnistgov/STP2X3D): NIST's STEP to X3D translator, on OCCT, in C++. US public domain. Free.
- [cadmpeg](https://github.com/cadmpeg/cadmpeg): a converter aiming at every CAD format, in Rust. Apache-2.0. Free.
- [urdf-loaders](https://github.com/gkjohnson/urdf-loaders): URDF robot description loaders for three.js and Unity. Apache-2.0. Free.

### Geometry, Constraints and Differentiation

- [Manifold](https://github.com/elalish/manifold): topologically robust mesh booleans, in C++ with WebAssembly and Python bindings. Apache-2.0. Free. A candidate for later mesh booleans; its MeshGL is a model for manifold meshes by index (`docs/plans/2026-12-12-topological-manifold-plan.md`).
- [Clipper2](https://www.angusj.com/clipper2): polygon clipping, offsetting and triangulation, in C++, now maintained at [PolyClipping](https://github.com/PolyClipping/Clipper2). BSL-1.0. Free. Surveyed, not adopted.
- [CanvasKit](https://skia.org/docs/user/modules/canvaskit): Skia's 2D graphics in WebAssembly, with Skia's PathOps path booleans. BSD-3-Clause. Free.
- [planegcs](https://github.com/tektyra-labs/planegcs): FreeCAD's 2D geometric constraint solver in WebAssembly with TypeScript types. LGPL-2.1 (npm says LGPL-2.0-or-later). Free.
- [NeoGeoSolver.NET](https://github.com/NoteCAD/NeoGeoSolver.NET): NoteCAD's geometric constraint solver, in C#. GPL-3.0. Free.
- [Ceres Jet](https://ceres-solver.googlesource.com/ceres-solver/+/master/include/ceres/jet.h): Ceres Solver's dual numbers for forward-mode automatic differentiation, in C++. BSD-3-Clause. Free.
- [autodiff](https://github.com/autodiff/autodiff): forward and reverse automatic differentiation, header-only C++17. MIT. Free.
- NURBS libraries surveyed for cad-geom and not adopted (`packages/cad-geom/docs/dev-notes.md`): [curvo](https://github.com/mattatz/curvo) (Rust, MIT), [tinynurbs](https://github.com/pradeep-pyro/tinynurbs) (C++, BSD-3-Clause), [verb](https://github.com/pboyer/verb) (Haxe and JavaScript, MIT, abandoned), [TinySpline](https://github.com/msteinbeck/tinyspline) (C, MIT), [LNLib](https://github.com/BIMCoderLiang/LNLib) (C++, GPL-3.0), [G+Smo](https://github.com/gismo/gismo) (C++, MPL-2.0); all free.
- 2D curve and boolean libraries surveyed: [kurbo](https://github.com/linebender/kurbo) (Rust, MIT or Apache-2.0), [flo_curves](https://github.com/Logicalshift/flo_curves) (Rust, Apache-2.0), [iOverlay](https://github.com/iShape-Rust/iOverlay) (Rust, MIT); all free.

### Meshing and Triangulation

- [Triangle](https://www.cs.cmu.edu/~quake/triangle.html): Shewchuk's quality 2D Delaunay mesher, in C. Free for non-commercial use, commercial use by arrangement. Excluded for that clause (`docs/licensing.md`).
- [CDT](https://github.com/artem-ogre/CDT): constrained Delaunay triangulation in C++. MPL-2.0. Free. Surveyed; tess-kerne has its own.
- [geogram](https://github.com/BrunoLevy/geogram): Bruno Levy's geometry processing library with a 2D constrained Delaunay triangulation and exact predicates, in C++. BSD-3-Clause (it bundles tetgen, AGPL, and Triangle). Free. Surveyed.
- [Spade](https://github.com/Stoeoef/spade): Delaunay and constrained Delaunay triangulation in Rust. MIT or Apache-2.0. Free. Surveyed.
- [delaunator](https://github.com/mapbox/delaunator) with [Constrainautor](https://github.com/kninnug/Constrainautor): fast 2D Delaunay triangulation in JavaScript and its constraints. ISC. Free. Surveyed.
- [earcut](https://github.com/mapbox/earcut), [poly2tri.js](https://github.com/r3mi/poly2tri.js) and [cdt2d](https://github.com/mikolalysenko/cdt2d): 2D polygon triangulation in JavaScript. ISC, BSD-3-Clause and MIT. Free. Prior art (`docs/backlog.md`).
- [robust-predicates](https://github.com/mourner/robust-predicates) (JavaScript, Unlicense) and [robust](https://github.com/georust/robust) (Rust, MIT or Apache-2.0): ports of Shewchuk's predicates. Free. Surveyed.
- [Qhull](http://www.qhull.org) (C, its own license, asking for notices of changes) and [quickhull3d](https://github.com/mauriciopoppe/quickhull3d) (JavaScript, MIT): convex hulls. Free. Surveyed.

### Numerics and Spatial Indexes

- [Boost](https://www.boost.org): C++ libraries, among them Math, Interval, Multiprecision and Geometry. BSL-1.0. Free. Surveyed; Boost.Interval excluded because it switches rounding modes, which WebAssembly lacks.
- [CGAL](https://www.cgal.org): computational geometry in C++. GPL-3.0 or LGPL-3.0 by package, commercial licenses from GeometryFactory. Free under those terms. Only as a replaceable module, if ever.
- [GMP](https://gmplib.org) and [MPFR](https://www.mpfr.org): arbitrary precision integers and floats, in C. LGPL-3.0 (GMP also GPL-2.0). Free. LGPL fallbacks, only as replaceable modules.
- [QD](https://www.davidhbailey.com/dhbsoftware/): double-double and quad-double arithmetic, in C++. LBNL's BSD-style license with a grant-back clause. Free. Surveyed.
- [QUADPACK](https://www.netlib.org/quadpack/): numerical integration, in Fortran. Public domain. Free. A reference for the oracle's quadrature.
- [flatbush](https://github.com/mourner/flatbush) (ISC), [rbush](https://github.com/mourner/rbush) (MIT) and [nanoflann](https://github.com/jlblancoc/nanoflann) (C++, BSD-2-Clause): spatial indexes. Free. Surveyed.

### Viewers

- [three-cad-viewer](https://github.com/bernhard-42/three-cad-viewer): a CAD viewer component on three.js, in TypeScript. MIT. Free.

## Tools

- [Emscripten](https://github.com/emscripten-core/emscripten): the C/C++ to WebAssembly toolchain, on clang/LLVM and Binaryen. MIT and NCSA. Free. Pinned exactly for every kerne module (`scripts/fetch-emsdk.sh`).
- [Typst](https://github.com/typst/typst): a markup typesetting system in Rust. Apache-2.0. Free. kerne's Markdown to PDF and diagrams, with the packages [cmarker](https://typst.app/universe/package/cmarker) (Markdown, MIT), [mitex](https://typst.app/universe/package/mitex) (LaTeX math, Apache-2.0) and [merman](https://typst.app/universe/package/merman) (Mermaid, MIT or Apache-2.0).
- [Mermaid](https://github.com/mermaid-js/mermaid): diagrams from text. MIT. Free. The source language of kerne's diagrams.
- [Markdown Viewer](https://github.com/simov/markdown-viewer): a browser extension rendering Markdown, with MathJax. MIT. Free. Recommended for reading kerne's docs locally.
- [Vite](https://github.com/vitejs/vite): the bundler and dev server. MIT. Free. The viewer's, with [vite-plugin-pwa](https://github.com/vite-pwa/vite-plugin-pwa) (offline, MIT) and [plugin-basic-ssl](https://github.com/vitejs/vite-plugin-basic-ssl) (https, MIT).
- [TypeScript](https://github.com/microsoft/typescript-go): Microsoft's typed JavaScript, version 7 the native port. Apache-2.0. Free. kerne's typechecking.
- [TypeDoc](https://github.com/TypeStrong/typedoc): API documentation from TypeScript. Apache-2.0. Free. Tried for the API reference, waiting for TypeScript 7's API (`docs/plans/2026-12-10-api-docs-plan.md`).
- [mkcert](https://github.com/FiloSottile/mkcert): locally trusted development certificates. BSD-3-Clause. Free. The viewer's `--https mkcert`.
- [Hugging Face](https://huggingface.co): a hub for models and datasets. Free for public datasets. Hosts kerne's demo models.

## Standards, Specifications and File Formats

ISO's prices are list prices in Swiss francs as its store showed them in December 2026, read from search results rather than the store itself (which refuses automated reads): unconfirmed. National bodies and resellers sell the same documents at other prices.

### STEP (ISO 10303)

- [Part 21](https://www.iso.org/standard/63141.html): ISO 10303-21:2016, the clear text encoding of the exchange structure: the `.stp`/`.step` file format for EXPRESS-defined data (edition 3 added anchors, references, signatures and UTF-8). ISO, about CHF 44. kerne's step-parser reads it and step-export writes it; [`docs/step_tutorial.md`](step_tutorial.md) explains it as real files use it, its strings' encodings (ISO 8859-1 and UTF-8 in practice) included.
- [EXPRESS](https://www.iso.org/standard/38047.html): ISO 10303-11:2004, the data modelling language STEP's schemas are written in. ISO, about CHF 227. step-schemas' dictionaries are generated from the APs' EXPRESS schemas.
- [Part 42](https://www.iso.org/standard/91386.html): ISO 10303-42:2025 (edition 9), geometric and topological representation: curves, surfaces, B-rep and CSG. ISO (price not found). cad-brep's model follows its parameterizations ([`packages/cad-brep/README.md`](../packages/cad-brep/README.md)).
- [Part 41](https://www.iso.org/standard/91380.html): ISO 10303-41:2025, product description and support fundamentals: products, contexts, units and measures every AP uses. ISO (price not found).
- [Part 46](https://www.iso.org/search.html?q=10303-46): ISO 10303-46, visual presentation: the styles that give STEP files their colours and layers. ISO. step-import reads its styles.
- [SDAI](https://www.iso.org/standard/25097.html): ISO 10303-22:1998, the standard data access interface to EXPRESS-defined data (language bindings in Parts 23, 24 and 27). ISO, about CHF 227. Not used.
- [Part 28](https://www.iso.org/standard/40646.html): ISO 10303-28:2007, XML representations of EXPRESS schemas and data. ISO, about CHF 227. AP242's XML (`.stpx`) is defined otherwise, by the AP's domain model (ISO/TS 10303-4442); both are out of kerne's scope.
- [AP203](https://www.iso.org/standard/44305.html): ISO 10303-203, configuration controlled 3D design of mechanical parts and assemblies, editions 1 (1994) and 2 (2011), both withdrawn for AP242. Resellers. Still common in files; kerne reads both.
- [AP214](https://www.iso.org/standard/43669.html): ISO 10303-214:2010 (edition 3), core data for automotive mechanical design processes, colours and layers included; withdrawn for AP242. Resellers. The most common AP in kerne's corpus.
- [AP242](https://www.iso.org/standard/84300.html): ISO 10303-242:2025 (edition 4; editions 1 to 3 from 2014, 2020 and 2022), managed model-based 3D engineering: product data, assemblies, B-rep, tessellation, PMI, kinematics. ISO, about CHF 204. kerne reads editions 1 to 4, its tessellated geometry included, and step-export writes it.
- [AP209](https://www.iso.org/standard/59780.html) (ISO 10303-209:2014, multidisciplinary analysis and design) and [AP227](https://www.iso.org/standard/34006.html) (ISO 10303-227:2005, plant spatial configuration): ISO, about CHF 227 each. Their files in the corpus are bound with AP242's dictionary ([`docs/testing.md`](testing.md)).
- [STEP Tools' schema documentation](https://www.steptools.com/stds/stp_aim/html/): hyperlinked EXPRESS of AP242, AP203 and AP214, with diagrams. Free to browse.
- [SMRL](https://www.iso.org/publication/PUB100495.html): ISO's STEP Module and Resource Library, the modules the APs are built from; its EXPRESS schemas are free in [sc4-express](https://github.com/steptools/sc4-express). The library from ISO (about CHF 352, unconfirmed); the schemas free.

### Implementer Guidance

- [CAx-IF recommended practices](https://www.mbx-if.org/home/cax/recpractices/): the MBx Interoperability Forum's (AFNeT, PDES, Inc. and prostep ivip) guides to writing AP203, AP214 and AP242 data so systems agree: assembly structure, validation properties, PMI, colours and layers, tessellation, persistent ids. Free. kerne's semantic extraction follows them (`third_party/README.md`); the [CAx-IF](https://www.mbx-if.org/home/) runs the test rounds whose files are in kerne's corpus.

### Other CAD Exchange Formats

- [IGES](https://web.archive.org/web/20120821190122/http://www.uspro.org/documents/IGES5-3_forDownload.pdf): the Initial Graphics Exchange Specification, version 5.3 (ANSI US PRO/IPO-100-1996), the last: fixed-column ASCII, trimmed surfaces and B-rep solids. US PRO's free download, all rights reserved (fetched, not redistributed). An importer considered, not a priority ([`docs/file_format_research.md`](file_format_research.md)).
- [JT](https://www.siemens.com/en-us/products/plm-components/jt/jt-open-program/): Siemens' visualization format (scene graph, levels of detail, PMI, B-rep mostly as Parasolid's XT); ISO 14306 ([2017](https://www.iso.org/standard/62770.html), about CHF 227; a multi-part 2024 edition is appearing), the free v10.6 reference from Siemens (read and write software freely, the document not redistributable). Researched, not a priority: nothing we have meshes XT exactly.
- [QIF](https://qifstandards.org): the Quality Information Framework 3.0 (ANSI/DMSC QIF 3.0-2018; [ISO 23952:2020](https://www.iso.org/standard/77461.html), about CHF 227), XML for metrology and quality data, model-based definition geometry and product structure included. Free from DMSC (a form), its schemas under BSL-1.0. An importer considered.
- [Parasolid XT](https://www.plm.automation.siemens.com/global/en/products/plm-components/parasolid.html): Parasolid's transmit format (`.x_t`, `.x_b`). No current public reference except as JT v10.6's Annex F. Read for JT; not reproducible without Parasolid.

### Mesh and Web Formats

- [glTF 2.0](https://registry.khronos.org/glTF/): Khronos' runtime 3D asset format, JSON with binary buffers ([ISO/IEC 12113:2022](https://www.iso.org/standard/83990.html)). Free. kerne's gltf-import and gltf-export.
- [glTF extensions](https://github.com/KhronosGroup/glTF/tree/main/extensions): the registry of Khronos' and vendors' extensions. Free. kerne uses [KHR_draco_mesh_compression](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_draco_mesh_compression), [EXT_meshopt_compression](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Vendor/EXT_meshopt_compression) with [KHR_mesh_quantization](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_mesh_quantization), [EXT_mesh_gpu_instancing](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Vendor/EXT_mesh_gpu_instancing), [KHR_node_visibility](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_node_visibility) and [KHR_materials_unlit](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_unlit); [EXT_mesh_manifold](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Vendor/EXT_mesh_manifold) (from the Manifold library's author) is planned ([`docs/plans/2026-12-12-topological-manifold-plan.md`](plans/2026-12-12-topological-manifold-plan.md)).
- [3MF](https://github.com/3MFConsortium/spec_core): the 3MF Consortium's 3D manufacturing format, a zip of XML meshes, components and build items; core 1.4.0, with the [Materials and Properties](https://github.com/3MFConsortium/spec_materials) and [Production](https://github.com/3MFConsortium/spec_production) extensions ([ISO/IEC 25422:2025](https://www.iso.org/standard/90283.html) for the suite). BSD-2-Clause, free. kerne's 3mf-import and 3mf-export (core, the Materials extension's colours, and on import the Production extension's parts).
- STL: 3D Systems' stereolithography format (1987), triangles with a facet normal each, binary or ASCII; no unit, names, colours or structure (vendors' colours in the binary attribute bytes aside), millimetres and Z up by convention; no specification beyond 3D Systems' original description. Free. kerne's stl-import (both encodings, the attribute bytes warned of) and stl-export.
- Wavefront OBJ: Wavefront Technologies' geometry format from its Advanced Visualizer, polygons, lines, points and free-form curves and surfaces, with materials in MTL files beside it; no unit or axes stated, metres and Y up by convention; its reference the Advanced Visualizer manual's appendices. Free. kerne's obj-import (polygons, lines, points and MTL colours; free-form geometry and textures warned of) and obj-export.
- [three.js JSON](https://github.com/mrdoob/three.js/wiki/JSON-Object-Scene-format-4): three.js' object and scene format 4, what `toJSON` writes and `ObjectLoader` reads (the wiki page is stale; three.js' source is the reference). Free. kerne doesn't read or write it.
- [X3D](https://www.web3d.org/specifications/X3Dv4/ISO-IEC19775-1v4-IS/index.html): the Web3D Consortium's successor to VRML (ISO/IEC 19775-1:2023). Free. NIST's STP2X3D translates STEP to it.
- [OpenUSD](https://aousd.org/usd-core-specification/): Pixar's Universal Scene Description, its core specification 1.0 from the Alliance for OpenUSD (2025); the [software](https://github.com/PixarAnimationStudios/OpenUSD) under the Tomorrow Open Source Technology License (Apache-2.0 modified). Free. SMLib comes to kerne in NVIDIA's USD BRep release, whose USD parts kerne doesn't use.

### Native and Kernel Formats

- [OCCT BREP](https://dev.opencascade.org/doc/overview/html/specification__brep_format.html): OCCT's shape serialization (`.brep`), one shape with no names, colours or units. Free. An importer considered, nearly free with FreeCAD's.
- [OCCT XCAF documents](https://dev.opencascade.org/doc/overview/html/occt_user_guides__xde.html): OCCT's documents with assemblies, names, colours and layers (`.xbf`), defined by OCCT's source. Free. Readable through OCCT in WebAssembly.
- [FreeCAD FCStd](https://wiki.freecad.org/File_Format_FCStd): FreeCAD's documents, a zip of `Document.xml`, `GuiDocument.xml` and a BREP file per shape. The wiki CC BY 3.0. kerne's next importer by the research's order.
- [DXF](https://help.autodesk.com/cloudhelp/2018/ENU/AutoCAD-DXF/files/index.htm) and [DWG](https://opendesign.com/files/guestdownloads/OpenDesign_Specification_for_.dwg_files.pdf): AutoCAD's drawing formats, DXF documented by Autodesk, DWG by the Open Design Alliance's reverse-engineered specification. Free. What mlightcad reads.
- [3DM](https://developer.rhino3d.com/guides/opennurbs/what-is-opennurbs/): Rhino's files, documented only by the openNURBS toolkit that reads and writes them. Free.
- [IFC](https://technical.buildingsmart.org/standards/ifc/): buildingSMART's Industry Foundation Classes for building information, STEP-based (ISO 16739-1:2024). Free from buildingSMART; the ISO edition sold. What web-ifc reads.
- [URDF](https://wiki.ros.org/urdf/XML): ROS' Unified Robot Description Format, XML of links, joints and meshes. Free. What urdf-loaders reads.

### Codecs

- [Draco bitstream](https://google.github.io/draco/spec/): Google's mesh and point cloud compression, version 2.2. Free. In kerne's glTF.
- [meshopt](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Vendor/EXT_meshopt_compression): meshoptimizer's vertex, index and attribute codecs, specified in the glTF extension's appendix. Free. In kerne's glTF.

### Documentation

- [CommonMark](https://spec.commonmark.org/) and [GitHub Flavored Markdown](https://github.github.com/gfm/): the Markdown kerne's documents are written in, CC BY-SA 4.0. Free.
- [Mermaid](https://mermaid.js.org/intro/syntax-reference.html): the diagram language of kerne's diagrams, documented by its syntax reference (no formal specification). MIT. Free.

## Datasets

- [mcad-step](https://huggingface.co/datasets/ncotb/mcad-step): kerne's own dataset of demo models, with each model's provenance and license. Each model under its own license. Free.
- [opencascade-dataset](https://github.com/gkv311/opencascade-dataset): OCCT's test data and files from public OCCT bug reports, including CAx-IF and ProSTEP test rally models. No license given. Free. Most of kerne's test corpus (`docs/testing.md`).
- [NIST MBE PMI models](https://www.nist.gov/ctl/smart-connected-systems-division/smart-connected-manufacturing-systems-group/mbe-pmi-0): NIST's test models with product manufacturing information (the CTC, FTC, STC and others), in AP203 and AP242. US public domain. Free. In kerne's test corpus.
- [QIF community](https://github.com/QualityInformationFramework/qif-community): QIF sample files (NIST's models) and tools. BSL-1.0. Free. For a QIF importer.
- [FreeCAD-library](https://github.com/FreeCAD/FreeCAD-library): FreeCAD's library of parts. CC BY 3.0. Free. Candidates for demo models.
- [nasa-urdf-robots](https://github.com/gkjohnson/nasa-urdf-robots): URDF files of NASA's Robonaut 2 and Valkyrie, usable without ROS. NASA-1.3. Free.
- [Model Mania](https://blogs.solidworks.com/products/solidworks/26-years-of-model-mania): SolidWorks' yearly modeling contest since 2000, with its drawings (not CAD files) and solution videos. Dassault Systemes' terms: for its customers and partners, no commercial use without consent. Free to view. Remakes would be our own models; the drawings can't be redistributed.
- [GrabCAD](https://grabcad.com/library) and [Thingiverse](https://www.thingiverse.com): community model libraries. Each model under its uploader's terms (GrabCAD's mostly not redistributable). Free with an account. Possible demo sources, mostly ruled out.
