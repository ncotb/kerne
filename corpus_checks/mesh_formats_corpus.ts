// STL and OBJ for every corpus file, read back by their importers and compared with the export view they were written
// from. Each file is imported, its parts without a B-rep given their file meshes as kerne-cli convert chooses them,
// its B-rep parts tessellated with tess-kerne (a kerne-workers pool, the coarse profile, the rendering target), and the
// view written with hidden instances kept, so every placed part is: binary STL, ASCII STL (millimetres, Z up) and OBJ
// (metres, Y up, with its MTL). Then:
//   - each file holds the view's triangles: binary STL's count in its header, ASCII STL's `facet` lines, OBJ's `f`
//     lines, against the placed parts' triangles counted here;
//   - read back (stl-import, obj-import, their units and axes, nothing dropped: dropDegenerate false), the same
//     triangles: STL's one part in all, OBJ's a part per placed part with triangles, in the view's order, each its
//     placed part's count;
//   - their areas the placed triangles', computed here in double precision from the view's meshes at their world
//     transforms, within what the roundings on the way allow: each corner written as a float32 (of millimetres, or of
//     metres) and read back as a float32 off the part's origin, so a triangle's area may move by its perimeter times
//     those roundings' sum, bounded per triangle by 2^-21 of its largest coordinate (four half-ulps, doubled);
//   - the importers' errors and warnings are problems (OBJ's MTL is given; STL's attributes are written zero).
// Several files at once (runner.ts: CHILDREN, MESH_WORKERS).
// PLANT=drop: in about one file in 10 (corpus.ts's plantedPart), the binary STL's and the OBJ's last triangle removed
// before reading back: each a problem in both. PLANT=move: the binary STL's first corner and the OBJ's first vertex
// moved by a metre: an area problem in both.
// Prints the sizes and the export and read times. Usage:
//   node --max-old-space-size=8192 corpus_checks/mesh_formats_corpus.ts [file-list.txt] [max MB, default 1000]
import fs from 'node:fs';
import { exportView, identity, meshDeflections, multiply, tessellateScene, type ExportNode, type Mat4,
  type Scene } from '../packages/cad-scene/src/index.ts';
import { stl } from '../packages/stl-export/src/index.ts';
import { obj } from '../packages/obj-export/src/index.ts';
import { importStl } from '../packages/stl-import/src/index.ts';
import { importObj } from '../packages/obj-import/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { KernePool, PooledTessellator } from '../packages/kerne-workers/src/node.ts';
import { cachedMesher, reportMeshCache } from './mesh-cache.ts';
import { checkHeader, corpusFiles, fileMeshesForExport, judgeHere, plantedPart, plantVerdict, shortName,
  triageIn } from './corpus.ts';
import { addInto, importProgress, runFiles, type FileCheck } from './runner.ts';
import { backendOptions, runAsLine } from './run_as.ts';

const MESHING = meshDeflections({ profile: 'coarse' });
const PLANT = process.env.PLANT;
if (PLANT !== undefined && PLANT !== 'drop' && PLANT !== 'move') throw new Error(`PLANT=${PLANT}: drop or move`);
let maxBytes = 1000e6, tess: PooledTessellator, workers = 1;

/** The tallies, empty: a file's, added up into the run's (addInto). Problems uncapped per file. */
const fresh = () => ({
  totals: { files: 0, skipped: 0, placed: 0, triangles: 0, stlBytes: 0, asciiBytes: 0, objBytes: 0, exportMs: 0,
    readMs: 0, problems: 0, planted: 0, seen: 0 },
  problems: [] as string[],
});
type Tallies = ReturnType<typeof fresh>;

/** A placed part as the view places it: its look's triangles' count, area and area bound (mm^2), in order. */
interface Placed { part: number; triangles: number; area: number; bound: number }

/** The view's placed parts, the scene's root parts first then the tree's, as the exporters write them. */
export function placedParts(view: ReturnType<typeof exportView>): Placed[] {
  const out: Placed[] = [];
  const add = (look: number, world: Mat4) => {
    const l = view.looks[look]!, m = l.mesh, p = m.positions, o = m.origin;
    const at = (v: number) => {
      const x = p[3 * v]! + o[0], y = p[3 * v + 1]! + o[1], z = p[3 * v + 2]! + o[2];
      return [world[0]! * x + world[4]! * y + world[8]! * z + world[12]!,
        world[1]! * x + world[5]! * y + world[9]! * z + world[13]!,
        world[2]! * x + world[6]! * y + world[10]! * z + world[14]!];
    };
    let area = 0, bound = 0;
    const idx = l.indices;
    for (let t = 0; t < idx.length; t += 3) {
      const a = at(idx[t]!), b = at(idx[t + 1]!), c = at(idx[t + 2]!);
      area += triangleArea(a, b, c);
      let big = 0;
      for (const q of [a, b, c]) for (const x of q) big = Math.max(big, Math.abs(x));
      bound += (dist(a, b) + dist(b, c) + dist(c, a)) * big * 2 ** -21;
    }
    out.push({ part: l.part, triangles: idx.length / 3, area, bound });
  };
  for (const p of view.parts) add(p.look, p.transform);
  const walk = (n: ExportNode, parent: Mat4) => {
    const t = multiply(parent, n.transform);
    for (const p of n.parts) add(p.look, multiply(t, p.transform));
    for (const c of n.children) walk(c, t);
  };
  for (const r of view.roots) walk(r, identity());
  return out;
}
const dist = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
function triangleArea(a: number[], b: number[], c: number[]): number {
  const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!], v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
  return Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
}

/**
 * A read-back scene's parts' meshes (their file meshes, in part order): each one's triangles and area, in mm (from its
 * positions as stored, off its origin: an area doesn't change with a translation).
 */
export function readParts(scene: Scene): { triangles: number; area: number }[] {
  return scene.parts.map((part) => {
    const m = part.meshesFromFile?.[0];
    if (!m) return { triangles: 0, area: 0 };
    const p = m.positions;
    const at = (v: number) => [p[3 * v]!, p[3 * v + 1]!, p[3 * v + 2]!];
    let area = 0;
    for (let t = 0; t < m.indices.length; t += 3) area += triangleArea(at(m.indices[t]!), at(m.indices[t + 1]!),
      at(m.indices[t + 2]!));
    return { triangles: m.indices.length / 3, area };
  });
}

const join = (chunks: Iterable<Uint8Array>) => new Uint8Array(Buffer.concat([...chunks]));
/** Lines of a text's bytes starting with `start`, counted without decoding it whole. */
export function linesStarting(bytes: Uint8Array, start: string): number {
  const s = Buffer.from(start);
  let n = 0;
  for (let i = 0; i < bytes.length; i = bytes.indexOf(10, i) + 1 || bytes.length) {
    let k = 0;
    while (k < s.length && bytes[i + k] === s[k]) k++;
    if (k === s.length) n++;
  }
  return n;
}
/** The OBJ with its last `f` line removed (PLANT=drop). */
export function dropLastFace(bytes: Uint8Array): Uint8Array {
  const at = Buffer.from(bytes).lastIndexOf('\nf ');
  if (at < 0) return bytes;
  const end = bytes.indexOf(10, at + 1);
  return join([bytes.subarray(0, at + 1), bytes.subarray(end < 0 ? bytes.length : end + 1)]);
}
/** The OBJ with its first `v` line's first coordinate a metre further (PLANT=move). */
export function moveFirstVertex(bytes: Uint8Array): Uint8Array {
  const text = Buffer.from(bytes);
  const at = text.indexOf('\nv ');
  if (at < 0) return bytes;
  const end = text.indexOf('\n', at + 1);
  const words = text.subarray(at + 1, end).toString('latin1').split(' ');
  words[1] = String(Number(words[1]) + 1);
  return join([bytes.subarray(0, at + 1), Buffer.from(words.join(' '), 'latin1'), bytes.subarray(end)]);
}

export const check: FileCheck<undefined, Tallies> = {
  async setup({ meshWorkers, args }) {
    await judgeHere();
    maxBytes = Number(args[1] ?? 1000) * 1e6;
    workers = meshWorkers;
    tess = new PooledTessellator(new KernePool({
      backend: { module: import.meta.resolve('../packages/tess-kerne/src/index.ts'), export: 'KerneTessellator',
        ...backendOptions('tess-kerne') }, workers }));
    await tess.init();
  },
  async file(f, _job, ctx) {
    const A = fresh(), { totals, problems } = A;
    const size = fs.statSync(f).size;
    if (size > maxBytes) { totals.skipped++; return A; }
    const name = shortName(f);
    totals.files++;
    let listed = 0;
    const problem = (msg: string) => {
      totals.problems++;
      if (listed++ < 100) problems.push(`${name}: ${msg}`);
    };
    const { scene } = await importStep(fs.readFileSync(f), importProgress(ctx));
    await fileMeshesForExport(scene, { target: 'rendering', ...MESHING });
    await tessellateScene(scene, cachedMesher(tess), { target: 'rendering', ...MESHING, concurrency: workers,
      triage: triageIn(tess), forExport: true,
      onPart: (_i, _m, done, total) => ctx.progress(`meshed ${done}/${total}`) });
    const view = exportView(scene);
    const placed = placedParts(view);
    const want = placed.reduce((n, p) => n + p.triangles, 0);
    totals.placed += placed.length;
    totals.triangles += want;

    ctx.progress('writing STL and OBJ');
    const te = performance.now();
    let binary: Uint8Array = join(stl(scene, view, { hidden: 'keep' }).chunks);
    const ascii = join(stl(scene, view, { hidden: 'keep', encoding: 'ascii' }).chunks);
    const o = obj(scene, view, { hidden: 'keep', mtl: 'model.mtl' });
    let objBytes: Uint8Array = join(o.chunks);
    totals.exportMs += performance.now() - te;
    totals.stlBytes += binary.length;
    totals.asciiBytes += ascii.length;
    totals.objBytes += objBytes.length;

    // The planted bug, in what's read back.
    const planted = PLANT !== undefined && want > 0 && plantedPart(name);
    if (planted) {
      totals.planted++;
      const dv = new DataView(binary.buffer, binary.byteOffset, binary.byteLength);
      if (PLANT === 'drop') {
        dv.setUint32(80, dv.getUint32(80, true) - 1, true);
        binary = binary.subarray(0, binary.length - 50);
        objBytes = dropLastFace(objBytes);
      } else {
        dv.setFloat32(96, dv.getFloat32(96, true) + 1000, true);
        objBytes = moveFirstVertex(objBytes);
      }
    }
    const before = totals.problems;
    const seen = { stl: false, obj: false };

    // The files' own counts.
    const headerCount = new DataView(binary.buffer, binary.byteOffset).getUint32(80, true);
    if (headerCount !== want) { problem(`binary STL: ${headerCount} facets, the view ${want}`); seen.stl = true; }
    const facets = linesStarting(ascii, 'facet ');
    if (facets !== want) problem(`ASCII STL: ${facets} facets, the view ${want}`);
    const faces = linesStarting(objBytes, 'f ');
    if (faces !== want) { problem(`OBJ: ${faces} faces, the view ${want}`); seen.obj = true; }

    // Read back.
    ctx.progress('reading back');
    const tr = performance.now();
    const fromStl = [importStl(binary, { dropDegenerate: false }).scene, importStl(ascii, { dropDegenerate: false })
      .scene];
    const fromObj = importObj(objBytes, { dropDegenerate: false, resources: o.mtl ? { 'model.mtl': o.mtl } : {} })
      .scene;
    totals.readMs += performance.now() - tr;
    const said = (s: Scene, what: string) => {
      for (const d of s.diagnostics) {
        if (d.severity === 'error' || d.severity === 'warning') problem(`${what}: ${d.severity} ${d.code}`);
      }
    };
    said(fromStl[0]!, 'binary STL');
    said(fromStl[1]!, 'ASCII STL');
    said(fromObj, 'OBJ');
    const area = placed.reduce((s, p) => s + p.area, 0), bound = placed.reduce((s, p) => s + p.bound, 0);
    const near = (got: number, wanted: number, allowed: number) => Math.abs(got - wanted) <= allowed + 1e-12;
    for (const [k, s] of fromStl.entries()) {
      const what = k ? 'ASCII STL' : 'binary STL';
      const parts = readParts(s);
      const got = parts.reduce((n, p) => n + p.triangles, 0), gotArea = parts.reduce((x, p) => x + p.area, 0);
      if (got !== want) { problem(`${what} read back: ${got} triangles, the view ${want}`); if (!k) seen.stl = true; }
      if (!near(gotArea, area, bound)) {
        problem(`${what} read back: area ${gotArea} mm^2, the view ${area} (+/- ${bound})`);
        if (!k) seen.stl = true;
      }
    }
    // OBJ: a part per placed part with triangles, in order.
    const withTriangles = placed.filter((p) => p.triangles > 0);
    const objParts = readParts(fromObj).filter((p) => p.triangles > 0);
    if (objParts.length !== withTriangles.length) {
      problem(`OBJ read back: ${objParts.length} parts with triangles, the view ${withTriangles.length}`);
      seen.obj = true;
    }
    for (const [i, p] of withTriangles.entries()) {
      const r = objParts[i];
      if (!r) break;
      if (r.triangles !== p.triangles) {
        problem(`OBJ read back: placed part ${i} (part ${p.part}): ${r.triangles} triangles, the view ${p.triangles}`);
        seen.obj = true;
      } else if (!near(r.area, p.area, p.bound)) {
        problem(`OBJ read back: placed part ${i} (part ${p.part}): area ${r.area} mm^2, the view ${p.area} `
          + `(+/- ${p.bound})`);
        seen.obj = true;
      }
    }
    if (planted && seen.stl && seen.obj) totals.seen++;
    // (A planted file's problems are the plant's, not the code's.)
    if (planted) { totals.problems = before; problems.length = Math.min(problems.length, before); }
    return A;
  },
  teardown() {
    reportMeshCache();
    tess.dispose();
  },
};

if (import.meta.main) {
  const argv = process.argv.slice(2);
  console.log(await checkHeader(runAsLine()));
  const maxMb = Number(argv[1] ?? 1000);
  const all = fresh(), { totals } = all;
  const t0 = Date.now();
  await runFiles(import.meta.url, check, corpusFiles(argv[0]).map((f) => ({ path: f, job: undefined })),
    argv, (f, out) => {
      if ('error' in out) { all.totals.problems++; all.problems.push(`${shortName(f)}: failed: ${out.error}`); }
      else addInto(all, out.result);
    });
  const mb = (n: number) => (n / 1e6).toFixed(1);
  console.log(`files ${totals.files} (${totals.skipped} over ${maxMb} MB skipped), `
    + `${((Date.now() - t0) / 1000).toFixed(0)} s`);
  console.log(`placed parts ${totals.placed}, triangles ${totals.triangles}`);
  console.log(`STL ${mb(totals.stlBytes)} MB (ASCII ${mb(totals.asciiBytes)} MB), OBJ ${mb(totals.objBytes)} MB; `
    + `export ${(totals.exportMs / 1000).toFixed(2)} s; read back ${(totals.readMs / 1000).toFixed(2)} s`);
  if (PLANT) console.log(`PLANT=${PLANT}: ${totals.planted} files planted, ${totals.seen} seen`);
  console.log(`problems ${totals.problems}`);
  for (const p of all.problems.slice(0, 200)) console.log(`  ${p}`);
  if (PLANT) plantVerdict(totals.planted, totals.seen);
}
