# @ncotb/step-schemas

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Schema dictionaries for STEP AP203, AP214 and AP242, generated from EXPRESS.

**API reference:** [@ncotb/step-schemas](https://ncotb.github.io/kerne/api/modules/_ncotb_step-schemas.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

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
npm install @ncotb/step-schemas
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

None at run time. Its generator reads stepcode's EXPRESS schemas ([stepcode](https://github.com/stepcode/stepcode), fetched into kerne's `third_party/`), needed only to generate the committed dictionaries again.

## Usage

`Schema` dictionaries for AP203 (editions 1 and 2), AP214 (edition 3) and AP242, generated from the EXPRESS long forms in stepcode and committed as JSON (`dict/*.json`, 1.1 MB, 143 kB gzipped; see [Package Dependencies](https://github.com/ncotb/kerne#package-dependencies) in the kerne README for when they are needed). Each holds the entities with their attribute slots in Part 21 order (supertypes first, redeclarations and derived attributes applied), the defined types, selects and enumerations: enough to bind a Part 21 instance's values to names and check their types, not the schemas' rules (WHERE clauses aren't checked).

```ts
import { DICTIONARIES, dictionaryForFileSchema, loadSchema } from '@ncotb/step-schemas';

console.log(DICTIONARIES.map((d) => d.id));                  // [ 'ap203', 'ap203e2', 'ap214e3', 'ap242' ]
// A FILE_SCHEMA entry to a dictionary, by the schema's name (case and the object identifier ignored).
const id = dictionaryForFileSchema(['AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'])!;   // 'ap214e3'
const ap214 = await loadSchema(id);                           // a dynamic JSON import: only what's used is loaded

// An entity's attribute slots in Part 21 order, inherited ones first; `derived` slots hold '*' in Part 21.
console.log(ap214.instanceAttributes('ADVANCED_FACE').map((a) => a.name));
// [ 'name', 'bounds', 'face_geometry', 'same_sense' ]
console.log(ap214.ancestors('ADVANCED_FACE'));               // the supertypes from the top down, then itself
// [ 'REPRESENTATION_ITEM', 'TOPOLOGICAL_REPRESENTATION_ITEM', 'FACE', 'GEOMETRIC_REPRESENTATION_ITEM',
//   'FACE_SURFACE', 'ADVANCED_FACE' ]
console.log(ap214.isSubtypeOf('ADVANCED_FACE', 'FACE'), ap214.subtypes('FACE_SURFACE'));   // true [ 'ADVANCED_FACE' ]
console.log([...ap214.enumValues('SI_PREFIX')].slice(0, 4));  // [ 'EXA', 'PETA', 'TERA', 'GIGA' ]
// A complex instance's partial: the slots NAMED_UNIT contributes to (LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(...)).
console.log(ap214.partialAttributes('NAMED_UNIT', ['LENGTH_UNIT', 'NAMED_UNIT', 'SI_UNIT']).map((a) => a.name));
// [ 'dimensions' ]
```

Also `selectLeaves(type)` (the entities and types a SELECT can hold, through nested selects), `entity(name)` and `type(name)` (the raw definitions) and `loadDictionary(id)` (the JSON itself).

### The API

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_step-schemas.html)** has every exported name with its signature and description, generated from the sources.

**Where to start:** [`dictionaryForFileSchema`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-schemas.dictionaryForFileSchema.html) picks a dictionary for a file's `FILE_SCHEMA` list, and [`loadSchema`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-schemas.loadSchema.html) loads it as a [`Schema`](https://ncotb.github.io/kerne/api/classes/_ncotb_step-schemas.Schema.html) (cached per id), which gives an entity's attribute slots, its supertypes and subtypes, and a type's definition; step-parser's `openModel` does both for a file.

The rest: the dictionaries shipped ([`DICTIONARIES`](https://ncotb.github.io/kerne/api/variables/_ncotb_step-schemas.DICTIONARIES.html)), a dictionary by one schema name and the JSON itself ([`dictionaryForSchemaName`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-schemas.dictionaryForSchemaName.html), [`loadDictionary`](https://ncotb.github.io/kerne/api/functions/_ncotb_step-schemas.loadDictionary.html)), and the dictionaries' format ([`SchemaDictionary`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_step-schemas.SchemaDictionary.html), [`EntityDef`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_step-schemas.EntityDef.html), [`TypeDef`](https://ncotb.github.io/kerne/api/types/_ncotb_step-schemas.TypeDef.html), [`AttributeSlot`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_step-schemas.AttributeSlot.html)).

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages. Notes for working on this package (the test corpus's examples, how we differ from OCCT, the backlog): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/step-schemas/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/step-schemas.
