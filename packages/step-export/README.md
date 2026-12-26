# @ncotb/step-export

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

STEP writer: a part's B-rep model (cad-brep) as Part 42 geometry and topology in Part 21.

**API reference:** [@ncotb/step-export](https://ncotb.github.io/kerne/api/modules/_ncotb_step-export.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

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
npm install @ncotb/step-export
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`step-parser`](https://github.com/ncotb/kerne/blob/main/packages/step-parser/README.md): the Part 21 writer.
- [`cad-brep`](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md): each part's B-rep model, read to write its geometry and topology, edges' parameters included.
- [`cad-scene`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/README.md): the scene and its tree, and the `Tessellator` interface that `StepTessellator` (OCCT's STEP route) implements.

## Usage

A part's B-rep model (`cad-brep`) as STEP: `stepPart(model)` writes it as a Part 21 file holding one shape representation of its items, with its context (millimetres, or `{ unit }`'s, radians, the uncertainty), in chunks as they are pulled; `stepPartBytes` as one array; `stepGeometry` gives the instances themselves. It is what a backend that reads STEP (OCCT's STEP route) meshes, and the geometry the STEP exporter writes ([the dev notes](https://github.com/ncotb/kerne/blob/main/packages/step-export/docs/dev-notes.md)). The model's rows keep their source `#` ids; new entities (points, placements, surface curves, loops, units) are numbered after the largest; Part 42's general forms are written (explicit knots, `SURFACE_CURVE` and `SEAM_CURVE` where edges' uses have p-curves, `ADVANCED_FACE` where its rules hold, else `FACE_SURFACE`, `CURVE_BOUNDED_SURFACE` for faces whose edges have no vertices, and for a face item no written shell uses, which a geometric set holds as a surface: STEP has no face in one). What the source lacked (an edge's vertex or curve) is written unset, as it had it; what STEP can't hold (tolerances per entity, parameter ranges) is a diagnostic (cad-scene's `export.stepWrite`, each problem once by kind with its count and ids); a baked copy is written as entities of its own. The same model gives the same bytes.

Writing a model can ask cad-geom (an edge with vertices and no range of its own is trimmed at its vertices' parameters on its curve, `cad-geom`'s `edgeParams`), so the thread loads cad-geom's module once at startup, `await init()` from `@ncotb/cad-geom` (`importStep` does when it heals; kerne-workers' `oracleHere` too); without it, such a model's write throws `cad-geom`'s `GeometryError` `notReady`.

```ts
import { init } from '@ncotb/cad-geom';
import { stepPartBytes } from '@ncotb/step-export';

await init();

// `d`: a part's model (cad-brep), such as the disc of [cad-brep's README](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md)'s example.
const { data, rootId, diagnostics } = stepPartBytes(d);
console.log(rootId, data.length, diagnostics);  // 31 1187 []
// #12=CIRCLE('',#33,5.);
// #30=ADVANCED_FACE('',(#47),#37,.T.);
// #31=GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION('',(#48),#32);
```

`exportStep(scene, opts)` writes a whole scene as a STEP file, what `step-import` reads written back, so a file read, written and read again keeps its tree, names, placements, colours and hidden placements: AP242 (`schema: 'ap214'` for older readers), a product per component and per leaf product, placements as assembly occurrences (`NEXT_ASSEMBLY_USAGE_OCCURRENCE`, its `CONTEXT_DEPENDENT_SHAPE_REPRESENTATION` and an `ITEM_DEFINED_TRANSFORMATION`), each part's B-rep model with its source ids, everything in one length unit (`unit`, millimetres per unit: by default the scene's `sourceUnit`, else millimetres), colours as the CAx-IF practices have them (parts', faces', transparency, per-placement colours and visibility as context-dependent styles, layers, `INVISIBILITY`), external references, the header from the scene's file metadata; with `meshes: { target }` (the target the meshes are for, one of cad-scene's `TARGETS`, else a `TypeError`) each part's `meshForExport` as AP242 tessellated geometry: a part without a B-rep's (from a mesh format, or a STEP file's tessellated geometry) as its shape, a B-rep part's beside it; without `meshes` no mesh is written, and a part without a B-rep, or one without a `meshForExport`, isn't written (`export.partNotWritten`, with `why`); (`meshes: true` asks for them without a target, for the viewer until it gives one), in the B-rep's context and marked an alternative shape of its product (the CAx-IF's Alternative Shapes, section 5.1); a mesh with records stating as its accuracy parameters (`CHORDAL_DEVIATION`, `ANGULAR_DEVIATION`, `MAXIMUM_EDGE_LENGTH`) only what they prove of every face written: the worst measured or bounded value (the chordal deviation each face's own distance and its edges' polylines' from their curves, `crit-edge-distance`'s, since the face's own leaves out its boundary's sides, plus the grid's error where the mesh's positions are quantized, cad-scene's `positionError`, the records being measured before), none where one face's, or one of its edges', is only sampled or has no value (records without edge records, as a STEP file's read back, state no chordal deviation); one without records the accuracy its file stated (`Mesh.statedAccuracy`), if any; every mesh written with its tessellated validation properties (facets, area, centre, bounding box) on its product's shape, where it has a product of its own (3D Tessellated Geometry, section 8); with `meshRecords: true` too, each such mesh's records (cad-scene's `MeshRecords`) as a user defined attribute on its tessellated solid or shell, its faces keyed by their places in the B-rep's shells and with the digest of both representations, which step-import's `readMeshRecords` reads back. Placements are rigid in STEP: a mirror or a scale is written as its rotation, with a warning. In chunks, deterministic (no time stamp unless given); its diagnostics complete once the chunks are read. Its rules and checks: [the dev notes](https://github.com/ncotb/kerne/blob/main/packages/step-export/docs/dev-notes.md).

```ts
import fs from 'node:fs';
import { exportStep } from '@ncotb/step-export';
import { importStep } from '@ncotb/step-import';

const { scene } = await importStep(new Uint8Array(fs.readFileSync('as1-oc-214-mat.stp')));
const { chunks, diagnostics } = exportStep(scene);  // or { schema: 'ap214' }, { meshes: { target: 'rendering' } }
fs.writeFileSync('as1.stp', Buffer.concat([...chunks]));
console.log(diagnostics);  // []
```

### The API

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_step-export.html)** has every exported name with its signature and description, generated from the sources.

**Where to start:** [`exportStep`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-export.exportStep.html) takes a scene (as an importer gives it, meshed or not) with its [`StepExportOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_step-export.StepExportOptions.html) and returns a [`StepExport`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_step-export.StepExport.html), the STEP file in chunks made as they are pulled, and its diagnostics; [`stepPart`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-export.stepPart.html) writes one part's B-rep model (cad-brep) as a Part 21 file of its own, which [`StepTessellator`](https://ncotb.github.io/kerne/api/classes/_ncotb_step-export.StepTessellator.html) passes to a backend that reads STEP.

What the package exports, by kind:

- **A scene as a STEP file:** [`exportStep`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-export.exportStep.html), its options and the schemas it writes ([`StepSchema`](https://ncotb.github.io/kerne/api/types/_ncotb_step-export.StepSchema.html), [`AP242_SCHEMA`](https://ncotb.github.io/kerne/api/variables/_ncotb_step-export.AP242_SCHEMA.html), [`AP214_SCHEMA`](https://ncotb.github.io/kerne/api/variables/_ncotb_step-export.AP214_SCHEMA.html)).
- **A part's model as STEP:** [`stepPart`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-export.stepPart.html), [`stepPartBytes`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-export.stepPartBytes.html) (one array, with what to read a reader's ids back by) and [`stepGeometry`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-export.stepGeometry.html) (the instances themselves, a [`StepGeometry`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_step-export.StepGeometry.html)); the pieces several writers into one file share: ids ([`stepIds`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-export.stepIds.html), [`largestId`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-export.largestId.html)) and a representation context with its units ([`stepContext`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-export.stepContext.html)).
- **The STEP route for backends:** [`StepTessellator`](https://ncotb.github.io/kerne/api/classes/_ncotb_step-export.StepTessellator.html), cad-scene's `Tessellator` that writes each model as STEP for a backend that reads STEP (OCCT's), and the versions that make cached meshes of an older writer's output miss ([`STEP_WRITER_VERSION`](https://ncotb.github.io/kerne/api/variables/_ncotb_step-export.STEP_WRITER_VERSION.html), [`STEP_ADAPTER`](https://ncotb.github.io/kerne/api/variables/_ncotb_step-export.STEP_ADAPTER.html)).

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages. Notes for working on this package (why it writes as it does, its checks): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/step-export/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/step-export.
