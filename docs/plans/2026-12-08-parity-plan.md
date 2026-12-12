# Viewer and CLI parity: the plan

The aim: the same workflow (open a file, tessellate it, apply appearance overrides, export it) with the same capabilities in the viewer (`kerne-gui`) and the CLI, and `stepconv` renamed `kerne-cli`. The gaps are in `2026-12-08-viewer-cli-parity.md`. Easy things first, involved ones last. Each step is checked as CLAUDE.md says (tests, planted bugs, docs updated) and committed only when the user says so.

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

Decision 1 (before this phase): the command's shape.
- A: `kerne-cli` is today's stepconv as it is (`kerne-cli in.stp -o out.glb`), and `step2json` stays a command of its own.
- B: `kerne-cli` takes subcommands (`kerne-cli convert in.stp -o out.glb`, `kerne-cli step2json in.stp`), with room for the later operations (booleans, healing alone, describing a target).
- Also: whether `stepconv` stays for a while as an alias that warns (it's published on npm, alpha, so dropping it is allowed).

## Phase 2: small alignments (easy; each a few lines and a test)

Each one makes one side do what the other already does.

1. The viewer opens `.p21` files (`formats.ts`'s extensions).
2. kerne-cli's `--keep-failing` turns the target off, as the viewer's debugging switch does (otherwise the faces it keeps are withheld unseen under the format's default target).
3. The viewer's fallback: SMLib as the backend gets tess-kerne as its fallback when the fallback was the default, as kerne-cli does.
4. The viewer gets the `none` target (Target: None): settings, address, recordings, the browser check.
5. The viewer's timeout defaults to the target's (`targetTimeoutMs`: longer under analysis), as kerne-cli's does, with 0 still none. This was already pending (my note on the analysis target).
6. The viewer's ranges match kerne-cli's: any positive deflection (a box to type in as well as the slider), both angles up to 180 degrees.
7. tess-kerne's most triangles per face: `--cap-ceiling` in kerne-cli; in the viewer, a tess-kerne setting with Auto (the device's) as its default.
8. Workers: a viewer setting with Auto (today's count) as its default.
9. Describing a target: the viewer shows `describeTarget`'s text beside the Target setting, as `--describe-target` prints it.

Decision 2 (within this phase): whether the differences that look deliberate stay so: the mesh cache on by default in the viewer and off in kerne-cli; a .gltf's buffer embedded by default in the viewer (a browser can't save two files in one go) and beside it in kerne-cli; kerne-cli's workers uncapped.

## Phase 3: every input format in kerne-cli (medium)

- One format table for both: the extensions and importers now in the viewer's `formats.ts` and `model-load.ts`'s `importModel`, moved to a library package both use (cad-scene would need the importers as dependencies, so likely a small shared module in kerne-cli that the viewer imports, or a new package).
- kerne-cli reads glTF and GLB (Draco's decoder in Node), a .gltf's buffers from beside it, three.js JSON and 3MF; `--input-format` for standard input.
- This also gives STEP output from mesh input in kerne-cli, which the viewer has.
- Healing and meshing only apply to B-rep parts, so mesh inputs pass through; the options that need B-reps say so when given with mesh input.
- Checks: each format into each format through kerne-cli, against the viewer's export of the same file (see phase 5's check), and the round-trip corpus check.

Optional in this phase: the importers' options in both (`dropDegenerate`, `repairNestedEdges`, 3MF's crease angle), which neither exposes today.

## Phase 4: the target at export, and parts that fail it (involved)

Today the viewer meshes under its settings' target (rendering by default) whatever the export, and writes parts that fail it; kerne-cli meshes under the output format's target and writes nothing (exit 4) or leaves the failing parts out.

Decision 3: how the viewer handles the export format's target.
- A: the export dialog shows the target the model was meshed under and, where the format's default differs (3MF: manufacturing), offers to mesh again under it before exporting.
- B: the export uses the meshes as they are, and the dialog warns that the format's target wasn't applied.
- C: kerne-cli's default becomes the user's target only (rendering by default) whatever the format, matching the viewer, and 3MF's manufacturing target is asked for explicitly.

Decision 4: what the viewer does with parts that fail the target: refuse the export, leave them out, or write them anyway, as an export option with one of them the default; and whether kerne-cli gets the third (writing them anyway, which it can't today).

The work: the export dialog's target and failing-parts options; the manifold check under manufacturing and analysis at export (kerne-cli's `failingParts`, moved into cad-scene for both); a new kerne-cli flag if decision 4 adds one; tests on both sides.

## Phase 5: appearance overrides in kerne-cli (the most involved)

1. Stable keys for the scene's nodes: from R7 (paths of names and indices, or source ids), the same in the viewer and kerne-cli for the same file.
2. An appearance file: JSON, the overrides by node key (hidden, transparent and alpha, reveal; triangle edges kept but warned of as unwritable), versioned.
3. Applying it to a scene for export moves into the library: today's `export-shown.ts` works from the viewer's node model and scene graph, so it's rewritten to work from the scene and the overrides alone, and the viewer then uses that too.
4. The viewer: Save Appearance... and Open Appearance... (or the file chosen in Export).
5. kerne-cli: `--appearance <file>`, and simple flags for the common case: `--hide <key>`, `--only <key>` (export a subset).
6. The viewer: "Copy as kerne-cli command": the command line that makes the same export with the same settings (and the appearance file saved beside it).

Decision 5: the node key (names, indices or source ids, and what happens when a file has two siblings of one name), and the appearance file's format.

Not part of parity: colour overrides. Neither side has them; adding them would be new work on both.

## The check that proves parity

Exports are deterministic, so for the same input, settings and appearance file, the viewer and kerne-cli must write the same bytes. A browser check exports from the viewer, runs the command the viewer gives (phase 5's "Copy as kerne-cli command") and compares the files, over each format and a few models (B-rep and mesh, with and without an appearance file). Until phase 5, the same check without the appearance file, from phase 3 on.

## Order of the decisions

1. The command's shape (before phase 1).
2. The deliberate differences (phase 2).
3. The export format's target in the viewer (phase 4).
4. Parts failing the target (phase 4).
5. The node key and the appearance file (phase 5).
