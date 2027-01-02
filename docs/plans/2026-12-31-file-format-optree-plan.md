# kerne's own file format and the operation tree: architecture and work plan

Every decision in "Decisions" is made; each says what was not taken.

## What is asked

- **Importing and loading told apart.** Reading STEP, 3MF, glTF, STL, OBJ (and PLY when it has an importer) is an import. Loading opens a file in kerne's own format; saving writes the scene in memory and its operation tree to one.
- **The format:** an extensible container holding the scene exactly (its structure, each part's B-rep model and analysis buffers), meshes only for parts with no B-rep model unless the user asks for all of them, the appearance overrides, and the operation tree.
- **The operation tree (optree):** an ordered tree whose leaves are operations that build the scene and whose inner nodes only group them, run in depth-first order. First operation types: import, rename, remove, instantiate, reparent, move, stretch.
- **The viewer:** the tree panel split in two, the optree above the scene tree; a rollback bar; edit, suppress, delete, rename, cut, copy, paste, group and ungroup on every optree node; dragging to reorder; one Import... action in place of Open file..., Open File Subtree... and Load Demo or URL...; mesh edge detection and Save original as import options.
- **Outside the optree and the file:** viewer settings, the View menu, selection, section planes, the camera, and the export, load and save actions themselves. Appearance overrides are in the file and not in the optree.
- **The optree as text:** plain ASCII, one line per node, so that git shows readable differences.

## What the code gives today

- **Nothing edits a scene's structure.** The session's only scene-changing command is `open`, which replaces everything; undoing it imports and meshes the earlier source from the start. cad-scene has builders (`SceneBuilder`, `appendScene`, `subScene`, `rigidPlacements`) and no rename, remove, reparent or set-transform.
- **Identity.** Every node (component, occurrence, part reference, part, material, layer) has a numeric id from one counter per scene, never reused. Cross-references inside the scene are array indices. `appendScene` offsets the appended scene's ids, so an id depends on what was in the scene before. The session's overrides and selection are keyed by tree paths (names, with `name:k` for the k-th sibling of a name), which change meaning when a sibling is added, removed or renamed.
- **Binary forms exist.** A B-rep model and its analysis are each one flat, versioned buffer (cad-brep). kerne-pipeline encodes any value with typed arrays as a blob with the same bytes for the same value (`encodeBlob`), and already sends a scene to a server's clients as a small scene blob naming mesh and model blobs by SHA-256.
- **Meshing is all or nothing** for a scene: there is no job that meshes only the parts that lack a mesh.
- **Healing** runs in the viewer and the server during meshing, replacing a part's model with the healed one and keeping in the analysis what it replaced, so a healed model can be healed again under other options without its source file.
- **Stretch** exists only as a side effect of import (`rigidPlacements`): a part copied per distinct mirror, scale or shear. The copy keeps its B-rep model only under a similarity (a mirror or an even scale); under any other stretch the model is dropped with an error diagnostic and only the meshes are mapped.
- **Mesh edge detection** is a View panel; its results are lines in the viewer, never part of the scene. **Save original** keeps no bytes: it reads the file again and compares its hash.
- **Import options** (drop degenerate triangles, repair nested edges, crease angle, STEP text encoding) and healing's are in Settings today, beside the meshing settings.

## Weak points and omissions in the ideas, and how the plan resolves them

1. **Operations need references that survive re-running.** Neither the scene's numeric ids (they depend on what ran before) nor tree paths (they depend on siblings and names) do. Resolution: ids scoped by the operation that made the node ("Identity").
2. **Three of the import choices (only parts; parts and components; named parts and components) and stretch all produce definitions that are placed nowhere.** The scene's tables can hold them, but nothing shows them and exporters skip them. Resolution: unplaced definitions are legal and the scene tree gets a Definitions section.
3. **An import "parented at an occurrence" can only mean its component.** An occurrence is a placement of a component; children belong to the component, so what is added there appears under every placement of it. The import's target is therefore a component, or the root.
4. **No operation makes an empty component,** so a user cannot make a new sub-assembly to reparent things into. Resolution: an operation type of its own, `component`.
5. **Stretch as stated makes a copy nothing uses.** Resolution: `stretch` may also name the part references to switch to the copy, and `retarget` does that switch for any placement and definition. Its B-rep limit above stays: a shear or uneven scale leaves a part of meshes only.
6. **Reparent keeping the world position is ambiguous** when the parent is placed several times. Resolution: the viewer computes the new local transform for the placement the user acted on, and the operation stores that transform; the operation itself is "move this node under that component with this local transform".
7. **Remove of a part or component** must say what happens to its placements. Resolution: it removes them too; a definition is never removed just because its last placement went.
8. **The stored scene and the optree can disagree** (text edited by hand, a git checkout of the text beside an older binary, a source file that changed). Resolution: the text is what the scene is made from; everything in the binary is found by a key computed from the text, so stale entries are simply not found ("The file").
9. **An import's source can be missing or changed when it is run again.** Resolution: an import's result is kept in the binary and reused while the operation's line and the source's hash are unchanged; the source's bytes are kept there too when the import says so (this is what "save original" becomes).
10. **Healing changes scene data but is a viewer setting.** If the file holds healed models, the options that made them are part of how the scene was made. Resolution: healing's and the importer's options move from Settings into the import operation. Meshing settings stay the viewer's.
11. **Detected edges must enter the scene** to be saved and to be an import's result. Resolution (the user's choice, over a separate array of segments the viewer alone would draw): they are real edges of the part, chained into polylines and written into the imported file meshes as `Mesh.edges` with no source (which is how the scene marks an edge derived from a mesh), so selection, measuring and the exporters see them; the View panel and its on-demand Detect go.
12. **Operations can fail** (a reference to a node an earlier edit no longer makes). The optree needs a state per node (done, failed with a diagnostic, suppressed, below the rollback bar) and a rule: a failed operation does nothing and the ones after it still run.
13. **Moving an operation down is limited too,** not only up: it may not pass an operation that needs what it makes. Deleting or suppressing an operation others need is allowed and leaves them failed, as a feature tree does.
14. **Missing actions:** New (an empty scene: imports now add), Save As, a mark for unsaved changes and a question before leaving them.
15. **Undo.** The session's undo stack takes optree edits (cheap: the optree is small) in place of `open`. Loading a file empties both stacks.
16. **A browser saves one file at a time,** which matters to the text-beside-binary idea (decision 4).
17. **Other entry points must follow:** links (`?model=`), dropped files, the server and its clients, recordings, and the CLI, which is to have about the viewer's features.

## Architecture

### Layers

| Layer | Package | What |
|---|---|---|
| Scene edits | `cad-scene` | unplaced definitions; node lookup by id; `rename`, `remove`, `addOccurrence`/`addPartRef` by id, `reparent`, `setTransform`, `stretchPart` (out of `rigid.ts`), `graft` (a fragment into a scene under a component, returning the id map) |
| The optree | new, `kerne-optree`, no runtime dependencies beyond cad-scene | the tree, operation types and their registry, the text language (parser and canonical printer), references and dependency analysis, the executor |
| Importing as an operation | `kerne-pipeline` | a source into an import fragment (options, what to take, edges detected, healed); the part store; meshing only the parts that lack a mesh |
| The file | new, `kerne-file` | the container (reading, writing, packing), blob kinds, what a save includes |
| The session | `kerne-session` | the optree and rollback position in `Shared`; commands that edit it; undo; the server and clients |
| Entry points | `kerne-cli`, `kerne-gui` | convert to and from the format, run, pack; the optree pane, Import..., New, Load, Save |

### Identity

- Every optree node has an **operation id**: a short token unique in the file, given when the node is made from a counter the text holds, so never reused (`a1`, `a2`, ...; groups `g<n>`). Moving or editing a node keeps its id; a pasted copy gets a new one.
- Every scene node has a **stable name**: the id of the operation that made it and a number within that operation, written `a1.57`. An import numbers its fragment's nodes in the fixed order `giveSceneIds` uses; `instantiate` makes `a7.1`; `stretch` makes its part `a9.1`.
- The scene in memory keeps its numeric ids and indices; the executor holds the table between them and stable names. Operations, appearance overrides and the session's selection refer to stable names.
- **When an import runs again** (its options edited, its source replaced by a newer file) and its earlier fragment is at hand, the new fragment's nodes take the earlier numbers where they match, by source ids first (a STEP instance, a glTF node) and then by path; the rest get fresh numbers. Later operations whose references no longer resolve fail visibly.

### Evaluating the optree

The scene splits into a light part and a heavy part. The structure (components, occurrences, part references, names, transforms) is small even for a large assembly. The geometry (B-rep models, analyses, meshes) is large, and of the first operations only import and stretch make any. So:

- **The part store** holds every part's geometry, keyed by content. The scene's parts point into it. Geometry is never copied or undone; a part no enabled operation places is merely not in the scene.
- **An import's result is a fragment**: a small scene of its own, kept (and saved) under a key made from the operation's canonical line and its source's hash. Running an import whose key is known is a graft of the fragment: no parsing, healing or meshing.
- **The executor replays** operations over the structure only. It keeps checkpoints (copies of the structure, sharing parts) after each import and every so many cheap operations. Dragging the rollback bar takes the nearest checkpoint above and replays to the bar; editing an operation drops the checkpoints below it and replays from there.
- **The viewer is given the difference** between the scene before and after, by stable names: nodes added, removed, moved, renamed. It builds or drops only those, and asks for meshes only for parts that have none (kept by content, so rolling back and forward meshes nothing twice).

Step 0 measures the costs this rests on (copying and grafting the structure of the largest demo assemblies) and sets the checkpoint spacing.

**Measured** (step 0; host: Apple M4, 10 cores, 24 GiB, Node 26.13.1, lowpowermode 0, on AC, load 3.1; medians):

| Structure | Placements | A structure copy | A run of an import and 39 renames, from nothing | The bar moved one operation |
|---|---|---|---|---|
| ftc-23511-decode | 1,877 | 0.3 ms | 2.0 ms | 0.5 ms |
| ender3-printer | 295 | 0.9 ms | 2.9 ms | 0.8 ms |
| synthetic: 2,000 components of 100 part references | 202,000 | 46 ms | 217 ms | 59 ms |

The demos' structures are small, so the cost is the copy's, linear in the placements: a bar move is about one copy. A checkpoint after each import and stretch, every 32 operations and at the end, 16 kept, is the executor's default; nothing here asks for another spacing.

A fragment's and the part store's sizes (imports with healing off, so no analyses; the same host):

| Source | File | Parts | Models in memory | The part store's entries, as saved | The fragment, as saved |
|---|---|---|---|---|---|
| ender3-printer | 9.3 MB | 99 | 9.0 MB | 9.0 MB | 0.96 MB |
| ftc-23511-decode | 21.2 MB | 482 | 48.5 MB | 48.6 MB | 1.34 MB |
| sit-stand-ap242 | 8.6 MB | 45 | 9.5 MB | 9.5 MB | 0.23 MB |

The part store holds each part's geometry itself, not a copy: it adds no memory beside the scene's, and a saved file's parts are the models' size (before the container's compression). A fragment is the structure alone, a few percent of that.

### Operation types

Each type registers: its parameters (parsed and printed), what it reads, makes and removes (for the dependency rules), and its run on a scene. A type this build does not know is kept as its text and shown as failed.

| Operation | Parameters | Makes |
|---|---|---|
| `import` | the source (name or URL, size, SHA-256); the importer's and healing's options; edge detection's angle and weld tolerance (applied to parts whose source gives no edges); what to take (everything, a subtree by the source's own path, parts only, parts and components, named parts and components with what they need); the component it goes under, or the root, and a placement; whether the source's bytes are kept | the fragment's nodes |
| `component` | a name | an empty component |
| `instantiate` | a component or part; the component it goes under, or the root; a placement; a name | an occurrence or part reference |
| `rename` | a node; the name | |
| `remove` | a node (a definition takes its placements with it) | |
| `reparent` | an occurrence or part reference; the component it goes under, or the root; its placement there | |
| `move` | an occurrence or part reference; its placement (whole, not a difference, so running it twice changes nothing) | |
| `stretch` | a part; the stretch (mirror, scale, or a 3 by 3 matrix); the part references to switch to the copy | a part |
| `retarget` | a part reference and the part it is to place, or an occurrence and the component it is to place (refused where the component would come to contain itself); the placement keeps its id, name, transform and overrides | |

The structural operations' lines are in `packages/kerne-optree/README.md`. The import's line, defined in kerne-pipeline beside the settings it takes over:

```
import a1 "bracket.step" [url="https://..."] size=<bytes> sha256=<hex>
  [subtree="<path in the source>" | take=parts | take=definitions | only=("<name>" ...)]
  [under=<component>] [t=(x y z)] [r=(ax ay az degrees)]
  [heal=off] [heal-off=(<fix> ...)] [heal-fit=<mm>]
  [drop-degenerate=no] [repair-nested-edges=no] [crease=<degrees>] [encoding=<name>]
  [edges=(<angle> <weld>) | edges=off]
  [keep=yes]
```

(One line in the text; folded here.) What is left out is the default, and the defaults are the format version's, fixed in a table in the code: a later change of a default is a new format version, never a silent change in what a saved text means.

**An import's fragment key** is the SHA-256 of the source's hash, the options that shape the fragment (what is taken, healing's, the importer's, edge detection's) in canonical form, and the importer's and healing's versions. It leaves out the operation's id, where the fragment goes (`under`, `t`, `r`), `keep`, the name and the URL: so a copy of an import, or the same import moved or placed elsewhere, grafts the same fragment without importing again.

An operation added from the viewer goes in at the rollback bar.

### The text language

One node per line; groups by `group` and `end` lines with 2-space indentation; one canonical printing (fixed parameter order, shortest numbers that read back the same, strings quoted with escapes for anything outside printable ASCII), so a saved optree changes only in the lines edited. A sketch:

```
kerne 1 next=6
import a1 "bracket.step" size=182734 sha256=9f2c... edges=(30 0.001) keep=yes
group g2 "Left arm"
  instantiate a3 a1.12 t=(0 0 50) name="arm"  # bracket/arm
  -move a4 a3.1 t=(0 10 50) r=(0 0 1 90)  # arm
end
rollback
remove a5 a1.60  # bracket/clamp
appearance a1.57 hidden
```

The language and the structural operations' lines are specified in `packages/kerne-optree/README.md`. A leading `-` marks a suppressed node; the `rollback` line is the bar; a `#` comment ends a line that names scene nodes, giving their tree paths for readers (written on save, never read). Appearance overrides follow the optree as their own lines, keyed by stable names, so they too are diffed.

### The file

- **The text** holds everything authored and small: the optree, the rollback bar, the appearance overrides. It names nothing derived, so it changes only when the user changes something.
- **The binary** is a store of blobs with an index, in kerne-pipeline's blob encoding, each blob with a kind and a key: import fragments (by the key above), parts' models and analyses and file meshes (by content hash), kept sources (by their hash), the scene at the rollback bar (so a reader with no executor can take the scene as it is), and, when the save asks, the slot meshes with the meshing parameters they were made under. Blob kinds are a registry; a kind this build does not know is carried through a save untouched. This is the same content-addressed store the server already serves its clients from.
- **Loading** parses the text, then runs the optree; each import finds its fragment in the binary by key, or else runs from its kept source, or else from the file or URL it names if that still has the recorded hash, or else fails with a diagnostic. With every source kept or reachable the binary can be rebuilt from the text alone; otherwise the binary holds the only copy of what was imported, and the save dialog says so.
- **Wall times are never written.** Healing and meshing record how long they took in the scene (`Part.work`'s spans, `Brep.healMs`); those stay in memory only and may be absent after a load. Nothing saved, hashed or keyed includes them, so the same sources and optree give the same file bytes, and a saved scene compares equal to a fresh import with the times left out.
- **Meshes on load:** parts with a B-rep model are meshed under the viewer's current settings; saved slot meshes are used where their parameters match.

### The session, the server and the CLI

- `Shared` holds the optree and the bar in place of `source`; commands edit the optree (insert, delete, move, change, suppress, group, set the bar) and `load`, `new`, `save`. The host runs the executor and emits scenes as now; clients already fetch only the blobs they lack, so an edit costs a client the new structure and the new parts.
- Undo holds optree edits. Selection and overrides are keyed by stable names.
- `kerne-cli convert` reads and writes the format; `kerne-cli` gains running an optree text to a scene or an export, and packing and unpacking between the file's two forms; `serve` serves a file and saves it.

### The viewer

- **File:** New, Load..., Save, Save As..., Import..., Export..., About..., Settings... Import's dialog holds the file or URL and the demo picker, what to take, where it goes, the importer's and healing's options, edge detection's two values, and Keep the original. Open file..., Open File Subtree..., Load Demo or URL..., Save original..., and View's Mesh edge detection... go. A kept original is saved out from its import's menu.
- **Links and dropped files:** a file in kerne's format is loaded; any other is imported, a link's into a new scene, a dropped one into the scene open.
- **The tree panel:** two panes with a divider that drags. Above, the optree: a row per node with its state, the rollback bar between rows, dragged; the menu (Edit..., Suppress, Delete, Rename, Cut, Copy, Paste, Group, Ungroup); dragging nodes, limited by the dependency rules with a message saying which operation is in the way. Copying a group remaps the references inside it to the copies.
- **The scene tree** below gains Definitions, and the actions that make operations: Rename, Remove, Instantiate..., Move... (numbers first; a manipulator in the view is backlog), Reparent (a dialog first, dragging later), Stretch...
- **Recordings** record optree edits and loads; the browser and client checks' own recordings are remade.

## Decisions

Each goes to the user in turn with its alternatives.

1. **How the optree is evaluated. Decided: replay** over the structure with kept import fragments and checkpoints. Not taken: forward and reverse differences per operation (every type needing an inverse, and an edit in the middle running what follows again anyway); running everything again.
2. **Unplaced definitions. Decided: legal** in the scene and shown under a Definitions section of the scene tree. Not taken: every imported part and component given a placement at the root.
3. **References in the text. Decided: stable names** (`a1.57`), each line ending in a comment giving the tree paths of the nodes it names, as of that point in the optree. The comment is written on save and ignored on reading; a rename therefore changes the comments of the lines that refer through the renamed node. Not taken: stable names alone; tree paths as the reference (broken or retargeted by an earlier rename).
4. **The container on disk. Decided: both forms,** the same content: one packed file (a zip of the text, byte for byte, and the blobs; the viewer's default) and the pair, a text file with a binary file beside it (for git). Save As offers either, Load takes either, `kerne-cli` packs and unpacks. The names: the packed file `.kzip`, the pair's text `.kops` and its binary `.kscn`. Not taken: the pair alone (two downloads a save where a browser cannot write files in place); the packed file alone (no differences in git).
5. **Healing and the importer's options. Decided: parameters of `import`,** out of Settings; the import dialog can keep the values given as the defaults for new imports. Not taken: a `heal` operation of its own; viewer settings with the file holding unhealed models.
6. **"Save original" as an import option. Decided: the source's bytes kept in the file,** off by default; a kept original is saved out from its import's menu. An import whose source is neither kept nor reachable still loads from its kept fragment and cannot be run again under other options, which its row says. Not taken: on by default; on for local files only; a copy written to disk at import.
7. **The text's syntax. Decided: command lines** as sketched (the operation, its id, what it acts on, `key=value` parameters, one bracket form for lists). Not taken: one JSON object per line.
8. **The rollback bar and the appearance overrides. Decided: both in the text,** the bar a `rollback` line, the overrides lines after the optree. Not taken: either in the binary (the text alone would not say which scene it holds, and overrides would be lost with a binary rebuilt from sources); the overrides in a text file of their own.
9. **The additions. Decided:** a `component` operation making an empty, unplaced component (the viewer's "new sub-assembly here" adds it and its `instantiate` in a group); `stretch` may name part references to switch to its copy; and a `retarget` operation pointing an existing placement at another definition. Not taken: `instantiate` making the component; stretched copies placed only by hand.
10. **Who builds what. Decided:** the viewer's lane runs the plan, briefing the library lanes for steps 1 to 6 and building the viewer's steps; the work is on the branch `optree`, off main at 0.6.0.

## Steps

Each ends with its tests passing, planted bugs caught and its notes updated.

0. **Measure:** the structure's copy and graft times on the largest demo assemblies; that the same bytes import to the same scene twice (a test, since nothing states it today); fragment and part-store sizes against today's memory.
1. **cad-scene:** unplaced definitions through `validate`, the walkers and the exporters; the edits by id; `graft`; `stretchPart` on its own.
2. **kerne-optree:** the tree, the registry, the nine types over scenes built by hand (import given a ready fragment), the text language with its round trip, dependencies, the executor with checkpoints, failures.
3. **kerne-pipeline:** import to a fragment with the new options and the choices of what to take; detected edges in the meshes; the part store; meshing only what lacks a mesh.
4. **kerne-file:** the container, load and save with every fallback of "Loading", the save options. To settle here: an import made again carries its earlier fragment's numbers to the nodes that match, so a fragment's numbers depend on what the import was before; a file loaded without its binary, its imports run again from their sources, numbers such an import's nodes afresh, and the names the text holds may then name other nodes. Taken up, with references across a revised source in general, in [`2027-01-01-persistent-references-plan.md`](2027-01-01-persistent-references-plan.md). Built: the container (kerne-file), and load and save on it in kerne-pipeline's `file.ts` (fragments, parts, kept sources), which is above both the container and the fragments. Owed, with the session (step 5): the scene at the bar as a blob, slot meshes when a save asks, and the files a kept source names beside it (a .gltf's buffers, an OBJ's materials).
5. **kerne-session:** the optree in `Shared`, the commands, undo, stable names for overrides and selection; the server and the client check. To settle here: meshes made after a run are put on the scene's parts, which a replay makes again from the fragments, so the session gives each part its meshes back from the part store by content; and a stretch that cannot keep a B-rep (a shear, an uneven scale) copies only the meshes its part has when it runs, so its part must be meshed before it runs, or it runs again once it is.
6. **kerne-cli:** convert, run, pack; serve.
7. **The viewer, files:** New, Load, Save, Import and its dialog; the old actions removed; links and drops.
8. **The viewer, the optree pane:** the split, rows and states, the bar, the menu and its dialogs, drag, cut, copy and paste, groups.
9. **The viewer, the scene tree:** Definitions; the actions that make operations.
10. **Recordings, the browser check, the documents and the backlog.**

Steps 1 and 2 need nothing from the others and can start together; 3 and 4 follow 2; 5 follows 3; the viewer's steps follow 5.

## Step 5 in detail

**Built, in kerne-session** (its README, "The optree"): the optree, its file and `unsaved` in `Shared`; the commands `new`, `load`, `edit` (a list of `TreeEdit`, all or none, applied on every side by `applyEdits`) and `save`; undo and redo of edits; overrides and selection keyed by stable names (`a1.3/a1.57`, then a detail's path), gone with the operations deleted; overrides as the text's `appearance` records (`recordsOf`, `overridesOf`); the work kinds `run`, `load` and `save`; `WorkHost.source`, an import's source bytes by name, size and hash. The commands `open`, `detection` and `detect` and the work kinds `open` and `detect` stay until the viewer has moved off them (steps 7 to 9) and go in step 10, so the viewer and its checks keep working meanwhile; a source opened and an optree each take the other's place.

**To build, in kerne-pipeline** (`createPipeline`, the worker pipeline, `client-events.ts`):

- **`run`:** the optree in `host.shared.optree` run into the scene. The pipeline keeps a `Fragments`, a `PartStore` and an `Executor` between works. Imports are prepared first (`prepareImports`, their sources through `importSources` over the loaded file's kept sources and `host.source`), then the executor runs with `importRunner`. It says, in order: `ran` (each operation's outcome with its problem and diagnostics, and the names table, each operation's offset and limit, so a client can turn stable names into scene ids and back; in blobs where they grow with the tree), `scene`, a `mesh`, `held` or `files` event for each part meshed in this run, and `done`.
- **Only what lacks a mesh is meshed.** The pipeline keeps each part's meshes, measures and facts by the part's content key and the meshing parameters, and gives them back to the parts of each new scene; a run after an edit that adds no geometry meshes nothing. The `scene` event's blob names, for each part, what it already has (its mesh, model, measures, file facts, found edges), so no per-part event is said again for a part that is as it was and a joining client still gets everything (the session drops its kept per-part events at each `scene`).
- **A stretch that cannot keep a B-rep** copies the meshes its part has when it runs. To settle in this step: mesh that part before the stretch runs, or run the stretch again once the part is meshed.
- **`load`:** the file's bytes through `host.read` (the packed file, or the text with its binary), `loadFile`, then `{ type: 'tree', text }` with the text as read (its `appearance` lines become the session's overrides), then as a run. A text that does not parse fails the work with the problems as its detail. `healRest` runs once for the parts a fragment lists as unhealed; the `mesh` work runs it too, which is the user's way to ask again.
- **`save`:** `saveFile` on the optree with `recordsOf(host.shared.overrides)` as its records and each line's tree paths as its comment; the request says the form (packed, or the pair) and the name; the bytes go to `host.blobs` and are named in the end's detail as an export's are; `{ type: 'saved', file? }` is said once written. With it, what step 4 left: the scene at the bar as a blob, the slot meshes where the request asks, and the files a kept source names beside it.
- **The worker pipeline** carries the optree to its worker as text.

Then the server (`kerne-cli serve`): `checkLoad`, `WorkHost.source` over its roots and uploads, a way for a client to learn a server-side file's size and hash for an import line, and what it keeps for `Session.trees()`. That is step 6's, with `convert` and `run`.

## Step 7 in detail

**Decided (the user, 2027-01-01): the viewer working alone runs the same pipeline a server does, in a worker, and the page is its client.** Not taken: the page's own load path kept, with an executor, mesh reuse, save and load of its own beside it (today's memory and speed untouched, each step smaller; but run, load and save built and tested twice, and the two modes free to drift apart). The page's own load path (`model-worker.ts`, `LocalSession`) stays, chosen by a switch, until the new one is measured against it on large models (memory held, time to the first mesh and to the last); it goes in step 10.

**The threads of a viewer working alone:**

- **The page:** the session's client (`remote-session.ts`'s `Replica`, as under a server) and the viewer. It holds the files it was given (a picked or dropped file by its name, size and hash; an address) and answers the server's asks for their bytes.
- **The local server, a worker in the connection worker's place:** kerne-session's `Session` with the page its one client, the blobs by hash, the loop that starts and stops work, and `connection.ts`'s `SceneStream`, fed the session's events as under a server, its blobs taken from the store beside it. It says to the page what the connection worker says (`FromConnection`), so the viewer knows no difference. It does no heavy work: a command is answered while a model is imported.
- **The pipeline worker:** `createPipeline` with the viewer's tessellation pool (its workers nested, as the model worker's are), behind the messages `worker-pipeline.ts` already defines (each blob hashed there and transferred; a read and a source answered with bytes transferred), which move to a module without Node so both hosts share them.

**What the page must learn, alone or under a server:**

- The work kinds `run` and `load` make a scene's meshes (`SceneStream`); `tree`, `edited`, `ran` and `saved` reach the session's client; a run's names table turns stable names into the tree's nodes and back.
- Selection and overrides keyed by stable names (`a1.3/a1.57`, then a detail's path) in place of tree paths, in the node model (`pathOf`, `find`), links and states.
- File: New, Load..., Save, Save As..., Import... with its dialog; the old actions gone once the switch is.

**To measure before the old path goes:** the blobs are a second copy of every mesh (encoded, beside the page's decoded arrays), and the pipeline keeps a third (its mesh keep, which is what lets a run mesh only what lacks a mesh). The old path holds one, lent between the page and the worker. Ways to get back to one or two, to choose by the numbers: the store giving a mesh's bytes away once told (made again from the keep if asked again), the keep holding the encoded bytes in place of the arrays, or meshes lent as now.

**First numbers** (2027-01-01, `kerne-gui shot` with and without `?pipeline=1`, back to back, Apple M4, low power mode off, load about 5, so rough): the same parts, faces, meshes, triangles and warnings either way. petc-heater (17 parts, 159k triangles) 11 s and 11 s; so101-arm (85 parts, 1.2M triangles) 37 s the old way, 40 s the new. What differs in kind: the old path shows the scene after the import (1.8 s for so101-arm) and heals and meshes part by part in view; a run heals inside its import, so nothing is shown until every part is healed (25 s).

**Memory** (2027-01-01, same host, load about 5; headless Chrome's whole process tree, resident, sampled every 250 ms; so101-arm, two runs each way, alternating): the old path's peak 3,389 and 3,453 MiB, settled 2,746 and 2,918; the new path's peak 3,327 and 3,443, settled 2,750 and 2,953 (an empty page about 460). No difference beyond the runs' own spread at this size; a model of tens of millions of triangles is still to be measured.

**Built so far** (all under `?pipeline=1`): the messages (`pipeline-port.ts`, `pipeline-serve.ts`); the local server (`local-server.ts`) and the two workers; the stream taking a run's scene in the last one's place and handing the page the run's names; a node's key its placements' stable names (`NodeModel.setNames`), so overrides, the selection and links name nodes as the text does (a tree path in a link still finds its node); a link's model or a `cadViewer` load a new tree with its import alone; File's New, Load..., Save, Save As... (one dialog: the name, packed or a pair) and Import... (files added to the scene), and `cadViewer.scenes` for them; Load Demo or URL... and dropped models added to the scene too, a dropped scene file loaded (asking first where changes would go); the page's title the file's name, marked where changes aren't saved, and closing or reloading the page asking only then; Save writing again where the browser's save dialog last put the scene, without asking (Save As..., another scene, or a download asks again); every override the session's, so the file has them; a run's parts that had their meshes already done at its scene (measures, facts, found edges, models). A run's scene has its sphere (kerne-pipeline), so the camera fits as an open's: as1's picture is the old path's, byte for byte. Tried in a real page: save packed and as a pair, new, load of each, an override through the file, a second import, the title's mark, a dropped scene file and a dropped model.

**Healing is the import's, everywhere:** a run's scene comes once every import is healed, in the viewer working alone and under a server alike; until then the status line says the healing's count (`importing: healed 12 of 85 parts`, the pipeline's `importing` progress with the phase `healing`) and shows healing's spinner. Not taken: the unhealed scene shown first and replaced, and healing at meshing time (an import's result would no longer be healed).

An import of a file that names others beside it (a `.gltf`'s buffers, an OBJ's materials) names them in its line (`resources=`), found among the files given with it or beside its address, and the page gives each when its server asks by its hash.

Import... asks in one dialog (`import-dialog.ts`, its choices and their line in `import-choice.ts`): an address typed or chosen among the demo models, or files picked once it's answered; what to take (everything, one node by its path, the parts alone, the definitions); where it goes (a component's name typed, a position, a turn); healing's switch, fit tolerance and fixes; the importers' choices; mesh edge detection's switch and two values; Keep the original; and whether these become later imports' defaults in the page. A choice the line's reader would refuse is said and the dialog shown again. Open File Subtree... and Load Demo or URL... aren't shown with it. Dropped files and a link's model take the defaults kept.

Save writes in place of the files a scene was loaded from, where the browser gave their handles (picked or dropped in desktop Chrome) and they are every file a save of that name writes: the browser asks once whether the page may write them, and where it may not, or a text was loaded without its binary, Save asks where as the first time.

**Not yet:** in Import's dialog, the component to go under chosen in the tree (step 9) and `only=`'s names; the old actions' removal; the device's limits (the triangle cap) as settings of the pipeline (the workers' count is one: Settings' Workers sets the session's `workers`, which the viewer's own pipeline takes and serve's refuses); memory on a model of tens of millions of triangles; the browser check's cases for all of this (step 10).

**Step 8, built so far** (under `?pipeline=1`): the tree panel split, the optree pane above the scene tree with a divider that drags (`optree-panel.ts`; its rows and the edits its actions make in `optree-rows.ts`). A row per node with its state from the tree and the last run's outcomes (ran, failed with its problem in the tooltip, suppressed, below the bar, not run yet), groups folded by their triangle, the rollback bar a row dragged (at the end: no bar). A click selects, ctrl or cmd adds, shift a range. The menu: Edit... (an import in Import's dialog, with its settings and its source left as it is; any other operation, and an import taking `only=` names, as its line), Suppress or Unsuppress, Delete, Rename... (a group), Cut, Copy, Paste (after the row), Group..., Ungroup. A row dragged moves its node to a gap or into a group; an edit the session would refuse is said in its words (which operation is in the way) and not sent. With the pane focused (a press in it), Delete or Backspace deletes the selection and ctrl or cmd with X, C, V cuts, copies and pastes. `cadViewer.optree` gives the rows, the selection, a row's menu and edits.

One of several selected rows dragged moves them all, together at the place in the tree's order (`movesEdit`).

**Step 8, touch:** a finger drags a selected row (a tap selects one first) and the bar; a drag that begins on a row not selected moves the list (`optree pane touch drags`, with real touches). Not tried on a device.

**Step 9, built so far** (under `?pipeline=1`): a placement's node in the scene tree has an Operations group in its menu, each action an operation put in at the rollback bar (`scene-ops.ts` makes its line by kerne-optree's encoder and checks it by its reader; the dialogs in `scene-op-dialog.ts`): Rename..., Remove, Instantiate... (its definition placed again: a name, the component it goes under, a placement's numbers starting from its own), Move... and Reparent... (numbers), Stretch... (a part: a mirror or a scale along each axis, the placement switched to the copy or not). A Definitions section under the scene tree lists the definitions placed nowhere (`definitions.ts`: the components no occurrence places and the parts no part reference places), shown only where there are any, each with Instantiate..., Rename... and Remove on a click. A node's names for these come from the run (`NodeModel.operationNames`: its placement's, its definition's, and the definition's of the assembly above it).

Retarget... takes the definition's name as text; New Sub-assembly... inserts a group holding a `component` and its `instantiate` (`subAssemblyText`), inside the assembly it was asked on or beside a part.

**Step 9, reparenting in the tree:** an assembly's menu, while nodes are selected that aren't it nor above it, has Reparent N Selected Here: each under its component at the place that keeps it where it is in the world, by the placement acted on (`keptPlace`; `optree reparent selected here`). **Not yet:** the component to go under in the dialogs (Instantiate's, Reparent...'s, Import's) and a retarget's definition chosen in the tree (typed as names today); the other actions on several selected nodes (Remove inserts a line for each, a node under another selected one going with it). (A new sub-assembly in an empty scene is the optree pane's own menu's: no node is there to ask it on.)

**Step 10, built so far:** the browser check's first cases of the viewer as its own server's client (`optree import save load`, `optree edits`, `optree definitions and scene operations`), passing on the dev server and on a build; kerne-gui's dev notes' section on the mode ("The scene as an optree"). Recordings: an optree's edits (an import is one, with the files it read by hash) and scenes (New, a saved scene's load) recorded as `edit` and `scene` events and replayed (`Ui.replayEdit`), a file not given said, or asked for (`askFile`: the page's Replay recording... in a dialog), each run's failed operations recorded (`ran`) and compared at replay; browser checks `optree import dialog`, `optree save in place`, `optree pane drags`, `optree recording`, `optree step import heals`, `optree pane menu and keys`. **Not yet:** the dialog itself tried in a browser (the check drives `askFile`); the checks' own recordings remade; a loaded file saved in place where the browser lets it be written; kerne-gui's README; the old actions (`open`, `detection`, `detect`) and the old load path removed, `?pipeline=1` then the only way.

**Order:** the messages moved out of Node's module (kerne-pipeline); the local server as a class tested in Node with a pipeline of its own; the two workers and the switch; the stream and the client's new events; stable names in the node model; the File actions; links and drops. kerne-cli's serve learns `load`, `save`, `new` and `edit` in step 6, which the viewer under a server waits for.

## Not in this plan

- A manipulator in the view for moving parts; dragging in the scene tree to reparent.
- A B-rep model kept under a shear or uneven scale.
- Operations on geometry (booleans, blends), parameters and expressions, references to faces and edges.
- Merging two people's optree texts beyond what git does with lines.
