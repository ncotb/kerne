# Local server

Plan, 2026-12-26. A new mode in which `kerne-cli` serves one CAD session to any number of kerne viewers running as its clients. The server holds the scene and does the work; the clients draw it and send what their users do. The CLI's other subcommands and the viewer on its own (in a page, with its own workers) stay as they are: this is a third way to run them, chosen by the user.

**Finished, 2026-12-31:** every step is built and every decision made (each recorded where it's listed below, with its alternatives). What differs from the text below, which is kept as it was planned:

- Step 1's measurements were taken as they were needed, not all first: the round trip and a scene's telling on the user's Wi-Fi (decisions 3 and 10), blob sizes under gzip, brotli and zstd on one model; meshoptimizer's codecs on thin meshes and a wired LAN weren't measured.
- Step 3: the recorder still records what the user did, not the session's commands (decided 2026-12-30).
- Step 6's check as a client is its own script, `packages/kerne-gui/test/client-check.ts`, not a mode of the browser check.
- Step 8: brotli by `Content-Encoding` alone, `--no-compress` (decision 10).
- Step 9: the undo stack is bounded by its depth (`undoDepth`, 1000); a restore point is a source and its overrides, a few bytes, so it has no memory budget, and the last scene isn't kept in memory to make undoing an open instant.
- Step 9's packaging: `@ncotb/kerne-gui-build`, an optional peer (decision 9).

What isn't built and may be: `docs/backlog.md`, "The server and its clients".

<!--typst-begin-exclude-->
Contents:

* [What it is for](#what-it-is-for)
* [What exists](#what-exists)
* [Design](#design)
* [Steps](#steps)
* [Briefs](#briefs)
* [Step 1's findings](#step-1s-findings)
* [Decisions for the user](#decisions-for-the-user)
* [Not in this plan](#not-in-this-plan)
* [Checks](#checks)
<!--typst-end-exclude-->

## What it is for

- **One user, the server's power:** the native backends' threads, speed and memory (no 4 GB WebAssembly limit: `2026-12-12-native-node-backends-plan.md`), with the viewer's interactive GUI.
- **One user, several views of one scene:** tabs, windows, screens and devices of different kinds (desktop, tablet, phone), all showing the same scene and selection, each with its own camera.
- **Several users editing together,** each seeing the others' changes as they are made.

Out of scope: clients on slow or intermittent connections. A client that loses the server for more than about 100 ms disables itself behind a "connection lost" spinner until it is back.

## What exists

- **The viewer already talks to its model through messages.** The page never imports, heals, meshes or exports: the model worker does (`model-worker.ts`), told by four messages (`load`, `remesh`, `cancel`, `export`) and answering with a stream of `ModelEvent`s (`importing`, `scene`, `healing`, `healed`, `mesh`, `files`, `held`, `slots`, `edges`, `done`) and export answers. That seam is where a server fits: a client is a page whose model worker is somewhere else.
- **The page already works without a part's B-rep model.** Models and analyses are lent back to the worker during Mesh again and exports, and Details, the tree's detail and the problems dialog cope with a model that isn't there.
- **What users do is already written down as events.** `recorder.ts` records selections (by tree path), appearance overrides (by path), control changes, loads, edge detection and export meshing, and replays them through the same operations. Its vocabulary is most of the event types this plan needs.
- **Appearance overrides live in the viewer,** not the scene: `NodeModel`'s overrides by tree path (`model.ts`), applied to exports through cad-scene's `appearanceEdits` (`export-shown.ts`), which is also what `kerne-cli convert --appearance` does with a saved appearance.
- **The pipeline is written twice.** The viewer's is `model-load.ts`, `tessellation.ts` and `export-model.ts`, on the browser builds of kerne-workers and tess-cache (IndexedDB); the CLI's is `convert.ts`. A server needs the viewer's pipeline (incremental, cancellable, mesh slots, Mesh again) running in Node.
- **Serving:** the viewer's dev server (`kerne-gui start`) has a content root, a LAN mode that is always https (`withLanHttps`, a self-signed certificate unless mkcert's is asked for) and the cross-origin isolation headers; `content-listing.json` lists a root's files for the Load dialog. `vite build` makes the static viewer.
- **Thin meshes** (`2026-12-25-thin-mesh-plan.md`): a rendering mesh is 16-bit positions, 2-byte normals and reordered 16- or 32-bit indices, about half the bytes of before, and made for a vertex cache, which also suits meshoptimizer's lossless codecs. `gltf-export` and `gltf-import` already depend on meshoptimizer.
- **Sizes** (`2026-12-10-scene-format-evaluation.md`, three demo models): B-rep plus analysis buffers are 10 to 35 MB where the meshes were 12 to 72 MB before thinning, so about as large as the thin meshes; the B-rep buffers gzip to about a quarter.

## Design

### The session

A server process holds **one session**: one scene, as the viewer holds one model. Its state:

| State | Held by | Sent to clients |
|---|---|---|
| the source: the files opened, the import choices, a sub-tree path | server | their names, sizes and hashes |
| the scene tree: assemblies, placements, parts' names and kinds, materials, units, file metadata | server | whole, at once |
| each part's B-rep model and analysis buffer (healed) | server | on demand (below) |
| each part's mesh slots: rendering, manufacturing, analysis, export, the file's own | server | the one the clients draw (decision 5) |
| measures, face verdicts, records, diagnostics | server | with their part's mesh, and at the end |
| appearance overrides, by tree path | server | all |
| the selection, a set of tree paths | server | all |
| B-rep meshing and healing settings, mesh edge detection's values | server | all |
| the undo and redo stacks | server | what the next undo and redo would be |
| who is connected | server | all |
| camera, sections, rendering and interaction settings, theme, layout, the tree's folds and detail, the pick level, hover, open dialogs | each client | never |

The last row is the rule for everything not listed: what a user looks at and how is the client's own; what the model is, is the server's. Step 1 goes through every control and `cadViewer` method and puts each on one side (the table in the plan then replaces this paragraph).

### One session core, two hosts

The session's logic (the state above, the commands that change it, their checks, their inverses, the snapshot a new client gets) is one module without I/O, in a new package (`@ncotb/kerne-session`). Two hosts run it:

- **the server** (`kerne-cli`), over the network, with the pipeline in Node's workers;
- **the page itself**, when the viewer runs alone: the same core in the page, its transport a function call, the pipeline in the model worker as today.

So the viewer has one code path for overrides, selection and settings, not a standalone one and a client one, the recorder's events and the session's are the same things, and undo and redo come to the standalone viewer too. The cost is a refactor of the viewer before anything new is visible, taken first (decision 2).

### Commands and events

A client sends a **command**: what its user asked for. The server checks it against the current state, applies it, gives the result the next sequence number and sends it to every client, the sender included, as an **event**. Clients apply events in sequence order and nothing else, so every client goes through the same states. A command that no longer makes sense when it arrives (an override on a path the scene lost a moment ago) is answered to its sender alone with a refusal: a code and data, as diagnostics are.

Clients don't apply their own commands ahead of the server (decision 3): on a local network the round trip is a few milliseconds, and without it there is nothing to roll back.

| Command | Event(s) | Undoable |
|---|---|---|
| `open`: files (the server's, or uploaded) with import choices and a sub-tree; replaces the scene | `opened` (the source), then the work events below | yes, as a restore point |
| `settings`: meshing or healing settings changed (several at once: a folder's defaults button) | `settings` | yes |
| `mesh`: Mesh again with the current settings | `meshing`, then the work events | no (it changes no state a user set; undoing `settings` and meshing again does it) |
| `cancel`: stop the work under way | `cancelled` | no |
| `appearance`: overrides set or removed on any number of paths (Hide others is one command) | `appearance`, with the overrides before | yes |
| `select`: paths added, removed, or the whole set replaced | `selection` | no |
| `detection`: mesh edge detection's values; `detect`: a run | `detection`; `edges` per part | values yes; a run as `mesh` |
| `export`: format, options, meshing, a sub-tree, whether the overrides apply | `exporting`, progress, `exported` (to all: who, what; the file to the asker) | no |
| `undo`, `redo` | the inverse's own event (`appearance`, `settings`, ...), marked as an undo | - |

**Work events** are what the server's pipeline says as it goes, today's `ModelEvent`s: `importing`, `scene`, `healing`, `healed`, `mesh`, `files`, `slots`, `edges`, `done`. They are in the same numbered stream, so a client sees "part 12's mesh arrived" and "part 12 hidden" in the order they happened. They carry no large data: a mesh event names its data by hash (below).

Events carry the user and client that caused them, so a client can show who did what. Every Nth event carries a **digest** of the small state (overrides, selection, settings, the scene's and meshes' hashes), which each client compares with its own: a client that differs says so and joins again. It is the check that the "same states" claim above is true, in tests and in use.

### Undo and redo

- **Never by rewriting the stream.** An undo is a command; the server applies the undone command's inverse and sends it as a new event. Clients need no undo logic.
- **Each undoable event records what it replaced:** the overrides that were on the paths it touched, the settings' old values. That is its inverse.
- **`open` is a restore point,** not an inverse: the source, its choices, the overrides, selection and settings as they were. Undoing an open opens the old source again; the mesh cache makes that mostly a matter of reading the file. The server may keep the last scene in memory under a budget to make it instant (a small choice, measured in step 9).
- **Later B-rep edits** (booleans, blends: the project's scope) fit the same way. A part's model is an immutable buffer, so an edit replaces a part and the undo entry keeps the old buffer (shared, not copied), under a memory budget; nothing in this design assumes an operation has a cheap inverse.
- **One stack for the session** (decision 4): anyone's undo takes back the last undoable change, whoever made it, so an undo is always well defined and needs no rule for changes others made since. Each event names who undid what.
- **The selection is not on the stack:** an undo steps over selection changes, so it always changes the model. But a command that changes something and clears the selection after (Hide selected, Make transparent) records the selection it cleared with what it replaced, and its undo brings both back.
- Work under way is cancelled by an undo that changes what is being made (settings, open), as a new `settings` or `open` does.

### Overrides: shared and a client's own

Each appearance override (hidden, shown, opacity, reveal, triangle edges) is in one of two layers. The shared layer is the session's, changed by `appearance` commands and seen by every client. A client's own layer never leaves it, except with an export. A client draws the shared layer with its own over it: where both set the same property of a node, its own wins there.

- **Which layer a change goes to:** Override Appearance... has a Shared box, off by default; everything else that changes appearance (Hide selected, Hide others, Show others, Show all, Make transparent, Restore opacity, the context menus, Open Appearance, `cadViewer.hide`, `show`, `showAll`, `apply`) changes the client's own layer.
- **Undo:** a client keeps the history of its own layer's changes, each marked with the session's event number it followed. Its Undo takes back the newer of its own last change and the session's last shared one (the session says the event number of the change its undo would take back); Redo the same way. So two clients' Undo can differ.
- **Export as shown and Save Appearance** write what the client sees: the client sends its own layer with the export's request, and the server lays it over the shared one for that export alone.
- **The selection stays shared,** so a client's own Hide selected still clears everyone's selection.
- **A client's own layer is kept for the page's life** (and a rejoin); a reload starts without it.
- **The standalone viewer** has one client, so one layer: the box isn't shown, and everything is as it is.

### Joining

A new client is never sent history. The server makes, from its state at sequence number N, the short list of events that builds it: `opened`, `scene`, `settings`, `detection`, each part's current `mesh` (and `edges`, `files`), `appearance` (all overrides in one), `selection`, then `done` or, with work under way, what is still to come. Then the live stream from N+1. A join during a load is the same thing: the parts meshed so far, then the rest as they arrive.

A client that was disconnected joins again the same way. Because large data is named by hash and the client keeps what it has, a rejoin after a blink fetches nothing but the small events.

### Large data by hash, over HTTP

The event stream (a WebSocket) carries only small JSON. Everything large is a **blob** named by its SHA-256 and fetched with a plain `GET /blob/<hash>`: a part's mesh arrays, a part's B-rep model, its analysis, the scene tree where it's big, an export's file.

- A 100 MB mesh never blocks the event stream; blobs come several at once, and a client fetches only what it shows.
- The browser's HTTP cache and the client's own keep them: immutable by construction. A second tab, a rejoin, or Mesh again with settings that give a part the same mesh fetches nothing.
- Compression is HTTP's (`Content-Encoding`), decoded by the browser off the page's thread, with no codec of ours in the stream.
- The same blob, encoded once, serves every client.

### What clients are sent of the scene

- **The tree: whole, at once,** with names, kinds, placements, materials, units and metadata, as today's `scene` event (which already comes without the parts' models).
- **Meshes: only what is drawn,** which is the shared target's mesh at the shared profile, for every client (decisions 5 and 11). The other slots' meshes stay on the server. Measures and face verdicts come with the mesh, so failed faces, Details' areas and the problems dialog work without the other slots.
- **B-rep models: on demand, per part** (decision 6). The client fetches a part's model blob the first time something needs it: the tree's detail opened on the part (faces' and edges' kinds and names), Details on one of its nodes, its node's problems, mesh-made edges. The reasons: models and analyses together are about as many bytes as the thin meshes, so sending all of them doubles a join for the sake of Details on a few parts; a phone would hold what it never shows; and the viewer already runs with models absent. Against: the first Details on a part waits for a fetch (a few MB, tens of milliseconds on a local network), and a few viewer features that scan every model (Select by ID over faces, a top node's problems) need either all models or the server's answer. Step 1 lists those; the plan is to answer them on the server (a `find` request) and never to need all models on a client. A client on the server's own machine may fetch the rest while idle (a small choice).
- **Clients of different kinds: one shared profile** (decision 11, (a)): every client is sent the meshes the shared settings ask for, so all see the same meshes, failed faces and measures; what follows is the alternative, left for later with a client's own choice of what it looks at. A part has one rendering slot, and the meshing settings, the profile among them, are shared, so as planned so far a phone is sent the meshes a desktop asked for (the standalone viewer gives a phone the coarse profile and a desktop medium). The alternative is a **display profile per client**: the server keeps a rendering mesh per part for each profile a connected client asks for, made on demand through the mesh cache, and each client fetches its own. Where they are kept is part of the decision: beside the scene, in a table of the server's own by part and profile (cad-scene's `Part` unchanged, exports and the other targets reading the shared settings' slot as today), or as more slots in `Part`. What it costs: the server meshes each part once per profile in use and holds each; and the clients no longer see quite the same thing: a face may fail at one profile and not another, so failed faces, measures and a part's verdict can differ between a phone and a desktop, while paths, ids, the selection and the overrides stay the same on all.
- **Analysis buffers: not sent,** if step 1 confirms that the page reads only shell volumes from them: those go with the measures.

### Compression

Recommended, in layers, each kept only if step 1's measurements say so:

1. **Thin meshes as they are:** the rendering mesh is already half its old size, with no decode step.
2. **meshoptimizer's lossless vertex and index codecs** on mesh blobs: made for exactly this data (quantized attributes, cache-ordered indices), decoding at gigabytes a second in a small WebAssembly module the viewer already bundles for glTF. In the evaluation, a GLB with them was a fifth of the plain one.
3. **A general codec by `Content-Encoding`** (zstd where the browser takes it, else brotli or gzip) on every blob and on large JSON: about 4x on B-rep buffers.

Blobs are encoded once and kept encoded (under a budget). `--compress auto` (the default) turns 2 and 3 off for clients on the server's own machine, where bandwidth is free and the server's CPU isn't; `on` and `off` force it. The WebSocket's own per-message compression stays off: its messages are small, and it would compress per client.

### Transport, connection loss and slow clients

- **A WebSocket** for commands and events, binary frames not needed, by the `ws` package, pinned, in `kerne-cli` (decision 1).
- **Heartbeats:** the server sends a beat every 40 ms when it has sent nothing else; a client that has heard nothing for 100 ms (a setting) disables its controls and shows the spinner, and connects again with backoff. The connection lives in a worker in the client, so a long task on the page (adding a large mesh) isn't mistaken for a lost server.
- **A client that falls behind** (its send buffer past a bound) is dropped, and joins again when it can. There is no per-client queueing beyond that.
- **Sequence gaps can't happen** on one WebSocket; a client that sees one joins again.

### Serving and security

- `kerne-cli serve [files...]` (decision: a subcommand, as `convert` and `step2json` are, with `--server` as nothing more than a spelling if the user prefers it). It serves the viewer's build, the event stream, blobs, uploads and exports on one port.
- **Addresses:** the server's own machine only, by default, over plain http (a secure context on localhost). `--host` opens it to the network, and then always https: `--cert`/`--key`, else a self-signed certificate, as the dev server's LAN mode. Passwords never travel in clear.
- **Authentication,** three modes as asked: none; `--password` (one identity, every client the same user); `--user name:password`, repeated (several users; each event names its user). Also `--password-file` and `--users-file`, since a command line shows in `ps`. A login page sets a session cookie (HttpOnly, SameSite=Strict, random, kept in memory); the WebSocket and every blob check it. Passwords compared in constant time, failed logins rate limited.
- **Even with no authentication, the server checks `Origin` and `Host`** on the WebSocket and on every request that changes anything: otherwise any web page the user visits could drive a server on localhost (cross-site WebSocket hijacking, DNS rebinding).
- **Opening the network without authentication** is allowed (a trusted LAN) and warned of at startup.
- **Files:** clients open files from the server's **roots** (`--root`, listed as the Load dialog lists a content root; paths checked as content paths are: no `..`), or **upload** one from their own device (a size limit). Exports are **downloaded** by the client that asked, and written on the server only under `--out` if given. Whether the server may fetch a URL a client names is decision 7.

### The client

The same viewer build, told at startup by the server that it is a client (`/session.json`). It differs in:

- its model worker's place taken by the connection (commands out, events in, blobs fetched and decoded in a worker);
- no backends, mesh cache or importers loaded;
- Load dialogs listing the server's roots, with upload; Export answered by a download;
- Settings' B-Rep Meshing and Healing folders showing the shared settings, with the backends the server has (native ones, OCCT);
- the connection's state and who is connected, in the status line; the spinner;
- Undo and Redo (Edit menu and shortcuts), which the standalone viewer gets too.

`cadViewer`, recording and replay keep working: a recording's shared events are the session's events. The server can write its own stream to a file (`--log`), a recording of the session.

## Steps

Each with tests whose expectations are independent of the code, planted bugs, and its notes. Lanes: the viewer, the client and the docs are mine; `kerne-cli`, kerne-workers and the pipeline's move are the Lead's lanes', for whom this plan is the brief; the session core is shared and written first by one lane (to be agreed).

1. **Inventory and measurements,** before any design is fixed:
   - every viewer control, setting and `cadViewer` method: shared or per client;
   - everything the page reads from a model or an analysis, and which features scan all models;
   - blob sizes and encode and decode times on the demo models: thin meshes plain, with meshoptimizer's codecs, with gzip, brotli and zstd, and combinations; B-rep and analysis buffers likewise; the scene tree as JSON;
   - a join's time end to end on localhost, wired LAN and Wi-Fi, for each;
   - a command's round trip on each.
2. **The session core** (`@ncotb/kerne-session`): state, commands, checks and refusals, events, inverses and restore points, the join's event list, the digest. No I/O. Tested by sequences of commands against states written by hand, and by the property that a client built from a join at any point equals one that saw every event.
   - **As built** (`packages/kerne-session`): `Session` (commands parsed and checked, refusals by code, events numbered, effects for the host, `report` and `end` for the work, `join`, the undo and redo stacks), `Shared` with `applyEvent` (what the session and every client apply), `Replica` (a client's copy: gaps and digests checked), `joinEvents`, `digest`. Settings, overrides, sources and requests are JSON the core doesn't read, so the viewer's types stay the viewer's. Found on the way: overrides and selections are refused with nothing open (paths are a scene's); a command that changes nothing gives no event; meshing again before the scene has come opens the source again. To do with step 3: the package in the README's list, the packages diagram and `@ncotb/vite`'s list.
3. **The standalone viewer on the core:** overrides, selection, meshing and healing settings and edge detection go through commands and events in the page; the recorder records those; Undo and Redo. The existing browser check is the net: nothing it checks may change. As built so far (3a to 3c): overrides, the selection, the meshing settings and edge detection's values through the page's session (`session-host.ts`; `NodeModel.plan` and `applyChanges`), Edit's Undo and Redo with their keys; a new model told as an open as its scene shows; an open undone and made again by opening the source again, the first open excepted (decided by the user, 2026-12-27: Undo takes back an open in the standalone viewer as in a session). Meshing again, detection runs and exports are the session's work in the standalone viewer too (`LocalSession.work`; done 2026-12-30). **Decided (the user, 2026-12-30): 3d's rest is to be done; 3e, the recorder on commands, is not** (recordings stay events of the page's controls; a server's command log replayed as a recording is backlog). Alternatives: both, or neither (the standalone viewer and a client keeping separate paths for the three works). Recordings and other saved artifacts need no backward compatibility beyond our own tests' use.
4. **The pipeline in Node:** `model-load.ts`, `tessellation.ts`, `export-model.ts`, `mesh-lending.ts`'s keys, `edges.ts`'s detection and `export-shown.ts`'s override rules moved to where both the model worker and the server import them, the host giving the pool, the cache store and the modules. The viewer unchanged in behaviour (browser check); a Node test loads, meshes again and exports through it.
5. **The server:** `kerne-cli serve`: http and https, the static client, origin checks, the three authentication modes, the WebSocket, blobs, roots, uploads, exports, the session core driving the pipeline, `--log`. Tested in Node with scripted clients: order, refusals, joins at every point of a load, digests.
6. **The client mode:** the connection worker, the remote model, the dialogs, what is switched off, models fetched on demand, the spinner. The browser check runs again as a client of a server (`MODE=client`): the same model, the same drawn result.
7. **Several clients:** joins, rejoins, heartbeats, dropping a slow client, presence. A browser check with two pages: what one does, the other shows; a server killed and restarted; a client's network cut.
8. **Compression,** by step 1's numbers: the codecs, `--compress`, the encoded blobs' budget. Built (decision 10): brotli by `Content-Encoding`, `--no-compress`, the budget counting what's kept.
9. **Users and undo across them:** attribution, the session's one stack with several users, the restore points' memory budget.
10. **Docs and the gate:** kerne-cli's and kerne-gui's READMEs and dev notes, the session package's, `docs/testing.md`; npm test, typecheck, the browser check in dev, with `BUILD=1` and as a client.

Steps 2, 4 and the server's skeleton in 5 can go in parallel once step 1 is done; 3 and 6 follow 2; 7 to 9 follow 6.

## Briefs

For the lanes that take a step. Each on a branch of its own from a base that holds `packages/kerne-session` (viewer-refinement, or own-tessellator once it has merged it). kerne-session is the viewer lane's: ask for what it lacks, don't change it. Choices marked provisional were made while the user was away and are theirs to change.

### Step 6: the client mode

The viewer's build served by `kerne-cli serve` finds `/session.json` and runs as a client. The viewer's own code changes in two places only: where its model worker is made, and where its session is. Parts, by lane, each ending with tests and planted bugs:

- **6a, kerne-pipeline (its lane): work events back into the page's events.** The page's viewer takes the model worker's `ModelEvent`s (`model-load.ts`); a session's work events are those with their arrays put as blobs. Add the inverse, usable in a browser worker: given a work event and a way to fetch a blob by hash (async, bytes), the `ModelEvent` the viewer takes, the blobs fetched together and decoded as views on their bytes, the events' order kept though fetches end in any order. B-rep models aren't fetched with their part's event (decision 6): the part's model stays a hash, with a function that fetches and opens one part's model when asked. A join's events (kerne-session's `joinEvents`: the scene, the parts kept, the end) decode the same way. Test: `createPipeline` in-process over a corpus STEP file and a glTF, its work events decoded against a store, equal to `loadModelIn`'s events said directly (meshes, measures, edges, facts, diagnostics; models once asked for), for a load, a Mesh again and a join mid-load. And for decision 8: an `export` request takes `overrides` (a client's own layer, tree path and override pairs), laid over the session's for that export alone when `applyShown` is set; tested with a part hidden only in the request.
- **6b, kerne-session (the plan's owner): what the two-layer undo needs.** `Stacks` says the number of the event that last made or undid the change each of undo and redo would take (`undoAt`, `redoAt`), so a client can tell which of its own last change and the session's is newer (done). An export's request is any JSON, so its `overrides` pass as they are.
- **6c, kerne-cli serve (its lane): gaps found by 6d,** asked for as they come. Known now: `/roots` lists each root's models as the viewer's content listing does (name, size, path), for the Load dialog; an upload's answer names what an `open` then gives as its source.
- **6d, kerne-gui (the plan's owner): the client.**
  - *The connection* (`connection-worker.ts`): a worker in the model worker's place, speaking its messages to the viewer (`FromModelWorker`), over the WebSocket: commands out, events in, 6a's decoding, blobs fetched from `/blob/`. The viewer isn't told the difference, apart from what it never sends (lent meshes and models: the server holds its own).
  - *The session* (`RemoteSession`, with `LocalSession`'s interface): a kerne-session `Replica` fed by the connection; `send` puts a command on the wire and its event comes back (decision 3), so what the UI does after `send` today moves to the event's handler, for both sessions.
  - *A client's own override layer* and its history, over either session (in the standalone viewer everything is the one layer, as it is); Override Appearance...'s Shared box, shown to clients only.
  - *What's switched off or changed:* no backends, mesh cache or importers loaded; Load listing the server's roots, with upload; Export and Save original answered by a download; B-Rep Meshing's Cache and Workers shown, not set; who is connected and the connection's state in the status line; the spinner after 100 ms without the server.
  - *The browser check as a client* (`MODE=client`): the checks that hold for a client run against a `kerne-cli serve` started by the check, the same model, the same drawn result; those that can't (the model worker's own, the mesh cache's) are named and skipped by a list in the check.

Order: 6a and 6b first (6d's connection needs both); 6d's session and layer work doesn't wait for them.

**As built so far** (viewer-refinement, 2026-12-28): 6a, 6b and 6c are merged. Of 6d: the connection (`connection.ts`, `connection-worker.ts`), the session's client (`remote-session.ts`) and the two override layers (`override-layers.ts`) with their Node tests; the viewer and the UI running as a client: joining, the server's scene shown and followed (opens by anyone, Mesh again as a load again), the shared selection, settings and Undo, the two override layers with Override Appearance...'s Shared box and each client's own Undo, the box while the connection is lost, Load listing the server's roots by name, a client's own files uploaded and opened (Open file, a drop), exports made by the server and downloaded (as shown: with the client's own overrides). Tried by hand with two pages against `kerne-cli serve`; kerne-gui's dev notes say how it works. Since then: serve marks its page, serves no service worker and makes its first open not undoable; the client check (`packages/kerne-gui/test/client-check.ts`); Save original as a download (serve's `GET /source/<n>`); B-rep models on demand; who is connected, said as a client comes or goes; edge detection as the session's work; Mesh again in place; a lost page sent to the login of a server that comes back wanting one (the first login is the server's own page). Cache, Triangle cap and Workers shown and not set; About's network figures; Load's list of the server's models, narrowed by typing and picked by clicks. `cadViewer.idle` on a client waits until the server has answered its commands (`taken`, a new message to the commanding client after its command's events, or `refused`), no work of the session's is under way, and the page has done what those ask of it; it waits while the connection is lost. A page joining again to the scene it shows keeps it (kerne-session's `sceneDigest`, the connection's `keep`).

### Step 5: `kerne-cli serve` (kerne-cli's lane)

A new subcommand in `packages/kerne-cli/src/` (`serve.ts` and files beside it), with its usage, README section and tests. Nothing in kerne-gui.

- **One port,** `node:http`, or `node:https` with `--cert` and `--key`, else a self-signed certificate made by a pinned dependency of kerne-cli's, so it works on every platform (the viewer's own comes from a Vite plugin, so there's nothing to share). Loopback and plain http by default; `--host` opens it to the network and is then always https. A certificate from elsewhere (mkcert, `tailscale cert`, a real authority) goes in by `--cert` and `--key`. Behind something that ends TLS itself and forwards to loopback (`tailscale serve`, a reverse proxy), the server stays on loopback and plain http, and `--origin <url>` (repeatable) names the address clients use: its host is accepted in `Host`, it is accepted as `Origin` though its scheme and port aren't the server's own, and a login's cookie is `Secure` where it is https. `--port` (provisional default 5181).
- **The session:** one `Session` (kerne-session). A WebSocket at `/session` by the `ws` package, pinned, `package-lock.json` committed with it. Messages are `ClientMessage` and `ServerMessage` (`kerne-session/src/wire.ts`), JSON text. On connect: `Session.join`, `welcome` to the joiner, the `joined` event to the others. Each command: `Session.command`; events to every client in order, a refusal to its sender. On close: `Session.leave`. A `beat` after 40 ms of saying nothing to a client. A client whose send buffer passes a bound (provisional 64 MB) is closed.
- **Work:** the session's effects go to a `Pipeline` (wire.ts): `start` with a `say` that calls `Session.report` and sends its events, its result to `Session.end`; `stop`. The real pipeline is step 4's; serve takes one through its options, and its tests use a scripted one. With no pipeline given, `serve` refuses to start, saying so.
- **Blobs:** a `BlobStore` in memory by SHA-256 (cad-scene's `sha256`), `GET /blob/<hash>` with `Cache-Control: immutable`, a memory budget (`--blob-budget`, least recently used out first, never one the state's kept events name: each lists its blobs in `blobs`). No compression yet (step 8).
- **Static files:** the viewer's build from `--client <dir>` (provisional, until decision 9), with no cross-origin isolation headers, as the viewer's dev server sends none; `GET /session.json` (that this is a server, its version, the user's name once logged in, the backends it has).
- **Files:** `--root <dir>` (repeatable): `GET /roots` lists them as `scripts/content-listing.ts` lists a content root (its listing moved into kerne-cli, the script importing it); an `open` command's source is `{ files: [{ root, path } | { upload }], choices?, subtree? }`, checked through the session's `checkOpen` as content paths are (each segment, no `.`, `..` or empty), so a bad one is refused in its place among the session's checks; the pipeline reads each file through `WorkHost.read`. `POST /upload` (a size limit, `--upload-limit`) answers with an id an `open` can name. An export's file: put by the pipeline as a blob of kind `export`, named in the work's end, and served at `GET /export/<id>` to the client that asked alone (the effect's `by`); written on the server only under `--out`.
- **Authentication:** none; `--password` or `--password-file`; `--user name:password` (repeatable) or `--users-file`. A login page and `POST /login` set a session cookie (HttpOnly, SameSite=Strict, Secure over https, 256 random bits, kept in memory); every route but the login checks it. Constant-time comparison; failed logins rate limited per address.
- **Origin and Host:** the WebSocket's upgrade and every request that isn't a GET are refused unless `Origin` is the server's own and `Host` one it answers to (its addresses and names; `--allow-host` adds one), with or without authentication. Opening the network without authentication is allowed and warned of at startup.
- **`--log <file>`:** every event as a line of JSON.
- **Refusals** of requests carry a code in their JSON body; tests assert codes.
- **Tests** (Node, with Node's own WebSocket client and `fetch`): events in one order to several clients; refusals; a client joining at each point of a scripted load holds the session's state (`Replica`, `digest`); a slow client dropped; beats; stale work's words dropped; each authentication mode; another origin, another host, no cookie, a stale cookie, a path outside the roots, an upload over the limit. Planted bugs, above all in the checks that refuse.

**As built** (merged into viewer-refinement, 2026-12-27): `packages/kerne-cli/src/serve.ts` and `serve/`, documented in kerne-cli's README. Beyond the brief: an export's file is kept for its asker's user until that user's next export ends or 10 minutes pass (provisional); uploads are streamed to disk, deleted once no source the session can still open names them (`Session.sources()`), and bounded together by `--upload-total` (provisional); blobs are pinned while the session's state names them, and what work puts stays pinned until its next event; a loopback address is plain http unless a certificate is given. Without a pipeline from its host, the command makes its own: kerne-pipeline's `workerPipeline` in one worker thread, with `--workers`, `--cache` and `--cache-size` as convert names them; a work failing for that worker (`workerLost`, `setupFailed`) is said on standard error too. An upload no source has named yet is kept 10 minutes (provisional), so another client's command can't delete it before its open arrives; an export is kept per user and hash.

### Step 4: the pipeline in Node (cad-scene's lane, in kerne-gui by these files)

Not before the thin-mesh and file-mesh rounds have landed where this starts from: it moves the files they change.

- **A new package** (provisional name `@ncotb/kerne-pipeline`) holding what the viewer's model worker runs, so a Node server runs the same: from `packages/kerne-gui/src/`, `model-load.ts`, the host-neutral part of `tessellation.ts` (settings, their defaults and readers; the pool and cache stay the host's to give), `export-model.ts`, `export-formats.ts`' types, `mesh-lending.ts`, `part-model.ts`, `edges.ts`' detection, `subtree.ts`, `outcomes.ts`' open errors, and `export-shown.ts`' override rules where they don't need the page. The viewer imports them from there; `model-worker.ts` stays the viewer's. Those files and their tests are the lane's to move and edit; anything else in kerne-gui only by asking.
- **Nothing changes in the viewer's behaviour:** its unit tests pass as they are (moved with their files), and the viewer lane runs the browser check on the branch before it merges.
- **The host gives** the pool (kerne-workers' Node or browser build), the mesh cache's store (tess-cache's Node or IndexedDB), and where modules are found; nothing in the package names a browser or Node API.
- **A `Pipeline`** (kerne-session's `wire.ts`) over it for Node: `open` (a source: files' bytes, import choices, a sub-tree; with the session's settings, which the server passes), `mesh`, `detect`, `export`. It says the pipeline's `ModelEvent`s as `WorkEvent`s, each array-bearing field replaced by a blob's hash: a part's mesh (the slot the clients draw: the settings' target's, for now) as one blob, its B-rep model as another, its analysis not sent (the shell volumes go with its measures), found edges as a blob, the scene whole as JSON in its event. A scene's own hidden placements go in the `scene` event as `overrides` (`[path, { hidden: true }]`, by the viewer's path rules in `model.ts`, which then move too: ask).
- **The mesh blob's format,** plain for now (codecs are step 8): a JSON header naming each array (its key in `Mesh`, element type, length) and holding everything of the mesh that isn't an array, then the arrays, aligned. `encodeMesh` and `decodeMesh` in the package, usable in a browser. Tested by round trips of thin and plain meshes, arrays compared byte for byte.
- **Tests:** in Node, a STEP file and a GLB opened, meshed again under other settings, edges detected, exported, through the `Pipeline` with a `BlobStore` in memory; the events' order as the model worker's; every blob named in an event present; decoded meshes equal to the pipeline's own. Planted bugs.

## Step 1's findings

Measured 2026-12-26 on an Apple M4 (10 cores, 24 GiB, Node 26.13.1, low power mode off, on battery, load 1.4); the scripts and their log are in `workdir/2026-12-26_local-server/` (not kept in git).

### Shared or per client

Every control (`test/control-keys.txt`) and `cadViewer` method, by where its effect lives:

| Where | Controls |
|---|---|
| **Shared: commands** | File's Open file, Open File Subtree, Load Demo or URL (decision 7), Export, Open Appearance (the overrides it sets); Selection's Select parent, children, none, all, Invert, Select by ID; Hide, Show and Reveal selected, Hide others, Show others, Show all, Make transparent, Restore opacity; Override Appearance and the context menus' same items; Mesh edge detection's values and runs; Settings' Text encoding and Import (they read the file again); B-Rep Healing, all; B-Rep Meshing's Backend, Fallback, Target, Profile (decision 11), Deflection, the angles, Min triangle corner, Timeout, Keep faces that would fail, Compact normals, Compact positions, Triangle cap, Defaults; `cadViewer.load`, `select`, `hide`, `show`, `showAll`, `apply`'s shared part |
| **The server's own**, shown and not set by clients | B-Rep Meshing's Cache and Workers (the server's flags) |
| **Per client** | View, all of it: the tree, its detail, Render edges and vertices, Screenshot, fullscreen, zooms, rolls, Section, Look Along an Axis; Selection's Pick level, Multi-select, All instances and Opacity (how this client's next click or button acts; what they change is shared); Recording; Settings' Theme, Device, Layout, Interaction, Section, Appearances, Lighting; `cadViewer.view`, `zoomAll`, `zoomSelected`, `pickAt`, `screenshot`, `bench`, `nodes`, `state`, `record`, `replay`; `idle` (which also waits for the session's work) |
| **Answered by the server for one client** | Save original and Save Appearance (downloads), Details' and the problems dialog's facts that need every model (below), Link to this view (a link to the server, with this client's view) |
| **Arguable** (decision 8) | Reveal and Triangle edges (slots of an override, so shared as built, though each is a way of looking), sections, a follow mode |

### What the page reads of models and analyses

Only `scene-graph.ts`, `geometry-info.ts`, `details.ts` and `step-ids.ts` read a model, all through `SceneGraph.modelOf` and `analysisOf`.

- **One part's model, when the user acts on that part:** the tree's detail names and icons (surface and curve kinds), Details' Surface, Curve and Point lines, a face's edges for the Pick list's cursor, the split of mesh-made edges from B-rep edges, a healed copy's shown id, a mesh-made edge named by a path. Each already copes with the model absent and is made again when it arrives. These suit a fetch on demand.
- **Every part's model at once:** the context menu's error and warning counts on a top node (every id of every model, each time a menu opens), Details' volume for an assembly (every part under it), Select by ID (the copies' source ids of every part with detail). Under delivery on demand the server answers these: it has the models.
- **The analysis:** read in one place, the shell volumes for Details' exact volume. Sent with the measures, the analysis buffers need not go to clients at all.

So decision 6's recommendation stands, with three requests to add to the protocol (a node's problems, covered parts' volumes, nodes by id).

### Sizes and codecs

Three demo models at the medium profile, the rendering target, thin meshes on; MB, and each codec's encode and decode time in ms for the whole model, on one thread.

| | lightarm | cr10-printer | automotive-engine |
|---|---|---|---|
| parts; triangles | 55; 0.32 M | 121; 0.97 M | 107; 2.27 M |
| **meshes** as held | 8.3 | 22.3 | 50.3 |
| ... of which faces, records and parameters as JSON | 1.5 | 3.7 | 4.6 |
| ... gzip 6 | 3.8 (178; 12) | 10.2 (521; 35) | 24.0 (1411; 77) |
| ... brotli 5 | 3.2 (121; 25) | 9.3 (318; 69) | 22.0 (668; 152) |
| ... zstd 3 | 4.6 (23; 8) | 12.5 (57; 21) | 28.4 (126; 48) |
| meshoptimizer's codecs alone | 5.1 (22; 2) | 12.7 (54; 7) | 25.1 (109; 14) |
| ... then gzip 6 | 2.3 (111; 7) | 6.2 (320; 18) | 13.2 (703; 37) |
| ... then brotli 5 | 2.2 (56; 14) | 6.0 (142; 38) | 12.3 (260; 75) |
| ... then zstd 3 | 2.4 (12; 4) | 6.7 (28; 11) | 13.9 (55; 19) |
| **B-rep models** | 6.8 | 12.2 | 19.0 |
| ... gzip 6; brotli 5; zstd 3 | 1.7; 1.3; 1.4 | 3.6; 2.9; 3.1 | 7.1; 5.8; 6.9 |
| **analyses** | 2.8 | 6.9 | 8.5 |
| ... zstd 3 | 0.2 | 0.7 | 1.0 |
| **scene tree** as JSON; gzip 6 | 0.04; 0.01 | 0.72; 0.07 | 0.21; 0.03 |

- **meshoptimizer's codecs halve a thin mesh** for about 50 ms a million triangles to encode and 6 ms to decode: cheaper to decode than any general codec and as small as the best of them alone. A general codec on top halves it again, so a join's meshes are about a quarter of what is held: 6 bytes a triangle.
- **zstd 3 is the general codec to prefer where a browser takes it:** within 10% of brotli 5's size at a fifth of its time to encode and a quarter to decode. Which browsers ask for it, and over which schemes they ask for brotli, is to be checked in step 8.
- **A mesh's faces, records and parameters as JSON are a tenth to a fifth of it,** and a third of it once the arrays are encoded. They compress, but a typed layout for the faces' ranges and ids is worth having in the blob's format.
- **B-rep models are as large as the encoded meshes** (a quarter to a third of them once compressed), which is the case for sending them on demand.
- **The tree is small:** under 1 MB, under 0.1 MB compressed. Sending it whole is right.
- **Loopback:** a small request's round trip 0.03 ms (median; 0.08 ms the 99th percentile); large bodies at 4 GB a second. So on the server's own machine compression only costs, and a command's round trip is far below a frame.

### Not measured yet

- A join end to end, and a command's round trip, over a wired LAN and Wi-Fi, and from a phone: they need a second device. A client's About... shows both for the device it runs on (the server's round trip, and the last scene's time, blobs and bytes). Decision 3 is decided again then.
- Decoding in a browser (its `Content-Encoding`, meshoptimizer's decoder in a worker), and what a phone holds of each model.

## Decisions for the user

One at a time, as their steps come. The first three before step 2.

1. **The WebSocket's implementation.** (a) The `ws` package, pinned: the standard one, one small dependency in `kerne-cli` (which isn't a core package). (b) Our own over `node:http`'s upgrade: a few hundred lines for the frames we use, no dependency, ours to get right. (c) No WebSocket: server-sent events down and POSTs up, all built in, but two channels to keep in order and no binary. **Decided (the user, 2026-12-26): (a).**
2. **The standalone viewer moved onto the session core first** (step 3), or left alone with the client mode beside it. Moving it gives one code path, undo in the standalone viewer and recordings that are session events, at the price of a refactor of working code before anything new shows. Leaving it is faster to a first server and leaves two implementations of overrides, selection and settings to keep alike. **Decided (the user, 2026-12-26): moved first.**
3. **Whether clients apply their own commands before the server answers.** Not doing so is simple and can't diverge, and costs the round trip (measured in step 1) before a click shows. Doing so for selection alone is the usual middle. **Decided (the user, 2026-12-26): not at first; decided again with step 1's numbers.** **Decided again (the user, 2026-12-31): clients keep waiting.** Measured on the user's Wi-Fi from a phone: the round trip 10.7 and 11.1 ms (the middle of nine; 9.2 to 60), under a frame, so applying early would show nothing sooner and would need commands undone where the server refuses one or another client's lands first. To look at again only for links near 100 ms, which this plan doesn't serve.
4. **Undo with several users.** Whose stack: one for the session (anyone's undo takes back the last change, whoever made it), or one per user (my undo takes back my last change; where someone has since changed the same node or setting, either that part is skipped and said, or the undo is refused). **Decided (the user, 2026-12-26): one stack for the session.** **And the selection isn't undoable,** except that undoing a command that cleared it restores it.
5. **What clients draw when the shared target isn't rendering.** The standalone viewer draws the target's mesh, which is how an analysis mesh is inspected. (a) The same: clients fetch the target's slot. (b) Always the rendering mesh, the server making it beside the target's. (c) A per-client choice of which slot to look at, fetched on demand. **Decided (the user, 2026-12-27): (a); (c) is backlog** (below, "Not in this plan").
6. **B-rep models on demand** (recommended above), all at once, or on demand with a background fetch of the rest. **Decided (the user, 2026-12-27): on demand, per part;** the background fetch can come later as a setting, the protocol unchanged.
7. **Where files come from:** the server's roots and uploads (in the plan); whether a client may also name a URL for the server to fetch (useful alone, a risk with several users: the server reaching into its own network on a client's word). **Decided (the user, 2026-12-28): roots and uploads only;** a fetch the operator turns on is backlog (below, "Not in this plan").
8. **Per client or shared, where it's arguable:** sections, a "follow this client's camera" mode, the tree's detail. The plan has them per client; step 1's inventory brings the full list. **Decided (the user, 2026-12-28): sections per client; a follow mode is backlog** (below, "Not in this plan"). Reveal, Triangle edges and the other appearance overrides: each override is shared or a client's own (the user, 2026-12-28): Override Appearance... has a Shared box, off by default, and every appearance change made outside it (Hide selected, Hide others, Show all, Make transparent, the context menus, `cadViewer.hide`) is the client's own; a client draws the shared overrides with its own over them. Undo is one for a client (the user, 2026-12-28): each client keeps the history of its own changes, and its Undo takes back the newest change it has seen, its own or the session's last shared one. Export as shown and Save Appearance write what the client sees, the shared overrides with its own over them (the user, 2026-12-28). The design is in "Overrides: shared and a client's own".
9. **How `kerne-cli` gets the viewer's build:** a dependency on `@ncotb/kerne-gui` with its `dist`, or an optional one that `serve` asks for when missing. **Decided (the user, 2026-12-28): both, by how it's run.** From a checkout, `--client <dir>`, by default the checkout's `packages/kerne-gui/dist` where it's built (else `serve` says how to build it): kept for development. Installed from npm, the viewer's build is a published package `kerne-cli` depends on, found without an option; `--client` still overrides it. **Its packaging decided (the user, 2026-12-31): a package of its own holding only the build, `@ncotb/kerne-gui-build`, an optional peer of `kerne-cli`** (npm doesn't install it by itself: those who only convert files don't get its 18 MB, and `serve` says how to install it where it's missing). The alternatives: the build inside `@ncotb/kerne-gui`, with no new name on npm, a `kerne-cli` install then taking Vite, three.js and the PWA plugin, about 390 packages for 38; the build inside `kerne-cli`'s own package, with no dependency, the viewer then never updated apart from the CLI; and either dependency plain, `serve` working with no second install at 7 MB compressed for every install. Built: staging builds the viewer into the package (`scripts/npm-stage.ts`), and `scripts/npm-check.ts` runs the installed `serve` with and without it.
10. **Compression's layers and default,** after step 1. **Decided (the user, 2026-12-31): the general codec alone, by `Content-Encoding`** (layer 3 below: brotli, each blob compressed once and kept so, decoded for a client that doesn't take it; `--no-compress` turns it off). Measured on the user's Wi-Fi from a phone, lightarm (323,816 triangles): its scene's 110 blobs, 10.53 MB, in 1.41 s once meshed, of 17.33 s for the first open, the rest the server's reading and meshing; the session's 165 blobs, 16.5 MB, are 4.7 MB by brotli at quality 5 (183 ms), 5.8 by gzip (268 ms), 6.2 by zstd (36 ms). The alternatives: none, a join or a reload then fetching everything whole; and meshoptimizer's codecs over it (layer 2), smaller on meshes by an unmeasured amount for an encode step on the server and a decode step in each client. Not built of the design below: `--compress auto` (a client on the server's own machine is sent what's kept, which costs it less than the server decoding per fetch), zstd, and compressed JSON.
12. **The self-signed certificate for `--host` without `--cert` and `--key`.** (a) The `openssl` command, refused where it's missing: no dependency, but not on most Windows hosts. (b) A pinned dependency that makes one: every platform, a second runtime dependency after `ws`. (c) None: `--cert` and `--key` required. **Decided (the user, 2026-12-27): (b).**
11. **Meshes for clients of different kinds.** (a) One shared profile, as the settings say: simplest, every client sees exactly the same meshes and verdicts, and a phone gets what a desktop asked for (thin meshes halve that; step 1 measures what a phone holds). (b) A display profile per client, by its device as the standalone viewer chooses it, the server keeping a rendering mesh per profile in use in a table of its own beside the scene: each device gets what suits it, at the price of meshing and holding each profile and of verdicts that can differ between clients. (c) As (b), with the profiles as slots in cad-scene's `Part`: the same for clients, and a change to the scene's data structure that every consumer of the slots sees. (d) The server thinning the shared mesh for small clients (simplification): no second meshing, but triangles no longer made from the B-rep under a stated deflection, and faces' ranges to keep right. This and decision 5 are one question, what a client looks at, and are decided together. **Decided (the user, 2026-12-27): (a), at this time;** meshes at another profile for a client are considered again with decision 5's (c).

## Not in this plan

- **A client's own choice of what it looks at** (backlog): which of a part's meshes a client draws when the shared target isn't rendering, fetched on demand; and, considered with it, meshes made for one client at another profile than the shared one (coarse for a phone), which the design's "Clients of different kinds" describes.
- **The server fetching a model from an address a client names** (backlog): off unless the operator turns it on with an option naming the address prefixes allowed (redirects kept inside them, the size and time bounded), as one more kind of source, the protocol otherwise unchanged. Any address at all is not planned: a client could then have the server ask its own network.
- **A follow mode** (backlog, after step 7): a client following another's camera, and its section, the cameras relayed by the server at a bounded rate.
- Slow or intermittent clients, beyond the spinner and the rejoin.
- More than one session in a server process (run two servers), and sessions that outlast the process (the stream written by `--log` and the scene format, `2026-12-10-scene-format-evaluation.md`, are what that would be built from).
- Roles and permissions (read-only clients), per-user selections in different colours, other users' pointers and cameras.
- A server on the open internet: no accounts, no password storage, no hardening beyond the above.
- B-rep editing commands themselves; the design leaves room for them.

## Checks

- Per step: `node --test packages/<p>/test/*.test.ts` for the packages touched, `npm run typecheck`, `test/lines.test.ts`, `test/ascii.test.ts`; planted bugs in the core's checks, inverses and join, and in the server's origin and cookie checks.
- The same states: the digest, in every scripted and browser test with more than one client.
- The client against the standalone viewer: the browser check's results the same in both.
- Security: requests with another origin, another host, no cookie, a stale cookie, a path outside the roots, an upload over the limit, each refused by its code.
- Growth: a join's work counted (events and blobs sent) against the scene's size, not the session's age.
