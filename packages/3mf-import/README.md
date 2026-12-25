# @ncotb/3mf-import

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

3MF importer: core, Materials colours and Production model parts to the cad-scene model, read in pieces.

**API reference:** [@ncotb/3mf-import](https://ncotb.github.io/kerne/api/modules/_ncotb_3mf-import.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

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
npm install @ncotb/3mf-import
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`cad-scene`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/README.md): the scene it builds, through `sceneFromTree`, and its diagnostics.
- [`fflate`](https://www.npmjs.com/package/fflate): inflating the zip's compressed entries as they stream in (the zip and XML readers are its own).

Its tests also use [`@3mfconsortium/lib3mf`](https://www.npmjs.com/package/@3mfconsortium/lib3mf) and [`3mf-export`](https://github.com/ncotb/kerne/blob/main/packages/3mf-export/README.md).

## Usage

3MF to a scene: the core specification, the Materials extension's colours (`basematerials`, `colorgroup`, per-triangle properties) and the Production extension's model parts (objects in other `.model` parts of the package, by `p:path`). `import3mf(bytes, { creaseAngle })` returns the scene and its diagnostics, as the other importers do. The package is read by our own zip reader (fflate's streaming inflater) and XML tokenizer, the model part in 1 MB pieces, so a model of hundreds of megabytes of XML (a file of 377 MB, 4.4 M triangles: about 6 s on an Apple M4) is never held as one string; nothing else is needed, and it runs in a worker (no `DOMParser`).

```ts
import fs from 'node:fs';
import { exportView, viewDifferences } from '@ncotb/cad-scene';
import { threemf } from '@ncotb/3mf-export';
import { import3mf } from '@ncotb/3mf-import';

const { scene, diagnostics } = import3mf(fs.readFileSync('assembly.3mf'));
// Our own 3MF with extras read back as written (3MF has no lines; hidden placements kept): no differences, but
// for triangles with two corners at one position, which the exporter drops (4 of 96,566 in one model).
const r = threemf(scene, exportView(scene), { extras: true, hidden: 'keep' });
const back = import3mf(Buffer.concat(r.chunks)).scene;
console.log(viewDifferences({ scene, view: exportView(scene) }, { scene: back, view: exportView(back) },
  { lines: false }));   // [] for a model with no such triangles
```

- **Every file:** a mesh object is a part (`closed` true for `type="model"`, which 3MF requires to be a closed manifold, false for `surface`, unknown otherwise), with its mesh from the file; a components object a component, placed by its components; the build's items the roots (a components object's a root occurrence, a mesh object's a root part, the item's part number, UUID and metadata its properties); a components object of one mesh object and nothing else is that part placed (`leafParts`). Faces: all of a mesh object's triangles of one colour are one face, numbered from 1 in order of first use (cad-scene's `giveMeshIds`: the part's counter above them), with that colour as its material. Normals are computed, smooth across edges where the triangles' normals differ by less than the crease angle (default 30 degrees, `DEFAULT_CREASE_ANGLE`) and split above it. Which vertices are one point is the file's (it holds one vertex per point): the vertices a file vertex is split into by normal are one class (`splitOf`, `splitOfBy` `'topology'`), and two file vertices at one position stay apart. Units are converted to millimetres; Z stays up. An object's or item's type, part number, Production UUID and metadata become its properties. Textures, beam lattices, slices, displacement and volumetric data are skipped with a warning, as is anything in an unknown namespace; a `requiredextensions` naming one we don't read is warned of and the file read anyway.
- **Our files with extras** (`extras`; `kerne-cli convert --extras`): the tree, names, node ids and the id counter (cad-scene's node ids: kept as written, what the file adds numbered above), components and their sharing, per-placement colours and hidden placements kept (`--keep-hidden`) come back as the scene was, through `sceneFromTree` (from the `kerne:tree` and `kerne:materials` metadata), and faces by their STEP ids (each object's `kerne:faces` metadata); edges, curves and points don't (3MF has no lines), nor hidden placements left out. With `--3mf-assembly` the components are read as written, with their face ids (but not the parts' measures nor the model's sphere, which only the default form's `kerne:tree` carries). Our files without extras are read as anyone's: with the default build, a flat list of placed parts.
- **File meshes:** each part's mesh is its file mesh (`meshesFromFile`, `provenance: 'file'`): nothing is drawn or written again until a consumer chooses it (cad-scene's `chooseFileMeshes`, which fills `meshForExport` with `forExport`). In our files with extras, the records a part's export mesh was written with (cad-scene's `meshRecordsJson`, faces by their ids) give its `tessParams`, `statedAccuracy`, `faceTriageRecords`, `facesFromFallback` and `withheldFaces`; records of another version, or not records, are a warning, `import.meshRecordsRefused` with `why`, and the mesh is kept without them, to be judged again.

### The API

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_3mf-import.html)** has every exported name with its signature and description, generated from the sources.

**Where to start:** [`import3mf`](https://ncotb.github.io/kerne/api/functions/_ncotb_3mf-import.import3mf.html) takes a 3MF package's bytes with its [`ThreeMfImportOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_3mf-import.ThreeMfImportOptions.html) (the crease angle) and returns a [`ThreeMfImport`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_3mf-import.ThreeMfImport.html), the scene and its diagnostics; the scene's parts are the file's meshes, ready for cad-scene's `exportView` and an exporter, or the viewer.

The rest: the default crease angle ([`DEFAULT_CREASE_ANGLE`](https://ncotb.github.io/kerne/api/variables/_ncotb_3mf-import.DEFAULT_CREASE_ANGLE.html)) and the type of its warnings, each with its code and data ([`Warn`](https://ncotb.github.io/kerne/api/types/_ncotb_3mf-import.Warn.html)).

## Notes

- The reader: fflate's streaming `Inflate` (zip64 included) and a streaming XML tokenizer over the decoded text (sticky regexes); no `DOMParser`, so it runs in workers.
- Vertices are read as doubles (Onshape writes more digits than float32 holds); unused objects are dropped; normals with the crease angle are angle-weighted.
- lib3mf (2.5.0) is the test oracle, through 3mf-export's tests: its quirks are in [3mf-export's dev notes](https://github.com/ncotb/kerne/blob/main/packages/3mf-export/docs/dev-notes.md).

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; the scene model, `exportView`, placements, frames, units and our extras are [cad-scene's](https://github.com/ncotb/kerne/tree/main/packages/cad-scene).

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/3mf-import.
