// Phase 4 step 6: every corpus file through kerne-cli convert, with its defaults, in each format (GLB, glTF with its
// buffer embedded as a data URI, 3MF): convert() in this process for every file, and the bin spawned for a sample.
// Each file is also imported, its B-rep parts healed, its file meshes judged and chosen, and the B-rep parts left
// tessellated here (as kerne-cli convert's defaults: kerne-workers pools of tess-kerne with SMLib its fallback, each
// cached, the medium profile, no edges or curves) for the export view each output should come from; then, per format:
//   - exit 0, best effort under the format's default target (rendering for glTF, manufacturing for 3MF:
//     packages/cad-scene/README.md): a part failing it (no mesh, or, under manufacturing, a face withheld or a mesh not
//     a closed, oriented manifold over its closed shells: Mesh.defectFaces) written without a mesh, the rest as
//     meshed; nothing on standard output; and its summary, as data (ConvertSummary, never its text), saying the scene's
//     parts, B-rep parts and tessellated parts, the B-rep parts written with the file's mesh (exportMeshes), the
//     target's view's placed parts and triangles, the parts without a
//     mesh, those failing the target and those failing it for their mesh, the faces withheld (each counted under a
//     criterion), healing as the default heals, and a tessellation time with healing's in it;
//   - the output read back with that format's own tools: the Khronos glTF-Validator (its
//     errors are problems; it knows no Draco) and glTF-Transform with the Draco decoder for GLB and for glTF (a .bin
//     beside it read and counted where one is written); lib3mf in strict mode for 3MF;
//   - its placed parts, in tree order, with their names and triangle counts (the defaults write no extras, so no part
//     indices), as the format's defaults have them: glTF the visible ones; 3MF the visible ones whose mesh, one
//     vertex per class where its classes are the model's topology (3MF's manifold is by vertex index), else welded by
//     position, is a closed, oriented manifold of positive volume (the others are left out with warnings);
//   - in the sample, the bin's outputs byte-identical to main's, its exit code, standard output and summary
//     (--summary-json, but for times and caches' counts) the same; its wall time against its times gives the startup.
// A part failed on a pool's time limit (an error whose data's errorCode is cpuTimeout or timeout: the summary's
// parts.failed errors, and this process's own meshing's) fails or not by the host's load and which core it ran on:
// where such parts differ between kerne-cli convert's run and this process's expectation, the format's comparison is
// left out and the parts named as timing-dependent, not a problem; where both have the same, compared as usual, parts
// named. Prints, per format, sizes and the summary's import, tessellation and export times, what the fallback meshed
// (the summary's: parts whole by why, a time limit's errorCode among them, and faces in parts), the exits by code, the
// runs with parts failing their target, with the criteria their withheld faces are in error by, the parts not
// manifold and without a mesh, and the parts over a time limit.
// Known fails (KNOWN_FAILS) are not run: a file with a part that runs out of memory, as the tests' policy has it.
// PLANT=cap: in about one file in 10 (corpus.ts's plantedPart), the expectation's first B-rep part made failed on the
// CPU cap: each must be named timing-dependent, none a problem. PLANT=fail: the same failed for another reason: each a
// problem.
// Several files at once (runner.ts: CHILDREN, MESH_WORKERS), kerne-cli convert given --workers to fit (its outputs
// don't depend on it; its times do).
// Usage:
//   node corpus_checks/convert_corpus.ts [file-list.txt] [max MB, default 1000] [sample size, default 20]
//   (progress on standard error)
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { NodeIO, type Document } from '@gltf-transform/core';
import { KHRDracoMeshCompression, KHRMaterialsUnlit, KHRNodeVisibility } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';
import validator from 'gltf-validator';
import { chooseFileMeshes, DEFAULT_MESH_PROFILE, exportView, FallbackTessellator, judgeFileMeshes, TARGETS,
  type TargetName, manifoldProblems, meshDeflections, type MeshJudger, placedName, poolJudge, poolTidier,
  representative, tessellateScene, weld, type ExportNode, type ExportPart, type ExportView, type PartRef, type Scene,
  type Tidier }
  from '../packages/cad-scene/src/index.ts';
import { convert, type ConvertSummary, type FallbackCounts } from '../packages/kerne-cli/src/convert.ts';
import { HEAL_BY_DEFAULT } from '../packages/cad-heal/src/index.ts';
import { read3mf } from '../packages/3mf-export/test/read3mf.ts';
import { healImported, importStep } from '../packages/step-import/src/index.ts';
import { KernePool, PooledTessellator } from '../packages/kerne-workers/src/node.ts';
import { cachedMesher, convertCacheArgs, reportMeshCache } from './mesh-cache.ts';
import { checkHeader, corpusFiles, plantedPart, plantVerdict, repoDir, shortName, judgeHere, triageIn }
  from './corpus.ts';
import { backendOptions, poolBuilds, runAsArgs, runAsAsked } from './run_as.ts';
import { type FileCheck, importProgress, runFiles } from './runner.ts';
import { FULL, logDefaults, type CheckLogs } from './log-args.ts';

/** What its logs were made with (log-args.ts): its defaults. */
export const logs: CheckLogs = {
  convert_corpus: { args: FULL, env: { CHILDREN: '2' } },
};

const BIN = path.join(repoDir, 'packages/kerne-cli/bin/kerne-cli.ts');
const FORMATS = ['glb', 'gltf', '3mf'] as const;
type Format = typeof FORMATS[number];
/** Each format's default target. */
const TARGET: Record<Format, TargetName> = { glb: 'rendering', gltf: 'rendering', '3mf': 'manufacturing' };
// (healed: the runs that healed, whose tessellate is healing's and tessellation's time together.)
const zero = () => ({ bytes: 0, import: 0, tessellate: 0, export: 0, wall: 0, parts: 0, triangles: 0, healed: 0 });

/** One file's results. */
interface Result {
  placed: number; hidden: number; notSolid: number; triangles: number; sampled: number; startup: number[];
  totals: Record<Format, ReturnType<typeof zero>>; issues: [string, number][]; problems: string[];
  /** Each format's exit code. */
  exits: [Format, number][];
  /** Each target's B-rep parts written with a mesh from the file, not tessellated. */
  fromFile: [TargetName, number][];
  /** Where parts failed the format's target: the criteria the withheld faces are in error by, or "no mesh". */
  failing: [Format, string][];
  /** Parts failed on a time limit: the format, whether the run's and the expectation's differ, and the parts. */
  timed: [Format, boolean, string][];
  /** Each run's fallback counts, from its summary (whatever the exit). */
  fallback: [Format, FallbackCounts][];
  runs: [number, Format][];
  /** Planted (PLANT), and seen: under cap, timing-dependent in every format and no problem; under fail, a problem. */
  planted: boolean; seen: boolean;
}

const PLANT = process.env.PLANT;

/**
 * Files not run, by their short name, with why: each has a part that runs out of memory (SMLib's outOfMemory as
 * WebAssembly, its 4 GB; natively about 8 GB alone, too much beside the other runs), so its result depends on the host
 * and on what else runs. kerne-cli convert can't leave out one part, so the whole file is left out.
 */
const KNOWN_FAILS: Record<string, string> = {
  'gkv311-opencascade-dataset/step/as1_motor.step': 'part #6322 out of memory (as WebAssembly; about 8 GB natively)',
};

/** Whether an error says a pool's time limit (CPU or wall): its data's errorCode, whatever the code carrying it. */
function timeLimited(d: { data?: unknown }): boolean {
  const c = (d.data as { errorCode?: unknown } | undefined)?.errorCode;
  return c === 'cpuTimeout' || c === 'timeout';
}

// The process's own: its meshing pool and workers, its glTF reader, its directory for outputs.
let tess: FallbackTessellator, tidier: Tidier, triage: ReturnType<typeof triageIn>, judge: MeshJudger, workers = 1,
  gltfIo: NodeIO, dir = '', binDir = '';

/**
 * A summary's times in seconds. Every run here meshes, so tessellation's time is healing's and meshing's together
 * and `heal` is absent.
 */
function secs(s: ConvertSummary) {
  return { import: s.times.import / 1000, tessellate: (s.times.tessellate ?? 0) / 1000,
    export: (s.times.export ?? 0) / 1000 };
}
/** A summary without what differs between runs of the same command: its times and its caches' counts. */
const steady = ({ times: _t, caches: _c, ...rest }: ConvertSummary) => JSON.stringify(rest);

/** Text collected from a stream. */
function sink(): { stream: Writable; text: () => string } {
  const parts: Buffer[] = [];
  const stream = new Writable({ write(c, _e, done) { parts.push(Buffer.from(c)); done(); } });
  return { stream, text: () => Buffer.concat(parts).toString() };
}

/** The placed parts with triangles, in tree order: part index, triangles, visibility, and for 3MF whether a solid. */
function placedParts(view: ExportView, scene: Scene): { part: number; ref: PartRef; triangles: number; visible: boolean;
  solid: boolean }[] {
  const solid = new Map<number, boolean>();
  const isSolid = (l: number) => {
    let s = solid.get(l);
    if (s === undefined) {
      const look = view.looks[l]!, m = look.mesh;
      // A vertex per class where the classes are the model's topology (coincident sheets stay apart, as 3MF's
      // manifold by index allows), else welded by position.
      const w = m.splitOfBy === 'topology' ? undefined : weld(m.positions);
      const tris = Uint32Array.from(look.indices, (v) => w ? w.remap[v]! : representative(m, v));
      // (And not said to be open by the source: then never a model.)
      solid.set(l, (s = manifoldProblems(w ? w.positions : m.positions, tris).length === 0 &&
        scene.parts[look.part]!.closed !== false));
    }
    return s;
  };
  const out: ReturnType<typeof placedParts> = [];
  const place = (p: ExportPart) => {
    const look = view.looks[p.look]!;
    if (look.indices.length) out.push({ part: look.part, ref: p.ref, triangles: look.indices.length / 3,
      visible: p.visible, solid: isSolid(p.look) });
  };
  const walk = (n: ExportNode) => {
    n.parts.forEach(place);
    n.children.forEach(walk);
  };
  // (The scene's root parts first, as the exporters write them.)
  view.parts.forEach(place);
  view.roots.forEach(walk);
  return out;
}

/** A glTF's part nodes (those with triangles), in tree order, with their names and triangles. */
function gltfParts(doc: Document): { name: string; triangles: number }[] {
  const out: { name: string; triangles: number }[] = [];
  const visit = (n: ReturnType<Document['createNode']>) => {
    let triangles = 0;
    for (const p of n.getMesh()?.listPrimitives() ?? []) if (
      p.getMode() === 4) triangles += p.getIndices()!.getCount() / 3;
    if (triangles) out.push({ name: n.getName(), triangles });
    n.listChildren().forEach(visit);
  };
  for (const s of doc.getRoot().listScenes()) s.listChildren().forEach(visit);
  return out;
}

async function validate(bytes: Uint8Array, problem: (m: string) => void, issues: Map<string, number>,
  resource?: (uri: string) => Promise<Uint8Array>): Promise<void> {
  const report = await validator.validateBytes(bytes,
    { maxIssues: 0, ignoredIssues: [], ...(resource ? { externalResourceFunction: resource } : {}) });
  for (const m of report.issues.messages) {
    const key = `${['error', 'warning', 'info', 'hint'][m.severity]} ${m.code}`;
    issues.set(key, (issues.get(key) ?? 0) + 1);
    if (m.severity === 0) problem(`validator: ${m.code} ${m.message} at ${m.pointer}`);
  }
}

/** The output's placed parts and triangles, read back with the format's own tools. */
async function readBack(format: Format, file: string, problem: (m: string) => void, issues: Map<string, number>):
  Promise<{ name?: string; triangles: number; visible?: boolean }[]> {
  if (format === 'glb' || format === 'gltf') {
    const bytes = fs.readFileSync(file);
    const dirOf = path.dirname(file);
    await validate(bytes, problem, issues,
      format === 'gltf' ? async (uri) => new Uint8Array(
      fs.readFileSync(path.join(dirOf, decodeURIComponent(uri)))) : undefined);
    const doc = await gltfIo.read(file);
    if (doc.getRoot().listNodes().some((n) => Object.keys(n.getExtras()).length)) problem(`${format}: extras without `
      + '--extras');
    return gltfParts(doc);
  }
  const read = await read3mf(fs.readFileSync(file));
  return read.items.map((it) => ({ triangles: (read.meshes.get(it.object)?.triangles.length ?? 0) / 3 }));
}

/** Runs the bin (kerne-cli convert), as a user would. */
function spawn(args: string[]): Promise<{ code: number; stdout: string; stderr: string; ms: number }> {
  const t = performance.now();
  return new Promise((resolve) => {
    execFile(process.execPath, [BIN, 'convert', ...args], { maxBuffer: 1 << 26 }, (e, stdout, stderr) => {
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, stdout, stderr, ms: performance.now() - t });
    });
  });
}

export const check: FileCheck<{ sample: boolean }, Result> = {
  pools: (meshWorkers) => [{ backend: 'tess-kerne', workers: meshWorkers },
    { backend: 'kerne-smlib', workers: meshWorkers }],
  async setup({ meshWorkers }) {
    workers = meshWorkers;
    // (Tidied as kerne-cli convert tidies, in the primary's pool, with cad-oracle as this thread's mesh judge for what
    // is recorded here: the expectation and the run the same code path.)
    await judgeHere();
    const pools: KernePool[] = [];
    const pool = (p: string, e: string) => {
      const kp = new KernePool({ ...poolBuilds(), backend: {
        module: import.meta.resolve(`../packages/${p}/src/index.ts`), export: e, ...backendOptions(p) }, workers });
      pools.push(kp);
      return cachedMesher(new PooledTessellator(kp));
    };
    const primary = pool('tess-kerne', 'KerneTessellator'), fallback = pool('kerne-smlib', 'SmlibTessellator');
    tidier = poolTidier(pools[0]!, import.meta.resolve('../packages/cad-scene/src/index.ts'));
    triage = triageIn(pools[0]!);
    judge = poolJudge(pools[0]!, import.meta.resolve('../packages/cad-scene/src/index.ts'));
    tess = new FallbackTessellator(primary, fallback, { tidier, triage });
    await tess.init();
    gltfIo = new NodeIO().registerExtensions([KHRMaterialsUnlit, KHRNodeVisibility, KHRDracoMeshCompression])
      .registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule() });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convert-corpus-'));
    // The bin writes into a directory of its own, under the same names (a .gltf with --gltf-separate-bin names its
    // .bin).
    binDir = path.join(dir, 'bin');
    fs.mkdirSync(binDir);
  },
  async file(f, job, ctx) {
    const r: Result = { placed: 0, hidden: 0, notSolid: 0, triangles: 0, sampled: 0, startup: [],
      totals: Object.fromEntries(FORMATS.map((x) => [x, zero()])) as Result['totals'], issues: [], problems: [],
      runs: [], exits: [], fromFile: [], failing: [], timed: [], fallback: [], planted: false, seen: false };
    const issues = new Map<string, number>();
    const problem = (msg: string) => { r.problems.push(msg); };
    // (The formats with a problem, read by the plant's verdict.)
    const flagged = new Set<Format>();
    // (A throw is the check failing, not a finding: the importer doesn't throw on input; runFiles reports it.)
    // (As kerne-cli convert reads, per target: every B-rep part healed (as its default heals), then each part's export
    // mesh from the file where one meets the target, those without records judged first on the healed model; the
    // B-rep parts left meshed. A scene of its own per target: judging and choosing set the file meshes' records and
    // the parts' slots by the target.)
    const bytes = fs.readFileSync(f);
    const read = async () => (await importStep(bytes, { ...importProgress(ctx), heal: { heal: false } })).scene;
    const scene = await read();
    // (As kerne-cli convert meshes by default: its default profile, medium.)
    const deflections = meshDeflections({ profile: DEFAULT_MESH_PROFILE });
    const brep = scene.parts.filter((p) => p.brep).length;
    // Each format's default target's export meshes (the B-rep parts' from the file, and meshed), its view and the
    // parts failing it.
    const byTarget = new Map<TargetName, { fromFile: number[]; meshed: number; view: ExportView; failing: number[];
      failed: number[]; notManifold: number[]; withheld: number; placed: ReturnType<typeof placedParts>;
      viewPlaced: number; viewTriangles: number; timed: number[] }>();
    const planted = PLANT !== undefined && plantedPart(shortName(f)) && scene.parts.some((p) => p.brep);
    r.planted = planted;
    for (const target of new Set(Object.values(TARGET))) {
      const s = target === TARGET.glb ? scene : await read();
      await healImported(s, { heal: {}, onProgress: (x) => ctx.progress(`${target}: healed ${x.done ?? 0}/`
        + `${x.total ?? 0}`) });
      await judgeFileMeshes(s, { judge, target, linearDeflection: deflections.linearDeflection,
        concurrency: workers });
      await chooseFileMeshes(s, { target, ...deflections, forExport: true, triage });
      // (The B-rep parts with no export mesh from the file: as kerne-cli's partsToMesh, written out here.)
      const parts = s.parts.flatMap((p, i) => (p.brep && !p.meshForExport ? [i] : []));
      const fromFile = s.parts.flatMap((p, i) => (p.brep && p.meshForExport ? [i] : []));
      r.fromFile.push([target, fromFile.length]);
      const { meshes, diagnostics } = await tessellateScene(s, tess, { ...deflections, concurrency: workers, target,
        tidier, triage, parts, forExport: true,
        onPart: (_p, _m, done, total) => ctx.progress(`${target}: meshed ${done}/${total}`) });
      // (The parts without a mesh whose errors say a pool's time limit; the plant's part one, or failed otherwise.)
      const timed = s.parts.flatMap((p, i) => (p.brep && !meshes.has(i) && diagnostics.some((d) =>
        d.severity === 'error' && d.source === p.sources[0] && timeLimited(d)) ? [i] : []));
      const first = s.parts.findIndex((p) => p.brep);
      if (planted && first >= 0 && meshes.has(first)) {
        meshes.delete(first);
        delete s.parts[first]!.meshForExport;
        if (PLANT === 'cap') timed.push(first);
      }
      // (The parts without a mesh, and those failing the target: without one, or, where the target makes a mesh not a
      // closed, oriented manifold an error (manufacturing, analysis), with faces withheld (holes) or such a mesh. Under
      // rendering a part with faces withheld is written with its holes.)
      // (Each B-rep part's export mesh: tessellated, or from the file; failed: none.)
      const mesh = (i: number) => s.parts[i]!.meshForExport;
      const breps = s.parts.flatMap((p, i) => (p.brep ? [i] : []));
      const failed = breps.filter((i) => !mesh(i));
      const manifoldError = TARGETS[target].levels['crit-manifold'].error !== undefined;
      const notManifold = breps.filter((i) => mesh(i) && manifoldError && mesh(i)!.defectFaces?.length);
      const failing = breps.filter((i) => !mesh(i)
        || manifoldError && (mesh(i)!.withheldFaces?.length || notManifold.includes(i)));
      const withheld = breps.reduce((n, i) => n + (mesh(i)?.withheldFaces?.length ?? 0), 0);
      // (Best effort: the parts failing the target written without meshes, the rest as meshed; a failing part's levels
      // gone too, as kerne-cli convert's, while exportView still falls back to them.)
      const dropped = new Set(failing);
      const written = { ...s, parts: s.parts.map((p, i) => {
        if (!dropped.has(i)) return p;
        const { meshForExport: _, ...rest } = p;
        return rest;
      }) };
      const view = exportView(written, { edges: false, curves: false });
      let viewPlaced = 0, viewTriangles = 0;
      const walk = (n: ExportNode) => {
        for (const p of n.parts) { viewPlaced++;
        viewTriangles += view.looks[p.look]!.indices.length / 3; } n.children.forEach(walk); };
      walk({ parts: view.parts, children: view.roots } as ExportNode);
      byTarget.set(target, { fromFile, meshed: meshes.size, view, failing, failed, notManifold, withheld,
        placed: placedParts(view, s),
        viewPlaced, viewTriangles, timed: timed.sort((a, b) => a - b) });
    }
    const rendering = byTarget.get('rendering')!;
    r.placed = rendering.placed.length;
    r.hidden = rendering.placed.filter((p) => !p.visible).length;
    r.notSolid = rendering.placed.filter((p) => p.visible && !p.solid).length;
    r.triangles = rendering.viewTriangles;
    // (A placed part's node named as its placement.)
    const partName = (p: { ref: PartRef }) => placedName(scene, p.ref);
    const placedOf = (f: Format) => byTarget.get(TARGET[f])!.placed;
    const expected: Record<Format, { name?: string; triangles: number; visible?: boolean }[]> = {
      glb: placedOf('glb').filter((p) => p.visible).map((p) => ({ name: partName(p), triangles: p.triangles })),
      gltf: placedOf('gltf').filter((p) => p.visible).map((p) => ({ name: partName(p), triangles: p.triangles })),
      '3mf': placedOf('3mf').filter((p) => p.visible && p.solid).map((p) => ({ triangles: p.triangles })),
    };

    // (Emptied before each format, whichever way the last one's comparison ended: a sidecar left over is another's.)
    const clear = () => {
      for (const d of [dir, binDir]) for (const x of fs.readdirSync(d)) if (x !== 'bin') fs.rmSync(path.join(d, x));
    };
    for (const format of FORMATS) {
      clear();
      const out = path.join(dir, `model.${format}`);
      const stdout = sink(), stderr = sink();
      const t = performance.now();
      let s: ConvertSummary | undefined;
      ctx.progress(`${format}: converting`);
      const code = await convert([f, '-o', out, '--workers', String(workers), ...convertCacheArgs(), ...runAsArgs()],
        { stdout: stdout.stream, stderr: stderr.stream, stdin: process.stdin }, { onSummary: (x) => { s = x; },
          onProgress: (p) => ctx.progress(`${format}: healed ${p.healed}/${p.healing}, `
            + `meshed ${p.meshed}/${p.meshing}`) });
      const wall = performance.now() - t;
      const fp = (m: string) => { flagged.add(format); problem(`${format}: ${m}`); };
      const tv = byTarget.get(TARGET[format])!;
      r.exits.push([format, code]);
      // (Parts failed on a time limit: by their errors' data, in the run and here.)
      const ranTimed = (s?.parts.failed ?? []).filter((x) => x.errors.some(timeLimited)).map((x) => x.part)
        .sort((a, b) => a - b);
      if (ranTimed.length || tv.timed.length) {
        const differ = ranTimed.join() !== tv.timed.join();
        const ids = (xs: number[]) => xs.map((i) => `#${scene.parts[i]!.sources[0]?.id ?? `part ${i}`}`).join(' ')
          || 'none';
        r.timed.push([format, differ, differ ? `run ${ids(ranTimed)}, expected ${ids(tv.timed)}` : ids(ranTimed)]);
        if (differ) continue;
      }
      // (Best effort, as kerne-cli convert's default: 0 whatever fails the target, the failing parts in the summary's
      // data. Without --all-or-nothing, 4 is never right.)
      if (code !== 0) fp(`exit ${code}, expected 0: ${stderr.text().split('\n')[0]}`);
      if (stdout.text()) fp('standard output not empty');
      if (!s) { fp('no summary'); continue; }
      // (RUN_AS asked: the builds the run says it and its workers loaded, those the header names.)
      const runAs = runAsAsked();
      if (runAs) {
        const want = { geom: runAs, oracle: runAs };
        const got = s.builds;
        if (JSON.stringify(got?.here) !== JSON.stringify(want)
          || (workers > 0 && JSON.stringify(got?.workers) !== JSON.stringify(want))) {
          fp(`builds ${JSON.stringify(got)}, RUN_AS=${runAs}`);
        }
      }
      // (Healed as kerne-cli convert's default heals; each withheld face in error by one criterion at least, so counted
      // once at least over them.)
      const byCriterion = Object.values(s.withheld?.byCriterion ?? {}).reduce((n, x) => n + x, 0);
      const said = { exit: s.exit, parts: s.parts.total, meshed: s.parts.tessellated, brep: s.parts.brep,
        placed: s.parts.placed, triangles: s.triangles, healed: s.healed,
        failed: s.parts.failed.map((x) => x.part).join(), failing: s.parts.failing.map((x) => x.part).join(),
        notManifold: s.parts.notManifold.map((x) => x.part).join(), withheld: s.withheld?.faces ?? 0,
        counted: byCriterion >= (s.withheld?.faces ?? 0),
        fromFile: [...new Set((s.exportMeshes ?? []).filter((x) => x.from === 'file' && scene.parts[x.part]?.brep)
          .map((x) => x.part))].sort((a, b) => a - b).join() };
      const want = { exit: code, parts: scene.parts.length, meshed: tv.meshed, brep, placed: tv.viewPlaced,
        triangles: tv.viewTriangles, healed: HEAL_BY_DEFAULT, failed: tv.failed.join(), failing: tv.failing.join(),
        notManifold: tv.notManifold.join(), withheld: tv.withheld, counted: true, fromFile: tv.fromFile.join() };
      for (const [k, v] of Object.entries(want)) if (said[k as keyof typeof said] !== v) fp(
        `summary ${k} ${said[k as keyof typeof said]}, expected ${v}`);
      // (Every run here meshes: tessellation's time given, healing's in it.)
      const st = secs(s);
      if (!(st.tessellate > 0) || s.times.heal !== undefined) fp(`summary times ${JSON.stringify(s.times)}`);
      if (s.fallback) r.fallback.push([format, s.fallback]);
      else fp('summary without the fallback\'s counts');
      if (s.parts.failing.length) {
        // (Written all the same, the failing parts without meshes; the criteria the withheld faces fail, counted over
        // the parts, and parts with no mesh.)
        const crit = Object.entries(s.withheld?.byCriterion ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        const none = s.parts.failed.length, open = s.parts.notManifold.length;
        r.failing.push([format, [...crit.map(([c, n]) => `${c} ${n}`), ...(open ? [`not manifold ${open}`] : []),
          ...(none ? [`no mesh ${none}`] : [])].join(', ')]);
      }
      if (code !== 0) continue;
      if (!fs.existsSync(out)) { fp('exit 0 with no output'); continue; }
      const tt = r.totals[format];
      tt.import += st.import; tt.tessellate += st.tessellate; tt.export += st.export; tt.wall += wall / 1000;
      if (s.healed) tt.healed++;
      const sidecar = path.join(dir, 'model.bin');
      tt.bytes += fs.statSync(out).size
        + (format === 'gltf' && fs.existsSync(sidecar) ? fs.statSync(sidecar).size : 0);
      r.runs.push([wall, format]);

      const got = await readBack(format, out, fp, issues);
      const e = expected[format];
      tt.parts += got.length;
      tt.triangles += got.reduce((n, p) => n + p.triangles, 0);
      if (got.length !== e.length) fp(`${got.length} placed parts, expected ${e.length}`);
      else got.forEach((g, k) => {
        const x = e[k]!;
        if (g.triangles !== x.triangles || g.name !== x.name || g.visible !== x.visible) fp(
          `placed part ${k}: ${JSON.stringify(g)}, expected ${JSON.stringify(x)}`);
      });

      if (job.sample) {
        const binOut = path.join(binDir, `model.${format}`);
        const binJson = path.join(dir, 'summary.json');
        const b = await spawn([f, '-o', binOut, '--workers', String(workers), ...convertCacheArgs(), ...runAsArgs(),
          '--summary-json', binJson]);
        const bs = fs.existsSync(binJson) ? JSON.parse(fs.readFileSync(binJson, 'utf8')) as ConvertSummary
          : undefined;
        if (b.code !== code) fp(`bin exit ${b.code}, main ${code}`);
        if (b.stdout) fp('bin wrote standard output');
        if (!bs) fp('bin wrote no summary');
        else if (steady(bs) !== steady(s)) fp('bin summary differs from main');
        if (!fs.readFileSync(binOut).equals(fs.readFileSync(out))) fp('bin output differs from main');
        const binSidecar = path.join(binDir, 'model.bin');
        if (fs.existsSync(sidecar) !== fs.existsSync(binSidecar)) fp('bin sidecar presence differs');
        else if (fs.existsSync(sidecar) && !fs.readFileSync(binSidecar).equals(fs.readFileSync(sidecar))) fp(
          'bin sidecar differs');
        if (bs) {
          const bt = secs(bs);
          r.startup.push(b.ms / 1000 - (bt.import + bt.tessellate + bt.export));
        }
        if (format === FORMATS[0]) r.sampled++;
      }
    }
    clear();
    r.issues = [...issues];
    if (planted) {
      const differ = FORMATS.filter((x) => r.timed.some(([y, d]) => y === x && d)).length;
      r.seen = PLANT === 'cap' ? differ === FORMATS.length && !r.problems.length
        : FORMATS.every((x) => flagged.has(x));
    }
    return r;
  },
  teardown() {
    reportMeshCache();
    tess.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  },
};

if (import.meta.main) {
  const argv = logDefaults(import.meta.filename, logs);
  console.log(await checkHeader(undefined, { backends: ['tess-kerne', 'kerne-smlib'] }));
  const maxBytes = Number(argv[1] ?? 1000) * 1e6;
  const sampleSize = Number(argv[2] ?? 20);
  const listed = corpusFiles(argv[0]);
  const known = listed.filter((f) => Object.hasOwn(KNOWN_FAILS, shortName(f)));
  const files = listed.filter((f) => !known.includes(f) && fs.statSync(f).size <= maxBytes);
  const skipped = listed.length - known.length - files.length;
  // The sample: spread evenly over the list.
  const sample = new Set(Array.from({ length: Math.min(sampleSize, files.length) },
    (_, k) => files[Math.floor((k * files.length) / Math.min(sampleSize, files.length))]!));
  const totals = Object.fromEntries(FORMATS.map((f) => [f, zero()])) as Result['totals'];
  const counts = { files: 0, skipped, placed: 0, hidden: 0, notSolid: 0, triangles: 0, sampled: 0,
    startup: [] as number[], problems: 0 };
  const issues = new Map<string, number>();
  const problems: string[] = [];
  const slowest: [number, string, Format][] = [];
  const exits = new Map(FORMATS.map((x) => [x, new Map<number, number>()]));
  const failing: string[] = [];
  const timed: string[] = [];
  const fallback = new Map(FORMATS.map((x) => [x, { whole: 0, wholeBy: {}, parts: 0, faces: 0 } as FallbackCounts]));
  const fromFile = new Map<TargetName, { parts: number; files: number }>();
  let timedDiffer = 0, planted = 0, seen = 0;
  const t0 = Date.now();
  await runFiles(import.meta.url, check, files.map((f) => ({ path: f, job: { sample: sample.has(f) } })),
    argv, (f, out) => {
      const name = shortName(f);
      counts.files++;
      const r = 'result' in out ? out.result : undefined;
      for (const msg of r ? r.problems : [`failed: ${'error' in out ? out.error : ''}`]) {
        counts.problems++;
        if (problems.length < 200) problems.push(`${name}: ${msg}`);
      }
      if (!r) return;
      counts.placed += r.placed; counts.hidden += r.hidden; counts.notSolid += r.notSolid;
      counts.triangles += r.triangles; counts.sampled += r.sampled; for (const x of r.startup) counts.startup.push(x);
      for (const x of FORMATS) for (const k of Object.keys(zero()) as (keyof ReturnType<typeof zero>)[]) {
        totals[x][k] += r.totals[x][k];
      }
      for (const [k, n] of r.issues) issues.set(k, (issues.get(k) ?? 0) + n);
      for (const [ms, x] of r.runs) slowest.push([ms, name, x]);
      for (const [x, code] of r.exits) exits.get(x)!.set(code, (exits.get(x)!.get(code) ?? 0) + 1);
      for (const [x, why] of r.failing) failing.push(`${name} ${x}: ${why}`);
      for (const [x, n] of r.fromFile) if (n) fromFile.set(x, { parts: (fromFile.get(x)?.parts ?? 0) + n,
        files: (fromFile.get(x)?.files ?? 0) + 1 });
      if (r.planted) { planted++; if (r.seen) seen++; }
      for (const [x, c] of r.fallback) {
        const t = fallback.get(x)!;
        t.whole += c.whole; t.parts += c.parts; t.faces += c.faces;
        for (const [why, n] of Object.entries(c.wholeBy)) t.wholeBy[why] = (t.wholeBy[why] ?? 0) + n;
      }
      for (const [x, differ, parts] of r.timed) {
        if (differ) timedDiffer++;
        timed.push(`${name} ${x}: ${differ ? 'timing-dependent (not compared): ' : 'in both: '}${parts}`);
      }
    });

  const s1 = (x: number) => `${x.toFixed(1)} s`;
  console.log(`files ${counts.files} (${counts.skipped} over ${maxBytes / 1e6} MB skipped), `
    + `${((Date.now() - t0) / 1000).toFixed(0)} s`);
  console.log(`known fails, not run: ${known.length}`);
  for (const f of known) console.log(`  ${shortName(f)}: ${KNOWN_FAILS[shortName(f)]}`);
  console.log(`placed parts with triangles ${counts.placed} (${counts.hidden} hidden; ${counts.notSolid} visible ones `
    + `not closed solids); triangles placed ${counts.triangles}`);
  console.log(`B-rep parts written with the file's mesh: ${[...new Set(Object.values(TARGET))].map((x) =>
    `${x} ${fromFile.get(x)?.parts ?? 0} (${fromFile.get(x)?.files ?? 0} files)`).join(', ')}`);
  for (const format of FORMATS) {
    const t = totals[format];
    console.log(`${format}: ${(t.bytes / 1e6).toFixed(1)} MB, ${t.parts} placed parts, ${t.triangles} triangles; `
      + `import ${s1(t.import)}, ${t.healed ? 'healing and ' : ''}tessellation ${s1(t.tessellate)}, `
      + `export ${s1(t.export)}, main ${s1(t.wall)}`);
    const fb = fallback.get(format)!;
    const by = Object.entries(fb.wholeBy).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    console.log(`  by the fallback: ${fb.whole} parts whole${by.length ? ` (${by.map(([w, n]) => `${w} ${n}`)
      .join(', ')})` : ''}; ${fb.faces} faces in ${fb.parts} parts`);
  }
  const st = counts.startup.sort((a, b) => a - b);
  if (st.length) console.log(`bin sample: ${counts.sampled} files x ${FORMATS.length} formats; startup (wall time less `
    + `the summary's times) median ${s1(st[st.length >> 1]!)}, range ${s1(st[0]!)}-${s1(st[st.length - 1]!)}`);
  console.log('validator issues (glb and gltf):');
  for (const [k, n] of [...issues].sort()) console.log(`  ${String(n).padStart(5)} ${k}`);
  console.log('slowest runs of main:');
  for (const [ms, name, format] of slowest.sort((a, b) => b[0] - a[0]).slice(0, 6)) console.log(
    `  ${s1(ms / 1000)}  ${format}  ${name}`);
  console.log(`exits: ${FORMATS.map((x) => `${x} ${[...exits.get(x)!].sort(([a], [b]) => a - b)
    .map(([code, n]) => `${code}: ${n}`).join(', ')}`).join('; ')}`);
  console.log(`runs with parts failing their default target, written without meshes, a file in a format (the `
    + `withheld faces by criterion, over the parts, the parts not a closed manifold, and those without a mesh): `
    + `${failing.length} of `
    + `${counts.files * FORMATS.length}`);
  for (const x of failing.sort()) console.log(`  ${x}`);
  console.log(`parts failed on a time limit (CPU cap or wall timeout), a file in a format: ${timed.length}; `
    + `the run's and the expectation's differing, so the format not compared: ${timedDiffer}`);
  for (const x of timed.sort()) console.log(`  ${x}`);
  if (PLANT) console.log(`PLANT=${PLANT}: ${planted} files planted, ${seen} seen`);
  console.log(`problems ${counts.problems}`);
  for (const p of problems) console.log(`  ${p}`);
  // (A planted run's problems are its plants': plantVerdict decides.)
  if (!PLANT && counts.problems) process.exitCode = 1;
  if (PLANT) plantVerdict(planted, seen);
}
