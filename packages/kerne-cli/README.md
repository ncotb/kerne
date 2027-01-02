# @ncotb/kerne-cli

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

The `kerne-cli` command, with five subcommands: `convert` (STEP, glTF, 3MF, STL or OBJ to glTF, 3MF, STL, OBJ or STEP), `serve` (one CAD session served to kerne viewers as its clients), `step2json` (STEP to JSON), and `pack` and `unpack` (kerne's own file between its two forms).

**API reference:** [@ncotb/kerne-cli](https://ncotb.github.io/kerne/api/modules/_ncotb_kerne-cli.html), every exported name with its signature and description, generated from the sources (`npm run api-docs` makes a local copy, which the viewer's dev server serves at `/api/`).

<!--typst-begin-exclude-->
Contents:

* [Install](#install)
* [Dependencies](#dependencies)
* [The API](#the-api)
* [Commands](#commands)
* [kerne-cli step2json: STEP to JSON](#kerne-cli-step2json-step-to-json)
* [kerne-cli pack and unpack: kerne's own file](#kerne-cli-pack-and-unpack-kernes-own-file)
* [kerne-cli convert: a model to glTF, 3MF, STL, OBJ or STEP](#kerne-cli-convert-a-model-to-gltf-3mf-stl-obj-or-step)
* [kerne-cli serve: one session for kerne viewers](#kerne-cli-serve-one-session-for-kerne-viewers)
* [As functions](#as-functions)
* [More](#more)
* [License](#license)
<!--typst-end-exclude-->

## Install

```sh
npm install @ncotb/kerne-cli
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## Dependencies

- [`kerne-file`](https://github.com/ncotb/kerne/blob/main/packages/kerne-file/README.md): `pack` and `unpack`: the container.
- [`step-parser`](https://github.com/ncotb/kerne/blob/main/packages/step-parser/README.md): `step2json`: reading the file, the semantic layer and the JSON writers; the text encodings.
- [`step-import`](https://github.com/ncotb/kerne/blob/main/packages/step-import/README.md): `convert`'s STEP input: STEP to a scene, healed.
- [`importers`](https://github.com/ncotb/kerne/blob/main/packages/importers/README.md): `convert`'s other inputs (glTF, 3MF, STL, OBJ): the input format by its extension, the files a .gltf or an OBJ names beside it, the scene.
- [`step-export`](https://github.com/ncotb/kerne/blob/main/packages/step-export/README.md): `convert`'s STEP output, and OCCT's STEP route.
- [`cad-scene`](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/README.md): the scene, `tessellateScene`, the meshing profiles and targets, the fallback, and `exportView`.
- [`cad-heal`](https://github.com/ncotb/kerne/blob/main/packages/cad-heal/README.md): the healing options and healing in the pool's workers.
- [`tess-kerne`](https://github.com/ncotb/kerne/blob/main/packages/tess-kerne/README.md): the default backend (its options' limits).
- [`kerne-occt`](https://github.com/ncotb/kerne/blob/main/packages/kerne-occt/README.md), [`kerne-smlib`](https://github.com/ncotb/kerne/blob/main/packages/kerne-smlib/README.md): the other backends, loaded by name only when chosen (`--backend`, `--fallback`).
- [`kerne-workers`](https://github.com/ncotb/kerne/blob/main/packages/kerne-workers/README.md): running the backends in a pool of workers.
- [`tess-cache`](https://github.com/ncotb/kerne/blob/main/packages/tess-cache/README.md): the mesh cache in a directory (`--cache`).
- [`kerne-session`](https://github.com/ncotb/kerne/blob/main/packages/kerne-session/README.md): `serve`'s session: its state, commands, events, undo and what a joining client is sent; the messages on its connection and the pipeline it drives. [`ws`](https://www.npmjs.com/package/ws): `serve`'s WebSocket.
- [`gltf-export`](https://github.com/ncotb/kerne/blob/main/packages/gltf-export/README.md), [`3mf-export`](https://github.com/ncotb/kerne/blob/main/packages/3mf-export/README.md), [`stl-export`](https://github.com/ncotb/kerne/blob/main/packages/stl-export/README.md), [`obj-export`](https://github.com/ncotb/kerne/blob/main/packages/obj-export/README.md): `convert`'s mesh outputs.

Its tests also use [`@3mfconsortium/lib3mf`](https://www.npmjs.com/package/@3mfconsortium/lib3mf), [`@types/three`](https://www.npmjs.com/package/@types/three), [`fflate`](https://www.npmjs.com/package/fflate) and [`three`](https://www.npmjs.com/package/three).

## The API

**[The API reference](https://ncotb.github.io/kerne/api/modules/_ncotb_kerne-cli.html)** has every exported name with its signature and description, generated from the sources.

**Where to start:** [`kerneCli`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-cli.kerneCli.html) runs the command from its arguments and the streams to use ([`Io`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_kerne-cli.Io.html)) and returns the exit code; [`convert`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-cli.convert.html) and [`step2json`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-cli.step2json.html) run one subcommand ([As functions](#as-functions)).

What the package exports, by kind:

- **The command and its subcommands:** [`kerneCli`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-cli.kerneCli.html), [`convert`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-cli.convert.html), [`step2json`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-cli.step2json.html) ([Commands](#commands)).
- **`convert`'s options and summary:** its options and progress for programs ([`ConvertOptions`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_kerne-cli.ConvertOptions.html), [`ConvertProgress`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_kerne-cli.ConvertProgress.html)), the run's summary as data ([`ConvertSummary`](https://ncotb.github.io/kerne/api/interfaces/_ncotb_kerne-cli.ConvertSummary.html)) and as text or JSON ([`summaryText`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-cli.summaryText.html), [`summaryJson`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-cli.summaryJson.html)) ([kerne-cli convert](#kerne-cli-convert-a-model-to-gltf-3mf-stl-obj-or-step)).
- **Refusals:** why `convert` stopped before converting, a class with a code and data ([`ConvertRefusal`](https://ncotb.github.io/kerne/api/classes/_ncotb_kerne-cli.ConvertRefusal.html), [`RefusalCode`](https://ncotb.github.io/kerne/api/types/_ncotb_kerne-cli.RefusalCode.html), [`refusalMessage`](https://ncotb.github.io/kerne/api/functions/_ncotb_kerne-cli.refusalMessage.html)).

## Commands

One command, `kerne-cli` (`bin/kerne-cli.ts`), its first argument the subcommand:

```
Usage: kerne-cli <subcommand> [options] ...

Subcommands:
  convert    a model file (STEP, glTF, 3MF, STL, OBJ) to a tessellated format (glTF, 3MF, STL, OBJ) or STEP
  pack       a kerne file's pair, its text and the binary beside it, into one packed file
  serve      one CAD session served to kerne viewers as its clients, until interrupted
  step2json  STEP to JSON: every instance losslessly, or the product structure
  unpack     a packed kerne file into its pair, the text and the binary beside it

'kerne-cli <subcommand> --help' shows a subcommand's options.
```

- `kerne-cli convert`: STEP, glTF/GLB, 3MF, STL or OBJ to glTF/GLB, 3MF, STL, OBJ or STEP (`kerne-cli convert model.step -o model.glb`; `kerne-cli convert --help`).
- `kerne-cli serve`: one session served to kerne viewers (`kerne-cli serve --root models --client viewer-dist`; `kerne-cli serve --help`).
- `kerne-cli step2json`: STEP to JSON, lossless or semantic (`kerne-cli step2json model.step`).
- `kerne-cli pack` and `kerne-cli unpack`: kerne's own file from its pair into one packed file, and back.

Without a subcommand, or with one it doesn't know, `kerne-cli` prints the usage above on standard error and exits with 1. `convert` and `step2json` read a file or standard input (`-`), STEP plain or gzipped (`.stpZ`, detected by content; `convert` the other formats too, by the input's extension or `--input-format`), write a summary and the diagnostics to standard error (`convert` the counts, then the first 20 errors and warnings, errors first, or with `-v` every one and the notes; `-q` silences it), and exit with 0 on success, 1 for a usage error, 2 when the input can't be read or the output can't be written. Problems in the file are diagnostics, not failures.

## `kerne-cli step2json`: STEP to JSON

```
Usage: kerne-cli step2json [options] <file.stp | file.stpZ | ->

Converts a STEP file to JSON. '-' reads standard input.

Options:
  -o, --output <file>    write here instead of standard output
  -m, --mode <mode>      raw (default): every instance, losslessly
                         semantic: product structure, units, styles, validation properties
      --ndjson           raw mode: one JSON value per line
      --names            raw mode: annotate each record with its attribute names
      --instances        semantic mode: list every product instance with its transform
      --check            semantic mode: check every instance against the schema; adds diagnostics
      --pretty           semantic mode: indent the output
      --encoding <name>  the text encoding of strings written in raw non-ASCII bytes (Part 21 asks for ASCII
                         with escapes): auto (default: guessed per file, said in a diagnostic), utf-8, gbk,
                         shift_jis, euc-kr, windows-1250, windows-1251, iso-8859-1
  -q, --quiet            no summary on standard error
  -h, --help             show this help
```

```sh
kerne-cli step2json part.stp -o part.json                       # raw: every instance, losslessly, streamed
kerne-cli step2json --ndjson --names part.stp > part.ndjson      # one instance per line, attribute names added
gunzip -c part.stpZ | kerne-cli step2json - -o part.json         # standard input (gzipped input is also read directly)
kerne-cli step2json -m semantic --instances --check --pretty assembly.stp -o assembly.json
```

**Raw mode** is the lossless form: the header and every instance, attributes in file order, numbers keeping their integer or real form (`5` against `5.0`), references, enumerations, `$` and `*` explicit. It loads back into exactly the parsed model and writes back to equivalent Part 21; the whole corpus round-trips with no differences. Format:

```
{"format":"kerne raw","version":1,"source":"step",
"header":[{"type":"FILE_DESCRIPTION","attrs":[["a test"],"2;1"]}, ...],
"data":[{"instances":[
{"id":1,"type":"CARTESIAN_POINT","attrs":["origin",[0.0,-1.5,1e-7]]},
{"id":3,"type":"AXIS2_PLACEMENT_3D","attrs":["",{"ref":1},{"ref":2},null]},
{"id":10,"parts":[{"type":"LENGTH_UNIT","attrs":[]},{"type":"NAMED_UNIT","attrs":[{"derived":true}]},{"type":"SI_UNIT","attrs":[{"enum":"MILLI"},{"enum":"METRE"}]}]},
...]}]}
```

| Part 21 | JSON |
|---|---|
| real `5.` | `5.0` |
| integer `5` | `5` |
| string | `"x"` (decoded Unicode) |
| `$` | `null` |
| list | `[...]` |
| typed `LENGTH_MEASURE(5.)` | `{"type":"LENGTH_MEASURE","value":5.0}` |
| reference `#12` | `{"ref":12}` |
| list of references | `{"refs":[1,2]}` |
| enumeration `.T.` | `{"enum":"T"}` |
| `*` | `{"derived":true}` |
| binary | `{"bin":"0FF"}` |

It is standard JSON (any parser reads it, though `JSON.parse` merges ints and reals); `lexical-json` reads it keeping the distinction. NDJSON: an envelope line with the header, a `{"data":{...}}` line opening each DATA section, then one instance per line. `--names` adds `"names":[...]` before each record's `"attrs"`; loading ignores it.

**Semantic mode** is what the file means, as standard JSON: `{"format":"kerne semantic","version":1, file, roots, products, occurrences, representations, instances?, styles, validation, diagnostics}`. Products carry part number, name, description, version, life-cycle stage, shape representations and documents; occurrences their placement matrices (16 numbers, column-major, units converted); representations their contexts and units; styles the styled items with colours, transparency, overrides and layers; validation the CAx-IF validation properties in SI units. `--check` binds every instance with value checks and adds what it finds to the diagnostics.

On the largest corpus file (59 MB, 537k instances), raw output takes 1.2 s and semantic 0.4 s.

## `kerne-cli pack` and `unpack`: kerne's own file

kerne's own file has two forms with the same content ([`kerne-file`](https://github.com/ncotb/kerne/blob/main/packages/kerne-file/README.md)): one packed file (`.kzip`), and a pair, the operation tree's text as a file of its own (`.kops`, for diffs and version control) with a binary beside it (`.kscn`) that holds everything else. `pack` makes the packed file from a pair, `unpack` the pair from a packed file.

```
Usage: kerne-cli pack [options] <file.kops> [<binary file>]

Packs a kerne file's pair, the operation tree's text (.kops) and the binary beside it (.kscn), into one
packed file (.kzip). The binary's entries are moved as they are stored, so packing and unpacking change no
bytes of the text or of any blob.

Options:
  -o, --output <file>    the packed file to write (default: the text file's name, as .kzip)
  -f, --force            overwrite a file that is there under a default name
  -h, --help             show this help

Without a binary file, the binary is the text file's name as .kscn. The defaults need a text file named
.kops. A file named with -o is overwritten without asking.
```

```
Usage: kerne-cli unpack [options] <file.kzip>

Unpacks a packed kerne file (.kzip) into its pair: the operation tree's text (.kops), for diffs and version
control, and the binary beside it (.kscn), which holds everything else.

Options:
  -o, --output <file>    the text file to write (default: the packed file's name, as .kops)
  -b, --binary <file>    the binary file to write (default: the packed file's name, as .kscn)
  -f, --force            overwrite a file that is there under a default name
  -h, --help             show this help

The defaults need a packed file named .kzip. A file named with -o or -b is overwritten without asking.
```

```sh
kerne-cli unpack bracket.kzip                     # bracket.kops and bracket.kscn: edit or diff bracket.kops
kerne-cli pack --force bracket.kops               # bracket.kzip again, with the text as it is now
kerne-cli pack notes.txt store.bin -o out.kzip    # any names, each given
```

Entries move as they are stored, nothing inflated or deflated again, so either command's output is byte for byte what writing that form directly gives, and unpacking then packing gives the file back. Neither reads the text: `pack` takes any text file's bytes, so an edited text packs with the binary it was unpacked beside. A binary that already holds a text has it replaced. Each file is read whole into memory. A file already there under a default name is kept, and the command stops, unless `--force` is given (so unpacking again doesn't write over an edited text); one named with an option is written over. The exit code is 0 on success, 1 for a usage error, 2 where a file can't be read or written, is no container (`unpack` of a file with no text too) or is there already under a default name; `unpack` writes nothing unless its input reads.

## `kerne-cli convert`: a model to glTF, 3MF, STL, OBJ or STEP

```
Usage: kerne-cli convert [options] <input | -> -o <output>

Converts a model file to a tessellated format, or to STEP, chosen by the output's extension or --format. The input's
format is its extension's, or --input-format's (else STEP); '-' reads standard input; '-o -' writes standard output
(with --format). A STEP file's B-rep parts are healed and meshed; the other formats' parts are meshes, written as
the file has them (judged under the target), so the B-rep options don't apply to them.

Input formats:
  step       .stp, .step, .p21, .stpz  STEP AP203, AP214 or AP242 (.stpZ gzipped)
  glb        .glb                      glTF 2.0, binary
  gltf       .gltf                     glTF 2.0, JSON (its buffers embedded or beside it)
  3mf        .3mf                      3MF
  stl        .stl                      STL, binary or ASCII (millimetres, Z up)
  obj        .obj                      Wavefront OBJ, its materials in MTL files beside it (metres, Y up)

Output formats:
  glb        .glb         glTF 2.0, binary
  gltf       .gltf        glTF 2.0, JSON with its buffer embedded (or in a .bin beside it: --gltf-separate-bin)
  step       .stp, .step  STEP AP242 (AP214: --step-schema), exact geometry; meshes with --step-meshes
  3mf        .3mf         3MF core, closed meshes (an item per placed part; colours as basematerials)
  stl        .stl         STL, binary (ASCII: --stl-ascii): triangles in world coordinates, no names or colours
  obj        .obj         Wavefront OBJ, an object per placed part, its colours in an .mtl beside it

Options:
  -o, --output <file>      the output file
  -f, --format <format>    the output format, whatever the extension
  -i, --input-format <format>
                           the input's format, whatever its extension (standard input: default STEP); a .gltf's
                           buffers and an OBJ's MTL files are read beside it
  -b, --backend <name>     kerne (our own tessellator, tess-kerne; the default), occt or smlib
      --fallback <name>    the backend for parts the first fails (faces without triangles or wrong by their
                           measures, open edges, errors): occt, smlib, kerne or none (default smlib, kerne for
                           smlib); the part keeps the better mesh (a face missing worst)
      --min-angle <deg>    kerne: the smallest angle its refinement aims for in the triangles, in degrees, 0 to
                           30 (default its own, 10; 0 none)
      --cap-ceiling <n>    kerne: the most triangles one face may take (its point cap's ceiling), a whole number
                           (default its own, 10,000,000); a face its refinement would take past it fails
      --keep-failing       kerne, for debugging: keep the faces it would fail for their mesh (past the deflection,
                           at the point cap, triangles turned against the surface) as meshed, so they're seen and no
                           fallback meshes them, and keep the faces in error under the target (--keep-failing-faces);
                           not with --cache
      --run-as <build>     the build of every module with a native one: native, its Node-API binding for this
                           platform (build.sh native), or wasm, its WebAssembly module, as the viewer runs. The
                           backends kerne, smlib and occt mesh with the WebAssembly module where their binding can't be
                           loaded (each part warned of), their pool's workers child processes where it's there;
                           cad-geom and cad-oracle (healing, the mesh judge, the area oracle), here and in every
                           worker, refuse to start where theirs can't. Default each module's own: native where
                           its binding's file is there, else wasm
      --coarse, --medium, --fine, --profile <name>
                           the meshing profile (default medium), with its deflections:
                             coarse  0.2 mm, 30 deg, edges 15 deg
                             medium  0.1 mm, 15 deg, edges 7.5 deg
                             fine    0.05 mm, 7.5 deg, edges 3.75 deg
  -d, --deflection <mm>    maximum distance between mesh and surface, in millimetres (default the profile's)
      --angular-deflection <deg>
                           maximum angle between adjacent mesh normals, in degrees (default the profile's);
                           OCCT's one angle
      --edge-angular-deflection <deg>
                           maximum turn of an edge's tangent across a chord, in degrees (default the profile's, or
                           half --angular-deflection where that's given); SMLib's one angle
      --no-oct-normals     keep the meshes' normals as 32-bit floats, those made and those the file gives
                           (default: 16 bits a normal, oct16, at most about 0.64 degrees off; every target)
      --no-quantize-positions
                           keep the meshes' positions as 32-bit floats (default under the rendering target: each
                           part's on a 16-bit grid where its error is within an eighth of the deflection); no
                           effect under the other targets, whose positions are always floats
      --unit <mm|cm|m|in|ft>
                           the length unit written (default: STEP and 3MF the source's, else mm; glTF and OBJ m,
                           their convention, which other readers assume whatever is written; STL mm)
      --with-edges         write B-rep edges (not 3MF, which has no lines)
      --with-curves        write wireframe curves and points (not 3MF)
      --unlit-lines        edges, curves and points in a flat colour: glTF with KHR_materials_unlit (not 3MF)
      --double-sided       render faces from both sides (not 3MF)
      --keep-hidden        glTF: write hidden instances with KHR_node_visibility; 3MF: as ordinary parts
                           (default: left out)
      --keep-empty         keep assembly nodes with nothing to draw beneath them (default: left out; not 3MF,
                           which never writes them)
      --extras             our ids for picking and lookup: source ids, properties and face ranges (glTF extras, 3MF
                           metadata; not STEP); default: left out, as other systems don't read them
      --mesh-records       each mesh's records (how it was made and judged), so reading the file back needn't judge
                           it again: glTF and 3MF in our extras (needs --extras), STEP beside its meshes (needs
                           --step-meshes); default: left out
      --gltf-compression <draco|meshopt|none>
                           glTF geometry compression (default draco: KHR_draco_mesh_compression, triangles only,
                           lossy; meshopt: EXT_meshopt_compression, every buffer, 16-bit positions)
      --gltf-draco-bits <n>
                           Draco's position quantization, bits over each part mesh's extent (default 14)
      --gltf-instancing    each part placed more than once as one node with EXT_mesh_gpu_instancing (required),
                           out of the assembly tree, losing its occurrence names (edges, curves and points stay
                           a node per placement)
      --gltf-separate-bin  .gltf: the buffer in a .bin beside it, named after it, instead of embedded as base64
                           (a third bigger); not to standard output
      --gltf-manifold      EXT_mesh_manifold on each part mesh whose vertices are one by the model's topology and
                           form an oriented 2-manifold, so readers needn't weld (needs --gltf-compression
                           meshopt or none)
      --3mf-colorgroup     3MF: colours as the Materials extension's colorgroup (print colours, opaque) instead
                           of basematerials (display colours)
      --3mf-assembly       3MF: one build item, the assembly as components, instead of an item per placed part
      --3mf-surfaces       3MF: meshes that aren't closed manifolds, and parts the source says are open, as
                           surface objects instead of left out
      --stl-ascii          STL: ASCII rather than binary
      --obj-up <y|z>       OBJ: the up axis written, Y (the default: as most OBJ readers take it) or the model's Z
      --step-schema <ap242|ap214>
                           STEP: the schema (default ap242; ap214 for older readers, without tessellated geometry)
      --step-meshes        STEP: meshes written as tessellated geometry (AP242), each part's under the target:
                           a B-rep part's beside its exact geometry, for readers that can't mesh it, a part without
                           a B-rep's as its shape; without it, no meshes, and a part without a B-rep isn't written
                           (always on from input without B-reps)
      --encoding <name>    the text encoding of names written in raw non-ASCII bytes (Part 21 asks for ASCII
                           with escapes): auto (default: guessed per file, said in a warning), utf-8, gbk,
                           shift_jis, euc-kr, windows-1250, windows-1251, iso-8859-1
      --no-drop-degenerate keep the file's triangles with two corners at one position (default: dropped, an info
                           each part)
      --no-repair-nested-edges
                           STEP: read an ORIENTED_EDGE nested in another (Part 42 forbids it) as it is, rather
                           than as the edge that joins its loop's gap (default: repaired, a warning each)
      --crease-angle <deg> 3MF, STL and OBJ input: edges between triangles whose normals differ by more than this
                           shade sharp, 0 to 180 (default 30)
      --appearance <file>  the viewer's hiding, opacity and reveal (its Save Appearance...): overrides by node key,
                           the whole of the appearance (the file's own hiding replaced); a key naming nothing
                           warned of and left out
      --hide <key>         hide this node (repeatable), after --appearance's: a key is a tree path (as
                           --subtree's), or #<id> a scene id's placements, with a part's faces/face#<id> below it
      --only <key>         only these nodes shown (repeatable): every other top hidden, in the model's frame
      --subtree <path>     only this node of the model's tree and what's beneath it, in its own frame (its placement
                           the identity); a tree path, as the viewer's Copy Tree Path gives it: names from the top
                           joined by /, the k-th sibling of a name name:k; only it is healed, meshed and written
      --heal, --no-heal    heal the parts' B-rep models before anything else reads them (cad-heal), or leave them
                           exactly as imported (default: healed); what healing
                           changed is in the warnings, a tolerance grown past its limit an error
      --heal-on <fixes>, --heal-off <fixes>
                           these fixes on or off (comma-separated), healing on: strayPole, pcurveMissingOnPlane,
                           pcurveMissingOnElementary, pcurveMissingOnFreeForm, pcurveReparam, pcurveReplace,
                           pcurveEnds, edgeTolerance, vertexTolerance, orientShells, pcurveTight, coincidentEdges,
                           trimOvershoot, vertexOnEdge, vertexSplit, looseSide, poleClose, shortEdgeCollapse,
                           sliverCollapse, segmentJoin, loopSense, flatPieceDrop, finDrop, lineOnVertices,
                           curveFromFaces, edgeSew, cornerSplit, poleEdgeDrop, surfaceFace (all on by default but
                           cornerSplit, shortEdgeCollapse and the pcurveMissing ones, which make a p-curve for every
                           bare use on planes, on cylinders, cones, spheres and tori, and on other surfaces;
                           pcurveMissing: the last two;
                           orientShells turns a solid's shell facing into its material; pcurveTight fits p-curves
                           tightly where the loose projections collapse a face; coincidentEdges merges consecutive
                           edges within their tolerance of each other, removing a face left with no area;
                           trimOvershoot trims two edges crossing near their vertex at the crossing; vertexOnEdge
                           gives two loops of a face meeting at a point a shared vertex there; vertexSplit gives a
                           vertex whose uses meet at points apart a vertex per point; looseSide gives a loose face
                           with one loop on a sphere or torus the side away from its neighbours, and reverses the
                           loops of a loose face on a surface not closed both ways that run against its sense;
                           poleClose closes a face's loop left open at a pole through the pole; poleEdgeDrop
                           drops an edge on a curve that is one point at a pole of its faces, merging its vertices;
                           shortEdgeCollapse collapses edges shorter than their tolerance, merging their vertices,
                           removing a face left with none;
                           sliverCollapse removes a face narrower than its tolerance along its whole length, its
                           sides made one edge; segmentJoin joins a curve-bounded face's boundary segments that meet
                           in another order or sense than the source gives; loopSense takes a face's free edge on
                           a circle the other way round where its loops would otherwise wind round its surface as
                           no face can; flatPieceDrop drops a shell's detached closed piece whose faces lie on each
                           other, facing opposite ways, within the tolerance, enclosing no volume; finDrop drops a
                           fin, two faces back to back within the tolerance still joined to the shell, closing
                           the shell along its root; lineOnVertices gives an edge whose line lies off its faces
                           while its vertices lie on them the line through its vertices, curveFromFaces the line
                           or circle its two elementary faces meet in through them; edgeSew sews faces whose free
                           edges lie on each other, joining the bodies and loose faces that connects, a closed
                           shell a solid; cornerSplit splits a vertex standing for two corners, where two faces'
                           edges cross at each, at the corners, the stretch between a new edge;
                           surfaceFace makes a part's bare B-spline surfaces faces where edgeSew sews them)
      --heal-fit <mm>      the tolerance a p-curve healing makes for a bare use is fitted within, where tighter
                           than its edge's (default 0.0025: as fine as the fine profile meshes)
  -j, --workers <n>        parts tessellated (and healed) at once, each in a worker (default: cores - 1); 0:
                           one at a time on the main thread, without a timeout
      --timeout <s>        per part, in a worker (default 120; under the analysis target
                           900); 0: none
      --cache <dir>        cache tessellations in this directory
      --cache-size <MB>    the cache's maximum size (default 1024)
      --strict             exit 3 if anything was withheld or left out: a face in error withheld, a part
                           written without meshes, an appearance key naming nothing (the output is written all the
                           same)
      --target <name>, --rendering, --manufacturing, --analysis
                           what the meshes are for (cad-scene's README): the target's meshing limits asked of the
                           backends, each face's mesh chosen between the backend's and the fallback's by its
                           levels, a face in error withheld (a hole in its part), a part failing the target (no
                           mesh, or under manufacturing and analysis a mesh not a closed manifold, the holes
                           counted) written without meshes (3MF: left out), each said in a warning (default: 3MF
                           and STEP with --step-meshes manufacturing, glTF rendering)
      --failing-parts <leave-out|refuse|write>
                           the parts failing the target: written without their meshes (leave-out, the default),
                           the run failed (refuse: exit 4, nothing written), or written with them all the same
                           (write); each way said in a warning, or refuse's error
      --all-or-nothing     --failing-parts refuse
      --keep-failing-faces the faces in error under the target kept in the mesh, each still said as an error,
                           rather than withheld; not with --all-or-nothing
      --describe-target <name>
                           print the target's levels, each criterion's true limit, its meshing limits and when
                           the fallback is asked; exit
  -v, --verbose            the summary lists every error, warning and note, not the first 20 errors and warnings,
                           and says the time per part in a worker
  -q, --quiet              no summary on standard error
      --summary-json <file>
                           also write the summary as JSON to this file (the counts, times, failing parts and faces
                           withheld by criterion, each part's mesh written and where it came from: ConvertSummary),
                           with --quiet too
  -h, --help               show this help
```

```sh
kerne-cli convert motor.step -o motor.glb                                        # OCCT, medium, faces only, Draco
kerne-cli convert --coarse motor.step -o motor.glb                               # fewer triangles (0.2 mm, 30 degrees)
kerne-cli convert --fine -d 0.02 part.stp -o part.glb                            # fine's angle, a 0.02 mm distance
kerne-cli convert motor.step -o motor.glb --gltf-compression meshopt --extras    # meshopt, with ids for picking
kerne-cli convert motor.step -o motor.glb --gltf-instancing                      # repeated parts as GPU instances
kerne-cli convert motor.step -o motor.glb --with-edges --with-curves             # with B-rep edges and wireframes
kerne-cli convert motor.step -o motor.gltf --with-edges --gltf-separate-bin      # motor.gltf + motor.bin
kerne-cli convert motor.step -o motor.3mf --3mf-assembly --3mf-colorgroup        # one item, components following the tree
kerne-cli convert -b occt -d 0.05 --angular-deflection 15 part.stp -o part.glb   # OCCT, finer
kerne-cli convert --cache ~/.cache/kerne big.stp -o big.glb                  # a second run reads the meshes from the cache
cat part.stp | kerne-cli convert - -f glb -o - > part.glb                        # standard input to standard output
kerne-cli convert scan.stl -o scan.3mf                                           # a mesh, as it is, into 3MF
kerne-cli convert model.gltf -o model.obj --unit mm                              # model.obj + model.mtl, in millimetres
cat part.obj | kerne-cli convert - -i obj -f stl -o - > part.stl                 # standard input in a mesh format
kerne-cli convert --strict part.stp -o part.glb || echo "something left out"    # exit 3 if a face or part was left out
kerne-cli convert part.stp -o part.3mf --failing-parts refuse                    # nothing written if a part fails manufacturing
kerne-cli convert part.stp -o part.glb --analysis                                # the analysis target, its stricter limits
```

The summary, for example:

```
1 parts (1 of 1 brep parts tessellated), 1 placed; 5628 triangles; 0.1 MB written
import 0.0 s, tessellation 0.5 s (medium: 0.1 mm, 15 deg), export 0.0 s
meshes written: 1 tessellated (0 with faces by the fallback), 0 from the file; parts without one: 0
0 errors, 0 warnings, 1 notes
```

For programs, the same summary as data: `--summary-json <file>` writes it as JSON (with `-q` too), and `convert(argv, io, { onSummary })` hands it over in the same process (`ConvertSummary`): the exit code; the parts (all, B-rep, tessellated, placed; those that failed to tessellate, each with its errors' codes and data (a pool's time limit, for one, `errorCode` `cpuTimeout` or `timeout`), and those failing the target, each by index and source id); the definitions placed nowhere, dropped before healing and not written (`unplaced`: how many components and parts; absent where there were none); triangles; bytes written; the profile, deflections and target; the times in ms (import, tessellation with healing's time in it, export, and each phase's parts' time, `work`); each mesh cache's counts; the errors, warnings and notes counted, and every diagnostic said (`diagnostics.list`: each one's severity, code, data and source, the whole list, whatever the text lists: on a large model, a `face.verdict` for each of many faces), as `SaidDiagnostic`; under a target the faces withheld, with how many are in error by each criterion (a face under each it's past); whether `--keep-failing` kept faces; and the pool's time per part in ms (0: none; absent without a pool); and, meshed with a fallback backend, what it meshed: parts whole (by why: the first backend's problem's kind, a thrown one's `errorCode`), and the parts with faces by it and those faces; and under a target, each part's mesh in the output and where it came from (`exportMeshes`, `ExportMeshRef`: tessellated, with the backend and its version, the fallback backend and how many faces it made, or `all`; read from the file; or none), with how many faces were withheld from it (the text counts them in a line). The JSON is written in pieces, the lists an entry a line, so a long list never makes one string. Read it rather than the text, which is for people and may change. `convert(argv, io, { onProgress })` is told the progress as it goes (`ConvertProgress`: the parts healed and to heal, meshed and to mesh), each time a part is healed or meshed, as the terminal's progress line, but whatever `-q` and wherever standard error goes: a caller that watches for a hung run can tell a long one from it.

Where `convert` stops before converting, it says why as a code and data: a `ConvertRefusal` (`refusals.ts`), handed to `opts.onRefused` (`code`, `data`, `exit`: 1 for a usage refusal, such as `notAllowed` with the option, the value given and those allowed, or `onlyFor` with the option and the output format it applies to; 2 for a failure: `read`, `write`, `backendStart`, `heal`, with the file system's `nodeCode` where it gives one). Standard error says its words (`refusalMessage`, one builder per code), then for a usage refusal the usage.

What each format holds:

| | glTF / GLB | 3MF |
|---|---|---|
| Tree | a node tree following the assembly; a node per placed part (with `--gltf-instancing`, a node per repeated part, under the root) | by default a build item per placed part at its world transform (slicers may rearrange them), the instance path as its part number; `--3mf-assembly`: one item, nested component objects |
| Sharing | a mesh per look, shared across nodes | a mesh object per look |
| Units, axes | metres (or `--unit`'s, which readers take for metres) and Y up, in each top node's matrix (no root node of ours) | the source's unit where 3MF has a name for it (`unit="inch"`), else millimetres, or `--unit`'s |
| Colours | `pbrMetallicRoughness`, linear base colour, alpha blending | `basematerials` with alpha; `--3mf-colorgroup` the Materials extension (opaque) |
| Metadata | names; the source's copyright in `asset.copyright`; with `--extras`, STEP ids, properties (the file's too), per-face ranges in `extras` (with Draco, faces as a `_FACE` vertex attribute) | names, part numbers, the instance path as the item's part number; the core spec's metadata from the source (`Designer`, `CreationDate`, and a 3MF source's `Title`, `Description`, `Copyright`, `LicenseTerms`, `Rating`); with `--extras`, its names in `kerne:path` and the file's properties |
| Compression | Draco (`KHR_draco_mesh_compression`, the triangles), or meshopt (`EXT_meshopt_compression` with `KHR_mesh_quantization`, every buffer), or none | deflate (zip) |
| Hidden instances | left out (or `KHR_node_visibility` with `--keep-hidden`) | left out (or kept) |
| Edges, curves, points | `LINES`, `POINTS` child nodes, on request (lit, or unlit with `--unlit-lines`) | none (3MF has no lines) |
| Open shells (meshes that aren't closed manifolds, and parts the STEP file says are open shells) | written | left out with a warning (or `surface` objects with `--3mf-surfaces`) |

**STL and OBJ** hold less: no tree, names or instancing. STL (manufacturing target, millimetres unless `--unit`, Z up) has every placed part's triangles in world coordinates with a facet normal each, no colours, binary unless `--stl-ascii` ([`stl-export`](https://github.com/ncotb/kerne/blob/main/packages/stl-export/README.md)). OBJ (rendering target, metres unless `--unit`, Y up) has an object per placed part by its placed name, a group per face, its colours in an MTL file written beside it and named after it (so not to standard output), edges and curves as polylines on request ([`obj-export`](https://github.com/ncotb/kerne/blob/main/packages/obj-export/README.md)).

**Appearance** (`--appearance`, `--hide`, `--only`): the viewer's hiding, opacity and reveal, as its Save Appearance... writes them (cad-scene's appearance files: versioned JSON, each override's node by its key), applied to the scene before it's written as the viewer's Export... applies its own (cad-scene's `appearanceEdits`), so the same file and settings make the same bytes on either side; the viewer's Copy CLI command (in Export...) gives the command. A key is a tree path (as `--subtree` takes, `%`, `/`, `:` and `#` in names escaped), or `#<id>`, the placements a scene id names (an occurrence's or part reference's, a component's or a part's, in every instance), followed below a part by its detail's path (`faces`, `faces/face#12`). A file is the whole of the appearance, the file's own hiding replaced; without one, `--hide` and `--only` start from the file's. A file that isn't one of this version is refused (`appearance`, exit 1); a key naming nothing is warned of (`appearance.noMatch`) and its override left out (`--strict`: exit 3); what the formats can't say (a face hidden in a placement still shown, triangle edges) is warned of (`appearance.unwritable`); a file made on another model (another SHA-256 than the input's, else another name) is warned of (`appearance.otherModel`).

**Mesh input** (glTF, GLB, 3MF, STL, OBJ: [`importers`](https://github.com/ncotb/kerne/blob/main/packages/importers/README.md)) has no B-reps, so nothing is healed or meshed and no backend starts: each part is written with its file's mesh, judged under the target as a STEP file's meshes are, and the options that apply to B-reps alone (the backends, profiles and deflections, healing, `--with-edges`, `--timeout`, `--cache`, `--encoding`) are refused (`needsBrep`), and `--crease-angle` with input whose file gives its normals (STEP, glTF, GLB: `needsCreases`). The importers' choices (`--no-drop-degenerate`, `--no-repair-nested-edges`, `--crease-angle`) are @ncotb/importers' `ImportChoices`, which the viewer's Import settings take by the same names; `--no-oct-normals` is its `octNormals` too, the file's meshes' normals kept as floats as the backends' are. STEP output from it writes its meshes as AP242 tessellated geometry without `--step-meshes`. A .gltf's buffers and an OBJ's MTL files are read from beside it (from standard input, none: a .gltf naming a buffer doesn't read, an OBJ is written uncoloured, warned of).

**Empty assembly nodes**, those with nothing to draw beneath them (only parts that failed to tessellate, external references, hidden parts left out), are left out of glTF output unless `--keep-empty`; 3MF never writes them.

**glTF instancing** (`--gltf-instancing`) and **glTF compression** (`--gltf-compression`, `--gltf-draco-bits`): what each does, and what it costs, is in [`gltf-export`'s README](https://github.com/ncotb/kerne/blob/main/packages/gltf-export/README.md#what-it-writes).

Every mesh output has a target (`packages/cad-scene/README.md`, "Targets"): rendering for glTF, manufacturing for 3MF and for STEP with `--step-meshes` (`--target`, `--rendering`, `--manufacturing` or `--analysis` gives another; STEP without `--step-meshes` meshes nothing, so takes none). Best effort by default: a face in error under it is withheld, its part written with a hole; a part failing it (no mesh, or under manufacturing and analysis a face withheld or a mesh not a closed, oriented manifold) is written without meshes (glTF a node without a mesh, 3MF left out), a warning naming the parts; exit 0, or 3 with `--strict` where anything was withheld or left out. `--failing-parts write` writes such parts with their meshes all the same (a warning; `--strict` exits 3), and `--failing-parts refuse` (or `--all-or-nothing`) makes a part failing the target fail the run (exit 4, nothing written, the failing parts and faces in the summary), a part without a B-rep among them where the file mesh it keeps has a face in error under the target (best effort writes it as it is, with a warning); `--keep-failing-faces` keeps the faces in error in the mesh, each still said as an error. Faces withheld and warned of are counted in the summary per part (`--summary-json`: `parts.failing`, `parts.withheld`, `withheld`). OCCT's own messages are kept as warnings on their parts, not printed. Over the 517 corpus files, a run with the defaults takes about 200 s in all with 9 workers, nearly all of it tessellation; exporting is 6 s for glTF (with Draco) and 33 s for 3MF. The corpus's GLBs come to 34.5 MB with Draco, against 411 MB uncompressed; with edges and curves (which Draco leaves as they are), 90 MB with Draco and 109 MB with meshopt, against 461 MB.

## `kerne-cli serve`: one session for kerne viewers

```
Usage: kerne-cli serve [options]

Serves one CAD session to any number of kerne viewers as its clients: the server holds the scene and does the
work, each client draws it and sends what its user does. Runs until interrupted.

Options:
  -h, --help               show this help
      --host <address>     the address to listen on (default 127.0.0.1: this machine only, over http); one
                           not loopback opens the network, always over https
      --port <n>           the port (default 5181; 0: any free one)
      --cert <file>        the certificate (PEM) for https; with --key
      --key <file>         its private key (PEM); without both, a --host not loopback makes a self-signed certificate
                           (localhost and the host's names, valid 30 days)
      --password <p>       every client logs in with this password, all as one user
      --password-file <f>  the same, the password the file's first line (a command line shows in ps)
      --user <name:pass>   a user who may log in (repeatable); each event names its user
      --users-file <f>     users from a file, a name:password a line
      --root <dir>         a directory clients open files from (repeatable)
      --client <dir>       the viewer's build, served at / (default: from a checkout, its packages/kerne-gui/dist
                           once built; installed from npm, the @ncotb/kerne-gui-build package where it's installed
                           too; else serve serves no viewer and says how to get one)
      --upload-limit <MB>  the largest file a client may upload (default 1024)
      --upload-total <MB>  the most the uploads kept may have together (default 4 times --upload-limit)
      --blob-budget <MB>   the most memory meshes, models and exports are kept in (default a quarter of RAM)
      --no-compress        keep and send meshes, models and exports as they are (default: each compressed once,
                           brotli, kept so and sent so to the browsers that take it, about a third of the size)
  -j, --workers <n>        parts tessellated (and healed) at once, each in a worker (default: cores - 1)
      --cache <dir>        cache tessellations in this directory
      --cache-size <MB>    the cache's maximum size (default 1024)
      --allow-host <name>  another host name clients reach the server by directly, on its port (repeatable)
      --origin <url>       the address clients use through a proxy that ends TLS, such as tailscale serve
                           (https://box.tailnet.ts.net): accepted as Origin and Host (repeatable)
      --out <dir>          also write each export's file here, as well as sending it to the client that asked
      --log <file>         write every event to this file, a line of JSON each
```

A server holds **one session** (`@ncotb/kerne-session`): one scene, its appearance overrides, the selection, the meshing and healing settings, mesh edge detection's values and one undo stack (the first open isn't undone, as in the standalone viewer: there's no empty scene to go back to), shared by every client; what a user looks at (camera, sections, the tree's folds) stays each client's own. A client sends commands; the server checks each, gives the result the next number and sends it to every client, the sender too, as an event, so every client goes through the same states (a digest on some events checks it). A command refused goes to its sender alone, with a code and data. A client joining is sent the few events that make the state as it is, never the history.

- **Where:** this machine only, over plain http, by default (a loopback `--host`, `localhost`, `127.0.0.1` or `::1`, too, unless `--cert` and `--key` are given); any other `--host` opens the network and is then always https (`--cert` and `--key`, else a self-signed certificate made at startup on every platform, with `node-forge`: valid from an hour before it's made, for a device whose clock is a little behind, for 30 days, for `localhost`, the `--host` address and, for `0.0.0.0` or `::`, this machine's name, its `.local` name and its addresses, and every `--allow-host`; kept in memory only, so browsers warn of a new one at each start).
- **The connection:** a WebSocket at `/session`, JSON text (kerne-session's `ClientMessage` and `ServerMessage`); a `beat` after 40 ms of saying nothing; a client whose unsent messages pass 64 MiB is closed and joins again when it can.
- **Large data by hash:** meshes, models and exports are blobs named by SHA-256, `GET /blob/<hash>` (immutable, cached by the browser), kept in memory under `--blob-budget` (each compressed once, some time after it's made, with brotli at quality 5 on zlib's threads, and kept so where that's smaller: about a third of the size for meshes and B-rep models; sent so, as `Content-Encoding: br`, to a client whose `Accept-Encoding` takes it, decoded for any other, and plain until it's compressed; `--no-compress` keeps and sends everything as it is), the least recently used first, never one the session's current events name (their `blobs`). Blobs the work has put are kept until it next says something, so an event never names one already gone. An export's file is fetched only by the user whose client asked for it, `GET /export/<hash>`, kept until that user's next export ends or for 10 minutes, and also written under `--out` where given (a write that fails ends the export failed, `serve.writeFailed`). Blobs are `private` to caches, so a shared cache behind a proxy never hands one out.
- **Files:** a client opens files from the roots (`GET /roots`, listed as a content root is; an `open` names a root's index and a path in it, checked segment by segment and refused with `serve.noRoot` or `serve.badPath`), or uploads one (`POST /upload`, streamed to a file, at most `--upload-limit`, `serve.tooLarge`, and the uploads kept at most `--upload-total` together, `serve.uploadsFull`; `?name=` the file's name, which its importer goes by, a name with no `/`, backslash or NUL, not `.` or `..`, else `serve.badRequest`), whose answer is `{ upload, size, source }`, `source` what an `open` of it gives (`{ files: [{ upload, name }] }`), and names its id (`serve.noUpload`). An upload is deleted once no source names it: neither the one open nor one an undo or redo would open again.
- **The open source's files:** `GET /source/<n>` (and HEAD) answers the n-th file of the source open (`files[n]`, a root's file or an upload) as a download (`Content-Disposition: attachment` with its name), its bytes as they are on disk now, read whole; `X-Kerne-Changed: 1` where its size or SHA-256 differs from what the open read (a root's file changed since; not said before the open has read it); `serve.notFound` with nothing open, an n out of range (written as `0`, `1`, ...), or a file gone.
- **The work:** the session's work (opening, meshing, detecting edges, exporting) is a `Pipeline`'s (kerne-session's `wire.ts`): the one its host gives `serve`, else serve's own, kerne-pipeline's in one worker thread (`workerPipeline`), so serve's thread only passes messages and keeps its connections and beats however long an import takes. Its meshing workers (`--workers`, by default one fewer than the cores: the server's own, so a client's `settings` naming `workers` is refused whole with `serve.hostSetting`, data `{ setting }`, and the session's settings never hold it) and mesh cache (`--cache`, `--cache-size`, none by default) are made in that thread, its settings the medium profile's with tess-kerne the backend and SMLib the fallback, which the session starts with and `/session.json`'s `backends` says. A work that fails for the worker itself, not its model, ends failed with `workerLost` (the thread ended; the next work starts another) or `setupFailed` (its pools couldn't be made) as its detail's `code`, said on standard error too (`serve.workerLost`, `serve.setupFailed`).
- **Logins** (the server's own page, `GET /login`, its form answered with the page again, saying why, where a login fails; a button shows the password typed): none; one password (`--password`, `--password-file`), every client the same user; or users (`--user name:pass`, `--users-file`), each event naming its user. `POST /login` sets a session cookie (HttpOnly, SameSite=Strict, Secure over https, 256 random bits, in memory only), which every other route checks (`serve.loginNeeded`); passwords are compared in constant time, and five failed logins a minute from one address are refused (`serve.rateLimited`). Opening the network without a login is allowed, and warned of.
- **Origin and Host,** with or without a login: every request's Host must be one the server answers to (its addresses and names, `--allow-host`, or an `--origin`'s host and port; `serve.badHost`), and the WebSocket's upgrade and every request that isn't a GET must come from its own origin or exactly an `--origin` (scheme, host and port; `serve.badOrigin`), so no other page the user visits can drive it. `--allow-host` adds a name for the server itself, on its own port and scheme; `--origin` an address in front of it that isn't the server's own. Forwarded headers (`X-Forwarded-*`) are never read.
- **Other ways to https,** beside the built-in certificate: a certificate the browsers already trust, given with `--cert` and `--key` (from [mkcert](https://github.com/FiloSottile/mkcert), a local certificate authority installed on each device, or `tailscale cert`, a real certificate for the machine's name on a tailnet); or `tailscale serve` (or another reverse proxy) ending TLS in front of the server left on loopback, its address given with `--origin` (`tailscale serve --bg 5181`, then `kerne-cli serve --origin https://<machine>.<tailnet>.ts.net`). A login's cookie is Secure where the server serves https or an `--origin` is https. Behind a proxy every client comes from the proxy's address, so the limit on failed logins (5 a minute per address) is shared by all of them.
- **The client:** the viewer's build, served at `/`, with `/session.json` (that this is a server, its version, the user logged in). `--client <dir>` names the build. Without it, `serve` run from this repository's checkout serves the checkout's `packages/kerne-gui/dist` where it holds a build (an `index.html`), found from kerne-cli's own place, not the working directory. Installed from npm, it serves the build of [`@ncotb/kerne-gui-build`](https://www.npmjs.com/package/@ncotb/kerne-gui-build) where that package is installed beside it (`npm install @ncotb/kerne-gui-build`, at kerne-cli's version): an optional peer, which npm doesn't install by itself, so those who only convert files don't get the viewer's 18 MB. With neither, `serve` starts serving no viewer (`/` answers `serve.notFound`) and says so on standard error (the notice `serve.noClient`, with how to get one: `npm run build -w @ncotb/kerne-gui` in a checkout, installing the package elsewhere, or `--client`). `--client` always wins. The viewer's page (`/`, `/index.html`) is served with `<meta name="kerne-session" content="1">` inserted before its first `</head>`, so the page knows at once that it's a server's client, with no request that would fail in a standalone viewer (a page without `</head>` as it is); every other file as it is. No service worker: the build's `registerSW.js` is answered with an empty script, and `sw.js` and `workbox-*.js` with `serve.notFound`, since the worker's precache would hand out the page without that tag.
- `--log` writes every event as a line of JSON, a recording of the session.

## As functions

The command and its subcommands, also as functions: `kerneCli(argv, io, opts?)` takes the arguments as the command line has them (the subcommand first), `convert(argv, io, opts?)`, `serve(argv, io, opts?)`, `step2json(argv, io)`, `pack(argv, io)` and `unpack(argv, io)` those after it (`serve`'s `opts` give it a `pipeline` and the `settings` its session starts with, in place of its own; `startServer` runs a server without the command line); each also takes the streams to use (`{stdin, stdout, stderr}`) and returns the exit code. `bin/kerne-cli.ts` calls `kerneCli` with the process's arguments and streams; tests and other programs can call them with their own.

```ts
import { convert, step2json } from '@ncotb/kerne-cli';

const io = { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr };
const code = await convert(['assembly.stp', '-o', 'assembly.glb', '--with-edges', '-q'], io);   // 0
await step2json(['-m', 'semantic', 'assembly.stp', '-o', 'assembly.sem.json', '-q'], io);        // 0
```

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture and the other packages; each output format's package documents what it writes.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/kerne-cli.
