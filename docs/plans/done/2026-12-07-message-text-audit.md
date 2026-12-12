# Logic that depends on message text: audit (2026-12-07)

Where our code, checks and tests decide something from the wording of an error, diagnostic, status or log line, or parse a composed descriptive string back. Rewording or translating such a message silently changes behaviour. Read-only audit of `packages/*/src`, `packages/*/native`, `corpus_checks/`, `scripts/` and every test; findings verified by reading the code (the starred ones re-checked by hand).

What exists: three diagnostic types, all prose plus location: cad-scene's `Diagnostic {severity, message, source?}` (`scene.ts:31`), step-parser's `{severity, message, offset?, id?}` (`model.ts:80`), cad-brep's `BrepDiagnostic {severity, message}` (`validate.ts:13`). No `code` anywhere. Structured data that exists and could be used: `TessellationError.timeoutMs`, `TessellationResult.meshedBy` (not always set), `result.defects` (`{entityId, pastLimits, what}`), `Lod.withheld`, tess-kerne's native diag JSON (`failed`, `failedStatus`, `failedCause`, `inserted`, `rounds`, `unsplit`, `kept`, `projections`, `sampled`, `refused`, `splitsDropped`, today flattened into message text by `tess-kerne/src/index.ts`), the analysis buffer's `healing.strayPoles`, the wrappers' native `rc` codes.

<!--typst-begin-exclude-->
Contents:

* [Broken or blind today](#broken-or-blind-today)
* [Production code (packages)](#production-code-packages)
* [Corpus checks and scripts](#corpus-checks-and-scripts)
* [Tests](#tests)
* [Replacements (producer-side data)](#replacements-producer-side-data)
* [Who does what, and when](#who-does-what-and-when)
<!--typst-end-exclude-->

## Broken or blind today

1. * `corpus_checks/stepconv_corpus.ts:73`: the summary regex wants `healing X s, tessellation Y s`; stepconv (`kerne-cli/src/stepconv.ts:752`) now writes `healing and tessellation Y s`, so every healed (default) run reads "no summary". `:301` `times()` would also differ on the new `by part:` line.
2. * `corpus_checks/stepconv_corpus.ts:268`: `/faces? withheld, in error \(...\)/` targets a message reworded since (`cad-scene/src/tessellate.ts:362`: `N faces withheld as errors under the X target's limits (...)`, criteria of several words): the criteria tally is silently empty.
3. * `tess-kerne/src/causes.ts:13` `failedCauses` splits the causes on `'; '`, but the C++ cause `its meshing stopped by an exception (%s; its cap %.0f triangles)` (`native/src/part.cpp:2586`) contains one: those faces get the cause `its cap N triangles)` (the viewer's problems dialog shows it, `problems.ts:151`).
4. * `kerne-gui/test/scene-graph.test.ts:297` `!/failed|outlined in red/` can't fail: the text is `Failed to mesh: its outline is drawn in red` (`details.ts:77`, capital F, "drawn"). The data check at `:294` covers the case.
5. `corpus_checks/heal_effect.ts:152` `/healing (failed|stopped)|timed out|CPU/`: nothing says "healing stopped" any more (dead branch); "CPU" matches any message with it.
6. `corpus_checks/heal_effect.ts:88-101` has its own copy of `CAUSES_HEAD` and its own parser instead of tess-kerne's `failedCauses`.
7. `scripts/mcad-catalog.ts:87-88`: `meshSeconds` from `/tessellation ([\d.]+) s/` now means healing and tessellation together (the published catalog's meaning changed silently).

## Production code (packages)

Severity: H silent wrong behaviour, M visible degradation, L cosmetic or borderline.

| # | Where | Depends on | Effect of a rewording | Sev |
|---|---|---|---|---|
| S1 | * `cad-scene/src/open-edges.ts:20` `openEdgesCount` | `N edges along which the meshes ... don't meet` (`openEdgesMessage`, and a hand-copied literal in `kerne-smlib/src/index.ts:269`) | read by `join.ts:451,455`, `zip.ts:550,559`, `compose.ts:78`, `fallback.ts:67,72`, `tessellate.ts:559,574`: open meshes never joined or zipped, the fallback ranked wrongly, the error not lowered under rendering | H |
| S2 | `fill.ts:320,326`, `compose.ts:78`, `fallback.ts:72` | `/^\d+ faces failed to mesh/`, written by four producers (`fill.ts:64`, a copy in `tess-kerne/src/index.ts:390`, literals in `kerne-occt/src/index.ts:335`, `kerne-smlib/src/index.ts:258`) | slivers never filled, failures counted twice in verdicts | H |
| S3 | `cad-scene/src/tessellate.ts:385,397-406` `FAILED` | the same message's count and `#id` list (at most 10, `, ...`), rewritten (`withoutJudged`) | judged faces reported twice, wrong counts | H |
| S4 | * `tess-kerne/native/src/part.cpp:2486` `toRetry` | `cause.find("boundary" / "not sampled" / "seam's side")` (causes at `part.cpp:725-729,2667,3576`, `edges.cpp:2493-2503,2976,3513`) | a reworded cause starts or stops the stretch retry; any new cause mentioning "boundary" stops it | H |
| S5 | * `part.cpp:3721` | prefix `its boundary in (u, v)` (`part.cpp:727-728`) | the loosen-and-mesh-again repair silently stops | H |
| S6 | * `cad-scene/src/rigid.ts:178` | `n.includes('left out')` decides error vs warning; `:120` drops `transformBrep`'s real severity | errors become warnings and back | M |
| S7 | `tess-kerne/src/causes.ts:13,30` `failedCauses`, `keptDefects` | `CAUSES_HEAD` / `KEPT_HEAD` messages (`index.ts:601,696`); `keptDefects` duplicates `result.defects` | used by the viewer (`problems.ts:151,169`) and the corpus checks; see broken 3 | M |
| S8 | `cad-scene/src/manifold.ts:292-294` `notManifoldCount` (exported) | `notManifoldMessage`'s prefix and counts | wrong counts for outside users (only tests here) | M |
| S9 | * `cad-scene/src/tidy.ts:106` | pool errors' prefix `job tidyJob ` (`tess-workers/src/pool.ts:304,361`) | a timeout reads as "tidying failed: job tidyJob timed out" | M |
| S10 | `tess-workers/src/pool.ts:191,205,224,304,341,361` | job timeouts, CPU timeouts, `disposed`, `worker terminated` reach callers as plain `Error` text (requests keep `TessellationError.timeoutMs`, jobs don't) | cad-heal (`index.ts:1039-1043`) can't tell a heal timeout, a cancel and a crash apart; a cancel while tidying fails the part as "tidying failed: PoolTessellator: disposed" | M |
| S11 | `kerne-gui/src/model-load.ts:57-59,69,115,118-119` `facesOf`, `countingFaces`, `meshedByOf` | composed backend names: `tess-kerne 1, with 2 faces by smlib 3`, `a+b`, `p with faces from f` (`fallback.ts:212,363,386,466,482`, `tessellate.ts:342,450`); `meshedBy` not set on the per-face path (`fallback.ts:386`), `Lod` has only the string | the load summary's primary/fallback/mixed counts wrong, silently | M |
| S12 | `kerne-gui/src/problems.ts:49-56` `UNDER_TARGET` | `under the (rendering\|...) target` in warnings (`tessellate.ts:357`, `fallback.ts:485`) | warnings put in the wrong list and counts (`ui.ts:1203`) | M |
| S13 | `problems.ts:109` | `#<face>` in a part's messages (ids capped at 10 by the producers) | a face after the 10th loses its errors in the context menu | M |
| S14 | `problems.ts:153,165,168` | `face #N: ...`, `faces failed to mesh`, `CAUSES_HEAD` | causes not shown under errors | M |
| S15 | `tess-kerne` OOM | out of memory said only in prose (`tess_kerne_api.cpp:743-757`, `part.cpp:2578-2587`) | nothing can react (retry at a lower cap) without parsing | L |
| S16 | `kerne-gui` worker errors | `model-worker.ts:104,124,137` send `{type: 'error', message}`, `viewer.ts:1320,1449` rebuild `new Error(message)` | every error kind reduced to text (only `WorkerLost` survives, by message type) | L |
| S17 | `kerne-gui/src/update-check.ts:129` | `e.message === late`, its own sentinel | works; an Error subclass is cleaner | L |
| S18 | `kerne-cli/src/stepconv.ts:786` | `startsWith('face #<id>:')` to avoid printing the id twice | cosmetic | L |
| S19 | `step-export/src/geometry.ts:253`, `step-import/src/brep.ts:123`, `cad-heal/src/curves.ts:103` | notes grouped by exact text | messages with numbers don't group; cosmetic | L |
| S20 | `3mf-import/src/index.ts:240` | `/^kerne 3mf-export/` on our own `Application` metadata (`3mf-export/src/index.ts:240`) | our own file not recognised; a metadata key of our own is better | L |

Borderline, outside producers (keep): `step-import/src/import.ts:561` `/open cascade/i`, `step-parser/src/extract/products.ts:109` `/alibre/i`, `gltf-import/src/index.ts:36` `/onshape/i` (writers' free-text headers: nothing structured exists); `kerne-gui/bin/viewer.ts:240` (Chrome DevTools errors); `tess-workers/src/node.ts:25` (Node's `ERR_WORKER_INVALID_EXEC_ARGV`, guarded by its `code`).

## Corpus checks and scripts

Classification by wording (H: silently miscounts or passes):

- Pool errors by text (`timed out after N ms of CPU time`, `timed out`, `exit|crash|terminated|memory|unreachable|RuntimeError`): `coverage_corpus.ts:157-159` (also keys the alone reruns), `kerne_corpus.ts:225-226`, `smlib_occt.ts:262-263` (H); `backend_speed.ts:64` (M; `TessellationError.timeoutMs` would do today).
- tess-kerne's stats read from its info text: `coverage_corpus.ts:559-561,588-594` (inserted, rounds, `split round N` from the progress text, unsplit), `kerne_corpus.ts:237,239-240,249` (sampled; projections, where a miss counts every bare use as within the mesh; refused and slivers) (M-H).
- Causes and kept defects by wording: `kerne_causes.ts:7` `BEYOND_REPAIR` (the C++ literal at `edges.cpp:2498`), `kerne_models.ts:93-109` (`classOf`, `keptClass`; `:81` the plant builds a fake `KEPT_HEAD`), `kerne_cases.ts:222-224,243-244` (a reword lets a defect or dropped splits pass a case), `coverage_corpus.ts:575-584` (H).
- SMLib's text: `smlib_occt.ts:272,274,276` (times under `SMLIB_TIMES`, retried/improved, unjoined) (M); `manifold_corpus.ts:397` `/faces? failed to mesh/` (M).
- Healing's text: `heal_curves.ts:441-450` (traces tally) (H), `:485` `tolerances grown:` (M, loud), `:513` the fix from the `"<fix>: "` prefix (L); `heal_again.ts:58-59` `strayPole: N stray poles moved by an earlier healing kept` (M, loud).
- Importers' text: `dangling_refs.ts:21-22` (H: the check counts 0), `import_corpus.ts:82`, `brep_corpus.ts:75` (`B-rep model: ` prefix), `area_occt.ts:134` (`tessellation failed`) (M); `cache_check.ts:70` `a cached failure from` (L, loud).
- stepconv's summary text: broken 1, 2 and 7 above; `stepconv_corpus.ts:274` counts `tessellation failed:` in stderr that's truncated to 20 lines without `--verbose` (undercounts today).
- Display-only tallies keyed by message (L; a reword changes a committed log visibly): bind, json, parser, semantic, step_roundtrip, step_route, native_route, writer, subset, bake_occt, gltf corpus checks.
- Outside text, excluded: OCCT exception text (display), glTF validator (keyed by its `code`, fine), lib3mf, `pmset`, merman/typst, git, npm, sha256sum, Hugging Face headers.

## Tests

About 300 assertions read wording. Classes: A, which diagnostic or error occurred, told by its wording (~230: cad-heal ~70, tess-kerne ~43, cad-scene ~35, kerne-cli ~20, browser check ~17, kerne-smlib 12, step-import 11, kerne-occt 8); B, an error's kind matched by its text in `throws`/`rejects` (~130); C, the wording itself under test (keep; i18n later); D, the browser check reading status text to learn state (D1, ~10: `:502-514` healed/meshed, `:951-1004` import phases, `:5970,6022,6190` waits for "the address", `:11813,11878` replay outcome) or driving the UI by label (D2, ~120: menu items, dialog buttons, lil-gui `_name`).

Unguarded negative checks, which pass silently if the wording changes (the dangerous ones):

- cad-heal: `ends.test.ts:48`, `split.test.ts:154`, `missing.test.ts:45`, `reparam.test.ts:129`, `trace.test.ts:125`, `shells.test.ts:30,200,341`, `tolerance.test.ts:54`, `join.test.ts:170`
- cad-scene: `manifold.test.ts:212`
- kerne-occt: `occt.test.ts:270`
- kerne-smlib: `smlib.test.ts:417`, `:941` (asserted false at :944-962), `:1013,1042` `soundness()` (`said`, `folded` default to 0 on a miss; asserted 0 at nine places)
- tess-kerne: `tessellator.test.ts:382`
- tess-cache: `backends.test.ts:86`
- 3mf-export: `threemf.test.ts:300`
- kerne-cli: `stepconv.test.ts:351,352,356`, `stepconv-heal.test.ts:42`
- kerne-gui: `scene-graph.test.ts:297` (blind already: broken 4), `browser-check.ts:5744,5963,6038-6041` (`includes('tidying')`), `:6215` (and the waits at `:5970,6022,6190` that cost 5 s then pass)
- safari-check `:181,205` (`/not disposable/`: the JS engine's TypeError text)

Also: `throws`/`rejects` with no matcher at all (pass on any error): `cad-heal/test/heal.test.ts:165`, `tess-cache/test/cache.test.ts:311,312,388,484,498`, `file.test.ts:190`, `kerne-occt/test/occt.test.ts:447`, `kerne-smlib/test/smlib.test.ts:1307`, `cad-scene/test/ready.test.ts:168`, `cad-heal/test/ready.test.ts:78`, `test/mcad-catalog.test.ts:117`. And tess-kerne's debug options carry JSON inside messages (`POLES_HEAD`, `EXPECTED_HEAD`, `ROUNDS_HEAD`, `INSERTED_HEAD`, `index.ts:20-42`), parsed by tests (`tessellator.test.ts:534,1047,1062`).

## Replacements (producer-side data)

- **R1. A code and data on diagnostics.** cad-scene's `Diagnostic` gains `code?: DiagnosticCode` (a string-literal union, namespaced: `mesh.facesFailed`, `mesh.openEdges`, `mesh.notManifold`, `mesh.causes`, `mesh.keptDefects`, `fallback.part`, `fallback.faces`, `target.withheld`, `target.warned`, `face.verdict`, `heal.<fix>` (cad-heal's prefix is already the fix name), `heal.failed`, `heal.timeout`, `heal.strayPoleKept`, `heal.tolerancesGrown`, `import.danglingRefs`, `import.noLengthUnit`, `import.brep`, `cache.cachedFailure`, ...) and `data?` typed per code (`faces: number[]` whole, not capped at 10; `count`; `target`; `causes: {face, status, cause}[]`; `defects`). step-parser's and cad-brep's types gain the same field. One builder per code makes the message (the later i18n hook), shared by every producer (ends the four copies of "faces failed to mesh" and SMLib's copy of the open-edges text). Consumers test `code` and read `data`. Covers S1-S3, S7, S8, S12-S14, S18, broken 2, 3 and 6, most corpus findings and test class A. Knock-ons: tess-cache stores diagnostics (its entry format and key version), the viewer's postMessage (plain data, fine), stepconv's output (could print codes, or a JSON report).
- **R2. Errors with a kind.** tess-workers throws a `PoolError` with `code: 'timeout' | 'cpuTimeout' | 'disposed' | 'workerLost' | 'jobFailed' | 'trap'`, `job`, `timeoutMs`, `lastProgress` (the structured `TessellationProgress`), for jobs as for requests (`TessellationError` gains the same `code`); carried across the worker protocol as `part` is now; the viewer's model worker sends `name`/`code` with its errors. Typed caller-bug errors where tests match text (`NotRigidError`, `NotAddedError`, `BrepFormatError.code`, `UnknownFixError`, `LentModelError`, ...). Covers S9, S10, S16, S17, the corpus checks' timeout/crash classification, test class B.
- **R3. tess-kerne causes and stats as data.** A C++ enum `FaceMesh::causeKind` beside the prose cause (`boundaryNotDomain`, `boundaryCrossing`, `boundaryThroughPoint`, `edgeNotSampled`, `seamSideUnsettled`, `edgeOffSurface`, `exception`, `outOfMemory`, ...) that `toRetry` and the loosen pass test; the diag JSON exports it; `TessellationResult` gains a structured stats object (`failedFaces {entityId, status, cause}`, numeric `defects` (turned, deviation, capped, pastLimits), `inserted`, `rounds`, `unsplit`, `splitsDropped`, `projections`, `sampled`, `refused`), the debug JSON as fields, not inside messages. Covers S4, S5, S15, S7's root and broken 3, the kerne corpus checks.
- **R4. Who meshed a part, as data.** `meshedBy` always set (the per-face path too), copied onto `Lod` beside `backend`; `TessellatorInfo` gains `{primary, fallback}` instead of `name.split('+')`. Covers S11.
- **R5. Severity kept.** `rigid.ts`'s `stretchPart` returns `{severity, message}` notes, `transformBrep`'s passed through. Covers S6.
- **R6. stepconv's summary as data.** `stepconv()` returns it, or `--summary-json` (counts, times split by healing and meshing, withheld faces by criterion, failing parts). Covers broken 1, 2, 7 and `stepconv_corpus.ts:274`.
- **R7. The viewer's state as data.** `cadViewer.progress()` (phase; import, heal, mesh and edge counts; already in `Viewer`), the address's problems and the replay outcome as data; `data-action` on menu items and dialog buttons and a stable key on controls (as `export-dialog.ts`'s `data-key`). Covers test class D (D2 is what blocks i18n).
- **R8. SMLib stats** (`retried`, `improved`, `unjoined`, `times`) on the result. Covers `smlib_occt.ts`.

## Who does what, and when

- **The lead (own-tessellator), before the 12/10 main merge:** R1 (the diagnostic code and data, its builders, the producers in every package, and the consumers in cad-scene, tess-kerne, cad-heal, the backends and the corpus checks), R2 (the pool's and the backends' errors with a kind), R3 (tess-kerne's cause enum and stats), R8 (SMLib's stats), with the tests in those packages moved onto codes and data (the unguarded negative checks above first). Broken 2, 3, 5 and 6 go away with R1 and R3; broken 1 too if the lead fixes `stepconv_corpus.ts`'s regex meanwhile (R6 replaces it).
- **The viewer branch (viewer-refinement), after merging the lead's branch:** R4 (who meshed a part as data), R5 (rigid.ts's severity), R6 (stepconv's summary as data, and broken 7), R7 (the viewer's state as data, stable keys on menus and controls), moving kerne-gui's and kerne-cli's consumers and tests onto R1's codes (`problems.ts`, `model-load.ts`, `stepconv.ts:786`, the browser check), and broken 4.
- **The kerne-workers rename** (tess-workers -> @ncotb/kerne-workers): separate work, after this.
