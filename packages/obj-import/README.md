# @ncotb/obj-import

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Wavefront OBJ importer, with its MTL materials, to the cad-scene model, read from the bytes in one pass.

**API reference:** [@ncotb/obj-import](https://ncotb.github.io/kerne/api/modules/_ncotb_obj-import.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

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
npm install @ncotb/obj-import
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`cad-scene`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/README.md): the scene it builds, its `buildMesh` (faces and normals from a triangle soup) and its diagnostics.

## Usage

`importObj(bytes, { name, resources, unit, up, creaseAngle, dropDegenerate, octNormals })` returns the scene and its diagnostics, as the other importers do; `resources` holds the MTL files the OBJ names, by the names it writes (as gltf-import's holds a `.gltf`'s buffers).

```ts
import fs from 'node:fs';
import { importObj } from '@ncotb/obj-import';

const { scene, diagnostics } = importObj(fs.readFileSync('bracket.obj'),
  { name: 'bracket.obj', resources: { 'bracket.mtl': fs.readFileSync('bracket.mtl') } });
```

- **The scene:** a root assembly named by `name` (the file's name), each object (`o`) a part of it, named by the object (else by `name`; an object with no elements is no part). Vertices are the file's, numbered across objects as OBJ numbers them (negative indices back from the last read); each part takes those its elements use. Its mesh is its file mesh (`meshesFromFile`, `provenance: 'file'`), as every mesh importer's.
- **Faces and normals:** within an object, each pair of group (`g`) and material (`usemtl`) a face (an object starts in the default group, keeping the material). A polygon is fanned from its first vertex where it turns strictly at every vertex in its own plane (Newell's normal), else ear-clipped in that plane (`triangulate`). Normals are computed (`vn` isn't read, nor smoothing groups, `s`), smooth across edges where the triangles' normals differ by less than the crease angle (default 30 degrees, `DEFAULT_CREASE_ANGLE`) and split above it: cad-scene's `buildMesh`, as stl-import's and 3mf-import's. Lines (`l`) are the part's curves, each a polyline, points (`p`) its points. Faces are numbered from 1 in order of first use; then the lines under each pair of group and material share one id, and after them the points under each pair (each in order of first use; the part's counter above them, as cad-scene's `giveMeshIds` sets it).
- **Materials:** `mtllib` names MTL files, read from `resources` (one not there: `import.filesMissing`, a warning, its materials' faces without one). A material is its first definition's: `Kd` its colour (default 0.8 grey), `d` its opacity, else 1 - `Tr`; a face's material is the part's `faceMaterials`. Textures (`vt`, `map_` and other maps) aren't read (`import.texturesIgnored`).
- **Units and axes:** OBJ states neither; read, by default, as most modelers write it: metres and Y up. `unit` is millimetres per the file's unit (default 1000, metres: `DEFAULT_UNIT`), the scene's `sourceUnit`; `up: 'y'` (the default) turns the file to the scene's Z up (the root's placement, and the scene's `fileAxes`), `'z'` leaves it.
- **Problems:** counted by kind with the first one's line, and the MTL file's name for its own (`import.objText`): a vertex index out of range (its element left out), a number that doesn't read (a vertex at the origin, keeping its index; another line left out), a face of fewer than three vertices or repeating one, or a line of fewer than two (left out), a material not defined (its faces without one), free-form geometry (`curv`, `surf` and their statements, not read), a statement OBJ doesn't have (skipped). Triangles with two corners at one position are dropped as every importer drops them (`mesh.degenerate`, an info), unless `dropDegenerate: false`.
- **Scale:** the bytes are read in one pass, words compared as bytes and only each number or name made a string, so a file past V8's longest string reads; the arrays are typed and grown by doubling. Ear clipping takes about n^2 steps for a polygon of n vertices, polygons being small.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; the scene model, `exportView`, placements, frames and units are [cad-scene's](https://github.com/ncotb/kerne/tree/main/packages/cad-scene).

## License

AGPL-3.0-only (`LICENSE.txt`). Its source is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/obj-import.
