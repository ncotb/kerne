# Plan: always a target (removing "no target")

Written 2026-12-10 on viewer-refinement (after e3521cb9). **Deferred until after the 0.5.0 release** (the user). Check every finding below against the branch the work starts from: own-tessellator's `cad-scene/src/fallback.ts` already differs from this branch's.

<!--typst-begin-exclude-->
Contents:

* [Decided (the user)](#decided-the-user)
* [What "no target" is today](#what-no-target-is-today)
* [Decisions still to make (each to the user, one at a time)](#decisions-still-to-make-each-to-the-user-one-at-a-time)
* [Steps](#steps)
* [Criteria by name in the code](#criteria-by-name-in-the-code)
* [Checks](#checks)
<!--typst-end-exclude-->

## Decided (the user)

- Every tessellation has a target, one of `rendering`, `manufacturing`, `analysis`, **in the library too** (cad-scene), not only in the tools.
- Defaults where none is given:
  - the viewer: rendering;
  - stepconv: manufacturing for 3MF output and for STEP with `--step-meshes` (the user, 2026-12-11), rendering for every other format.
  - The viewer's STEP export with meshes writes the meshes it shows, made under its own target (rendering by default); whether it should mesh again under manufacturing for that export belongs to the user's coming replacement of the level (Lod) architecture, not this plan.
- **Best effort by default** (decision 2, the user, 2026-12-13), as the viewer already does: under the target, each face in error is withheld (its part written with a hole there), and a part failing for a part-level reason loses its meshes, written as its tree node and metadata alone where the format can hold that (below); warnings say each, exit 0. The part-level reasons: no mesh (tessellation failed), and under manufacturing and analysis a mesh not a closed manifold, the holes that withholding makes counted (so under those targets a part with a face withheld becomes a part-level failure). `--exclude-failing` goes, with no alias; no `--exclude-failing-faces` or `--exclude-failing-parts` either. `--strict` exits 3 when anything was withheld or left out (parts written with withheld faces included), the output still written. A new opt-in flag keeps the behaviour before: exit 4, nothing written, when any part fails its target (`--all-or-nothing`); `--keep-failing-faces` (decision 1) is the opposite opt-in, the two together a usage error. The viewer changes nothing. The summary's and `--json`'s fields (`failingParts`, the withheld faces, the parts written without meshes) follow; the CHANGELOG says it as a breaking change.
  - What each format holds of a part without meshes:
    - glTF and GLB: its node, with its name and placement and (with `--extras`) our extras, and no `mesh`; glTF allows a node without one.
    - three.js JSON (to be removed by the mesh-formats plan's step A): an `Object3D` with its name and `userData`, no geometry.
    - STEP with `--step-meshes`: the part's exact B-rep as always, its tessellated geometry beside it left out (STEP holds the part whole; without `--step-meshes` nothing is meshed, so nothing fails).
    - 3MF: nothing. An object holds a mesh of at least one triangle or at least one component (the core specification's `CT_Object`, `CT_Triangles`, `CT_Components`), so the part's object, its build items and the components placing it are left out, and a component object left with no components goes the same way, up the tree; the warning names each part.
  - Alternatives: for part-level failures, (ii) the run still failing unless a parts flag is also given, and (iii) the part written anyway with warnings; for the holes withholding makes, (ii) not counted (manifoldness judged before withholding, 3MF then needing a rule for open meshes) and (iii) withholding faces refused under manufacturing and analysis; and the opt-in flags first proposed (`--exclude-failing-faces`, `--exclude-failing-parts`, the run failing by default).
- **Corpus checks by purpose** (decision 3, the user, 2026-12-13), with no check under analysis:
  - rendering: gltf_corpus, threejs_corpus, export_view, roundtrip_corpus, scene_occt, and convert_corpus's (stepconv_corpus's) glTF and three.js runs, which take each format's default;
  - manufacturing: threemf_corpus, weld_survey, manufacturing_corpus, area_occt, oracle_corpus and kerne_models; oracle_corpus also sets `keepFailingFaces`, since its meshes are only the referee for disagreements and no face's referee may be withheld;
  - join_flips as it is (it gives its targets);
  - checks that count faces (coverage, area) count withheld faces apart, from the data, not as losses.
  - Each committed log is regenerated with its differences classified. Alternatives: (b) every check under rendering; (c) each under the target whose meshes are closest to the untargeted ones (measured first); and (a) with analysis for the B-rep measures (area_occt, oracle_corpus) and kerne_models, the strictest target.
- **Levels' targets** (decision 4, the user, 2026-12-13): `Lod.target` required on the levels `tessellateScene` makes; our extras' level unchanged (no target written), so a level read back from our files has none and matches by its deflections, as now, until the mesh-slots plan replaces `Lod` (its `TessellationParameters.target` required). `'fallback.noBetter'`'s `target` required (the fallback always has one). Alternatives: (a) required on every tessellated level, our extras writing it and older files' levels read as rendering; (b) required on the levels `tessellateScene` makes, our extras writing it from now, older files' levels read without one.
- **Faces in error kept: a flag of their own** (decision 1, the user, 2026-12-13): `keepFailingFaces`, an option of `tessellateScene` and of the request (the mesh-slots plan's `TessellationParameters.keepFailingFaces`, [`2026-12-11-mesh-slots-plan.md`](2026-12-11-mesh-slots-plan.md), the same field), `--exclude-failing-faces`' inverse: faces in error kept in the mesh and said, not withheld, the target otherwise as given. stepconv's flag maps to it. tess-kerne's debug switch (the viewer's keepFailing setting, stepconv's `--keep-failing`) sets it too, so the switch shows the faces it keeps as it does today, with nothing new in the viewer's Settings. Alternatives: (a) a target option that withholds nothing, used by the debug switch alone; (c) no special case, kept faces in error withheld (the debug switch then shows them only as records).
- Criteria by name, not letter (added 2026-12-10; the `crit-` names 2026-12-11): `crit-complete`, `crit-manifold`, `crit-oriented`, `crit-area`, `crit-distance`, `crit-angle`, `crit-turned`, `crit-folds`, `crit-smallest-angle`, `crit-longest-edge`, `crit-triangles`, `crit-degenerate`, `crit-self-intersection`, in cad-scene's README (11c676ae) and, for 0.5.0, in the code (the Lead's t4-crit-names).

## What "no target" is today

- **cad-scene:** `tessellateScene`'s `target?: TargetName | Target` (`tessellate.ts`) and `TessellationRequest.target?: Target` (`tessellator.ts`). Without one:
  - no meshing limits are asked of the backends (rendering asks a 10-degree smallest angle);
  - no triage records unless asked;
  - no face withheld;
  - `FallbackTessellator` chooses by the rules from before targets (`judgeResult`, `compareVerdicts`: the README's "The fallback").
- **Optional target fields:** `Lod.target?` (`scene.ts`, `lod.ts`: `chooseLod` matches a level's target exactly) and `'fallback.noBetter'`'s `target?` (`codes.ts`).
- **stepconv:** `--target none`; the default for STEP output is none (without `--step-meshes` nothing is meshed, and `--target` there is a usage error). Under a target, a part failing it (a face in error, or under manufacturing and analysis a mesh not a closed manifold) fails the run: exit 4, nothing written, unless `--exclude-failing` leaves those parts out.
- **The viewer:** always a target (its Target setting offers only the three; `tessellation.ts`'s `TARGET`, rendering, also for older recordings without one), **except** while tess-kerne's debugging switch is on: `targetOf` gives none when `keepsFailing(settings)`, so the faces tess-kerne keeps as meshed aren't withheld unseen. stepconv's `--keep-failing` is the same switch (`KEEP_FAILING`), there with no target given.
- **Corpus checks and tests:** 16 corpus checks call `tessellateScene` or `FallbackTessellator` (area_occt, coverage_corpus, export_view, gltf_corpus, heal_effect, kerne_models, manufacturing_corpus, oracle_corpus, roundtrip_corpus, scene_occt, convert_corpus, threejs_corpus, threemf_corpus, weld_survey and others), almost all without a target. 36 test files across cad-scene, the format packages, kerne-cli, kerne-gui, kerne-occt, tess-cache and kerne-workers tessellate, most without one. `judgeResult` and `compareVerdicts` are used by cad-scene's `fallback.ts` and its fallback, fill and manifold tests.

## Decisions still to make (each to the user, one at a time)

1. **The keep-failing debug path.** Decided (b): above, "Faces in error kept".
2. **Best-effort output** (decided: above, "Best effort by default"). Asked as `--exclude-failing-faces`' semantics: the faces in error withheld (as the viewer already withholds them) and their parts written with holes, exit 0 with warnings; and what it does with a part failing for a part-level reason (a mesh not a closed manifold under manufacturing and analysis: no face to withhold): left out, as `--exclude-failing-parts` does, or the run still failing.
3. **What the corpus checks measure** (decided: above, "Corpus checks by purpose").
4. **`Lod.target` required** (decided: above, "Levels' targets").

## Steps

1. **Measure first:** for each corpus check and test that tessellates without a target, what changes under rendering (meshes, records, withheld faces, run time): a run of each with the target added, before anything is removed, its differences classified. This sizes the work and shows which checks need a different target (decision 3).
2. **stepconv:**
   - `--target none` removed (a usage error naming the three);
   - STEP with `--step-meshes` defaults to manufacturing, as 3MF does;
   - best effort the default (decision 2): `--exclude-failing` removed, the opt-in flag for the behaviour before added, `--strict` counting withheld faces and parts written without meshes; each exporter writing a part without meshes as the format allows (decision 2's list);
   - `keepFailingFaces`' flag (decision 1), and `--keep-failing` setting it too;
   - the summary, `--json` and exit codes (`failingParts`) updated; kerne-cli's README.
   - **Synonyms, both ways (the user, 2026-12-11):**
     - `--rendering`, `--manufacturing` and `--analysis` as synonyms of `--target rendering` and so on. Today the target is only `--target <name>` (`kerne-cli/src/convert.ts`).
     - `--profile coarse`, `--profile medium` and `--profile fine` as synonyms of `--coarse` and so on. Today the profile is only the three switches, at most one of them (`one meshing profile at most`).
     - Two that disagree (`--manufacturing --target analysis`, `--coarse --profile fine`, two target switches) are a usage error naming both, as two profile switches are today; two that agree are fine.
     - The help lists each pair together. Both forms come from `TARGET_NAMES` and `MESH_PROFILE_NAMES`, so a new target or profile gets its switch without a change here.
     - Tests: each synonym gives the same request as its long form; each conflict is refused (exit status 1, no output written). stepconv's usage errors are text and an exit status only (`usage` in `stepconv.ts`), so a test can't tell one from another without matching words: give them a code (in `--json`, or a usage error class) if a test needs to.
3. **The viewer:** `targetOf` never gives none; its debug switch sets `keepFailingFaces` (decision 1); its debug switch's tests; the browser check's cases with the switch on.
4. **cad-scene:**
   - `target` required in `tessellateScene`'s options and `TessellationRequest`;
   - `FallbackTessellator` chooses by triage alone: `judgeResult` and `compareVerdicts` retired as the choice (kept only where something else still uses them, e.g. a diagnostic's words);
   - `Lod.target` and `'fallback.noBetter'`'s `target` required (decision 4);
   - every caller in the packages updated (kerne-workers, tess-cache's keys already include the request's target);
   - the README's "The fallback" and "Targets" sections rewritten without the pre-target rules.
5. **Tests:** every tessellating test given a target, expectations re-derived independently (not copied from the new output); planted bugs on the triage choice now that it's the only one (the fallback never asked, the wrong mesh kept, a face in error not withheld, `--exclude-failing-faces` writing a face in error).
6. **Corpus checks** (decision 3): each given its target, run, logs committed with their differences classified; `corpus_checks/README.md` updated.
7. **Docs:** cad-scene's README (tessellating, the fallback, targets), kerne-cli's, kerne-gui's dev notes (the debug switch), tess-kerne's README where it mentions requests without a target, CLAUDE.md's Decisions ("The tessellator interface is per part" names the default backends; add that every tessellation has a target).
8. **Coordination:** the Lead's lanes own most of cad-scene's tessellation code and the corpus checks; this touches `fallback.ts`, `tessellate.ts` and the corpus checks, so the work is planned with the Lead, on whichever branch the Lead prefers.

## Criteria by name in the code

The letters (k, a, j, b, c, d, e, m, f, g, h, l, i; manifold's a.1 and a.2) are a leftover of the work plan the criteria were built under. cad-scene's README names them since 2026-12-10; the code still uses the letters as identifiers:
- `targets.ts`: `Criterion = 'k' | 'a' | ...`, `CRITERIA`, `Target.levels` keyed by them, `FORMULAS`;
- diagnostics' data: the `criterion` of `face.verdict`'s and `target.summary`'s (`CriterionFinding`, `CriterionFaces`), and `MeshProblem`s that carry them;
- what people see: `stepconv --describe-target` (`k  complete: ...`), the summary and `--json` (`failingParts`' criteria), the viewer's Details and messages;
- comments across cad-scene (records, fallback, tessellate), tess-kerne, cad-oracle's judge, kerne-cli, kerne-gui, the corpus checks (convert_corpus counts withheld faces by criterion) and their committed logs.

Steps, with the rest of this plan (the same code):
1. The names (the user, 2026-12-11; cad-scene's README since 11c676ae): `crit-complete`, `crit-manifold`, `crit-oriented`, `crit-area`, `crit-distance`, `crit-angle`, `crit-turned`, `crit-folds`, `crit-smallest-angle`, `crit-longest-edge`, `crit-triangles`, `crit-degenerate`, `crit-self-intersection` (manifold's two parts, where they're told apart: within the face, and sewn). The order stays (the tie-break's). The Lead holds the same work as an after-0.5.0 item ([`2026-12-10-after-0.5.0-plan.md`](2026-12-10-after-0.5.0-plan.md), "Decided, to build"): do it once, with the Lead.
2. Every use renamed; a diagnostic's data changes shape, so our extras or any stored records that carry criteria (`RECORDS_VERSION`) are bumped, and older ones read with the letters mapped.
3. The remaining documents: tess-kerne's README and dev notes (the Lead's), `corpus_checks/README.md`, step-import's and cad-geom's dev notes, step-export's README, `docs/backlog.md`.
4. Tests asserting criteria by letter updated; the corpus logs that print them regenerated.

## Checks

`npm test`, typecheck, the affected corpus checks with logs, the viewer's browser check (dev and BUILD=1); the Safari check best-effort, before the next npm publish.
