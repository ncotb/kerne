# @ncotb/step-parser

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

ISO 10303-21 (STEP Part 21) parser and writer.

**API reference:** [@ncotb/step-parser](https://ncotb.github.io/kerne/api/modules/_ncotb_step-parser.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

<!--typst-begin-exclude-->
Contents:

* [Install](#install)
* [Dependencies](#dependencies)
* [Usage](#usage)
* [How it works](#how-it-works)
* [What it does with files](#what-it-does-with-files)
* [More](#more)
* [License](#license)
<!--typst-end-exclude-->

## Install

```sh
npm install @ncotb/step-parser
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`lexical-json`](https://github.com/ncotb/kerne/blob/main/packages/lexical-json/README.md): raw JSON in and out (`step2json`'s lossless form, subsets), with integers and reals kept apart as Part 21 writes them.
- [`step-schemas`](https://github.com/ncotb/kerne/blob/main/packages/step-schemas/README.md): the EXPRESS dictionaries Layer 2 binds a file against, loaded for the schema its `FILE_SCHEMA` names.

## Usage

The parser in three layers, each usable alone: Layer 1 is the file as Part 21 (an index of every instance, instances decoded on demand, the writer, raw JSON, subsets), Layer 2 the file against its schema (names, types, attributes by name, reverse references), Layer 3 what the file means (products, assemblies and placements, units, styles, validation properties).

The examples use `assembly.stp`, a STEP assembly; the numbers in their comments are from `as1-oc-214-mat.stp` (kerne's test corpus: [gkv311's OCCT dataset](https://github.com/gkv311/opencascade-dataset)).

```ts
import fs from 'node:fs';
import {
  readStep, openModel, extractSemantics, productInstances, writeStep, fileDocument, writeJson, readJson, buildSubset,
} from '@ncotb/step-parser';

// Layer 1: the bytes (plain or gzipped; a Uint8Array, ArrayBuffer, Blob or ReadableStream) scanned once into an
// index of every instance. Nothing is decoded yet. (parseStep(bytes) does the same for bytes already in memory.)
const file = await readStep(fs.readFileSync('assembly.stp'));
console.log(file.schemaNames, file.count);                  // [ 'AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }' ] 6484
for (const d of file.diagnostics) console.log(d.severity, d.message);  // problems are diagnostics, never throws

// One instance decoded on demand, by its #id: {id, type, attrs}, each value tagged by its kind.
const rep = file.instance(10);
console.log(rep?.type, JSON.stringify(rep?.attrs));
// SHAPE_REPRESENTATION [{"k":"str","v":""},{"k":"refs","v":[11,15,19,23,27]},{"k":"ref","v":31}]

// Layer 2: the dictionary FILE_SCHEMA names (and AP242 for entities it doesn't know): types, attributes by name,
// subtype tests, reverse references. Instances are addressed by their position in the index, not their #id.
const model = await openModel(file);
const faces = model.instancesOf('ADVANCED_FACE');           // every instance of the entity or its subtypes
const face = model.bind(faces[0]!);                          // bind(p, {check: true}) also checks every value
console.log(faces.length, `#${face.id}`, face.get('face_geometry'));   // 53 #65 { k: 'ref', v: 80 }
console.log([...model.referrers(faces[0]!)].map((p) => `#${file.index.ids[p]}`));   // [ '#64' ] (the shell)

// Layer 3: products, the assembly tree with placements, units, styles and layers, validation properties.
const { structure, styles } = extractSemantics(model);
for (const inst of productInstances(structure).slice(0, 3)) {
  const product = structure.products[inst.product]!;
  console.log(product.partNumber, [...inst.transform.slice(12, 15)]);   // the translation, in the root's unit
}                                                            // as1 [0, 0, 0], rod-assembly [-10, 75, 60], nut ...
console.log(styles.styled.length, 'styled items,', styles.layers.length, 'layers');

// Writing: Part 21 (equivalent to the input) and raw JSON (lossless: it loads back to the same instances).
const step = writeStep(fileDocument(file));                  // or writeChunks(doc), for output in pieces
const json = writeJson(fileDocument(file));                  // or jsonChunks; NDJSON with writeJsonLines
console.log(step.length, json.length, readJson(json).data[0]!.instances.length);   // 407839 642989 6484

// A subset: one shape representation and everything it references, original #ids kept, as a file of its own.
const shape = [...structure.representations.keys()][0]!;
const subset = buildSubset(file, [file.index.position(shape)]);
console.log(`#${shape}`, subset.positions.length, subset.bytes.length);   // #3812 2392 168061
```

Also: `file.instanceAt(p)` and `file.sourceBytesAt(p)` (an instance by position, or its bytes as written), `file.header` and `file.dataSections`; `model.types(p)`, `model.isInstanceOf(p, entity)`, `model.resolve(id)` (an id to its position); `makeHeader({...})` for a new file's header; `closure(file, roots)` and `danglingRefs(file, positions)` (what a subset would hold, and its references to instances the file doesn't define); `effectiveStyle` and `semanticJson` (what `kerne-cli step2json -m semantic` writes). The raw model (`model.ts`): `Instance` is `{id, type, attrs: Value[]}` or, for a complex instance, `{id, parts: [{type, attrs}]}`; `Value` is one of `int` (number or bigint), `real`, `str`, `enum`, `ref`, `bin`, `unset`, `derived`, `list`, `typed`, and the homogeneous lists `reals`, `ints`, `refs` (canonical: `makeList` picks the kind).

### The API

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_step-parser.html)** has every exported name with its signature and description, generated from the sources.

**Where to start:** [`readStep`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.readStep.html) scans a STEP file (plain or gzipped; bytes, a `Blob` or a stream) into a [`StepFile`](https://ncotb.github.io/kerne/api/classes/_ncotb_step-parser.StepFile.html), an index of every instance, each decoded on demand; [`openModel`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.openModel.html) binds it to its schema as a [`StepModel`](https://ncotb.github.io/kerne/api/classes/_ncotb_step-parser.StepModel.html), and [`extractSemantics`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.extractSemantics.html) reads what it means ([`Semantics`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_step-parser.Semantics.html): products, assemblies and placements, units, styles), which `step-import` makes a scene of.

What the package exports, by kind:

- **Layer 1, the file as Part 21:** reading ([`readStep`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.readStep.html), [`parseStep`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.parseStep.html), [`StepFile`](https://ncotb.github.io/kerne/api/classes/_ncotb_step-parser.StepFile.html)), the raw model of instances and values ([`Instance`](https://ncotb.github.io/kerne/api/types/_ncotb_step-parser.Instance.html), [`Value`](https://ncotb.github.io/kerne/api/types/_ncotb_step-parser.Value.html), [`makeList`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.makeList.html)), writing Part 21 ([`writeStep`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.writeStep.html), [`fileDocument`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.fileDocument.html)) and raw JSON both ways ([`writeJson`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.writeJson.html), [`readJson`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.readJson.html)), a graph's digest, the same however a file numbers or orders its instances and different for any change reached ([`graphDigest`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.graphDigest.html), on our SHA-256: [`Sha256`](https://ncotb.github.io/kerne/api/classes/_ncotb_step-parser.Sha256.html)), faces named by their place in a representation's shells rather than by id ([`faceKeys`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.faceKeys.html)), and subsets ([`buildSubset`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.buildSubset.html), [`closure`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.closure.html)) ([How it works](#how-it-works)).
- **Layer 2, the file against its schema:** [`openModel`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.openModel.html), [`StepModel`](https://ncotb.github.io/kerne/api/classes/_ncotb_step-parser.StepModel.html) (types, subtype tests, reverse references) and [`BoundInstance`](https://ncotb.github.io/kerne/api/classes/_ncotb_step-parser.BoundInstance.html) (attributes by name, with optional value checks).
- **Layer 3, what the file means:** [`extractSemantics`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.extractSemantics.html) and the parts of it (the assembly's placed products: [`productInstances`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.productInstances.html); styles: [`effectiveStyle`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.effectiveStyle.html)), the [`Reader`](https://ncotb.github.io/kerne/api/classes/_ncotb_step-parser.Reader.html) they read through, and [`semanticJson`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.semanticJson.html).
- **Diagnostics and errors:** every problem in a file is a diagnostic with a code and typed data ([`StepDiagnosticCode`](https://ncotb.github.io/kerne/api/types/_ncotb_step-parser.StepDiagnosticCode.html), [`stepHasCode`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-parser.stepHasCode.html), [`STEP_DIAGNOSTIC_MESSAGES`](https://ncotb.github.io/kerne/api/variables/_ncotb_step-parser.STEP_DIAGNOSTIC_MESSAGES.html)); what is thrown has a class and a code: a malformed instance decoded ([`ParseError`](https://ncotb.github.io/kerne/api/classes/_ncotb_step-parser.ParseError.html)), a value Part 21 can't hold ([`WriteError`](https://ncotb.github.io/kerne/api/classes/_ncotb_step-parser.WriteError.html)), invalid raw JSON ([`RawJsonError`](https://ncotb.github.io/kerne/api/classes/_ncotb_step-parser.RawJsonError.html)) ([What it does with files](#what-it-does-with-files)).

## How it works

![How it works](diagrams/how-it-works.svg)

- **`scan.ts`** (pass 1, about 230 MB/s) finds the sections, the header and every instance: per instance its id, start, end and type, and all references in one `Uint32Array`; ids are looked up in a dense table or by binary search.
- **`decode.ts`, `strings.ts`** (pass 2, about 140 MB/s, on demand): an `Instance` is `{id, type, attrs: Value[]}`, a `Value` one of `int`, `real`, `str`, `enum`, `ref`, `bin`, `unset`, `derived`, `list`, `reals`, `ints`, `refs`, `typed` (lists of one kind of number, or of references, are typed arrays from 16 elements).
- **`file.ts`:** `StepFile`, with the header, schemas, data sections, `instance(id)` and `sourceBytesAt(p)`.
- **`write.ts`:** a `StepDocument` to Part 21 byte chunks (subsets copy instances' bytes as they are). **`json.ts`:** raw JSON and NDJSON, both ways (numbers through `lexical-json`). **`subset.ts`:** `closure(roots)`, `buildSubset` (bytes copied, original `#` ids kept), `danglingRefs`.
- **`bind.ts`:** `StepModel`, over the `step-schemas` dictionaries: `types`, `isInstanceOf`, `instancesOf`, `referrers`, and `bind(p)` for named, typed attributes with optional value checks.
- **`extract/`:** a `Reader` over the model for units, placements (ISO 10303-42), products (the tree, placements, representations, instances), styles (`effectiveStyle`) and properties, and `semanticJson`.

## What it does with files

Every problem is a diagnostic (`{severity, message, source, code, data}`), never a throw: lexical tolerances in Layer 1, unknown entities and schema violations in Layer 2, odd placements and units in Layer 3. Nothing fails a whole file but unreadable input.

- **Lexical tolerances:** an apostrophe ends a string only before `,` or `)` (so `'l'bracket-assembly'` is one string); OCCT's escape leniencies; empty parameters; after an unbalanced quote, reading resynchronizes at the next line starting `#<digits>=`; raw non-ASCII text (Part 21 asks for ASCII with escapes, but CAD systems write names in their system's encoding) read in the file's text encoding: `parseStep(bytes, { encoding })` and `readStep(source, { encoding })` take one of `TEXT_ENCODINGS` (UTF-8, GBK, Shift_JIS, EUC-KR, Windows-1250, Windows-1251, ISO 8859-1), or `auto` (the default) for `detectTextEncoding`'s guess per file (UTF-8 where it's valid everywhere; else GBK, Shift_JIS where there's kana, Windows-1251 where the runs are Cyrillic words, else ISO 8859-1; EUC-KR and Windows-1250 only when given), `file.textEncoding` the one used and whether it was guessed, a `step.textEncoding` warning saying it (none for a guess of UTF-8, which edition 3 allows); a multi-byte character's second byte is never read as an escape's backslash; references beyond 2^32 - 1 read as `$`, with a warning, as OCCT reads them.
- **Schemas:** the dictionary `FILE_SCHEMA` names, AP242's for entity names it doesn't know. Values in derived slots and `*` in explicit ones, partials out of order, reals in INTEGER slots, `$` in mandatory attributes: bound by position, with a diagnostic, never a failure.
- **Binding:** an instance whose records don't match the schema's attribute counts is left unbound, with one exception: a complex instance's `REPRESENTATION_ITEM()` without its name is bound with the name `''`, as OCCT reads it. Its warning is in `BoundInstance.repairs`, which a `Reader` reports; `OpenOptions.missingNames: false` leaves such instances unbound.
- **Placements** (Layer 3): a representation relationship whose two representations are swapped, and an item-defined transformation whose two items are, are put right as OCCT does, except in files from Alibre (`originating_system` containing 'Alibre'), which assemble only as written. A product mapped into another without an assembly usage occurrence is placed as an occurrence, as OCCT's XCAF does.
- **Styles** (Layer 3, `effectiveStyle`): the most specific style wins over a representation's plain style; a face takes a boundary colour (`SURFACE_STYLE_BOUNDARY`) when nothing more specific colours it. A `PRESENTATION_STYLE_BY_CONTEXT` is a presentation context's (a view's) and ignored, except in files OCCT wrote (`FILE_NAME`'s preprocessor or originating system naming Open CASCADE), where one whose context is the shape representation of an occurrence's placement is that occurrence's style, as OCCT reads it.
- **Raw JSON** keeps numbers lexical (as written): context alone can't type every number, and loading would otherwise need the schema. It's lossless: it loads back to the same instances.
- **Diagnostics** (`codes.ts`): every diagnostic the parser, the binder and the extractors give has a `code` (`StepDiagnosticCode`, `step.`: one per area, `step.syntax`, `step.attribute`, `step.placement`, `step.product`, `step.unit`, `step.style`, `step.validation`..., each with a `kind` where the area has several problems) and `data` typed by it (`StepDiagnosticData[code]`: kinds, ids, types, names and counts as the file gives them); its `message` is made from the data by the code's builder (`STEP_DIAGNOSTIC_MESSAGES`, `stepCoded(severity, code, data)`). Logic reads `code` (`stepHasCode(d, code)` narrows `data`) and `data`, never the message, tests included; the binder's checker says each problem of an attribute once by its data.
- **Limits:** byte offsets are 32-bit, so files up to 4 GiB. Part 21 edition 3's anchors, references and signatures are skipped with a warning; its `@name` and `<uri>` values fail their instance's decode.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages. Notes for working on this package (the test corpus's examples, how we differ from OCCT, the backlog): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/step-parser/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/step-parser.
