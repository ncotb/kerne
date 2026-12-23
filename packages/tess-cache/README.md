# @ncotb/tess-cache

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Caches kerne tessellation results per part, in memory, in a directory (Node) or in IndexedDB (browsers).

**API reference:** [@ncotb/tess-cache](https://ncotb.github.io/kerne/api/modules/_ncotb_tess-cache.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

<!--typst-begin-exclude-->
Contents:

* [Install](#install)
* [Dependencies](#dependencies)
* [Usage](#usage)
* [How it keeps entries](#how-it-keeps-entries)
* [More](#more)
* [License](#license)
<!--typst-end-exclude-->

## Install

```sh
npm install @ncotb/tess-cache
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`cad-scene`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/README.md): the `Tessellator` interface it wraps, results and their records (to and from JSON), and SHA-256 for its keys.

Its tests also use [`kerne-occt`](https://github.com/ncotb/kerne/blob/main/packages/kerne-occt/README.md), [`kerne-smlib`](https://github.com/ncotb/kerne/blob/main/packages/kerne-smlib/README.md), [`step-import`](https://github.com/ncotb/kerne/blob/main/packages/step-import/README.md) and [`kerne-workers`](https://github.com/ncotb/kerne/blob/main/packages/kerne-workers/README.md).

## Usage

A `Tessellator` in front of another that keeps its results, keyed by a SHA-256 of the backend's name and version (which includes its module's hash, for tess-kerne the build's id its native build shares, and the STEP writer's version behind a `StepTessellator`), the request (its deflections and meshing limits), the options the backend's init was given that change its meshes (`TessellatorInfo.meshOptions`: tess-kerne's every option but its module, name, counts, cap ceiling and budget; a `FallbackTessellator`'s both backends', the fallback's under `fallback.`; SMLib and OCCT put theirs in their version) and the payload (a part's model) with its analysis: a part asked for again, with the same deflections, is answered from the store. Not the limits a backend meshes under, its cap ceiling and memory budget (`TessellatorInfo.limits`, as its init resolved them, set or not: tess-kerne's native build's default budget, half the machine's memory, is far above its WebAssembly module's; a request's `memoryBudget` in place of the backend's): they're the backend's entries' standing parameters instead, a record in the store beside them (`limitsKey`, saying `limitsOf`), and where they change the backend's entries, of every version, are deleted, other backends' kept. So a store isn't for sharing between tess-kerne's WebAssembly and native builds: their default budgets differ, and each switch between them deletes tess-kerne's entries (switching builds is for debugging; give both a store of its own, or the same `memoryBudget`, where both are wanted). A capped or coarsened mesh is cached and served like any other, its diagnostics and records saying so (`kerne.memoryCapped`, `smlib.memoryCoarsened`). Nor the expected counts a budget is judged by (`expectedTriangles`). Whether a request asks for edges or measures isn't in the key: a result asked for them also answers requests without them (edges taken off), and one asked without them is meshed again for a request with them. Entries are stored compressed (deflate-raw, lossless: `packEntry`, `unpackEntry`). `storageLimit(handheld)` is a browser store's limit by the storage the browser grants (5 % of the quota, 256 MiB to 1 GiB, 256 MiB on phones and tablets). A store holding entries of an older cache format is cleared when a `CachedTessellator` first uses it. Stores: `MemoryStore(maxBytes)`, `FileStore({dir, maxBytes})` (Node; a directory, so it survives the process) and `IndexedDbStore({name, maxBytes})` (browsers; `tess-cache/browser` names the browser entry for type checking under Node), each within its maximum size by GreedyDual-Size-Frequency (tess-cache's `Gdsf`: each entry ranked by its uses times its cost, the request's time, per byte, aged; the least evicted), 0 disabling it. `CachedTessellator.holds(req)` says whether the store has a request's key (`tessellateScene`'s `order: 'cached'` sends such parts first).

The examples use `assembly.stp`, a STEP assembly; the numbers in their comments are from `as1-oc-214-mat.stp` (kerne's test corpus: [gkv311's OCCT dataset](https://github.com/gkv311/opencascade-dataset)).

```ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tessellateScene } from '@ncotb/cad-scene';
import { importStep } from '@ncotb/step-import';
import { CachedTessellator, FileStore } from '@ncotb/tess-cache';
import { KernePool, PooledTessellator } from '@ncotb/kerne-workers';

const { scene } = await importStep(fs.readFileSync('assembly.stp'));
const pool = new PooledTessellator(new KernePool(
  { backend: { module: import.meta.resolve('@ncotb/kerne-occt'), export: 'OcctTessellator' } }));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tess-cache-'));
const tess = new CachedTessellator(pool, new FileStore({ dir, maxBytes: 256 * 2 ** 20 }));
await tess.init();
for (const run of [1, 2]) {
  await tessellateScene(scene, tess, { linearDeflection: 0.1, angularDeflection: 0.5, concurrency: 4 });
  console.log(tess.stats());         // run 1: { hits: 0, misses: 5, errors: 0 }; run 2: 5 hits
}
tess.dispose();
```

Failures aren't cached (failed parts' results, an error and no triangles, as cad-scene's `failedPart` says; traps, timeouts and every other throw): one may be the machine's load as much as the part's, so the next request tries again. A usable result is cached whichever backend made it and however long it took, a part some of whose faces failed included. The cache's own errors are `CacheError`s, `code` `'notEntry'` (bytes that aren't an entry), `'truncated'` or `'badKey'` (a key a `FileStore` refuses). The first time a cache sees a backend version, it deletes that backend's entries for other versions, which would never be read again (`keepOtherVersions: true` keeps them); other backends' entries are kept. A backend's version, in its keys' prefix (`keyPrefix`), includes the builds its results were made by (`TessellatorInfo.builds`: the backend's own module as it ran, native or WebAssembly, whose version string is the same for both builds of the same sources; cad-oracle's and cad-geom's where its results carry measures or records, which a kerne-workers pool's workers name as they start; a `FallbackTessellator`'s fallback's under `fallback.`), since one build's meshes and measures differ from the other's in their last bits: another build is another version, so switching builds deletes the other build's entries, and processes running different builds that share a store (a `FileStore`'s directory) need `keepOtherVersions`, or each deletes the other's. Healing's build isn't in it: healing runs before the request, so a model healed differently by another cad-geom build is another payload. A store's failures never fail a request: the backend answers instead, and `stats().errors` counts them. A miss costs nothing measurable, a hit about 0.4 ms.

### The API

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_tess-cache.html)** has every exported name with its signature and description, generated from the sources.

The package has two entry points: [`@ncotb/tess-cache`](https://ncotb.github.io/kerne/api/modules/_ncotb_tess-cache.html) (Node's, with `FileStore`; in a browser this name resolves to the browser entry) and [`@ncotb/tess-cache/browser`](https://ncotb.github.io/kerne/api/modules/_ncotb_tess-cache_browser.html) (the browser's, with `IndexedDbStore`).

**Where to start:** a [`CachedTessellator`](https://ncotb.github.io/kerne/api/classes/_ncotb_tess-cache.CachedTessellator.html) in front of a backend (usually `@ncotb/kerne-workers`' `PooledTessellator`) with a store ([`MemoryStore`](https://ncotb.github.io/kerne/api/classes/_ncotb_tess-cache.MemoryStore.html), [`FileStore`](https://ncotb.github.io/kerne/api/classes/_ncotb_tess-cache.FileStore.html) or [`IndexedDbStore`](https://ncotb.github.io/kerne/api/classes/_ncotb_tess-cache_browser.IndexedDbStore.html)) is itself the backend cad-scene's `tessellateScene` takes.

What the package exports, by kind:

- **The cache:** [`CachedTessellator`](https://ncotb.github.io/kerne/api/classes/_ncotb_tess-cache.CachedTessellator.html), its options and counts ([`CachedTessellatorOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_tess-cache.CachedTessellatorOptions.html), [`CacheStats`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_tess-cache.CacheStats.html)), and its errors by code ([`CacheError`](https://ncotb.github.io/kerne/api/classes/_ncotb_tess-cache.CacheError.html)).
- **Stores:** what a store implements ([`CacheStore`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_tess-cache.CacheStore.html)), the three stores ([`MemoryStore`](https://ncotb.github.io/kerne/api/classes/_ncotb_tess-cache.MemoryStore.html), [`FileStore`](https://ncotb.github.io/kerne/api/classes/_ncotb_tess-cache.FileStore.html), [`IndexedDbStore`](https://ncotb.github.io/kerne/api/classes/_ncotb_tess-cache_browser.IndexedDbStore.html)), and their limits ([`storageLimit`](https://ncotb.github.io/kerne/api/functions/_ncotb_tess-cache.storageLimit.html), [`DEFAULT_MEMORY_BYTES`](https://ncotb.github.io/kerne/api/variables/_ncotb_tess-cache.DEFAULT_MEMORY_BYTES.html)) ([How it keeps entries](#how-it-keeps-entries)).
- **Keys and entries:** a request's key ([`cacheKey`](https://ncotb.github.io/kerne/api/functions/_ncotb_tess-cache.cacheKey.html), [`keyPrefix`](https://ncotb.github.io/kerne/api/functions/_ncotb_tess-cache.keyPrefix.html)), a backend's limits and their record's key ([`limitsOf`](https://ncotb.github.io/kerne/api/functions/_ncotb_tess-cache.limitsOf.html), [`limitsKey`](https://ncotb.github.io/kerne/api/functions/_ncotb_tess-cache.limitsKey.html)) and an entry as a store keeps it ([`packEntry`](https://ncotb.github.io/kerne/api/functions/_ncotb_tess-cache.packEntry.html), [`unpackEntry`](https://ncotb.github.io/kerne/api/functions/_ncotb_tess-cache.unpackEntry.html)).

## How it keeps entries

- **Keys** start with the cache format's tag (`FORMAT_TAG`): a store holding any key without it is cleared on first use, files and IndexedDB alike.
- **What an entry keeps:** every field of the result cad-scene's fallback and `tessellateScene` read: its triangles, edges, measures, the area oracle's areas, the defects a backend kept faces with (which the per-face fallback chooses by, so a hit chooses as its miss did), the chooser's `backend`, a backend's account of its run (`smlib`), the model's hash (`sourceBrepHash`) where the key covers everything it hashes (a backend that doesn't read the analysis is keyed without it, so its entries keep no hash and `tessellateScene` hashes a hit's model itself), and, with a request for them, the triage records with the version of their measuring (`RECORDS_VERSION`; an entry without them or of another version is meshed again for such a request). An entry records whether its request asked for edges and measures, and answers a request asking for no more; a request that asked for measures and got none (a part without faces) still answers, so such parts aren't meshed again each time.
- **Failures:** none cached: failed parts' results, traps, timeouts and a worker's exit (they may depend on the machine and its load).
- **Limits:** each backend's cap ceiling and memory budget (`limitsOf`: `TessellatorInfo.limits`, a request's `memoryBudget` in place of the backend's) in a record beside its entries, `<tag><name>_limits` (`limitsKey`), stored at a cost that keeps it past any entry; a request under other limits, or a store without the record (entries of unknown limits), deletes the backend's entries of every version and writes the record, once per `CachedTessellator` and limits. A mesh whose limits changed while it was made isn't stored. Backends sharing a store each have their own (a primary and its fallback don't clear each other's).
- **Eviction:** GreedyDual-Size-Frequency (`evict.ts`, `Gdsf`, shared by the three stores): H = L + uses x cost / size, set when an entry is stored or used, the least H evicted (ties the least recently used) and L raised to it; cost the miss's time in `CachedTessellator` (a failure's too), an entry stored without one its size. Each entry's standing (cost, uses, H) is kept with it (IndexedDB in its meta record, the file store in `<key>.gd` beside it), so a reopened store, or another process's or page's, takes them as they were.
- **Compression:** `encodeEntry`'s bytes deflate-raw through `CompressionStream` (lossless; Node's and browsers' alike), about half the size; bytes that don't unpack are a corrupt entry, deleted and meshed again.
- **`holds(req)`:** each store's `has(key)` reads no entry and marks nothing used (IndexedDB a key in its meta store, the file store the file's existence); `FallbackTessellator.holds` is its primary's.
- **Limits:** browsers: `storageLimit(handheld)`, `STORAGE_FRACTION` (5 %) of `navigator.storage.estimate()`'s quota, at least `STORAGE_FLOOR` (256 MiB), at most `STORAGE_CAP` (1 GiB) or on phones and tablets `STORAGE_CAP_HANDHELD` (256 MiB), the floor where there's no estimate. Node's file store takes an explicit limit (`kerne-cli convert --cache-size`, 1 GiB by default), as Node has no quota.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages. Notes for working on this package (the cache's decisions and the eviction simulation behind them): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/tess-cache/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/tess-cache.
