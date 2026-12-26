# Plan: thin meshes

Written 2026-12-25 on viewer-refinement (from 1e8d9513); the user approved it, with 2-byte octahedral normals. The decisions listed below are still theirs.

## Context

A part's finished mesh costs about 29 bytes a triangle today, and the viewer holds it twice (the page's arrays and the GPU's copies): `Float32Array` positions (12 B a vertex) and normals (12 B), `Uint32Array` indices (12 B a triangle), plus the viewer's `Float32Array` `pickIndex` (4 B a vertex). Every backend gives each face its own vertices, so a part has roughly 0.5 to 1 vertex per triangle. The goal is to fit more mesh in memory; rendering speed is second, and may even drop a little for a large saving.

The four ideas, as surveyed against the code:

| | Idea | Saves | Lossy |
|---|---|---|---|
| a | triangles reordered for the vertex cache, vertices renumbered in first-use order | nothing (speed only) | no |
| b | `Uint16Array` indices where a part has fewer than 65536 vertices | 6 B a triangle, small parts only | no |
| c | octahedral normals in 2 bytes, decoded in the vertex shader | 10 B a vertex | yes, all targets, on by default |
| d | 16-bit positions on a per-part grid | 6 B a vertex | yes, rendering target only, on by default |

With 0.6 vertices a triangle: 28.8 B a triangle today; about 12 B for a part under 65536 vertices with all four (10 B a vertex: 6 positions, 2 normals, 2 `pickIndex`); about 18 B for a larger part (its indices stay 32-bit, and are then two thirds of it: step 8). Step 1 replaces these estimates with measurements.

What exists already: `gltf-export` writes 16-bit indices, quantized positions in a cubic volume with the scale in the node matrix, and reorders triangles within each face with meshoptimizer's `reorderMesh` (`reorderWithinFaces`, `firstUse` in `packages/gltf-export/src/index.ts`). Nothing in memory is thin, and there's no octahedral encoder anywhere.

## Design

**Where it lives: in the scene's `Mesh`** (`packages/cad-scene/src/scene.ts`), so the saving reaches the CLI, the model worker, the page and the GPU alike. A new last step of `tessellateScene`, `thinMesh`, runs after tidy, judging, `orientShells` and the measures, so the whole pipeline before it (join, fill, zip, orient, judge, the oracle, tess-cache, which stores the backend's raw result) keeps working on `Float32Array`/`Uint32Array` and is untouched. It runs as a pool job (`poolTidier`'s pattern in kerne-workers, `tidyHere`'s fallback), since its work grows with the part.

**The type, made so the compiler finds every consumer:**

- `indices: Uint16Array | Uint32Array`. Reading either is the same, so a union is safe; only constructors, `set` and typed parameters need care.
- Positions: `positions?: Float32Array` or `quantizedPositions?: Uint16Array` with `quantization: { min: Vec3, step: number }` (position = origin + min + q * step, one step for all three axes). Not a union under one name: `mesh.positions[i]` on a union typechecks and would silently read grid numbers.
- Normals: `normals?: Float32Array` or `octNormals?: Int8Array` (2 a vertex: 8 + 8 bits, Cigolle's oct16), the same way.
- Accessors in cad-scene for consumers that need plain arrays: `floatPositions(mesh)`, `floatNormals(mesh)` (the mesh's own array where it's plain, else a decoded copy the caller drops), `wideIndices(mesh)`; `thinMesh(mesh, options)` and `fatMesh(mesh)`. Exporters, corpus checks, `split.ts`, `tree-import.ts`, `rigid.ts`, `compose.ts`, `export.ts`, `compare.ts`, `manifold.ts`, `mesh.ts`'s `scaleMesh` and cad-oracle's `JudgedMesh` callers go through them: a part's plain copy lives only while that part is written or judged.

**a, reordering.** Within each face's index range (faces stay ranges), then vertices renumbered in first-use order, remapping every per-vertex array (`splitOf` too). Our own linear-time TypeScript in cad-scene (Forsyth's scoring with typed arrays, no `Map`): cad-scene takes no runtime dependencies. Deterministic. Always on, no option. Its gain is measured (step 2), not assumed: if About's rendering benchmark shows none, it's dropped rather than kept for form.

**b, 16-bit indices.** Wherever the vertex count is at most 65535 (65535 itself kept back, as `gltf-export`'s `indexArray` does). Always on, no option. Also the viewer's line indices (`polylineSegments`), and the identity index on point geometry goes.

**c, octahedral normals.** 2 bytes a normal (worst error about 0.9 degrees), encoded with the paper's precise variant (the best of the four roundings). On by default for every target; option `octNormals: false`. Records: `tessParams` says so.

**d, quantized positions.** Rendering target only, and only where the grid's worst error, `sqrt(3)/2 * step`, with `step = largest extent / 65535`, is within 1/8 of the part's absolute linear deflection (the user's choice, by step 1's survey: 95.2% of the demo models' vertices qualify, 47.9% of today's bytes against 47.3% were all to) (`linearOf(model)`, in scope in `tessellateScene`); otherwise the part keeps floats. One grid for the whole part, so vertices two faces share on an edge (the same numbers today) land on the same grid point: no cracks. Triangles the grid collapses are dropped and the face ranges kept right. `tessParams.positionStep` records the step, and what reports a tessellated mesh's accuracy adds the grid's worst error to it on read (a cad-scene helper, `sqrt(3)/2 * step`; step-export and the viewer's mesh info add it); `statedAccuracy` stays a file's alone. **Decided (the user, 2026-12-26):** record the step and add it on read. Alternatives: `statedAccuracy` widened by the grid's error; each face's records grown by it. The grid tilts facets: harmless by area (on the demo models 0.018% of it past 5 degrees), but slivers thinner than the grid's error tilt a lot (1.5% of triangles past 15 degrees) and some flip (on 244 of 3,354 parts), which back-face culling and picking can show. **Decided (the user, 2026-12-26):** accepted and documented (cad-scene's dev notes). Alternatives: refusing the grid on a part whose facets flip or pass the angle limit; a finer grid. Option `quantizePositions: false`. A quantized mesh never serves the manufacturing or analysis target: `chooseExportMeshes` (`packages/kerne-gui/src/model-load.ts`) and the slot reuse in cad-scene refuse it by `tessParams`.

**The viewer** (`packages/kerne-gui/src/scene-graph.ts` `addMesh`, three.js 0.186 on WebGL2):

- Positions: a normalized `Uint16` attribute, the grid's offset and scale composed into the face mesh's matrix (as `gltf-export` puts them in the node matrix). One scale for all axes keeps three's normal matrix right. No position shader patch, so the pick, outline, section-stencil and depth materials and three's `Raycaster` work as they are; edge and curve lines must not inherit the matrix.
- Normals: an `octNormal` attribute and one `onBeforeCompile` patch of `<beginnormal_vertex>` on the face `MeshPhongMaterial` (and its ghost clones); nothing else reads normals (both AO passes derive theirs from depth). It has to compose with `peel.ts`'s fragment patch.
- `pickIndex`: `Uint16Array` where the part has fewer than 65535 faces (the shader's `attribute float` reads it as it is), else `Float32Array` as today.
- Direct readers move to the accessors or three's `fromBufferAttribute`: `pick-ids.ts`, `edges.ts`/`edge-worker.ts`, `scene-graph.ts`'s face areas, `geometry-info.ts`'s volume, `section.ts`'s `closedTogether`, `model-load.ts`, `mesh-lending.ts` (lends the new arrays too).

**Options, in every place the user named:** `TessellateOptions` (cad-scene); `kerne-cli convert` `--no-oct-normals`, `--no-quantize-positions` (`packages/kerne-cli/src/convert.ts`: `parseArgs`, `BREP_OPTIONS`, the usage text, the README); the viewer's `TessellationSettings` and Settings' B-Rep Meshing folder (two checkboxes beside `keepFailing`, the positions one disabled unless the target is rendering); `EXPORT_MESHING` and `askExportMeshing` (`export-formats.ts`, `export-dialog.ts`); `cli-command.ts`; `control-keys.txt`. None enters the cache key: thinning comes after the cache.

**File meshes** (glTF, 3MF, STL, OBJ, AP242 tessellated) get b and c: their normals as oct16, as every target's are, under the same opt-out (`octNormals: false`, `--no-oct-normals`, Compact normals); their triangle order and positions as read, so those round-trip. **Decided (the user, 2026-12-26):** c for file meshes too, compact normals being acceptable for any target; their normals no longer round-trip exactly. Alternative: file meshes' normals kept as read.

## Steps

Each ends with its tests passing, planted bugs caught, and its notes updated. Lanes: cad-scene, kerne-workers, the exporters and the CLI are the Lead's lanes' (this plan is their brief); the viewer steps are mine.

1. **Measure first** (`corpus_checks/thin_survey.ts`, over the demo models at medium, rendering): bytes by array today; the share of triangles in parts under 65536 vertices; the share of parts the grid test admits at several fractions; the saving each of a to d would give. Done: `corpus_checks/thin_survey.log`. On the demo models (34.9 million triangles, 1085 MiB held, 32.6 bytes a triangle), thin meshes come to 48% of today's bytes (42% with step 8); parts of at most 65535 vertices hold 66% of the triangles; the backend's triangle order misses a FIFO cache of 32 2.10 times a triangle, against 0.74 at best.
2. **cad-scene: the encoders, alone.** Octahedral encode and decode, the grid, the reorder, the index narrowing, as pure functions with tests whose expectations are independent (angle errors against the paper's bounds over many directions; ACMR before and after counted with a simulated cache; grid error against its bound; faces' triangle sets unchanged).
3. **cad-scene: the `Mesh` type, the accessors, `thinMesh`/`fatMesh`**, every consumer in cad-scene moved; `tessellateScene` still makes plain meshes (the options exist, default off). Typecheck is the list of work.
4. **Exporters, importers, cad-oracle callers, corpus checks** through the accessors. Round trips of thin meshes tested per format.
5. **The viewer draws thin meshes** (design above), still off by default. Browser check: a thin part against the same part plain, by picking, section caps, measures and a pixel comparison within a stated bound; the rendering benchmark before and after a.
6. **The pool job, the options everywhere, defaults on.** CLI flags, Settings, the export modal, the copied command, parity checks. Slot reuse refuses quantized meshes for the other targets.
7. **Corpus checks regenerated where logs change; the docs** (cad-scene's README and dev notes, kerne-gui's dev notes, kerne-cli's README).
8. **A gate, by step 1's numbers: 16-bit indices for large parts.** Parts of 65536 vertices or more keep 12 B a triangle of indices, most of what's left of them. Chunks of faces with their own 16-bit index runs would halve that, at the cost of a draw call per chunk and of every viewer feature built on index subsets (groups per colouring, overlays, hidden items); WebGL2 has no base-vertex draw. **Decided (the user, 2026-12-26): not built.** Parts of 65536 vertices or more keep 32-bit indices (48% of today's bytes against 42% with chunks, on the demo models). Alternative: chunks of faces with their own 16-bit index runs, as above.

## Decisions for the user, one at a time, as their steps come

- Whether a stays if the benchmark shows no gain (step 5).

## Not in this plan

- The page keeping its arrays beside the GPU's copies (exports, Details and the edge worker read them): the other factor of two, a separate question.
- The viewer's second pick geometry where faces share vertices (file meshes), and quantized edge and curve lines: measured in step 1, taken up only if they matter.
- tess-cache's entries: compressed, on disk, before tidy.
- `gltf-export` writing its quantized accessors straight from a quantized mesh.

## Verification

- Per step: `node --test packages/<p>/test/*.test.ts` for the packages touched, `npm run typecheck`, `test/lines.test.ts` and `test/ascii.test.ts`; mutation checks on each encoder and each consumer moved.
- Memory, end to end: step 1's survey rerun on finished meshes (bytes held by the scene) and `kerne-cli convert` of a large demo with `/usr/bin/time -l` before and after, on one host back to back.
- The viewer: targeted browser checks per step; the full gate (npm test, typecheck, browser check in dev and with BUILD=1, the Safari check as a reminder) before the redeploy.
