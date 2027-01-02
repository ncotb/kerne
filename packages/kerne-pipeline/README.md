# @ncotb/kerne-pipeline

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

A model's work for any host: imported, healed and meshed as a stream of events, meshed again under other settings, its mesh edges found, and exported; and a session's pipeline over it, for a server.

**API reference:** [@ncotb/kerne-pipeline](https://ncotb.github.io/kerne/api/modules/_ncotb_kerne-pipeline.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

<!--typst-begin-exclude-->
Contents:

* [Install](#install)
* [Dependencies](#dependencies)
* [What it is](#what-it-is)
* [A session's pipeline](#a-sessions-pipeline)
* [Blobs](#blobs)
* [On a client](#on-a-client)
* [Usage](#usage)
* [License](#license)
<!--typst-end-exclude-->

## Install

```sh
npm install @ncotb/kerne-pipeline
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

[`@ncotb/cad-scene`](https://www.npmjs.com/package/@ncotb/cad-scene), [`@ncotb/cad-brep`](https://www.npmjs.com/package/@ncotb/cad-brep), [`@ncotb/cad-heal`](https://www.npmjs.com/package/@ncotb/cad-heal), [`@ncotb/importers`](https://www.npmjs.com/package/@ncotb/importers) (and through it every importer), the exporters ([`@ncotb/step-export`](https://www.npmjs.com/package/@ncotb/step-export), [`@ncotb/gltf-export`](https://www.npmjs.com/package/@ncotb/gltf-export), [`@ncotb/3mf-export`](https://www.npmjs.com/package/@ncotb/3mf-export), [`@ncotb/stl-export`](https://www.npmjs.com/package/@ncotb/stl-export), [`@ncotb/obj-export`](https://www.npmjs.com/package/@ncotb/obj-export)), [`@ncotb/kerne-optree`](https://www.npmjs.com/package/@ncotb/kerne-optree), [`@ncotb/kerne-file`](https://www.npmjs.com/package/@ncotb/kerne-file), [`@ncotb/kerne-session`](https://www.npmjs.com/package/@ncotb/kerne-session), [`@ncotb/kerne-workers`](https://www.npmjs.com/package/@ncotb/kerne-workers), [`@ncotb/tess-cache`](https://www.npmjs.com/package/@ncotb/tess-cache) and [`@ncotb/tess-kerne`](https://www.npmjs.com/package/@ncotb/tess-kerne). It imports kerne-workers and tess-cache by their roots, whose export conditions choose their Node or browser builds, so nothing in it names a Node or browser API, except `@ncotb/kerne-pipeline/worker-pipeline`, which is Node's alone (`node:worker_threads`) and which nothing else in the package imports.

## What it is

What the viewer's model worker does, apart from the viewer, so a server runs the same:

- **Loading** (`loadModelIn`): a model imported through `@ncotb/importers`, its scene told first, the parts without a B-rep drawn from the file's meshes, those judged and chosen, the B-rep parts healed (cad-heal) and meshed in the pool, each part's mesh told as it comes, then the end with the diagnostics and what meshed it. `remeshModelIn` meshes the scene again under other settings, keeping what still meets them; `chooseExportMeshes` finds or makes each part's mesh for an export; `exportModel` writes it, as `kerne-cli convert` does.
- **Who holds what** (`handOver`, `takeBack`, `lendMesh`, `restoreMesh`): the B-rep models and the meshes' arrays move to whoever shows them and are lent back for what needs them, one copy, never two; a stand-in is left that throws on any use, so nothing reads what it doesn't hold.
- **Settings** (`TessellationSettings`, `defaultSettings`, and the readers `slotOf`, `thinOf`, `healingOf`, `importChoicesOf`, ...): the meshing, healing and import settings and what the library takes for them.
- **Tessellation**: the pools and the mesh cache the settings ask for, the host giving the pool (its workers and where their modules are found) and the cache's store.
- **Edges** (`findEdges`, `edgesOf`): mesh edges found from triangles, for meshes without their own.
- **The viewer's hiding for an export** (`shownEditsOf`) and **a scene's own hidden placements** as overrides (`hiddenPlacements`).

## A session's pipeline

`createPipeline` is a [kerne-session](https://www.npmjs.com/package/@ncotb/kerne-session) `Pipeline`: the host starts and stops the work a session's effects name, and the pipeline says what the work says.

- **run:** the session's optree run into a scene: its imports' fragments made where they're lacking (`prepareImports`, each source kept in a file loaded or asked of the host's `WorkHost.source`, each file beside it by its name and SHA-256 with `beside` the import's source, every hash checked), then the tree run (kerne-optree's `Executor`), then the parts lacking a mesh meshed. `fresh` (the run after `new`) drops everything held first, as a load does.
- **load:** a file of kerne's own (`file`: one file, packed (`.kzip`) or a text alone, or `{ text, binary? }`, each read by the host) in place of everything held: its text said (`tree`), the parts its fragments list unhealed healed again, its tree run. A file that doesn't open fails the work with kerne-file's code and data as its detail; a text that doesn't parse, with `parse` and the problems, after `tree`.
- **save:** the session's optree written (`SaveRequest`: `name` without its extension, `form` `packed` (the default) or `pair`, `file` what the session records as saved to, `meshes` whether what the last run's meshing gave goes too), with its appearance overrides as records and the anchors of what its operations, records, overrides and selection name (`anchorsToSave`, below), each line naming nodes commented with their first tree paths, and beside saveFile's blobs the last run's scene (`scene/bar`: the structure as clients get it, for a reader to look at without running the tree; its parts' meshes and held blobs name the host's blobs by hash, which the file doesn't hold, and a load reads none of it), with `meshes` each part's kept meshing as one blob (`mesh/<part key>.<slot>.<tag>`: its mesh or the file mesh drawn, measures, file meshes' facts, found edges; the tag the first 16 hex digits of the SHA-256 of the run's `keepParams` and the build that meshed (`buildOf`: the tessellator's name, version and mesh options, as tess-cache's cacheKey takes them, and `RECORDS_VERSION`), so a file saved by one build serves its meshes only to a build that would mesh the same), a part with nothing kept noted (`save.noMesh`, by its key), and every blob of a kind this build doesn't know that the file loaded held, as it was. Its end's detail names the file's blob (a pair's: the text's, and `second` the binary's) and the notes' blob; then `saved` is said. A request that isn't one fails with the code `save`. A load puts each `mesh` blob whose slot and tag are its settings' and its build's in the keep, whole (one that doesn't read is left out), so its run meshes none of those parts and each looks as it did when saved.
- **open:** the source's `files` (each read by the host: a path in a root, an upload), the model the first whose name has a format, the others its resources; `subtree`, a node of its tree alone; `encoding`, a STEP file's.
- **mesh:** the scene meshed again with the session's settings: a run's by running its tree again (the parts left unhealed healed again first), an open's with the B-rep models and file meshes lent back from the pipeline's holder.
- **detect:** mesh edges found on the parts a request names (`parts`, or `on`: `detected`, `bare`, `all`), with the session's detection values.
- **export:** the viewer's export request without `shown`; `applyShown`, the session's overrides applied, with `overrides` (a client's own layer: pairs of a tree path and an override) laid over them for that export alone, a slot the client sets winning over the session's (ignored without `applyShown`; anything but such pairs fails the export with the code `overrides`). Its end's detail names the file's blob (and a second file's, a .gltf's buffer or an OBJ's materials) and its diagnostics' blob.

Between works, an optree's work holds its imports' fragments and the store of their parts, until a load or a fresh run, so an undo of a tree edit imports nothing; and what meshing gave each part (`MeshKeep`, `mesh-keep.ts`: its slot's mesh, measures, file meshes' facts, found edges) by its geometry key, under one set of meshing parameters at a time (`keepParams`: the settings without healing's, the cache's and the import line's choices; another set drops the rest), for every part of every fragment held and the last run's stretched copies, so a run meshes only the parts it lacks. `MeshKeep.bytes` is what it holds. A part a run gives what the keep has for it is `held` in the scene's blob (its model, measures, facts and found edges as blobs, `drawn` an index) and no mesh, held or files event is said for it. A stretch that can't keep a part's B-rep (a shear, an uneven scale) maps the part's mesh: where the part has none yet, it's meshed alone, and the run made again once with the import given a copy of its fragment whose parts concerned have that mesh (`optree-run.ts`); a fragment's own parts are never changed, as the fragments table, a save and the executor's checkpoints share them.

Its settings are the session's laid over `defaults`, which must be the settings the host starts its session with, so a setting nobody set is the same on every side. The settings `hostSettings` names (none by default) are the host's: each taken from `defaults` (unset where they have none) whatever the session's say. A work's pool has the settings' `workers` (`workersOf`: a whole number above 0), else the pipeline's own `workers`; the count changes how fast a work runs, never what it makes, so no key, mesh parameters (`tessParams`) or saved file holds it. One work runs at a time: each start waits for the last to end; a stopped work stops its tessellation's workers and says nothing more.

What the work says goes to the host as work events, in order, with everything that grows with a part put in the host's `BlobStore` and named by its hash, each event listing its hashes in `blobs`:

| Event | Fields | Blobs |
|---|---|---|
| `ran` | `outcomes` (each operation's), `names` (`[operation, offset, limit]` rows in the order they ran), `notes` (what opening sources noted), `rewrites` (inline, below; absent where none) | `outcomes`, `names`, `notes` |
| `tree` | `text` (a load's file's) | |
| `saved` | `file` | |
| `importing` | `progress` | |
| `healing`, `healed` | `parts`, `part` | |
| `scene` | `scene` (each held part's `held`), `edgeParts`, `overrides` (the file's hidden placements) | `scene`, each mesh it names, and the held parts' blobs |
| `slots` | `slots` (the slots each placed part keeps) | |
| `mesh` | `part`, `mesh` (or null), `model`, `measures`, `foundEdges` | `mesh`, `model`, `measures`, `edges` |
| `held` | `part`, `model`, `measures` | `model`, `measures` |
| `files` | `part`, `meshes` (what judging gave each file mesh), `drawn` | `facts`, `edges` |
| `edges` | `part`, `positions` | `edges` |
| `done` | `diagnostics`, `meshing`, `bounds` | `diagnostics` |
| `export-progress` | `done`, `total` | |

A B-rep model's analysis is never sent: the shell volumes go with the measures.

The scene is one blob, which a client joining a session fetches whole before it can show the model's tree: its parts, tree, names and materials, each mesh by its blob's hash and no B-rep model (those come by hash too, when asked for). On three demo models (measured 2026-12-27): `lightarm.stpZ` (2.8 MB file) 0.04 MB, `cr10-printer.stpZ` (9.1 MB) 0.38 MB, `automotive-engine.stpZ` (11.7 MB) 0.18 MB.

## In a worker thread (Node)

`workerPipeline` (`@ncotb/kerne-pipeline/worker-pipeline`, Node only) is the same Pipeline with `createPipeline` in one worker thread, so a server's thread only passes messages: a model's import, healing, judging, encoding and export never stall it. The work's WorkHost is bridged by messages: what it says goes in order; each blob is hashed in the worker and its bytes transferred, then put with that hash (`BlobStore.put`'s third argument), so the host's thread neither hashes nor copies them; a read is answered with its bytes transferred where they own their buffer (so they're detached on the host's side: a host gives bytes it doesn't keep), else copied; a source asked for (`WorkHost.source`) is answered with its bytes transferred, where the host has `source`; the session's optree (as its text), settings, detection values and overrides go to the worker at each start, as they are then. A stop reaches the worker, and nothing the work says after it is passed on; but the work's end can come late, as the worker's heavy steps (a file's import, judging, an export's encoding) run synchronously and see the stop only between them. By default the worker meshes with kerne-workers' `KernePool` and no mesh cache; `setup` names a module that makes `createPipeline`'s options there instead. Should the worker die, the work under way ends failed with the code `workerLost` (`setupFailed` where its setup threw), and the next work starts a new worker, which holds no model until one is opened. `close()` ends it. The messages between the two threads and what each side does with them are `@ncotb/kerne-pipeline/pipeline-port` (`portPipeline` the host's side; `servePipeline`, the worker's, in `@ncotb/kerne-pipeline/pipeline-serve`), which knows nothing of Node, so a browser's worker can hold the pipeline the same way; the session's state a work reads is a snapshot sent at its start, the selection with it.

## Blobs

A model's blob is its B-rep buffer as it is (cad-brep's format). Every other blob is one format, `encodeBlob` and `decodeBlob` (`encodeMesh` and `decodeMesh` for meshes), usable in a browser: `KMB1`, the header's length (32 bits, little-endian), the header as JSON, then each typed array the value holds, each at a multiple of 8 bytes. The header names each array (its path in the value, its type, its length) and holds the rest of the value as JSON, with Maps, Sets and the numbers JSON lacks (NaN, the infinities, -0) marked. Keys are sorted and padding is zero, so the same value gives the same bytes and so the same hash. Decoded arrays are views on the blob's bytes where they're aligned. A big-endian host is refused.

## Imports in an optree

An optree's `import` line (`import-op.ts`) is read by `decodeImport` into `ImportParams` and written back by `encodeImport`, the keys in `IMPORT_KEY_ORDER` and every value equal to its version's default (`IMPORT_DEFAULTS`) left out. Version 1's defaults are written out there rather than read from the packages, so a later change of a default doesn't change what a saved line means. `heal-off` lists every fix that's off, those off by default included. `resources=(("buffer.bin" <sha256>) ...)`, after `sha256`, names the files the source names beside it (a .gltf's buffers, an OBJ's materials) by name and SHA-256, sorted by name, left out where there are none; they are part of the fragment's key, so a changed buffer under an unchanged .gltf is another fragment, and `importSources` opens each by its name and hash, a missing or changed one leaving the import without its source. A line that isn't an import's is `optree.badOperation`, naming its key and what's wrong with it.

What an import makes of its source is a fragment (`fragment.ts`): a scene of its own, read under the line's options, with what it takes taken (`takeOf`: everything, a subtree by its path, the parts only, every definition, or the definitions `only` names with what they place, all placed nowhere; names that match nothing are warned of, `import.namesUnmatched`), healed in the pool, and with edges found on the file meshes of parts without a B-rep whose source gives none (`detectEdges`). Those edges become the meshes' own: `chainEdges` joins the detected segments into polylines in `Mesh.edges` and `edgePositions`, sharp edges `shared` (with their largest dihedral) and boundaries `free`, source null, so selection, measures and exporters see them as edges of the part. A polyline ends where one, or three or more, segments meet on the detection's grid, and closes where every point on it has two. The chaining is linear. Its parts go into a `PartStore`, which keys each part's geometry by its content (SHA-256 of `entryBytes`), so equal geometry is held once. A fragment is kept under `fragmentKey`, a hash of what shapes it and nothing else: the source's hash, the take, healing's, reading's and edge detection's options, the importers' and healing's versions. Not the operation's id, where it's placed, `keep`, or the source's name, URL or size. Wall times (`Part.work`, `Brep.healMs`) are in no fragment, entry or key.

A fragment made again for the same operation takes the earlier one's ids where its nodes match (`carryIds`, by the node matcher in `match.ts`), in tiers, a node matched in one closed to the later ones: 1, by source (a node's kind with its first source's format and id) only where both fragments come from the same source bytes (equal SHA-256s, which `Fragments` keeps per operation: a file's entity numbers, STEP's `#n`, are renumbered on every export, so across two files an equal number says nothing); 2, by the id the file keeps across revisions (cad-scene's `persistentId`: 3MF's production UUIDs, our own files' node ids), by kind; 3, by content, where both fragments' part keys are at hand: a definition whose subtree is unchanged (a part's geometry key; a component's placements' kinds, targets' content and transforms, names left out, so a renamed unchanged subtree still matches), heaviest first, with what it places (children paired by their target's content and transform), then upward, a container more than half of whose children place what more than half of the other's place, as matched, the pairing unique both ways, round by round from the containers of what the last round matched (each matched definition's distinct unmatched containers on each side paired, within a budget of `UPWARD_WORK_PER_NODE` pairs made and children compared per node: past it the pass ends, what it hadn't reached left to tiers 4 and 5, and `upwardEnded` says so); 4, a definition by its kind and name, a placement under its parent as matched by its file's id for the use (`occurrenceId`, STEP's NAUO id), then by its own name (else its target's); 5, a placement by its parent, its target and its transform, exactly equal. A key matches only where it is unique among the unmatched nodes on both sides: nodes alike are never paired by their order in the file, which a revision can change, and a tie matches nothing, since a missed match is better than a wrong one. Each earlier id goes once; the rest get fresh ids from the earlier counter, which only rises, so the stable names later operations hold (`a1.57`) keep naming the same nodes. It returns how many nodes each tier matched, how many took fresh ids, and the earlier ids none took (`lost`, retired), and the same as kerne-optree's `LedgerReport` (`ledger`: each tier's ids, `source`, `persistent`, `content`, `path` and `placement`, the ids lost, and for each lost id the fresh ids of the nodes it tied with in any tier, ascending), which the fragment keeps and its import's outcome says each run that grafts it. It works by sorted keys and typed arrays, linear but for the sorts, its work counted.

**Anchors.** A text saved alone can give the names back. On save, `anchorsToSave` writes an `anchor` record (kerne-optree's) for each node of an import that the tree's operations, its records, or the overrides' and selection's keys name, with its parent and target so a placement's can be matched: a definition's `kind` and `name`; a placement's `kind` (`occurrence`, `partRef`), `name`, `parent` (a name, or `root`), `target` and `t` (its transform); and, where the fragment was made from the bytes its line names, its first source's `format` and `entity` (`anchorsOfFragment`). A name held that no node has now keeps its anchor from before, and an import with no fragment at hand keeps the anchors it had. The session's tree keeps no records, so the pipeline keeps the anchors last read (a load's text) or written (a save's). An import made with no earlier fragment at hand (a text loaded without its binary) is matched against its anchors by the same tiers (`carryAnchors`: by source only where an anchor says one), the anchored numbers going to the nodes they describe and the rest fresh above them.

**Detail anchors.** On save, each detail below a part that an override's or the selection's key holds gets an anchor too, `anchor (a1.6 a1.9) at="faces/face#12" ...` under its first key's names (`detail-anchors.ts`), with the evidence cad-scene's `detailEvidence` writes of it from the import's latest fragment, each part's one job in the pool's workers (`fragmentEvidence` in `details.ts`, or `PipelineOptions.detailEvidence` in its place), the save waiting for them; a held edge's faces get anchors with it (support anchors), so its faces can find it. Every point is in the part's model frame, in millimetres (the B-rep's; not a mesh's floats from its origin). Values read from the model are written as the text writes any number (the shortest digits that read back the same); values computed are rounded to 9 significant digits first, so a last bit that differs between hosts, or between the native and WebAssembly modules, changes no saved byte.

| Key | Of | What |
|---|---|---|
| `tol` | every detail | the looser of its rows' tolerances (a face's own, its vertices' and edges'), at least the part's uncertainty |
| `pid` | a face | its persistent id in its file |
| `surf`, `sh`, `sv` | a face | its surface's kind, a hash of its surface row (kind, reals, ints; a fast path only), its scalar (a plane's offset, a radius, a semi-angle; computed) |
| `nv`, `ne`, `vs` | a face | its counts of vertices and edges, and its first 16 vertices' points in the model's order (its loops in order, each loop's coedges in order, each one's edge's start then end, each vertex once) |
| `in`, `nf` | a face | up to 8 points strictly inside it, and its facing normal at the first (computed) |
| `crv`, `ends`, `mid`, `fs` | an edge | its curve's kind, its ends (start then end; one for an edge closed on one vertex), its middle (computed), its faces' details |
| `p` | a vertex, a point item | its point |
| `crv`, `ends`, `mid`, `item` | a curve item | its curve's kind, its ends and middle (computed), `item=yes` |
| `ch`, `kept` | a mesh-only part's detail | its content's hash, and `kept=yes` where its ids are its file's own and kept |

A detail with nothing fresh to write keeps its anchor as the text had it: its part isn't in the scene (its import suppressed, failed or below the bar), its row isn't there, its job failed, or a run found it lost since (its id no longer says what the key meant; the repair replaces it). An import made from a loaded text's anchors (no binary) from other bytes than the text's line named finds its held details from them (`anchoredDetails`, cad-scene's `matchAnchoredDetails`, or `PipelineOptions.matchAnchored`), said as `ran`'s rewrites and the outcome's `details` as the rewrites above; one made from the bytes the line names keeps every id, no matching. A held detail no anchor keeps is lost with no candidates and counted (`DetailReport.unanchored`); an anchor with a value missing or not of its kind is said (`import.badAnchor`, with the key) and counts so too. A file loaded with its binary matches against its own fragments: the keys' details are theirs until a run says `ran`.

**Rewrites.** When a run makes an import again from other source bytes than those of the last `ran` that said it (so a run stopped before its `ran` moves nothing), the details below its parts that an override's or the selection's key holds are matched (`fragmentDetails` in `details.ts`, or `PipelineOptions.matchDetails` in its place): a part is the earlier one where the node matcher carried its number; one whose geometry key is the same keeps every detail; each other part is one job in the pool's workers under its time limits (cad-scene's `detailMatchJob`: its README), given the earlier model and the earlier mesh the keep holds (copied to the worker, so the store's and the keep's stay as they are; before the run's meshing, so the part has no mesh now), and gives `[part, before, after]` (a part's stable name, a detail such as `faces/face#12`) for each detail found at another id, and for each part with details lost a `DetailReport` in the import's outcome (`details`: the lost, each one's candidates, the held faces the overlap tier couldn't try for want of a mesh, whether its budget ended it, and where its job failed, the error's code, every detail of it lost). `ran` carries, inline, those whose (part, before) an override's or the selection's key holds, ordered by part then before, each once; a detail lost or unmoved is none. They are said whatever started the run; kerne-session keeps them only for an edit's, folding them all at once, so a chain or a swap moves each key once. `prepareImports` makes the fragments a tree's running imports lack, opening each source through the host; `importRunner` grafts a fragment for the executor, or says `optree.notReady` (`notImported`, `noSource`, `failed`). `partsLackingMesh` and `meshModelIn`'s `parts` mesh only what has no mesh yet.

A fragment (`Fragment`) is its scene, each part's store key (`partKeys`), and the parts left `unhealed`. Nothing is kept under a key unless the fragment is what the key says. A cancel keeps nothing: `importFragment` gives undefined, and `prepareImports` stops. Healing B-reps without a pool is refused (`FragmentError` `noPool`), since healing doesn't run on the calling thread. So is healing that fails for the host's reasons (`healingFailed`: a job that threw, such as a module missing, or a build refused; healing reports a part's problems as diagnostics, so a throw isn't the part's). A part's own failure, a trap, stays a `heal.failed` diagnostic. Failures that may pass, a time limit or a lost worker, stay diagnostics too, and their parts are listed in `unhealed`. The fragment is at hand as it is, and `healRest` heals those parts again on request, giving a new fragment with their new keys.

A fragment as bytes (`fragment-bytes.ts`) is one blob of its structure, with each part's geometry (origin, closed, B-rep, file meshes) replaced by its store key. A slot holding one of the part's file meshes is written as that mesh's index; other slot meshes and wall times are left out, and `unhealed` is written only where it lists any, the ledger report only where the fragment has one. `fragmentFrom` reads it back against a store, so `fragmentFrom(fragmentBytes(f), store)` gives `f` back but for what is left out. The store's entries travel on their own: `PartStore.entry` gives an entry's bytes, and `load` decodes them (`decodeEntry`) under a key, checking the key against the bytes' SHA-256 where asked. Bad bytes, a missing part or a wrong key are problems (`fragment-codes.ts`: `fragment.badBytes`, `fragment.partMissing`, `fragment.keyMismatch`), each with a code, data and a message made from the data, never throws.

## kerne's own file

`file.ts` saves and loads kerne's own file: an optree's text with, in the container ([`@ncotb/kerne-file`](https://www.npmjs.com/package/@ncotb/kerne-file)), what its imports made, so loading runs the tree without importing again.

| Blob | Holds |
|---|---|
| `fragment/<fragment key>` | an import's fragment (`fragmentBytes`), its parts named by their keys |
| `part/<geometry key>` | a part's geometry, the part store's entry |
| `source/<sha256>` | an import's source file's bytes, and each of its `resources`' by its own hash, where the import keeps them (`keep=yes`) |

`saveFile(tree, fragments, store, options?)` gives `{ text, blobs, notes }`: the text printed with each type's keys in their order, and for every import in the tree (suppressed and rolled back ones too, so turning one on needs no source) its fragment with its parts, each blob once however many imports share it, and its source where it keeps it (`options.source` gives a source's bytes by its SHA-256). kerne-file's `writeContainer(text, blobs)` makes the packed file of them, `writeContainer(undefined, blobs)` a pair's binary. The notes say what the file lacks: `save.noFragment` (an import never made: loading imports it again), `save.noSource` (a source to keep whose bytes aren't at hand); a pipeline's save with meshes adds `save.noMesh` (a part with no meshing kept).

`loadFile(bytes, options?)` takes `{ packed }` or `{ text, binary? }` and gives the tree with its text's problems, a part store with every part entry, and a `Fragments` table with the fragment of each of the tree's imports the file holds, set as that import's latest. What can't be read is left out with a note (`load.blob`: the archive can't give an entry; `load.part`; `load.fragment`, which also follows from a part that is missing), and the import it served is then made again by `prepareImports`. Only an archive that doesn't open, or a packed file with no text, is the problem returned (kerne-file's). `options.verify` checks each part's bytes against its key. Fragments are looked up by their keys, so a file saved by a build with another importer or healing version serves none of its fragments, and its imports are made again. The result's `container` gives the file's other blobs, for a host to carry into its next save, and `source(sha256)` a kept source's bytes.

`importSources(kept, elsewhere, notes, resource?)` is the `open` that `prepareImports` takes: the kept source first, else what `elsewhere` finds for the import (the file or URL it names), used only where its SHA-256 is the import's; one that has changed is noted (`load.sourceChanged`) and not used. Notes are a code, data and a message from one builder each (`file-codes.ts`).

## On a client

`client-events.ts` (`@ncotb/kerne-pipeline/client-events`, usable in a browser worker) is the way back: `decodeWorkEvent` turns a work event into the event the viewer's model worker says (`ModelEvent`), its blobs fetched together through the host's `fetch` (bytes by hash, a server's `GET /blob/<hash>`) and decoded as views on their bytes; an `EventDecoder` takes them as they come and hands them on in the order pushed, however the fetches end, saying nothing more after one fails (`DecodeError`, by code: `unknownEvent`, `field`, `fetch`). A join's events decode the same way. A part's B-rep model isn't fetched with its event: `mesh` and `held` carry its blob's hash as `modelBlob`, and `fetchPartModel` fetches and opens it when the page needs it (no analysis: the server keeps those). A `files` event has no `back` (a client lends the server nothing), and an export's progress decodes as `export-progress`. A scene's held parts come as `held` (`ClientHeld` by part: `modelBlob`, measures, facts, `drawn`, found edges); `ran` as the outcomes, a kerne-optree `Names` table and the notes; `tree` and `saved` as they are.

## Usage

```ts
import { KernePool } from '@ncotb/kerne-workers';
import { FileStore } from '@ncotb/tess-cache';
import { createPipeline, defaultSettings, Tessellation } from '@ncotb/kerne-pipeline';
import { Session } from '@ncotb/kerne-session';

const defaults = defaultSettings('medium');
const session = new Session({ settings: { ...defaults } });
const pipeline = createPipeline({
  tessellation: new Tessellation({ pool: (opts) => new KernePool(opts), store: async () => new FileStore({ dir }) }),
  workers: 7, defaults,
});
// For each effect a command gives: pipeline.start(effect, host) for a start, pipeline.stop(work) for a stop; the
// host's say reports to the session, and the end goes to session.end.
```

## License

AGPL-3.0-only. See [LICENSE](https://github.com/ncotb/kerne/blob/main/LICENSE).
