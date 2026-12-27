# @ncotb/importers

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Every kerne importer behind one format table: a model file's format by its extension, the files it names beside it, and its scene.

**API reference:** [@ncotb/importers](https://ncotb.github.io/kerne/api/modules/_ncotb_importers.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

<!--typst-begin-exclude-->
Contents:

* [Install](#install)
* [Dependencies](#dependencies)
* [Usage](#usage)
* [More](#more)
* [License](#license)
<!--typst-end-exclude-->

## Install

```sh
npm install @ncotb/importers
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

Every importer: [`step-import`](https://github.com/ncotb/kerne/blob/main/packages/step-import/README.md), [`gltf-import`](https://github.com/ncotb/kerne/blob/main/packages/gltf-import/README.md), [`3mf-import`](https://github.com/ncotb/kerne/blob/main/packages/3mf-import/README.md), [`stl-import`](https://github.com/ncotb/kerne/blob/main/packages/stl-import/README.md) and [`obj-import`](https://github.com/ncotb/kerne/blob/main/packages/obj-import/README.md); and [`cad-scene`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/README.md), the scene they make.

Its tests also use the exporters (`step-export`, `gltf-export`, `3mf-export`, `stl-export`, `obj-export`).

## Usage

The table every host that opens model files reads (kerne-cli's `convert`, the viewer), so they take the same formats by the same extensions and import them alike:

```ts
import fs from 'node:fs';
import path from 'node:path';
import { formatOf, importModel, resourcesNamed } from '@ncotb/importers';

const file = 'model.gltf';
const format = formatOf(file);
if (!format) throw new Error(`${file}: not a model file`);
const bytes = new Uint8Array(fs.readFileSync(file));
const resources = Object.fromEntries(resourcesNamed(format, bytes).map((name) =>
  [name, new Uint8Array(fs.readFileSync(path.join(path.dirname(file), decodeURIComponent(name))))]));
const scene = await importModel({ format, bytes, resources, name: path.parse(file).name });
```

- **`INPUT_FORMATS`:** each format (`step`, `glb`, `gltf`, `3mf`, `stl`, `obj`; `INPUT_FORMAT_NAMES` in a list's order) with its extensions (the first the usual one), a description, whether its parts hold B-rep models (`brep`: STEP only; healing and meshing apply to those, the other formats' meshes pass through) and whether a file of it may name files beside it (`resources`: .gltf and OBJ).
- **`formatOf(name)`:** the format a file name's extension says, in any case (`.stpZ`, `.p21`, `.STL`), else none.
- **`resourcesNamed(format, bytes)`:** the files a file names beside it, by the names it writes, each once: a .gltf's buffers by URI (not data URIs, which it holds; images aren't read: textures aren't supported), an OBJ's MTL files (obj-import's `objLibraries`). The host reads them (beside the file, from the files given with it, or beside its URL) and passes them as `resources`; one it can't find is the host's to say (obj-import warns of a missing MTL itself, `import.filesMissing`; a .gltf without its buffer doesn't read).
- **`importModel(input, options)`:** the scene the file holds, by its format's importer, in millimetres and Z up, its problems the scene's diagnostics (never a throw for a bad file). `input.name`, the file's name without its extension, names an STL's part and an OBJ's root assembly where the file doesn't; `options` holds each importer's own, by format (`step`: step-import's, healing and progress among them; `gltf`, `3mf`, `stl`, `obj`), each with its defaults (STL millimetres and Z up, OBJ metres and Y up).
- **`withImportChoices(choices, options)`:** `options` with the importers' choices a host offers its user set in each format's options: `ImportChoices`, one name each whatever the format, `dropDegenerate` (every format; default true), `octNormals` (every format: the file's meshes' normals as oct16, their indices 16 bits where they fit, as cad-scene's `thinSourceMeshes` makes them; default true), `repairNestedEdges` (STEP; default true) and `creaseAngle` (degrees, 0 to 180, for the formats that make their normals, `INPUT_FORMATS`' `creases`: 3MF, STL, OBJ; default 30), their defaults `DEFAULT_IMPORT_CHOICES`. kerne-cli convert's `--no-drop-degenerate`, `--no-oct-normals`, `--no-repair-nested-edges` and `--crease-angle` are these, and the viewer's Import settings the others than `octNormals`.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; each importer's README what it reads of its format and its options.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/importers.
