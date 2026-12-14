# Native backends for Node

A work plan (after 0.5.0), from `docs/backlog.md`'s "Native backends for Node". The direction is in the backlog; the decisions marked below are the user's.

<!--typst-begin-exclude-->
Contents:

* [The goal](#the-goal)
* [Why](#why)
* [What we have](#what-we-have)
* [Steps](#steps)
* [Decisions for the user](#decisions-for-the-user)
* [Not in this plan](#not-in-this-plan)
<!--typst-end-exclude-->

## The goal

The CLI (`kerne-cli`, `stepconv`) and other Node consumers run our native modules (tess-kerne, cad-geom, cad-oracle, and in turn SMLib and OCCT) as native code through Node-API, instead of their WebAssembly builds. Browsers keep the WebAssembly modules unchanged, and Node falls back to them wherever no native build is installed for the platform. Nothing changes for callers: the same `Tessellator` interface, the same results, chosen by the package's export conditions and what's installed.

## Why

- **Memory:** WebAssembly's 32-bit address space limits a module to 4 GB. tess-kerne keeps about 160-190 bytes per triangle, so a part past roughly 15-20M triangles fits only natively, and real models reach tens of millions of triangles in one part (CLAUDE.md, "Scale").
- **Speed:** native code with the compiler's full optimizations, without WebAssembly's bounds checks. How much faster is a measurement (step 1), not an assumption.
- **Headroom for later kernels:** booleans and other B-rep operations will be heavier than tessellation.

## What we have

- **C APIs:** each module already has one, the functions its WebAssembly glue calls: tess-kerne's `tc_*`, `cad_geom_api.cpp`, cad-oracle's, and the wrappers `occt_tess.cpp` and `smlib_tess.cpp`. A Node-API binding is a thin layer over them.
- **Native compiles:** cad-geom, cad-oracle and tess-kerne already build natively for their C++ tests (`build.sh test`, `T=native`, under ASan and UBSan), and SMLib for probes (`build-smlib.sh` with `T=native`). OCCT builds only for WebAssembly today.
- **The pool:** kerne-workers runs each backend in `worker_threads` (Node) or Web Workers, with a timeout and instance recycling. A WebAssembly trap is caught in the worker, and the part fails while the process lives.
- **The cache key:** it includes the backend's name and version, and the version includes its module's hash (tess-cache's README). Step 2 replaces that hash with the `buildId` (decision 5), which both builds share, so a result from either serves both.
- **Determinism:** native and WebAssembly results may differ in their last bits. The user's rule: speed and a small codebase first, no chasing bit identity across platforms (no vendored libm, no turning off SIMD).

## Steps

Each step with tests, mutation checks where code decides anything, and the gate; timings only on a quiet host with `scripts/host.ts`'s line, A and B back to back.

### 1. Measure before building

- **Speed:** a native harness over tess-kerne's C API (from its existing native test build) against the WebAssembly module, the same parts, at medium and fine: time and peak memory per part on a corpus sample, including the largest parts.
- **Memory headroom:** the largest part each build meshes, and where WebAssembly runs out.
- **Results:** compare the meshes (triangle counts, the records' criteria), to know how far native and WebAssembly differ before anything depends on it.
- **The deliverable:** a record (an appendix here) with the host line, and a go or no-go per module for the user (decision 1).

### 2. A Node-API binding for tess-kerne

tess-kerne first: it's the default primary backend and its native build is the most mature.

- **The binding:** a small C++ file over `tc_*`, built with Node-API (ABI-stable across Node versions, so one binary per platform and architecture, not per Node version).
- **The data path:** the request's buffers (the model, the analysis buffer) are passed without copying where Node-API allows. The result's arrays (positions, normals, indices, faces, edges, records) become typed arrays over native memory handed to JavaScript, with a finalizer freeing it, not copied.
- **The loader:** `@ncotb/tess-kerne` picks native or WebAssembly behind the same `init` (native by default where a binary exists, since step 3: decision 4); an init option forces one, for tests and A/B runs (kerne-cli has a flag for it, and `round.ts` passes it on); no environment variable.
- **`buildId` in `version`:** the package version and a hash of what the module is built from (its sources and the build inputs both builds share, as `scripts/check-dist.ts` records them), the same for the native and the WebAssembly build of the same sources. It replaces today's ", wasm <hash>", so the mesh cache keys on it and a result from either build serves both, the browser's included. The toolchains (the Emscripten pin, the native compiler's) are among its inputs, so a bump of either makes both builds' results again rather than serving results made before it. Moving the key from the module's hash to `buildId` invalidates the existing cache entries once.
- **Which build ran** is provenance in the result (for timing and A/B), never in the cache key: a result served from the cache keeps the provenance of the build that made it.
- **Build script:** `build.sh native` (fresh by the hash of its inputs, as every build script is, and checked by `scripts/check-dist.ts`), for macOS and Linux on arm64 and x64.
- **Tests:** the package's tests run on both builds; a test that the loader falls back to WebAssembly when the native binary is missing or fails to load (with a diagnostic, not silently).

- **As built so far** (branch native-node-backends): src/index.ts calls a build through `KerneCore` (the setters by the module's names, the calls taking a part's bytes, the result's arrays by name, progress), over the module (`wasmCore`) or the binding (`nativeCore`); `native/node/tess_kerne_node.cpp`, its setters generated from tess_kerne_api.cpp by `native/node/setters.ts`, results copied out once; the C API's state `thread_local`, so each worker thread has its own; natively, progress through a hook the binding sets, and a progress function that throws (or a worker being terminated) unwinds the call by an exception no face's catch takes; `runAs` and `native` init options, `ranAs` on each result (kept by the cache), `kerne.nativeUnavailable` on each result where the native build asked for didn't load (missing, failed to load, another API version, not Node); kerne-cli's `--run-as`; `build.sh native` (`dist/tess_kerne-<platform>-<arch>.node`, an artifact in check-dist that npm test doesn't require). Built and tested natively: runas.test (the binding against the module on cad-brep's test models: the same faces, triangles the same but where libm's last bits tip a refinement, spheres' faces by under 1 %) and the conformance check. `buildId` (decision 8): `build.sh`'s `build_id` compiles the first 12 hex digits of the module's inputs hash (`scripts/check-dist.ts --hash tess_kerne.wasm`) into both builds as `tc_build_id()`, the binding's `buildId`; `info.version` is `<version>, <buildId>` for both (a module without it still named `wasm <its hash>`), and the binding's inputs include the Emscripten pin, so a bump rebuilds it. The first build with it misses every cache entry made before. Still to do: `round.ts` passing `--run-as` (each corpus check builds its own pools: with step 8).

### 3. Process isolation in the pool

- **The problem:** a native crash (a segfault, an abort, running out of memory) ends the whole process, where a WebAssembly trap is caught. Native backends can't run in `worker_threads` without risking the CLI.
- **The change:** kerne-workers runs native backends in child processes (`child_process.fork` or similar), with the same interface, timeout, recycling and limits; WebAssembly backends stay in worker threads.
- **Limits:**
  - **Time:** the pool's time limit applies as today.
  - **Memory:** the part's memory budget only, no limit on the process (decision 9).
  - **CPU:** the child's CPU time, read by a helper thread in it and reported on the pool's poll; the pool kills the child past the limit (decision 10).
- **Errors:** a crash is a `PoolError` `workerLost` with the signal or exit code in its data, not cached; the part fails and the fallback takes it (decision 12).
- **Data:** results cross the process boundary by Node's `serialization: 'advanced'`, typed arrays copied (decision 11).
- **Tests:** a backend that segfaults, aborts and runs out of memory on command; the pool survives each and reports its code.
- **As built so far:** kerne-workers' `spawnProcessWorker`, a pool's workers as forked children (`serialization: 'advanced'`), killed with SIGKILL at the time limit; tested with the fake backend aborting, segfaulting (a signal to itself), exiting, trapping, hanging, and hanging with SIGTERM handled (`test/process-pool.test.ts`; plants: the flags fork passes by default, the IPC channel left holding the process, an exit unreported, JSON serialization and SIGTERM caught; `failed` left unset at terminate equivalent, as the pool drops a dead slot's errors). Its CPU time read from a helper thread in the child (decision 10: `cpuReader`, tested with a child spinning without progress and with split reports). A crash's signal or exit code in `workerLost`'s data and the part's diagnostics (decision 12: `PoolError`'s `signal` and `exitCode`, cad-scene's `Thrown`), tested through the fallback. Real native faults through the binding's test-only `testOnlyFault`, called by kerne-workers' `test/native-fault-backend.ts` (a segfault and an abort fail with their signals; a spin in native code stopped at the wall-time and CPU limits, its process gone, which shows SIGKILL stops a child inside native code). The pool choosing children for a native backend: the Node pool's `isolation` ('thread', 'process', 'auto' the default), 'auto' asking the backend module's optional `workerIsolation(options)` (tess-kerne's: 'process' where it tries the binding, by default or with `runAs: 'native'`, and the binding's file is present; plants: the choice ignored by spawn, the answer ignored, 'auto' not asked, an explicit choice ignored, a caller's spawn taken as a choice, the file unchecked, native by default, all caught). Step 3 passed its gate (3240 tests, 0 failed, 0 skipped, 2 todo). Then decision 4's flip, a commit of its own: native by default where the binding's file is there in Node and no `wasm` or `glue` is given; where the file is absent, or outside Node, the WebAssembly module and nothing said; a binding there that fails to load, or is of another API version, warned on each result (`kerne.nativeUnavailable`); `runAs: 'wasm'` forces the module, kerne-cli's `--run-as wasm` too (tess-kerne's `test/runas.test.ts`: the absent binding by a copy of the package's sources beside a dist without one).

### 4. cad-geom and cad-oracle

- **The same binding pattern,** for their C APIs. They're called synchronously from TypeScript today (cad-oracle's judging, cad-geom's face API), so a native build loads synchronously too, in the process or worker that calls them.
- **Risk:** a crash in either takes down its caller. Where they run in the pool's workers (the judge), the isolation of step 3 covers them. Where they run on the calling thread, the risk is weighed in decision 3.

### 5. SMLib

- **A native build of kerne-smlib's module,** the same wrapper over SMLib. `build-smlib.sh` with `T=native` already builds SMLib natively for probes, and `native/tbb/` (oneTBB's serial stand-in) carries over.
- **Its traps and running out of memory on as1_motor** become crashes natively, so step 3 must be in place first.
- **SMLib's memory use,** freed from 4 GB, may let parts mesh that fail today; or it may need its own budget (docs/plans/2026-12-10-after-0.5.0-plan.md's as1_motor question).

### 6. OCCT

- **A native OCCT build** beside the WebAssembly one (`build-occt.sh` for the native target, the same `occt_patches/`), linked into a native kerne-occt binding.
- **Licensing:** kerne-occt stays LGPL-2.1 with the Open CASCADE exception. A prebuilt native binary must keep LGPL's relinking terms as the WebAssembly module does (its source and patches shipped), checked against `docs/licensing.md` before publishing.
- **Optional for Node,** as OCCT is optional today: last in order.

### 7. Packaging for npm

- **Prebuilt binaries per platform:** macOS arm64 and x64, Linux arm64 and x64 (glibc, and musl to decide). Shipped as optional per-platform packages (for example `@ncotb/tess-kerne-darwin-arm64`), chosen by `os` and `cpu` in `package.json`, or inside the package (decision 2).
- **No build at install:** no compiler on users' machines. Without a matching binary the WebAssembly module is used.
- **Reproducibility:** the toolchain pinned as Emscripten is, so a binary's bytes are the same for the same sources on the same platform, recorded per platform (the modules' READMEs).
- **Staging and checks:** `scripts/npm-stage.ts` and `npm-check.ts` stage and try each platform's package as a dependent would.

### 8. The corpus checks on both

- **Runs:** the corpus checks that mesh run on both builds (an option per check, read by `round.ts`).
- **A comparing check:** native against WebAssembly per part: the same faces meshed, the same criteria passed, triangle counts and areas within stated tolerances. Differences are classified, not counted, as against OCCT.
- **The logs say which build made them.**

## Decisions for the user

One at a time:

1. **After step 1's measurements:** go or no-go per module, and the order. The proposal is tess-kerne, then the pool's isolation, then cad-geom and cad-oracle, then SMLib, then OCCT.
2. **Packaging:** optional per-platform packages, or the binaries inside each package. Linux on musl or glibc only. Windows (untested today) in or out.
3. **cad-geom and cad-oracle on the calling thread:** accept that a native crash there ends the process, or keep those calls on WebAssembly unless they run in the pool.
4. **The default in Node:** decided (the user, 2026-12-13): native by default once step 3's process isolation is in, wherever a prebuilt binary exists for the platform; WebAssembly where none does (matching the viewer's bytes exactly), or when forced (tests, parity runs). Until step 3, native is opt-in. Over WebAssembly by default with native opt-in until step 8's corpus comparison is clean (nothing changes for users until native is shown equivalent, but large parts fail by default meanwhile, CLI users must know the flag, and the default flips a second time later).
5. **Names:** decided (the user, 2026-12-13). `buildId`, the package version and a hash of the sources and build inputs, shared by both builds of the same sources and carried by the version and the cache key, since a cached result must be usable whichever build made it; which build ran is recorded only as provenance in the result. An init option forces the build for tests, with kerne-cli's flag and `round.ts` passing it; no environment variable. Over an `info` field naming the build (`build`, overloaded by build.sh and the builders; `runtime`, read as Node or browser; `module`, read as ES modules or a compiled WebAssembly.Module), which would have keyed the cache apart per build, and over an environment variable (every Node consumer and test switched without code, but the first in library code, a hidden global that changes results).

6. **The native build's memory budget and the cache:** decided (the user, 2026-12-13). Natively, tess-kerne's default memory budget is half the machine's physical memory (WebAssembly's stays its 4 GB less half a GB); a pool of several workers divides the machine's memory by the part memory budget it gives each request (tessellateScene's `memoryBudget`), not by the backend's default. The memory budget is in no cache key, a request's or an init's alike, nor the expected counts a budget is judged by (`expectedTriangles`), and neither a result nor a cache entry records the budget it was made under (`TessellatorInfo.memoryBudget` is gone): a mesh that differs by the budget it was made under should be very rare, so the cache serves the mesh it has whatever the budget, and whether to use it is the client's question, judged by the mesh's own properties (its triangle count, the triage records, the judge's values; where a budget capped faces, the per-face diagnostics and records of it stay, describing the mesh). So a hit may be a mesh capped under another budget, or a large uncapped one made natively. Over (a) one default for both builds (the same mesh from either; but native caps large parts unless the user raises the budget, defeating its first purpose); (b) native's default from the machine, recorded in `info.memoryBudget` and in the key only when above the WebAssembly default (which keys every native entry apart, as native's default is always above it, so nothing shared across builds); (c) the budget out of the key, each entry recording whether the budget capped it, a hit used only if it wasn't capped or was capped at the same budget; and (b') (c) with the meshing's largest count recorded too (`needed`), a hit used where it was capped at the same budget or wasn't capped and the request's budget covers what it needed (exact, at the cost of two fields and a check at lookup).

7. **The native build's `memoryBytes`:** decided (the user, 2026-12-13). 0, with the reason in tess-kerne's README: the pool's recycling by `maxMemoryBytes` is for WebAssembly's linear memory, which never shrinks, while a native call returns its memory to the process's allocator when it ends; checked by the allocator's bytes in use staying flat over thousands of parts on one thread (2026-12-13: 135 of step 1's recorded parts, each under 300 ms natively, replayed 15 times in one process, `replay_native --loop`: after each of the 2,025 parts between 0.03 and 1.78 MB, each round ending lower than the one before, 1.07 MB after the first and 0.55 MB after the last). A leak natively is left to the native tests' sanitizers. Over (B) the process allocator's bytes in use or the process's growth in RSS during the call (process-wide, so every worker sees the others' parts in flight and is recycled for them, freeing none of it; a call per platform) and (C) a count per worker thread of bytes allocated less freed, through a replacement global operator new and delete in the binding (exactly what a worker's calls leave behind, per worker as the guard assumes, at two thread-local adds per allocation; plain malloc escapes it).
8. **`buildId`'s inputs:** the sources and the build inputs both builds share, with the Emscripten pin, not the native compiler's version: a native compiler's bump serves the meshes made before it, as decision 6 serves near-equal meshes (the two builds already differ in libm's last bits). Over the native compiler as an input (the native build's entries keyed apart on every host with another compiler).

The four below are step 3's (process isolation), for the user one at a time. What they share: the pool is written against a worker handle (`KerneWorker`, kerne-workers' `protocol.ts`), so step 3 is a second Node handle on a forked child process (`child_process.fork`, the same messages), chosen where the backend runs natively; WebAssembly stays on worker threads. A child is killed with SIGKILL, which stops it inside native code, where terminating a worker thread waits for the call to return to JavaScript (the child's part shown with a spin in native code, kerne-workers' `test/native-fault-backend.ts`; the worker thread's not checked).

9. **The memory limit natively:** decided (the user, 2026-12-13). tess-kerne's memory budget only (decision 6: the part's budget caps the meshing's counts ahead of the allocation); the pool sets no memory limit on a child, and a backend that allocates past its budget (such as SMLib's out-of-memory on as1_motor) runs until the host's own limit kills it (a crash: decision 12) or the host swaps. Over (b) a watchdog in the child, a helper thread reading the process's resident memory (`process.memoryUsage.rss()`, process-wide) every poll and ending the child past a limit (the part's budget plus a margin), reported as its own code (every platform, no native call, but it can overshoot by what's allocated between two polls, and memory swapped out isn't counted); (c) both, the budget as the limit the meshing keeps to and the watchdog as the backstop for a backend that doesn't; and (d) (c) with `setrlimit(RLIMIT_AS)` where it's enforced (Linux; not macOS): a hard ceiling there, but a call in the binding and an allocation failure inside the backend (a C++ `bad_alloc` the backend may not unwind cleanly) rather than a kill.
10. **The CPU limit natively:** decided (the user, 2026-12-13). The child reports its CPU time: a helper thread in the child (its only task, as no memory watchdog is built: decision 9) reads the process's CPU time (`process.cpuUsage()`, process-wide: the meshing thread's plus the child's own small overhead, its start-up and idle threads, a few milliseconds) and sends it on the pool's poll; the pool decides as for a worker thread, the same `cpuTimeoutMs`, the same `cpuTimeout` code, and kills the child past the limit. A worker thread's CPU time is read from outside (`Worker.cpuUsage`), which a child process has no counterpart for; the helper thread answers while the meshing thread is inside a native call. Over (b) `setrlimit(RLIMIT_CPU)` set in the child before each part, the kernel ending it with SIGXCPU past the limit (exact and no polling, but a call in the binding, per part a new soft limit from the CPU time used so far, and the pool must tell SIGXCPU from a crash), and (c) the pool reading the child's CPU time from outside by platform (`ps`, `/proc/<pid>/stat`: no code in the child, but a process spawned or a file read per poll, and one way per platform).
11. **Bringing the mesh back:** decided (the user, 2026-12-13). Node's `serialization: 'advanced'` on the child's IPC channel: the protocol's messages as they are, typed arrays cloned (a copy on each side), where worker threads transfer a result's buffers without copying. Measured (2026-12-13, light run, `workdir/native/ipc-bench.ts`; host Apple M5 Max, Node 26.13.1, `lowpowermode 0`, load 2.4; best of 7, less making the mesh and an empty round trip), a mesh of T triangles (positions for T/2 vertices, indices, a face per triangle: 21 MB at a million): at 10^5 triangles 0.0 ms transferred between threads, 0.1 cloned, 0.5 forked with `serialization: 'advanced'`, 0.4 as raw bytes over a pipe; at 10^6 -0.8 (noise), 0.7, 4.5 and 3.0. Over (b) raw bytes over a pipe beside the IPC channel: a third less, but a framing of our own for every array in a result (meshes, edges, records), against one message each way. The cost at 10^7 triangles (about 210 MB a part) is to be measured in tomorrow's slot for the record, with the meshing time of parts of each size from step 1's replay to set it against.
12. **A crash's code:** decided (the user, 2026-12-13). A child that dies on a signal (a segfault, an abort, the host's memory limit) or exits on its own fails its request with the existing `PoolError` code `workerLost`, the signal or the exit code in its data (`signal`, `exitCode`, carried into the part's `tessellation.failed`); the part fails and the fallback takes it, as for any request that throws, and it isn't cached (a crash may be the host's, such as memory taken by others; tess-cache keeps only traps). A child ended at its CPU limit (decision 10) or wall-time limit is a timeout, as on a worker thread. Over (a) a new `PoolErrorCode`, `crashed`, with the signal or the exit code in its fields, so a consumer tells a native crash from a lost worker (a thread that failed to start, a module that didn't load) by code.

## Not in this plan

- Browsers: they keep WebAssembly. WebAssembly's Memory64 (beyond 4 GB in browsers) is a separate question.
- Bit identity between native and WebAssembly results, or across platforms (the user's rule).
- New kernels or operations: this plan only changes how existing modules run in Node.

## Appendix: step 1's record, tess-kerne at medium (2026-12-13)

`host: Apple M5 Max, 18 cores (6 performance, 12 efficiency), 18 threads, 64 GiB; Darwin 27.2.0 arm64; Node 26.13.1; lowpowermode 0, on AC; load 6.3; speed 5610 on 1 thread, 68610 on 18`

- **What ran:** 30 files of `test_corpus/third_party.txt` spread over its sizes (every twentieth by size, and the four largest, to 59 MB), their 252 parts recorded meshing at medium through tess-kerne's C API (`workdir/native/record.ts`: every setter and the part's bytes), 200 of them replayed (the largest quarter by triangles, the rest spread evenly) by the same API compiled natively (Apple clang 21, `-O3 -flto`) and as the WebAssembly module, each the best of 3, one at a time, alternating which went first. The WebAssembly replay gave every recorded run's bytes. Native code built from commit `9d783025` (native-node-backends).
- **Speed:** native 287 s against WebAssembly's 355 s in all (x1.24); per part the median x1.50 (tenth percentile x1.19, ninetieth x2.10, from x0.97 to x4.85), the gain falling as parts grow: parts under 10 ms in WebAssembly x1.96, 10-100 ms x1.60, 100 ms-1 s x1.35, over 1 s (51 parts) x1.23.
- **Memory:** peak RSS at most 1046 MB natively and 1047 MB as WebAssembly (the same largest part); small parts' peaks are the Node process's against a bare native process (median ratio 18).
- **Results:** 24 parts the same bytes, 3 the same triangles (positions within 0 float steps: other bytes, the normals), 173 different, none failing on one build only. In all 5,244,240 triangles natively against 5,245,684 (-0.03 %); per part the median difference 0.03 % (ninetieth percentile 0.5 %), 65 of the 173 with every face's triangle count the same (other connectivity). The outliers: a bicycle part (`Median_cx-fs01_bicycle.stp`, replay 205) 10,460 triangles natively against 14,764, one face 3,508 against 7,810, the part's refinement ending after 3 rounds natively and 6 as WebAssembly; `wgehaeuse_surface.stp`'s replay 83 7 % more natively (9 rounds against 10, one face 4,670 against 2,174). Every face of both passed its criteria in both builds (deviation and normal, as reported): the refinement's path depends on decisions a last bit can tip, and once tipped it may converge to another valid mesh of quite another size, either way. The reported criteria agreed on every part but one (the largest relative difference 0.29, on `wgehaeuse_surface.stp`'s replay 86).
- **Not measured yet:** the fine profile, and the memory headroom (the largest part each build meshes, where WebAssembly runs out); `workdir/native/` holds the harness and this run (`runs/`).
