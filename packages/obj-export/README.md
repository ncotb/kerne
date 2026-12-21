# @ncotb/obj-export

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Wavefront OBJ exporter with its MTL: a cad-scene export view as an object per placed part, in world coordinates.

**API reference:** [@ncotb/obj-export](https://ncotb.github.io/kerne/api/modules/_ncotb_obj-export.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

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
npm install @ncotb/obj-export
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`cad-scene`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/README.md): the scene and its export view, placed names, and the shortest text of a float32 (`float32Text`).

Its tests also use [`obj-import`](https://github.com/ncotb/kerne/blob/main/packages/obj-import/README.md).

## Usage

`obj(scene, exportView(scene), { unit, up, hidden, mtl, edgeKinds })` returns the OBJ in pieces, its MTL and its diagnostics, as the other exporters do; `objAsync` the same bytes, pausing between pieces.

```ts
import fs from 'node:fs';
import { exportView } from '@ncotb/cad-scene';
import { obj } from '@ncotb/obj-export';

const { chunks, mtl } = obj(scene, exportView(scene), { mtl: 'model.mtl' });
fs.writeFileSync('model.obj', Buffer.concat(chunks));
if (mtl) fs.writeFileSync('model.mtl', mtl);
```

- **Objects:** each placed part of the export view an object (`o`), named by its placed name alone (its own, else its product's, else its part's): OBJ has no hierarchy, transforms or instancing, so each placement's vertices are written again, placed in world coordinates.
- **Faces:** each face range a group (`g face_<id>`, the B-rep face's source id; `g face` without one), so faces survive a round trip; its material by `usemtl`, written where it changes (OBJ's state runs on across objects); each triangle an `f`, with the mesh's normals (`vn`, turned with the placement) where it has them.
- **Materials:** the MTL (`mtl` in the result, named by `mtllib` as the `mtl` option says, default `model.mtl`, to be written beside the OBJ) has each material used, in order of first use: `Kd` its colour and `d` its opacity. A material's name is the scene's, made one token, then its index (`Red_paint_0`; `material_<i>` without a name); faces without one are `default` (Kd 0.8, obj-import's default). No faces, no MTL and no `mtllib`.
- **Lines and points:** where the view keeps them (`exportView`'s `edges` and `curves`), B-rep edges of `edgeKinds` (default shared and free, as gltf-export's) and wireframe curves as `l` polylines under `g edges` and `g curves`, a polyline of more than 4096 points going on in another `l` from its last point; isolated points as `p` under `g points`.
- **Units and axes:** `unit` is millimetres per the file's unit (default 1000, metres: `DEFAULT_UNIT`), `up` the file's up axis (`'y'`, the default, turns the scene's Z up to Y up; `'z'` keeps it): OBJ states neither, and these are what most readers assume and what obj-import reads by default. Each coordinate is computed in double precision and written as the shortest text that reads back as its float32.
- **Hidden placements** are left out (OBJ has no visibility; `export.hiddenLeftOut`), or with `hidden: 'keep'` written as the others.
- **Scale:** written in pieces of 32,768 elements, so the file isn't bound by the largest string one piece may be; deterministic.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; the scene model, `exportView`, placements, frames and units are [cad-scene's](https://github.com/ncotb/kerne/tree/main/packages/cad-scene).

## License

AGPL-3.0-only (`LICENSE.txt`). Its source is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/obj-export.
