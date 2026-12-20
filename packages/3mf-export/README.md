# @ncotb/3mf-export

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Scene model to 3MF (core specification, zipped with fflate).

**API reference:** [@ncotb/3mf-export](https://ncotb.github.io/kerne/api/modules/_ncotb_3mf-export.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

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
npm install @ncotb/3mf-export
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`cad-scene`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/README.md): the scene and its export view, and the extras it writes.
- [`fflate`](https://www.npmjs.com/package/fflate): writing the zip, its entries deflated as they stream out.

Its tests also use [`@3mfconsortium/lib3mf`](https://www.npmjs.com/package/@3mfconsortium/lib3mf).

## Usage

Takes a scene (cad-scene) and its export view (`exportView`), and writes 3MF (core, with the Materials extension's colours as an option), in chunks so a large model never has to be one string. The output is deterministic: the same scene gives the same bytes. Hidden instances are left out by default; edges, curves and points only where the view has them.

The examples use `assembly.stp`, a STEP assembly; the numbers in their comments are from `as1-oc-214-mat.stp` (kerne's test corpus: [gkv311's OCCT dataset](https://github.com/gkv311/opencascade-dataset)).

```ts
import fs from 'node:fs';
import { exportView, tessellateScene } from '@ncotb/cad-scene';
import { importStep } from '@ncotb/step-import';
import { OcctTessellator } from '@ncotb/kerne-occt';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { threemf } from '@ncotb/3mf-export';

const { scene } = await importStep(fs.readFileSync('assembly.stp'));
const occt = new OcctTessellator();
await occt.init();
const meshing = { linearDeflection: 0.1, angularDeflection: 0.5 };
await tessellateScene(scene, occt, { ...meshing, edges: true });
occt.dispose();

// The export view, computed once for any number of exporters (each part's level at these settings); edges and
// curves only if asked for.
const view = exportView(scene, { ...meshing, edges: true });

// 3MF: closed meshes only (or open ones as surface objects), an item per placed part or the assembly as components.
const r = threemf(scene, view, { build: 'assembly', colors: 'colorgroup', nonManifold: 'surface' });
await pipeline(Readable.from(r.chunks), fs.createWriteStream('assembly.3mf'));
```

Options (`threemf`): `name`, `defaultColor`, `colors` (`'basematerials'`, the default, or the Materials extension's `'colorgroup'`), `build` (`'parts'`, an item per placed part, or `'assembly'`), `nonManifold` (`'omit'` or `'surface'`: for meshes that aren't closed manifolds, and parts whose `closed` is false), `hidden` (`'omit'` or `'keep'`), `extras` (each item's names as `kerne:path` metadata; default false), `meshRecords` (with `extras`, each placed part's mesh records in `kerne:tree`, which 3mf-import reads back; default false). The model is in `unit` (millimetres per unit, one of 3MF's six: micron 0.001 to metre 1000), by default the scene's source unit (`Scene.sourceUnit`: a STEP file's root product's, a 3MF's, glTF's metres) where 3MF has a name for it, else millimetres: vertices divided by it, transforms' translations too. Each mesh is written one vertex per point (3MF wants shared vertices): by its classes where they're the model's topology (`splitOfBy` `'topology'`), else welded by exact position, said (`export.weldedByPosition`); and a mesh that isn't a closed, consistently oriented manifold isn't written as a solid.

### The API

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_3mf-export.html)** has every exported name with its signature and description, generated from the sources.

**Where to start:** [`threemf`](https://ncotb.github.io/kerne/api/functions/_ncotb_3mf-export.threemf.html) takes a scene and its export view (cad-scene's `exportView`, once the scene is imported and meshed) with its [`ThreeMfOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_3mf-export.ThreeMfOptions.html), and returns a [`ThreeMfResult`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_3mf-export.ThreeMfResult.html), the zip in chunks to write out; [`threemfAsync`](https://ncotb.github.io/kerne/api/functions/_ncotb_3mf-export.threemfAsync.html) gives the same bytes, pausing now and then between objects so its thread can do other things meanwhile.

The rest are the pieces it writes with: the 3MF unit of a length ([`modelUnit`](https://ncotb.github.io/kerne/api/functions/_ncotb_3mf-export.modelUnit.html)), the shortest text of a float32 ([`float32Text`](https://ncotb.github.io/kerne/api/functions/_ncotb_3mf-export.float32Text.html)), a transform's and an XML attribute's text ([`transformText`](https://ncotb.github.io/kerne/api/functions/_ncotb_3mf-export.transformText.html), [`xmlText`](https://ncotb.github.io/kerne/api/functions/_ncotb_3mf-export.xmlText.html)), and the namespace of our metadata names ([`METADATA_NAMESPACE`](https://ncotb.github.io/kerne/api/variables/_ncotb_3mf-export.METADATA_NAMESPACE.html)) ([What it writes](#what-it-writes)).

## What it writes

- 3MF core, closed meshes: by default a build item per placed part at its world transform (its part number the instance path; root parts `:<index>`; slicers may rearrange them), or with `build: 'assembly'` one item with the tree as components (a named placed part as a components object holding its mesh object, since 3MF components have no names; a product its assembly holds alone wrapped likewise). A mesh object per look, one vertex per point (by the mesh's classes by topology, else welded by exact position); deflate level 6; the shortest float32 text.
- Colours as `basematerials` (display colours, with alpha) by default, or the Materials extension's `colorgroup` (print colours, opaque); the extension isn't required.
- A part the source says is open is never a `model`: left out with a warning, or a `surface` object with `nonManifold: 'surface'`; one said closed must still be a closed manifold. 3MF has no lines: edges, curves and points aren't written. Empty assembly nodes are never written (`keepEmpty` is refused).
- Hidden instances left out, or kept as ordinary parts (`hidden: 'keep'`).
- Names, part numbers and the instance path; with `extras`, `kerne:tree` (the tree as JSON), `kerne:materials` (the colour slots' scene materials) and each object's `kerne:faces` (face ids as runs); in the assembly form, which has no `kerne:tree`, the file's metadata in `kerne:properties`. Names with line breaks are written with spaces (lib3mf refuses character references).

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages; the scene model, `exportView`, placements, frames, units and our extras are [cad-scene's](https://github.com/ncotb/kerne/tree/main/packages/cad-scene). Notes for working on this package (lib3mf's quirks and the 3MF specification's rules, the backlog): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/3mf-export/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/3mf-export.
