# Retiring docs/backends.md (plan, 2026-12-03)

docs/backends.md (133 KB, main 3998c763) sorted section by section. Full text stays reachable as `git show V0.4.1:docs/backends.md`.

Kinds: RULE (current behaviour: package README), WHY (decision + alternatives, condensed: dev notes), MEAS (measurements: dev notes, conclusions only), QUIRK (a library's behaviour we work around: dev notes), HIST (superseded/past: drop).

| Section | Size | Goes to |
|---|---|---|
| Phase 0 | 1 KB | HIST: drop (the interface is in cad-scene's README) |
| The host side | 14 KB | init/ids -> kerne-occt, kerne-smlib READMEs; tessellateScene, order, shells facing in, profiles, angles -> cad-scene README (rules) + dev notes (why, measurements); timeouts, workers, maxMemoryBytes -> tess-workers README; caching (format, failures, GDSF, compression, limit) -> tess-cache README + dev notes (the simulation); reproducible modules -> kerne-occt/kerne-smlib dev notes (+ one line in root README's build section); SHA-256, wireframe -> already in cad-scene README |
| Threads and SharedArrayBuffer | 4 KB | WHY (decided for when threads come): tess-workers dev notes |
| Faces that fail to mesh | 18 KB | faceFailures (with the bulge), errors (short/over, open edges, not a manifold), the oracle in measures, the exact join, the seam zip -> cad-scene README (rules) + dev notes (why, condensed measurements); SMLib's own join kept -> kerne-smlib dev notes |
| The fallback backend | 20 KB | the rule, judge, per-face fallback, tidier, wireframe, sliver fill (and by tolerance), by target -> cad-scene README + dev notes; the 2026-11-12/13 overlap and survey numbers -> HIST except one summary line |
| The area oracle (TS) | 17 KB | method, trusted flags, unsupported kinds, runtime use -> cad-scene README; where it can be wrong, coverage, cost, check findings -> cad-scene dev notes; the corpus check -> corpus_checks/README; cad-oracle comparison -> cad-scene dev notes (or cad-oracle's, the lead's); OCCT's B-spline measures -> kerne-occt dev notes; "Later" -> HIST (cad-oracle built it) |
| OCCT | 14 KB | build, patches, routes, units, ids, edges, messages, memory, probe, probing -> kerne-occt README / dev notes; quirks -> kerne-occt dev notes; tess-kerne's -O3 build -> tess-kerne (the lead) |
| truck (removed) | 1 KB | HIST: drop |
| BRL-CAD, Solid Core, SINTEF | 13 KB | condensed (conclusion, license, what would reopen) -> docs/future.md's prior art |
| SMLib | 31 KB | build, builder, scale option, memory, diagnostics, where chosen, license -> kerne-smlib README; quirks, parameters, orientation, healing and retry, stitch, tolerances, triangulator, curve-bounded, not built, corpus results (condensed), maintenance -> kerne-smlib dev notes |
| Backlog | 2 KB | size-relative deflection, max chord -> cad-scene dev notes; uncertainty inference -> step-import dev notes; OCCT items, not tested -> kerne-occt dev notes |

Also: the root README's API sections for kerne-occt/kerne-smlib, tess-workers, tess-cache move to those packages' READMEs (the step-*/cad-scene pattern); 35 files reference backends.md (11 in brep-model.md, 7 own-tessellator.md, 5 triage.md, 4 healing.md: the last three the lead's).
