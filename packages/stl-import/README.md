# @ncotb/stl-import

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

STL importer, binary and ASCII, to the cad-scene model, read from the bytes in one pass.

**API reference:** [@ncotb/stl-import](https://ncotb.github.io/kerne/api/modules/_ncotb_stl-import.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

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
npm install @ncotb/stl-import
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`cad-scene`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/README.md): the scene it builds, its `buildMesh` (faces and normals from a triangle soup) and its diagnostics.

## Usage

`importStl(bytes, { name, unit, up, creaseAngle, dropDegenerate, octNormals })` returns the scene and its diagnostics, as the other importers do.

```ts
import fs from 'node:fs';
import { importStl } from '@ncotb/stl-import';

const { scene, diagnostics } = importStl(fs.readFileSync('bracket.stl'), { name: 'bracket.stl' });
```

- **The scene:** one root part, named by the ASCII file's first `solid` name, else by `name` (the file's name). Its mesh is its file mesh (`meshesFromFile`, `provenance: 'file'`), as every mesh importer's.
- **Which encoding:** binary when the size is 84 + 50 n bytes for the count n in its header; else ASCII when it starts with `solid`. Some binary files start with `solid` too, so the size decides first. A file of at least 84 bytes that is neither is read as binary for the whole facets its size holds, said (`import.stlSize`, with the header's count, the facets read and the bytes left); anything else is `import.notStl`, an error, and no part.
- **Faces and normals:** the facets' corners at one position are welded (exactly, -0 as 0); a binary file is one face, and each ASCII `solid` a face of the one part, numbered from 1 (cad-scene's `giveMeshIds`: the part's counter above them). Normals are computed (the file's facet normals aren't read), smooth across edges where the triangles' normals differ by less than the crease angle (default 30 degrees, `DEFAULT_CREASE_ANGLE`) and split above it: cad-scene's `buildMesh`, which 3mf-import uses too. A facet of more than three vertices (some ASCII writers) is fanned from its first.
- **Units and axes:** STL states neither. `unit` is millimetres per the file's unit (default 1, millimetres; given, it is the scene's `sourceUnit`); `up: 'y'` turns a Y-up file to the scene's Z up (the root part's placement, and the scene's `fileAxes`), `'z'` (the default) leaves it.
- **Problems:** ASCII text that isn't STL is counted by kind with the first one's line (`import.stlText`: a facet without three vertices or with a number that doesn't read, left out; a word that isn't STL's, skipped; the file ending inside a solid). Facets with two corners at one position are dropped as every importer drops them (`mesh.degenerate`, an info), unless `dropDegenerate: false`.
- **Scale:** the bytes are read in one pass, words compared as bytes and only each number made a string, so an ASCII file past V8's longest string reads; the weld goes through cad-scene's `KeyIndex`, and the arrays are typed.
- **Not read:** colours in a binary file's attribute bytes (writers' conventions for them disagree); where any facet's aren't zero, a warning says how many and the first (`import.stlAttributes`).

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; the scene model, `exportView`, placements, frames and units are [cad-scene's](https://github.com/ncotb/kerne/tree/main/packages/cad-scene).

## License

AGPL-3.0-only (`LICENSE.txt`). Its source is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/stl-import.
