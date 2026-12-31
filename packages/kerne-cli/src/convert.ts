// kerne-cli convert: a model file (STEP, glTF, 3MF, STL or OBJ: @ncotb/importers' formats) to a tessellated format,
// or to STEP. See the package's README.md and each format's package README.
//
//   import (step-import; the others by @ncotb/importers, their meshes passing through: nothing healed or tessellated,
//   each part's export mesh its file's, judged under the target) -> heal every part's model (cad-heal, --heal: in the
//   pool's workers, or one without a backend when nothing is meshed) -> judge and choose the file's meshes against
//   the healed models (cad-scene's judgeFileMeshes, chooseFileMeshes) -> tessellate the parts left (a backend, in
//   that pool unless --workers 0, cached with tess-cache when --cache names a directory; a fallback backend, its own
//   pool and cache, for the parts
//   the first fails: cad-scene's FallbackTessellator, its results tidied in the first's pool)
//   -> the export view (cad-scene)
//   -> an exporter, chosen by the output's extension or --format. STEP output writes the exact geometry, so nothing
//   is meshed or written as a mesh unless --step-meshes asks for meshes (without, a part without a B-rep isn't
//   written). A summary and the diagnostics go to standard error.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, type Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { DEFAULT_MESH_PROFILE, describeTarget, edgeAngle, exportView, FallbackTessellator,
  MESH_PROFILE_NAMES, MESH_PROFILES, meshDeflections, meshProfileOf, partInstances, LENGTH_UNITS, poolTidier,
  poolThinner, TARGET_NAMES, TARGETS, targetTimeoutMs, coded,
  chooseFileMeshes, judgeFileMeshes, judgeMeshJob, measureScene, type MeshJudger, poolJudge, poolMeasurer,
  tessellateScene,
  type Criterion, type Deflections,
  type Diagnostic, type ExpectedFrom, type Mesh, applyFailing, type FailingParts, appearanceEdits, type AppearanceEntry,
  type AppearanceFile, otherModel, readAppearance, type TreeNodeRef,
  type ExportView, hasCode, type LengthUnitName,
  type MeshProfile, type Scene, subScene, dropUnplaced, type TargetName, type Tessellator, type Tidier, TreePaths,
    workTimes, type Thinner, type WorkTimes } from '@ncotb/cad-scene';
import { threemf } from '@ncotb/3mf-export';
import { DEFAULT_IMPORT_CHOICES, formatOf, type ImportChoices, importModel, INPUT_FORMAT_NAMES, INPUT_FORMATS,
  type InputFormat, type ModelInput, resourcesNamed, withImportChoices } from '@ncotb/importers';
import { obj } from '@ncotb/obj-export';
import { stl } from '@ncotb/stl-export';
import { glb, gltfJson, type Compression, type GltfOptions } from '@ncotb/gltf-export';
import { fixesNamed, HEAL_BY_DEFAULT, HEAL_FIXES, type HealFix, type HealSceneOptions, PCURVE_FIT_TOLERANCE,
  poolHealer } from '@ncotb/cad-heal';
import { healImported, importStep } from '@ncotb/step-import';
import { KEEP_FAILING, MAX_MIN_ANGLE_DEGREES } from '@ncotb/tess-kerne/options';
import { readStep, TEXT_ENCODINGS, type TextEncoding } from '@ncotb/step-parser';
import { CachedTessellator, FileStore, DEFAULT_FILE_BYTES } from '@ncotb/tess-cache';
import { DEFAULT_TIMEOUT_MS, KernePool, type ModuleBuilds, oracleHere, PooledTessellator, poolTriage,
  withOracleVersion }
  from '@ncotb/kerne-workers';
import { triageJob } from '@ncotb/kerne-workers/triage-job';
import { exportStep, StepTessellator, type StepSchema } from '@ncotb/step-export';
import { init as initGeom } from '@ncotb/cad-geom';
import { init as initOracle } from '@ncotb/cad-oracle';
import type { Io } from './step2json.ts';
import { type RefusalCode, type RefusalData, ConvertRefusal } from './refusals.ts';

interface Format {
  extensions: string[];
  description: string;
  /**
   * Its file beside the output (so then not to standard output): with --gltf-separate-bin (else embedded), or
   * always (`sidecarAlways`: OBJ's MTL).
   */
  sidecar?: string;
  sidecarAlways?: boolean;
  /** Options that don't apply to it, refused as notFor (STL's and OBJ's: 3MF's and STEP's are their own rules). */
  refuses?: readonly ConvertOption[];
  /** The name notFor gives it. */
  notForName?: 'stl' | 'obj';
  /** Takes the --gltf-* options. */
  gltf?: boolean;
  /** Takes the --3mf-* options; has no lines (no --with-edges, --with-curves, --unlit-lines), no double-sided faces. */
  threemf?: boolean;
  /** STEP: the exact geometry, so meshed only with --step-meshes; takes the --step-* options, not the mesh ones. */
  step?: boolean;
  /** The target its meshes are judged by unless --target says otherwise (cad-scene's README). */
  target: TargetName;
  write(scene: Scene, view: ExportView, opts: FormatOptions): Promise<Written> | Written;
}

interface FormatOptions {
  name: string;
  doubleSided: boolean;
  keepHidden: boolean;
  /** The sidecar's file name, beside the output, for formats with one; empty: embedded. */
  sidecar: string;
  unlitLines: boolean;
  colorgroup: boolean;
  assembly: boolean;
  surfaces: boolean;
  extras: boolean;
  /** Each mesh's records: glTF and 3MF in our extras, STEP beside its meshes. */
  meshRecords: boolean;
  compression: Compression;
  dracoBits: number;
  instancing: boolean;
  /** glTF: EXT_mesh_manifold where a part mesh's classes are by topology. */
  manifold: boolean;
  keepEmpty: boolean;
  stepSchema: StepSchema;
  /** STEP: the target its meshes are for, with --step-meshes; absent: no meshes written. */
  stepMeshes?: TargetName;
  /** Millimetres per unit written; absent: the format's default. */
  unit?: number;
  /** STL: ASCII rather than binary. */
  stlAscii: boolean;
  /** OBJ: its up axis, Y (the usual) or the scene's Z. */
  objUp: 'y' | 'z';
}

interface Written {
  chunks: Iterable<string | Uint8Array>;
  /** The sidecar's contents, for formats with one. */
  sidecar?: Uint8Array;
  /** Complete once `chunks` has been read through. */
  diagnostics?: Diagnostic[];
}

const FORMATS: Record<string, Format> = {
  glb: {
    extensions: ['.glb'],
    description: 'glTF 2.0, binary',
    gltf: true,
    target: 'rendering',
    write: async (scene, view, o) => {
      const r = await glb(scene, view, gltfOptions(o));
      return { chunks: [r.bytes], diagnostics: r.diagnostics };
    },
  },
  gltf: {
    extensions: ['.gltf'],
    description: 'glTF 2.0, JSON with its buffer embedded (or in a .bin beside it: --gltf-separate-bin)',
    sidecar: '.bin',
    gltf: true,
    target: 'rendering',
    write: async (scene, view, o) => {
      const r = await gltfJson(scene, view, o.sidecar || undefined, gltfOptions(o));
      return { chunks: [r.json], sidecar: r.bin, diagnostics: r.diagnostics };
    },
  },
  step: {
    extensions: ['.stp', '.step'],
    description: 'STEP AP242 (AP214: --step-schema), exact geometry; meshes with --step-meshes',
    step: true,
    // (With --step-meshes; without, nothing is meshed.)
    target: 'manufacturing',
    write: (scene, _view, o) => {
      const x = exportStep(scene, { name: o.name, schema: o.stepSchema, meshRecords: o.meshRecords,
        ...(o.stepMeshes ? { meshes: { target: o.stepMeshes } } : {}),
        ...(o.unit !== undefined ? { unit: o.unit } : {}) });
      return { chunks: x.chunks, diagnostics: x.diagnostics };
    },
  },
  '3mf': {
    extensions: ['.3mf'],
    description: '3MF core, closed meshes (an item per placed part; colours as basematerials)',
    threemf: true,
    target: 'manufacturing',
    write: (scene, view, o) => {
      const r = threemf(scene, view, {
        name: o.name, colors: o.colorgroup ? 'colorgroup' : 'basematerials', build: o.assembly ? 'assembly' : 'parts',
        nonManifold: o.surfaces ? 'surface' : 'omit', hidden: o.keepHidden ? 'keep' : 'omit', extras: o.extras,
        meshRecords: o.meshRecords,
        ...(o.unit !== undefined ? { unit: o.unit } : {}),
      });
      return { chunks: r.chunks, diagnostics: r.diagnostics };
    },
  },
  stl: {
    extensions: ['.stl'],
    description: 'STL, binary (ASCII: --stl-ascii): triangles in world coordinates, no names or colours',
    target: 'manufacturing',
    refuses: ['with-edges', 'with-curves', 'unlit-lines', 'double-sided', 'keep-empty', 'extras'],
    notForName: 'stl',
    write: (scene, view, o) => {
      const r = stl(scene, view, { encoding: o.stlAscii ? 'ascii' : 'binary', hidden: o.keepHidden ? 'keep' : 'omit',
        name: o.name, ...(o.unit !== undefined ? { unit: o.unit } : {}) });
      return { chunks: r.chunks, diagnostics: r.diagnostics };
    },
  },
  obj: {
    extensions: ['.obj'],
    description: 'Wavefront OBJ, an object per placed part, its colours in an .mtl beside it',
    sidecar: '.mtl',
    sidecarAlways: true,
    target: 'rendering',
    refuses: ['unlit-lines', 'double-sided', 'keep-empty', 'extras'],
    notForName: 'obj',
    write: (scene, view, o) => {
      const r = obj(scene, view, { mtl: o.sidecar, up: o.objUp, hidden: o.keepHidden ? 'keep' : 'omit',
        ...(o.unit !== undefined ? { unit: o.unit } : {}) });
      return { chunks: r.chunks, ...(r.mtl ? { sidecar: r.mtl } : {}), diagnostics: r.diagnostics };
    },
  },
};

/** The command line's options that a format may refuse (Format's `refuses`), by name. */
type ConvertOption = 'with-edges' | 'with-curves' | 'unlit-lines' | 'double-sided' | 'keep-empty' | 'extras';

/**
 * The options that apply to B-rep parts alone (healing, meshing, the backends, STEP's text), refused with input whose
 * parts are meshes (an input format without B-reps: needsBrep). --with-edges writes B-rep edges.
 */
const BREP_OPTIONS = ['backend', 'fallback', 'min-angle', 'cap-ceiling', 'keep-failing', 'run-as', 'profile',
  ...MESH_PROFILE_NAMES, 'deflection', 'angular-deflection', 'edge-angular-deflection', 'with-edges', 'heal',
  'no-heal', 'heal-on', 'heal-off', 'heal-fit', 'timeout', 'cache', 'cache-size', 'encoding',
  'no-repair-nested-edges', 'no-quantize-positions'] as const;

function gltfOptions(o: FormatOptions): GltfOptions {
  return { name: o.name, doubleSided: o.doubleSided, hidden: o.keepHidden ? 'extension' : 'omit',
    unlitLines: o.unlitLines, extras: o.extras, meshRecords: o.meshRecords, compression: o.compression,
    dracoPositionBits: o.dracoBits, instancing: o.instancing, manifold: o.manifold, keepEmpty: o.keepEmpty,
    ...(o.unit !== undefined ? { unit: o.unit } : {}) };
}

const BACKENDS: Record<string, { module: string; export: string }> = {
  occt: { module: '@ncotb/kerne-occt', export: 'OcctTessellator' },
  smlib: { module: '@ncotb/kerne-smlib', export: 'SmlibTessellator' },
  kerne: { module: '@ncotb/tess-kerne', export: 'KerneTessellator' },
};

/** A backend made here (--workers 0) given its init options, as a pool's workers give them. */
class WithOptions implements Tessellator {
  private readonly inner: Tessellator;
  private readonly options: Record<string, unknown>;
  constructor(inner: Tessellator, options: Record<string, unknown>) {
    this.inner = inner;
    this.options = options;
  }
  get info() { return this.inner.info; }
  init() { return this.inner.init(this.options); }
  tessellate(...a: Parameters<Tessellator['tessellate']>) { return this.inner.tessellate(...a); }
  dispose() { this.inner.dispose(); }
}


/**
 * A backend run on this thread, its info naming this thread's cad-geom and cad-oracle builds besides its own, and its
 * version the area oracle's after its own, as a pool's worker names it (withOracleVersion).
 */
class WithBuilds implements Tessellator {
  private readonly inner: Tessellator;
  private readonly builds: Record<string, 'native' | 'wasm'>;
  constructor(inner: Tessellator, builds: Record<string, 'native' | 'wasm'>) {
    this.inner = inner;
    this.builds = builds;
  }
  get info() {
    return { ...this.inner.info, version: withOracleVersion(this.inner.info.version),
      builds: { ...this.inner.info.builds, ...this.builds } };
  }
  init(opts?: Record<string, unknown>) { return this.inner.init(opts); }
  tessellate(...a: Parameters<Tessellator['tessellate']>) { return this.inner.tessellate(...a); }
  dispose() { this.inner.dispose(); }
}

const defaultWorkers = () => Math.max(1, os.availableParallelism() - 1);
const degrees = (rad: number) => (rad * 180) / Math.PI;
/** Deflections as the summary and the usage show them: millimetres, and degrees to at most 2 decimals. */
const describe = (d: Deflections) => `${d.linearDeflection} mm, ${+degrees(d.angularDeflection).toFixed(2)} deg, `
  + `edges ${+degrees(edgeAngle(d)).toFixed(2)} deg`;

const INPUT_LINES = INPUT_FORMAT_NAMES
  .map((k) => `  ${k.padEnd(10)} ${INPUT_FORMATS[k].extensions.join(', ').padEnd(25)} ${INPUT_FORMATS[k].description}`)
  .join('\n');
const FORMAT_LINES = Object.entries(FORMATS)
  .map(([k, f]) => `  ${k.padEnd(10)} ${f.extensions.join(', ').padEnd(12)} ${f.description}`).join('\n');
/** parseArgs' options for the profiles' and targets' switches (--coarse, --rendering, ...), from their names. */
const SWITCHES = Object.fromEntries([...MESH_PROFILE_NAMES, ...TARGET_NAMES]
  .map((n) => [n, { type: 'boolean' as const, default: false }]));
const PROFILE_SWITCHES = `      ${MESH_PROFILE_NAMES.map((n) => `--${n}`).join(', ')}`;
const TARGET_SWITCHES = TARGET_NAMES.map((n) => `--${n}`).join(', ');
const PROFILE_LINES = MESH_PROFILE_NAMES.map((n) => `${' '.repeat(29)}${n.padEnd(8)}${describe(MESH_PROFILES[n])}`)
  .join('\n');

const USAGE = `Usage: kerne-cli convert [options] <input | -> -o <output>

Converts a model file to a tessellated format, or to STEP, chosen by the output's extension or --format. The input's
format is its extension's, or --input-format's (else STEP); '-' reads standard input; '-o -' writes standard output
(with --format). A STEP file's B-rep parts are healed and meshed; the other formats' parts are meshes, written as
the file has them (judged under the target), so the B-rep options don't apply to them.

Input formats:
${INPUT_LINES}

Output formats:
${FORMAT_LINES}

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
                           ${MAX_MIN_ANGLE_DEGREES} (default its own, 10; 0 none)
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
${PROFILE_SWITCHES}, --profile <name>
                           the meshing profile (default ${DEFAULT_MESH_PROFILE}), with its deflections:
${PROFILE_LINES}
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
                           shade sharp, 0 to 180 (default ${DEFAULT_IMPORT_CHOICES.creaseAngle})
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
                           exactly as imported (default: ${HEAL_BY_DEFAULT ? 'healed' : 'as imported'}); what healing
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
                           than its edge's (default ${PCURVE_FIT_TOLERANCE}: as fine as the fine profile meshes)
  -j, --workers <n>        parts tessellated (and healed) at once, each in a worker (default ${defaultWorkers()}); 0:
                           one at a time on the main thread, without a timeout
      --timeout <s>        per part, in a worker (default ${DEFAULT_TIMEOUT_MS / 1000}; under the analysis target
                           ${TARGETS.analysis.limits!.timeoutMs! / 1000}); 0: none
      --cache <dir>        cache tessellations in this directory
      --cache-size <MB>    the cache's maximum size (default ${DEFAULT_FILE_BYTES / 2 ** 20})
      --strict             exit 3 if anything was withheld or left out: a face in error withheld, a part
                           written without meshes, an appearance key naming nothing (the output is written all the
                           same)
      --target <name>, ${TARGET_SWITCHES}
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
`;

/**
 * The scene of the input (a file, or `-` standard input) in its format, the file dropped; `name` names an STL's part
 * and an OBJ's root. A STEP file is read as it streams in, unhealed; another format's whole, with the files it names
 * beside it (resourcesNamed; a .gltf's by URI, decoded) that are there (none from standard input): one missing is the
 * importer's to say. In a function of its own: a local of convert's, though dead, stays in its suspended frame's
 * registers across the awaits that follow, keeping the file (bytes and index) for the whole run.
 */
async function importScene(input: string, stdin: Readable, format: InputFormat, name: string,
  encoding: TextEncoding | 'auto', choices: Partial<ImportChoices>): Promise<Scene> {
  const opts = withImportChoices(choices);
  if (format === 'step') {
    const source = input === '-' ? (Readable.toWeb(stdin) as ReadableStream<Uint8Array>) : fs.readFileSync(input);
    return (await importStep(await readStep(source, { encoding }), { ...opts.step, heal: { heal: false } })).scene;
  }
  // (Copies: a Buffer from readFileSync may view a pooled ArrayBuffer, which glTF-Transform reads whole.)
  const bytes = input === '-' ? await bytesOf(stdin) : new Uint8Array(fs.readFileSync(input));
  const resources: Record<string, Uint8Array> = {};
  if (input !== '-') {
    for (const named of resourcesNamed(format, bytes)) {
      let file: string;
      try {
        file = path.join(path.dirname(input), format === 'gltf' ? decodeURIComponent(named) : named);
      } catch {
        continue;  // (A URI that doesn't decode: missing.)
      }
      if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
        resources[named] = new Uint8Array(fs.readFileSync(file));
      }
    }
  }
  const model: ModelInput = { format, bytes, resources, name };
  return importModel(model, opts);
}

/** A file's SHA-256 (hex), read in pieces. */
function fileSha256(file: string): string {
  const hash = createHash('sha256'), fd = fs.openSync(file, 'r'), buf = Buffer.alloc(1 << 20);
  try {
    for (let n; (n = fs.readSync(fd, buf)) > 0;) hash.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/** A stream's bytes, whole. */
async function bytesOf(stream: Readable): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let n = 0;
  for await (const c of stream) {
    const b = typeof c === 'string' ? Buffer.from(c) : c as Uint8Array;
    chunks.push(b);
    n += b.length;
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/** --heal-on's or --heal-off's fixes (an alias, cad-heal's FIX_ALIASES, as its fixes), or the usage error. */
function fixList(flag: 'heal-on' | 'heal-off', text: string | undefined): HealFix[] | ConvertRefusal {
  if (text === undefined) return [];
  const names = text.split(',').map((s) => s.trim()).filter(Boolean);
  const bad = names.find((n) => !fixesNamed(n).length);
  if (bad !== undefined || !names.length) {
    return new ConvertRefusal('notAllowed', { option: flag, given: bad ?? text, allowed: [...HEAL_FIXES] });
  }
  return [...new Set(names.flatMap((n) => fixesNamed(n)))];
}

/**
 * Run kerne-cli convert with these arguments (those after the subcommand); returns the exit code: 0 success, 1 usage
 * error, 2 failure (nothing written), 3 with --strict, faces withheld or parts written without meshes, 4 with
 * --all-or-nothing, parts failing the target (nothing written).
 */
export async function convert(argv: string[], io: Io, opts: ConvertOptions = {}): Promise<number> {
  // A refusal told (onRefused) and said, the usage text after a usage refusal's words; its exit code.
  const refuse = (r: ConvertRefusal) => {
    opts.onRefused?.(r);
    io.stderr.write(`kerne-cli convert: ${r.message}\n${r.exit === 1 ? `\n${USAGE}` : ''}`);
    return r.exit;
  };
  const no = <C extends RefusalCode>(code: C, data: RefusalData[C]) => refuse(new ConvertRefusal(code, data));
  // A thrown error as a failure's data: its words, and its code where it has one (the file system's).
  const said = (e: unknown) => {
    const nodeCode = (e as { code?: unknown }).code;
    return { said: (e as Error).message, ...(typeof nodeCode === 'string' ? { nodeCode } : {}) };
  };
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        output: { type: 'string', short: 'o' },
        format: { type: 'string', short: 'f' },
        'input-format': { type: 'string', short: 'i' },
        backend: { type: 'string', short: 'b' },
        fallback: { type: 'string' },
        'min-angle': { type: 'string' },
        'cap-ceiling': { type: 'string' },
        'keep-failing': { type: 'boolean', default: false },
        'run-as': { type: 'string' },
        ...SWITCHES,
        profile: { type: 'string' },
        deflection: { type: 'string', short: 'd' },
        'angular-deflection': { type: 'string' },
        'edge-angular-deflection': { type: 'string' },
        'with-edges': { type: 'boolean', default: false },
        'no-oct-normals': { type: 'boolean', default: false },
        'no-quantize-positions': { type: 'boolean', default: false },
        'with-curves': { type: 'boolean', default: false },
        'unlit-lines': { type: 'boolean', default: false },
        'double-sided': { type: 'boolean', default: false },
        'keep-hidden': { type: 'boolean', default: false },
        'keep-empty': { type: 'boolean', default: false },
        extras: { type: 'boolean', default: false },
        'mesh-records': { type: 'boolean', default: false },
        'gltf-compression': { type: 'string' },
        'gltf-draco-bits': { type: 'string' },
        'gltf-separate-bin': { type: 'boolean', default: false },
        'gltf-instancing': { type: 'boolean', default: false },
        'gltf-manifold': { type: 'boolean', default: false },
        '3mf-colorgroup': { type: 'boolean', default: false },
        '3mf-assembly': { type: 'boolean', default: false },
        '3mf-surfaces': { type: 'boolean', default: false },
        'stl-ascii': { type: 'boolean', default: false },
        'obj-up': { type: 'string' },
        'step-schema': { type: 'string' },
        encoding: { type: 'string' },
        subtree: { type: 'string' },
        'step-meshes': { type: 'boolean', default: false },
        heal: { type: 'boolean', default: false },
        'no-heal': { type: 'boolean', default: false },
        'no-drop-degenerate': { type: 'boolean', default: false },
        'no-repair-nested-edges': { type: 'boolean', default: false },
        'crease-angle': { type: 'string' },
        'heal-on': { type: 'string' },
        'heal-off': { type: 'string' },
        'heal-fit': { type: 'string' },
        unit: { type: 'string' },
        workers: { type: 'string', short: 'j' },
        timeout: { type: 'string' },
        cache: { type: 'string' },
        'cache-size': { type: 'string' },
        strict: { type: 'boolean', default: false },
        target: { type: 'string' },
        'all-or-nothing': { type: 'boolean', default: false },
        'failing-parts': { type: 'string' },
        appearance: { type: 'string' },
        hide: { type: 'string', multiple: true },
        only: { type: 'string', multiple: true },
        'keep-failing-faces': { type: 'boolean', default: false },
        'describe-target': { type: 'string' },
        verbose: { type: 'boolean', short: 'v', default: false },
        quiet: { type: 'boolean', short: 'q', default: false },
        'summary-json': { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (e) {
    return no('args', said(e));
  }
  const o = args.values;
  // (The profiles' and targets' switches, from their names.)
  const switched = (n: string) => (o as Record<string, unknown>)[n] === true;
  if (o.help) { io.stdout.write(USAGE); return 0; }
  const isTarget = (x: string | undefined): x is TargetName => TARGET_NAMES.includes(x as TargetName);
  if (o['describe-target'] !== undefined) {
    if (!isTarget(o['describe-target'])) {
      return no('targetName', { option: 'describe-target', given: o['describe-target'], targets: [...TARGET_NAMES] });
    }
    io.stdout.write(describeTarget(TARGETS[o['describe-target']]));
    return 0;
  }
  if (o.target !== undefined && !isTarget(o.target)) {
    return no('targetName', { option: 'target', given: o.target, targets: [...TARGET_NAMES] });
  }
  // (Each target as given, its switch or --target; two that agree are one.)
  const targetsGiven = [...TARGET_NAMES.filter(switched).map((n) => [n, n]),
    ...(o.target !== undefined ? [[o.target, `target ${o.target}`]] : [])] as [TargetName, string][];
  if (new Set(targetsGiven.map(([n]) => n)).size > 1) return no('targets', { targets: targetsGiven.map(([, g]) => g) });
  if (args.positionals.length !== 1) return no('inputs', { given: args.positionals.length });
  if (o.output === undefined) return no('noOutput', {});
  let formatName = o.format;
  if (formatName === undefined) {
    if (o.output === '-') return no('stdoutNeedsFormat', {});
    const ext = path.extname(o.output).toLowerCase();
    formatName = Object.keys(FORMATS).find((k) => FORMATS[k]!.extensions.includes(ext));
    if (!formatName) return no('formatFromName', { name: ext || o.output });
  }
  const format = FORMATS[formatName];
  if (!format) return no('unknownFormat', { format: formatName });
  const input = args.positionals[0]!;
  const inputText = o['input-format'];
  if (inputText !== undefined && !Object.hasOwn(INPUT_FORMATS, inputText)) {
    return no('notAllowed', { option: 'input-format', given: inputText, allowed: [...INPUT_FORMAT_NAMES] });
  }
  // (A name with no format's extension, or standard input (`-`, which has none), is read as STEP.)
  const inputFormat = (inputText as InputFormat | undefined) ?? formatOf(input) ?? 'step';
  const brepInput = INPUT_FORMATS[inputFormat].brep;
  const brepOnly = BREP_OPTIONS.find((f) => (o as Record<string, unknown>)[f] !== undefined
    && (o as Record<string, unknown>)[f] !== false);
  if (!brepInput && brepOnly) return no('needsBrep', { option: brepOnly, format: inputFormat });
  if (o['crease-angle'] !== undefined && !INPUT_FORMATS[inputFormat].creases) {
    return no('needsCreases', { option: 'crease-angle', format: inputFormat,
      formats: INPUT_FORMAT_NAMES.filter((f) => INPUT_FORMATS[f].creases) });
  }
  const backendName = o.backend ?? 'kerne';
  const gltfGiven = (['gltf-separate-bin', 'gltf-compression', 'gltf-draco-bits', 'gltf-instancing',
    'gltf-manifold'] as const).find(
    (f) => o[f] !== undefined && o[f] !== false);
  if (gltfGiven && !format.gltf) return no('onlyFor', { option: gltfGiven, format: 'gltf' });
  const compression = (o['gltf-compression'] ?? 'draco') as Compression;
  if (!['draco', 'meshopt', 'none'].includes(compression)) {
    return no('notAllowed', { option: 'gltf-compression', given: compression, allowed: ['draco', 'meshopt', 'none'] });
  }
  if (o['gltf-draco-bits'] !== undefined && compression !== 'draco') {
    return no('needs', { option: 'gltf-draco-bits', needs: 'draco' });
  }
  if (o['gltf-manifold'] && compression === 'draco') return no('needs', { option: 'gltf-manifold', needs: 'notDraco' });
  const dracoBits = Number(o['gltf-draco-bits'] ?? 14);
  if (!(Number.isInteger(dracoBits) && dracoBits >= 1 && dracoBits <= 30)) {
    return no('badNumber', { option: 'gltf-draco-bits', rule: 'range', min: 1, max: 30 });
  }
  const threemfGiven = (['3mf-colorgroup', '3mf-assembly', '3mf-surfaces'] as const).find((f) => o[f]);
  if (threemfGiven && !format.threemf) return no('onlyFor', { option: threemfGiven, format: '3mf' });
  const notThreemf = (['with-edges', 'with-curves', 'unlit-lines', 'double-sided', 'keep-empty'] as const).find(
    (f) => o[f]);
  if (notThreemf && format.threemf) return no('notFor', { option: notThreemf, format: '3mf' });
  if (o['gltf-separate-bin'] && !format.sidecar) {
    return no('onlyFor', { option: 'gltf-separate-bin', format: 'gltfFile' });
  }
  if (o['stl-ascii'] && formatName !== 'stl') return no('onlyFor', { option: 'stl-ascii', format: 'stl' });
  const objUp = o['obj-up'] ?? 'y';
  if (objUp !== 'y' && objUp !== 'z') return no('notAllowed', { option: 'obj-up', given: objUp, allowed: ['y', 'z'] });
  if (o['obj-up'] !== undefined && formatName !== 'obj') return no('onlyFor', { option: 'obj-up', format: 'obj' });
  const refused = format.refuses?.find((f) => o[f]);
  if (refused) return no('notFor', { option: refused, format: format.notForName! });
  const stepGiven = (['step-schema', 'step-meshes'] as const).find((f) => o[f] !== undefined && o[f] !== false);
  if (stepGiven && !format.step) return no('onlyFor', { option: stepGiven, format: 'step' });
  const meshOnly = ['with-edges', 'with-curves', 'unlit-lines', 'double-sided', 'keep-hidden', 'keep-empty'] as const;
  const notStep = meshOnly.find((f) => o[f]);
  if (notStep && format.step) return no('notFor', { option: notStep, format: 'step' });
  const stepSchema = (o['step-schema'] ?? 'ap242') as StepSchema;
  if (!['ap242', 'ap214'].includes(stepSchema)) {
    return no('notAllowed', { option: 'step-schema', given: stepSchema, allowed: ['ap242', 'ap214'] });
  }
  // (Input without B-reps has only meshes to write.)
  const stepMeshes = o['step-meshes'] || !brepInput;
  if (stepMeshes && format.step && stepSchema === 'ap214') {
    return no('needs', { option: o['step-meshes'] ? 'step-meshes' : 'step-schema', needs: 'ap242' });
  }
  // (STEP's only extras are the records, asked for by --mesh-records; glTF's and 3MF's records sit in our extras.)
  if (o.extras && format.step) return no('notFor', { option: 'extras', format: 'step' });
  if (o['mesh-records'] && !format.step && !o.extras) return no('needs', { option: 'mesh-records', needs: 'extras' });
  const unitName = o.unit;
  if (unitName !== undefined && !Object.hasOwn(LENGTH_UNITS, unitName)) {
    return no('notAllowed', { option: 'unit', given: unitName, allowed: Object.keys(LENGTH_UNITS) });
  }
  const unit = unitName === undefined ? undefined : LENGTH_UNITS[unitName as LengthUnitName];
  // Whether parts are meshed: always, but for STEP without --step-meshes.
  const meshing = !format.step || stepMeshes;
  const targetGiven = targetsGiven[0];
  if (targetGiven && !meshing) return no('needs', { option: targetGiven[1].split(' ')[0]!, needs: 'meshes' });
  // (--all-or-nothing: --failing-parts refuse's other name.)
  const failingText = o['failing-parts'];
  const FAILING_WORDS: Record<string, FailingParts> = { 'leave-out': 'leaveOut', refuse: 'refuse', write: 'write' };
  if (failingText !== undefined && !Object.hasOwn(FAILING_WORDS, failingText)) {
    return no('notAllowed', { option: 'failing-parts', given: failingText, allowed: Object.keys(FAILING_WORDS) });
  }
  if (o['all-or-nothing'] && failingText !== undefined && failingText !== 'refuse') {
    return no('together', { options: ['all-or-nothing', `failing-parts ${failingText}`] });
  }
  const failingChoice: FailingParts = o['all-or-nothing'] ? 'refuse' : FAILING_WORDS[failingText ?? 'leave-out']!;
  const meshOpt = failingText !== undefined ? 'failing-parts'
    : (['all-or-nothing', 'keep-failing-faces', 'mesh-records'] as const).find((f) => o[f]);
  if (meshOpt && !meshing) return no('needs', { option: meshOpt, needs: 'meshes' });
  if (failingChoice === 'refuse' && o['keep-failing-faces']) {
    return no('together', { options: [o['all-or-nothing'] ? 'all-or-nothing' : 'failing-parts refuse',
      'keep-failing-faces'] });
  }
  // (Every mesh is made for a target; none only where nothing is meshed.)
  const target = meshing ? TARGETS[targetGiven?.[0] ?? format.target] : undefined;
  const keepFailingFaces = o['keep-failing-faces'] || o['keep-failing'];
  const separate = format.sidecar !== undefined && (format.sidecarAlways || o['gltf-separate-bin']);
  if (separate && o.output === '-') {
    return no('sidecarToStdout', { format: formatName, sidecar: format.sidecar! });
  }
  const backend = BACKENDS[backendName];
  if (!backend) return no('notAllowed', { option: 'backend', given: backendName, allowed: Object.keys(BACKENDS) });
  const fallbackName = o.fallback ?? (backendName === 'smlib' ? 'kerne' : 'smlib');
  const fallback = fallbackName === 'none' ? undefined : BACKENDS[fallbackName];
  if (fallbackName !== 'none' && !fallback) {
    return no('notAllowed', { option: 'fallback', given: fallbackName, allowed: [...Object.keys(BACKENDS), 'none'] });
  }
  if (fallbackName === backendName) return no('fallbackIsBackend', { backend: backendName });
  // (The first number refused, said after all are read.)
  let bad: ConvertRefusal | undefined;
  const number = (name: string, text: string | undefined, fallback: number, positive: boolean) => {
    const v = text === undefined ? fallback : Number(text);
    if (!(Number.isFinite(v) && (
      positive ? v > 0 : v >= 0))) {
      bad ??= new ConvertRefusal('badNumber', { option: name, rule: positive ? 'positive' : 'nonNegative' });
    }
    return v;
  };
  // A profile's values, each replaced by --deflection, --angular-deflection or --edge-angular-deflection if given
  // (meshDeflections: each independently, so --angular-deflection alone keeps the profile's edges' angle).
  const profileText = o.profile;
  if (profileText !== undefined && !(MESH_PROFILE_NAMES as readonly string[]).includes(profileText)) {
    return no('notAllowed', { option: 'profile', given: profileText, allowed: [...MESH_PROFILE_NAMES] });
  }
  // (Each profile as given, its switch or --profile; two that agree are one.)
  const profilesGiven = [...MESH_PROFILE_NAMES.filter(switched).map((n) => [n, n]),
    ...(profileText !== undefined ? [[profileText, `profile ${profileText}`]] : [])] as [MeshProfile, string][];
  const named = [...new Set(profilesGiven.map(([n]) => n))];
  if (named.length > 1) bad ??= new ConvertRefusal('profiles', { profiles: profilesGiven.map(([, g]) => g) });
  const profile = MESH_PROFILES[named[0] ?? DEFAULT_MESH_PROFILE];
  const deflection = number('deflection', o.deflection, profile.linearDeflection, true);
  const angularText = o['angular-deflection'];
  const angularDegrees = number('angular-deflection', angularText, degrees(profile.angularDeflection), true);
  if (angularDegrees > 180) {
    bad ??= new ConvertRefusal('badNumber', { option: 'angular-deflection', rule: 'atMost', max: 180 });
  }
  const edgeText = o['edge-angular-deflection'];
  const edgeDegrees = number('edge-angular-deflection', edgeText, degrees(profile.edgeAngularDeflection), true);
  if (edgeDegrees > 180) {
    bad ??= new ConvertRefusal('badNumber', { option: 'edge-angular-deflection', rule: 'atMost', max: 180 });
  }
  const deflections = meshDeflections({ profile: named[0] ?? DEFAULT_MESH_PROFILE, linearDeflection: deflection,
    ...(angularText !== undefined ? { angularDeflection: (angularDegrees * Math.PI) / 180 } : {}),
    ...(edgeText !== undefined ? { edgeAngularDeflection: (edgeDegrees * Math.PI) / 180 } : {}) });
  const workers = number('workers', o.workers, defaultWorkers(), false);
  const minAngleText = o['min-angle'];
  const minAngleDegrees = number('min-angle', minAngleText, 0, false);
  if (minAngleDegrees > MAX_MIN_ANGLE_DEGREES) {
    bad ??= new ConvertRefusal('badNumber', { option: 'min-angle', rule: 'atMost', max: MAX_MIN_ANGLE_DEGREES });
  }
  const minAngle = minAngleText === undefined ? undefined : (minAngleDegrees * Math.PI) / 180;
  const capCeilingText = o['cap-ceiling'];
  const capCeiling = capCeilingText === undefined ? undefined : number('cap-ceiling', capCeilingText, 0, true);
  const timeout = number('timeout', o.timeout, DEFAULT_TIMEOUT_MS / 1000, false);
  const cacheMb = number('cache-size', o['cache-size'], DEFAULT_FILE_BYTES / 2 ** 20, false);
  const healFit = number('heal-fit', o['heal-fit'], PCURVE_FIT_TOLERANCE, true);
  const creaseAngle = number('crease-angle', o['crease-angle'], DEFAULT_IMPORT_CHOICES.creaseAngle, false);
  if (creaseAngle > 180) bad ??= new ConvertRefusal('badNumber', { option: 'crease-angle', rule: 'atMost', max: 180 });
  // (The importers' choices given, the rest their defaults.)
  const choices: Partial<ImportChoices> = { ...(o['no-drop-degenerate'] ? { dropDegenerate: false } : {}),
    ...(o['no-oct-normals'] ? { octNormals: false } : {}),
    ...(o['no-repair-nested-edges'] ? { repairNestedEdges: false } : {}),
    ...(o['crease-angle'] !== undefined ? { creaseAngle } : {}) };
  if (bad) return refuse(bad);
  // The appearance (--appearance's file, then --hide's and --only's keys): the file read before anything else is.
  let appearance: AppearanceFile | undefined;
  if (o.appearance !== undefined) {
    let text: string;
    try {
      text = fs.readFileSync(o.appearance, 'utf8');
    } catch (e) {
      return no('read', { input: o.appearance, ...said(e) });
    }
    const r = readAppearance(text);
    const problem = r.diagnostics.find((d) => d.severity === 'error');
    if (problem) return no('appearance', { file: o.appearance, problem });
    appearance = r.file;
  }
  if (!Number.isInteger(workers)) return no('badNumber', { option: 'workers', rule: 'whole' });
  if (capCeiling !== undefined && !Number.isInteger(capCeiling)) {
    return no('badNumber', { option: 'cap-ceiling', rule: 'whole' });
  }
  if (o['cache-size'] !== undefined && o.cache === undefined) {
    return no('needs', { option: 'cache-size', needs: 'cache' });
  }
  const kerne = backendName === 'kerne' || fallbackName === 'kerne';
  const given = o['run-as'];
  if (given !== undefined && given !== 'native' && given !== 'wasm') {
    return no('notAllowed', { option: 'run-as', given, allowed: ['native', 'wasm'] });
  }
  const runAs: 'native' | 'wasm' | undefined = given;
  // (Every pool's workers load cad-geom's and cad-oracle's modules as asked, first.)
  const builds = runAs ? { builds: { geom: runAs, oracle: runAs } } : {};
  for (const f of ['min-angle', 'cap-ceiling', 'keep-failing'] as const) {
    if (o[f] !== undefined && o[f] !== false && !kerne) return no('needs', { option: f, needs: 'kerne' });
  }
  if (o['keep-failing'] && o.cache !== undefined) return no('together', { options: ['keep-failing', 'cache'] });
  if (o.verbose && o.quiet) return no('together', { options: ['verbose', 'quiet'] });
  if (o.heal && o['no-heal']) return no('together', { options: ['heal', 'no-heal'] });
  const encoding = (o.encoding ?? 'auto') as TextEncoding | 'auto';
  if (encoding !== 'auto' && !(TEXT_ENCODINGS as readonly string[]).includes(encoding)) {
    return no('notAllowed', { option: 'encoding', given: encoding, allowed: ['auto', ...TEXT_ENCODINGS] });
  }
  const healOn = fixList('heal-on', o['heal-on']), healOff = fixList('heal-off', o['heal-off']);
  if (healOn instanceof ConvertRefusal) return refuse(healOn);
  if (healOff instanceof ConvertRefusal) return refuse(healOff);
  if (o['no-heal'] && (healOn.length || healOff.length || o['heal-fit'] !== undefined)) {
    return no('together', { options: ['no-heal', `heal-${healOn.length ? 'on' : healOff.length ? 'off' : 'fit'}`] });
  }
  const both = healOn.find((f) => healOff.includes(f));
  if (both) return no('fixTwice', { fix: both });
  const healing = brepInput && !o['no-heal'] && (o.heal || healOn.length > 0 || healOff.length > 0
    || o['heal-fit'] !== undefined
    || HEAL_BY_DEFAULT);
  const fixes = Object.fromEntries([...healOn.map((f) => [f, true]), ...healOff.map((f) => [f, false])]);

  const name = input === '-' ? 'stdin' : formatOf(input) ? path.basename(input, path.extname(input))
    : path.basename(input);
  const times = { import: 0, heal: 0, tessellate: 0, export: 0 };
  let t = performance.now();
  const lap = (k: keyof typeof times) => { const now = performance.now(); times[k] += now - t; t = now; };

  let scene: Scene;
  try {
    scene = await importScene(input, io.stdin, inputFormat, name, encoding, choices);
  } catch (e) {
    return no('read', { input, ...said(e) });
  }
  lap('import');
  // cad-geom's module, for every step after that asks it synchronously (healing, outlines, the bulge, STEP's edges),
  // and cad-oracle's, both as --run-as asks: loaded first, so every plain load here answers them. A thread whose first
  // module (what its plain loads answer) is another build, an earlier convert's in this process, is refused too.
  const build = runAs ? { runAs } : undefined;
  // (What this thread's plain loads answer, for the summary.)
  const here: Record<'geom' | 'oracle', 'native' | 'wasm'> = { geom: 'wasm', oracle: 'wasm' };
  for (const [module, key, init] of [['cad-geom', 'geom', initGeom], ['cad-oracle', 'oracle', initOracle]] as const) {
    const own = (await init(build)).ranAs, thread = (await init()).ranAs;
    if (runAs && own !== runAs) return no('build', { module, asked: runAs, ranAs: own, why: 'binding' });
    if (runAs && thread !== runAs) return no('build', { module, asked: runAs, ranAs: thread, why: 'thread' });
    here[key] = thread;
  }
  // (What the first pool's workers said they loaded, where --run-as asked: the summary's.)
  let workerBuilds: ModuleBuilds | undefined;
  // (A sub-tree right after the import, so only it is healed and meshed.)
  if (o.subtree !== undefined) {
    const node = new TreePaths(scene).find(o.subtree), sub = node && subScene(scene, node);
    if (!sub) return no('subtree', { given: o.subtree });
    scene = sub;
  }
  // (Definitions placed nowhere dropped: exporters skip them, so none is healed, meshed or judged for nothing.)
  const unplaced = dropUnplaced(scene);

  // The output is opened before the long part, so a bad path fails at once.
  let out: Writable;
  let outError: Error | undefined;
  try {
    out = o.output === '-' ? io.stdout : fs.createWriteStream(o.output, { fd: fs.openSync(o.output, 'w') });
  } catch (e) {
    return no('write', { output: o.output, ...said(e) });
  }
  if (out !== io.stdout) out.on('error', (e: Error) => { outError = e; out.emit('drain'); });
  // The sidecar (glTF's .bin): beside the output, named after it.
  const sidecar = separate ? `${path.basename(o.output, path.extname(o.output))}${format.sidecar}` : '';
  const sidecarPath = path.join(path.dirname(o.output), sidecar);
  let sidecarWritten = false;
  // On a failure after this, no partial file is left (and nothing removed that this run didn't write).
  const abandon = () => {
    if (out === io.stdout) return;
    out.destroy();
    fs.rmSync(o.output!, { force: true });
    if (sidecarWritten) fs.rmSync(sidecarPath, { force: true });
  };

  let tess: Tessellator | undefined;
  // (A --timeout given is the user's, above or below the target's; else the target's, else the pool's default.)
  const timeoutMs = o.timeout !== undefined ? timeout * 1000 : targetTimeoutMs(target);
  // Each backend's cache, by its name; one store for both.
  const cached = new Map<string, CachedTessellator>();
  // The first backend's pool, which heals too, and tidies the results (the fallback's and tessellateScene's).
  let pool: KernePool | undefined;
  let tidier: Tidier | undefined;
  let thinner: Thinner | undefined;
  // Where each part's mesh is triaged: the first backend's pool, else (--workers 0) here, tess-kerne counting either
  // way.
  let triage: typeof triageJob = triageJob;
  // (cad-oracle as this thread's area oracle and mesh judge, as every worker has it: results are recorded and tidied
  // here with --workers 0, and recorded here where a result comes without records; failing, the faces it would judge
  // stay CHECK.unmeasured, said once.)
  let oracleFailed: string | undefined;
  // (Input without B-reps: nothing to mesh, so no backend.)
  if (meshing && brepInput) try {
    oracleFailed = await oracleHere();
    const store = o.cache === undefined ? undefined : new FileStore({ dir: o.cache, maxBytes: cacheMb * 2 ** 20 });
    const make = async (name: string, b: { module: string; export: string }): Promise<Tessellator> => {
      let t: Tessellator;
      const options = name === 'kerne' && (o['keep-failing'] || runAs || capCeiling !== undefined) ? {
        ...(o['keep-failing'] ? KEEP_FAILING : {}), ...(runAs ? { runAs } : {}),
        ...(capCeiling !== undefined ? { capCeiling } : {}) }
        : (name === 'smlib' || name === 'occt') && runAs ? { runAs } : undefined;
      if (workers > 0) {
        const p = new KernePool(
          { backend: { module: import.meta.resolve(b.module), export: b.export, ...(options ? { options } : {}) },
            workers, ...builds, ...(timeoutMs === undefined ? {} : { timeoutMs }) });  // else the pool's default
        t = new PooledTessellator(p);
        pool ??= p;
      } else {
        const mod = (await import(b.module)) as Record<string, new () => Tessellator>;
        const own = new mod[b.export]!();
        // (Its records measured by FallbackTessellator or tessellateScene here as a pool's worker measures them, so
        // the target judges alike either way.)
        t = options ? new WithOptions(own, options) : own;
        // (Its measures and records made here, by this thread's cad-oracle and cad-geom: their builds in the info a
        // cache keys on, as a pool's workers name theirs.)
        t = new WithBuilds(t, { 'cad-geom': here.geom, 'cad-oracle': here.oracle });
      }
      // (Every backend here takes models, which StepTessellator passes through, adding the open-edge error and the
      // oracle's areas; OCCT's STEP route would get them written as STEP. After the cache, which keys on the model.)
      t = new StepTessellator(t);
      if (store) {
        const c = new CachedTessellator(t, store);
        cached.set(name, c);
        t = c;
      }
      return t;
    };
    tess = await make(backendName, backend);
    // (Results tidied in the primary's pool, the fallback's and tessellateScene's, so a large part's tidy doesn't
    // hold up the others' dispatch; a part whose tidy fails or times out there fails.)
    if (pool) {
      tidier = poolTidier(pool, import.meta.resolve('@ncotb/cad-scene'));
      thinner = poolThinner(pool, import.meta.resolve('@ncotb/cad-scene'));
      triage = poolTriage(pool, import.meta.resolve('@ncotb/kerne-workers/triage-job'));
    }
    if (fallback) {
      tess = new FallbackTessellator(tess, await make(fallbackName, fallback),
        { triage, ...(tidier ? { tidier } : {}) });
    }
    await tess.init();
  } catch (e) {
    abandon();
    return no('backendStart', { backend: backendName, ...(fallback ? { fallback: fallbackName } : {}),
      said: (e as Error).message });
  }

  const progress = !o.quiet && (io.stderr as { isTTY?: boolean }).isTTY === true;
  lap('tessellate');
  // Every B-rep part heals first, and only then are file meshes judged and chosen, against the healed models (their
  // measures too); the parts left mesh. Their times by part (cad-scene's workTimes), from here.
  const t0 = performance.now();
  const told = { healed: 0, healing: 0, meshed: 0, meshing: 0 };
  const tell = () => {
    opts.onProgress?.({ ...told });
    if (!progress) return;
    io.stderr.write(`\r${healing ? `healing ${told.healed}/${told.healing}${tess ? ', ' : ''}` : ''}`
      + `${tess ? `tessellating ${told.meshed}/${told.meshing}` : ''}`);
  };
  // (In the backend's pool, or (nothing meshed) one of its own; on this thread with --workers 0.)
  const own = healing && !pool && workers > 0 ? new KernePool({ workers, ...builds }) : undefined;
  if (healing) {
    const healer = pool ?? own;
    try {
      await own?.init();
      workerBuilds ??= own?.workerBuilds;
      const heal: HealSceneOptions = { heal: true, fixes, pcurveFitTolerance: healFit,
        ...(healer ? { concurrency: workers, healer: poolHealer(healer, import.meta.resolve('@ncotb/cad-heal')) }
          : {}) };
      await healImported(scene, { heal, onProgress: (p) => {
        told.healed = p.done ?? told.healed, told.healing = p.total ?? told.healing;
        tell();
      } });
    } catch (e) {
      if (progress) io.stderr.write('\r\x1b[K');
      tess?.dispose();
      abandon();
      return no('heal', { said: (e as Error).message });
    } finally {
      own?.dispose();
    }
  }
  // Each part's export mesh from its file's meshes where one meets the target as its records say (chooseFileMeshes),
  // those without records judged first against the model (judgeFileMeshes: in the pool, else here); the parts left
  // mesh.
  const judge: MeshJudger = pool ? poolJudge(pool, import.meta.resolve('@ncotb/cad-scene'))
    : async (req) => judgeMeshJob(req);
  const judged = meshing && target ? await judgeFileMeshes(scene, { judge, target,
    linearDeflection: deflections.linearDeflection, angularDeflection: deflections.angularDeflection,
    concurrency: Math.max(1, workers) }) : [];
  const chosen = meshing && target ? await chooseFileMeshes(scene, { target, ...deflections, forExport: true, triage })
    : undefined;
  const parts = partsToMesh(scene);
  // The B-rep parts written with a file's mesh: glTF's and 3MF's extras carry each part's measures, so with --extras
  // those are measured without meshing (measureScene).
  const measuring = meshing && o.extras && (format.gltf || format.threemf)
    ? scene.parts.flatMap((p, i) => (p.brep && p.meshForExport ? [i] : [])) : [];
  const [m] = await Promise.allSettled([!tess ? Promise.resolve(undefined) : tessellateScene(scene, tess, {
    ...deflections, ...(minAngle !== undefined ? { minAngle } : {}), edges: o['with-edges'],
    concurrency: Math.max(1, workers), target: target!, keepFailingFaces, forExport: true, parts,
    ...(tidier ? { tidier } : {}), ...(thinner ? { thinner } : {}), triage,
    octNormals: !o['no-oct-normals'], quantizePositions: !o['no-quantize-positions'],
    onPart: (_p, _m, done, total) => {
      told.meshed = done, told.meshing = total;
      tell();
    },
  })]);
  if (progress) io.stderr.write('\r\x1b[K');
  // (In the pool, before it goes; their warnings in the scene's diagnostics.)
  if (measuring.length && m.status === 'fulfilled') {
    await measureScene(scene, { parts: measuring, concurrency: Math.max(1, workers),
      ...(pool ? { measurer: poolMeasurer(pool, import.meta.resolve('@ncotb/cad-scene')) } : {}) });
  }
  tess?.dispose();
  if (m.status === 'rejected') throw m.reason;
  const work = workTimes(scene, t0);
  // (Read after both: healing's are the scene's, meshing's its result's.)
  const diagnostics: Diagnostic[] = [...scene.diagnostics, ...judged, ...chosen?.diagnostics ?? []];
  if (oracleFailed !== undefined) diagnostics.push(coded('warning', 'pool.oracleFailed', { error: oracleFailed }));
  let meshes = new Map<number, unknown>();
  if (m.value) {
    meshes = m.value.meshes;
    for (const d of m.value.diagnostics) diagnostics.push(d);
  }
  // (Meshed: healing's wall time is in tessellation's; `work` splits them.)
  lap(tess ? 'tessellate' : 'heal');

  // The parts failing the target (cad-scene's applyFailing): written without meshes, or with --failing-parts refuse
  // the run fails, the parts without a B-rep kept with a file mesh in error then among them (best effort writes those
  // as they are), or with write written with their meshes.
  const asked = minAngle ?? target?.meshing.minAngle;
  // (Each part drawn by its export mesh: the file's chosen, or the one tessellated with forExport.)
  const wanted = { edges: o['with-edges'], curves: o['with-curves'],
    // (glTF writes a part failing its target as a node without a mesh.)
    bare: format.gltf === true };
  // (Before the failing parts' export meshes go, read from them: those with faces withheld, for the summary and
  // --strict; where their triage's expected counts came from, for the summary.)
  const withheldParts = target ? scene.parts.flatMap((p, i) => (p.meshForExport?.withheldFaces?.length ? [i] : []))
    : [];
  const withheldFaces = target ? withheldOf(diagnostics) : undefined;
  const expectedFrom = target ? expectedFromOf(scene) : undefined;
  // (The run refused, or the failing parts' meshes left out, or written: --failing-parts. The parts failing for their
  // mesh, for the summary.)
  const applied = target ? applyFailing(scene, target.name, failingChoice, chosen?.failing) : undefined;
  const failing = applied?.failing ?? [];
  const notManifold = applied?.notManifold ?? [];
  // The summary: as data (ConvertSummary, to --summary-json and onSummary) and as text from it on standard error.
  const report = (exit: number, meshed: number | undefined, view: ExportView, written: number) => {
    workerBuilds ??= pool?.workerBuilds;
    const data = summaryOf(scene, { exit, meshed, meshes, view, written, times, healed: healing, work, cached,
      deflections, diagnostics, failing, withheldParts, notManifold, ...(withheldFaces ? { withheldFaces } : {}),
      ...(unplaced.components || unplaced.parts ? { unplaced } : {}),
      ...(expectedFrom ? { expectedFrom } : {}),
      ...(target ? { target: target.name } : {}),
      ...(asked !== undefined ? { minAngle: asked } : {}), keptFailing: o['keep-failing'],
      ...(pool ? { timeoutMs: pool.timeoutMs } : {}), fallback: fallback !== undefined,
      builds: { here, ...(workerBuilds ? { workers: workerBuilds } : {}) } });
    opts.onSummary?.(data);
    if (o['summary-json'] !== undefined) {
      const fd = fs.openSync(o['summary-json'], 'w');
      try { for (const c of summaryJson(data)) fs.writeSync(fd, c); } finally { fs.closeSync(fd); }
    }
    if (!o.quiet) io.stderr.write(summaryText(data, diagnostics, o.verbose));
  };
  if (applied?.refused) {
    diagnostics.unshift(applied.diagnostic!);
    abandon();
    // (The summary's placed parts and triangles those the output would have had.)
    report(4, meshes.size, exportView(scene, wanted), 0);
    return 4;
  }
  if (applied?.diagnostic) diagnostics.unshift(applied.diagnostic);
  // The appearance: the file's overrides the whole of it (else the scene's own hiding kept), then --hide's keys hidden,
  // then with --only every top hidden but the keys' nodes (cad-scene's appearanceEdits, as the viewer's export).
  const hides = o.hide ?? [], onlys = o.only ?? [];
  let noMatch = false;
  if (appearance || hides.length || onlys.length) {
    const paths = new TreePaths(scene);
    const tops: TreeNodeRef[] = [...(scene.rootParts ?? []).map((_, r) => ({ path: [], ref: r })),
      ...scene.roots.map((_, i) => ({ path: [i] }))];
    const topsHidden = onlys.length ? tops.flatMap((t) => {
      const node = paths.pathOf(t);
      return node ? [{ node, hidden: true }] : [];
    }) : [];
    const entries: AppearanceEntry[] = [...appearance?.overrides ?? [],
      ...hides.map((node) => ({ node, hidden: true })), ...topsHidden,
      ...onlys.map((node) => ({ node, hidden: false }))];
    const edits = appearanceEdits(scene, entries, { keepScene: !appearance,
      ...(appearance?.revealAlpha !== undefined ? { revealAlpha: appearance.revealAlpha } : {}) });
    for (const m of edits.materials) scene.materials.push(m);
    scene.overrides = edits.overrides;
    // (Made on another model: its SHA-256, else its name, not the input's.)
    const other = appearance && otherModel(appearance, { name: path.basename(input),
      ...(input !== '-' ? { sha256: fileSha256(input) } : {}) });
    if (other) diagnostics.push(other);
    for (const d of edits.diagnostics) diagnostics.push(d);
    noMatch = edits.diagnostics.some((d) => d.code === 'appearance.noMatch');
  }
  const view = exportView(scene, wanted);
  let written = 0;
  try {
    const w = await format.write(scene, view, {
      name, doubleSided: o['double-sided'], keepHidden: o['keep-hidden'], sidecar, unlitLines: o['unlit-lines'],
      colorgroup: o['3mf-colorgroup'], assembly: o['3mf-assembly'], surfaces: o['3mf-surfaces'], extras: o.extras,
      meshRecords: o['mesh-records'],
      compression, dracoBits, instancing: o['gltf-instancing'], manifold: o['gltf-manifold'],
      keepEmpty: o['keep-empty'], stepSchema, stlAscii: o['stl-ascii'], objUp,
      // (STEP has a target only with --step-meshes.)
      ...(target ? { stepMeshes: target.name } : {}), ...(unit !== undefined ? { unit } : {}),
    });
    // (None when embedded, or when there's no buffer: a scene with nothing to draw.)
    if (sidecar && w.sidecar?.length) {
      fs.writeFileSync(sidecarPath, w.sidecar);
      sidecarWritten = true;
      written += w.sidecar.length;
    }
    for (const c of w.chunks) {
      written += typeof c === 'string' ? Buffer.byteLength(c) : c.length;
      if (!out.write(c)) await new Promise<void>((resolve) => out.once('drain', () => resolve()));
      if (outError) throw outError;
    }
    if (out !== io.stdout) await new Promise<void>((resolve) => out.end(() => resolve()));
    if (outError) throw outError;
    for (const d of w.diagnostics ?? []) diagnostics.push(d);
  } catch (e) {
    abandon();
    return no('write', { output: o.output, ...said(e) });
  }
  lap('export');

  // (The parts without a mesh are among the failing: meshed, every part has a target.)
  const code = o.strict && (failing.length || withheldParts.length || noMatch) ? 3 : 0;
  report(code, meshing ? meshes.size : undefined, view, written);
  return code;
}

/**
 * The parts convert heals and meshes, by index: those with a B-rep and no export mesh yet (`meshForExport`, one chosen
 * from the file's meshes); a part with one is written with it as it is.
 */
export function partsToMesh(scene: Scene): number[] {
  return scene.parts.flatMap((p, i) => (p.brep && !p.meshForExport ? [i] : []));
}

/** A run's progress in healing and meshing: the parts done and the parts to do of each. */
export interface ConvertProgress {
  /** Parts healed so far. */
  healed: number;
  /** Parts to heal; 0 where nothing is healed (--no-heal). */
  healing: number;
  /** Parts meshed so far. */
  meshed: number;
  /** Parts to mesh; 0 where nothing is meshed. */
  meshing: number;
}

/** convert's options beyond its arguments, for callers in the same process. */
export interface ConvertOptions {
  /** Told the run's summary as data, as --summary-json writes it (whatever --quiet). */
  onSummary?: (s: ConvertSummary) => void;
  /**
   * Told each part healed or meshed, the counts so far and of all (whatever --quiet, or standard error not a
   * terminal): what the terminal's progress line says.
   */
  onProgress?: (p: ConvertProgress) => void;
  /** Told why the run stopped before converting, where it did (its words standard error's). */
  onRefused?: (r: ConvertRefusal) => void;
}

/**
 * A run's summary as data (--summary-json, ConvertOptions.onSummary): what its text says, for programs to read rather
 * than parse. Parts by index into the scene, with their source's id where they have one; times in milliseconds.
 */
export interface ConvertSummary {
  /** The exit code. */
  exit: number;
  /** The scene's parts: how many, how many have a B-rep model, and what became of them. */
  parts: { total: number; brep: number;
    /** B-rep parts tessellated; absent when nothing was (STEP output without --step-meshes). */
    tessellated?: number;
    /** Placed in the output (or, with nothing written for failing the target, that it would have had). */
    placed: number;
    /** B-rep parts without a mesh (tessellation failed), each with why: its errors' codes and data. */
    failed: FailedPart[];
    /**
     * The parts failing the target (failingParts): written without meshes, or with --all-or-nothing nothing written.
     */
    failing: PartRef[];
    /** The parts with faces withheld (in error under the target), whether or not they fail it as parts. */
    withheld: PartRef[];
    /**
     * Of `failing`, those whose mesh is not a closed, oriented manifold over its closed shells (Mesh.defectFaces) under
     * a target that makes that an error (manufacturing, analysis), with or without a face withheld; empty without one.
     */
    notManifold: PartRef[] };
  /**
   * The input's definitions placed nowhere (no root reaches them), dropped before healing and meshing: not written,
   * and not among `parts`. Absent where there were none.
   */
  unplaced?: { components: number; parts: number };
  /** The triangles in the output, each placement of a part counted. */
  triangles: number;
  /** The bytes written: the output and any files beside it (a .gltf's buffers). */
  bytesWritten: number;
  /** The meshing profile; custom where the deflections are no profile's. */
  profile: string;
  /** The deflections asked of the backends. */
  deflections: Deflections;
  /** The target meshed for; absent where nothing was meshed. */
  target?: string;
  /** Whether the parts' B-rep models were healed (--heal, the default). */
  healed: boolean;
  /**
   * import, export; meshed, `tessellate` (healing's wall time in it) and `work` (each phase's parts'
   * time, cad-scene's workTimes); not meshed, `heal` where healed.
   */
  times: { import: number; heal?: number; tessellate?: number; export?: number; work?: WorkTimes };
  /** Each mesh cache's counts (its name where there are several). */
  caches: { name: string; hits: number; misses: number; errors: number }[];
  /** The counts by severity, and every diagnostic said (the text's, all of them), as codes and data. */
  diagnostics: { errors: number; warnings: number; notes: number; list: SaidDiagnostic[] };
  /**
   * Under a target: the faces withheld (in error under it), and how many are in error by each criterion (a face
   * counted under each).
   */
  withheld?: { faces: number; byCriterion: Partial<Record<Criterion, number>> };
  /**
   * Under a target: the parts meshed, by where triage took crit-triangles' expected counts from (Mesh.expectedFrom):
   * the backend's reported ones, counted by tess-kerne (the triage job, in the pool or here), or none.
   */
  expectedFrom?: Record<ExpectedFrom, number>;
  /** --keep-failing: kerne kept the faces it would fail, for debugging. */
  keptFailing: boolean;
  /** The backend's pool's time per part in ms (0: none); absent without a pool. */
  timeoutMs?: number;
  /** Meshed (a FallbackTessellator), what its fallback backend meshed: fallbackOf. */
  fallback?: FallbackCounts;
  /** Under a target, each part's mesh in the output and where it came from (exportMeshesOf), in part order. */
  exportMeshes?: ExportMeshRef[];
  /**
   * The builds cad-geom's and cad-oracle's modules ran as: `here`, this thread's (what its plain loads answer); and
   * `workers`, what the first worker of the backend's pool (or healing's own) said it loaded, where --run-as asked
   * (absent where it didn't, or no pool started).
   */
  builds?: { here: { geom: 'native' | 'wasm'; oracle: 'native' | 'wasm' }; workers?: ModuleBuilds };
}

/** A part's mesh in the output (ConvertSummary.exportMeshes): where it came from, and how it was made. */
export interface ExportMeshRef extends PartRef {
  /** Meshed by this run, read from the input file, or none (the part written without a mesh, or not placed). */
  from: 'tessellated' | 'file' | 'none';
  /** Tessellated: the backend that meshed it (TessellationParameters.primaryBackend). */
  backend?: string;
  /** Tessellated: that backend's version. */
  backendVersion?: string;
  /** Tessellated with a fallback backend: its name; absent: none. */
  fallbackBackend?: string;
  /** Tessellated: how many of its faces the fallback made, or 'all' for the whole part; absent: none. */
  fromFallback?: number | 'all';
  /** How many faces were withheld from it (in error under the target); absent: none. */
  withheld?: number;
}

/**
 * Each part's mesh in the output, as the view writes it, and where it came from: a mesh tessellateScene made
 * (`provenance` 'tessellated', its `tessParams`), else the file's (the only other meshes convert writes), else none.
 */
export function exportMeshesOf(scene: Scene, view: ExportView): ExportMeshRef[] {
  const written = new Map<number, Mesh>();
  for (const l of view.looks) written.set(l.part, l.mesh);
  return scene.parts.map((p, i) => {
    const id = p.sources[0]?.id, m = written.get(i);
    const ref: PartRef = { part: i, ...(id !== undefined ? { id } : {}) };
    if (!m) return { ...ref, from: 'none' };
    const withheld = m.withheldFaces?.length ? { withheld: m.withheldFaces.length } : {};
    const t = m.provenance === 'tessellated' ? m.tessParams : undefined;
    if (!t) return { ...ref, from: 'file', ...withheld };
    const fb = m.facesFromFallback;
    return { ...ref, from: 'tessellated', backend: t.primaryBackend, backendVersion: t.primaryBackendVersion,
      ...(t.fallbackBackend !== undefined ? { fallbackBackend: t.fallbackBackend } : {}),
      ...(fb === 'all' ? { fromFallback: 'all' as const } : fb?.length ? { fromFallback: fb.length } : {}),
      ...withheld };
  });
}

/**
 * What the fallback backend meshed: parts whole (`fallback.part`), by why (the primary's first problem's kind, a
 * thrown one's as `threw:` and its `errorCode`, else `threw`), and the parts with faces by it (`fallback.faces`) and
 * those faces.
 */
export interface FallbackCounts {
  /** The parts the fallback meshed whole. */
  whole: number;
  /** `whole` by why, keyed as this type's comment says. */
  wholeBy: Record<string, number>;
  /** The parts with some of their faces meshed by the fallback. */
  parts: number;
  /** Those faces, over all those parts. */
  faces: number;
}

/** Where summaryJson puts the diagnostics' list and the export meshes: values no summary has. */
const LIST_HOLE = '\u0000list', MESHES_HOLE = '\u0000exportMeshes';

/**
 * --summary-json's text in pieces: the summary as JSON, indented, its diagnostics' list and its export meshes one
 * entry a line, so a long list never makes one string.
 */
export function* summaryJson(s: ConvertSummary): Generator<string> {
  const { list, ...counts } = s.diagnostics;
  const text = JSON.stringify({ ...s, diagnostics: { ...counts, list: LIST_HOLE },
    ...(s.exportMeshes ? { exportMeshes: MESHES_HOLE } : {}) }, null, 2);
  // (Each list where its hole is, in the text's order, entries indented one level below the key's.)
  const holes = [{ key: 'list', hole: LIST_HOLE, items: list as readonly unknown[], pad: '    ' },
    ...(s.exportMeshes ? [{ key: 'exportMeshes', hole: MESHES_HOLE, items: s.exportMeshes, pad: '  ' }] : [])]
    .map((h) => ({ ...h, text: `"${h.key}": ${JSON.stringify(h.hole)}` }))
    .map((h) => ({ ...h, at: text.indexOf(h.text) })).sort((a, b) => a.at - b.at);
  let from = 0;
  for (const h of holes) {
    const key = h.text, at = h.at;
    yield `${text.slice(from, at)}"${h.key}": [`;
    for (let i = 0; i < h.items.length; i++) yield `${i ? ',' : ''}\n${h.pad}  ${JSON.stringify(h.items[i])}`;
    yield `${h.items.length ? `\n${h.pad}` : ''}]`;
    from = at + key.length;
  }
  yield `${text.slice(from)}\n`;
}

/** A diagnostic in the summary: what code reads of it (its message is for people: the text's). */
export type SaidDiagnostic = Pick<Diagnostic, 'severity' | 'code' | 'data' | 'source'>;

/** A part in the summary: its index in the scene, and its source's id (a STEP part's representation). */
export interface PartRef {
  /** Its index in the scene's parts. */
  part: number;
  /** Its source's id; absent where it has none. */
  id?: number | string;
}

/**
 * A B-rep part without a mesh: its errors (severity error, the part their source), each its code and the whole of its
 * data (`mesh.partFailed`'s backend and kind; `tessellation.failed`'s and `fallback.failedToo`'s `errorCode`, a
 * pool's `cpuTimeout` or `timeout`), in the order said.
 */
export interface FailedPart extends PartRef {
  /** Its errors, as this type's comment says. */
  errors: { code: string; data: unknown }[];
}

/** The B-rep parts without a mesh, by index, each with its errors (by its source: the part's first). */
export function failedParts(scene: Scene, meshes: ReadonlyMap<number, unknown>, diagnostics: readonly Diagnostic[]) {
  const failed = scene.parts.flatMap((p, i) => (p.brep && !meshes.has(i) ? [i] : []));
  const bySource = new Map(failed.map((i) => [scene.parts[i]!.sources[0], [] as { code: string; data: unknown }[]]));
  for (const d of diagnostics) {
    if (d.severity !== 'error' || !d.source || d.code === undefined) continue;
    bySource.get(d.source)?.push({ code: d.code, data: d.data });
  }
  return failed.map((i) => [i, bySource.get(scene.parts[i]!.sources[0]) ?? []] as const);
}

/** What the fallback backend meshed, from tessellateScene's diagnostics (each part's by its source). */
export function fallbackOf(diagnostics: readonly Diagnostic[]): FallbackCounts {
  const out: FallbackCounts = { whole: 0, wholeBy: {}, parts: 0, faces: 0 };
  const faces = new Map<object, Set<number>>();
  const add = (src: object, f: number) => {
    let set = faces.get(src);
    if (!set) faces.set(src, set = new Set());
    set.add(f);
  };
  for (const d of diagnostics) {
    if (!d.source) continue;
    if (hasCode(d, 'fallback.part')) {
      const p = d.data.problems?.[0];
      const why = !p ? 'none said' : p.kind === 'threw' ? `threw${p.errorCode ? `:${p.errorCode}` : ''}` : p.kind;
      out.whole++;
      out.wholeBy[why] = (out.wholeBy[why] ?? 0) + 1;
    } else if (hasCode(d, 'fallback.faces')) for (const f of d.data.faces) add(d.source, f);
  }
  out.parts = faces.size;
  for (const set of faces.values()) out.faces += set.size;
  return out;
}

/** The summary's facts, from the run; what it reads of the export meshes read before the failing parts' go. */
export function summaryOf(scene: Scene, r: { exit: number; meshed: number | undefined;
  meshes: ReadonlyMap<number, unknown>; view: ExportView;
  written: number; times: Record<string, number>; healed: boolean; work?: WorkTimes;
  cached: ReadonlyMap<string, CachedTessellator>; deflections: Deflections; diagnostics: readonly Diagnostic[];
  failing: readonly number[]; withheldParts: readonly number[]; notManifold: readonly number[];
  withheldFaces?: ConvertSummary['withheld']; expectedFrom?: ConvertSummary['expectedFrom']; target?: string;
  unplaced?: ConvertSummary['unplaced'];
  minAngle?: number;
  keptFailing: boolean; timeoutMs?: number; fallback?: boolean; builds?: ConvertSummary['builds'] }): ConvertSummary {
  const brep = scene.parts.filter((p) => p.brep).length;
  let placed = 0, triangles = 0;
  const walk = (n: ExportView['roots'][number]) => {
    for (const p of n.parts) { placed++; triangles += r.view.looks[p.look]!.indices.length / 3; }
    n.children.forEach(walk);
  };
  // (The scene's root parts too: a file of one part has nothing else.)
  walk({ parts: r.view.parts, children: r.view.roots } as unknown as ExportView['roots'][number]);
  const ref = (i: number): PartRef => {
    const id = scene.parts[i]!.sources[0]?.id;
    return { part: i, ...(id !== undefined ? { id } : {}) };
  };
  const count = (sev: Diagnostic['severity']) => r.diagnostics.filter((d) => d.severity === sev).length;
  const t = r.times, meshed = r.meshed !== undefined;
  // (Not meshed (STEP output), the scene's placements: the view has no meshes to place.)
  if (!meshed) placed = [...partInstances(scene)].length;
  return {
    exit: r.exit,
    parts: { total: scene.parts.length, brep, ...(meshed ? { tessellated: r.meshed } : {}), placed,
      failed: meshed ? failedParts(scene, r.meshes, r.diagnostics).map(([i, errors]) => ({ ...ref(i), errors })) : [],
      failing: r.failing.map(ref), withheld: r.withheldParts.map(ref),
      notManifold: r.notManifold.map(ref) },
    ...(r.unplaced ? { unplaced: r.unplaced } : {}),
    triangles,
    bytesWritten: r.written,
    profile: meshProfileOf(r.deflections) ?? 'custom',
    deflections: r.deflections,
    ...(r.target ? { target: r.target } : {}),
    healed: r.healed,
    times: { import: t.import!, ...(meshed ? { tessellate: t.tessellate! } : r.healed ? { heal: t.heal! } : {}),
      ...(r.exit === 4 ? {} : { export: t.export! }), ...(meshed && r.healed && r.work ? { work: r.work } : {}) },
    caches: [...r.cached].map(([name, c]) => {
      const s = c.stats();
      return { name, hits: s.hits, misses: s.misses, errors: s.errors };
    }),
    diagnostics: { errors: count('error'), warnings: count('warning'), notes: count('info'),
      list: r.diagnostics.map((d) => ({ severity: d.severity, code: d.code, data: d.data,
        ...(d.source ? { source: d.source } : {}) })) },
    ...(r.withheldFaces ? { withheld: r.withheldFaces } : {}),
    ...(r.expectedFrom ? { expectedFrom: r.expectedFrom } : {}),
    keptFailing: r.keptFailing,
    ...(r.timeoutMs !== undefined ? { timeoutMs: r.timeoutMs } : {}),
    ...(meshed && r.fallback ? { fallback: fallbackOf(r.diagnostics) } : {}),
    ...(r.target ? { exportMeshes: exportMeshesOf(scene, r.view) } : {}),
    ...(r.builds ? { builds: r.builds } : {}),
  };
}

/** The parts with an export mesh, by where its triage took its expected counts from (Mesh.expectedFrom). */
function expectedFromOf(scene: Scene): Record<ExpectedFrom, number> {
  const out: Record<ExpectedFrom, number> = { reported: 0, counted: 0, none: 0 };
  for (const p of scene.parts) {
    const from = p.meshForExport?.expectedFrom;
    if (from) out[from]++;
  }
  return out;
}

/**
 * The faces withheld under the target, and how many are in error by each criterion, as tessellateScene's triage
 * classed them: each part's `target.summary` (its withheld faces, and its faces in error by criterion: the same faces
 * wherever any are withheld, none being kept).
 */
export function withheldOf(diagnostics: readonly Diagnostic[]): NonNullable<ConvertSummary['withheld']> {
  const by: Partial<Record<Criterion, number>> = {};
  let faces = 0;
  for (const d of diagnostics) {
    if (!hasCode(d, 'target.summary') || !d.data.withheld.length) continue;
    faces += d.data.withheld.length;
    for (const e of d.data.errors) if (e.faces.length) by[e.criterion] = (by[e.criterion] ?? 0) + e.faces.length;
  }
  return { faces, byCriterion: by };
}

/**
 * The run's summary as text, from its data: `tessellated` absent when nothing was (STEP output); the pool's time per
 * part with --verbose; with healing and meshing, their wall time together, then each one's parts' time (in workers,
 * without their waits) and its share.
 */
export function summaryText(d: ConvertSummary, diagnostics: readonly Diagnostic[], verbose: boolean): string {
  const s = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  const p = d.parts, t = d.times;
  let text: string;
  if (p.tessellated === undefined) {
    text = `${p.total} parts (${p.brep} brep parts, not tessellated), ${p.placed} `
      + `placed; ${(d.bytesWritten / 1e6).toFixed(1)} MB written\n`
      + `import ${s(t.import)}, ${d.healed ? `healing ${s(t.heal!)}, ` : ''}export ${s(t.export ?? 0)}\n`;
  } else {
    text = `${p.total} parts (${p.tessellated} of ${p.brep} brep parts tessellated), ${p.placed} placed; `
      + `${d.triangles} triangles; `
      + `${(d.bytesWritten / 1e6).toFixed(1)} MB written\n`;
    const meshing = `${d.profile}: ${describe(d.deflections)}`;
    text += `import ${s(t.import)}, ${d.healed ? 'healing and ' : ''}tessellation `
      + `${s(t.tessellate!)} (${meshing}), `
      + `export ${s(t.export ?? 0)}\n`;
    if (t.work) {
      const pc = (x: number) => `${Math.round(100 * x)}%`;
      text += `by part: healing ${s(t.work.healMs)} (${pc(t.work.healShare)}), tessellation ${s(t.work.meshMs)} `
        + `(${pc(1 - t.work.healShare)})\n`;
    }
  }
  if (d.unplaced) {
    text += `placed nowhere, skipped: ${d.unplaced.components} components, ${d.unplaced.parts} parts\n`;
  }
  if (d.exportMeshes) {
    const n = { tessellated: 0, file: 0, none: 0 };
    let fallback = 0;
    for (const m of d.exportMeshes) {
      n[m.from]++;
      if (m.fromFallback !== undefined) fallback++;
    }
    text += `meshes written: ${n.tessellated} tessellated (${fallback} with faces by the fallback), ${n.file} from `
      + `the file; parts without one: ${n.none}\n`;
  }
  for (const c of d.caches) {
    text += `cache${d.caches.length > 1 ? ` (${c.name})` : ''}: ${c.hits} hits, `
      + `${c.misses} misses${c.errors ? `, ${c.errors} errors` : ''}\n`;
  }
  if (d.keptFailing) text += 'debugging (--keep-failing): kerne kept the faces it would fail for their mesh\n';
  if (verbose && d.timeoutMs !== undefined) {
    text += `time per part in a worker: ${d.timeoutMs > 0 ? `${d.timeoutMs / 1000} s` : 'none'}\n`;
  }
  const n = d.diagnostics;
  text += `${n.errors} errors, ${n.warnings} warnings, ${n.notes} notes\n`;
  return text + listed(diagnostics, verbose);
}

/**
 * The summary's list of problems: the first 20 errors and warnings, errors first (a file's warnings, one or more a
 * part, can be many), each kind in the order found, "..." where there are more; `all` (--verbose) every one, the notes
 * last.
 */
export function listed(diagnostics: readonly Diagnostic[], all = false): string {
  const kinds: Diagnostic['severity'][] = all ? ['error', 'warning', 'info'] : ['error', 'warning'];
  const listing = kinds.flatMap((k) => diagnostics.filter((d) => d.severity === k));
  const shown = all ? listing : listing.slice(0, 20);
  let text = '';
  // (A face's own verdict names it first: its id not said twice.)
  const own = (d: Diagnostic) => (hasCode(d, 'face.verdict') || hasCode(d, 'face.noTriangles'))
    && d.data.face === d.source?.id;
  const id = (d: Diagnostic) => d.source && !own(d) ? `#${d.source.id}: ` : '';
  for (const d of shown) text += `  ${d.severity}: ${id(d)}${d.message}\n`;
  return shown.length < listing.length ? `${text}  ...\n` : text;
}
