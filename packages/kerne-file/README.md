# @ncotb/kerne-file

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

kerne's own file: the container that holds an operation tree's text and the blobs it is run with (imported fragments, parts' geometry, kept sources), as one packed file or as a text file with its binary beside it.

**API reference:** [@ncotb/kerne-file](https://ncotb.github.io/kerne/api/modules/_ncotb_kerne-file.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

<!--typst-begin-exclude-->
Contents:

* [Install](#install)
* [Dependencies](#dependencies)
* [The container](#the-container)
* [Writing and reading](#writing-and-reading)
* [Problems](#problems)
* [License](#license)
<!--typst-end-exclude-->

## Install

```sh
npm install @ncotb/kerne-file
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

[fflate](https://www.npmjs.com/package/fflate) (deflate and inflate).

## The container

A container is a zip archive, so any zip tool lists and extracts one:

| Entry | What |
|---|---|
| `optree.txt` | the operation tree's text ([kerne-optree](https://www.npmjs.com/package/@ncotb/kerne-optree)), first in the archive and stored, not compressed: its bytes in the archive are the text file's |
| `<kind>/<key>` | a blob: its kind (lower-case letters, digits, `-`) and its key within the kind (letters, digits, `.`, `_`, `-`; a hash, mostly), deflated where that shrinks it |

The two forms of a kerne file are this one thing:

- **Packed** (`.kzip`, `PACKED_EXTENSION`): one archive with the text and the blobs.
- **A pair:** the text as a file of its own (`.kops`, `TEXT_EXTENSION`), for diffs and version control, and beside it under the same name the binary (`.kscn`, `BINARY_EXTENSION`), the same archive without `optree.txt`.

So `pack` and `unpack` turn one into the other by moving entries as they are stored, inflating nothing, and the results are byte for byte what writing that form directly gives. The container knows nothing of what a blob holds: a kind a build does not know is listed, read, and carried like any other, as is an entry that names no blob at all.

The same text and blobs give the same bytes: entries are written in the order of their names after the text, with one fixed date (1980-01-01) and no extra fields but zip64's. Zip64 records are written only where a size, an offset or the count of entries passes the plain format's limits, and read wherever they appear.

## Writing and reading

| Function | What |
|---|---|
| `writeContainer(text, blobs, options?)` | the container's bytes in pieces (a generator): a packed file where `text` is given, a pair's binary where it is `undefined`; `options.level` is deflate's level for blobs (6; 0 stores them) |
| `readContainer(bytes)` | a `Container`: `text` (the text's bytes, or `undefined` in a binary), `blobs` (each blob's kind, key and size, from the directory alone), and `blob(kind, key)`, which reads one blob when asked, checked against its size and checksum |
| `pack(text, binary)` | a pair as a packed file's bytes, in pieces |
| `unpack(packed)` | a packed file as `{ text, binary }`, the binary in pieces |
| `crc32(bytes, crc?)` | a zip's checksum, continued from `crc` where given |
| `isBlobName(kind, key)` | whether a kind and key can name a blob |

`readContainer` takes the whole file as one array and returns views of it: a blob stored uncompressed is read without a copy.

## Problems

Nothing here throws for what is wrong with a file: each function returns its result or a problem, a code with data (`isFileProblem(result, code?)` tells them apart).

| Code | When | Data |
|---|---|---|
| `file.archive` | the bytes are not a zip archive this reads | `fault`: `noEnd`, `noZip64Locator`, `noZip64End`, `directory`, `repeatedName` |
| `file.entry` | an entry cannot be read; from `readContainer` for the text, from `blob` for a blob (the other blobs still read) | `name`, `fault`: `encrypted`, `method`, `noLocalHeader`, `cutShort`, `inflate`, `size`, `crc` |
| `file.badName` | a blob to write whose kind or key cannot be an entry's name | `kind`, `key` |
| `file.repeatedBlob` | two blobs to write of one kind and key | `kind`, `key` |
| `file.noText` | `unpack` of an archive with no `optree.txt` | |

## License

AGPL-3.0-only. See [LICENSE](https://github.com/ncotb/kerne/blob/main/LICENSE).
