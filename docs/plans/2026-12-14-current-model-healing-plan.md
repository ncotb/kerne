# Plan: healing works on the current model

Written 2026-12-14 on t2-current-model (after t2-persistent-ids 376004a8), for the lead's review before building. The goal: `healPart` heals the model it is given, healed before or not, and keeps nothing for undoing itself. To start from the file again, reload it. Healed models are then canonical, a fixed point of cad-brep's rules with no exception, and the analysis holds only what one healing found and did.

<!--typst-begin-exclude-->
Contents:

* [Decided (the user)](#decided-the-user)
* [Where re-healing lives today (findings)](#where-re-healing-lives-today-findings)
* [What changes](#what-changes)
* [What a second healing must keep](#what-a-second-healing-must-keep)
* [Steps](#steps)
* [Tests and checks](#tests-and-checks)
* [What the user should know](#what-the-user-should-know)
* [Choices for the lead or the user](#choices-for-the-lead-or-the-user)
<!--typst-end-exclude-->

## Decided (the user)

- **Healing works on the current model** (2026-12-13). In real CAD workflows a healing step operates on the model as it stands. So `healPart` heals what it's given and never goes back to the source. A healed model healed again with other options is that model healed with those options. Turning healing (or a fix) off changes nothing already healed: reload the file to start fresh. Consequences:
  - No source rows kept and no re-heal provenance: no source curve rows kept unreferenced, no `givenPcurve` pointing at them, no restoring the source's values, no source model kept whole. The analysis keeps what one healing needs.
  - Healed models are canonical: a JSON round trip (a rebuild by cad-brep's builder) gives the same bytes. This fixes heal_again's "JSON round trip changed the bytes" (101-105 parts per set at t2-persistent-ids 53f4a854: pcurveReparam's replaced source p-curves, kept for `givenPcurve`).
  - The re-heal tests and heal_again become idempotence and composition checks. `heal(heal(m, a), b)` is what it is, with no claim that it equals `heal(m, b)`.
  - Persistent ids' re-heal rule (B, the counter never lowered) holds without anything being done for it: nothing restores an older model.
  - In the viewer, turning a healing option off takes effect only on reload.
- **Alternatives the user set aside** (each kept "re-heal from the source"):
  - (a) Keep the rule and change the checks: a healed model is canonical "but for its unreferenced source rows". Small, and healing's bytes are unchanged, but healed models stay non-canonical wherever a source p-curve was replaced, and a rebuilt model loses its analysis (`analysisFor` refuses the pair).
  - (b) Move the replaced source curves out of the model into the analysis, `givenPcurve` pointing at analysis rows (as the `source` table keeps whole models for the fixes that renumber). Healed models canonical with nothing lost, but a larger analysis layout and re-heal code.
  - (c) Drop the replaced source rows and `givenPcurve` for them, keeping the rest of re-healing. Canonical, but provenance lost for exactly the p-curves that changed, and re-healing then starts from healed curves for those alone: a mix of the two rules.

## Where re-healing lives today (findings)

At 376004a8:

- **cad-heal `index.ts`:**
  - `healUntimed` takes an analysis. `healedBy` reads its healing row, and `given` is chosen from it: the `source` table's model where the analysis kept one, else `restored(model, analysis, sourceCurves)`.
  - `restored` puts back each coedge's `givenPcurve` and `givenRange`, each edge's `givenRange` and `givenTolerance`, and each vertex's `givenTolerance`. It turns back the shells (`shell.turned`) and faces (`face.turned` bits 1, 2, 4), then `compactCurves`.
  - Healing off on a healed model gives back `given` with an analysis of a bare healing row.
  - Same fixes, fit and HEAL_VERSION give the model and analysis back unchanged (`state: 'kept'`).
  - `strayPoles` carries over from an earlier healing: moved poles can't be put back, so `heal.strayPoleKept` warns that they stay moved.
- **cad-heal `compact.ts`:** drops only the curve rows healing appended (row `sourceCurves` on) that nothing references. Source rows are kept for `givenPcurve`. `bases.ts` (`trimsAsBases`) leaves the trimmed source row it steps past, which is the second kind of unreferenced row.
- **cad-brep `analysis-layout.ts`:**
  - `coedge.givenPcurve`, `coedge.givenRange` and `edge.givenRange`;
  - `edge.givenTolerance` and `vertex.givenTolerance`;
  - `healing.sourceCurves`, and `healing.strayPoles` ("in this healing or an earlier one");
  - the `source` table (`model`, a byte a row);
  - `face.turned` and `shell.turned`, documented as "so healing again turns it back".
- **cad-brep README rule 13:** the exception for a healed model's source curve rows.
- **Other readers of these columns:**
  - tess-kerne's `edges.cpp` reads `edge.givenTolerance` and `vertex.givenTolerance`, to say a tolerance grew past its limit from what to what. That fact is one healing's, so it stays.
  - cad-oracle reads `face.turned` bits 4 and 8 ("a loose face settled"), and cad-scene's `shellsOriented` reads the healing row. These stay too.
- **cad-heal `healScene`:** with healing off, it heals only the parts healed before, putting each back as its source.
- **kerne-gui `model-load.ts` (`healIn`):** with other settings, it heals each part again "from its source's values (its analysis's), or put back as its source with healing off".
- **Tests that state the old rule:**
  - cad-heal: `reheal.test.ts` (most of it), `shells.test.ts` (the turned shell healed again), `canonical.test.ts`, `flat.test.ts` and `fin.test.ts` (`healing.sourceCurves`), `poles.test.ts` (kept poles), and `coincident.test.ts`, `overshoot.test.ts` and `touch.test.ts` (the `source` table);
  - `freshIdsApart` in `test/util.ts`, with its `source.model` branch (376004a8);
  - cad-brep: `analysis.test.ts`;
  - kerne-gui: `model-load.test.ts` (healing again after a cancel; healing off) and `browser-check.ts` (`strayPoles`).
- **Corpus checks:** heal_again, which compares `h(h(m, a), b)` with `h(m, b)` through `freshIdsApart`.

## What changes

- **`healPart(model, opts, module?, source?, analysis?)`:**
  - The analysis argument stays, to say whether the model is already healed with these very options (fixes, fit, HEAL_VERSION). If it is, the model and analysis come back as they are (`state: 'kept'`), since healing is meant to be idempotent.
  - With other options, it heals `model` as given and writes a new analysis of this healing alone.
  - With no fixes, it gives the model back unchanged. It also gives back the analysis it was given (still the model's), or none.
  - `restored`, `healedBy`'s `restorable` and `source` paths, and the "healing off puts the source back" branch go.
- **The analysis buffer** (cad-brep `analysis-layout.ts`, and `cad_analysis.h` regenerated; a layout change, so `ANALYSIS_MAGIC` moves from CBA8 to CBA9):
  - Removed: `coedge.givenPcurve`, `coedge.givenRange`, `edge.givenRange`, `healing.sourceCurves` and the `source` table.
  - Kept, with their documentation saying "before this healing" where it said "the source's":
    - `edge.givenTolerance` and `vertex.givenTolerance`, which tess-kerne reads;
    - `pcurveFrom`;
    - `face.turned` and `shell.turned`, as facts about this healing. The oracle and the viewer read them; nothing turns anything back.
  - Facts about the model that an earlier healing established, and that this healing neither redoes nor undoes, are carried forward. See [What a second healing must keep](#what-a-second-healing-must-keep).
  - `healing.strayPoles` becomes this healing's count. `heal.strayPoleKept` (its code, builder and data in cad-scene's `heal-codes.ts`) goes: a healing finds no stray poles that an earlier one moved.
- **`compactCurves`:** every curve row nothing references is dropped, as the builder's `finish` drops them, so rule 13 holds with no exception. `trimsAsBases`'s stepped-past rows go the same way.
  - A test asserts that a healed model rebuilds byte for byte. Its fixtures are ones where pcurveReparam and pcurveReplace fire, plus `trimsAsBases`.
  - Whether `compactCurves` becomes a pass through the builder or stays a column rewrite is a build choice, made for size and speed at scale.
- **`HEAL_VERSION`** moves: healed bytes change wherever a source row was kept.
- **`healScene`:**
  - With healing off it does nothing: no parts. A part healed before stays healed, and its analysis stays.
  - With fixes, each part heals as `healPart` says. Its doc comment changes to match.
- **Persistent ids:**
  - `withFreshIds` at healing's exit already numbers from the model's counter, so nothing else changes.
  - The persistent-ids plan's B bullet gets a line saying B holds by construction.
  - `freshIdsApart`'s `source.model` branch goes, with its test, since the table goes.
- **The viewer (kerne-gui), a separate step for the viewer agent:**
  - Settings' healing controls say that turning healing or a fix off applies on reload. On a change that turns something off, the viewer offers Reload, or reloads at once if that is its convention.
  - Turning fixes on, or changing the fit, heals the current model.
  - `healIn`'s doc comment and its "put back as its source" branch change to match.
  - The address's `heal=0` and `healOff=` apply at load as they do now, because they come before any healing.
- **Docs that state the old rule**, fixed in the same change:
  - cad-heal README: the healed model and its analysis, rule 13's exception, and "healing again";
  - cad-heal dev notes: "The provenance kept (decided)" and "No leak (decided)", replaced by the new decision with (a)-(c);
  - cad-brep README rule 13, and its analysis section;
  - cad-scene README, where it says healing off puts sources back;
  - kerne-gui README's settings line (the viewer step);
  - the CHANGELOG.

## What a second healing must keep

An analysis written by healing b on a model a healed would describe b alone. Three of a's facts describe the model rather than a's acts, and two readers depend on them:

- **`face.turned` bits 4 and 8 (a loose face's side settled by looseSide).** cad-oracle (`oracle.cpp`) treats a loose face on a surface closed both ways as side-in-question unless one of these bits is set.
  - Such a face gets the `loose` flag, so `trusted` is false and judging won't rely on its area.
  - On a torus whose loops run clockwise about the normal, the area becomes the torus less the loops (`area_closed.cpp`) where the settled face's would be the loops' own region with `orientation` flagged.
  - So a loose face settled by a and left alone by b would be measured wrongly, or not trusted, after b. That happens whenever b runs without looseSide.
  - Where b runs looseSide, it decides the face again from its neighbours. The face then runs as they say, so b marks it kept (bit 8), and nothing is lost.
- **`shell.facing` and `shell.facingFrom`.** These are written only when orientShells runs (`shellRows`). `shellsOriented` (cad-scene `orient.ts`) reads `facingFrom`.
  - After `h(h(m, defaults), shellsOff)` it would say false, though a oriented the shells. A backend's mesh turned against them would then be warned of without `healed: backend` (`mesh.turned`'s data).
  - The mesh is still turned right (`orientResult` runs either way), so the loss is the attribution in the warning's data, not geometry.
  - kerne-gui's Details (`geometry-info.ts`) also shows `shell.volume` from these rows, so after such a b no volume would be shown.
- **The healing row's** fixes, fit and version are b's. That is right: they say how this model was last healed, and the "kept" shortcut compares them.

**How the plan handles it: carry forward what b leaves standing.** Healing is given the model's analysis anyway (to tell "kept"). Where it is a's:

- Each face of b's result takes bit 8 if its input face (through the face map the topology fixes already compose, `rowsFrom`'s `faceFrom`) had bit 4 or 8, and b's looseSide didn't decide it. Bit 4 becomes 8, because the face already runs the settled way in b's input. Faces b dropped, split or merged keep nothing.
- Where b doesn't run orientShells, each shell's `facing` and `facingFrom` are a's, since nothing but orientShells turns a shell. `volume` is a's where b changed no face of the shell, else NaN. `shell.turned` stays b's (0): b turned nothing.
- Bits 1 and 2 (this healing flipped or turned the face) are not carried: they record an act, and no reader takes them as a state.

**Tests** (cad-heal):

- a turns, b doesn't. The fixture: a shell given inside out beside a loose torus face whose loop runs against its neighbours. a is the defaults, which orient the shell and settle the face. b is `{ fixes: { orientShells: false, looseSide: false } }`.
- After `h(h(m, a), b)`:
  - `shellsOriented` is true, and the shell's `facing` and `facingFrom` are a's;
  - the torus face has bit 8;
  - cad-oracle's measure of the face equals its measure under `h(m, a)`: no `loose` flag, the same area;
  - the volume is a's, since b changed no face of the shell.
- A second fixture where b drops a face of the shell (a sliver): the volume is NaN, and facing is still carried.
- Planted bugs: nothing carried, bit 4 carried as 4, carried over b's own decision, volume carried across a face change. Each must be caught.
- heal_again's composition lines also count parts where `shellsOriented` or the settled faces differ between `h(m, a)` and `h(h(m, a), b)` for a b that runs neither fix. That count is expected to be none.

## Steps

1. **The layout** (cad-brep): the analysis columns removed, documentation reworded, the header regenerated, `ANALYSIS_MAGIC` CBA9, and cad-brep's analysis tests updated. tess-kerne's and cad-oracle's native readers are unaffected (the columns they read stay). That is checked by their tests, with `build.sh test` for each.
2. **Healing** (cad-heal):
   - `healUntimed` on the current model, and `restored` and the off branch removed;
   - `compactCurves` over all curve rows;
   - `strayPoles` this healing's, and `heal.strayPoleKept` removed (cad-scene's codes and their tests);
   - HEAL_VERSION moved;
   - `healScene` with healing off doing nothing.
3. **Tests** (cad-heal; see below), with planted bugs.
4. **heal_again** rewritten as idempotence and composition (below), and its log regenerated. One memory-heavy run, in a host slot from T5.
5. **Docs**, as listed above.
6. **The viewer** (the viewer agent): settings wording and behaviour, `healIn`, `model-load.test.ts`, `browser-check.ts`. After step 2 lands on own-tessellator.

Steps 1-5 go on one branch from t2-persistent-ids' head once it's on own-tessellator. Step 6 follows on the viewer's branch.

## Tests and checks

- **cad-heal unit tests** (`reheal.test.ts` rewritten):
  - **Canonical:** every fixture healed under every option set rebuilds through JSON byte for byte. This includes a pcurveReparam fixture (`MODELS.reparam`, and cube-m's shape: a cylinder's p-curves reparameterized), a pcurveReplace fixture, and a `trimsAsBases` one.
  - **Idempotence:** `h(h(m, a), a)` with the shortcut disabled, through healing for real (a test-only way to skip `state: 'kept'`, or a fit differing by nothing that matters). It gives the same model but for fresh ids (`freshIdsApart`), and says nothing new.
  - **Composition:** `h(h(m, a), b)` is valid (no validation errors that `h(m, b)` lacks), canonical, and deterministic (the same bytes twice). It is no longer compared with `h(m, b)`.
  - **Healing off** on a healed model gives it back unchanged.
  - **Persistent ids:** the counter never goes down through any sequence of healings (B, now by construction). Ids below the input's counter are never reused for another row.
  - Each check is proven with planted bugs: compacting only appended rows, the shortcut ignoring the fit, healing off restoring something, and a fresh id reused.
- **cad-brep:** the analysis layout tests, `analysisFor` with a rebuilt healed model (now paired, since the bytes are the same), and the header current.
- **heal_again** (corpus):
  - Per set: invalid codes healing adds, and "JSON round trip changed the bytes", expected to be none.
  - Idempotence per set, through healing for real: `h(h(m, a), a)` against `h(m, a)` but for fresh ids.
  - Composition per pair: `h(h(m, a), b)` valid and canonical, with the carried facts (above) unchanged where b runs neither fix. Determinism (the same bytes twice) is the unit tests' job: here it would double the run.
  - Its plants as now (a planted part, the swapped shells), plus one planted non-canonical result.
  - The lead's request: the two parts from 2026-12-14's run (trj8_k1-pe-214 #2265, Median_cx-fs01_bicycle #2781) named in the log's idempotence lines. Their `source.model` difference goes with the table.
  - **Its time, one memory-heavy run in one slot.**
    - 2026-12-14's run at t2-persistent-ids 53f4a854 took 4 h 6 min: CHILDREN=2, load 0.9, peak 2.2 GB in the parent and 2.0 GiB a child. That is 25 healings a part: 5 sets once, then 20 pairs of different sets. The 5 pairs of the same set returned at once (`kept`).
    - The new check heals 30 a part: the 5 once, 5 idempotence healings for real, and the 20 compositions. That is 1.2 times the work, about 4 h 55 min at CHILDREN=2. A healing of a healed model has less to fix, so this is an upper bound.
    - To keep it near 4 h: CHILDREN=3, which needs about 6 GiB for the children (inside the 16 GB budget), for about 3 h 20 min where the third child gets a core. The log's environment then says CHILDREN=3.
    - Either way it's one run, so T5 gives it a single slot: 5 h at CHILDREN=2, or 4 h at CHILDREN=3 with margin.
- **Other corpus checks** whose logs may move with HEAL_VERSION's bytes are those that heal: heal_effect and kerne_corpus's healed rows, and anything keyed by the mesh cache. Rerun them one at a time in later slots, as the lead orders.

## What the user should know

- Healing is a step applied to the model as it stands, as in a CAD system. Heal with other options, and the healed model is healed again. To get the file's model back, reload the file.
- In the viewer, turning healing or a fix off takes effect when the model is reloaded. Turning fixes on, or changing the fit, heals what is loaded.
- A healed model saved and loaded again (through JSON, or any of our formats that keep the B-rep) is the same model, byte for byte, with its analysis still paired.
- The analysis no longer keeps the source's p-curves, ranges or whole model. Where a healing replaced a p-curve, the old one is gone from the healed model. The file still has it.
- Healed bytes change (HEAL_VERSION): mesh cache entries keyed by healed models miss once.

## Choices for the lead or the user

Small choices proposed above, listed so they can be objected to:

- `state: 'kept'` stays for the same options, fit and HEAL_VERSION: healing is idempotent, so the shortcut only saves time. The idempotence check bypasses it.
- `edge.givenTolerance`, `vertex.givenTolerance`, `pcurveFrom` and the `turned` bits are kept, reworded as "before this healing", because tess-kerne, the oracle and the viewer read them.
- Healing off with a healed model returns it with its analysis (still true of it), not without one.
- The viewer offers Reload when an option is turned off, rather than reloading at once, so a stray click doesn't lose the view. The viewer agent decides by its own conventions.

None of these seems a close call. If the lead sees one that is, it goes to the user as its own decision.
