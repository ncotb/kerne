# kerne-workers: developer notes

For work on `kerne-workers`. What it does is in its [`README.md`](../README.md).

## Node workers' flags

Workers inherit the process's flags (`new Worker(entry)`), except under `--input-type` (`node -e`), which makes a file entry fail: there the flags are passed explicitly, without the process's entry (`--input-type` and the code `-e`, `--eval`, `-p` or `--print` gives: `withoutEntry`). Node refuses process-wide flags in a worker's `execArgv` (`--max-old-space-size`, `--stack-size`, `--expose-gc`, ...) with `ERR_WORKER_INVALID_EXEC_ARGV`, naming them only in its message; so where it refuses, each flag is tried alone on an empty worker and kept unless that throws the code (`workerFlags`), once per process (under a millisecond for a few flags), and every later worker starts with the flags found (`workerArgvUsed`).

## A huge part's time limit

Manufacturing and analysis mesh a huge part at the deflection asked (bug28366_fuselage #368: 63 m, 9.9 M triangles at medium, 322 s), so its time limit is raised by the work it's expected to take: cad-scene counts its faces' expected triangles before posting it (`poolCounter`, the counting under the pool's own limits) and puts the least limit on the request (`timeLimit`, `MS_PER_EXPECTED_TRIANGLE` ms a triangle). Where it's raised:

- **In PooledTessellator, per backend:** each backend's pool has its own limits, so the floor is a time, not a limit: a pool raises its CPU limit to it (its wall limit where it has no CPU limit) and its other limit by the same factor, so a wall backstop keeps its multiple (`raisedLimits`). A primary and a fallback of any kind each raise their own; a backend outside a pool has no limit to raise. The counting is tess-kerne's whatever the backend, so the limit tracks the part, not the backend.
- **Not sent, not cached:** `KernePoolBase.tessellate` drops `timeLimit` from what it sends, and tess-cache's key leaves it out: a limit doesn't change a mesh.
- **Bounded by memory:** the part's memory budget bounds its triangles (tess-kerne's point caps), so a raised limit is bounded too; the count clips each face at the target's ceiling.
- **Counted first, on the host:** the alternative, tess-kerne reporting the count from its worker once its criteria had counted, saves the second pass but serves only a backend that reports it; counting first works for any combination of backends.

## Threads and SharedArrayBuffer (not used)

The backends are single-threaded modules, one per worker, the pool giving the parallelism. Threads inside a module (Emscripten pthreads) and `SharedArrayBuffer` need a cross-origin isolated page (COOP `same-origin` and COEP `require-corp` or `credentialless`). GitHub Pages can't set headers, but a service worker can add them to every response it answers (https://github.com/gzuidhof/coi-serviceworker; the page reloads once when the worker first controls it), and the viewer already has one, so it's tractable when a backend needs it.

- **One worker, ours:** a scope has one controlling service worker, so the headers go into ours (Workbox's, from `vite-plugin-pwa`), coi-serviceworker's rewrite taken into it rather than its script added; precached responses need them too.
- **Isolation before anything runs (decided, for when threads come):** threaded modules only, no single-threaded build beside each. In the viewer a small script in `index.html` runs before any module loads: it registers the worker, waits for it to control the page and reloads once, and lets the app start only when `crossOriginIsolated` is true. A hard reload (which bypasses the worker) needs one plain `location.reload()`. A counter in `sessionStorage` stops after one or two tries, since where the worker can never control the page that would loop (no service worker: some private-browsing modes, blocked site data; an iframe in a page that isn't isolated; a server without the worker's scope, or plain http); there the viewer says why it can't run rather than falling back. A host that sends the headers itself (Netlify's or Cloudflare Pages' `_headers`, a proxy; not GitHub Pages, and not a `<meta>` tag, which browsers ignore for COOP and COEP) makes the reloads unneeded.
- **The packages in other apps' pages:** cross-origin isolation documented as a requirement of the threaded modules (the host page's choice); single-threaded builds published only if someone needs them. Node needs nothing.
- **COEP blocks other origins' subresources** fetched without CORS unless they send CORP (`credentialless` relaxes it where supported, Safari unchecked). `fetch` is CORS, so Load Demo or URL... and `?model=` are unaffected.
- **What it would buy:** with the pool, mostly not throughput: one large part's latency where the mesher itself is parallel, one module's memory instead of one per worker (phones), meshes shared between workers without copying. Against: larger, slower-starting threaded builds, pthreads' rough edges, an extra reload on a first visit and after a hard reload, and no viewer where isolation is impossible.
- **First step when needed:** the headers and the start script in our worker and page on a branch, deployed to Pages; `crossOriginIsolated` checked on desktop Chrome, Firefox and Safari, iOS and Android, after a first visit and after a hard reload, and the guard's message in a private window, before any threaded build.
