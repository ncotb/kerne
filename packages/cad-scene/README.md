# @ncotb/cad-scene

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

kerne's in-memory scene: a CAD model as a tree of components and placed parts, each part with its exact geometry (a B-rep model), its meshes, or both, and with names, materials, layers and per-instance overrides. Every kerne importer produces a scene, every exporter writes one, and the kernel backends work on its parts through one interface (today tessellation alone). This package holds the scene's types, the functions that build, walk and check it, the `Tessellator` interface and `tessellateScene`, which meshes a scene's B-rep parts, judges the meshes and repairs what it can.

**API reference:** [@ncotb/cad-scene](https://ncotb.github.io/kerne/api/modules/_ncotb_cad-scene.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

<!--typst-begin-exclude-->
Contents:

* [Install](#install)
* [Dependencies](#dependencies)
* [Usage](#usage)
* [The scene model](#the-scene-model)
* [Files: importing and exporting](#files-importing-and-exporting)
* [Backends: the Tessellator interface](#backends-the-tessellator-interface)
* [Tessellating (tessellateScene)](#tessellating-tessellatescene)
* [Faces that fail to mesh](#faces-that-fail-to-mesh)
* [The repairs](#the-repairs)
* [The fallback (FallbackTessellator)](#the-fallback-fallbacktessellator)
* [The area oracle](#the-area-oracle)
* [Targets: judging meshes and the fallback (triage)](#targets-judging-meshes-and-the-fallback-triage)
* [More](#more)
* [License](#license)
<!--typst-end-exclude-->

## Install

```sh
npm install @ncotb/cad-scene
```

It depends on [`@ncotb/cad-brep`](https://www.npmjs.com/package/@ncotb/cad-brep) (the B-rep model) and [`@ncotb/cad-oracle`](https://www.npmjs.com/package/@ncotb/cad-oracle) (its kinds of why a measure or a shell's orientation is unknown, and their words, which healing's diagnostics carry; nothing of it loads its WebAssembly module). ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`cad-brep`](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md): the parts' B-rep models: decoding them, transforming them where placements are baked into copies, the outlines of faces that fail to mesh, and the evaluators its repairs use.
- [`cad-oracle`](https://github.com/ncotb/kerne/blob/main/packages/cad-oracle/README.md): its kinds of why a measure or an orientation is unknown and their words, for diagnostics; never its WebAssembly module.

## Usage

The examples use `assembly.stp`, a STEP assembly; the numbers in their comments are from `as1-oc-214-mat.stp` (kerne's test corpus: [gkv311's OCCT dataset](https://github.com/gkv311/opencascade-dataset)).

```ts
import fs from 'node:fs';
import { importStep } from '@ncotb/step-import';
import { instances, partInstances, tessellateScene, validate } from '@ncotb/cad-scene';
import { OcctTessellator } from '@ncotb/kerne-occt';

const { scene } = await importStep(fs.readFileSync('assembly.stp'));
console.log(scene.components.length, scene.parts.length, scene.materials.length);   // 9 5 5
console.log(validate(scene));                                 // [] (indices in range, transforms finite, ...)

// Components are stored once and placed by occurrences; instances() expands the tree, with world transforms (mm).
for (const c of instances(scene)) console.log('  '.repeat(c.path.length) + scene.components[c.component]!.name);
//   as1
//     rod-assembly
//       nut ...

// Every placed part: its transform from its own coordinates to the scene's, its material and
// per-face materials as the styles resolve for that instance, and whether it's visible.
const placed = [...partInstances(scene)];
const first = placed[0]!;
const part = scene.parts[first.part]!;
console.log(placed.length, part.name, !!part.brep, scene.materials[first.material!]);
// 18 nut true { color: [ 1, 0, 0 ], opacity: 1, sources: [] }

// Tessellation: one request per part with B-rep (its model), up to `concurrency` at once
// (set it to a worker pool's size), in file order, with `order: 'largest'` the largest model first, or with
// `order: 'cached'` the parts a caching tessellator `holds` first (the same meshes); here the backend runs on this
// thread. Each mesh becomes its part's mesh for the target (`meshForRendering` here; `forExport` makes it the
// part's export mesh too).
const occt = new OcctTessellator();
await occt.init();
const { meshes, diagnostics } = await tessellateScene(scene, occt, {
  target: 'rendering',              // what the mesh is for: its limits, and the faces in error withheld
  linearDeflection: 0.1,            // millimetres, as every model is
  angularDeflection: 0.5,           // radians
  edges: true,                      // B-rep edges as polylines too, with their kinds and dihedral angles
  onPart: (part, mesh, done, total) => {},   // progress
});
occt.dispose();
const mesh = part.meshForRendering!;  // positions minus mesh.origin, in millimetres; faces by STEP face id
console.log(mesh.positions.length / 3, mesh.indices.length / 3, mesh.faces.length, mesh.faces[0]!.source,
  mesh.origin, diagnostics.length);  // 168 156 8 65 [ 5, 10, 1.5 ] 0
```

### The API

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_cad-scene.html)** has every exported name with its signature and description, generated from the sources.

**Where to start:** a scene comes from an importer (`@ncotb/step-import`, `@ncotb/gltf-import`, ...) or is built with [`SceneBuilder`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-scene.SceneBuilder.html) and checked with [`validate`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.validate.html); [`tessellateScene`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.tessellateScene.html) meshes its B-rep parts with a [`Tessellator`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-scene.Tessellator.html) (a backend, usually behind `@ncotb/kerne-workers`' pool); [`exportView`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.exportView.html) gives the view an exporter writes from.

What the package exports, by kind:

- **The scene model's types:** the tree of components and placed parts ([`Scene`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-scene.Scene.html), [`Component`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-scene.Component.html), [`Part`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-scene.Part.html)), each part's B-rep model and meshes ([`Brep`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-scene.Brep.html), [`Mesh`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-scene.Mesh.html)), its looks and measures; diagnostics, each a code with typed data and one message builder per code ([`Diagnostic`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-scene.Diagnostic.html), [`hasCode`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.hasCode.html)) ([The scene model](#the-scene-model)).
- **Building, checking and walking a scene:** [`SceneBuilder`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-scene.SceneBuilder.html), [`validate`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.validate.html), [`instances`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.instances.html); what importers run on what they build: rigid placements, empty assemblies dropped, bounds ([`rigidPlacements`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.rigidPlacements.html), [`sceneBounds`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.sceneBounds.html)), and a scene from a plain tree ([`sceneFromTree`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.sceneFromTree.html)).
- **The tessellator interface:** what a backend implements and returns ([`Tessellator`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-scene.Tessellator.html), [`TessellationRequest`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-scene.TessellationRequest.html), [`TessellationResult`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_cad-scene.TessellationResult.html)), and the errors a caller tells apart by class and code ([`PoolError`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-scene.PoolError.html), [`TessellationError`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-scene.TessellationError.html)) ([Backends](#backends-the-tessellator-interface)).
- **Tessellation:** [`tessellateScene`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.tessellateScene.html) and its options and profiles; the fallback ([`FallbackTessellator`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-scene.FallbackTessellator.html)); the targets that judge each face and choose between backends ([`resolveTarget`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.resolveTarget.html), [`classify`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.classify.html)); where results are tidied ([`tidyResult`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.tidyResult.html)); the per-face records ([`faceRecords`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.faceRecords.html)) ([Tessellating](#tessellating-tessellatescene), [Targets](#targets-judging-meshes-and-the-fallback-triage)).
- **Mesh repairs and checks:** the exact join, the seam zip, the sliver fill and shell orientation ([`joinEdges`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.joinEdges.html), [`orientResult`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.orientResult.html)), and checks of open edges, closed shells and faces' areas ([The repairs](#the-repairs)).
- **The area oracle and the mesh judge:** exact face areas and the hooks a host sets to its own oracle and judge ([`setAreaOracle`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.setAreaOracle.html), [`setMeshJudge`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.setMeshJudge.html)) ([The area oracle](#the-area-oracle)).
- **Exporting:** the export view every exporter writes from ([`exportView`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.exportView.html)), and our extras' JSON ([Writing](#writing-exportview)).
- **Utilities:** matrices and length units ([`multiply`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.multiply.html), [`LENGTH_UNITS`](https://ncotb.github.io/kerne/api/variables/_ncotb_cad-scene.LENGTH_UNITS.html)), SHA-256 with a fallback where Web Crypto is missing ([`sha256`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.sha256.html)), and indexes for keys past a `Map`'s limit ([`KeyIndex`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-scene.KeyIndex.html)).

## The scene model

The types are in `src/scene.ts`. A scene is a tree of **components** (product and assembly definitions), each stored once and placed by any number of **occurrences**; the leaves are **part references**, each placing a **part**, which holds geometry. Materials, layers and overrides are tables the rest refer to by index.

![The scene model](diagrams/the-scene-model.svg)

### Units and frames

- **Lengths are millimetres** everywhere: transforms' translations, parts' B-rep models and meshes, measures (mm^2 and mm), bounds. A part has no unit of its own: importers scale what they read in other units (`Scene.unit` is always `'millimetre'`). Angles are radians (deflections, dihedral angles, the B-rep model's parameters).
- **Matrices** (`Mat4`) are 4 x 4, column-major `Float64Array`s, as three.js and glTF hold them: element (row r, column c) is `m[c * 4 + r]`. An occurrence's transform takes its component's coordinates to its parent component's (or the scene's, for a root); a part reference's takes its part's coordinates to its component's (or the scene's, for a root part).
- **Mesh positions** are `Float32Array`s holding each point minus the mesh's `origin` (a `Vec3` in double precision, in the part's coordinates): a point is `origin + positions[i..i+2]`. A part's `origin` is a point near its geometry, which tessellators subtract in double precision before converting to `Float32`, so parts modelled far from their coordinates' origin keep their precision.
- **Z is up** in the scene, as in STEP and 3MF. glTF and three.js are metres and Y up: their importers turn and scale their top nodes into the scene's millimetres and Z up, and their exporters turn them back (`Y_UP_METRES`). `Scene.fileAxes` records the file's axes in the scene's where they differ, and `Scene.sourceUnit` the file's length unit.

### Ids: what ties meshes and styles to the B-rep

Every face, edge, curve and point of a part keeps an id from its source: for STEP, the instance number of its entity (`#65`, an `ADVANCED_FACE`), held in the B-rep model's rows (`id`) and carried by every result made from it. One face id names the same face everywhere:

| Where | Field |
|---|---|
| a mesh's triangles | `Mesh.faces[k].source` (a range of `indices`; a face may have several ranges, as when a backend splits it or several shells use it) |
| a mesh's edges, curves, points | `Mesh.edges[k].source` (an edge id), `Mesh.curves[k].source`, `Mesh.pointSources[k]` |
| faces that failed, defects | `Mesh.faceOutlines[k].source`, `Mesh.defectFaces`, `Mesh.withheldFaces` |
| materials of faces | `Part.faceMaterials[k].face`, `InstanceOverride.faceMaterials[k].face`, `PartInstance.faceMaterials` (keys) |
| measures | `Measures.faces` (keys) |
| layers | `Layer.faces[k].face` |
| a tessellator's result | `entityId` in `TessellationResult.faces`, `edges`, `measures`, `oracle`, `records` |

Ids name what the source names, at the level where it partitions its mesh, never a triangle, a segment or a point. A B-rep part's mesh carries its model's rows' ids: each face range its face's, each edge its edge's, each curve and point its item's. What no row names (an edge a backend made, a seam or a pole's, a bare surface's boundary; a face range OCCT's own STEP reader made) has none (`null`): it isn't referable, and has no tree node, path or pick of its own. A part without a B-rep model (a mesh read from glTF, 3MF, STL, OBJ or AP242's tessellated faces) has ids for its faces, line objects and points objects, as a B-rep model's rows have: a face per glTF primitive or group, 3MF colour group, STL solid, OBJ group and material, AP242 tessellated face; one id per line object (a glTF lines primitive, an OBJ group and material's lines, an AP242 curve set, wire or edge) held by each of its ranges, and one per points object (a glTF points primitive, an OBJ group and material's points, an AP242 point set) held by each of its points. They're the source's where it has them (AP242's `#` numbers, the ids our extras wrote), else from the part's own counter (`Part.nextId`), above them and never lowered, unique within the part across the kinds (`giveMeshIds`, which every importer and `sceneFromTree` run last; an importer that puts several source objects in one mesh numbers them itself). Faces come first: a file without ids has its faces numbered from 1 in their order (triangles the file puts in no face one face), its line and points objects after them. A mesh-only part's edges (lines our exporters wrote as a part's edges, AP242's TESSELLATED_EDGE) keep the source's id where it has one; edges with none (AP242's edges derived from its faces' boundaries, lines read as edges without our extras) stay without, as mesh-made edges on a B-rep part do. Our extras carry the counter (`partNextId`: a B-rep part's model's, else `Part.nextId`), so the ids a file read back gives its lines and points are above every id the part had; edges without an id are written as plain lines, and read back without one. `validate` checks them where a part has a counter (mesh-only parts): every face, curve and point id present, valid and below it (`meshIdMissing`, `meshIdInvalid`, `meshIdPastCounter`), an edge's where it has one, and none held by two kinds (`meshIdShared`); a kind may hold one more than once (a face in several ranges, a line object's segments). An id is `null` in a scene built by hand without counters, and past 2^32 - 1, the one limit. Whole entities (components, occurrences, parts, materials, layers) carry their source ids as `sources: SourceId[]`, each `{ format, id }` (`format` `'step'` and the STEP instance number, say).

### Node ids

Components, placements (occurrences and part references), parts, materials and layers each have an `id`, a positive integer unique among all of them in the scene (whatever their kinds), from one counter, `Scene.nextId`, above every node's id and never lowered, so an id once given isn't given to another node. A node's id is its own, not its source's (`sources` keeps those) nor a B-rep row's (a part's rows have ids of their own, unique within the part). Importers and `SceneBuilder.finish` give them in one pass at the end (`giveSceneIds`: every node without one, in the order materials, layers, parts, each component with its part references and children, the roots, the root part references; ids already given kept, the counter raised above them). What changes the tree keeps them: a leaf product's placements as part references keep their occurrences' ids (`leafParts`); `rigidPlacements`' copies (components, their placements, stretched parts) take fresh ids from the counter where the scene has one, and a part stretched in place keeps its own; a node removed takes its id with it. Our extras (glTF, and 3MF with an item per placed part) carry every written node's id and the counter, and the importers keep them as written, numbering only what the file adds above the counter (files without our extras, and 3MF written as components, are numbered afresh); where they make one written node several times (a component whose instanced placements the export pruned, made again under each placement of it), its first copy in scene order keeps the ids and the others are given fresh ones (`dropRepeatedIds`, then `giveSceneIds`). Merging a second scene into a first (`appendScene(scene, other)`, its `Appended` the offsets of its indices and ids) appends its nodes with every id offset by the first's counter less one, so the first's ids stay and none is shared or given again, then raises the counter; B-rep rows' and meshes' ids are a part's own and stay, so a part's bytes (its mesh cache key, its analysis) don't change; its `sources` stay too. The ids are optional in the types: a scene built by hand needs none, and `validate` checks that every node has one only where the scene has a counter (`idMissing`, `idPastCounter`), and always that an id present is valid and no other node's (`idInvalid`, `idDuplicate`).

### What importers guarantee

Every importer leaves its scene in this form, and every consumer may count on it. A scene built by hand must keep the first rule; the rest it may break, at the cost of a scene the importers would never give.

- **Placements are rigid:** every occurrence's and part reference's transform is a rotation and a translation, to `TRANSFORM_TOLERANCE` (1e-5; `isRigid`). A source's mirror, scale or shear is baked into copies of what it places (`rigidPlacements`, below), and `validate` reports a placement that isn't rigid, every exporter throws on one (`assertRigid`: a `NotRigidError`, its `where` and `transform`).
- **Leaf products are placed parts:** a product whose only content is one shape (STEP: a product and its shape representation) is no component of its own; each placement of it is a part reference in its parent's component, or among the scene's root parts, carrying the placement's name and the product's (`product`). So a placed part is one node in a tree, as CAD systems and 3MF show it, not an assembly holding a part of the same name (`leafParts`).
- **No empty assemblies:** a component with nothing drawn beneath it (no part references, no external reference, every child such a component) is removed with its occurrences, the overrides' paths renumbered (`dropEmptyAssemblies`, with an info diagnostic saying how many).
- **Node ids:** every node has an id and the scene a counter above them ([Node ids](#node-ids)).
- **No unit per part:** every mesh and model is in millimetres.
- **Bounds:** every mesh has its box and the scene its sphere, where it has anything to bound (`boundScene`).
- **No degenerate source triangles:** triangles with two corners at one position are dropped from the meshes read from the file (`meshesFromFile`: `dropSourceDegenerate`; each importer's `dropDegenerate: false` keeps them). Slivers with three distinct corners stay.
- **File meshes thin as read:** the meshes read from the file have their indices narrowed to 16 bits where every vertex fits and their normals stored as oct16 (`thinSourceMeshes`: `thinMesh` with `keepOrder`; each importer's `octNormals: false` keeps the normals' floats), their triangles, vertices and positions in the file's order, so they round-trip but for the normals' encoding (within 0.65 degrees). A mesh without normals is given none.
- **Nothing refers to the source file:** a part's B-rep model is a buffer of its own, so the caller can drop the file and its parse.

### The types

Every type of the scene, as `src/scene.ts` (and `src/tessellator.ts`, `src/records.ts`) declare them. A `?` after a field's name: optional. Types from cad-brep (`BrepData`, `BrepAnalysis`) are documented with [`@ncotb/cad-brep`](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md).

- **The tree:** [`Scene`](#scene), [`Component`](#component), [`Occurrence`](#occurrence), [`PartRef`](#partref), [`Product`](#product), [`ExternalReference`](#externalreference), [`InstanceOverride`](#instanceoverride)
- **Parts and geometry:** [`Part`](#part), [`Brep`](#brep), [`Measures`](#measures), [`FaceMeasures`](#facemeasures), [`WorkSpan`](#workspan), [`MeshedBy`](#meshedby), [`FaceRecords`](#facerecords), [`AREA`](#area), [`CHECK`](#check), [`ORIENTATION`](#orientation), [`Mesh`](#mesh), [`EdgeKind`](#edgekind)
- **Tables and metadata:** [`Material`](#material), [`Layer`](#layer), [`SourceId`](#sourceid), [`Diagnostic`](#diagnostic), [`DiagnosticCode`](#diagnosticcode), [`Properties`](#properties), [`PropertyValue`](#propertyvalue)
- **Geometry values:** [`Box`](#box), [`Sphere`](#sphere), [`SceneBounds`](#scenebounds), [`Vec3`](#vec3), [`Mat4`](#mat4)

#### `Scene`

The whole model: a tree of [components](#component), each stored once and placed by any number of [occurrences](#occurrence); the leaves are [part references](#partref), each placing a [part](#part). Materials, layers and overrides are tables the rest refer to by index.

| Field | Type | What |
|---|---|---|
| `unit` | `'millimetre'` | always: lengths in the scene (translations, anything measured in scene space, parts' geometry) are millimetres; angles are always radians |
| `components` | [`Component`](#component)`[]` | the component definitions; occurrences refer to them by index |
| `roots` | [`Occurrence`](#occurrence)`[]` | the top of the tree |
| `rootParts?` | [`PartRef`](#partref)`[]` | parts placed at the top, beside the roots (a file of one part), in the scene's coordinates; before the roots in every walk |
| `parts` | [`Part`](#part)`[]` | the part definitions; part references refer to them by index |
| `materials` | [`Material`](#material)`[]` | referred to by index from components, part references, parts and instance overrides |
| `layers` | [`Layer`](#layer)`[]` | named groups of parts and faces |
| `overrides` | [`InstanceOverride`](#instanceoverride)`[]` | changes to single instances in the expanded tree |
| `bounds?` | [`SceneBounds`](#scenebounds) | the whole model's bounding sphere ([Bounds](#bounds)): approximate, for fitting a view |
| `sourceUnit?` | `number` | the source file's length unit in millimetres (25.4 for inches, 1000 for glTF's metres); absent, millimetres. What the STEP and 3MF exporters write by default |
| `fileAxes?` | [`Mat4`](#mat4) | the file's own axes in the scene's, a rotation alone, where they differ (glTF's Y up); absent for STEP and 3MF. It's the file read, not the source it was exported from, so our extras don't carry it (unlike `sourceUnit`) |
| `firstFreshId?` | `number` | the least id a row made in a part's B-rep model after import may take (cad-heal's split edges): one above the source file's largest id (STEP's importer sets it), so none is another entity's there; absent, one above the model's own. Not carried in our extras |
| `nextId?` | `number` | the next [node id](#node-ids), above every node's: importers and `SceneBuilder` set it; absent in a scene built by hand |
| `properties` | [`Properties`](#properties) | the file's metadata ([File metadata](#file-metadata)) |
| `diagnostics` | [`Diagnostic`](#diagnostic)`[]` | what the importer and the passes after it said |

#### `Component`

One product or assembly definition, stored once and placed by any number of [occurrences](#occurrence).

| Field | Type | What |
|---|---|---|
| `id?` | `number` | its [node id](#node-ids) |
| `name` | `string` | its name |
| `sources` | [`SourceId`](#sourceid)`[]` | where it came from (STEP: its product definition) |
| `properties` | [`Properties`](#properties) | its metadata (STEP: part number, life-cycle stage, ...) |
| `persistentId?` | `string` | an id the file means to keep across its revisions (3MF's production UUID, our own files' node id), as written; what matching a revision's nodes pairs first after the same bytes; exporters don't write it |
| `parts` | [`PartRef`](#partref)`[]` | the parts placed in it, in its coordinates |
| `children` | [`Occurrence`](#occurrence)`[]` | the components placed in it |
| `external?` | [`ExternalReference`](#externalreference) | its geometry is in another file |
| `material?` | `number` | an index into `Scene.materials`: the whole subtree's colour ([Walking the tree](#walking-the-tree)) |

#### `Occurrence`

One placement of a [component](#component).

| Field | Type | What |
|---|---|---|
| `id?` | `number` | its [node id](#node-ids) |
| `component` | `number` | an index into `Scene.components` |
| `transform` | [`Mat4`](#mat4) | from the component's coordinates to its parent's (or the scene's, for a root), millimetres; rigid |
| `name?` | `string` | its own name (STEP: its `NEXT_ASSEMBLY_USAGE_OCCURRENCE`'s) |
| `sources` | [`SourceId`](#sourceid)`[]` | where it came from (STEP: its `NEXT_ASSEMBLY_USAGE_OCCURRENCE`) |
| `properties` | [`Properties`](#properties) | its metadata |
| `persistentId?` | `string` | an id the file means to keep across its revisions (3MF's production UUID, our own files' node id), as written; what matching a revision's nodes pairs first after the same bytes; exporters don't write it |
| `occurrenceId?` | `string` | the file's own id for this use (STEP: its `NEXT_ASSEMBLY_USAGE_OCCURRENCE`'s `id`), as written; not promised to stay across revisions; exporters don't write it |

#### `PartRef`

A part reference: one placement of a [part](#part) in a [component](#component), or at the top (`Scene.rootParts`). A placed part's name (`placedName`) is its own `name`, else its product's, else its part's.

| Field | Type | What |
|---|---|---|
| `id?` | `number` | its [node id](#node-ids) |
| `part` | `number` | an index into `Scene.parts` |
| `transform` | [`Mat4`](#mat4) | from the part's coordinates to the component's (or the scene's, for a root part); rigid |
| `material?` | `number` | an index into `Scene.materials`: this placement's colour |
| `visible?` | `boolean` | `false`: hidden (STEP: an invisible style) |
| `name?` | `string` | the placement's own name where it places a leaf product (STEP: its occurrence's) |
| `sources?` | [`SourceId`](#sourceid)`[]` | the placement's sources (STEP: its `NEXT_ASSEMBLY_USAGE_OCCURRENCE`) |
| `properties?` | [`Properties`](#properties) | the placement's metadata |
| `persistentId?` | `string` | an id the file means to keep across its revisions (3MF's production UUID, our own files' node id), as written; what matching a revision's nodes pairs first after the same bytes; exporters don't write it |
| `occurrenceId?` | `string` | the file's own id for this use (STEP: its `NEXT_ASSEMBLY_USAGE_OCCURRENCE`'s `id`), as written; not promised to stay across revisions; exporters don't write it |
| `product?` | [`Product`](#product) | the leaf product it places, where the source has one |

#### `Product`

A leaf product, as a [part reference](#partref) places it: what its component would have held besides the part (a component whose only content is one part is no component of its own: `leafParts`).

| Field | Type | What |
|---|---|---|
| `name` | `string` | the product's name |
| `sources` | [`SourceId`](#sourceid)`[]` | where it came from (STEP: its product definition) |
| `properties` | [`Properties`](#properties) | its metadata (part number, life-cycle stage, ...) |

#### `ExternalReference`

A [component](#component)'s geometry in another file.

| Field | Type | What |
|---|---|---|
| `uri` | `string` | the referenced file as the source names it (often a bare file name, relative to the source file) |
| `format?` | `string` | its format, where the source says |

#### `InstanceOverride`

A change to one instance in the expanded tree: with `ref`, only that part reference of the component at `path` changes (so what a format says per placed part round-trips exactly); without, everything beneath.

| Field | Type | What |
|---|---|---|
| `path` | `number[]` | the instance, by indices from the root: into `Scene.roots`, then into each component's `children`; empty, with `ref`, for a root part |
| `ref?` | `number` | only this part reference: an index into the `parts` of the component at `path` (or, with an empty `path`, into `Scene.rootParts`) |
| `material?` | `number` | an index into `Scene.materials`: the instance's colour |
| `visible?` | `boolean` | the instance shown or hidden |
| `faceMaterials?` | `{ part: number; face: number; material: number }[]` | colours of single faces of the instance's parts: `part` an index into `Scene.parts`, `face` a face id, `material` an index into `Scene.materials` (STEP's context-dependent overriding styles on faces) |
| `sources` | [`SourceId`](#sourceid)`[]` | where it came from |

#### `Part`

One shape representation with geometry: the unit of tessellation and caching. A product spanning several representations has several part references. A part holds exact geometry (`brep`), meshes (`meshesFromFile`, and the slots for each purpose), or both; curves and points alone are a mesh with no triangles; a part with neither is empty. A part with a B-rep is tessellated whatever file meshes it has.

| Field | Type | What |
|---|---|---|
| `id?` | `number` | its [node id](#node-ids) |
| `name` | `string` | its name |
| `sources` | [`SourceId`](#sourceid)`[]` | where it came from (STEP: its shape representation) |
| `properties` | [`Properties`](#properties) | its metadata |
| `persistentId?` | `string` | an id the file means to keep across its revisions (3MF's production UUID, our own files' node id), as written; what matching a revision's nodes pairs first after the same bytes; exporters don't write it |
| `detailIdsKept?` | `boolean` | whether its details' ids (its file meshes' faces', edges', curves', points') are its file's own and kept across our writes (our own files' with their extras), so the same id in a revision is the same detail; absent where they are numbered in the file's order, which a revision can change; exporters don't write it |
| `origin` | [`Vec3`](#vec3) | a point near its geometry, in its coordinates, subtracted from its meshes' positions (tessellators subtract it before converting to `Float32`) |
| `material?` | `number` | an index into `Scene.materials`: the part's colour |
| `faceMaterials?` | `{ face: number; material: number }[]` | colours of single faces, over `material`: `face` a face id (STEP: an `ADVANCED_FACE`'s), `material` an index into `Scene.materials` |
| `closed?` | `boolean` | whether its faces bound solids as the source states it (STEP: every face in a closed shell; false if any is in an open shell); absent where the source doesn't say (faces in no shell, tessellated faces, meshes). What a section can be capped on |
| `brep?` | [`Brep`](#brep) | its exact geometry |
| `meshesFromFile?` | [`Mesh`](#mesh)`[]` | every mesh the importer read for it (each `provenance` `'file'`) |
| `meshForRendering?`, `meshForManufacturing?`, `meshForAnalysis?`, `meshForExport?` | [`Mesh`](#mesh) | its mesh for each purpose: one of `meshesFromFile`, or one a tessellator made (`provenance` `'tessellated'`, with `tessParams`); `tessellateScene` writes its target's slot (`TARGET_SLOTS`, target to slot, which `chooseFileMeshes` fills too; and `meshForExport` with `forExport`), and clears it where the part fails, so no older mesh stands for the run's; `sceneProblems` checks each is a tessellated mesh or one of `meshesFromFile` (`slotMesh`) |
| `measures?` | [`Measures`](#measures) | its faces' areas and perimeters on the exact geometry, which its meshes are judged by; kept when the B-rep isn't (read back from our extras) |
| `stretched?` | `{ stretch: Mat4; of?: number }` | a placement's mirror, scale or shear baked into it (`rigid.ts`): `stretch` the [`Mat4`](#mat4) applied about the part's coordinates' origin (no translation), `of` the index of the part it's a copy of where that one is placed too; absent where the part was only scaled evenly (a conversion, such as a file's unit). `stretchWords` names it (mirrored, scaled, scaled unevenly, sheared); `describeStretched(scene)` counts a scene's (`1 mirrored, 1 sheared`) |
| `work?` | `{ heal?: WorkSpan; mesh?: WorkSpan }` | the last healing's and meshing's time on it ([`WorkSpan`](#workspan)s, summed by `workTimes`); not part of any output (it changes with the host's load) |

#### `Brep`

A [part](#part)'s exact geometry: its B-rep model, parsed at import into one buffer, which backends mesh and exporters write. Nothing in it refers to the source file. What the model holds (geometry, topology, ids, tolerances) is documented with [`@ncotb/cad-brep`](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md).

| Field | Type | What |
|---|---|---|
| `model` | `BrepData` ([cad-brep](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md#the-buffer)) | the model: Part 42's parameterizations, millimetres, radians, no transforms |
| `analysis?` | `BrepAnalysis` ([cad-brep](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md#usage)) | the model's analysis buffer (what was measured of it and where each value came from), where healing (cad-heal's `healScene`) made one of the healed model. Tied to `model` by its hash: whatever replaces `model` must replace or drop it (a rigid copy drops it) |
| `healMs?` | `number` | how long the healing that made the model took, milliseconds of wall time in the thread or worker it healed in; present exactly where cad-brep's `healingOf(model, analysis)` says the model is a healed one (a healing row whose fixes aren't 0), kept where healing it again fails elsewhere or gives it back as it was; not part of the model (it changes with the host's load) |
| `vertexBox?` | [`Box`](#box) | the box of its vertices (STEP: its `VERTEX_POINT`s, else all its points), in its coordinates: no bound (curved faces bulge past their vertices), an estimate of where the part is before it's meshed |

#### `Measures`

A [part](#part)'s measures on its exact geometry.

| Field | Type | What |
|---|---|---|
| `by` | `string` | who measured: a backend's name and version, with `the area oracle's for N faces` where the oracle replaced some, or `source` for a file that stated them |
| `faces` | `Map<number, FaceMeasures>` | each face's [`FaceMeasures`](#facemeasures), by face id (as `Mesh.faces` and `faceMaterials` are keyed) |
| `sourceBrepHash?` | `string` | the model (with its analysis) the measures are of: a part's file meshes are judged against its unhealed model, a tessellation made from the healed one; absent where not known |

#### `FaceMeasures`

One face's measures, in millimetres, summed over the pieces a backend's healing split it into.

| Field | Type | What |
|---|---|---|
| `area` | `number` | its surface area, mm^2 |
| `perimeter` | `number` | its boundary's length, mm (every edge of every loop, a seam twice) |
| `valid` | `boolean` | whether the measuring backend found its geometry sound (OCCT: `BRepCheck_Analyzer`); false, not to be trusted |
| `uses?` | `number` | how many times it's meshed, where more than once: a face several shells use (AP209's solids sharing faces) is meshed once in each under its one id, so its triangles are judged against `area` times this |
| `oracle?` | `{ area: number; error: number }` | the area oracle's area and its error estimate (mm^2), where it trusts the face: what a user is shown beside `area` ([The area oracle](#the-area-oracle)) |

#### `WorkSpan`

A [part](#part)'s time in one phase (healing or meshing), on this thread's `performance.now()`.

| Field | Type | What |
|---|---|---|
| `startMs` | `number` | when its first job began |
| `endMs` | `number` | when it was done |
| `ms` | `number` | the time it took: from when a worker took each of its jobs to the job's end (not its time waiting in a queue), plus its time on this thread (a backend run here, `tessellateScene`'s own work on its result) |

#### `MeshedBy`

Whose triangles a result's faces have, where `FallbackTessellator` made it (`TessellationResult.meshedBy`; tessellateScene says it on the mesh as `facesFromFallback`, and the backends in `tessParams`).

| Field | Type | What |
|---|---|---|
| `primary` | `string` | the primary backend's name |
| `fallback` | `string` | the fallback backend's name |
| `faces` | `number[]` | the faces whose mesh is the fallback's, by id, ascending |
| `whole?` | `true` | the fallback's whole result was taken (its faces with triangles all listed) |

#### `FaceRecords`

Each face's triage record ([Target criteria](#target-criteria): each column says the criterion it's for, in italics), a row per face id, a column per value so a worker can transfer them. Counts and lengths in the request's units, angles in radians; NaN or -1 where absent. `RECORDS_VERSION` is the layout's version.

| Field | Type | What |
|---|---|---|
| `entityId` | `Uint32Array` | each row's face id |
| `partSize` | `number` | `crit-longest-edge`'s reference: the part's size (cad-geom's `partSize`); NaN where unknown |
| `triangles` | `Uint32Array` | `crit-complete`, `crit-triangles`: its triangles, degenerate ones included |
| `degenerate` | `Uint32Array` | `crit-degenerate`: its triangles with two corners at one position |
| `overusedEdges` | `Uint32Array` | `crit-manifold` (within the face): its mesh edges, welded by position, used three times or more |
| `misorientedEdges` | `Uint32Array` | `crit-manifold` (within the face): its mesh edges, welded by position, used twice the same way |
| `openEdges` | `Uint32Array` | `crit-manifold` (within the face): its mesh edges used once (its boundary, or holes) |
| `holeEdges` | `Int32Array` | `crit-manifold` (within the face): of those, the ones on no B-rep edge's polyline (a hole); -1 where the result has no edges |
| `nonManifoldVertices` | `Uint32Array` | `crit-manifold` (within the face, where it's an error): its vertices, by the mesh's vertex classes (`splitOf`; by position and fan where it has none), whose triangles in the face form more than one fan (`fansOf`: corners at a vertex are one fan where their triangles share an edge there) and at which the part's whole mesh does too (a face wrapping round a vertex, the gaps between its fans filled by its neighbours, is manifold there and not counted) |
| `area` | `Float64Array` | `crit-area`: its mesh's area |
| `oracleArea` | `Float64Array` | `crit-area`: the area oracle's area, times its shells' uses; NaN where it trusts none |
| `areaClass` | `Uint8Array` | `crit-area`: an [`AREA`](#area) class |
| `tolerance` | `Float64Array` | `crit-distance`'s face tolerance (tess-kerne's: the part's uncertainty, else 1e-5, at least 1e-9 x its vertices' box, widened by the face's own); NaN without the model |
| `maxSurfaceDeflectionMillimeters` | `Float64Array` | `crit-distance`: its largest distance from the surface, millimetres, as `deflectionCheck` says (NaN where it has no value) |
| `deflectionCheck` | `Uint8Array` | `crit-distance`: a [`CHECK`](#check): how `maxSurfaceDeflectionMillimeters` was found |
| `maxSurfaceAngleDeviationDegrees` | `Float64Array` | `crit-angle`: its largest angle between facet and surface normals, degrees, as `surfaceAngleCheck` says (NaN where it has no value) |
| `surfaceAngleCheck` | `Uint8Array` | `crit-angle`: a [`CHECK`](#check) |
| `angleExcludedTriangles` | `Uint32Array` | `crit-angle`: the triangles the angle rule leaves out of the angle (below the refinement floor, pole and apex fans, by a fold, unresolved in float32, uncertain under the rounding bound, and the like), counted apart and not judged, as tess-kerne's measure (`reported`'s `angleExcluded`) or the mesh judge (`MeshJudgement.angleExcluded`, a face in pieces its pieces' summed) gives them; 0 where neither counts them |
| `turned` | `Int32Array` | `crit-turned`: facets turned against the mean of their corners' shipped normals; -1 without normals |
| `folds` | `Uint32Array` | `crit-folds`: pairs of its triangles sharing an edge, wound consistently across it, whose facets face away from each other (normals more than 90 degrees apart) |
| `foldArea` | `Float64Array` | `crit-folds`: the area of the smaller triangle of each fold (each triangle once) |
| `minAngle` | `Float64Array` | `crit-smallest-angle`: its smallest triangle angle, radians (triage compares it with the limit in effect) |
| `longestEdge` | `Float64Array` | `crit-longest-edge`: its longest edge |
| `unsewnEdges` | `Int32Array` | `crit-manifold` (sewn): its mesh edges on a model edge not shared exactly with that edge's other uses once joined; -1 where not joined |
| `pinchedVertices` | `Uint32Array` | `crit-manifold` (across faces, where it's an error): its vertices at which the part's whole mesh, by its vertex classes, forms more than one fan where the face's own triangles form one (a shell pinched at a point, or touching shells' fans in one class); measured as shipped, again once joined |
| `misorientedAcrossEdges` | `Int32Array` | `crit-manifold` (across faces, where it's an error): its mesh edges over the model's closed shells that it and another face both use the same way (a face wound against its neighbours), counted on every face using each (an edge can't tell which of its faces is wrong); measured once the result is tidied (joined, filled, oriented), -1 where it isn't |
| `orientation` | `Uint8Array` | `crit-oriented`: an [`ORIENTATION`](#orientation), where the result is joined and oriented |
| `filled` | `Uint8Array` | `crit-complete`: 1 where only the sliver fill meshed the face (no backend did), its row then measured on the filled mesh; 0 otherwise |
| `edges?` | [`EdgeRecords`](#edgerecords) | `crit-edge-distance`: the model's edges' records; absent where not recorded (STEP's text form doesn't carry them), so the criterion is unchecked |

**In files** (`mesh-records.ts`), a mesh's records (`MeshRecords`: its `tessParams`, `statedAccuracy`, `faceTriageRecords`, `facesFromFallback` and `withheldFaces`) go two ways, each read back whole or not at all. As JSON (`meshRecordsJson`, `meshRecordsFromJson`), faces and edges by id, for our glTF and 3MF extras (written only with the exporters' `meshRecords`). As text (`meshRecordsText`, `meshRecordsFromText`), for STEP, where ids change with every write: a line at a time (`kerne-mesh-records`, the text's version, `RECORDS_VERSION`, a digest, then the parameters, the columns and a row per face; no edge records, so a STEP file's meshes read back with `crit-edge-distance` unchecked), faces by a key the writer gives (their place in the file's shells), so no one string is large; the reader gives the digest it computed and how to find each key's face, and a refusal says why (`MeshRecordsRefusal`: another format or records version, another digest, a key with no face or given twice, a malformed line, the text cut short). In a STEP file the digest is of the mesh's and its B-rep's instances, so an edit to either by another system leaves the records unread and the mesh unmeasured (step-export's and step-import's `records.ts`).

#### `EdgeRecords`

`crit-edge-distance`'s records (`edgeRecords`): a row per edge id the model's faces use (an id on several rows of the model one record), columns per value. Made where the face records are (on the result as shipped, before the tidy); the join measures again the edges whose polylines it made again of the points it joined (`recordEdgesAgain`: sampled by the judge, a backend's bound no longer holding for them; unmeasured where nothing measures them); `FallbackTessellator`'s composite takes an edge only the faces taken from the fallback use from the fallback's records, one none of them uses from the primary's, and one used by both the worse of the two (`composeRecords`).

| Column | Type | What |
|---|---|---|
| `entityId` | `Uint32Array` | the edge's id |
| `segments` | `Uint32Array` | its polyline's chords in the result (its pieces' summed); 0 where the result has none |
| `tolerance` | `Float64Array` | the largest of its own tolerance, its end vertices' and the part's (as the face tolerance's part) |
| `maxEdgeDeflectionMillimeters` | `Float64Array` | the worst distance of its polyline from its 3D curve, millimetres, as `edgeDeflectionCheck` says (NaN where it has no value; 0 where not applicable) |
| `edgeDeflectionCheck` | `Uint8Array` | a [`CHECK`](#check): bounded where the backend bounds it (`TessellationResult.reportedEdges`, tess-kerne's), sampled by the mesh judge's `judgeEdges` where it doesn't, unmeasurable where the judge gives NaN, unmeasured where nothing measures it (no polyline, a judge without `judgeEdges`, `NO_MESH_JUDGE`), not applicable where the edge has no 3D curve |
| `faceStart`, `faceIds` | `Uint32Array` | the faces using each edge: row k's at `faceIds[faceStart[k]]` to `faceIds[faceStart[k + 1]]` (what the edge classes) |

#### `AREA`

[`FaceRecords`](#facerecords)`.areaClass`: the `crit-area` criterion's classes.

| Value | Name | What |
|---|---|---|
| 0 | `pass` | the mesh's area agrees with the oracle's |
| 1 | `short` | the mesh's area falls short of the oracle's (triangles missing) |
| 2 | `over` | the mesh's area exceeds the oracle's |
| 3 | `unverified` | the oracle trusts no area for the face |
| 4 | `unmeasurable` | the oracle trusts none, and the backend's own measure says the face's geometry is unsound |

#### `CHECK`

[`FaceRecords`](#facerecords)`.deflectionCheck` and `.surfaceAngleCheck`, and [`EdgeRecords`](#edgerecords)`.edgeDeflectionCheck`: how a `crit-distance`, `crit-angle` or `crit-edge-distance` value was found.

| Value | Name | What |
|---|---|---|
| 0 | `unmeasured` | nobody measured it, so it can be judged later without meshing again: a thread without a mesh judge (`NO_MESH_JUDGE`), or a check not run (a turned face's angle on an unhealed model); classed unchecked |
| 1 | `measured` | the face's worst, exactly |
| 2 | `bounded` | an upper bound on the face's worst (tess-kerne's derivative bounds): within the limit it proves a pass; classed by its value |
| 3 | `sampled` | the worst at samples, a lower bound on the face's worst: past the limit it proves a failure (the mesh judge's values; tess-kerne's where it sampled a face); the judge's `crit-distance` within the deflection may overstate (a sample's nearest point found on a farther part of the surface), never past it |
| 4 | `unmeasurable` | a measurement was tried and can't be made (no evaluable surface, every sample at a pole; the judge refusing the face); classed unchecked |
| 5 | `notApplicable` | no triangles (`crit-complete` judges the face), or no B-rep (the mesh is the shape: the value 0 by definition, not measured); classed passed |

Read whether a check carries its value with `hasValue(check)` (measured, bounded, sampled or not applicable), never by one code.

#### `ORIENTATION`

[`FaceRecords`](#facerecords)`.orientation`: the `crit-oriented` criterion.

| Value | Name | What |
|---|---|---|
| 0 | `asShipped` | as the backend shipped it (judged right, or not judged) |
| 1 | `turned` | turned over by the host's orientation pass (`orientResult`) |

#### `TessellationParameters`

What a tessellated [mesh](#mesh) was made with (`Mesh.tessParams`). Degrees as a setting gives them: radians rounded to 12 significant digits, so 15 reads back as 15. Not what the target derives (its longest edge, stretch caps and budgets), the timeout, nor the cap ceiling and memory budget (a mesh cache store's parameters).

| Field | Type | What |
|---|---|---|
| `primaryBackend`, `fallbackBackend?` | `string` | the backends by their `TessellatorInfo` name (`tess-kerne`, `occt`, `smlib`); no fallback: none |
| `primaryBackendVersion`, `fallbackBackendVersion?` | `string` | their versions (`TessellatorInfo.version`, a fallback's from `TessellatorInfo.backends`) |
| `target` | `TargetName` | the target it was made for |
| `deflectionLimitMillimeters` | `number` | the linear deflection asked (before the target's floor) |
| `surfaceAngleLimitDegrees`, `edgeAngleLimitDegrees` | `number` | the angular deflections asked, of faces and of edges |
| `minTriCornerLimitDegrees` | `number` | the smallest triangle angle asked (the target's, unless given) |
| `keepFailingFaces` | `boolean` | whether faces in error were kept rather than withheld |
| `octNormals?` | `true` | its normals stored as oct16 (`Mesh.octNormals`); absent: as floats |
| `positionStep?` | `number` | its positions' grid step in millimetres (`Mesh.quantization`); absent: floats. Its records were measured before the grid: `positionError(tessParams)` (sqrt(3)/2 x the step, 0 when absent) is what a reader adds to their distances |

#### `Mesh`

A triangle mesh, with any wireframe edges, curves and points, in the [part](#part)'s coordinates minus `origin`. Ranges (`start`, `count`) count indices into `indices` for faces, and points (3 numbers each) into their position array for the rest; a range's `source` is a face's or edge's id, null where unknown.

| Field | Type | What |
|---|---|---|
| `origin` | [`Vec3`](#vec3) | subtracted from every position |
| `provenance?` | `'file' \| 'tessellated'` | read from the part's file, or made from its B-rep by a tessellator; absent where not said (a mesh made by hand) |
| `tessParams?` | [`TessellationParameters`](#tessellationparameters) | what it was made with: present on every tessellated mesh; on a file mesh, where its file recorded them (our own export read back: our extras, STEP's records), else absent; on no other (`sceneProblems`' `tessParams`) |
| `sourceBrepHash?` | `string` | the B-rep model and analysis it was made from (a file mesh judged against a model: those), as `sourceBrepHash` hashes them (SHA-256 over the model buffer's digest then the analysis buffer's): `tessellateScene` sets it on every mesh it makes, from the result's own (a pool's worker hashes a `cad-brep` request's model and analysis) or hashed on its own thread where the result has none; absent where there's no B-rep or it isn't known |
| `faceTriageRecords?` | [`FaceRecords`](#facerecords) | its faces' triage records, where they were made (`tessellateScene`'s `records`, on with a target: [Targets](#targets-judging-meshes-and-the-fallback-triage)) |
| `facesFromFallback?` | `'all' \| number[]` | the faces whose triangles the fallback made, by id ascending, or `'all'` for its whole result; absent: none |
| `withheldFaces?` | `number[]` | the faces withheld from it, in error under its target (their records kept), by id |
| `expectedFrom?` | `'reported' \| 'counted' \| 'none'` | where the expected counts its faces were triaged by came from (`TriageOutput`'s: the backend's reported counts, counted for triage, or none): set by `tessellateScene` on a mesh it triaged; absent where it wasn't |
| `statedAccuracy?` | `{ chordal?: number; angular?: number }` | a file mesh's accuracy as its source states it (STEP's chordal deviation, millimetres, and angular deviation, degrees): shown, never deciding anything |
| `box?` | [`Box`](#box) | the box of everything it draws, in its own coordinates (the positions' frame); none if it draws nothing |
| `positions?` | `Float32Array` | 3 numbers a vertex; absent where `quantizedPositions` holds them (read either as floats with `floatPositions`) |
| `quantizedPositions?`, `quantization?` | `Uint16Array`, `{ min: Vec3; step: number }` | a thin mesh's positions: 3 grid numbers a vertex, a position `min + q * step` (one step for all three axes) |
| `normals?` | `Float32Array` | 3 numbers a vertex: its normal |
| `octNormals?` | `Int8Array` | a thin mesh's normals: 2 numbers a vertex, oct16 (`octDecode`; `floatNormals` reads either) |
| `indices` | `Uint16Array \| Uint32Array` | 3 a triangle; 16 bits only where every vertex fits (`wideIndices` gives 32) |
| `splitOf?` | `Uint32Array` | which vertices are one point: vertex i is a split of `splitOf[i]`, its class's smallest index; every vertex of a class has the same position (float32 bits, -0 and 0 one) and may differ in every other attribute; absent where `splitOfBy` is present and no vertex is a split of another. Where shells touch at a point (or a shell is pinched there), each fan of triangles at it is its own class: the mesh topologically manifold with coincident positions, the touching geometric incidence (`fansOf` finds a merged mesh's vertices of more than one fan) |
| `splitOfBy?` | `'topology' \| 'position'` | how the classes were made: from the model's topology (its edges' and vertices' samples), or by welding exact positions; absent (with `splitOf`): unknown. A file mesh has them from its file where the file says which vertices are one point (3MF's one vertex per point: `topology`), else welded by position once, at import (`classesByPosition`: glTF, AP242 tessellated). `topologyProblems(mesh)` judges closure on the merged indices (`mergedIndices`), and `checkSplitOf` the classes themselves (split.ts) |
| `faces` | `{ source: number \| null; start: number; count: number }[]` | index ranges per face, partitioning `indices`; a face may repeat |
| `edgePositions?` | `Float32Array` | the B-rep's edges' polylines, all concatenated |
| `edges?` | `{ source: number \| null; start: number; count: number; kind: EdgeKind; dihedral?: number }[]` | each edge's points in `edgePositions`: `kind` its [`EdgeKind`](#edgekind), `dihedral` for a shared edge the largest angle between the two faces' normals along it (radians) |
| `curvePositions?` | `Float32Array` | wireframe curves' polylines (not faces' edges: STEP's geometric sets' and wireframe models' curves), all concatenated |
| `curves?` | `{ source: number \| null; start: number; count: number }[]` | each curve's points in `curvePositions`; a curve may repeat |
| `points?` | `Float32Array` | isolated points |
| `pointSources?` | `(number \| null)[]` | each point's source id, or null |
| `faceOutlinePositions?` | `Float32Array` | outlines of faces that failed to mesh, from the backend (a failed piece's edges) or else the B-rep model (`faceOutlines`, below): polylines, all concatenated |
| `faceOutlines?` | `{ source: number; start: number; count: number }[]` | each outline's points in `faceOutlinePositions`, one or more a face (its edges) |
| `defectFaces?` | `number[]` | the faces at a defect that keeps the mesh from being a closed, oriented manifold over its model's closed shells (those the shell check names, then those along the open edges it counts), for consumers that mark them; none if it is one, or wasn't checked |
| `defectEdgePositions?` | `Float32Array` | those defects' mesh edges (used once, twice the same way, or more than twice) as segments, 6 numbers each (its two ends) |

#### `EdgeKind`

A [`Mesh`](#mesh) edge's kind.

| Value | What |
|---|---|
| `'shared'` | between two faces |
| `'seam'` | a face's seam: used twice by one face, along a closed surface's period line |
| `'free'` | used by one face only (an open boundary) |
| `'degenerate'` | collapsed to a point (at a pole or apex) |

#### `Material`

A colour, referred to by index from components, part references, parts and instance overrides.

| Field | Type | What |
|---|---|---|
| `id?` | `number` | its [node id](#node-ids) |
| `name?` | `string` | its name |
| `color` | [`Vec3`](#vec3) | RGB in [0, 1], sRGB (STEP's colours are; glTF's linear factors are converted on reading) |
| `opacity` | `number` | 1 opaque, 0 invisible |
| `sources` | [`SourceId`](#sourceid)`[]` | where it came from |

#### `Layer`

A named group of parts and faces (STEP's presentation layers).

| Field | Type | What |
|---|---|---|
| `id?` | `number` | its [node id](#node-ids) |
| `name` | `string` | its name |
| `description?` | `string` | its description |
| `visible` | `boolean` | whether it's shown |
| `parts` | `number[]` | whole parts, by index into `Scene.parts` |
| `faces` | `{ part: number; face: number }[]` | single faces: `part` an index into `Scene.parts`, `face` a face id |
| `sources` | [`SourceId`](#sourceid)`[]` | where it came from |

#### `SourceId`

Where something came from.

| Field | Type | What |
|---|---|---|
| `format` | `string` | the source format (`'step'`, ...) |
| `id` | `number` | an id in it (a STEP instance number) |

#### `Diagnostic`

What an importer, `tessellateScene` or a pass says. Problems in input are diagnostics, never throws: importers and `tessellateScene` return them (and importers put theirs in `Scene.diagnostics`); a throw is a caller's bug.

| Field | Type | What |
|---|---|---|
| `severity` | `'error' \| 'warning' \| 'info'` | how bad |
| `message` | `string` | for people, made from `data` by the code's builder; never read by logic |
| `source?` | [`SourceId`](#sourceid) | what it's about |
| `code` | [`DiagnosticCode`](#diagnosticcode) | what it says, for code |
| `data` | `DiagnosticData[DiagnosticCode]` | the code's data, typed by its code ([`DiagnosticCode`](#diagnosticcode)'s Data; `hasCode` narrows it) |

**Codes and data** (`codes.ts`): every diagnostic has a `code` (`DiagnosticCode`, namespaced: `mesh.*` for what a mesh lacks or what was done to it (`mesh.facesFailed`, `mesh.openEdges`, `mesh.notManifold`, `mesh.joined`, `mesh.filled`, ...), `face.verdict` and `face.noTriangles` for a face judged under a target, `target.summary` for the part's count by criterion, `fallback.*` for what the fallback backend did (the primary's problems as `MeshProblem`s by kind, `problemsWords` their words), `tessellation.failed` for a part whose request threw (`Thrown`: its message, and a `PoolError`'s or `TessellationError`'s `errorCode` and `timeoutMs`, `thrownData`), `smlib.*` and `occt.*` for kerne-smlib's and kerne-occt's own (`occt.printed` a message OCCT printed), `pool.*` for the worker pool's, `heal.*` for healing's (`heal-codes.ts`), `import.*` for the importers' (`import-codes.ts`: `import.brep` a part's B-rep problems by kind with a count and the first ids, `import.tessellated`, `import.styleByContext`, ...), `export.*` for the exporters' (`export-codes.ts`: `export.stepWrite` a problem the STEP writer met in a part's B-rep model by kind, with its count, all its ids, and the part or the tessellator that said it; `export.partNotWritten`, `export.topWrapped`, `export.notManifold` a part 3MF can't hold as a model object (its `ManifoldProblem`s), ...), `kerne.*` for tess-kerne's own (`kerne-codes.ts`: `kerne.refused`, `kerne.fanned`, `kerne.overBudget`, ..., each the faces, curves or edges with the run's figures, as `result.kerne` holds them)) and `data` typed by it (`DiagnosticData[code]`: whole lists, never only the first few a message names), and its `message` is made from the data by the code's builder (`DIAGNOSTIC_MESSAGES`, `messageOf(code, data)`, `coded(severity, code, data)`), the one wording every producer gives. Nothing decides anything by reading a message, not even a test or a stopgap: a consumer tests `code` (`hasCode(d, code)` narrows `data`) and reads `data`, and a fact a consumer needs goes into its code's data. step-parser's `Diagnostic` (`StepDiagnosticCode`, `step.`) and cad-brep's `BrepDiagnostic` (`BrepDiagnosticCode`, `brep.`) have the same fields, `code` and `data` required in all three, so a producer without them doesn't typecheck. `idsNamed(d)` gives the entities a diagnostic names (`Named`: a `NamedKind`, face, edge, coedge, vertex, shell, curve, surface, point, item, ..., or `entity` where the data don't say, and an id), from its data by one extractor per code (`named.ts`, a record a new code can't typecheck without), through the diagnostics it carries (`import.brep`'s and `import.brepStretched`'s cad-brep ones, `import.step`'s, a `said` problem's): each once, whole where the data are (the message may name only the first few), ids 0 none; for a viewer to select or list them. Ids are the part's B-rep ids, for the importers' codes the file's instance ids.

#### `DiagnosticCode`

What a [`Diagnostic`](#diagnostic) says, for code: each code, the type of its `data` (`DiagnosticData[code]`), and what it means, as `src/codes.ts`, `src/heal-codes.ts`, `src/import-codes.ts` and `src/export-codes.ts` declare them, in that order. The table is generated from those declarations (`node packages/cad-scene/gen/codes-table.ts`; `test/codes-table.test.ts` fails when it's stale). step-parser's codes (`step.*`) and cad-brep's (`brep.*`) are their packages'.

<!-- diagnostic codes: generated by gen/codes-table.ts -->

| Code | Data | What |
|---|---|---|
| `mesh.facesFailed` | `{ count: number; faces: number[] }` | Faces that failed to mesh: `count` of them, `faces` the ids known (every one, or fewer where a backend only counts, none where it gives no ids). |
| `mesh.openEdges` | `{ count: number; edges?: number[] }` | A mesh open along `count` model edges, `edges` their ids where known. |
| `mesh.notManifold` | `{ open: number; misoriented: number; nonManifold: number; vertices: number; faces: number[]; edges: DefectEdgeUse[]; apart?: number }` | A mesh not a closed, oriented manifold over its closed shells: its mesh edges used once, used twice the same way and used more than twice, its vertices whose triangles aren't one fan, the faces at them (ids, most first), and the edges used twice the same way or more than twice; `apart`, where any, the open edges closed by position but not by the mesh's vertex classes (the model's topology: faces whose points only coincide). |
| `mesh.causes` | `{ causes: FaceCause[] }` | Each face that failed to mesh, with its status and cause (tess-kerne's). |
| `mesh.keptDefects` | `{ defects: FaceDefect[] }` | Each face kept with defects (tess-kerne's keepDefects). |
| `mesh.joined` | `{ edges: number[] }` | Model edges joined exactly (joinResult): `edges` their ids. |
| `mesh.zipped` | `{ edges: number[]; faces: number[] }` | Model edges zipped (zipResult): `edges` their ids, `faces` the faces from the other backend made again. |
| `mesh.manyFaces` | `{ edges: { edge: number; polylines: number; gap: number }[] }` | Open edges of three or more faces not zipped, each with its polylines and how far apart they are. |
| `mesh.filled` | `{ faces: number[]; wide: number[]; folded: number[] }` | Faces no backend meshed, filled (fillResult): `faces` all of them, `wide` those wider than the deflection filled as narrower than their tolerance, `folded` those whose fill has a triangle turned over. |
| `mesh.turned` | `{ shells: (number \| null)[]; healed?: string }` | Solids' shells facing into the material, turned over in the mesh (orientResult): their ids (null for a shell without one), and `healed`, the backend whose mesh was against the healed model's orientation, where healing oriented them. |
| `mesh.shellsTurned` | `{ count: number }` | Closed shells of a mesh turned over (orientShells: inside out, inside no other shell). |
| `mesh.degenerate` | `{ count: number }` | Degenerate triangles dropped. |
| `mesh.areaOff` | `{ faces: number[] }` | Faces meshed short of or over their measured areas. |
| `mesh.measuresReplaced` | `{ count: number; beyond: number }` | Faces' measured areas replaced by the area oracle's, the backend's more than `beyond` (a fraction) off. |
| `mesh.wiresMissing` | `{ curves: number[]; points: number[]; backend: string }` | The model's wireframe curves and points a backend's result left out. |
| `mesh.partFailed` | `{ backend: string; kind: string; reason: string }` | A part a backend failed whole: `kind` the backend's own class of failure, `reason` in words. |
| `mesh.timeLimitRaised` | `{ backend: string; fromMs: number; toMs: number; cpu: boolean; expected: number; msPerTriangle: number }` | A part's time limit in a backend's worker raised for its expected triangles (`expected`, at `msPerTriangle` each, the target's): from `fromMs` to `toMs` (`cpu`: of the worker thread's CPU time, the wall limit raised in step; else of wall time). |
| `build.warning` | `{ builder: string; kind: string; left?: string; entity?: string; ids: number[]; fields?: Record<string, string \| number>; reason: string }` | A backend's builder's warning (kerne-smlib's, kerne-occt's): `kind` the builder's own, `left` what it left out (SMLib's), `entity` what it's of (OCCT's), `ids` those entities' ids, `fields` the kind's own (a curve's or surface's kind, a status), `reason` in words (the backend's table, from the rest). |
| `mesh.outlineFailed` | `Thrown` | Outlining the faces that failed to mesh threw: its error (Thrown); the mesh kept without outlines. |
| `tessellation.failed` | `Thrown` | A part's tessellation threw (a backend's failure or time limit): its error (Thrown). |
| `tessellation.brepRefused` | `{ count: number; backend: string; formats: string[] }` | B-rep parts not meshed: the backend doesn't take B-rep models, only `formats`. |
| `target.partsFailing` | `{ target: string; parts: { part: number; id?: number }[]; written: boolean; meshes?: boolean }` | Parts failing an export's target (applyFailing): each part and its source id where it has one; `written` false where the export is refused (nothing written), else `meshes` whether they're written with their meshes (else without). |
| `pool.oracleFailed` | `{ error: string }` | The area oracle (cad-oracle) failed to load in a worker, cad-scene's used instead (kerne-workers): its error. |
| `appearance.malformed` | `{ at: string; reason: 'json' \| 'notAppearance' \| 'notList' \| 'type' \| 'range' \| 'unknown' }` | An appearance file not read (appearance.ts's readAppearance): where (`at`: a field's place, `overrides[2].alpha`; empty for the whole text) and why: not JSON, not an appearance file, its overrides not a list, a value of the wrong type or out of range, a field it doesn't have. |
| `appearance.version` | `{ version: string; supported: number[] }` | An appearance file of another version than those read. |
| `appearance.otherModel` | `{ name?: string }` | An appearance file made on another model than the one it's applied to (another SHA-256, or without one another name): the file's model's name, where it says one. |
| `appearance.noMatch` | `{ key: string }` | An appearance override's key naming no node of the scene: its override left out. |
| `appearance.firstOfSeveral` | `{ key: string; segment: string; count: number }` | A key's bare name (`segment`) naming the first of `count` siblings of that name: written by hand, it may mean another. |
| `appearance.unwritable` | `{ what: 'faceHidden' \| 'triangleEdges'; count: number }` | What the export's formats can't say: faces hidden in a placement still shown (`count` of them), triangle edges drawn. |
| `pool.recordInputsFailed` | `{ error: string }` | The triage records' inputs (part size, expected counts) couldn't be measured, in a worker (kerne-workers) or, for records tessellateScene measures itself, on the calling thread. |
| `pool.judgeFailed` | `{ error: string }` | A file mesh's judging (judgeFileMeshes) failed or timed out: the mesh left without records, its error. |
| `pool.measureFailed` | `{ error: string; code?: string }` | A part's measures not made without meshing (measureScene): the error, and its code where it has one. |
| `face.verdict` | `{ face: number; target: TargetWords; error: boolean; by: string; findings: CriterionFinding[]; fallback?: { by: string; criteria: Criterion[] }; kept?: true }` | A face judged under a target: why (its findings), whose mesh, and how the fallback's mesh of it fails too. |
| `face.noTriangles` | `{ face: number; by: string[]; fallback?: { by: string; criteria: Criterion[] }; target: TargetWords }` | A face without triangles under a target: who didn't mesh it, and how the fallback's mesh of it fails. |
| `target.summary` | `{ target: TargetWords; withheld: number[]; kept?: number[]; warned: number[]; errors: CriterionFaces[]; warnings: CriterionFaces[] }` | A part's faces in error under a target (withheld, or with keepFailingFaces `kept` in the mesh) and warned of, counted by criterion. |
| `fallback.part` | `{ primary: string; fallback: string; problems?: MeshProblem[]; wires?: MissingWires }` | A part meshed by the fallback backend: `problems` what was wrong with the primary's mesh (its verdict's), `wires` the wireframe curves and points the primary left out. |
| `fallback.faces` | `{ primary: string; fallback: string; target: string; problems: MeshProblem[]; faces: number[] }` | Faces meshed by the fallback backend under a target. |
| `fallback.wire` | `{ kind: 'curve' \| 'point'; id: number; primary: string; fallback: string }` | A wireframe curve or point the primary left out, meshed by the fallback backend. |
| `fallback.noBetter` | `{ primary: string; fallback: string; problems: MeshProblem[]; target: string }` | The fallback backend did no better, so the primary's mesh is kept: the fallback's problems, under a target. |
| `fallback.failedToo` | `{ fallback: string } & Thrown` | The fallback backend's request threw too: its error (Thrown). |
| `smlib.retried` | `{ retried: number; improved: number }` | Faces SMLib meshed badly in their shells, meshed again alone, `improved` of them better so (kerne-smlib). |
| `smlib.folded` | `{ count: number }` | Triangles SMLib made twice or folded back on themselves, removed (kerne-smlib). |
| `smlib.nativeUnavailable` | `{ kind: 'missing' \| 'loadFailed' \| 'apiVersion' \| 'notNode'; file: string; reason: string }` | The native build was asked for (runAs 'native', or a `native` file given) and not loaded, or by default its file was there and it failed to load or is of another API version, so the WebAssembly module meshes (kerne-smlib): no binary for this platform, one that failed to load (`reason`, the loader's words), one of another API version, or not Node. |
| `smlib.memoryCoarsened` | `{ budget: number; estimate: number; from: number; to: number }` | The part's estimated memory (bytes, from tess-kerne's expected triangles) passed its memory budget, so SMLib meshed it at a coarser linear deflection, `from` -> `to` mm, its estimate there by the 1/d rule `estimate` (kerne-smlib). |
| `smlib.memoryRefused` | `{ budget: number; estimate: number; linearDeflection: number }` | The part's estimated memory passed its memory budget, by the 1/d rule, even at the coarsest linear deflection the budget allows (`linearDeflection` mm, a hundredth of the part's size, or the request's where that's coarser), its estimate there `estimate`, so SMLib meshed nothing (kerne-smlib). |
| `smlib.tessellateStatus` | `{ statuses: { status: number; count: number }[]; faces: number[] }` | SMLib's tessellator (SmApiTessellate) returned statuses other than success (kerne-smlib): each status with how many of the part's calls returned it, and the faces whose call was theirs alone (a face meshed again alone); a shell's call names no face. |
| `occt.nativeUnavailable` | `{ kind: 'missing' \| 'loadFailed' \| 'apiVersion' \| 'notNode'; file: string; reason: string }` | The native build was asked for (runAs 'native', or a `native` file given) and not loaded, or by default its file was there and it failed to load or is of another API version, so the WebAssembly module meshes (kerne-occt): no binary for this platform, one that failed to load (`reason`, the loader's words), one of another API version, or not Node. |
| `occt.printed` | `{ text: string; charsLeftOut: number }` | A message OCCT printed while meshing a part (kerne-occt), as printed less the asterisks around it: `text` what's kept of it, `charsLeftOut` how many characters past the part's limit were left out. |
| `occt.printedLeftOut` | `{ count: number }` | Messages OCCT printed past the part's limit, left out (kerne-occt). |
| `occt.facesUnmapped` | `{ count: number }` | Faces OCCT meshed that it couldn't map to a STEP entity id (kerne-occt's STEP route). |
| `occt.curvesUnmapped` | `{ count: number }` | Wireframe curves OCCT made that it couldn't map to a STEP entity id (kerne-occt's STEP route). |
| `occt.curvesNoPolygon` | `{ count: number }` | Wireframe curves OCCT failed to discretize, left out (kerne-occt). |
| `heal.facesTurned` | `{ faces: number; shells: Row[] }` | orientShells: `faces` faces of `shells` turned to agree with their shells' other faces. |
| `heal.edgeTwiceLeft` | `{ shell: Row; why: EdgeTwiceWhy }` | orientShells: a shell using an edge twice the same way, left as built. |
| `heal.sensesFlipped` | `{ faces: Row[]; inClosed: number; inSheets: number }` | orientShells: faces' senses flipped to their loops'. |
| `heal.sensesLeft` | `{ faces: Row[]; why: 'alone' \| 'refused' \| 'unconfirmed' \| 'disputed' }` | orientShells: faces whose loops run against their sense left as built, and why. |
| `heal.shellsTurned` | `{ shells: { shell: Row; by: 'both' \| 'volume' \| 'side'; volume: number }[] }` | orientShells: solids' shells facing the wrong way turned, each by what. |
| `heal.shellDisagrees` | `{ shell: Row; volume: number; side: 'outside' \| 'inside' }` | orientShells: a shell left as built, its exact volume and point classification disagreeing. |
| `heal.shellOrientedBy` | `{ shell: Row; by: 'volume'; why?: OracleWhy } \| { shell: Row; by: 'side'; why?: ShellVolumeWhy }` | orientShells: a shell oriented by one method alone, the other unsure: by the volume, point classification's why (cad-oracle's OracleWhy); by point classification, the volume's (its ShellVolumeWhy); none where not known. |
| `heal.shellShares` | `{ shell: Row }` | orientShells: a shell facing the wrong way left as built, sharing faces with another. |
| `heal.tightCaught` | `{ faces: Row[]; fit: number; tightest: number }` | pcurveTight: faces given p-curves fitted within `fit` mm, down to `tightest`. |
| `heal.tightLeft` | `{ faces: Row[]; fit: number }` | pcurveTight: faces whose loops collapse even fitted within `fit` mm, left as they are. |
| `heal.strayPoles` | `{ moves: { curve: Row; pole: number; out: number }[]; size: number; far: number; span: number }` | strayPole: poles moved onto their neighbours' common point (`far`, `span`: the rule's limits). |
| `heal.trimOvershoot` | `{ trimmed: { face: number; edges: [number, number]; vertex: number; moved: number; tails: [number, number]; tolBefore: number; tolAfter: number }[]; dropped: number }` | trimOvershoot: consecutive edges trimmed at their crossing; `dropped` uses' p-curves dropped. |
| `heal.cornerSplit` | `{ split: { vertex: number; faces: number[]; edges: number[]; moved: number[]; tails: number[]; length: number; offFaces: number; tolerance: number; tolBefore: number; tolAfter: number[] }[]; dropped: number }` | cornerSplit: vertices split at the two crossings of their crossing faces' pairs (`faces` those two, then the two joining faces the new edge runs in; `edges` each pair's two), the stretch between a new line edge; `dropped` trimmed uses' p-curves dropped. |
| `heal.looseSide` | `{ faces: Row[]; how: 'byNeighbours' \| 'againstSense' \| 'undecided' }` | looseSide: loose faces' loops reversed (by their neighbours' side, or against their sense), or left. |
| `heal.vertexSplit` | `{ split: { vertex: number; added: number; distance: number; tolerance: number; edges: number[] }[] }` | vertexSplit: vertices whose uses meet apart, given vertices of their own. |
| `heal.vertexOnEdge` | `{ touched: { kind: 'split' \| 'merged'; face: number; other: number; vertex: number; gap: number }[]; pcurvesDropped: number }` | vertexOnEdge: edges split at another loop's vertex, and vertices of two loops merged. |
| `heal.poleClose` | `{ closed: { face: number; edge: number; distances: [number, number]; offSurface: number[]; tolerance: number }[] }` | poleClose: faces closed through their pole by two lines. |
| `heal.lineOnVertices` | `{ edges: RebuiltEdge[] }` | lineOnVertices: edges whose line lay off their faces given the line through their vertices; `off` how far the old line was from the faces' surfaces (mm, sampled), `tolerance` the edge's it was past. |
| `heal.curveFromFaces` | `{ edges: RebuiltEdge[] }` | curveFromFaces: edges whose curve lay off their faces given the line or circle the two faces meet in. |
| `heal.edgeSew` | `{ sewn: { edge: number; other: number; gap: number; tolerance: number }[]; unsewn: number[]; apart: [number, number][]; joined: { body: number; bodies: number[] }[]; made: number[][]; shells: number; closed: number; solids: number }` | edgeSew: free edges sewn in pairs (`edge` kept, `other` sewn onto it, their widest gap and the tolerance it's within); edges left with several candidates (`unsewn`), pairs left whose vertices would spread past their tolerances (`apart`); sheet bodies joined (`body` kept, `bodies` joined into it), loose faces made bodies (`made`, each body's faces); how many shells re-formed, how many of them closed, how many bodies made solids. |
| `heal.surfaceFace` | `{ surfaces: number[]; faces: number[] }` | surfaceFace: bare surfaces made faces over their natural bounds for edgeSew to sew (`surfaces` their ids, `faces` the faces' ids, paired by index). |
| `heal.poleEdgeDrop` | `{ dropped: { edge: number; length: number }[]; vertices: number; removed: number[] }` | poleEdgeDrop: edges on a curve that is one point at a pole of their faces dropped, `vertices` merged, faces `removed`. |
| `heal.shortEdgeCollapse` | `{ collapsed: { edge: number; length: number }[]; vertices: number; removed: number[] }` | shortEdgeCollapse: edges shorter than the tolerance collapsed, `vertices` merged, faces `removed`. |
| `heal.loopsSettled` | `{ turned: Row[]; reversed: Row[]; alone: Row[] }` | loopSense: faces settled by their neighbours: turned, or their loops reversed (`alone`: none to tell). |
| `heal.loopsLeft` | `{ faces: Row[] }` | loopSense: faces left as built: their neighbours disagree, or none counts but every edge they share already runs the other way from the neighbours'. |
| `heal.boundsCapped` | `{ passes: number; faces: Row[] }` | loopSense: the face bounds stopped at their cap of `passes` while still settling faces; `faces` the ones beside the last settled, which the next pass would have read (healing the result may settle them). |
| `heal.loopWound` | `{ face: number; winding: number; edge: number }` | loopSense: a face whose loops wound round its surface's period, an edge taken the other way. |
| `heal.faceLeft` | `{ fix: string; face: number; why: FaceLeftWhy }` | loopSense or sliverCollapse: a face left, and why. |
| `heal.segmentJoin` | `{ face: number; loops: number; turned: number; moved: number; gap: number; tolerance: number }` | segmentJoin: a face's boundary segments joined. |
| `heal.sliverRemoved` | `{ face: number; length: number; width: number; tolerance: number; sides: [number, number]; ends: number[]; moved: number; grown: number \| null }` | sliverCollapse: a sliver face removed; `grown` its kept side's tolerance, null where not grown. |
| `heal.flatPieceDropped` | `{ faces: number[]; area: number; volume: number; tolerance: number }` | flatPieceDrop: a shell's detached closed piece dropped, every face of it on an opposite face of it within the part's tolerance and no volume: its faces (ids), area (mm^2), signed volume (mm^3), the tolerance. |
| `heal.finDropped` | `{ faces: [number, number]; root: [number, number][]; bands: number[]; width: number; moved: number; tolerance: number }` | finDrop: a fin's two faces removed (the first's root edges kept), the root's edge pairs merged (kept, merged), faces left with only edges run there and back removed with it (`bands`), the root's widest gap and the farthest an edge's end moved (mm), the tolerance. |
| `heal.finLeft` | `{ faces: [number, number]; why: FinLeftWhy }` | finDrop: a fin left, and why. |
| `heal.coincidentEdges` | `{ merged: { face: number; edges: [number, number]; length: number; distance: number; tolerance: number; grown: number \| null; onImages: boolean }[]; removed: number[]; pcurvesDropped: number; part: number }` | coincidentEdges: stretches of consecutive edges merged; `part` the part's tolerance. |
| `heal.tracesKept` | `Counted & { grown: number; worst: number }` | edgeTolerance: coedges' curves traced, given the trace's p-curve; `grown` of them with tolerances grown. |
| `heal.tracesBare` | `Counted & { why: TraceWhy }` | edgeTolerance: coedges' curves traced, left without a p-curve. |
| `heal.tracesStopped` | `Counted<StopRef>` | edgeTolerance: traces stopped before their curves' ends. |
| `heal.pcurvesMade` | `Counted & { fix: string; worst: number }` | A pcurveMissing fix: p-curves made by projecting their edges' curves. |
| `heal.pcurvesNotMade` | `Counted & { fix: string; why: PcurveWhy }` | A pcurveMissing fix: coedges left without a p-curve. |
| `heal.pcurvesOnPlane` | `Counted & { worst: number }` | pcurveMissingOnPlane: p-curves made on planes. |
| `heal.pcurvesNotOnPlane` | `Counted & { why: PcurveWhy }` | pcurveMissingOnPlane: coedges on planes left without a p-curve. |
| `heal.pcurvesReparam` | `Counted` | pcurveReparam: p-curves given their edges' curves' parameter. |
| `heal.pcurvesToRange` | `Counted` | pcurveReparam: p-curves' edges' ranges put on their domains. |
| `heal.pcurvesReparamKind` | `Counted` | pcurveReparam: p-curves of another kind not reparameterized, replaced where they can be. |
| `heal.pcurvesUndecided` | `Counted` | Written p-curves left past a side of their surfaces' domains. |
| `heal.pcurvesOnDomain` | `Counted & { fix: string; past: number; moved: number }` | A fix's p-curves put on their surfaces' domains. |
| `heal.pcurvesReplaced` | `{ replaced: number; dropped: number; worstGiven: number; worstNew: number; examples: CoedgeRef[] }` | pcurveReplace: p-curves replaced by projections, `dropped` on planes; `examples` of both. |
| `heal.pcurvesKept` | `Counted & { why: PcurveWhy }` | pcurveReplace: p-curves off their edges' curves kept. |
| `heal.pcurvesKeptSmall` | `Counted & { small: number; why: PcurveWhy }` | pcurveReplace: p-curves off their edges' curves by at most `small` mm kept. |
| `heal.tolerancesGrownSmall` | `{ growths: HealGrowth[]; within: number; factor: number; growers: string[]; afterTopology?: boolean }` | Tolerances grown within `within` mm (none an error), each to `factor` times what's measured (each growth's `startFrom`: `own`, its stated tolerance; `part`, the part's, its stated one below it; `none`, the part's, none stated); `afterTopology`, where the ends were measured again after the topology fixes. |
| `heal.tolerancesGrown` | `{ growths: HealGrowth[]; factor: number; errorRatio: number; sizeShare: number; size: number; gapFloor: number; growers: string[]; afterTopology?: boolean }` | Tolerances grown past that (`errorRatio`, `sizeShare`, `size`: the rule an error is past; `gapFloor` and `errorRatio`: the rule a growth covering a real gap is past, an error too). |
| `heal.failed` | `{ error: string; pool?: PoolErrorCode; job?: string; thrown?: { code: string } } \| { timeoutMs: number; cpu: boolean; last?: string }` | Healing a part threw (`error` its words; `pool` a worker pool's code for it, `job` the pool's job, `thrown` the code of what the job threw where it had one, as a missing module's), or its job ran out of time (`timeoutMs`; `cpu`: of CPU time; `last`: where it was said to be): the model as imported. |
| `import.danglingRefs` | `{ ids: number[] }` | References in a part's representation to instances the file doesn't define: their ids, all of them. |
| `import.noLengthUnit` | `Record<string, never>` | A part's representation without a length unit, read as millimetres. |
| `import.styleContext` | `Record<string, never>` | A context-dependent style whose context isn't a chain of occurrence placements (left out). |
| `import.brep` | `{ problem: BrepProblem; count: number; ids: number[] } \| { nestedRepaired: NestedRepaired } \| { text: string; from: { code: string; data: unknown } }` | What reading a part's B-rep model said: a problem met `count` times, the `ids` of those met at an instance (all of them; the words name the first few); an oriented edge nested in another repaired (repairNestedEdges); or a diagnostic it carries (cad-brep's builder's, step-parser's), `text` its words and `from` its code and data. |
| `import.step` | `{ text: string; code: string; data?: unknown }` | A STEP parser's diagnostic with a code (step-parser's StepDiagnosticCode), carried: its words, code and data. |
| `import.drawing` | `Record<string, never>` | A representation that is a two-dimensional drawing, not imported. |
| `import.tessellationUnread` | `{ type: string; curved: boolean }` | Tessellated geometry of a kind the reader doesn't take (`type`; `curved`: curved triangles), left out. |
| `import.tessellated` | `TessellatedProblem` | A problem in a tessellated item. |
| `import.annotations` | `{ count: number; representations: number[] }` | Annotation items (graphical PMI), `count` of them in the representations `representations`, not imported. |
| `import.tessellationBeside` | `{ breps: number }` | A tessellation beside `breps` B-rep parts, none of which it links to, kept as a part of its own. |
| `import.tessellationClaimed` | `Record<string, never>` | A tessellation claimed by B-rep parts of two products, kept as a part of its own. |
| `import.meshRecordsRefused` | `{ why: MeshRecordsRefusal }` | A mesh's records (our export's: STEP's text form, glTF's and 3MF's extras) not read, by `why`: the mesh kept without them, to be judged again. |
| `import.styleByContext` | `{ kind: StyleByContext }` | A style by context, by `kind`. |
| `import.emptyAssemblies` | `{ count: number; ids: number[] }` | Components with nothing drawn beneath them, `count` of them, left out (empty.ts); `ids` their source ids (a STEP product definition's, say), all of them. |
| `import.namesUnmatched` | `{ names: string[] }` | An import taking named definitions (kerne-pipeline's `only`): the names no part or component has, in order. |
| `import.failed` | `{ operation: string; error: string; code?: string }` | An optree's import whose fragment couldn't be made (kerne-pipeline's prepareImports): `error` the error's words, `code` its class's code where it has one (FragmentError's `noPool`, `healingFailed`; OpenError's `noSubtree`). |
| `import.badAnchor` | `{ operation: string; part: string; detail: string; key: string }` | An optree's anchor of a detail below a part (kerne-pipeline's detail anchors) whose value `key` is missing or not of its kind: the detail found as one no anchor keeps (unanchored). `part` the part's stable name, `detail` the anchor's `at`. |
| `import.stretchesBaked` | `{ placements: number; parts: number; components: number }` | Placements mirrored, scaled or sheared, `placements` of them, their stretches baked into `parts` copies of parts and `components` of components (rigid.ts). |
| `import.brepNotStretched` | `Record<string, never>` | A B-rep part placed sheared or scaled unevenly, which its model can't hold: its exact geometry left out. |
| `import.brepStretched` | `{ text: string; code: string; data?: unknown }` | What scaling or mirroring a part's B-rep model said (cad-brep's transformBrep): its words, code and data, at its severity. |
| `import.materialsMerged` | `{ part: string }` | A part of `part`'s name with several materials and no face ids, drawn in one (sceneFromTree). |
| `import.texturesIgnored` | `Record<string, never>` | Textures in a mesh file (glTF), not supported: ignored. |
| `import.shearDropped` | `{ node: number; name?: string }` | A glTF node's matrix with a shear, which glTF doesn't allow: read without it (as glTF-Transform decomposes it). `node` its index, `name` its name where it has one. |
| `import.filesMissing` | `{ files: string[] }` | A .gltf's buffers whose files weren't given (`files`, their URIs, all of them): nothing read. |
| `import.notGltf` | `{ error: string }` | Input glTF-Transform couldn't read: `error`, its words, for people only. |
| `import.gltfLog` | `{ text: string }` | What glTF-Transform's reader logged: `text`, its words, for people only. |
| `import.manifoldIgnored` | `{ mesh: number; why: 'layout' \| 'range' \| 'positions' }` | A glTF mesh's EXT_mesh_manifold set aside, the mesh welded by position as without it (`mesh`, its index): its primitives not TRIANGLES with indices on the manifold primitive's POSITION accessor, or its merge lists unpaired (`layout`); a merge naming a corner or vertex that isn't there (`range`); a merge joining two positions (`positions`). |
| `import.srgbColours` | `{ generator: string }` | glTF colours read as sRGB, as the file's writer (`generator`) writes them so (glTF's are linear). |
| `import.instancesNotRestored` | `Record<string, never>` | Our own glTF's root nodes and its tree of placements disagree: instances not restored. |
| `import.notStl` | `{ size: number }` | Input that is neither a binary STL (84 + 50 n bytes, n the count in its header, or at least 84 bytes) nor an ASCII one (starting with `solid`): `size` its bytes. Nothing read. |
| `import.stlSize` | `{ count: number; facets: number; extraBytes: number }` | A binary STL whose header's facet count (`count`) isn't what its size holds: the whole facets there (`facets`) read, `extraBytes` after them left. |
| `import.stlAttributes` | `{ facets: number; first: number }` | A binary STL whose facets' two attribute bytes aren't zero, on `facets` of them, the first facet `first` (from 0): some writers keep a colour there, in conventions that disagree; not read. |
| `import.stlText` | `{ problem: 'facet' \| 'number' \| 'token' \| 'end'; count: number; line: number }` | An ASCII STL's text not read as STL, `count` times, the first at line `line`: a facet without three vertices (`facet`, left out), a number that doesn't read (`number`, its facet left out), a word that isn't STL's (`token`, skipped), or the file ending inside a solid (`end`). |
| `import.objText` | `{ file?: string; problem: 'index' \| 'number' \| 'face' \| 'material' \| 'freeForm' \| 'keyword'; count: number; line: number }` | An OBJ file's text (or its MTL file's, `file` as the OBJ names it) not read, `count` times, the first at line `line`: a vertex index out of range (`index`, its element left out), a number that doesn't read (`number`, its line left out), a face of fewer than three vertices or repeating one, or a line of fewer than two (`face`, left out), a material not defined (`material`, its faces without one), free-form geometry (`freeForm`: `curv`, `surf` and their statements, not read), or a statement OBJ doesn't have (`keyword`, skipped). |
| `import.not3mf` | `{ error: string }` | Input that isn't a zip archive 3MF can be read from: `error`, the zip reader's words, for people only. |
| `import.noModel` | `{ path: string }` | The 3MF package's root model part (`path`) couldn't be read: nothing read. |
| `import.relationshipsUnread` | `{ error: string }` | The package's relationships couldn't be read: `error`, the reader's words, for people only. |
| `import.relationshipsNoModel` | `{ path: string }` | The package's relationships name no 3D model: the usual root model part (`path`) read. |
| `import.modelPartMissing` | `{ path: string }` | A 3MF model part (`path`) referred to that isn't in the package. |
| `import.modelPartUnread` | `{ path: string; error: string }` | A 3MF model part (`path`) that couldn't be read: `error`, the reader's words, for people only. |
| `import.noModelElement` | `{ path: string }` | A model part (`path`) whose root element isn't a core 3MF `<model>`. |
| `import.xml` | `{ path: string } & XmlProblem` | A problem in a model part's (`path`) XML. |
| `import.xmlMore` | `{ path: string; count: number }` | More problems in a model part's (`path`) XML than are said one by one: `count` of them. |
| `import.unitUnknown` | `{ path: string; unit: string }` | A model part's (`path`) unit that 3MF doesn't define (`unit`, as written): read as millimetres. |
| `import.extensionRequired` | `{ path: string; prefix: string } & ThreeMfNamespace` | An extension a model part (`path`) requires that isn't read (its `prefix` as written, the namespace it names): read without it. |
| `import.notRead` | `{ path: string; count: number } & ({ kind: 'textures'; element: string } \| ({ kind: 'element' \| 'attribute'; local: string } & ThreeMfNamespace))` | Elements or attributes of a model part (`path`) not read, `count` of them. |
| `import.idInvalid` | `{ path: string; element: ThreeMfElement }` | An element in a model part (`path`) without a valid id (`objectid` for components and build items): skipped. |
| `import.objectTwice` | `{ path: string; object: number }` | An object id defined twice in a model part (`path`): the first kept. |
| `import.colourBad` | `{ path: string; element: 'base' \| 'color'; text?: string }` | A colour (`text`, the attribute as written, none if missing) that isn't #RRGGBB or #RRGGBBAA: grey. |
| `import.transformBad` | `{ path: string; element: 'component' \| 'build item'; object: number; text: string }` | A component's or build item's transform (`text`, as written) that isn't 12 numbers: the identity. |
| `import.meshBad` | `{ path: string; object: number; problem: 'vertices' \| 'triangles' \| 'gradients'; count: number }` | An object's mesh with `count` vertices without three numbers (put at 0), triangles without three distinct vertices of the mesh (left out), or triangles with a property per corner (each given its first corner's). |
| `import.objectEmpty` | `{ path: string; object: number }` | An object without triangles. |
| `import.objectCycle` | `{ path: string; object: number }` | An object that contains itself: the inner use skipped. |
| `import.referenceSkipped` | `{ path: string; element: 'component' \| 'build item' } & ({ why: 'notRoot'; to: string } \| { why: 'undefined'; object: number })` | A component or build item skipped: one in a model part (`path`) other than the root referring to another model part (`to`), which only the root may do; or one referring to an object that isn't defined. |
| `import.noColour` | `{ path: string; group: number } & ({ why: 'undefined' } \| { why: 'unread'; kind: string } \| { why: 'noEntry'; entry: number })` | A colour not read (no colour): its property group (`group`) isn't defined, is of a kind not read (`kind`, as written), or has no entry `entry`. |
| `import.ourFaces` | `{ path: string; object: number }` | An object's faces from our extras (kerne:faces) that don't match its triangles: faces by colour. |
| `import.ourTree` | `{ problem: 'notJson'; error: string } \| { problem: 'noRoots' } \| { problem: 'unread'; count: number }` | Our tree metadata (kerne:tree) not read (the file read as written): not JSON (`error`, the parser's words, for people only) or without roots; or `count` of its nodes or placed parts unreadable or naming no build item, left out. |
| `import.ourProperties` | `Record<string, never>` | Our properties metadata (kerne:properties) unreadable: left out. |
| `import.buildEmpty` | `Record<string, never>` | A 3MF build without items: nothing to show. |
| `export.stepWrite` | `{ problem: StepWriteProblem; count: number; ids: number[]; part?: number; partName?: string; writing?: true }` | A problem met writing a part's B-rep model as STEP, said once for all its `count` occurrences: `ids` the model's ids where it has them (all of them; fewer than `count` where some have none). Where an export says it of one of the scene's parts, `part` and `partName`; where a tessellator wrapping the writer says it, `writing`. |
| `export.rootMissing` | `{ component: number }` | A root placing a component the scene doesn't have (left out). |
| `export.partNotWritten` | `{ part: number; name: string; why: PartNotWrittenWhy }` | A part placed but left out of the output, by `why`: `nothingToDraw`, no export mesh (meshForExport) where the format writes one, or one with nothing of what the options write (curves only, curves not asked); `meshesNotAsked`, no B-rep and the STEP export not asked for meshes; `ap214`, no B-rep and a mesh AP214 can't hold. |
| `export.meshesAp214` | `Record<string, never>` | Meshes asked for beside B-reps, in AP214 (none written). |
| `export.partNoMesh` | `{ part: number; name: string }` | Meshes asked for beside B-reps, and a part without one. |
| `export.recordsUnkeyed` | `{ part: number; name: string }` | Records asked for (meshRecords) with a face they name that has no place in the file's shells: none written. |
| `export.topWrapped` | `{ moved: boolean }` | The top of the tree placed (`moved`) or styled per placement, written inside one assembly. |
| `export.faceMaterialMissing` | `{ part: number; face: number }` | A face material for a face the part doesn't have (left out). |
| `export.overrideUnplaced` | `{ path: number[]; ref?: number }` | An override at `path` (and part reference `ref`) STEP can't place (left out). |
| `export.overrideFaceMissing` | `{ part: number; face: number }` | An override's face material for a face of a part that isn't written, or that it doesn't have (left out). |
| `export.notManifold` | `{ part: number; name: string; problems: ManifoldProblem[]; sourceClosed?: boolean; surface: boolean }` | A part that can't be a 3MF `model` object (3mf-export): its mesh's problems, and `sourceClosed` what the source says of its shell where it says (false: open, itself a reason); `surface`, written as a surface object, else left out. |
| `export.hiddenLeftOut` | `{ count: number; format: '3MF' \| 'glTF' \| 'STL' \| 'OBJ' }` | Hidden part instances left out, the format having no visibility (3MF, STL, OBJ; glTF without KHR_node_visibility). |
| `export.transparentOpaque` | `{ count: number }` | Transparent materials written opaque (3MF's colorgroup colours are opaque). |
| `export.degenerateDropped` | `{ triangles: number; parts: number }` | Degenerate triangles (two corners at one position) dropped from `parts` part meshes (3mf-export). |
| `export.weldedByPosition` | `{ parts: number }` | Part meshes whose vertices were joined by exact position, their classes not by the model's topology (Mesh's `splitOfBy` `position` or absent; 3mf-export). |
| `export.manifoldLeftOut` | `{ notByTopology: number[]; notManifold: number[] }` | Parts (indices) whose faces' meshes were written without EXT_mesh_manifold (gltf-export's `manifold`): their vertex classes not the model's topology (`notByTopology`), or merged not an oriented 2-manifold (`notManifold`). |
| `kerne.unsplit` | `{ faces: number[] }` | Faces still wanting their edges split when the rounds ran out. |
| `kerne.unsettled` | `{ faces: number[] }` | Faces with a seam whose side in (u, v) their neighbours didn't settle. |
| `kerne.capped` | `{ faces: number[] }` | Faces failed with refinement stopped at their point cap. |
| `kerne.refused` | `{ faces: number[]; triangles: number; poleSlivers: number; by: Partial<Record<KerneRefusal, number>> }` | Faces meshed with triangles their criteria still refuse: the faces, the triangles, of those the slivers in a pole's fan, and the triangles by the criterion refusing them (those with none left out). |
| `kerne.thinTriangles` | `{ faces: number[]; triangles: number; byDegrees: number[]; area: number; boundary: number; frozen: number; floor: number; beside: number; exempt: number }` | Faces with triangles under the minimum angle (init's countAngles): the faces, their triangles, by degrees (under 1, 1-2, 2-5, 5-8, 8-10, 10 and up), their area (mm^2), and how many had every corner on the boundary, an edge frozen, were within the floor, refused beside a segment within the size, exempt (the boundary's own angle). |
| `kerne.curvesLeftOut` | `{ curves: number[] }` | Wireframe curves left out, or a composite's segments (unbounded, or not made). |
| `kerne.curvesUnconverged` | `{ curves: number[] }` | Wireframe curves sampled past the deflection where refinement ran out. |
| `kerne.ringBlocked` | `{ faces: { face: number; rounds: number }[] }` | Faces with refinement blocked by a pole ring's fixed segment, with the rounds it was asked in. |
| `kerne.overBudget` | `{ face: number; expected: number; budget: number }` | A free-form face freeFormStretchBudget left its own stretch: the triangles an even mesh of it would take, past the budget. For the user, who chooses: defeature it, or raise the budget. |
| `kerne.nativeUnavailable` | `{ kind: 'missing' \| 'loadFailed' \| 'apiVersion' \| 'notNode'; file: string; reason: string }` | The native build was asked for (runAs 'native', or a `native` file given) and not loaded, or by default its file was there and it failed to load or is of another API version, so the WebAssembly module meshes: no binary for this platform, one that failed to load (`reason`, the loader's words), one of another API version, or not Node. |
| `kerne.analysisRefused` | `{ size: number }` | The part's analysis (healing's: its p-curves as placed, its tolerances), of `size` bytes, wasn't an analysis buffer, so the part was meshed without it. |
| `kerne.memoryCapped` | `{ faces: { face: number; from: number; to: number }[]; budget: number }` | Faces whose point cap memoryBudget (bytes) lowered: each one's cap from and to. |
| `kerne.graded` | `{ faces: { face: number; stretch: number }[] }` | Elementary faces meshed at a larger stretch cap (elementaryStretchBudget): each one's stretch. |
| `kerne.thinTiltDropped` | `{ faces: { face: number; bounded: number; unbounded: number; restored: boolean }[] }` | Faces meshed without the thin facets' tilt bound (thinTiltBudget): each one's triangles under the bound, past the budget's multiple of `unbounded`, its triangles without it; `restored` where the face, still over its patch without the bound after the rounds, was given it back (thinTiltRestore) and its mesh is under it. |
| `kerne.splitsDropped` | `{ faces: { face: number; count: number }[] }` | Faces with split requests no edge's, crease's or ring's segment takes, dropped: each one's count. |
| `kerne.sampled` | `{ faces: number[] }` | Faces meshed with their deviation from the surface sampled, not bounded. |
| `kerne.byInversion` | `{ faces: { face: number; triangles: number }[] }` | Faces with triangles accepted only by the surface's distance by inversion, the deviation's sample or bound refusing them (tess-kerne's Deflections::byInversion): each one's count. |
| `kerne.fanned` | `{ faces: number[] }` | Faces smaller than the part's tolerance fanned from their boundary's samples (fanUnderTolerance). |
| `kerne.stripped` | `{ faces: { face: number; width: number }[] }` | Faces narrower than the part's tolerance zipped between two sides (fanUnderTolerance): each one's width (mm). |
| `kerne.curled` | `{ faces: number[] }` | Faces with a loop crossing itself in 3D past the part's tolerance, meshed as its two loops (meshCurls). |
| `kerne.projections` | `{ within: number; past: number; byInversion: number }` | Uses without p-curves, by how they were sampled: projected within 0.05 x the deflection, past it, by inversion. Said where any isn't the first. |
| `kerne.loosened` | `{ faces: number[] }` | Faces whose boundary crossed itself in (u, v), their uses projected past 0.05 x the deflection fitted again. |
| `kerne.traceFallbacks` | `{ samples: { edge: number; t: number; distance: number; kind: string; why: string }[]; local: number }` | Samples of uses traced sample by sample whose local step fell back on the global search (edge, parameter, distance, the step's kind and why), and how many were traced locally. |
| `kerne.tangles` | `{ tangles: { edge: number; lo: number; hi: number; reach: number; faces: number[] }[] }` | Tangles stepped over: edges whose curve crosses itself beyond its tolerance, the span, how far the mesh reaches from the curve (mm), the faces using it. |
| `kerne.folded` | `{ folds: number; faces: number[] }` | Boundary folds repaired: how many, in which faces. |
| `kerne.holesOnly` | `{ faces: number[] }` | Faces bounded by holes only, meshed as their surface's natural extent less them. |
| `kerne.segmentCut` | `{ faces: number[]; disagreements: number[] }` | Faces whose two winding loops no line crosses once each, cut along an iso-line's span between two adjacent crossings, one of each loop; per face (as `faces`) the pairs looked at where the two tests of the face between them disagreed (none expected). |
| `kerne.againstSense` | `{ faces: number[] }` | Faces with a loop against the face's sense (cad-geom's loopSense), meshed as the face's sense has it. |
| `edit.notFound` | `{ id: number }` | No node the edit could act on has the id: never given, removed, or under or placing a removed definition. |
| `edit.wrongKind` | `{ id: number; kind: SceneNodeKind; wanted: SceneNodeKind[] }` | The node is of another kind than the edit acts on: its kind, and the kinds it takes there. |
| `edit.cycle` | `{ component: number; under: number }` | Placing component `component` under `under` (ids) would make a component contain itself. |
| `edit.notRigid` | `{ transform: number[] }` | A placement's transform that isn't a rotation and a translation (its 16 numbers, column-major). |
| `edit.notStretch` | `{ stretch: number[] }` | A stretch that isn't an invertible linear map, no translation (its 16 numbers, column-major). |

<!-- end of diagnostic codes -->

#### `Properties`

Free-form metadata, filled in by each importer and carried through to exporters: `Record<string, PropertyValue>`.

| Key | Value | What |
|---|---|---|
| any `string` | [`PropertyValue`](#propertyvalue) | a named value, as the source gives it |

#### `PropertyValue`

A JSON value.

| Type | What |
|---|---|
| `string`, `number`, `boolean`, `null` | a plain value |
| [`PropertyValue`](#propertyvalue)`[]` | a list of values |
| `{ [key: string]: PropertyValue }` | an object of named values |

#### `Box`

An axis-aligned box.

| Field | Type | What |
|---|---|---|
| `min` | [`Vec3`](#vec3) | its smallest corner |
| `max` | [`Vec3`](#vec3) | its largest corner |

#### `Sphere`

| Field | Type | What |
|---|---|---|
| `center` | [`Vec3`](#vec3) | its centre |
| `radius` | `number` | its radius |

#### `SceneBounds`

A [`Sphere`](#sphere) (its `center` and `radius`) and where it came from ([Bounds](#bounds)).

| Field | Type | What |
|---|---|---|
| `center` | [`Vec3`](#vec3) | its centre, millimetres |
| `radius` | `number` | its radius, millimetres |
| `from` | `'source' \| 'estimated' \| 'meshes'` | a file's own (our extras'), an estimate (some parts by their B-rep's vertices), or every placed part's mesh box |

#### `Vec3`

`[number, number, number]`: a point or a direction, x, y, z (or an RGB colour, in [`Material`](#material)).

#### `Mat4`

`Float64Array` of 16: a 4x4 matrix, column-major (as three.js and glTF): element (row r, column c) is `m[c * 4 + r]`. Every transform in the scene is rigid (a rotation and a translation, millimetres): a source's mirror, scale or shear is baked into a copy of the part it places ([`Part`](#part)`.stretched`).

### Bounds

Every mesh gets its box when it's made (`meshBox`, `Mesh.box`: the importers through `boundScene`, `tessellateScene` for its own), never read from a file (every importer holds the whole mesh, and a file's box can disagree with it: codecs' quantization, writers' errors); exporters write it where the format has a slot (glTF's accessors' `min` and `max`) and else in our extras (`box` on 3MF part nodes). The scene's sphere (`Scene.bounds`, `sceneBounds`) is our extras' where the file has them (glTF's scene's extras, 3MF's `kerne:tree`), else estimated by the importer from each placed part (hidden ones too): its mesh box (its rendering mesh's, else its export mesh's, another target's, its file's first), or for a B-rep part without a mesh the box of its vertices (`Brep.vertexBox`, no bound), each box's 8 corners placed in the world, the centre the middle of their box and the radius the farthest corner (`boxesSphere`). `tessellateScene` makes it again from the meshes alone when it's done, which can shrink an estimate; a sphere from the file is kept. It's for fitting a view; approximate.

### File metadata

`Scene.properties` holds each importer's `format` and what the file says of itself: STEP's header (`name`, `timeStamp`, `authors` and `organizations` as written, `originatingSystem`, `preprocessorVersion`, `authorization`, `description`, `implementationLevel`, `schemas`), glTF's `asset`, 3MF's metadata by name (`unit`, `uuid`); and `author`, the author it names where the format has one (STEP's `FILE_NAME` authors, 3MF's `Designer`), leaving out names writers put where there's none (blank, `Author`, `none`, `User`, `Konstrukteur`, converters' `---` stamps: `AUTHOR_PLACEHOLDERS`, `authorOf`). Our files with extras give back the source's, with the file's own as `container`. Exporters write the fields each format has a place for, with or without extras (`standardMetadata`: 3MF's `Designer`, `CreationDate` from STEP's time stamp, a 3MF source's `Title`, `Description`, `Copyright`, `LicenseTerms` and `Rating`; glTF's `asset.copyright`), and with extras all of it.

### Walking the tree

- **`instances(scene)`** yields every component instance depth first, in order: `{ path, component, transform }`, `path` the indices from the root (into `roots`, then each component's `children`), `transform` from the component's coordinates to the scene's. A component that (through a cycle) contains itself isn't expanded again inside itself.
- **`partInstances(scene)`** yields every placed part: the root parts first (with an empty path), then each component instance's part references before its children's. Each is `{ path, part, ref, transform, material?, faceMaterials, visible }`: `transform` from the part's coordinates to the scene's, `faceMaterials` a `Map` from face id to material. Materials resolve top down, as the CAx-IF styling practice has it (an assembly's style applies to everything in it, whatever the parts' own styles):
  1. an instance override with a material, the deepest on the path first, recolours the whole part instance;
  2. otherwise the topmost component on the path with a material does;
  3. otherwise the part reference's material, else the part's, with the part's per-face materials on top.

  Overrides' per-face materials apply last. A part instance is hidden where an override on its path, or its part reference, says so. `material` undefined means the consumer's default.
- **Tree paths** (`tree-paths.ts`) name a node of the tree by names, as kerne-gui's links and `kerne-cli convert --subtree` do: each occurrence's name (its own, else its component's) and each placed part's (`placedName`) from the top down, an empty name as `group`, `%`, `/`, `:` and `#` escaped as in URLs (`escapeSegment`; `#` so an appearance key's leading `#<id>` is never a name), joined by `/`, and the k-th sibling of one name (k > 1) as `name:k` (`segmentsOf`). The siblings are, at the top, the root parts then the roots; in a component, its children (those that don't close a cycle, as `instances` walks them) then its part references. `TreePaths(scene)` gives `pathOf(node)` and `find(path)`, a node being `{ path, ref? }` (`TreeNodeRef`: a component instance's `path` as `instances` gives it, and for a placed part its index into the component's `parts`, or `rootParts` under the empty path); it keeps each parent's segments, so naming every node costs the tree's size. `pathOf(scene, node)` and `findPath(scene, path)` do one. Paths below a part (`faces/face#12`) are the viewer's own and name nothing here.
- **`subScene(scene, node)`** gives the scene of one node and what's beneath it, the node its only root in its own frame (its placement the identity): the components and parts it reaches and the materials they use, renumbered; the overrides beneath it, their paths from the new root; and the look it has in the whole model, the ancestors' overrides and the topmost component colour above it (as `partInstances` resolves them) an override on the new root. Its parts are copies holding the same B-rep models and meshes (their level lists copied); the source's metadata, unit and axes are kept, its bounds left out. Undefined for a node the scene doesn't have (or one through a cycle). Every exporter takes the result as any scene; importing a sub-tree is `subScene` right after the importer, before tessellation, so only it is meshed.
- **Definitions placed nowhere** (a part or component no root reaches) are legal: `validate` takes them, the walkers above pass them by, and every exporter skips them without a diagnostic, its numbers in extras (glTF's and 3MF's `part` and `component.index`) and STEP's fresh ids counted among the placed ones only, so a file is the same with or without them. `placedNumbers(scene)` gives each part's and component's number among the placed ones (table order, -1 where placed nowhere); `dropUnplaced(scene)` removes them, every index into the tables moved (what `kerne-cli convert` does before healing, so none is healed or meshed for nothing).
- **`validate(scene)`** lists structural problems as strings: indices out of range (components, parts, materials), transforms that aren't 16 finite numbers or aren't rigid, overrides whose path leads nowhere or whose part reference is out of range, components that contain themselves, node ids missing (where the scene has a counter), invalid, shared or not below the counter. An empty list: none. `sceneProblems(scene)` gives the same as data, each with its `kind` and where (`at`).

### Building a scene

The scene is plain objects, which importers build directly and anyone may change. `SceneBuilder` is a checked way to build one a row at a time, as cad-brep's `BrepBuilder` builds a model:

```ts
import { SceneBuilder, identity } from '@ncotb/cad-scene';

const b = new SceneBuilder({ properties: { format: 'mine' }, sourceUnit: 25.4 });
const red = b.addMaterial({ color: [1, 0, 0], opacity: 1, sources: [] });
const bolt = b.addPart({ name: 'bolt', sources: [], properties: {}, origin: [0, 0, 0], material: red });
const asm = b.addComponent({ name: 'assembly', sources: [], properties: {} });
b.addPartRef(asm, { part: bolt, transform: identity() });
b.addOccurrence('root', { component: asm, transform: identity(), sources: [], properties: {} });
const scene = b.finish();
```

`addPart`, `addComponent` (its parts and children added after it), `addPartRef(into, ref)` and `addOccurrence(into, occ)` (`into` a component's index or `'root'`), `addMaterial`, `addLayer`, `addOverride` and `addDiagnostic` return the new row's index where it has one; each throws on a placement that isn't rigid (a `NotRigidError`, a `RangeError` naming `where` and its `transform`) or a reference to a part, component or material not added yet (a `NotAddedError`: `table`, `index`, `count`). `finish()` gives the scene, its nodes given ids from its counter ([Node ids](#node-ids)) and its lists copied (parts and materials shared), so the builder can go on, a later `finish` keeping the ids.

### Editing a scene by node id

`sceneEditor(scene)` (a `SceneEditor`) edits a scene by its nodes' ids ([Node ids](#node-ids)), through an index by id in typed arrays built once (the scene numbered first where it has nodes without ids; two nodes of one id refused with an `Error`) and kept by each edit, so N edits of a scene of n nodes cost about N + n (`visited` counts the work). Each edit returns `{ ok: true, value }` or `{ ok: false, problem }`, the problem a diagnostic with a code (`edit.notFound`, `edit.wrongKind`, `edit.cycle`, `edit.notRigid`, `edit.notStretch`) and data, the scene unchanged; throws stay for a caller's bugs (a transform that isn't 16 numbers: a `TypeError`):

- `find(id)`: where the live node is (`{ kind, index }`, a placement's `parent` its component's index, -1 the top), undefined where there's none.
- `rename(id, name)`: any kind.
- `remove(id)`: a component or part with every placement of it (a component with what it holds; the parts it placed stay, placed or not), a placement alone (what it placed stays), a layer. A definition is never dropped because its last placement went. Materials can't be removed.
- `addOccurrence(component, under, transform, name?)` and `addPartRef(part, under, transform, name?)`: a new placement last under `under` (a component's id, null the top), rigid, with a fresh id (returned); an occurrence that would make a component contain itself is refused.
- `reparent(id, under, transform)`: a placement moved, last under its new parent, keeping its id and the rest; `setTransform(id, transform)`: rigid only; `retarget(id, definition)`: a placement pointed at another part or component, keeping its id.
- `graft(fragment, under, placement)`: a scene of its own appended (`appendScene`), its roots and root parts placed under `under` by `placement`; returns `appendScene`'s offsets, `sceneId(fragmentId)` and `placed`, the ids of what it placed under `under` in order. Its overrides follow its roots, under a component once per instance of it.
- `stretchPart(id, stretch)`: a copy of a part under a linear map (`stretchPart` in `stretch.ts`, which `rigidPlacements` uses too; the B-rep kept only under a similarity), placed nowhere, with a fresh id; `retarget` points placements at it.

Removals and moves leave the old entries in place, dead by the index; `finish()` compacts the tables and lists once, moving every index (placements', layers', overrides' paths and face materials', copies' `stretched.of`) and dropping overrides through what was removed or moved, and below a retargeted occurrence. Read the scene only after `finish()`. `copyStructure(scene)` is a checkpoint: components, placements, overrides, layers and materials copied, each part a shallow copy sharing its B-rep, meshes and measures.

### Matching a part's details across revisions

`matchPartDetails({ was, now, held })` (`detail-match.ts`; `detailMatchJob` the same as a pool's job, `{ module: '@ncotb/cad-scene', export: 'detailMatchJob' }`) says what became of the details a part's keys hold (`faces/face#12`, `edges/edge#9`, `edges/curve#4`, `vertices/vertex#3`, `vertices/point#5`, a piece's suffix `:k` kept; groups and `detected` aren't matched) when the part is made again from a revision of its file: each `was` detail `same`, `moved` to another id, or `lost` with its candidates (the details now it tied with or overlaps), and how many each tier found (`byTier`, by `DETAIL_TIERS`). Each side is a B-rep model's buffer (with, on the earlier side, the mesh a backend made of it, and each face's persistent id where the file keeps one), or file meshes with whether their ids are the file's own and kept (`Part.detailIdsKept`). A detail is matched only where its key is unique both ways: a tie matches nothing, since a missed match is better than a wrong one.

B-rep faces in tiers, each closed to the later ones: 1, the persistent ids; 2, unchanged (as many vertices and edges, each vertex and each edge's middle coincident one to one within the tolerances (an edge's middle from its range, else from its vertices on its curve, as STEP's edges have no range), the surface the same at a point inside, the same facing); 3, overlap, for the faces still unmatched that are held or that held edges and vertices lie on (samples of the earlier mesh, `OVERLAP_SAMPLES` a face by a stride, taken to the face's surface and used only strictly inside it, classified on the now faces of the same surface kind and scalar that a grid of their boxes puts there (a ruled face's boundary's, another's its surface's bound over its p-curves' (u, v) box, else over its surface's domain where finite); a face matched to the one now face holding its samples where no other earlier face on its surface has one there; a face split has every piece a candidate; without the earlier mesh skipped, `overlapSkipped` counting the faces); 4, neighbours (a face with two or more matched neighbours, matched where the faces of its kind next to all their images are one, and the same back), round by round. Edges by their two faces' matches (`faces`), else the same curve at their middle and ends (`curve`); vertices by two matched edges sharing one (`faces`), else by position (`position`), as point and curve items are. Mesh-only parts by id where both sides keep their ids (`kept`), else by their triangles' content (`content`, SHA-256 of the positions). The work is counted (`work`) and bounded by `DETAIL_WORK_PER_ROW` a row of both models: past it, what's left is lost and `ended` says so.

### Matching a part's details from anchors

`detailEvidence({ side, held })` (`detail-anchors.ts`; `detailEvidenceJob` as a pool's job) writes what a text keeps of each held detail, so it can be found again without the earlier model: a face's surface kind, a hash of its surface row, its scalar, its counts of vertices and edges with its first `VS_CAP` vertices, up to `OVERLAP_SAMPLES` points strictly inside it with its facing normal at the first, its persistent id; an edge's curve kind, ends, middle and faces (whose evidence is written with it: support); a vertex's or a point item's point, a curve item's ends and middle; a mesh-only detail's content hash and whether its ids are kept; each with the looser of its rows' tolerances. Points are in the part's model frame, in millimetres; what is computed is rounded to `ROUND_DIGITS` significant digits, so the same model gives the same evidence on every host. `matchAnchoredDetails({ now, evidence, held })` (`anchoredMatchJob`) finds the held details on the part now from that evidence alone, and says them as `matchPartDetails` does, with `unanchored` the held details no evidence is of. Faces: 1 persistent ids; 2 unchanged, the surface row's hash equal (a fast path: a re-export that changes last bits misses it and goes on), the same counts, the listed vertices coincident one to one, the first inside point on the face now with its facing; 3 overlap, the inside points classified on the faces now of the same surface kind and scalar, found by a grid of their boxes (a ruled face's boundary's, another's its surface's bound over its p-curves' box, else over its surface's domain), matched where one face holds them and no other anchored face's points. Faces on an extrusion aren't found by overlap (here or in `matchPartDetails`): no (u, v) is found on one for a point, so none of its points are classified. No neighbour tier (anchors keep no adjacency); and an earlier face no anchor keeps isn't seen, so a held face merged with one that isn't is matched to the merged face, where `matchPartDetails` would lose it. Edges: the same curve kind with coincident ends and middle, then their two faces as matched; vertices and items by position; mesh-only parts by kept ids, else by content.

## Files: importing and exporting

Each format has a package that reads it into a scene and one that writes scenes to it:

| Format | Read by | Written by |
|---|---|---|
| STEP (AP203, AP214, AP242; Part 21) | [`@ncotb/step-import`](https://github.com/ncotb/kerne/tree/main/packages/step-import): `importStep` | [`@ncotb/step-export`](https://github.com/ncotb/kerne/tree/main/packages/step-export): `exportStep` |
| glTF 2.0 (GLB, `.gltf`; Draco, meshopt) | [`@ncotb/gltf-import`](https://github.com/ncotb/kerne/tree/main/packages/gltf-import): `importGltf` | [`@ncotb/gltf-export`](https://github.com/ncotb/kerne/tree/main/packages/gltf-export): `glb`, `gltfJson`, `gltfDocument` |
| 3MF (core, Materials, Production) | [`@ncotb/3mf-import`](https://github.com/ncotb/kerne/tree/main/packages/3mf-import): `import3mf` | [`@ncotb/3mf-export`](https://github.com/ncotb/kerne/tree/main/packages/3mf-export): `threemf`, `threemfAsync` |
| STL (binary, ASCII) | [`@ncotb/stl-import`](https://github.com/ncotb/kerne/tree/main/packages/stl-import): `importStl` | [`@ncotb/stl-export`](https://github.com/ncotb/kerne/tree/main/packages/stl-export): `stl`, `stlAsync` |
| Wavefront OBJ (with MTL) | [`@ncotb/obj-import`](https://github.com/ncotb/kerne/tree/main/packages/obj-import): `importObj` | [`@ncotb/obj-export`](https://github.com/ncotb/kerne/tree/main/packages/obj-export): `obj`, `objAsync` |

STEP's parts get their B-rep models (and file meshes where the file has AP242 tessellated geometry); the mesh formats' parts have file meshes alone (`meshesFromFile`). What each package reads and writes in detail is in its README. [`@ncotb/importers`](https://github.com/ncotb/kerne/tree/main/packages/importers) puts every importer behind one format table (`formatOf`, `resourcesNamed`, `importModel`), for hosts that open any model file.

### Reading

![Reading](diagrams/reading.svg)

- **STEP** (`step-import`, through `step-parser`'s layers: the bytes scanned once into an index, bound to the `FILE_SCHEMA`'s dictionary, then products, occurrences and placements, units, styles, layers and properties read) builds the scene directly: components placed by occurrences, parts (one per shape representation, each with its B-rep model, the geometry and topology parsed into one buffer, and an origin), materials resolved from styles, layers, overrides, names and properties; then it heals the parts' models (cad-heal, on by default). Its parts have no meshes until they're tessellated, but where the file has AP242 tessellated geometry, a level from it.
- **glTF** is read into a neutral tree of nodes, meshes and materials, which `sceneFromTree` makes the scene from (below). **3MF** already separates definitions (mesh and components objects) from uses (components and build items), so `3mf-import` builds the scene from them directly, a mesh object a part and a components object a component; only our own files with extras go through `sceneFromTree`, which rebuilds the tree they were written from.
- **The mesh formats' parts** get their meshes as file meshes (`meshesFromFile`, with the records their export meshes were written with where our extras carry them) and no B-rep, so there is nothing to tessellate (a consumer chooses which to draw or write: `chooseFileMeshes`); our extras also bring back each part's unit, its faces' measures (so its faces are judged as they were) and the model's bounding sphere. Consumers treat them as they treat a STEP part once it's meshed. A file read, written and read again keeps its tree, and its top nodes their frames, however many times it goes round ([Placements and transforms](#placements-and-transforms)); `corpus_checks/roundtrip_corpus.ts` takes every corpus file from STEP through each exported form and back, and finds every one drawn the same.

Every importer builds its scene, then runs the same passes in this order, so every file reads alike: `leafParts` (leaf products as placed parts, also in our files written before them), `rigidPlacements` (with `keepMeasures` for the mesh formats: our extras' measures are of the parts as placed already), `dropEmptyAssemblies`, `dropSourceDegenerate` (unless `dropDegenerate: false`), `thinSourceMeshes` (with `octNormals` as the importer's option says) and `boundScene`. Textures aren't supported: warned of and ignored. Fixes for imperfect input are made here and in `tessellateScene`, each with a diagnostic and an opt-out, never in an exporter, so every consumer of the scene gets them.

**Importing a tree (`sceneFromTree`).** glTF (and our 3MF files with extras, through their `kerne:tree`) are read into a neutral tree (`TreeNode`, `TreeMesh`, `TreeMaterial`), and `sceneFromTree(tree, { frame })` makes the scene from it, `frame` taking the root's frame to millimetres and Z up (default `MM_Z_UP`: metres and Y up). A `TreeMesh` may carry its vertex classes (`splitOf`, `splitOfBy`); meshes with one `vertexSource` are copies of one vertex array (glTF primitives sharing a `POSITION` accessor), so where a part's meshes are joined (`splitConcat`) a vertex of each is one with the same vertex of the others.

- **With our extras** the tree comes back as written: components by our index, sharing, placements an exporter left out (hidden where another instance has them), per-placement colours, GPU instances put back by their extras' `path` and `names`, empty pruned nodes made again (a node under a component placed twice is the component of its slot, `parent/k`, shared by every instance). Transforms are matched to 1e-5 relative to the matrix's largest entry (float32 TRS; models in feet), each instance's references and children matched once each. Our files of earlier versions that carry a part's `unit` are read with that part scaled to millimetres (`scalePart`, its placements scaled back to match).
- **Without extras** (anyone's files): a node holding meshes and nothing below it is a placed part (its meshes merged into one part, each mesh's groups or triangle primitives its faces, numbered on, `faceMaterials` per face); other nodes are components; no node is read by its name. Our own files without extras (`sceneFromTree`'s `ourLayout`: the importer finds our exporter's generator, `GENERATORS`, in glTF's `asset.generator`) are read so too, except that a part node's childless `edges`, `curves` and `points` children of lines or points are its own (an `edges` child its mesh's B-rep edges), and a node with only those below it is a placed part without faces; GPU instances (`EXT_mesh_gpu_instancing`) a placement each; glTF's scene nodes are the roots.

### Placements and transforms

- **Rigid placements** (`rigidPlacements(scene)`): each occurrence's and part reference's transform is split into its rotation and its stretch (`rigidPart`: the polar decomposition, a mirror put in the stretch); the rotation is kept and the stretch baked into copies of what it places: a component per distinct stretch reaching it (its own placements then take the stretch in turn), a part per distinct stretch at its references, added after the others. A part's copy is stretched exactly (`stretchMesh`): positions mapped, normals by the inverse transpose, triangles turned over under a mirror so they face out; its B-rep by cad-brep's `transformBrep` where the stretch is a similarity (a mirror, an even scale; its analysis dropped), else left out with an error. A part placed at one stretch only is stretched in place. Placements within `TRANSFORM_TOLERANCE` of a rotation are left as they are. An even scale alone (a file's unit) isn't kept in `Part.stretched`: it's a conversion, so glTF's metres end up in the meshes, which are millimetres like every other.
- **A scene built by hand** must hold rigid placements too: `validate` reports one that isn't, and every exporter throws on it (`exportView`, so the glTF and 3MF writers, and `exportStep`; `assertRigid` is their check). Run `rigidPlacements` first, or build the scene with `SceneBuilder`.
- **Transforms in files** (`transforms.ts`): every format we read and the scene are right-handed. STEP's placements are rigid, but a mapped item's `CARTESIAN_TRANSFORMATION_OPERATOR_3D` can mirror (`base_axis` keeps `axis2`'s direction) with an even scale; glTF's nodes are TRS, uneven and negative scales allowed, no shear (a `matrix` must decompose: glTF-Transform decomposes it on reading and on `setMatrix`, so a shear is lost, said both ways); 3MF's are affine matrices of any kind but singular, mirrors included (a consumer keeps a mirrored shape's volume positive, its triangles' winding read turned over, as three.js draws it). Read, they're made rigid, so a scene never holds them.
- **Frames:** each format keeps its convention. glTF and three.js are metres, Y up, with no root node of ours: each top node's matrix holds the turn (`yUpFrame(unit)`), so a file read and written again keeps its top matrices; with extras the scene-level data is on the glTF scene's `extras` or the three.js `Scene` object's `userData`. Older files with a root node of ours still read. 3MF and STEP are Z up, 3MF's vertices in the model's unit, its transforms' translations in it and their linear parts as they are.

### Writing (`exportView`)

`exportView` computes once what every format needs, and each exporter then only writes its format, in chunks, so a model's output never has to fit in one string.

- **The export view:** `exportView(scene, opts)` is what the glTF and 3MF writers take beside the scene (`exportStep` takes the scene alone). It draws each part by its `meshForExport` (none, or an empty one: nothing to draw; `chooseFileMeshes` and `tessellateScene`'s `forExport` fill it), resolves each placed part's materials into looks (instances whose resolved materials are equal share one, their triangles grouped by material, as wide as the mesh's indices: 16 bits where a thin mesh's are), and keeps the tree with local transforms; `edges` and `curves` keep B-rep edges, curves and points (default false). `pruneView` (called by each exporter) leaves out nodes with nothing to draw (hidden parts left out count as nothing); the writers' `keepEmpty` keeps them (refused for 3MF).
- **A placed part's transform** as exporters write it (the mesh's node or item transform): the part reference's transform (from the part's coordinates to its component's, both millimetres) times a translation by the mesh's origin. A mesh's positions are stored minus a point near the part (`Mesh.origin`), so that `Float32` keeps its precision for parts modelled far from their coordinate system's origin; adding the origin back in the transform, in double precision, puts the vertices where the part's coordinates have them.
- **The unit written** (`unit` in every exporter's options, millimetres per unit; `LENGTH_UNITS`): STEP and 3MF default to `Scene.sourceUnit`, else millimetres (STEP snaps one within 1e-9 of a unit it names, so a file's 25.400000000000002 is written as INCH; 3MF takes only its six units: micron, millimetre, centimetre, inch, foot, metre); glTF and three.js to metres, their convention, any other written by scaling the top nodes' turn, which other readers take for metres all the same (our extras say it as `fileUnit`, so ours read it back as written).
- **File metadata:** `sceneJson` never writes the file's own as `container`, so a chain of conversions keeps the original. Exporters write the standard fields (`standardMetadata`) with or without extras, the rest only with them. Our own `kerne:` metadata isn't kept as the file's.
- **Extras** are off by default in every exporter (`extras`): glTF `extras`, 3MF `kerne:` metadata. They carry source ids, properties, component indices, `closed`, measures, with `meshRecords` too where the mesh written is the part's `meshForExport` its records (`mesh`: `meshRecordsJson`), placements, bounds, the source's unit, and the unit written where it isn't the format's (`fileUnit`); `measures.ts` writes and reads the parts' (`partExtras`, `measuresJson`, `placementJson`, `boundsJson`, `sceneJson`).

### Round trips

| Written as | What comes back |
|---|---|
| STEP (`exportStep`) | the tree, names, placements, colours (parts', faces', per placement), hidden placements, layers, external references, the header, each part's B-rep model with its source ids; parts without a B-rep as AP242 tessellated geometry, and B-rep parts' meshes only with `meshes: true` |
| glTF or 3MF with extras | the tree with its sharing, names, sources and properties, per-placement colours, hidden placements (glTF with `hidden: 'extension'`, 3MF with `hidden: 'keep'`; else back as hidden where another instance of their component has them), faces by id, B-rep edges, curves and points (not 3MF, which has no lines), `closed`, measures (area, perimeter, soundness and uses; not the oracle's area), the export mesh's records (how it was made, its faces withheld), the scene's sphere and source unit, the file metadata; 3MF's assembly form carries no measures or sphere |
| the same without extras | the tree, names, transforms, meshes and colours as the format holds them; faces numbered from 1, lines and points after them |

Lost in every mesh format: the B-rep model (the part's export mesh is written, not the exact geometry), its other meshes, layers, records, targets and withheld faces, and nodes with nothing to draw (unless `keepEmpty`). Draco and meshopt quantize positions.

**Comparing:** `viewDifferences(a, b, opts)` compares two export views placement by placement: names along the path, visibility, triangles (world corners, face id, colour), edges, curves, points. Placements are paired by the world centroid of what they draw, nearest first; triangles and lines matched one to one within the tolerance (default 1e-4 mm) through a spatial hash, every candidate pair nearest first; `skipHidden`, `faceIds: false`, `lines: false`; an unmatched triangle with two corners within tolerance is ignored.

## Backends: the Tessellator interface

A kernel backend works on one part at a time: the interface is per part, the part's B-rep model its payload. Tessellation is the only kernel operation today (`src/tessellator.ts`); the interface is to grow with the others (healing runs through cad-heal's own jobs for now). tess-kerne (`@ncotb/tess-kerne`), kerne-smlib and kerne-occt implement it; kerne-workers runs any of them in a pool of workers with a timeout, tess-cache in front of one keeps its results, and `FallbackTessellator` combines two.

### The stack: fallback, cache, pool and backend

![The stack: fallback, cache, pool and backend](diagrams/the-stack-fallback-cache-pool-and-backend.svg)

Each layer is itself a `Tessellator`, so they compose, and each can be used alone (a backend on the main thread, a pool without a cache). A backend that reads STEP (OCCT's STEP route) goes behind step-export's `StepTessellator`, between the cache and the pool, which writes the model as STEP.

- **The cache** (tess-cache's `CachedTessellator`) keys each result by a SHA-256 of the backend's name and version (with its module's hash and the STEP writer's version), the request and the payload (the model); its stores are memory, a directory (Node) or IndexedDB (browsers), within a maximum size by GreedyDual-Size-Frequency (0 turns it off), compressed; a backend's entries are deleted where the limits it meshes under change (`TessellatorInfo.limits`: its cap ceiling and memory budget); failures aren't cached.
- **The worker pool** (kerne-workers' `KernePool`, a backend to tessellateScene through its `PooledTessellator`) runs one request per worker (`worker_threads` or Web Workers), terminates a worker whose request runs over the time limit, and replaces a worker after a trap or above 256 MiB; results' buffers are transferred, not copied.
- **The fallback** ([below](#the-fallback-fallbacktessellator)) judges the primary's result, joined, and asks the fallback for the part, or for its faces the primary meshes wrongly, where it fails.

How each backend works: [tess-kerne](https://github.com/ncotb/kerne/blob/main/packages/tess-kerne/README.md), [kerne-occt](https://github.com/ncotb/kerne/blob/main/packages/kerne-occt/README.md#how-it-works), [kerne-smlib](https://github.com/ncotb/kerne/blob/main/packages/kerne-smlib/README.md#how-it-works).

### `Tessellator` and `TessellatorInfo`

| Member | What |
|---|---|
| `info` | `TessellatorInfo`: `name`, `version` (must change whenever output could: caches key on it), `license`, `formats` (the payloads it takes, `PayloadFormat`: `'cad-brep'`, `'step'`, `'iges'`, `'brep'`), `supportsFaceIds`, `supportsEdges`, `supportsCurves` (wireframe curves and points), and `readsAnalysis` (whether its meshes depend on a request's `analysis`, so a cache keys on it) |
| `init(opts?)` | loads and compiles the backend (WebAssembly) |
| `tessellate(req, onProgress?)` | one part's request to its result; `onProgress` is told where the backend is (`TessellationProgress`: a phrase, and where it can say them the face, the round and how many faces it has done), so a host that stops a request can say how far it got; backends may ignore it |
| `memoryBytes?()` | the backend's memory (WebAssembly's linear memory, which never shrinks; a native backend's in a kerne-workers worker process the process's resident memory, `workerProcessRss`, else 0), so a host can recycle an instance grown too large |
| `holds?(req)` | whether it would answer `req` without meshing it (a cache holding it), for `tessellateScene`'s `order: 'cached'`; absent, never |
| `timeoutMs?` | the time limit per request it enforces (0: none) |
| `dispose()` | frees it |

### The request (`TessellationRequest`)

- **The payload:** `format` (`'cad-brep'`: the model's bytes, `BrepData.buffer`, which cad-brep's `openBrep(data)` reads; copy them to keep them), `data`, `rootId` (the root entity, for a STEP payload), `origin` (subtracted from every position in double precision before the conversion to `Float32`; default 0, 0, 0), and `analysis` (the part's analysis buffer, of `data`'s model, present only for a healed part and possibly absent even then: a backend that reads it takes what it says of the model, healed p-curves' provenance and tolerances, and must mesh the model as given without it).
- **The deflections**, in the payload's units (millimetres for a model) and radians: `linearDeflection` (the maximum distance between mesh and surface), `angularDeflection` (between adjacent normals), `edgeAngularDeflection` (the turn of an edge's tangent across a chord; absent, half `angularDeflection`, `edgeAngle`). A backend with one angle takes the one its wrapper says.
- **Shape limits**, which a backend that can't aim at them ignores (it's only judged by them): `minAngle` (the smallest triangle angle aimed for), `maxEdge` (the longest edge, a fraction of the part's size), `elementaryStretchCap` (elementary faces' size metric's stretch capped from their first meshing), `elementaryWidthSize` (elementary faces' size, a triangle's target edge length, at most this times the face's width, the median distance across it), `flipShape` (interior sides flipped for the facets' shape), `thinTilt` (how far a facet thinner than the refinement floor may tilt against the surface, a multiple of the angular deflection; 0 no bound). tess-kerne aims at all six.
- **What to return besides the triangles:** `edges` (the B-rep's edges as polylines), `measures` (each face's area, perimeter and soundness, and the area oracle's areas), `records` (each face's triage record, measured where the request runs; crit-triangles' expected counts aren't in it, triage has them: [Targets](#targets-judging-meshes-and-the-fallback-triage)).
- **`target`:** the target a tessellator choosing among backends chooses each face's mesh by (`FallbackTessellator`); backends ignore it, and it isn't in a cache's key (its meshing limits, the fields above, are).
- **`memoryBudget` and `expectedTriangles`:** the part's memory budget in bytes for a backend that counts it (tess-kerne's point caps; kerne-smlib's linear deflection coarsened, or the part refused); and the part's expected triangles by face (`ExpectedTriangles`: ids, counts, NaN or 0 for none, and the part's size) as the primary's triage had them (tess-kerne's reported counts, or counted by the pool's triage job), which `FallbackTessellator` gives its fallback where the primary meshed the part under a target, didn't fail it, and its triage had counts, for kerne-smlib's budget (without them it has none). Neither in a cache's key (tess-cache's README says why).
- **`timeLimit`:** the least time limit the part's meshing is given in a pool's worker (`tessellateScene`'s, by its expected triangles under manufacturing and analysis: `timeLimited`), which a pooled tessellator raises its pool's limits to; never sent to a backend, nor in a cache's key.

### The result (`TessellationResult`)

- **The mesh:** `origin` (echoed), `positions` (minus `origin`) and `indices`, optional `normals`; `faces`, index ranges partitioning `indices`, each with `entityId`, the face's id (null where it has none; a face split into pieces may have several ranges).
- **Which vertices are one point (required of every Tessellator):** `splitOfBy`, always, and `splitOf` unless no vertex is a split of another, as on [`Mesh`](#mesh): by `'topology'` where the backend knows which boundary points are one model edge's or vertex's samples, else by `'position'` (`splitByPosition(positions, indices)`: the vertices at one position, one class per fan, so points that coincide without a shared edge stay apart). Either way each fan at a point where shells touch is its own class. The fallback's composites, orientation's copies and the cache and pool keep them; the join, zip and fill, which move and add points, keep classes by topology, each point they move or add made one with the points at its position in its own face and the faces sharing a model edge with it, then any class whose fans are of different faces split per fan (`splitPerFan`: faces that share an edge elsewhere can meet again at a point), and make classes by position again by position. A backend outside this repository checks itself with cad-scene's `test/conformance.ts` (`conformance`, and `touchingConformance` on shells touching at a point).
- **Lines and points:** `edges` and `edgePositions` when asked (each edge's id or null, its `kind`, and for shared edges the largest `dihedral` angle along it; points on mesh vertices); `curves` and `curvePositions` for wireframe curves (curve items and wire bodies' edges: edges in no face), whenever the part has them; `points` and `pointIds` for loose points (point items); `outlines` and `outlinePositions`, the edges of faces (or pieces of faces) with no triangles, where the backend can give them.
- **Measures:** `measures` when asked and the backend can (`{ entityId, area, perimeter, valid }`, summed over a face's pieces), and with them `oracle`, the thread's area oracle's areas where it trusts them (`oracleMeasures(data)`, each with its `error`), which the judge and the fallback go by.
- **What the backend says of its faces:** `defects` (faces kept with a defect rather than failed, each with `pastLimits` where it's past the backend's own limits, so a fallback's mesh of it is to replace it), `reported` (its own deviation and normal checks and expected counts, for the records), `reportedEdges` (its own bound on each edge's polyline's distance from its 3D curve, for the edge records), `records` (with `request.records`).
- **A backend's account of its run:** `smlib` (kerne-smlib's `SmlibStats`: faces failed and left out, retried and improved by the retry, measured again finely before being judged, folded triangles removed, edges left open, and with its `times` option its own times), for tallies rather than judging; a composed result keeps its primary's, so it describes that backend's run, not the composed mesh.
- **Which build made it:** `ranAs` (`'native'` or `'wasm'`), from a backend with more than one build (tess-kerne): provenance for timings and comparisons, kept by a cache, never in its key.
- **From a tessellator choosing among backends:** `backend` (the one that made the result; absent, the tessellator's own), `meshedBy` and `fallbackErrors` (which faces are whose, and how a withheld face's fallback mesh fails). FallbackTessellator gives `meshedBy` on every result (`whole` where it took the fallback's; the faces the fallback's otherwise, none where the primary's), tessellateScene says it on the mesh (`Mesh.facesFromFallback`), and its `info.backends` names its two backends: count by these, not by `backend` or `info.name`, which are for people.
- **`diagnostics`:** warnings for what it left out; errors for faces that failed to mesh, for model edges along which its faces' meshes don't meet (`openEdgesDiagnostic(data, result)` gives the error every backend gives, from the model and the result's mesh and edges, so compute the edges even when they weren't asked for), and for a part it couldn't build or mesh, which has no triangles (`failedPart(result)` says so).

Problems in the model are diagnostics, never throws. A backend throws only for a caller's bug, a `BackendError` (`code` `'notInitialized'`, `'formatRefused'` with the `format`, `'needsVersion'` for a compiled module given without one, `'moduleLacks'` with the exports `missing`, `'badOption'` with the `option`: every backend and the worker pool throw it so), or `TessellationError` for a request that failed because of its part (`code` `'trap'`, or `'timeout'` and `'cpuTimeout'` a time limit reached, with `timeoutMs` and `lastProgress`). A mesh cache keeps no failure: one may be the machine's load as much as the part's. A worker pool's own failures (kerne-workers) are `PoolError`s, `code` one of `PoolErrorCode`: `'jobFailed'`, `'timeout'`, `'cpuTimeout'`, `'workerLost'`, `'disposed'`, with `job`, `timeoutMs` and `lastProgress` where they apply, and for `'jobFailed'` `thrownCode`, the code of what the job or request threw where it had one, and a tidy's `tidySteps`; a `MeshJudgeError` or `AreaOracleError` thrown in a worker rejects as itself. `tessellateScene` stops on a pool disposed under it (`'disposed'`), throwing the signal's reason, or the error where no signal stopped it, rather than failing the part.

What a backend must do with each face of the model (its surface, loops, p-curves, seams, poles, orientation and tolerances) is described with the model, in [`@ncotb/cad-brep`](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md). A kernel with its own B-rep (as OCCT) instead builds its shapes from the model's rows and lets its own healing and mesher do it; kerne-occt's `occt_build.cpp` shows one complete mapping.

### What the host does

`tessellateScene` (below) sends each B-rep part as `'cad-brep'` (a backend that takes none gets nothing, with an error saying so; one that reads STEP goes behind step-export's `StepTessellator`, which writes the model as STEP), with the part's origin, the deflections asked for, the target's meshing limits, the part's analysis where it has one, edges whenever it joins or fills, and measures where the part has none. It then joins faces along the model edges where only their points differ, fills sliver faces no backend meshed, turns over shells that face into the material, drops degenerate triangles, checks the mesh is a closed, oriented manifold over the closed shells, judges each face's triangles against its measures (a face several shells use against its area times its uses), and draws outlines from the model for faces and parts that fail when asked (`outlines`). Caching is tess-cache's (`CachedTessellator`, keyed by the backend's name and version, the request and the model's bytes); the pool and its timeouts are kerne-workers'.

### Checking a new backend

- Unit tests on cad-brep's test models (`packages/cad-brep/test/models.ts`: a cube, a box with a void, the seam cylinder, the spheres) and every curve and surface kind.
- Over kerne's corpus, against OCCT face by face, as `corpus_checks/native_route.ts` compares OCCT's two routes (ids, triangles, areas, orientation, edge points on the other's mesh); and against the area oracle (`corpus_checks/area_oracle.ts`: exact face areas on elementary surfaces, independent of any backend).
- Planted bugs (a semi-angle converted twice, a surface nudged, a face turned over) that the comparison must see.

## Tessellating (`tessellateScene`)

`tessellateScene(scene, tessellator, opts)` meshes the scene's B-rep parts (`parts` limits it to some), `concurrency` requests at a time (set it to a worker pool's size), and returns `{ meshes, diagnostics }`: the meshes by part index, each also its part's slot for the target, and `meshForExport` with `forExport` (the scene is changed in place), and every part's diagnostics. `onPart(part, mesh, done, total)` is called as each part finishes, its mesh's facts already set (`provenance`, `tessParams`, `sourceBrepHash`, `faceTriageRecords`, `facesFromFallback`, `withheldFaces`, `expectedFrom`; its slots only when the run ends). `tessellationParameters(info, opts)` gives the `tessParams` a run with `opts` by a tessellator of `info` sets, without a run. `signal` (an `AbortSignal`) stops the dispatch: the parts in flight finish, and `tessellateScene` throws its reason without filling any slot.

**Only some parts.** `parts` (indices) meshes only those; every other part is left as it is, its slots and `meshForExport` included, and a feed's parts not named are ignored. `kerne-cli convert` heals (cad-heal's `healScene`, its `parts` the same) and meshes only the parts with a B-rep and no `meshForExport`.

**Meshing as parts are healed.** `ready` (an `AsyncIterable` of part indices, `partFeed()`'s) holds each part back until it's given, so a part is meshed as soon as it's healed while others still heal, in the same pool: cad-heal's `healScene` tells `onReady(part)` as each part is ready. Among the parts given, `order` applies (`'cached'` asks `holds` as each arrives); when the feed ends, the parts it never gave go out; a feed that fails (`feed.fail(error)`) stops the dispatch and `tessellateScene` throws that error. The meshes, slots and diagnostics are the same however the parts arrive (each part's in the parts' order):

```ts
const feed = partFeed();
const healing = healScene(scene, { healer: poolHealer(pool, healModule), concurrency: n, onReady: feed.push })
  .then(feed.end, (e) => { feed.fail(e); throw e; });
const [, { meshes, diagnostics }] = await Promise.all([healing,
  tessellateScene(scene, pool, { concurrency: n, ready: feed })]);
```

**Times.** Each part's meshing time is set as `part.work.mesh` (a `WorkSpan`: `ms`, `startMs`, `endMs`), as healing's is `part.work.heal`: its jobs' times from when a worker took each (never their wait in a queue: each request carries a `meter`, a `WorkMeter`, which kerne-workers' pool tells and FallbackTessellator passes on to its fallback and tidier), plus tessellateScene's own work on the result; a backend on this thread, the call's time. The two phases overlap, so `workTimes(scene, startMs)` sums each phase's parts' times (`healMs`, `meshMs`, `healShare` = healMs / (healMs + meshMs)) and gives the wall time from `startMs` to the last part's end (`wallMs`). kerne-cli convert's summary prints them.

The deflections come from a meshing profile (`MESH_PROFILES`, the one place they're defined), each a distance, an angle between faces' normals and an angle along edges (the turn of an edge's tangent across a chord):

| Profile | Distance | Faces' angle | Edges' angle |
|---|---|---|---|
| `coarse` | 0.2 mm | 30 degrees | 15 degrees |
| `medium` (`DEFAULT_MESH_PROFILE`, used when nothing is given) | 0.1 mm | 15 degrees | 7.5 degrees |
| `fine` | 0.05 mm | 7.5 degrees | 3.75 degrees |
| custom (any of the three given) | above 0; kerne-cli convert any, the viewer 0.001 to 10 mm | above 0; kerne-cli convert up to 180 degrees, the viewer 1 to 90 (its links up to 90) | likewise |

`profile` names one; `linearDeflection`, `angularDeflection` and `edgeAngularDeflection`, as in the example, replace the profile's values, any of them; the two angles are independent, so an `angularDeflection` given alone keeps the profile's edges' angle (only deflections with no edges' angle at all, such as a backend's request made without a profile, get edges at half the faces' angle: `EDGE_ANGLE_RATIO`, `edgeAngle(d)`). `meshDeflections(opts)` gives the result, `meshProfileOf(deflections)` the profile they match, if any. `minAngle` and `target` add the shape limits. `memoryBudget` (bytes) goes with every part's request to a backend that counts it: tess-kerne lowers a face's point cap to fit what the part holds and its meshing takes, with a warning naming the faces (its default WebAssembly's 4 GB less half a GB; lower on phones).

The options, each on by default unless said: `edges` (keep B-rep edges in the meshes; off), `measures` (ask for faces' measures where the part has none, kept as `Part.measures`), `oracle` (the area oracle's areas in the measures where the backend's are off), `records` (each face's triage record with the mesh, `Mesh.faceTriageRecords`; off, on with a target), `target` (judge by a target, withholding faces in error; none), `join`, `fill` and `fillTolerance` (the repairs), `orient` (turn shells that face into the material), `tidier` (where the join, fill and orientation run: a pool's workers, a part whose cleanup fails there failing; none, this thread: "Where results are tidied"), `dropDegenerate`, `manifold` (the closed-shell check), `outlines` (outlines of faces that fail; off), `order`.

- **Slots:** each mesh becomes its part's mesh for the target (`meshForRendering`, `meshForManufacturing` or `meshForAnalysis`; with `forExport`, `meshForExport` too), saying how it was made (`tessParams`: the backends, the target, the limits asked; `withheldFaces`, `facesFromFallback`, `faceTriageRecords`); a part that fails loses the slot's earlier mesh, so no older mesh stands for this run's. Vertices aren't merged: a mesh keeps the vertices as the backend shipped them, so a point where faces meet may be a vertex of each face (meshes still meet exactly along shared edges where joined); what needs one vertex per position welds a copy (`weld`: 3MF's export, the closed-shell check).
- **The order parts go out in** (`dispatchOrder`, `PartOrder`; `tessellateScene`'s and cad-heal's `healScene`'s `order`): `'file'` (the default), `'largest'` (the largest model, its buffer's bytes, first; ties in file order), or `'cached'` (the parts a caching tessellator `holds` first, in file order, then the rest largest first; the viewer's). The meshes, healed models and diagnostics are the same either way; only when each arrives changes.
- **The profiles' angles:** each profile has a faces' angle (between adjacent normals) and an edges' angle, half of it (the turn of an edge's tangent across a chord). tess-kerne takes both; OCCT is given the faces' angle and SMLib the edges' (each has one angle for both). Every key on deflections has both: a mesh's `tessParams`, the cache's key, `kerne-cli convert --edge-angular-deflection`. Faces are judged against the faces' angle.
- **Repairs, in every mesh,** each with a diagnostic, so every consumer of the scene gets the repaired mesh: faces whose meshes don't meet along a model edge but each reach the whole edge are joined exactly (`joinEdges`; the backend is asked for edges to join by, kept only if `edges` asks), faces no backend meshed that are narrower than the deflection are filled from their rim's points (`fillFaces`), solids' shells whose meshes face into the material are turned over in the mesh (`orientResult`), and so are closed shells that are inside out and enclosed by nothing else (`orientShells`), and triangles with two corners at one position are dropped. `join: false`, `fill: false`, `orient: false` and `dropDegenerate: false` keep the backend's meshes as they are. Details in [The repairs](#the-repairs).
- **Shells facing into the material:** sources give some (voids' closed shells already facing into the void and then used reversed; closed sheets made solids), and the model takes them as given, so a backend that follows the model's normals (SMLib) meshes them inside out, while OCCT's healing turns them. `orientResult` turns the meshes (a warning naming the shells; `orient: false` opts out), judged by the sign of a closed, consistently wound shell mesh's volume (a solid's first shell positive, the rest negative; not judged where the volume is within the shell's area times the deflection, a face of it is another shell's too, or a later shell's box isn't inside the first's). Then closed shells that are inside out and enclosed by nothing else are turned over (`orientShells`, by the mesh alone). The B-rep and its exports keep the source's orientation.
- **Thin meshes** (`thinMesh`, thin-mesh.ts; the encoders in thin.ts): every tessellated mesh has each face's triangles reordered for the vertex cache (Forsyth's order), its vertices renumbered in order of first use and its indices narrowed to 16 bits where every vertex fits. The lossy parts are on by default, each with its opt-out (`octNormals: false`, `quantizePositions: false`): `octNormals` stores normals as oct16 (2 bytes a vertex, within 0.65 degrees), and `quantizePositions` (the rendering target only) stores positions on one 16-bit grid per part where its error, half a step on each axis, is at most an eighth of the linear deflection, dropping the triangles it collapses (kept with `dropDegenerate: false`: `thinMesh`'s `keepCollapsed`), and recomputes the mesh's box; `tessParams` says what was done (`octNormals`, `positionStep`), and `positionError(tessParams)` is the grid's worst error, which readers of the records' distances (measured before the grid) add, as step-export's accuracy parameters do. Consumers read any mesh through `floatPositions`, `floatNormals` and `wideIndices` (each a plain mesh's own array), or `fatMesh` for a whole plain mesh; what rebuilds a mesh (`scaleMesh`, `stretchMesh`, `orientShells` turning shells) gives plain arrays. Thinning grows with the part, so with a pool it runs in the pool's workers (`thinner`: `poolThinner(pool, module)`, `thinJob`, under the pool's limits; `kerne-cli convert` thins in the primary's pool), else on the calling thread, the same mesh either way; one that fails or times out there fails the part as a tidy does (`tessellation.failed`, its data's `thinning`), never thinned on the calling thread instead. A mesh on a grid serves rendering alone: a file's mesh whose `tessParams` give a `positionStep` never fills the manufacturing or analysis slot (`chooseFileMeshes`).
- **Wireframe curves and points** come in the result (a model's curve items, wire bodies' edges, point items); `tessellateScene` warns, per part, of any no backend delivered.
- **The sphere:** when it's done, `tessellateScene` makes the scene's sphere again from the meshes, unless it's the file's.

## Faces that fail to mesh

`tessellateScene` (`measures`, default true) asks the backend for each face's measures where the part has none, and keeps them as `Part.measures`, which the viewer's Details shows (the oracle's area as the area on the exact geometry). The area oracle is the thread's (`setAreaOracle`; `oracleAreas`, `oracleMeasures`): in a worker pool's workers cad-oracle's (planes, quadrics, extrusions, revolutions and free-form faces), else cad-scene's own (planes and quadrics). Without measures, a face fails only with no triangles.

- **`faceFailures(mesh, { expected, measured: { measures, deflection } })`** judges each face's triangles against its measures: `failed` (no triangles, for a face over d x d), `partly` (short by more than max(3 % of A, d x P)), `excess` (over by more than max(10 % of A, d x P)), `unverified` (triangles but no sound area: the backend found it unsound, or over 1e20: `MAX_PLAUSIBLE_AREA`), with A the face's area, d the linear deflection and P the perimeter (`MISSING_FRACTION`, `EXCESS_FRACTION`, `BOUNDARY_SLACK`). The fractions are relative tolerances, and d x P allows the strip along its boundary that a legitimate mesh, up to d inside the surface, may lose. A mesh can't legitimately be over its face by d x P, only by its boundary chords cutting past concave edges, so where the judge has the model and A is the area oracle's, the excess allowance is max(10 % of A, 1.5 x B) instead, B the bulge of the face's boundary chords past its edge curves within the surface (`bulge.ts`, `BULGE_FACTOR`; for faces one shell uses, over by more than 10 % but within d x P). A face several shells use (AP209's solids sharing faces) is meshed once in each under its one id and judged against its measures times its uses (`FaceMeasures.uses`).
- **The area oracle in the measures** (`oracle`, default on): where the result has the oracle's area for a face and the backend's measure is unsound or missing, or more than 1 % off it (`ORACLE_DISAGREE`) where the oracle's error is within 1e-3 of its area (`ORACLE_REPLACE`), `Part.measures` keeps the oracle's area and perimeter, with a warning per part counting those replaced and `by` saying so (`occt ..., the area oracle's for 2 faces`): a backend can mesh a face wrongly and measure it as wrongly. `oracle: false` keeps the backend's.
- **Errors** (each a warning instead under a target whose `crit-manifold` only warns, rendering's): faces meshed short of or over their area ("N faces meshed short of or over their measured area: #ids"), beside the backends' "N faces failed to mesh"; **open edges** from every backend ("N edges along which the meshes of the faces they join don't meet": `openEdges`, the model edges two or more meshed faces use with a polyline segment only one triangle has, vertices matched by exact position; a free edge isn't counted); and **meshes that aren't a closed, oriented manifold** over the model's closed shells whose faces all have triangles (`shellDefects`, `manifold.ts`; `manifold: false` opts out): the mesh one vertex per class where its vertex classes are the model's topology (`splitOfBy` `topology`), else welded at exact positions, every mesh edge used exactly twice, once each way, every vertex's triangles one closed fan; topology only, no self-intersection test; degenerate triangles not judged. Its message names the first three bad edges (the model edge each lies on and each face's uses), and the faces it names go on the mesh as `Mesh.defectFaces` (with those edges' segments as `Mesh.defectEdgePositions`) for consumers that mark them. It sees what no other check does: a face meshed as its complement with its area right, or wound against its neighbours; and, by the classes, a part closed by position but not by topology (faces whose points only coincide, not shared by the model): its edges there are open, the diagnostic's `apart` counting those closed by position, so such a part fails under manufacturing and analysis and is warned of under rendering.
- **Failed faces' outlines** (`outlines`): the backend's polylines for a wholly failed face, else the model's (`faceOutlines`, every face listed by the model, so a face missing from the mesh is found too); for a part that failed, a mesh of its faces' outlines alone. `faceOutlines(d, origin, { linearDeflection, angularDeflection }, faces?, geometry?)` makes them from a B-rep model, each face's (or the given face ids') edges once: along their 3D curves from start to end by cad-geom's `edgeParams` (lines by their ends, polylines by their corners, circles and ellipses stepped by the deflections, others subdivided until their chords are within the linear deflection; at most `MAX_OUTLINE_POINTS` points an edge), an edge without a 3D curve or parameters through its p-curve on the surface, else straight between its vertices. It needs cad-geom's module loaded on the thread (cad-geom's `init`; kerne-workers' `oracleHere`): `tessellateScene` throws its `GeometryError` `notReady` without it, never a `mesh.outlineFailed` warning, since the host's wiring is at fault, not the part.

## The repairs

- **The exact join** (`joinEdges`, `joinResult`; in `tessellateScene` by default, `join: false` opting out, and in `FallbackTessellator` before it judges): along each open edge, each face's own boundary is walked along its loop from its point nearest the edge's start to its point nearest the end, both ways round, every point within the linear deflection of the edge's polyline: the way that gets there. Where every face's walk reaches the end, its points off the polyline by more than `JOIN_SNAP` are moved onto it (where moving would turn a triangle over, all the faces' points stay and the others split at them), its ends within `JOIN_CORNER` (half the deflection) of the edge's ends onto them, however close; then the points of all the faces in order along the edge are the joined edge's: points within `JOIN_SNAP` (1 % of the deflection) made one, each face's boundary segments split at the points it lacks (the triangle on the segment a fan from its third corner), the edge's polylines one. Not joined, said why (`skipped`, a `JoinSkip` kind per edge, `JOIN_SKIP_WORDS` its words, and for `splitFlips` its `flips`, a `SplitFlipsWhy` for each of the two ways it tries (`moved`, the points moved onto the edge, absent where that way stopped at corners apart; `kept`, left where they are): `fanTurns` a fan from the split triangle's third corner turned or of no area, `moveTurns` a moved point turning over a triangle at it, `twoSplits` one triangle split on two sides; `fillFaces`' a `FillSkip`, `zipFaces`' a `ZipSkip` with its band's reason, `zipSkipWords`; and `culprits` naming the face to blame): a face's corner off the edge's end, a boundary leaving the edge, corners too far apart, a face's points out of order along the edge, polylines that don't chain, a split or move that would turn a triangle over. The open-edge error becomes one for the edges left.
- **The seam zip** (`zipFaces`, `zipResult`; in `FallbackTessellator` before the join, on the per-face fallback's composite, `zip: false` opting out): a face taken from the fallback with an edge to the primary's faces the join would leave open is made again along every edge whose polyline its own mesh lacks: along each run of such edges (each shared with one primary face whose mesh has the edge's polyline, or lies within the width of it), its triangles with a boundary segment along the run are dropped and the band between the run's polylines (never moved) and the dropped triangles' inner side is zipped, each step the triangle facing as the face's vertex normals say, the shorter new edge where both do. A ring (two loops, each all open) is zipped between its loops; a face of one loop from its loop's polylines alone, split where farthest from its first point, else at two of its corners (up to `ZIP_SPLIT_CORNERS`, every pair tried, the split whose longest new edge is shortest). Only where every segment of the face's boundary is along a joined edge or within `ZIP_WIDTH` (1) x the deflection of a run, and the result an oriented manifold whose boundary is its edges' polylines; else the face is left as it was, said why. An open edge of three or more faces isn't zipped (an info diagnostic says how far apart its polylines are).
- **The sliver fill** (`fillFaces`, `fillResult`; in `tessellateScene` by default, `fill: false` opting out, and in `FallbackTessellator` after the join, before judging): a face without triangles, of one loop of edges each with a polyline, its rim those polylines chained into a loop, split at its two corners farthest apart (its two points farthest apart where it has fewer than two corners), the two sides within `FILL_WIDTH` (1) x the deflection of each other, or within the face's own tolerance (`faceTolerance`: the largest of the face's, its edges' and their vertices'; `fillTolerance: false` opts out): a strip of triangles between them, wound against its neighbours' use of the rim, kept where its area agrees with the face's exact area. Its points are the rim's, the neighbours' own, so it meets them exactly. Where two consecutive triangles face apart (a fold), the strip is made again taking at each step only a triangle facing as the one before it; a face filled for its tolerance whose sides cross, so that no strip faces one way, is kept folded as a last resort (`Filled.byTolerance`, `Filled.folded`). A warning names the faces filled; the faces-failed error counts those left.
- **Orientation and degenerate triangles:** `orientResult` and `orientShells` ([Tessellating](#tessellating-tessellatescene)); `dropDegenerate(mesh)` drops triangles with two corners at one position, which cover nothing and would join pieces that only touch there; slivers with three distinct corners stay. Where the mesh's classes are the model's topology, a dropped triangle's corners at one position are made one class (`splitAfterCollapse`): two vertices of a model edge shorter than a float32 step are one position in the output, and without the join the edges beside the dropped triangle would be open by the classes. `weld(positions)` merges vertices by exact position and `manifoldProblems(positions, triangles)` says, as data (`ManifoldProblem`: edges on one triangle, on more than two or on two the same way, counted; too few triangles; inside out), what keeps a welded mesh from being a closed, oriented manifold of positive volume (a 3MF `model`), and `manifoldWords` says one in words; the helpers behind the checks and the 3MF exporter. `buildMesh(raw, creaseAngle, unit)` makes a scene mesh from a triangle soup over shared vertices, for the importers of formats that give no normals (3MF's): a face per property (a colour, a group), each corner's normal the angle-weighted sum of its neighbours' within the crease angle, positions in millimetres about the centre of the vertices' box.

## The fallback (`FallbackTessellator`)

- **The rule** (`FallbackTessellator(primary, fallback, { join, fill, fillTolerance, zip, orient, tidier })`; `kerne-cli convert --fallback`, the viewer's Fallback): each part goes to the primary, its result tidied and its faces classed under the request's target (`TessellationRequest.target`, required); where the target's trigger names faces (`wantsFallback`), or the primary failed the part, the part goes to the fallback, and the faces named are chosen between the two meshes by triage ([Targets](#targets-judging-meshes-and-the-fallback-triage)). The result names its backend (`TessellationResult.backend`, which the level and the measures' `by` record), with a warning naming the faces taken from the fallback (`fallback.faces`) or the part it meshed whole (`fallback.part`), or an info diagnostic where the fallback's was no better (`fallback.noBetter`). Both are asked for measures and records (to judge by).
- **The judge** (`judgeResult(result, model, deflection)`): what's wrong with a result as data (`Verdict.problems`, `MeshProblem`s by kind: thrown, no triangles, faces failed, partly or over their area, past the backend's limits, edges open, not a manifold, another error carried with its code and data), never words; `fallback.part`'s and `fallback.noBetter`'s problems are its. A face's area is the area oracle's where it trusts one (the result's `oracle`), else the backend's own measure, which can be as wrong as its mesh. It doesn't choose: the target does.
- **Faces from the fallback:** the faces triage takes from the fallback are composed into the primary's result (`composeResults(model, a, b, faces)`: their triangles, measures, and the polylines of edges only they use; only the vertices the composite's triangles use), and the composite zipped, joined, filled and oriented.
- **Wireframe curves and points** the chosen result lacks are taken from the fallback's (the one made for the faces, else asked for them alone), with a warning each; where the fallback meshed all of a part, one warning for the part.
- **Where results are tidied** (`tidier`, FallbackTessellator's and `tessellateScene`'s; `tidyResult`, `tidyHere`, `tidyJob`, `poolTidier`, `tidySteps`, `tidyingOf`): each result's zip, join, fill and orientation, the per-face composite (`composeResults`) and the join's report on it (its edges still open, their culprits) run in a pool's workers through a `Tidier` (`poolTidier(pool, module)`, under the pool's `timeoutMs` and `cpuTimeoutMs`; `kerne-cli convert` tidies in the primary's pool), or on the calling thread where none is given (no pool); the output byte for byte the same either way. A tidy that fails or times out in the pool fails the part, as a backend's failure does: the pool's `PoolError`, its code and fields kept and the tidying's steps as data (`tidySteps`, in the diagnostic's data too: `['join', 'fill', 'orient']`), its message naming them (`tessellation failed: tidying (join, fill, orient) timed out after 900000 ms of CPU time`), no mesh, never tidied on the calling thread instead nor kept untidied. On a large part a tidy takes seconds, which on the thread that dispatches parts holds every worker idle. The join's and the zip's nearest points on a polyline go through a tree of its segments' boxes (`nearest.ts`), the scan's answer exactly.
- **A file's mesh judged** (`judgeMeshHere`, `judgeMeshJob`, `poolJudge`, `JudgeMeshRequest`, `JudgedMesh`): a mesh not made here (`Part.meshesFromFile`) given its triage records as a backend's result gets them, its faces matched to the model's by `source` (step-import maps a tessellated face to its B-rep face by its `geometric_link`): a row for every face of the model and of the mesh (a model face the mesh lacks, 0 triangles: `crit-complete`'s error), the area oracle's areas, the mesh judge's distance and angle, the part's size by cad-geom, the edges wound against another face's (`recordAcross`), and the faces at a defect of the closed shells (`shellDefects`); without a model, the mesh's own faces, distance and angle not applicable. `deflection` is what it's judged at (`crit-area`'s slack): the mesh's `tessParams` deflection where it has one, else the caller's in effect; `angularDeflection` likewise, for the mesh judge (absent, no triangles left out). With a pool it runs in the workers (`poolJudge`, as `poolTidier`), whose threads have the judge and the oracle; without one, on the calling thread, which must have them (kerne-workers' `oracleHere`). `judgeMeshJob` names the model and analysis it judged against (`sourceBrepHash`, for the mesh's own). Classing the records (triage) and choosing a mesh are the caller's.
- **Measures without meshing** (`measureScene`, `measureHere`, `measureJob`, `poolMeasurer`, `sourceBrepHash`): the parts a tessellation leaves alone (their meshes from the file) given `Part.measures` all the same, the area oracle's area and perimeter of each face it measures (`by` `ORACLE_MEASURED`; `uses` where several shells use a face; the oracle's error beside), named by the model and analysis they're of (`sourceBrepHash`: SHA-256 over the model buffer's digest then the analysis buffer's where there is one). Healing comes first where it's wanted (cad-heal's `healScene` with the same `parts`), so the measures are of the model as it is; a part whose measures already name its current model and analysis is left as it is (`again` to measure it anyway); a failure keeps what the part had, with `pool.measureFailed` (the error and its code). With a pool it runs in the workers (`poolMeasurer`), else here.
- **`holds(req)`** is the primary's (tess-cache's `CachedTessellator.holds`), for `order: 'cached'`.

## The area oracle

Where judging and measures get a face's exact area and perimeter: the thread's area oracle (`area-oracle.ts`: `AreaOracle`, `setAreaOracle`, `areaOracle`, `oracleAreas`, `oracleMeasures`). cad-oracle's is the only one (its `areaOracle`, on every surface kind with stated errors); cad-scene has none of its own. Every host that judges meshes or asks for measures sets it at startup (kerne-workers' `oracleHere` does, on each worker and on the hosts that record), and a thread that asks with none set throws `AreaOracleError` (`noAreaOracle`): a host's wiring bug, as a missing mesh judge is. A thread that can have none sets `NO_AREA_ORACLE`, which gives no areas, so the faces it would judge are unverified. The independent reference cad-oracle is checked by (Green's theorem on the five elementary surfaces, sampled edges, its own nearest-point search) is cad-oracle's test reference, `test/reference/area-model.ts` (its method and limits in cad-oracle's `docs/dev-notes.md`).

- **At runtime:** the backends' adapters add the thread's oracle's areas to results with measures (`oracleMeasures`, `TessellationResult.oracle`, each with its error), in the workers beside the meshing, and the caches keep them: cad-oracle's (`areaOracle`: trusted within 1e-2, `JUDGE_RELATIVE`, a third of the judge's 3 % short limit; a coedge without a p-curve measured through the projection tess-kerne's mesher hands over, else through the oracle's own), loaded on a worker's first request with measures, the pool's backend version naming it (`AREA_ORACLE_ID`) so cached results miss when it changes. Its areas replace a backend's measure where they differ by more than `ORACLE_DISAGREE` and its error is within `ORACLE_REPLACE`.

## Targets: judging meshes and the fallback (triage)

What follows is backend-neutral: cad-scene judges and chooses among meshes whoever made them, so it applies to kerne-smlib's and kerne-occt's results as much as to tess-kerne's. Its code is here (`targets.ts`, `records.ts`, `fallback.ts`, `tessellate.ts`), with cad-oracle's judge (`judge.ts`, the area oracle) and kerne-cli's `kerne-cli convert --target`. What users see of it is the name of the **target**: *rendering*, *manufacturing* or *analysis* (the viewer's Target pulldown in Settings' B-Rep Meshing, `kerne-cli convert --target`).

Besides choosing the target, the user also selects a **profile** for tessellation (see [above](#tessellating-tessellatescene)).  The target defines how [criteria](#target-criteria) are [dispositioned](#how-targets-disposition-criteria) with respect to the tradeoff between triangle count and mesh quality, as well as how meshes are judged as usable or not and compared for quality when meshes from multiple backends are made.  The profile is orthogonal to the target: the profile defines the deflection (mm), surface angle (deg), and edge angle (deg) error limits to which the tessellator aims to adhere.

There are three defined targets:

* The **rendering target** is for interactive viewing (the viewer's default), collision meshes and offline rendering. It floors a part's linear deflection at 1e-5 of the part's size (the diagonal of its B-rep vertices' box, from the model itself: `deflectionFor`, `modelSize`), so a very large part meshes coarser where a finer mesh would show nothing more on screen: 1.3 mm on a 130 m part, none on parts under 10 m at the medium profile. Its meshes are judged, and its file meshes chosen, at the floored deflection; the part's memory budget stays the backstop under every target.
* The **manufacturing target** is for slicers (3MF) and mesh booleans (such as Manifold).
* The **analysis target** is for simulation (CFD, FEA), where the smallest angle and the longest edge matter.  The analysis target makes about 4 times the number of triangles on the test corpus vs the rendering target, both at the medium profile, by design: most of the increase comes from its stretch limit of 1 on elementary faces (about 77%), the rest from the free-form faces' stretch limit (about 15%) and the elementary faces' width-relative size (about 8%).

The targets are data, cad-scene's `TARGETS`; `kerne-cli convert --describe-target <name>` prints one's levels, each true limit's formula, its meshing limits and when it asks the fallback.


### The rules

- **Triage only selects:** it picks among the meshes the backends deliver and never asks for another meshing; what a backend can do about its own failures (tess-kerne's retries, its point-cap freeze, its repairs of turned triangles) it does inside itself before it reports.
- **Backends are told the true limits:** the profile's deflections (under rendering, the linear one floored by the part's size), and where a target sets them the smallest angle, the longest edge, elementary faces' stretch cap and width, shape flips and the thin facets' tilt bound, in each request; a backend that can't aim at a limit (OCCT and SMLib have no longest edge) is only judged by it.
- **A backend reports, it doesn't refuse:** tess-kerne delivers its best manifold mesh of every face it can mesh manifold, with its record; triage decides whether it's used. A face no backend meshes manifold is a hole.
- **A fallback mesh that meets every true limit is used.** The rest of the rules matter only where neither mesh does.

### Target criteria

Each face's mesh is measured by these, in this order (the tie-break's order too). Each criterion's name is `crit-` and a few words (letters, digits and dashes), the name it goes by everywhere. The true limit is what a mesh should meet; the target sets the multiple of it past which a mesh is warned of and the one past which it is an error.

| Criterion | What it measures | True limit | For OCCT and SMLib |
|---|---|---|---|
| `crit-complete` | Complete: the face has triangles (warned of where only the sliver fill meshed it, judged on the filled mesh) | | measured |
| `crit-manifold` | Manifold: within the face, and sewn into its shell after the exact join; under a target where it's an error (manufacturing, analysis), no edge it and another face both use the same way (a face wound against its neighbours, each of them in error), and no vertex of more than one fan, within the face or across faces (two shells touching at a point, each fan its own vertex class, pass: geometric incidence isn't checked); the part's mesh closed by its vertex classes where they're by topology, not only by position (`shellDefects`) | | measured |
| `crit-oriented` | Oriented: a closed shell's mesh faces out (turned over and warned of where it doesn't) | | measured |
| `crit-area` | Area against the area oracle's, where it trusts one (its error within 1% of it, `JUDGE_RELATIVE`) | short by more than max(3% of A, d x P), over by more than max(10% of A, d x P); a face one shell uses, over by more than 10% but within d x P, over by more than 1.5 x its boundary chords' bulge where that can be measured (`MISSING_FRACTION`, `EXCESS_FRACTION`, `BULGE_FACTOR`) | measured |
| `crit-distance` | Distance from the surface | max(d, the face's tolerance, the largest of its edges' tolerances, each its end vertices' too: `EdgeRecords.tolerance`) | tess-kerne's own; others' by the mesh judge |
| `crit-edge-distance` | Distance of the face's edges' polylines from their 3D curves, the face classed by its worst edge against that edge's limit (an edge past it classes every face using it); unchecked where none of its edges has a value, passed where none applies (no 3D curve) | max(d, the edge's tolerance) | tess-kerne's own bound; others' by the mesh judge's `judgeEdges` |
| `crit-angle` | Angle between normals, the facet's against the surface's turned by the face's sense | the angular deflection | tess-kerne's own; others' by the mesh judge |
| `crit-turned` | Turned triangles: a facet against the mean of its corners' normals, as shipped | none | measured |
| `crit-folds` | Folds: two triangles sharing an edge, wound consistently, their facets more than 90 degrees apart; judged by the folded triangles' share of the face's mesh area | none | measured |
| `crit-smallest-angle` | Smallest triangle angle (in 3D) | the target's minAngle, 10 degrees | measured |
| `crit-longest-edge` | Longest edge | none, or 5% of the part's size under analysis | measured |
| `crit-triangles` | Triangles per face | min(ceiling, max(200,000, 64 x the face's expected count)); the ceiling 10M on desktops, 2M on phones and tablets (`H_FLOOR`, `H_MULTIPLE`) | where an expected count is known |
| `crit-degenerate` | Degenerate triangles (two corners at one position) | none | measured; dropped and counted |
| `crit-self-intersection` | Geometric self-intersection | not checked | |

`crit-distance` and `crit-angle` of a backend other than tess-kerne (and of faces tess-kerne didn't mesh itself) are the thread's mesh judge's (`setMeshJudge`, `meshJudge`: kerne-workers' workers set cad-oracle's, and its `oracleHere` sets it on any other thread that records or tidies results), sampled, never "passed", given the linear and angular deflections the mesh was made for (the request's; `crit-angle` leaves out the triangles whose corners the angle allows, `angleExcludedTriangles`, none where no angle is given); a thread with faces to judge and no judge set throws `MeshJudgeError` (`noMeshJudge`: a host's wiring bug, whose records would differ from a worker's), and one that sets `NO_MESH_JUDGE` (it can have none) leaves them `CHECK.unmeasured`, "unchecked"; a face whose shell `orientResult` turned is judged again on the turned mesh where healing oriented the shells, else its `crit-angle` is unchecked; `crit-area`'s bulge (its boundary chords' nearest points on the face's edges) is cad-geom's search (`invertCurve` over each edge's parameters), so a thread that records results with their models must have cad-geom's module loaded (cad-geom's `init`; kerne-workers' workers load it, and its `oracleHere` with the judge), else `GeometryError` `notReady`; the part's size (`crit-longest-edge`'s reference) is cad-geom's `partSize` wherever records are made, on a pool's workers or by `tessellateScene` or `FallbackTessellator` on their own thread for a backend that gives none, so the two agree to the bit (from the same module, which needs loading on that thread just as for the bulge, else `notReady` thrown; any other failure leaves it NaN with a `pool.recordInputsFailed` warning); where the oracle trusts no area, `crit-area` is "unverified", and "unmeasurable" (an error in every target) where besides the backend's own measure finds the face unsound (OCCT's `valid`). `crit-edge-distance` likewise: an edge tess-kerne bounds is its bound, any other the judge's `judgeEdges` (optional: a judge without it leaves the edges unmeasured), sampled, at the request's linear deflection; a thread with edges to judge and no judge set throws `MeshJudgeError` as for faces. The expected count (`crit-triangles`) is triage's, not the records': tess-kerne's own faces the count their cap meshed to (`TessellationResult.reported`), so they can't fail `crit-triangles`; any other backend's face tess-kerne's size metric's (`expectedCounts`), counted by the pool's triage job; none where neither (on a thread without a pool, for a backend that reports none). `FallbackTessellator` triages both meshes, and the composite, by the primary's reported counts, else the fallback's where only it reports them.

### How targets disposition criteria

| Criterion | Rendering | Manufacturing | Analysis |
|---|---|---|---|
| `crit-complete` | error | error | error |
| `crit-manifold` | warn | error | error |
| `crit-oriented` | warn | warn | warn |
| `crit-area` | warn past the true limit; error past 25% | warn; error past 15% | error past the true limit |
| `crit-distance` | warn past 1 x; error past 10 x | warn past 1 x; error past 2 x | warn past 1 x; error past 2 x |
| `crit-edge-distance` | warn past 1 x; error past 10 x | warn past 1 x; error past 2 x | warn past 1 x; error past 2 x |
| `crit-angle` | warn past 1 x | warn past 1 x; error past 2 x | warn past 1 x; error past 2 x |
| `crit-turned` | warn | warn | warn |
| `crit-folds` | warn past 0.1% of the area; error past 5% | warn; error past 1% | warn; error past 0.1% |
| `crit-smallest-angle` | not judged (10 degrees still asked of the backends) | warn | warn past 1 x; error past 1.5 x |
| `crit-longest-edge` | warn | warn | warn past 1 x; error past 1.5 x (true limit 5% of the part's size) |
| `crit-triangles` | error past 1 x | error past 1 x | error past 1 x |
| `crit-degenerate` | warn | warn | warn |
| `crit-self-intersection` | not checked | not checked | not checked |
| meshing asked | minAngle 10 degrees; the linear deflection floored at 1e-5 x the part's size (`deflectionFloor`); thin facets' tilt unbounded (`thinTilt` 0) | and elementary faces' stretch capped at 16; thin facets' tilt at most 2 x the angle (`thinTilt` 2) | elementary faces' stretch capped at 1 (1.5 past 200,000 expected triangles) and their size at their width, free-form faces' stretch capped at 1 (their point cap 8 x their expected count; their own past 200,000 expected triangles, with a warning: `freeFormStretchBudget`), the longest edge 5%, shape flips, thin facets' tilt at most 2 x the angle |
| time per part (in a worker) | the pool's (kerne-workers' 120 s) | the pool's, raised to 0.461 ms per expected triangle where that's more (`limits.msPerTriangle`, `MS_PER_EXPECTED_TRIANGLE`) | 15 minutes (`limits.timeoutMs`; a host's lower limit wins: `targetTimeoutMs`), raised as manufacturing's |
| fallback asked | where a face is in error | where a face is in error | where a face misses any true limit |

**A huge part's time** (`timeLimited`, `countExpected`): manufacturing and analysis mesh a part at the deflection asked whatever its size, so a part's time limit grows with the work it's expected to take, not with its size. Before posting a part under them, `tessellateScene` counts each face's expected triangles at the request's parameters, each at most the target's ceiling, and the request carries their sum at `limits.msPerTriangle` as its `timeLimit`. It counts by default, with the tessellator's own `countExpected` (kerne-workers' `PooledTessellator`: tess-kerne's expected-counts job in the pool's workers, under the pool's own limits; `FallbackTessellator`, tess-cache's `CachedTessellator` and step-export's `StepTessellator` pass on their backends'), so every caller with a pool gets it; `countExpected: false` opts out, a function of the caller's replaces it, and a part the tessellator already holds (a cache's) isn't counted. Each pooled backend that serves the part, primary and fallback alike, raises its pool's limits to it where they're lower (kerne-workers' `raisedLimits`: the CPU limit, or the wall limit where there's none, to it, the other by the same factor), the result saying so (`mesh.timeLimitRaised`, info). The part's memory budget still bounds its triangles, and so its time. A count that fails, or a tessellator without `countExpected` (a backend on the calling thread: `kerne-cli convert --workers 0`), leaves the backends' limits as they are. The count costs about a twentieth of the time it grants or less (16 to 24 us an expected triangle against 461 us), measured on healed models under manufacturing (one tess-kerne worker; Apple M5 Max, Node 26.13.1): over the demo models' 3,408 B-rep parts at medium, 15 ms per part at the median, 0.61 s at the 95th percentile, 15.6 s at most (race-car #172440, 205,000 expected triangles), 16 ms per thousand expected triangles overall; over the third-party corpus's 3,258, 1.7 ms, 0.23 s, 39 s at most and 24 ms per thousand. One part counts about as slowly as it meshes: 2.stp #342 (39 s for 42,000 expected triangles). Rendering's limit is never raised: its floor keeps a huge part's triangles in bounds instead. `MS_PER_EXPECTED_TRIANGLE` is twice the slowest time per expected triangle seen (healed models meshed under rendering), for a slower core and a loaded host.

### Choosing a mesh

![Choosing a mesh](diagrams/choosing-a-mesh.svg)

Only the faces the trigger names choose between the two meshes; a face merely warned of under rendering or manufacturing keeps the primary's. The fallback's whole mesh is never taken where the primary has one.

### A file's meshes (`chooseFileMeshes`)

`chooseFileMeshes(scene, { target, linearDeflection, angularDeflection, forExport?, triage? })` fills each part's slot for the target (and `meshForExport` with `forExport`) from its `meshesFromFile`, by their records, before anything is meshed: a file mesh qualifies where triage under the target, at the deflections in effect (rendering's floored by the part's size), sends none of its faces to the fallback (`wantsFallback`: under analysis a warning too), and the coarsest that qualifies (fewest triangles, the file's order on a tie) is taken. A B-rep part's file mesh must also have a record of every face of the model with its distance and angle measured (a mesh nobody judged proves nothing; `unmeasurable` is classed as triage classes it), and, where it carries `tessParams`, a deflection and surface angle no looser than those in effect (crit-area was judged at its own); a B-rep part none of whose file meshes qualifies is left to be tessellated. A part without a B-rep takes its best whatever: one that qualifies, else the one with the fewest faces failing (then the coarsest), its faces in error in a `target.summary` warning as `kept` and, where it has any, the part in the result's `failing`; one without records as it is. `triage` counts a B-rep part's expected triangles (crit-triangles) as tessellation's does; without it, none. `judgeFileMeshes(scene, { judge, target, linearDeflection, concurrency? })` first gives every file mesh without records its records and defect faces, judged (`judge`: `poolJudge` in a pool's workers, else `judgeMeshJob` here) against its part's model as it is, at its own deflection (`tessParams`) where it says one, else the one in effect (floored for a B-rep part); a judging that fails leaves the mesh without records, with a `pool.judgeFailed` warning (a B-rep part is then tessellated). `kerne-cli convert` heals every B-rep part first, then judges and chooses under its target against the healed models, then meshes the parts left (`partsToMesh`); with `--failing-parts refuse` (`--all-or-nothing`), a part in `failing` fails the run.

### What users see

- **Diagnostics** (`tessellateScene`): each face in error an error, each face warned of a warning, its source the face and its message the criteria past their levels with their values and whose mesh it is (`"face #91425: its mesh can't be checked against its area (occt finds its geometry unsound) (occt's mesh; an error under the rendering target's limits, so withheld)"`; a face without triangles names who didn't mesh it); and a warning per part counting the faces withheld and warned of by criterion, `crit-smallest-angle` and `crit-longest-edge` counted there alone unless the face is also warned of or in error for something else. A face the fallback mends has none; the fallback's own warning names the faces it took.
- **The viewer:** an error withholds the face's mesh and opens the problems dialog; a warning keeps the face, reachable later through the About box.
- **Parts failing an export's target** (`applyFailing(scene, target, choice, kept?)`, `failing.ts`): after the export meshes are made, before writing, the parts failing it (`failingParts`: no export mesh, or under manufacturing and analysis a face withheld or a mesh not a closed, oriented manifold, `notManifoldParts`) are dealt with as the host's choice says (`FailingParts`): `leaveOut` (the default) deletes their export meshes, each written without one (glTF a node, STEP its exact geometry alone, 3MF and STL nothing); `write` keeps them; `refuse` keeps them and returns `refused`, the host writing nothing. The parts without a B-rep kept with a file mesh in error (`chooseFileMeshes`' `failing`, as `kept`) count only under `refuse`. Its `target.partsFailing` diagnostic (`written`, `meshes`) is the host's to add: a warning, or an error where refused. kerne-cli convert's `--failing-parts` and the viewer's Export dialog are these choices.
- **`kerne-cli convert`**: every mesh output has a target, by default manufacturing for 3MF and for STEP with `--step-meshes`, rendering for glTF and three.js (`--target`, or `--rendering`, `--manufacturing`, `--analysis`, gives one; STEP without `--step-meshes` meshes nothing). Best effort by default: each face in error is withheld, its part written with a hole; a part failing the target (no mesh, or under manufacturing and analysis a face withheld or a mesh not a closed, oriented manifold) is written without meshes (glTF: a node without a mesh; 3MF: left out), a warning naming them (`target.partsFailing`, `written`); exit 0, or 3 with `--strict` where anything was withheld or left out. `--failing-parts write` writes them with their meshes all the same, `--failing-parts refuse` (or `--all-or-nothing`) makes a part failing the target fail the run (exit 4, nothing written); `--keep-failing-faces` keeps the faces in error in the mesh, each still said as an error.
- **Meshes and records:** a mesh records its target and its withheld faces (`Mesh.tessParams.target`, `Mesh.withheldFaces`). The per-face record behind the classes (`TessellationRequest.records`, `TessellationResult.records`, `FaceRecords`, cad-scene's `records.ts`) is described in [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/docs/dev-notes.md).

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; what each format's importer and exporter does is in its package's README, and what a part's B-rep model holds in [`@ncotb/cad-brep`'s](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md). Notes for working on this package (the reasons behind the rules, round trips, the corpus, triage's design): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/cad-scene.
