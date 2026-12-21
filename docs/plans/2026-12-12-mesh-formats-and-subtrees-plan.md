# Mesh formats and sub-trees

Plan, 2026-12-12. Three related changes to what kerne reads and writes:

- three.js JSON removed: `threejs-import` and `threejs-export` go, with everything that reads or writes the format.
- STL and OBJ added, each with an importer and an exporter. STL is still the common currency of 3D printing; OBJ is the common plain mesh format between modelers.
- Sub-trees: any format can be imported or exported from one node of the tree down, named by a tree path in the viewer's syntax. The viewer gets **Copy Tree Path**, **Export...** in its context menus and a partial load; kerne-cli gets an option.

The order in the roadmap is in [When](#when).

<!--typst-begin-exclude-->
Contents:

* [What exists](#what-exists)
* [Decisions for the user](#decisions-for-the-user)
* [Steps](#steps)
* [When](#when)
* [Checks](#checks)
<!--typst-end-exclude-->

## What exists

**three.js JSON** (`packages/threejs-import`, 169 lines of source; `packages/threejs-export`, 342) is wired into:

- **Code:**
  - kerne-cli: the `threejs` output format in `stepconv.ts`, and its usage text;
  - the viewer: `.json` in `formats.ts`, `importModel` in `model-load.ts`, the export format in `export-formats.ts` and `export-model.ts`, and the metres warning in `export-dialog.ts`;
  - `@ncotb/vite`: its `KERNE_PACKAGES`;
  - cad-scene: five import codes only threejs-import produces (`import.geometryUnread`, `import.shearKept`, `import.instancesMissing`, `import.notJson`, `import.notThreejs`), and a generator name in `file-metadata.ts`;
  - `scripts/content-listing.ts`, which lists a `.json` file that holds a scene.
- **Checks, as an oracle more than a format:**
  - `corpus_checks/threejs_corpus.ts`: three.js's own `ObjectLoader` against the export view;
  - `roundtrip_corpus`: its lossless form (to 1e-4 mm);
  - `convert_corpus`: read back with `ObjectLoader`;
  - kerne-cli's tests: about 20 compare `.json` outputs byte for byte;
  - the viewer: `export-model`, `model-load` and `viewer` tests;
  - the browser check: its `as1.json` fixtures, loads and export checks;
  - `npm-check.ts`: tries `stepconv ... -o out.json`.
- **Docs:** the README (formats, packages, the diagrams `packages.mmd` and `formats-and-step-reading.mmd`), CLAUDE.md, the READMEs of kerne-cli, kerne-gui, cad-scene (with `diagrams/reading.mmd`) and gltf-import, `corpus_checks/README.md`, `docs/related.md`, and several plans.

The scene-format evaluation already expected the format to be dropped ("likely ... but not yet"). Its own use has been little beyond debugging and prototyping, and JSON can't hold a large part: V8's longest string caps it at about 9 M triangles.

**STL and OBJ:**

- `docs/backlog.md` lists "Exporting STL and OBJ (the mesh helpers are there)".
- kerne-cli's tests use `stl` as their example of an unknown format.
- The OCCT dataset has 33 STL files, ASCII and binary, none in `third_party.txt`.
- There are no OBJ files in the corpus.
- 3mf-import's `mesh.ts` (`RawMesh`, `buildMesh`: a face per property, crease-angle normals, positions about the box's centre in double precision, welded through `KeyIndex`) is what a soup importer needs. So is cad-scene's `weld`.

**Sub-trees:**

- No exporter takes a root or a selection. The nearest thing is the viewer's "apply the viewer's hiding", which hides everything else and so keeps the ancestors' transforms.
- `exportView`'s `pruneView` drops empty nodes.
- The library knows only index paths: `ExportNode.path`, and the instances' and overrides' `path`.
- The name paths are the viewer's (`model.ts`: `escapeSegment`, `segmentsOf`, `pathOf`, `find`; grammar in kerne-gui's README, "links"): occurrence names from a root down, joined by `/`, `:k` for the k-th sibling of a name, and `%`, `/` and `:` escaped as in URLs. Below a part come `faces/face#<id>` and the like.
- The parity plan's phase 5 wants the same keys in kerne-cli (its decision 5) and proposes `--only <key>` to export a subset. This plan's sub-tree option replaces `--only`.

**The viewer's pieces:**

- One context menu for the tree and the view, `nodeMenu` in `ui.ts`, with no export or path item.
- The export dialog (`export-dialog.ts`) and `exportFile` in `ui.ts`.
- **Load Demo or URL...**, `askUrl` in `dialog.ts`: one URL field and the demo picker.
- **Open file...**, `pickFiles` in `sources.ts`: several files, chosen by extension (`formatOf`), with no accept list.
- `?model=` for links, read in `automation.ts`.

## Decisions for the user

One at a time, in this order; each with the alternatives.

1. **Where a sub-tree is placed.** Decided (the user, 2026-12-13): **its own frame**, the root's placement the identity, the usual wish for printing one part; no option. The alternatives were the root keeping its world placement (pieces line up when brought back together) and both by an option.
2. **STL and OBJ units and axes on import.** Neither format states either.
   - **Units:** millimetres (3D printing's and CAD's convention) or metres (Blender's), with an option either way.
   - **Axes:** Z up (CAD, printing) or Y up (OBJ from most modelers).
   - One default for both formats, or OBJ its own.
3. **OBJ export's structure:** OBJ has objects and groups but no hierarchy or transforms.
   - **(a)** One object per placed part, named by its tree path, which our importer reads back as a hierarchy, other readers as names.
   - **(b)** Flat names (each part's placed name), the hierarchy lost.

   Either way: a group per face (so faces survive a round trip), positions in world coordinates (OBJ can't instance), and colours in an MTL file written beside the OBJ (a second file, as a `.gltf` has its `.bin`).
4. **STL colours.** Binary STL has two incompatible colour conventions in the attribute bytes (VisCAM/SolidView's and Materialise's).
   - **(a)** Ignore both, with a diagnostic when the bytes aren't zero.
   - **(b)** Read Materialise's when its header says `COLOR=` and VisCAM's otherwise.

   Export writes no colour either way.
5. **The lossless round trip three.js JSON leaves:**
   - **(a)** OBJ written with each float32's shortest exact decimal takes its place in `roundtrip_corpus` (text, exact, no instancing).
   - **(b)** Drop the lossless form; GLB and 3MF stay.
6. **The partial load's names.** Decided (the user, 2026-12-13): **Open File Subtree...** beside **Open file...** (asks for the path, then shows the picker); **Sub-tree** as the optional field in **Load Demo or URL...** and the export dialog; `subtree=` as the URL parameter, and `--subtree` in kerne-cli. The alternatives were "part" wording (`part=` is taken by the address) and "root" wording (`root=`, `--root`).
7. **One sub-tree or several.** Decided (the user, 2026-12-13): **one only, for a start**: one path per load or export. The alternative was several (a repeated `--subtree`, a list in the viewer), each root in its own frame and so overlapping at the origin.

## Steps

**A. Remove three.js JSON:**

1. Delete `packages/threejs-import` and `packages/threejs-export`.
2. Remove them from kerne-cli (the format, its usage text, its dependency), the viewer (the format, the import, the export format, the dialog's warning, the dependencies), `@ncotb/vite`'s list and `content-listing.ts`.
3. Remove cad-scene's five codes, their builders, their `named.ts` entries and their tests. Keep `import.texturesIgnored`, which gltf-import shares. Keep `sceneFromTree`, which gltf-import uses (fix the comments naming threejs-import).
4. Move the checks that read three.js JSON onto GLB, or onto OBJ once it exists (decision 5):
   - kerne-cli's byte comparisons and `-f threejs` tests;
   - the viewer's unit tests;
   - the browser check's `as1.json` fixtures and export checks;
   - `npm-check.ts`'s try;
   - `convert_corpus`'s read-back.

   Retire `threejs_corpus` and its log; take `roundtrip_corpus`'s `json` form out, or replace it per decision 5.
5. Retire both names on npm: entries in `scripts/npm-retired.json` ("removed: use @ncotb/gltf-export" and "... gltf-import"), in the same commit as the deletion, as that file's rule says. The deprecation happens at the next `npm run publish-npm`.
6. Update the docs listed above, CLAUDE.md's package path line, the README's package count and sections, the diagrams (`npm run diagrams`), `docs/related.md` and the CHANGELOG. Record the scene-format evaluation's "not yet" as done.

**B. Tree paths in the library.** cad-scene gets the name paths the viewer uses: a module with `pathOf(scene, indexPath)` and `findPath(scene, path)`, the grammar as kerne-gui's README states it (old forms read as `model.ts` reads them). The viewer's `model.ts` then uses it rather than its own. The node-level grammar is shared; the detail paths (`faces/face#<id>`) stay the viewer's, since sub-trees name nodes only. This is the parity plan's phase 5 step 1 ("stable keys ... the same in the viewer and kerne-cli"), and settles its decision 5's "two siblings of one name": `:k`, as the viewer does now.

**C. Sub-trees in the library.** `subScene(scene, path)` in cad-scene returns a scene with the named node as its only root, in its own frame (decisions 1 and 7). It keeps:

- the components and parts they reach (no others);
- their overrides and materials, their index paths renumbered;
- the source's metadata, its `sourceUnit` and axes.

A path that names nothing, or names a face or an edge, is an error with a code. Every exporter gets sub-trees by being handed `subScene`'s result, with no change to the exporters.

Partial import is the same call right after the importer, before tessellation: the file is read whole, but only the sub-tree is meshed, which is where the time and memory go. Reading only the sub-tree from the file is left in the backlog: possible for STEP, whose products are found before their shapes are bound, but a change to step-import's passes.

**D. The viewer:**

1. **Copy Tree Path** in `nodeMenu` (so in the tree's menu and the view's) copies the clicked node's path to the clipboard. For a face or an edge, it copies the detail path. In a partial load, the path copied is the whole file's (the sub-tree's path, then the node's below it), so it names the same node in the file whichever way it's loaded next.
2. **Export...** in `nodeMenu`, for a component or a part, opens the export dialog with its **Sub-tree** field filled in. The dialog's own **Export...** shows the field empty (the whole model). The file name is suggested from the node's name.
3. **Load Demo or URL...** gets the optional **Sub-tree** field. **Open File Subtree...**, beside **Open file...**, asks for the path, then shows the picker. A partial load is in the link (`subtree=`, decision 6) and in recordings, so a link or a replay loads the same part.
4. After a partial load, the tree's paths and the URL's `hide=`/`select=`/... are the loaded scene's (the sub-tree's root is a root). The window title and the status line say a sub-tree was loaded, and from where.

**E. kerne-cli:** `--subtree <path>` applies `subScene` right after the import, before tessellation, so only the sub-tree is meshed and written.

**F. STL** (`packages/stl-import`, `packages/stl-export`; a package per format):

1. **Import.**
   - **The scene:** one root part, named by the ASCII file's `solid` name, else by the file's name.
   - **Format detection:** binary when the size is 84 + 50 n bytes for the count n in its header, else ASCII when it starts with `solid`. Some binary files start with `solid` too, so size decides first.
   - **Meshing:** the soup welded (`weld`), and faces and normals made as 3mf-import's `buildMesh` makes them, moved to cad-scene for both to share. Several ASCII `solid` blocks become faces of the one part.
   - **Units, axes and colours:** per decisions 2 and 4.
   - **Scale:** parsed from the bytes in one pass, with typed arrays and no string of the whole file, since an ASCII STL of a large part exceeds V8's longest string. The weld goes through `KeyIndex`, not a `Map`.
   - **Diagnostics:** codes for a truncated file, a count that doesn't match, and degenerate facets (dropped as the other importers drop them).
2. **Export.**
   - **Content:** the whole export view (visible placements; hidden ones per the usual `hidden` option) as one triangle soup in world coordinates, in the export unit (default mm).
   - **Encoding:** binary by default, ASCII as an option.
   - **Facets:** each facet's normal from its triangle; attribute bytes zero; header `kerne stl-export`.
   - **Output:** written in chunks, deterministic.

**G. OBJ** (`packages/obj-import`, `packages/obj-export`):

1. **Import.**
   - **Structure:** each object (`o`) a part under one root assembly named by the file; groups (`g`) within it faces; with decision 3 (a), `/` in object names rebuilding the hierarchy.
   - **Materials:** `usemtl` gives face materials from the MTL's `Kd` and `d`/`Tr`. `mtllib` is read from beside the file (the viewer's sibling files, as a `.gltf`'s `.bin`; kerne-cli's path).
   - **Polygons:** triangulated, fans for convex ones and ear clipping otherwise; negative indices resolved.
   - **Lines:** `l` lines become curves.
   - **Not read:** `vt`, textures and free-form `curv`/`surf` are not read, each with a diagnostic (`import.texturesIgnored` for textures).
   - **Units and axes:** per decision 2.
   - **Scale:** parsed from the bytes, as STL.
2. **Export.**
   - **Structure:** per decision 3: an object per placed part, a group per face, `usemtl` per look, and the MTL file beside it.
   - **Geometry:** `vn` from the mesh's normals; `l` for edges and curves behind the usual `--with-edges` and `--with-curves`.
   - **Numbers:** written with each float32's shortest exact decimal (decision 5), so a round trip is exact.
3. kerne-cli writes both formats (its format table); it reads them when the parity plan's phase 3 gives kerne-cli every input format. The viewer reads and writes both (`formats.ts`, `importModel`, the export formats). Each gets its row in cad-scene's formats table, in kerne-cli's "What each format holds", in the README's lists and in `docs/related.md`.

**H. Checks for the new formats:**

- **Fixtures:** unit tests with hand-written expectations (ASCII and binary STL, a binary file starting with `solid`, OBJ with negative indices, n-gons, a missing MTL).
- **Corpus check:** `mesh_formats_corpus`, the corpus exported to STL and OBJ and read back, triangle counts and areas against the export view.
- **OCCT's STL files:** read as a small extra list. Not done, dropped for now: they're in OCCT's data under `third_party/OCCT`, which the clean-room rules (`docs/licensing.md`) keep the lanes that write this code from opening or listing; the corpus check and the fixtures cover the formats meanwhile.
- **Planted bugs**, as always.
- **Browser check:** cases for **Copy Tree Path**, **Export...** from the menu, and a partial load by link.

## When

The roadmap's waves ([`2026-12-12-roadmap-plan.md`](2026-12-12-roadmap-plan.md)) suggest splitting this plan:

- **Wave 1, early:**
  - **A (removing three.js JSON).** The mesh-slots plan (wave 2) rewrites every importer and exporter and their checks; removing a format first saves that work twice. It touches kerne-cli's tests heavily, so it comes after wave 0's renames (`stepconv` to `kerne-cli`) and is merged quickly, ahead of target-always's kerne-cli changes.
  - **B, C, D, E (tree paths, sub-trees, the viewer's items, kerne-cli's option).** They change the scene's structure, not its meshes, so they don't collide with the slots. B is also the parity plan's phase 5 step 1, which then needn't wait.
  - All by the viewer agent, with the Lead told of the cad-scene additions.
- **Wave 3:** **F, G, H (STL and OBJ).** Written after the slots, they're written once, against `meshesFromFile` and `meshForExport`, rather than written now and rewritten in wave 2. They come with the parity plan's phase 3 (every input format in kerne-cli), which then includes them.
- **The alternative:** STL and OBJ in wave 1 too, if they're wanted sooner. That costs the slots' lanes two more importers and exporters to move.

## Checks

- Each step's unit tests, the browser check in dev and in a build, and planted bugs.
- The corpus checks whose logs change (`convert_corpus`, `roundtrip_corpus`; `threejs_corpus` retired), rerun one at a time.
- The npm dry run (`npm run publish-npm -- --dry-run`) showing both retired names to be deprecated.
- Before the merge to main, the full gate.
