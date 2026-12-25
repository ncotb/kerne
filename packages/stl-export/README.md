# @ncotb/stl-export

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

STL exporter, binary or ASCII: a cad-scene export view as one triangle soup in world coordinates.

**API reference:** [@ncotb/stl-export](https://ncotb.github.io/kerne/api/modules/_ncotb_stl-export.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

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
npm install @ncotb/stl-export
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`cad-scene`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/README.md): the scene and its export view, and the shortest text of a float32 (`float32Text`).

Its tests also use [`stl-import`](https://github.com/ncotb/kerne/blob/main/packages/stl-import/README.md).

## Usage

`stl(scene, exportView(scene), { encoding, unit, hidden, name })` returns the file in pieces and its diagnostics, as the other exporters do; `stlAsync` the same bytes, pausing between pieces.

```ts
import fs from 'node:fs';
import { exportView } from '@ncotb/cad-scene';
import { stl } from '@ncotb/stl-export';

const { chunks } = stl(scene, exportView(scene));
fs.writeFileSync('model.stl', Buffer.concat(chunks));
```

- **What it writes:** every placed part of the export view as triangles in world coordinates (STL has no parts, names, hierarchy, instancing or colour), in `unit` (millimetres per the file's unit, default 1: millimetres; STL doesn't say its unit). Each facet's corners are computed in double precision and written as float32; its normal is its own triangle's (the mesh's normals are per vertex, STL's per facet), zero where it has no area. Edges, curves and points aren't written.
- **Binary** (the default): the header `kerne stl-export` (`STL_HEADER`) padded with zeros to 80 bytes, the facet count, then 50 bytes a facet, its attribute bytes zero. **ASCII** (`encoding: 'ascii'`): one `solid`, named by `name` (default none), each number the shortest decimal that reads back as its float32.
- **Hidden placements** are left out (STL has no visibility; `export.hiddenLeftOut`), or with `hidden: 'keep'` written as the others.
- **Scale:** written in pieces of 32,768 facets, so the file isn't bound by the largest string or buffer one piece may be; deterministic.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; the scene model, `exportView`, placements, frames and units are [cad-scene's](https://github.com/ncotb/kerne/tree/main/packages/cad-scene).

## License

AGPL-3.0-only (`LICENSE.txt`). Its source is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/stl-export.
