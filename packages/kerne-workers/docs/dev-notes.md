# kerne-workers: developer notes

For work on `kerne-workers`. What it does is in its [`README.md`](../README.md).

## Node workers' flags

Workers inherit the process's flags (`new Worker(entry)`), except under `--input-type` (`node -e`), which makes a file entry fail: there the flags are passed explicitly, without the process's entry (`--input-type` and the code `-e`, `--eval`, `-p` or `--print` gives: `withoutEntry`). Node refuses process-wide flags in a worker's `execArgv` (`--max-old-space-size`, `--stack-size`, `--expose-gc`, ...) with `ERR_WORKER_INVALID_EXEC_ARGV`, naming them only in its message; so where it refuses, each flag is tried alone on an empty worker and kept unless that throws the code (`workerFlags`), once per process (under a millisecond for a few flags), and every later worker starts with the flags found (`workerArgvUsed`).

## Native workers' memory

A native backend frees what a call allocated when it ends, but the process's allocator keeps the pages: a worker process's resident memory rises to what its largest part so far needed and stays there, as WebAssembly's linear memory does. Each native backend's `memoryBytes()` is therefore its process's resident memory in a worker process (cad-scene's `workerProcessRss`, by the mark `worker.process.ts` sets), and the pool replaces a worker process past `maxProcessMemoryBytes` (`PROCESS_MEMORY_LIMIT`, 1 GiB). Elsewhere (a thread, the caller's process) the process isn't the backend's, and it reports 0.

Measured on an M5 Max (2026-12-24), every backend native, one worker process each, recycling off, the parts healed at import, medium profile: the 4 largest parts of each of the 12 heaviest corpus and demo files (48 parts), twice over. GiB:

| Backend | Fresh worker | After pass 1 | After pass 2 | Highest | Largest rise in one part (over the worker's memory at its start) |
|---|---|---|---|---|---|
| tess-kerne | 0.09 | 1.28 | 1.29 | 1.39 | 0.51 (`race-car.stpZ` #172440) |
| OCCT | 0.10 | 0.88 | 0.87 | 1.07 | 0.50 (`bug29979_firetherm_12.step` #206858) |
| SMLib | 0.10 | 5.49 | 5.50 | 6.54 | 3.73 (`race-car.stpZ` #172440) |

- **No leak:** the same parts a second time leave each worker where the first left it; over the 1251 parts of `race-car.stpZ`, SMLib's worker rose at its large parts (by 1.17 and 2.68 GiB) and stayed near there through the small ones between. In one process, 86 smaller parts four times over, each backend's memory after a pass was level or lower than the pass before.
- **Why it matters:** with recycling by WebAssembly's memory only, a native worker never recycles, and a corpus run with 4 children x 3 backends reached 37 GiB, its SMLib workers 3-6 GiB each.
- **The limit:** 1 GiB is well above a fresh worker and the common parts, so a worker is replaced only after a large part; it is checked after each part, so a worker can reach the limit plus its backend's largest rise during one (the table's last column: what a memory budget adds per worker).
- **A larger rise in a full run:** in a healed coverage run (2026-12-25, `HEAL=1 WORKERS=1 CHILDREN=2`, SMLib raw: no expected counts, so no memory budget), one SMLib worker rose from 5.15 to 10.95 GiB in 20 s on one part, about 5.8 GiB. The runner's figure for SMLib (`NATIVE_PART_RISE`, corpus_checks/runner.ts) is 5 GiB over the 1 GiB limit, 6 GiB a worker: a recycled worker, starting near a fresh one's 0.1 GiB, stays within it through that rise. The worker had held 2-5 GiB through many parts before it without being replaced, which the limit should have prevented; until that is explained, the figure counts the rise from a recycled worker, not that worker's peak.

## A huge part's time limit

Manufacturing and analysis mesh a huge part at the deflection asked (bug28366_fuselage #368: 63 m, 9.9 M triangles at medium, 322 s), so its time limit is raised by the work it's expected to take: cad-scene counts its faces' expected triangles before posting it (`PooledTessellator.countExpected`, `poolCounter`, the counting under the pool's own limits, asked by default wherever the tessellator has it) and puts the least limit on the request (`timeLimit`, `MS_PER_EXPECTED_TRIANGLE` ms a triangle). Where it's raised:

- **In PooledTessellator, per backend:** each backend's pool has its own limits, so the floor is a time, not a limit: a pool raises its CPU limit to it (its wall limit where it has no CPU limit) and its other limit by the same factor, so a wall backstop keeps its multiple (`raisedLimits`). A primary and a fallback of any kind each raise their own; a backend outside a pool has no limit to raise. The counting is tess-kerne's whatever the backend, so the limit tracks the part, not the backend.
- **Not sent, not cached:** `KernePoolBase.tessellate` drops `timeLimit` from what it sends, and tess-cache's key leaves it out: a limit doesn't change a mesh.
- **Bounded by memory:** the part's memory budget bounds its triangles (tess-kerne's point caps), so a raised limit is bounded too; the count clips each face at the target's ceiling.
- **The count's module in every worker:** the count is tess-kerne's job, so a pool of any backend loads tess-kerne's module in its workers the first time it counts (as its triage job does); a bundled worker entry serves it by the key `@ncotb/tess-kerne` (the viewer's tess-worker.ts does).
- **Counted first, on the host:** the alternative, tess-kerne reporting the count from its worker once its criteria had counted, saves the second pass but serves only a backend that reports it; counting first works for any combination of backends.

## Threads and SharedArrayBuffer (not used)

The backends are single-threaded modules, one per worker, the pool giving the parallelism. Threads inside a module (Emscripten pthreads) and `SharedArrayBuffer` need a cross-origin isolated page (COOP `same-origin` and COEP `require-corp` or `credentialless`). GitHub Pages can't set headers, but a service worker can add them to every response it answers (https://github.com/gzuidhof/coi-serviceworker; the page reloads once when the worker first controls it), and the viewer already has one, so it's tractable when a backend needs it.

- **One worker, ours:** a scope has one controlling service worker, so the headers go into ours (Workbox's, from `vite-plugin-pwa`), coi-serviceworker's rewrite taken into it rather than its script added; precached responses need them too.
- **Isolation before anything runs (decided, for when threads come):** threaded modules only, no single-threaded build beside each. In the viewer a small script in `index.html` runs before any module loads: it registers the worker, waits for it to control the page and reloads once, and lets the app start only when `crossOriginIsolated` is true. A hard reload (which bypasses the worker) needs one plain `location.reload()`. A counter in `sessionStorage` stops after one or two tries, since where the worker can never control the page that would loop (no service worker: some private-browsing modes, blocked site data; an iframe in a page that isn't isolated; a server without the worker's scope, or plain http); there the viewer says why it can't run rather than falling back. A host that sends the headers itself (Netlify's or Cloudflare Pages' `_headers`, a proxy; not GitHub Pages, and not a `<meta>` tag, which browsers ignore for COOP and COEP) makes the reloads unneeded.
- **The packages in other apps' pages:** cross-origin isolation documented as a requirement of the threaded modules (the host page's choice); single-threaded builds published only if someone needs them. Node needs nothing.
- **COEP blocks other origins' subresources** fetched without CORS unless they send CORP (`credentialless` relaxes it where supported, Safari unchecked). `fetch` is CORS, so Load Demo or URL... and `?model=` are unaffected.
- **What it would buy:** with the pool, mostly not throughput: one large part's latency where the mesher itself is parallel, one module's memory instead of one per worker (phones), meshes shared between workers without copying. Against: larger, slower-starting threaded builds, pthreads' rough edges, an extra reload on a first visit and after a hard reload, and no viewer where isolation is impossible.
- **First step when needed:** the headers and the start script in our worker and page on a branch, deployed to Pages; `crossOriginIsolated` checked on desktop Chrome, Firefox and Safari, iOS and Android, after a first visit and after a hard reload, and the guard's message in a private window, before any threaded build.
