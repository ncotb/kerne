# @ncotb/gltf-import

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

glTF 2.0 importer: GLB or .gltf (with Draco or meshopt) to the cad-scene model, read with glTF-Transform.

**API reference:** [@ncotb/gltf-import](https://ncotb.github.io/kerne/api/modules/_ncotb_gltf-import.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

<!--typst-begin-exclude-->
Contents:

* [Install](#install)
* [Dependencies](#dependencies)
* [Usage](#usage)
* [Notes](#notes)
* [More](#more)
* [License](#license)
<!--typst-end-exclude-->

## Install

```sh
npm install @ncotb/gltf-import
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`cad-scene`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/README.md): the scene it builds, through `sceneFromTree`, and its diagnostics.
- [`@gltf-transform/core`](https://www.npmjs.com/package/@gltf-transform/core): reading glTF and GLB into a document.
- [`@gltf-transform/extensions`](https://www.npmjs.com/package/@gltf-transform/extensions): glTF's extensions, so files that use them read.
- [`draco3dgltf`](https://www.npmjs.com/package/draco3dgltf): decoding Draco-compressed meshes, loaded only when a file has them.
- [`meshoptimizer`](https://www.npmjs.com/package/meshoptimizer): decoding meshopt-compressed buffers, loaded only when a file has them.

Its tests also use [`gltf-export`](https://github.com/ncotb/kerne/blob/main/packages/gltf-export/README.md), [`kerne-occt`](https://github.com/ncotb/kerne/blob/main/packages/kerne-occt/README.md) and [`step-import`](https://github.com/ncotb/kerne/blob/main/packages/step-import/README.md).

## Usage

glTF 2.0 to a scene, read with glTF-Transform: `await importGltf(bytes)` for a GLB, `await importGltf({ json, resources })` for a `.gltf` and the files its buffers name (data URIs need none; one not given is an error). Draco and meshopt are decoded on reading (their decoders imported only for files that use them); in a bundled page, `importGltf(input, { draco: { locateFile: () => wasmUrl } })` tells Draco's decoder where its WebAssembly is (or `wasmBinary`, its bytes), as the viewer's model worker does. It returns the scene and its diagnostics, through cad-scene's `sceneFromTree`.

```ts
import fs from 'node:fs';
import { exportView, viewDifferences } from '@ncotb/cad-scene';
import { glb } from '@ncotb/gltf-export';
import { importGltf } from '@ncotb/gltf-import';

const { scene, diagnostics } = await importGltf(fs.readFileSync('assembly.glb'));
// Our own GLBs read back as written, within the codec's quantization.
const { bytes } = await glb(scene, exportView(scene), { extras: true, hidden: 'extension' });
const back = (await importGltf(bytes)).scene;
console.log(viewDifferences({ scene, view: exportView(scene) }, { scene: back, view: exportView(back) },
  { tolerance: 0.05 }));   // []
```

- **Our files with extras**: the tree, its sharing, names, node ids and the id counter (cad-scene's node ids: kept as written, nodes made again numbered above), sources and properties, per-placement colours, measures; faces by Draco's `_FACE` attribute (Draco reorders triangles); hidden placements written with `KHR_node_visibility` hidden, and those left out (the default) back as hidden where another instance of their component has them, else absent (compare with `viewDifferences`' `skipHidden`); GPU instances (`EXT_mesh_gpu_instancing`) put back in the tree where their extras' `path` says, with their edges, curves and points, the tree nodes the export left empty made again from the names along the path.
- **Other files**: a node of meshes alone a placed part, every other node a component, the scene's nodes the roots, a part shared wherever the file reuses it, its triangle primitives its faces (one where there's one), numbered from 1, then an id for each lines primitive (held by each of its segments) and each points primitive (held by each of its points) after them (cad-scene's `giveMeshIds`), each with its material (Onshape writes a primitive per face, so its parts close up for section caps); line strips and loops as segments, triangle strips and fans as triangles; base colour factors converted from linear (glTF's) to sRGB, except Onshape's (`srgbFactorsFrom(generator)`), which are sRGB already; GPU instances a placement per instance; no node read by its name, except in our own files without extras (`asset.generator` is our exporter's, `GENERATORS.gltf`), whose parts' `edges`, `curves` and `points` nodes are their lines and points; textures ignored (a warning). glTF-Transform's own messages (an optional extension it doesn't know) become diagnostics.
- **`EXT_mesh_manifold`** (ours with `manifold`, or anyone's): a mesh's triangle primitives on one `POSITION` accessor are read with that accessor's vertex classes by topology (`splitOf`, `splitOfBy: 'topology'`), each vertex one with the vertex its merges make it, so a part's closed shells are closed without a weld; each primitive's copy of the accessor is one with the others by `TreeMesh.vertexSource`, so the part's mesh keeps them across primitives. An entry that breaks the extension's rules (primitives not all triangles on that accessor, merge lists unpaired, a merge naming a corner or vertex that isn't there, or joining two positions) is set aside with a warning, `import.manifoldIgnored` with `mesh` and `why`, and the mesh welded by position, as every mesh without the extension is (`splitOfBy: 'position'`).
- **File meshes:** each part's mesh is its file mesh (`meshesFromFile`, `provenance: 'file'`): nothing is drawn or written again until a consumer chooses it (cad-scene's `chooseFileMeshes`, which fills `meshForExport` with `forExport`). In our files with extras, the records a part's export mesh was written with (cad-scene's `meshRecordsJson`, faces by their ids) give its `tessParams`, `statedAccuracy`, `faceTriageRecords`, `facesFromFallback` and `withheldFaces`; records of another version, or not records, are a warning, `import.meshRecordsRefused` with `why`, and the mesh is kept without them, to be judged again.

### The API

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_gltf-import.html)** has every exported name with its signature and description, generated from the sources.

**Where to start:** [`importGltf`](https://ncotb.github.io/kerne/api/functions/_ncotb_gltf-import.importGltf.html) takes a GLB's bytes, or a `.gltf`'s JSON and the files it names ([`GltfJsonInput`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_gltf-import.GltfJsonInput.html)), with its [`GltfImportOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_gltf-import.GltfImportOptions.html) (where Draco's decoder finds its WebAssembly), and returns a promise of a [`GltfImport`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_gltf-import.GltfImport.html), the scene and its diagnostics; the scene's parts are the file's meshes, ready for cad-scene's `exportView` and an exporter, or the viewer.

The one other export, [`srgbFactorsFrom`](https://ncotb.github.io/kerne/api/functions/_ncotb_gltf-import.srgbFactorsFrom.html), says by a file's `asset.generator` whether its writer puts sRGB in glTF's linear colour factors (Onshape's).

## Notes

- It reads with glTF-Transform 4.5.1's `WebIO` and `ALL_EXTENSIONS`; the draco3dgltf and meshoptimizer decoders are imported only when a file uses them.
- glTF-Transform replaces `asset.generator`, so the generator is read from the file's JSON: that's how Onshape's files are told apart (Onshape writes sRGB in `baseColorFactor`: its GLB's factors equal its STEP's).
- A `.gltf` whose `.bin` isn't given is an error (`import.filesMissing`, its URIs in `files`), not an empty scene.
- Diagnostics carry `import.*` codes and data (cad-scene's `import-codes.ts`); glTF-Transform's own words are `import.gltfLog`'s `text`, for people only.
- glTF-Transform's warnings become info diagnostics, its errors warnings.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; the scene model, `exportView`, placements, frames, units and our extras are [cad-scene's](https://github.com/ncotb/kerne/tree/main/packages/cad-scene).

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/gltf-import.
