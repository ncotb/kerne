# Viewer and CLI parity: the plan

The aim: the same workflow (open a file, tessellate it, apply appearance overrides, export it) with the same capabilities in the viewer (`kerne-gui`) and the CLI, and `stepconv` renamed `kerne-cli`. The gaps are in the appendix. Easy things first, involved ones last. Each step is checked as CLAUDE.md says (tests, planted bugs, docs updated) and committed only when the user says so.

<!--typst-begin-exclude-->
Contents:

* [Before starting](#before-starting)
* [Phase 1: the rename (easy, but touches the most files)](#phase-1-the-rename-easy-but-touches-the-most-files)
* [Phase 2: small alignments (easy; each a few lines and a test)](#phase-2-small-alignments-easy-each-a-few-lines-and-a-test)
* [Phase 3: every input format in kerne-cli (medium)](#phase-3-every-input-format-in-kerne-cli-medium)
* [Phase 4: the target at export, and parts that fail it (involved)](#phase-4-the-target-at-export-and-parts-that-fail-it-involved)
* [Phase 5: appearance overrides in kerne-cli (the most involved)](#phase-5-appearance-overrides-in-kerne-cli-the-most-involved)
* [The check that proves parity](#the-check-that-proves-parity)
* [Order of the decisions](#order-of-the-decisions)
* [Appendix: viewer vs CLI, the differences in the open, tessellate, override, export workflow](#appendix-viewer-vs-cli-the-differences-in-the-open-tessellate-override-export-workflow)
<!--typst-end-exclude-->

## Before starting

1. Finish the message-text work first: the Lead's all-in message, then my merge and R4, R5 and R7. R7 gives the viewer stable keys for its nodes and state as data, which phases 4 and 5 build on. The Lead is also changing `stepconv.ts` (moving it onto the diagnostic codes), so the rename has to wait for that to land.
2. After the 12/10 main merge. The kerne-workers rename is also pending; the two renames go one after the other, not at the same time, so neither merges against the other half-done.
3. Branch: most of this is outside `packages/kerne-gui` (kerne-cli, cad-scene, the corpus checks, scripts, docs), and viewer-refinement is for viewer changes. The user decides: a new branch (for example `cli-parity`) from main after the merge, or widen viewer-refinement.
4. Tell the Lead before the rename, since its corpus checks (`stepconv_corpus.ts`, `backend_speed.ts`, `kerne_models.ts`, `area_occt.ts`, `mesh-cache.ts`) run stepconv.

## Phase 1: the rename (easy, but touches the most files)

First, so that every later CLI change is made under the new name once.

- The command `stepconv` becomes `kerne-cli`: `packages/kerne-cli/bin/stepconv.ts` and the `bin` entry in its `package.json`, the usage text, its error-message prefix (`stepconv: ...`).
- The API: `stepconv()`, `StepconvOptions` and `StepconvSummary` get new names (for example `convert()`, `ConvertOptions`, `ConvertSummary`), with `index.ts` and its callers.
- About 240 mentions in about 30 files: kerne-cli's own sources, tests and README; the corpus checks and their README; `scripts/mcad-catalog.ts` and `npm-check.ts`; `test/round.test.ts`, `mcad-catalog.test.ts`, `spreads.test.ts`; `env.sh`; comments in cad-scene, cad-heal and kerne-gui that point at stepconv; the root README; the diagrams' sources (then `npm run diagrams`).
- The corpus check `stepconv_corpus.ts` and its committed logs get a new name too (the logs' old runs stay as they are, under the new file name).
- Checks: npm test, typecheck, the ASCII and link checks, the corpus check renamed run once, `npm-check` (the staged package's binary runs).

Decision 1 (before this phase), decided by the user: B, subcommands, and no `stepconv` alias.
- B (decided): `kerne-cli` takes subcommands (`kerne-cli convert in.stp -o out.glb`, `kerne-cli step2json in.stp`), with room for the later operations (booleans, healing alone, describing a target); `step2json`'s own command goes too. `kerne-cli` alone or with `--help` lists the subcommands; each has its own `--help`. The API: `convert()`, `ConvertOptions`, `ConvertSummary`, `ConvertRefusal`, and `kerneCli()` the command.
- A (the alternative): `kerne-cli` is today's stepconv as it is (`kerne-cli in.stp -o out.glb`), and `step2json` stays a command of its own.
- The alias (not taken): `stepconv` kept for a while as an alias that warns; it's published on npm, alpha, so dropping it is allowed.

## Phase 2: small alignments (easy; each a few lines and a test)

Each one makes one side do what the other already does.

1. The viewer opens `.p21` files (`formats.ts`'s extensions).
2. Superseded by the target-always plan's decision 1 ([`2026-12-10-target-always-plan.md`](2026-12-10-target-always-plan.md)): the target stays, and tess-kerne's debug switch (kerne-cli's `--keep-failing`, the viewer's keepFailing) sets `keepFailingFaces`, so the faces it keeps are kept and said, not withheld.
3. The viewer's fallback: SMLib as the backend gets tess-kerne as its fallback when the fallback was the default, as kerne-cli does.
4. Superseded by the target-always plan: no `none` target anywhere.
5. The viewer's timeout defaults to the target's (`targetTimeoutMs`: longer under analysis), as kerne-cli's does, with 0 still none. This was already pending (my note on the analysis target).
6. The viewer's ranges match kerne-cli's: any positive deflection (a box to type in as well as the slider), both angles up to 180 degrees.
7. tess-kerne's most triangles per face: `--cap-ceiling` in kerne-cli; in the viewer, a tess-kerne setting with Auto (the device's) as its default.
8. Workers: a viewer setting with Auto (today's count) as its default.
9. Describing a target: the viewer shows `describeTarget`'s text beside the Target setting, as `--describe-target` prints it.

**As built, the viewer's side (viewer-refinement, 2026-12-20):** 1 `.p21` in `formats.ts`; 3 `fallbackFor` (Settings' Backend, `backend=` without `fallback=`, the export's B-rep meshing: a fallback that was the last backend's default becomes the new one's); 5 `timeoutFor` likewise with the target (`defaultTimeout`: analysis's 900 s, else 120; the slider to 1800 s); 6 `typedPast` (typed values past the sliders: any deflection above 0, angles to 180; `angularDeflection=`/`edgeAngularDeflection=` to 180); 7 Settings' **Triangle cap** (Auto the device's, or 1M to 20M; `Meshing.capCeiling` the cap in effect): kerne-cli's `--cap-ceiling` is still to do; 8 Settings' **Workers** (Auto or 1 to the cores, not replayed); 9 **Describe the target...** under Target. Browser checks `fallback and timeout follow`, `meshing typed past the sliders`, `triangle cap setting`, `workers setting`, `describe the target`.

Decision 2 (within this phase): whether the differences that look deliberate stay so: the mesh cache on by default in the viewer and off in kerne-cli; a .gltf's buffer embedded by default in the viewer (a browser can't save two files in one go) and beside it in kerne-cli; kerne-cli's workers uncapped.

**Decided (the user, 2026-12-20):** the mesh cache stays on in the viewer and off in kerne-cli (alternatives: on in both, off in both); a .gltf's buffer embedded by default in both, with an option not to in both (the viewer's Embed box already; kerne-cli's default to change, a flag for the .bin beside it: the lanes'; alternatives: as it was, beside it in both); the viewer's desktop workers uncapped, one less than the cores as kerne-cli's, phones and tablets still at most 3 (alternatives: as it was, kerne-cli capped at 8).

## Phase 3: every input format in kerne-cli (medium)

- One format table for both: the extensions and importers now in the viewer's `formats.ts` and `model-load.ts`'s `importModel`, moved to a library package both use (cad-scene would need the importers as dependencies, so likely a small shared module in kerne-cli that the viewer imports, or a new package).
- kerne-cli reads glTF and GLB (Draco's decoder in Node), a .gltf's buffers from beside it, three.js JSON and 3MF; `--input-format` for standard input.
- This also gives STEP output from mesh input in kerne-cli, which the viewer has.
- Healing and meshing only apply to B-rep parts, so mesh inputs pass through; the options that need B-reps say so when given with mesh input.
- Checks: each format into each format through kerne-cli, against the viewer's export of the same file (see phase 5's check), and the round-trip corpus check.

Optional in this phase: the importers' options in both (`dropDegenerate`, `repairNestedEdges`, 3MF's crease angle), which neither exposes today.

**As built:**
- **The format table:** `@ncotb/importers` (`INPUT_FORMATS`, `formatOf`, `resourcesNamed`, `importModel`), used by kerne-cli convert and the viewer's model worker. Every input format is in kerne-cli: STEP, glTF, GLB, 3MF, STL and OBJ (three.js JSON was removed), with `--input-format`. Mesh input passes through, the B-rep options refused (`needsBrep`), and STEP output from it writes its meshes.
- **The importers' choices,** in both by one name each: `ImportChoices` (`withImportChoices`, `DEFAULT_IMPORT_CHOICES`).
  - kerne-cli: `--no-drop-degenerate`, `--no-repair-nested-edges` (refused with mesh input) and `--crease-angle` (0 to 180 degrees; refused, `needsCreases`, where the input's file gives its normals: STEP, glTF, GLB).
  - The viewer: Settings' **Import** and the address's `dropDegenerate=`, `repairNestedEdges=`, `creaseAngle=`; Mesh again loads the file again where they changed.
- **The viewer's STEP export from a model without B-rep parts** always writes its meshes, as kerne-cli does.
- **The check:** the browser checks `parity with kerne-cli: as1.stp` (a B-rep model, healed) and `: as1.glb` (a mesh model). Each exports every output format (GLB, glTF, 3MF, STL, OBJ with its MTL, STEP) with the dialog's defaults, runs kerne-cli convert on the same file with its defaults, and compares the bytes: the same for every format on both models. `PARITY_PLANT=<format>:<options>` changes one format's options on kerne-cli's side to show it failing.
- **Not built:** the round-trip corpus check named above stays as it was.

## Phase 4: the target at export, and parts that fail it (involved)

Today the viewer meshes under its settings' target (rendering by default) whatever the export, and writes parts that fail it; kerne-cli meshes under the output format's target and writes nothing (exit 4) or leaves the failing parts out.

Decision 3: how the viewer handles the export format's target.
- A: the export dialog shows the target the model was meshed under and, where the format's default differs (3MF: manufacturing), offers to mesh again under it before exporting.
- B: the export uses the meshes as they are, and the dialog warns that the format's target wasn't applied.
- C: kerne-cli's default becomes the user's target only (rendering by default) whatever the format, matching the viewer, and 3MF's manufacturing target is asked for explicitly.
- Decided (the user, 2026-12-23): the output format only gives a default target, used when the user states none; the user can always set the export's target. The viewer's export dialog has controls for the export meshes' target (defaulting to the format's), and exporting meshes the model again under it where its meshes were made under another target. kerne-cli keeps its `--target` over the format's default as now.
- As built: already so, from the mesh-slots plan (`2026-12-11-mesh-slots-plan.md`, section 5, the viewer's exports): the export dialog's target defaults to the format's (`export-formats.ts`, the same table as kerne-cli's), each part's export mesh taken from its slots that meet it, else the file's, else meshed again with progress shown (`packages/kerne-gui/docs/dev-notes.md`). Left for phase 4: the target control moves from behind "B-rep meshing..." to the dialog's top level, beside the failing-parts option.

Decision 4: what the viewer does with parts that fail the target: refuse the export, leave them out, or write them anyway, as an export option with one of them the default; and whether kerne-cli gets the third (writing them anyway, which it can't today).
- Decided (the user, 2026-12-23): leaving the failing parts out (reported) is the default in both the viewer's export dialog and kerne-cli; refusing the export and writing them anyway are the option's other choices, kerne-cli gaining the third.

The work: the export dialog's target and failing-parts options; the manifold check under manufacturing and analysis at export (kerne-cli's `failingParts`, moved into cad-scene for both); a new kerne-cli flag if decision 4 adds one; tests on both sides.

**As built (phase 4):**
- **cad-scene's `applyFailing`** (`failing.ts`, with `failingParts` and `notManifoldParts` moved from kerne-cli) takes the choice `FailingParts`:
  - `leaveOut`, the default: the failing parts' meshes are left out, each part written without one (glTF a node, STEP its exact geometry, 3MF and STL nothing);
  - `refuse`: nothing is written;
  - `write`: the parts are written with their meshes.
  - `target.partsFailing` gains `meshes`.
- **kerne-cli:** `--failing-parts <leave-out|refuse|write>`, `--all-or-nothing` its `refuse`.
- **The viewer's export dialog:** at its top level, **Target** (each format's by default) and **Parts failing the target**. B-rep meshing... keeps the rest of the meshing. A refused export writes nothing and says why. glTF writes a part whose meshes are left out as a node, as kerne-cli does.
- **The check:** browser check `parity with kerne-cli: target and failing parts`, on bug31292 (#62 failing manufacturing). It exports 3MF with each choice and GLB with the target set to manufacturing, and gets the same bytes as kerne-cli's `--failing-parts` and `--manufacturing`; refused on both sides.

## Phase 5: appearance overrides in kerne-cli (the most involved)

1. Stable keys for the scene's nodes: from R7 (paths of names and indices, or source ids), the same in the viewer and kerne-cli for the same file.
2. An appearance file: JSON, the overrides by node key (hidden, transparent and alpha, reveal; triangle edges kept but warned of as unwritable), versioned.
3. Applying it to a scene for export moves into the library: today's `export-shown.ts` works from the viewer's node model and scene graph, so it's rewritten to work from the scene and the overrides alone, and the viewer then uses that too.
4. The viewer: Save Appearance... and Open Appearance... (or the file chosen in Export).
5. kerne-cli: `--appearance <file>`, and simple flags for the common case: `--hide <key>`, `--only <key>` (export a subset).
6. The viewer: "Copy as kerne-cli command": the command line that makes the same export with the same settings (and the appearance file saved beside it).

Decision 5: the node key (names, indices or source ids, and what happens when a file has two siblings of one name), and the appearance file's format.
- Decided (the user, 2026-12-23): a node is named either by its persistent id or by a path of names (an index only between same-named siblings), and one appearance file or one kerne-cli run may mix the two. Scene node ids are unique across the scene, but a part's row ids (faces, edges and so on) only within their part, so anything below a part is named by its part's key (id or path) together with the row's id. The appearance file is versioned JSON.

Not part of parity: colour overrides. Neither side has them; adding them would be new work on both.

**As built (phase 5):**
- **The library:** cad-scene's `appearance.ts`.
  - The file: versioned JSON (`APPEARANCE_VERSION` 1), its `model` (name, SHA-256), its `revealAlpha` where not the default, and its overrides in order (`readAppearance`, `writeAppearance`).
  - Keys (`AppearanceKeys`): `#<id>`, the tree nodes an occurrence's, part reference's, component's or part's scene id places, in every instance; or a tree path. Either is followed below a part by its detail's path. Tree paths now escape `#` in names.
  - `appearanceEdits`: the export's overrides and materials, resolved as the viewer's node model does (inheritance, reveal's ghosts).
  - Codes: `appearance.malformed`, `appearance.version`, `appearance.noMatch`, `appearance.firstOfSeveral`, `appearance.unwritable`, and `appearance.otherModel` (`otherModel`) for a file made on another model: another SHA-256, else another name.
- **kerne-cli:** `--appearance` (the whole of the appearance; a file not of this version refused, `appearance`), `--hide` and `--only` (repeatable), `--strict` exiting 3 for a key naming nothing, and `--obj-up`, which the viewer offered and kerne-cli lacked.
- **The viewer:**
  - Its export applies the viewer's hiding through `appearanceEdits` (`export-shown.ts`, its tests unchanged but for codes).
  - File has Save Appearance... and Open Appearance...
  - The export dialog has Copy as kerne-cli command (`cli-command.ts`), which saves the appearance file beside the model where the export applies the viewer's hiding.
- **The checks:** browser checks `parity with kerne-cli: appearance` (as1 with a part hidden and another transparent, then an assembly revealed; GLB and 3MF), `parity with kerne-cli: the copied command` (coarse profile, a healing fix off, the manufacturing target for a GLB with failing parts written, an uncompressed GLB, 3MF colorgroup in cm, OBJ Z up, ASCII STL) and `appearance saved and opened`. Each runs the copied command and gets the same bytes.

## The check that proves parity

Exports are deterministic, so for the same input, settings and appearance file, the viewer and kerne-cli must write the same bytes. A browser check exports from the viewer, runs the command the viewer gives (phase 5's "Copy as kerne-cli command") and compares the files, over each format and a few models (B-rep and mesh, with and without an appearance file). Until phase 5, the same check without the appearance file, from phase 3 on.

## Order of the decisions

1. The command's shape (before phase 1).
2. The deliberate differences (phase 2).
3. The export format's target in the viewer (phase 4).
4. Parts failing the target (phase 4).
5. The node key and the appearance file (phase 5).

## Appendix: viewer vs CLI, the differences in the open, tessellate, override, export workflow

The workflow: open a file, tessellate it, apply zero or more appearance overrides, export it to another file. This compares `stepconv` (`packages/kerne-cli/src/stepconv.ts`) with the viewer's settings, loading and export code (`tessellation.ts`, `ui.ts`, `model-load.ts`, `model-worker.ts`, `export-*.ts`, `appearance-dialog.ts`) as of viewer-refinement 53996bb1, 2026-12-08.

Both use the same importers, the same `tessellateScene` and the same exporters. So the gaps are all in what each one exposes and what it does around those calls. This is from reading the code; none of it was run.

### 1. Opening a file

| | Viewer | CLI |
|---|---|---|
| Input formats | STEP, glTF/GLB, three.js JSON, 3MF | STEP only. Mesh files can't be converted (GLB to 3MF, 3MF to STEP, ...) |
| .gltf with a separate .bin | yes, the .bin is read as a resource | n/a |
| How the format is chosen | by extension: `.stp`, `.step`, `.stpz` (and the mesh formats) | any input is read as STEP. The `.p21` extension is recognised in the CLI but the viewer can't open `.p21` |
| Input sources | file picker, drag and drop, URL or link, demo models | a file path or standard input |

Neither exposes the importers' own options, so both always use the defaults:

- `dropDegenerate`, which drops degenerate triangles from the file's meshes (all importers);
- `repairNestedEdges` (STEP);
- the crease angle that decides sharp shading (3MF).

### 2. Healing

Both expose the same healing controls with the same defaults: healing on or off, each fix by name, and the fit tolerance. Only the forms differ:

- CLI: `--heal-on` and `--heal-off` also accept group names such as `pcurveMissing`, and it rejects contradictory flags.
- Viewer: one checkbox per fix.

### 3. Tessellation

| Setting | Viewer | CLI |
|---|---|---|
| Backend and fallback | same choices | same, but the CLI's default fallback is tess-kerne when the backend is SMLib |
| Profile and the three deflections | yes, as sliders: deflection 0.001 to 10 mm, both angles 1 to 90 degrees | yes, any positive deflection, angles up to 180 degrees |
| Target | rendering, manufacturing, analysis. No "none" (only implied by the debugging switch) | the same three plus `none` |
| Default target | always rendering, whatever the export format | chosen by the output format: 3MF manufacturing, glTF and three.js rendering, STEP none |
| Timeout default under a target | always 120 s. The analysis target's longer limit isn't used | the target's own limit (`targetTimeoutMs`) unless `--timeout` is given |
| Smallest triangle angle (tess-kerne) | yes | yes (`--min-angle`) |
| Keeping faces that would fail (debugging) | yes, and the target is turned off with it | yes, but the target stays on. It's refused together with `--cache` |
| Most triangles per face (tess-kerne) | set from the device: 2M on phones and tablets, tess-kerne's default elsewhere. Not a user setting | not settable: always tess-kerne's default, 10M |
| Workers | automatic, not a setting: cores minus 1, at most 8 on desktops and 3 on handhelds | `-j`, any number, defaulting to cores minus 1 with no cap. `-j 0` runs on the main thread with no timeout |
| Mesh cache | browser storage, on by default, its size from the browser's quota, with a button to clear it | a directory, off by default (`--cache`), size set with `--cache-size` |
| Changing settings and meshing again | yes (Mesh again), before exporting | one run per invocation |

### 4. Appearance overrides (viewer only)

The viewer has per-node overrides for visibility, opacity, triangle edges and reveal. The export option "Apply the viewer's hiding and opacity" writes some of them out:

- Written: hidden parts and assemblies, opacity, and reveal's dimming of everything not revealed.
- Not written: a face hidden inside a part that is still shown, because no format can hide a single face of a placed part. It's warned of and written as shown.
- Not written: triangle edges, also warned of.
- Never written: section planes and the view (camera, styles).
- Colours: there are no colour overrides in the viewer either, so neither side can change colours.
- Choosing parts: the CLI has no way to choose parts, so it can't export a subset. The viewer's only way to export a subset is to hide parts and apply its hiding.

### 5. Exporting

The same in both: the five formats and every format option match one to one:

- edges, curves, double-sided, unlit lines, keep hidden, keep empty, extras;
- glTF compression, Draco bits, instancing, embedding the buffer;
- the 3MF options (colorgroup, assembly as components, open meshes as surfaces);
- STEP's schema and meshes;
- the length unit.

Different:

| | Viewer | CLI |
|---|---|---|
| .gltf buffer default | embedded | a `.bin` beside the file. The viewer asks for a second save for the `.bin` |
| STEP output | from any input: a mesh file's parts are written tessellated | only from STEP input |
| Format chosen by | the dialog | the output's extension, or `--format` |
| Where it writes | a save dialog | a path, or standard output |
| Parts failing the target | exported anyway: their failed faces are left out, the rest of the part written | by default nothing is written and it exits with 4. `--exclude-failing` leaves those parts out. `--strict` exits with 3 if any part failed. The target-always plan's decision 2 makes the CLI's default the viewer's (best effort, exit 0) |
| Mesh not a closed manifold under manufacturing or analysis | not checked at export | fails the part, as in the row above |
| Exporting while meshing | refused until meshing ends | n/a |
| Choices remembered | for the page's session only, not across reloads | none |

### 6. Reporting

- CLI:
  - a text summary (`-v` for everything, `-q` for none);
  - `--summary-json`, and `onSummary` for library callers;
  - exit codes 0 to 4;
  - `--describe-target`, which prints a target's limits.
- Viewer:
  - the status line, the problems dialog, Details and About;
  - the target's warnings listed separately;
  - each failed face's cause;
  - export warnings in the status line.
  - The viewer can't describe a target's limits.

### The gaps that matter most

1. The CLI reads only STEP. The viewer reads all five formats.
2. The default target is chosen differently. The CLI uses the output format's; the viewer always uses rendering. So a 3MF exported from the viewer isn't held to the manufacturing target as stepconv's is.
3. Parts that fail the target are handled differently. The viewer exports what it has. The CLI refuses to write, or leaves those parts out.
4. The viewer has no "none" target and doesn't use the analysis target's longer timeout.
5. The CLI has no appearance overrides and no way to choose parts. The viewer's own overrides are only partly writable.
6. Some settings exist on one side only:
   - workers and the cache size: CLI only;
   - the most triangles per face: set only by the viewer, from the device.
7. The debugging switch differs: the viewer turns the target off with it; the CLI keeps it on.
8. The `.p21` extension: the viewer can't open it.
