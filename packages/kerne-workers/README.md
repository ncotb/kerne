# @ncotb/kerne-workers

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

Runs a kerne tessellation backend in a pool of workers (worker_threads in Node, Web Workers in browsers), with a timeout and instance recycling.

**API reference:** [@ncotb/kerne-workers](https://ncotb.github.io/kerne/api/modules/_ncotb_kerne-workers.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

<!--typst-begin-exclude-->
Contents:

* [Install](#install)
* [Dependencies](#dependencies)
* [Usage](#usage)
* [Limits](#limits)
* [More](#more)
* [License](#license)
<!--typst-end-exclude-->

## Install

```sh
npm install @ncotb/kerne-workers
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`cad-scene`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/README.md): the `Tessellator` interface `PooledTessellator` implements and the pool forwards, its errors (`PoolError`), the face records it makes, and `setAreaOracle`.
- [`cad-brep`](https://github.com/ncotb/kerne/blob/main/packages/cad-brep/README.md): opening a request's model in the worker.
- [`cad-oracle`](https://github.com/ncotb/kerne/blob/main/packages/cad-oracle/README.md): each worker's area oracle, loaded on the first request asking for measures, so every backend's areas come from exact integration.
- [`tess-kerne`](https://github.com/ncotb/kerne/blob/main/packages/tess-kerne/README.md): the default backend its workers run; in each worker, started on first need, the records' expected counts.

Its tests also use [`kerne-smlib`](https://github.com/ncotb/kerne/blob/main/packages/kerne-smlib/README.md), [`cad-geom`](https://github.com/ncotb/kerne/blob/main/packages/cad-geom/README.md), [`cad-heal`](https://github.com/ncotb/kerne/blob/main/packages/cad-heal/README.md), [`kerne-occt`](https://github.com/ncotb/kerne/blob/main/packages/kerne-occt/README.md) and [`step-import`](https://github.com/ncotb/kerne/blob/main/packages/step-import/README.md).

## Usage

`KernePool` is the pool: its workers, their queue and limits, a backend's requests (`tessellate`) and jobs (`run`). `PooledTessellator` is the `Tessellator` over a pool, what cad-scene's `tessellateScene`, its fallback and tess-cache take as a backend; disposing it disposes its pool. A pool's workers are `KerneWorker`s, handles its `spawn` option starts (default the platform's: `spawnNodeWorker`, `spawnWebWorker`). In Node, `isolation` chooses where a pool's workers run (unless `spawn` is given): `'thread'`, `'process'`, or `'auto'` (the default), as the backend's module asks through an optional export `workerIsolation(options)` returning `'process'` or `'thread'` (tess-kerne's says `'process'` where it will run natively), else threads; the pool's `isolation` says which after `init`. `spawnProcessWorker` starts each worker as a child process (`child_process.fork`, the same messages, typed arrays copied across rather than transferred): a crash in a native backend (a segfault, an abort) then ends the child, failing its request as `'workerLost'` while the pool replaces it, where on a worker thread it would end the caller; a request past `timeoutMs` kills the child with SIGKILL. A helper thread in each child reports the process's CPU time on a pipe, answering while the child's main thread is inside a native call, so `cpuTimeoutMs` and its poll apply to children as to worker threads. `KernePoolBase` is the same pool with the spawn required (`new KernePoolBase(spawn, opts)`), from both entries: a bundled application that always gives its own spawn takes it, so its bundle doesn't also carry the default's worker entry (a chunk the bundler emits for `spawnWebWorker`'s `new URL(...)`, even when it's never started); everything else takes `KernePool`.

Any backend in a pool of workers: `worker_threads` in Node, module Web Workers in browsers (the package's export conditions choose). Each worker loads the backend from `backend.module` (a URL or resolvable specifier) and `backend.export` (the class name), with `backend.options` passed to its `init`; the pool's `builds` (`{ geom?, oracle? }`, each `'native'` or `'wasm'`) are the builds each worker loads cad-geom's and cad-oracle's modules as first, so healing, the mesh judge and the area oracle there, which load them plainly, run as asked (cad-geom's and cad-oracle's plain `init()` answers the thread's first module), and a worker whose module loads as another build (its binding not built, or failing to load) is refused, the pool's `init` rejected with a `PoolError` `buildRefused`. A request that takes longer than `timeoutMs` terminates its worker and fails with a `TessellationError` (code `'timeout'`, `timeoutMs` the limit, `lastProgress` the backend's last report); the part fails alone, and a fresh worker takes its place. A backend that reports progress (`tessellate(req, onProgress)`, a `TessellationProgress`: a message and, where it can say, the face it's on and how many of the round's faces are done; tess-kerne does, throttled to one report per 100 ms) has its last report passed to the caller's `onProgress` and named in the timeout's message (`... timed out after 120000 ms (last: face #812 (row 40), split round 2, 3 of 9 faces done)`) and its `lastProgress`. `cpuTimeoutMs` limits a request by its worker thread's CPU time instead (code `'cpuTimeout'`; none in browsers), so a loaded host doesn't change which parts time out: it's checked at each progress report (the worker's `process.threadCpuUsage`) and every `cpuPollMs` (default 1 s) from outside the worker (Node's `Worker#cpuUsage`), so a long step that reports nothing is stopped too, by at most about a poll past the limit; `timeoutMs` stays the backstop for a worker that waits rather than computes, and for browsers (set it to a multiple). The pool's `timesOf(result)` gives a result's wall time from its start in a worker and its CPU time. Workers are also replaced after a backend trap, after `maxPartsPerWorker` parts, or when the backend's memory grows beyond `maxMemoryBytes` (WebAssembly memory never shrinks). Defaults: cores - 1 workers, 120 s timeout, recycling above 256 MiB, no limit on parts. The same workers run jobs: `run(job, input, { onProgress, timeoutMs })` calls the function `job.export` of `job.module` on `input` (structured-clonable) in a worker, queued with the tessellation requests, resolving to its output (its typed arrays' buffers transferred); progress is the job's messages, each with its data where the job gives some (`onProgress(message, data)`: a job's function is called with `progress(message, data?)`, `data` structured-clonable, what a consumer reads); no timeout unless given (`timeoutMs` on wall time, `cpuTimeoutMs` on the worker thread's CPU time, checked at each progress message the job sends and every `cpuPollMs`, so only on hosts that give thread CPU time); a job that throws rejects with its message and its worker is replaced. A `MeshJudgeError` or `AreaOracleError` thrown in a worker, by a job or a backend's request, rejects as itself (a thread's wiring, which `FallbackTessellator` and `tessellateScene` stop on rather than failing the part), and cad-scene's `poolTidier` passes it on as itself. What isn't the part's failure rejects with a `PoolError` (cad-scene's, re-exported here), its `code` saying why: `'jobFailed'` (a job threw, or a backend threw other than a `TessellationError` or a trap; `thrownCode` the code of what it threw, where it had one, as the error itself can't cross the thread), `'timeout'` and `'cpuTimeout'` (a job's limits; `job`, `timeoutMs`, `lastProgress` its last message), `'workerLost'` (a worker failed, exited or couldn't load the backend; `signal` the signal that ended a child process, such as a native crash's `'SIGSEGV'`, or `exitCode` the code a worker exited with; not the part's failure, so never cached, though tessellateScene's fallback takes the part), `'disposed'` (the pool disposed under it, or asked after); a part's failure is a `TessellationError` with code `'trap'`, `'timeout'` or `'cpuTimeout'`. `poolErrorIs(e, ...codes)` tests either. Callers decide by code, never by message: cad-heal's `healScene` and cad-scene's `tessellateScene` stop on `'disposed'` rather than failing the part, and say a time limit as one. A request's `meter` (cad-scene's `WorkMeter`) and a job's `meter` option are told the time from a worker taking it to its end (kept here, never sent to the worker): tessellateScene's and healScene's time per part. A pool made without `backend` only runs jobs (its `info` is `NO_BACKEND`). cad-heal's `healJob` heals a part this way (step-import's `heal`). Each worker loads cad-oracle as its thread's area oracle and mesh judge (cad-scene's `setAreaOracle` and `setMeshJudge`), and cad-geom's module (`crit-area`'s bulge searches with it), on its first request asking for measures or records, or its first job; `oracleHere()` does the same on the calling thread, which any thread that records or tidies results itself needs (`tessellateScene` or `FallbackTessellator` without a pool's tidier, cad-scene's `poolTidier`; a backend run on the thread): with faces to judge and no judge set, cad-scene throws `MeshJudgeError` (`noMeshJudge`), and without cad-geom loaded cad-geom's `GeometryError` (`notReady`). It resolves to undefined, or where cad-oracle fails to load to the error's words, the judge then `NO_MESH_JUDGE` (those faces `CHECK.unmeasured`) and cad-scene's own area oracle kept; a worker says so in each result (`pool.oracleFailed`).

The examples use `assembly.stp`, a STEP assembly; the numbers in their comments are from `as1-oc-214-mat.stp` (kerne's test corpus: [gkv311's OCCT dataset](https://github.com/gkv311/opencascade-dataset)).

```ts
import fs from 'node:fs';
import { tessellateScene } from '@ncotb/cad-scene';
import { importStep } from '@ncotb/step-import';
import { KernePool, oracleHere, PooledTessellator } from '@ncotb/kerne-workers';

const { scene } = await importStep(fs.readFileSync('assembly.stp'));
await oracleHere();                  // the mesh judge and cad-geom here too: tessellateScene tidies here, without a tidier
const tess = new PooledTessellator(new KernePool({
  backend: { module: import.meta.resolve('@ncotb/kerne-occt'), export: 'OcctTessellator' },
  workers: 4, timeoutMs: 30_000, maxMemoryBytes: 512 * 2 ** 20,
}));
await tess.init();                   // starts the workers, each loading the backend
const { meshes } = await tessellateScene(scene, tess,
  { linearDeflection: 0.1, angularDeflection: 0.5, concurrency: 4 });   // as many in flight as there are workers
tess.dispose();                      // terminates the pool's workers
```

In a browser, the backend's module is fetched by each worker, and the pool's results' buffers are transferred, not copied. A bundled application (the viewer, with Vite) can't have its workers import a backend by a URL known only at run time: it gives the pool its own worker entry instead, which imports the backends statically and passes them to `serveWebWorker` (from `kerne-workers/web-worker`), and builds `KernePoolBase` (from `kerne-workers/browser`) with `() => webWorkerHandle(new Worker(new URL('./tess-worker.ts', import.meta.url), { type: 'module' }))` as its spawn; `backend.module` then names one of the modules it passed (see kerne-gui's [`src/tess-worker.ts`](https://github.com/ncotb/kerne/blob/main/packages/kerne-gui/src/tess-worker.ts)).

### The API

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_kerne-workers.html)** has every exported name with its signature and description, generated from the sources.

The package has four entry points: [`@ncotb/kerne-workers`](https://ncotb.github.io/kerne/api/modules/_ncotb_kerne-workers.html), the pool in Node (worker threads or child processes; in a browser this name resolves to the browser entry), [`@ncotb/kerne-workers/browser`](https://ncotb.github.io/kerne/api/modules/_ncotb_kerne-workers_browser.html), the pool on module Web Workers, [`@ncotb/kerne-workers/web-worker`](https://ncotb.github.io/kerne/api/modules/_ncotb_kerne-workers_web-worker.html), for a bundled application's own worker entry, and [`@ncotb/kerne-workers/triage-job`](https://ncotb.github.io/kerne/api/modules/_ncotb_kerne-workers_triage-job.html), the triage job a worker imports (below).

**Where to start:** a [`KernePool`](https://ncotb.github.io/kerne/api/classes/_ncotb_kerne-workers.KernePool.html) given a `backend` (its module and export) wrapped in a [`PooledTessellator`](https://ncotb.github.io/kerne/api/classes/_ncotb_kerne-workers.PooledTessellator.html) is the backend cad-scene's `tessellateScene`, its fallback and `@ncotb/tess-cache` take; [`oracleHere`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-workers.oracleHere.html) sets the mesh judge on the calling thread where results are recorded or tidied there.

What the package exports, by kind:

- **The pool:** [`KernePool`](https://ncotb.github.io/kerne/api/classes/_ncotb_kerne-workers.KernePool.html) (the browser's [`KernePool`](https://ncotb.github.io/kerne/api/classes/_ncotb_kerne-workers_browser.KernePool.html)), [`KernePoolBase`](https://ncotb.github.io/kerne/api/classes/_ncotb_kerne-workers.KernePoolBase.html) with the spawn required, their options ([`KernePoolOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_kerne-workers.KernePoolOptions.html), [`NodePoolOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_kerne-workers.NodePoolOptions.html)) and defaults ([`DEFAULT_TIMEOUT_MS`](https://ncotb.github.io/kerne/api/variables/_ncotb_kerne-workers.DEFAULT_TIMEOUT_MS.html)); the backend and jobs it runs, named by module and export ([`BackendSpec`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_kerne-workers.BackendSpec.html), [`JobSpec`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_kerne-workers.JobSpec.html)) ([Limits](#limits)).
- **The tessellator over a pool:** [`PooledTessellator`](https://ncotb.github.io/kerne/api/classes/_ncotb_kerne-workers.PooledTessellator.html).
- **Workers:** the handle a pool drives ([`KerneWorker`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_kerne-workers.KerneWorker.html)), the spawns ([`spawnNodeWorker`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-workers.spawnNodeWorker.html), [`spawnProcessWorker`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-workers.spawnProcessWorker.html), [`spawnWebWorker`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-workers_browser.spawnWebWorker.html)) and where Node's run ([`isolationOf`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-workers.isolationOf.html)); a bundled application's own worker entry ([`serveWebWorker`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-workers_web-worker.serveWebWorker.html), [`webWorkerHandle`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-workers_browser.webWorkerHandle.html)).
- **Triage in the workers:** [`poolTriage`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-workers.poolTriage.html), the `triage` tessellateScene and FallbackTessellator take, running [`triageJob`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-workers_triage-job.triageJob.html) (cad-scene's `triagePart`, tess-kerne counting crit-triangles' expected triangles where the backend reported none) in a pool's workers under its limits, given the module's specifier (`import.meta.resolve('@ncotb/kerne-workers/triage-job')` in Node; a bundled worker entry passes the module in `modules` by a key of its own); its input copied to the worker, not transferred, as the caller keeps the records; the runner it takes ([`TriageRunner`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_kerne-workers.TriageRunner.html)) and the job's name ([`TRIAGE_JOB_EXPORT`](https://ncotb.github.io/kerne/api/variables/_ncotb_kerne-workers.TRIAGE_JOB_EXPORT.html)).
- **The mesh judge:** [`oracleHere`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-workers.oracleHere.html), cad-oracle as the calling thread's area oracle and mesh judge. A backend run on the calling thread, without a pool, has its records measured there by cad-scene's `tessellateScene` or `FallbackTessellator` as a worker measures them (the part's size by cad-geom's partSize, which crit-longest-edge needs: without it the analysis target's longest edge goes unverified), so a part is judged alike with and without a pool (kerne-cli convert's `--workers 0`). A worker also names each `cad-brep` request's model and analysis on its result (`sourceBrepHash`, cad-scene's hash, done there since it grows with the part), which `tessellateScene` puts on the mesh; without a pool it hashes them on its own thread.
- **Errors:** cad-scene's, re-exported, told apart by class and code ([`PoolError`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-scene.PoolError.html), [`TessellationError`](https://ncotb.github.io/kerne/api/classes/_ncotb_cad-scene.TessellationError.html), [`poolErrorIs`](https://ncotb.github.io/kerne/api/functions/_ncotb_cad-scene.poolErrorIs.html)).

## Limits

- **Timeouts:** 120 s by default (`DEFAULT_TIMEOUT_MS`, exported here, which `kerne-cli convert` and the viewer use too). The slowest parts in kerne's test corpus take about a minute with OCCT at the medium profile, so slower machines or finer settings may time them out; `cpuTimeoutMs` makes the limit independent of the host's load where there's thread CPU time (Node).
- **Workers:** cores - 1 by default; each backend's module single-threaded, one per worker, the pool giving the parallelism.
- **Memory:** a worker is replaced when its backend's memory passes `maxMemoryBytes` (default 256 MiB; a restart costs about 250 ms), as WebAssembly memory never shrinks.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages. Notes for working on this package (threads inside a module and SharedArrayBuffer, decided for when they come): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/kerne-workers/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/kerne-workers.
