# @ncotb/lexical-json

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

JSON that keeps integers and reals apart by their lexical form: 5 is an integer, 5.0 a real.

**API reference:** [@ncotb/lexical-json](https://ncotb.github.io/kerne/api/modules/_ncotb_lexical-json.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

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
npm install @ncotb/lexical-json
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

None.

## Usage

JSON that keeps integers and reals apart by how they are written, as Part 21 does (`5` and `5.0` differ there, and a schema doesn't always say which a value is). Format-agnostic, for raw JSON of other CAD formats later.

```ts
import { parseJson, stringify, formatReal } from '@ncotb/lexical-json';

// Integers come back as bigint, reals as number, as they were written: 5 and 5.0 stay different.
const v = parseJson('{"count":5,"length":5.0,"big":12345678901234567890,"tiny":1e-7}') as Record<string, unknown>;
console.log(typeof v.count, typeof v.length, v.big);         // bigint number 12345678901234567890n
// And back: bigints as integers, numbers always as reals (shortest round-trip text, with '.0' or an exponent),
// typed arrays as lists.
console.log(stringify({ count: 5n, length: 5, list: new Float64Array([0.1, 2]) }));
// {"count":5,"length":5.0,"list":[0.1,2.0]}
console.log(formatReal(1e21), formatReal(-0));               // 1e+21 -0.0
```

`parseJson` takes bytes or a string, and throws a `JsonParseError` on invalid JSON: what is wrong by its `code` (`JsonParseCode`: `unexpected`, `duplicateKey`, `expectedDigit`, `invalidUtf8`, ...) and `data` (`JsonParseData`), where by its `offset` in bytes; its message is for people. `formatInt` and `formatString` write single values.

### The API

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_lexical-json.html)** has every exported name with its signature and description, generated from the sources.

**Where to start:** [`parseJson`](https://ncotb.github.io/kerne/api/functions/_ncotb_lexical-json.parseJson.html) parses JSON from UTF-8 bytes or a string into a [`JsonValue`](https://ncotb.github.io/kerne/api/types/_ncotb_lexical-json.JsonValue.html), integers as bigints and reals as numbers, and [`stringify`](https://ncotb.github.io/kerne/api/functions/_ncotb_lexical-json.stringify.html) writes such values back (typed arrays too: [`JsonInput`](https://ncotb.github.io/kerne/api/types/_ncotb_lexical-json.JsonInput.html)), so `5` and `5.0` stay apart; step-parser's raw JSON reads and writes its numbers through them.

The rest: single values written ([`formatReal`](https://ncotb.github.io/kerne/api/functions/_ncotb_lexical-json.formatReal.html), [`formatInt`](https://ncotb.github.io/kerne/api/functions/_ncotb_lexical-json.formatInt.html), [`formatString`](https://ncotb.github.io/kerne/api/functions/_ncotb_lexical-json.formatString.html)), and invalid JSON thrown as a [`JsonParseError`](https://ncotb.github.io/kerne/api/classes/_ncotb_lexical-json.JsonParseError.html) with a code and data ([`JsonParseCode`](https://ncotb.github.io/kerne/api/types/_ncotb_lexical-json.JsonParseCode.html), [`JsonParseData`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_lexical-json.JsonParseData.html)), its message made from the data ([`JSON_PARSE_MESSAGES`](https://ncotb.github.io/kerne/api/variables/_ncotb_lexical-json.JSON_PARSE_MESSAGES.html)).

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/lexical-json.
