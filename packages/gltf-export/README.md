# @ncotb/gltf-export

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Scene model to glTF 2.0 (GLB, or .gltf with a .bin), written with glTF-Transform.

**API reference:** [@ncotb/gltf-export](https://ncotb.github.io/kerne/api/modules/_ncotb_gltf-export.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

<!--typst-begin-exclude-->
Contents:

* [Install](#install)
* [Dependencies](#dependencies)
* [Usage](#usage)
* [What it writes](#what-it-writes)
* [More](#more)
* [License](#license)
<!--typst-end-exclude-->

## Install

```sh
npm install @ncotb/gltf-export
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`cad-scene`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/README.md): the scene and its export view, the Y-up frame, and the extras it writes.
- [`@gltf-transform/core`](https://www.npmjs.com/package/@gltf-transform/core): building the glTF document and writing it as glTF or GLB.
- [`@gltf-transform/extensions`](https://www.npmjs.com/package/@gltf-transform/extensions): the extensions it writes: Draco and meshopt compression, GPU instancing, quantized meshes, unlit materials, node visibility.
- [`draco3dgltf`](https://www.npmjs.com/package/draco3dgltf): the Draco encoder, loaded only when Draco compression is asked for.
- [`meshoptimizer`](https://www.npmjs.com/package/meshoptimizer): the meshopt encoder, loaded only when meshopt compression is asked for.

Its tests also use [`gltf-validator`](https://www.npmjs.com/package/gltf-validator).

## Usage

Takes a scene (cad-scene) and its export view (`exportView`), and writes glTF 2.0 (GLB, or `.gltf` JSON with its buffer), through glTF-Transform, in chunks so a large model never has to be one string. The output is deterministic: the same scene gives the same bytes. Hidden instances are left out by default; edges, curves and points only where the view has them.

The examples use `assembly.stp`, a STEP assembly; the numbers in their comments are from `as1-oc-214-mat.stp` (kerne's test corpus: [gkv311's OCCT dataset](https://github.com/gkv311/opencascade-dataset)).

```ts
import fs from 'node:fs';
import { exportView, tessellateScene } from '@ncotb/cad-scene';
import { importStep } from '@ncotb/step-import';
import { OcctTessellator } from '@ncotb/kerne-occt';
import { glb, gltfDocument } from '@ncotb/gltf-export';

const { scene } = await importStep(fs.readFileSync('assembly.stp'));
const occt = new OcctTessellator();
await occt.init();
const meshing = { linearDeflection: 0.1, angularDeflection: 0.5 };
await tessellateScene(scene, occt, { ...meshing, edges: true });
occt.dispose();

// The export view, computed once for any number of exporters (each part's level at these settings); edges and
// curves only if asked for.
const view = exportView(scene, { ...meshing, edges: true });

// GLB (metres and Y up, as glTF has it), Draco-compressed, with hidden instances kept as KHR_node_visibility; or the
// glTF-Transform document, to process further (merge, ...) before writing it with glTF-Transform's own tools (which
// compress it with the encoder registered: `draco3d.encoder` from draco3dgltf, `meshopt.encoder` from meshoptimizer).
const { bytes, diagnostics } = await glb(scene, view, { hidden: 'extension', unlitLines: true });
fs.writeFileSync('assembly.glb', bytes);
const { document } = await gltfDocument(scene, view, { compression: 'none', extras: true });
console.log(document.getRoot().listMeshes().length, 'glTF meshes');   // 10 (5 of faces, 5 of edges)
```

Options (`glb`, `gltfJson`, `gltfDocument`): `name` (the scene's), `defaultColor`, `edgeColor`, `edgeKinds`, `doubleSided`, `extras` (glTF's `extras`), `meshRecords` (with `extras`, each part's mesh records on its node, which gltf-import reads back; default false), `hidden` (`'omit'`, the default, or `'extension'` for `KHR_node_visibility`), `unlitLines` (`KHR_materials_unlit` on edges, curves and points), `exclude` (leave edges, curves or points out even when the view has them), `compression` (`'draco'`, the default, `'meshopt'` or `'none'`), `dracoPositionBits` (default 14), `instancing` (`EXT_mesh_gpu_instancing`; default false), `manifold` (`EXT_mesh_manifold`; default false), `keepEmpty` (keep tree nodes with nothing to draw beneath them) and `unit` (millimetres per unit written; default metres, glTF's convention). A primitive with more faces than `MAX_DRACO_FACES` (65,535) with Draco and extras throws a `GltfError`, code `tooManyFaces` (its data the part, the faces and the limit); an unknown `compression` or a `dracoPositionBits` out of range likewise, codes `unknownCompression` and `dracoPositionBits`, and `manifold` with Draco, code `manifoldDraco`. The encoders (WebAssembly) are imported when first used. `gltfJson(scene, view, 'model.bin', opts)` gives the JSON and the buffer it names (the name a file name or relative path, written as an RFC 3986 URI, percent-encoded: `my model.bin` as `my%20model.bin`; `uriOf`); with `undefined` for the name, the buffer is embedded as base64.

### The API

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_gltf-export.html)** has every exported name with its signature and description, generated from the sources.

**Where to start:** [`glb`](https://ncotb.github.io/kerne/api/functions/_ncotb_gltf-export.glb.html) takes a scene and its export view (cad-scene's `exportView`, once the scene is imported and meshed) with its [`GltfOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_gltf-export.GltfOptions.html), and returns the GLB's bytes and diagnostics; [`gltfJson`](https://ncotb.github.io/kerne/api/functions/_ncotb_gltf-export.gltfJson.html) gives `.gltf` JSON and its buffer instead, and [`gltfDocument`](https://ncotb.github.io/kerne/api/functions/_ncotb_gltf-export.gltfDocument.html) a glTF-Transform document ([`GltfResult`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_gltf-export.GltfResult.html)) to process further before writing it with glTF-Transform's own tools.

What the package exports, by kind:

- **Writing:** [`glb`](https://ncotb.github.io/kerne/api/functions/_ncotb_gltf-export.glb.html), [`gltfJson`](https://ncotb.github.io/kerne/api/functions/_ncotb_gltf-export.gltfJson.html) and [`gltfDocument`](https://ncotb.github.io/kerne/api/functions/_ncotb_gltf-export.gltfDocument.html), with their options ([`GltfOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_gltf-export.GltfOptions.html), [`Compression`](https://ncotb.github.io/kerne/api/types/_ncotb_gltf-export.Compression.html)) ([What it writes](#what-it-writes)).
- **Errors:** options refused, or output they can't give, thrown as a [`GltfError`](https://ncotb.github.io/kerne/api/classes/_ncotb_gltf-export.GltfError.html) with a code and data ([`GltfErrorCode`](https://ncotb.github.io/kerne/api/types/_ncotb_gltf-export.GltfErrorCode.html), [`GltfErrorData`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_gltf-export.GltfErrorData.html)), its message made from the data ([`GLTF_ERROR_MESSAGES`](https://ncotb.github.io/kerne/api/variables/_ncotb_gltf-export.GLTF_ERROR_MESSAGES.html)); [`MAX_DRACO_FACES`](https://ncotb.github.io/kerne/api/variables/_ncotb_gltf-export.MAX_DRACO_FACES.html) is the limit behind `tooManyFaces`.
- **Helpers:** the transform of each top node, millimetres to metres and Z up to Y up ([`ROOT_TRANSFORM`](https://ncotb.github.io/kerne/api/variables/_ncotb_gltf-export.ROOT_TRANSFORM.html)), a matrix as glTF's translation, rotation and scale ([`decompose`](https://ncotb.github.io/kerne/api/functions/_ncotb_gltf-export.decompose.html)), sRGB to linear colour ([`srgbToLinear`](https://ncotb.github.io/kerne/api/functions/_ncotb_gltf-export.srgbToLinear.html)), triangles reordered within each face ([`reorderWithinFaces`](https://ncotb.github.io/kerne/api/functions/_ncotb_gltf-export.reorderWithinFaces.html)), and base64 in pieces ([`base64`](https://ncotb.github.io/kerne/api/functions/_ncotb_gltf-export.base64.html)).

## What it writes

- A node tree following the assembly, a node per placed part, a mesh per look shared across nodes; metres (or `unit`'s, which readers take for metres) and Y up in each top node's matrix (no root node of ours); `pbrMetallicRoughness` (metallic 0, roughness 1), linear base colour, alpha blending; the source's copyright in `asset.copyright`; 16-bit indices up to 65,535 vertices (a thin mesh's written as they are; its grid positions and oct16 normals decoded to floats once per mesh, shared by its primitives). TRS written back exactly; the GLB packed by our own code.
- Hidden instances left out, or with `hidden: 'extension'` kept with `KHR_node_visibility`. Edges and curves, each behind an option, as `LINES` and `POINTS` child nodes with their own meshes (lit, or unlit with `unlitLines`).
- **Compression** is lossy either way, and a viewer needs the codec's decoder (three.js: `DRACOLoader`, `MeshoptDecoder`). Draco (edgebreaker), the default, quantizes positions to 14 bits over each part mesh's extent (a step of 0.05 mm on a part 785 mm across; `dracoPositionBits` for more), normals to 10 bits, and reorders triangles; edges, curves and points aren't compressed. meshopt (`EXT_meshopt_compression` with `KHR_mesh_quantization`) quantizes positions to 16 bits over each part mesh's extent by our own quantization (edges, curves and points included; the scale and offset in the part's node), normals to 8 bits, and compresses every buffer; it reorders triangles only within each face. With `extras`, faces stay findable for picking: with meshopt and uncompressed as index ranges; with Draco as a `_FACE` uint16 vertex attribute, the index of the vertex's face in the primitive's `extras.faces` (so at most 65,535 faces in one primitive, else a `GltfError`).
- **Instancing** (`instancing`) draws each part placed more than once (with the same colours, and visible or hidden alike) as one node under the root with `EXT_mesh_gpu_instancing`, its placements as per-instance transforms; viewers draw them with one call per mesh. The extension is required, since a viewer without it would draw each such part once, misplaced. Those placements leave the assembly tree, so the tree loses their occurrence names (and assembly nodes left empty, unless `keepEmpty`); with `extras`, the instanced node's `extras.instances` lists each instance's tree path, names and occurrence ids, in instance order. Edges, curves and points of instanced parts, and root parts, stay ordinary nodes, one per placement: three.js's `GLTFLoader` instances only triangles. Meshes are shared between instances either way, so files barely shrink; the gain is in nodes and draw calls.
- **Manifold** (`manifold`) adds `EXT_mesh_manifold` to each glTF mesh whose part mesh's vertex classes are by topology (cad-scene's `splitOf`, `splitOfBy: 'topology'`) and, merged by them, an oriented 2-manifold (each directed edge once, its reverse once): a `manifoldPrimitive` (triangles, the primitives' `POSITION` accessor, no material) whose indices, in the primitives' index buffer view, are the primitives' indices laid end to end with the merges applied, and `mergeIndices` and `mergeValues`, the corners whose vertex the merge changes and the vertex it becomes. So a reader gets the part's topology without welding, and a reader without the extension draws the file as before; the extension is used, not required. The other parts are left out, said once (`export.manifoldLeftOut`, the parts by position or with no classes in `notByTopology`, those not a 2-manifold in `notManifold`). Not with Draco, which numbers each primitive's vertices apart (a `GltfError`, `manifoldDraco`); with meshopt the merges follow its renumbering.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; the scene model, `exportView`, placements, frames, units and our extras are [cad-scene's](https://github.com/ncotb/kerne/tree/main/packages/cad-scene). Notes for working on this package (glTF-Transform's, the validator's and the codecs' quirks, the backlog): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/gltf-export/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/gltf-export.
