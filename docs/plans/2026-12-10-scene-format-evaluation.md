# Our own scene format: JSON vs binary, three.js compatibility

Evaluated 2026-12-10 on viewer-refinement (after a05c0726). The question: should three.js JSON grow into a format that writes and reads the whole cad-scene structure exactly, including B-rep and analysis buffers, while staying loadable by generic three.js loaders; and what does text cost against binary?

<!--typst-begin-exclude-->
Contents:

* [Decisions so far (the user)](#decisions-so-far-the-user)
* [Measurements](#measurements)
* [Findings](#findings)
* [Options for our own format](#options-for-our-own-format)
* [What any exact format needs](#what-any-exact-format-needs)
* [three.js JSON today](#threejs-json-today)
<!--typst-end-exclude-->

## Decisions so far (the user)

- The user agrees with the findings below.
- When we implement our own serialization format, the user's lean is **JSON plus raw buffers in a zip container** (as 3MF is), not GLB with an extension.
- three.js JSON import and export are dropped entirely: done by the mesh formats plan's step A ([`2026-12-12-mesh-formats-and-subtrees-plan.md`](2026-12-12-mesh-formats-and-subtrees-plan.md)).

## Measurements

Three demo models, meshed by `stepconv --extras` (tess-kerne, SMLib fallback, medium), read back from GLB, then written and read in each form. Host: Apple M4, 10 cores, 24 GiB, Node 26.13.1, low power mode off, on AC, load 1.3 to 7.9 during the runs, so times are indicative. Script: the session scratchpad's `fmt/measure.ts` (not kept).

| | lightarm | cr10-printer | automotive-engine |
|---|---|---|---|
| parts | 53 | 121 | 107 |
| triangles | 0.38 M | 1.04 M | 2.49 M |
| mesh arrays in memory | 12.0 MB | 30.7 MB | 71.9 MB |
| three.js JSON, with extras (gzip) | 22.6 MB (5.5) | 60.7 MB (14.6) | 146.3 MB (37.0) |
| three.js JSON write; JSON.parse; importThreejs | 0.30; 0.04; 0.08 s | 0.74; 0.11; 0.69 s | 1.83; 0.26; 0.54 s |
| GLB uncompressed (gzip) | 10.3 MB (4.7) | 28.2 MB (12.2) | 66.1 MB (30.5) |
| GLB uncompressed write; importGltf | 0.04; 0.07 s | 0.11; 0.84 s | 0.22; 0.55 s |
| GLB meshopt (gzip) | 2.7 MB (1.5) | 7.7 MB (4.0) | 13.9 MB (8.6) |
| B-rep buffers + analysis buffers (healed) | 6.8 + 3.6 MB | 12.2 + 9.4 MB | 19.0 + 15.6 MB |
| both as base64 | 13.9 MB | 28.8 MB | 46.2 MB |
| B-rep models as `brepToJson` (gzip) | 13.0 MB (2.2) | 24.1 MB (4.7) | 39.1 MB (9.1) |
| B-rep buffers raw, gzipped | 1.7 MB | 3.6 MB | 7.2 MB |
| STEP import with healing, in-process (no pool) | 53 s | 96 s | 166 s |

## Findings

- **Mesh data as text:** three.js JSON is about 2.2x the binary size and about 8x the write time. Gzip narrows the size gap to about 1.2x, not the time. Reading is fast (V8's `JSON.parse`).
- **B-rep and analysis data are not small:** together about half the mesh's bytes at the medium profile (the engine: 34.6 MB beside 71.9 MB). In JSON they need base64 (+33%) or `brepToJson` (about 2x the raw bytes). Raw, they gzip about 4:1.
- **JSON has a hard ceiling:** reading needs the whole file as one string, and V8's strings stop at 2^29 - 24 characters (about 537 million). At about 59 bytes of three.js JSON per triangle (the engine: 146.3 MB for 2.49 M), that's roughly 9 million triangles. Real models exceed it, and CLAUDE.md's scale rules forbid needing one string near that limit. A streaming JSON reader could pass it, at real cost. Binary buffers have no such limit.
- **three.js compatibility is possible but costly:** generic three.js loaders read the `Object3D` tree and `BufferGeometry`, and copy `userData` untouched, so the rest of the scene (the full scene JSON, B-rep and analysis buffers as base64, other levels of detail) can ride in `userData` or in extra top-level keys. But three.js's loaders take geometry only as JSON arrays of numbers: `BufferGeometryLoader` reads `attribute.array` as numbers, and even `arrayBuffers` (interleaved data) as arrays of uint32 numbers; there's no base64 path. So every cost above applies, and a generic loader holds every base64 B-rep string in memory.
- **What an exact format buys:**
  - Sessions and caches restored without importing and healing again (the last row above).
  - Reproducible bug reports and test fixtures.
  - A CLI pipeline that imports once and exports many times.

## Options for our own format

1. **Extend three.js JSON** (full scene in `userData`, buffers as base64). Generic three.js loaders read the tree and meshes. All of text's costs and its 9-million-triangle ceiling; three.js's format versions to follow. Not recommended.
2. **GLB with a kerne extension:** the full scene as the extension's JSON, B-rep, analysis and every level's mesh buffers as binary buffer views. Any glTF viewer reads the tree, meshes and colours (three.js's `GLTFLoader` included), since loaders skip an extension the file doesn't list as required. Built on glTF-Transform, our extras and `sceneJson`. Limits: 32-bit lengths in GLB, so one file stops at 4 GB; glTF-Transform holds the whole document in memory.
3. **JSON plus raw buffers in a zip container** (the user's lean): the scene as JSON, each buffer (B-rep, analysis, mesh arrays) a raw entry, so they can be written and read in chunks and stored uncompressed or deflated per entry. zip64 lifts the 4 GB limit, and our streaming zip reader and writer already exist (3mf-import's reader, 3mf-export's use of fflate). No generic viewer opens it; that need is met by exporting GLB.

## What any exact format needs

- A format version written in the file, and a reader that refuses or converts older versions.
- Round-trip tests: `read(write(s))` deep-equal to `s` on scenes with every field set (all levels of detail, overrides, layers, diagnostics, B-rep and analysis buffers, the analysis buffer's hash tie to its model).
- A test that fails when a field is added to cad-scene's types and not serialized: the main ongoing cost of any exact format.
- Typed arrays written as their bytes, in little-endian order (as the B-rep buffer already is), never as text.
- Streaming in both directions: no whole-file string or buffer, per the scale rules.

## three.js JSON today

`threejs-export` and `threejs-import` were removed (the mesh formats plan's step A). Their own use had been little beyond debugging and prototyping.
