// What thinner meshes would save (docs/plans/2026-12-25-thin-mesh-plan.md): every B-rep part of every file meshed by
// our tessellator through tessellateScene as the viewer does (the rendering target, the medium profile, edges), and
// each part mesh's bytes counted as held (positions and normals 12 a vertex, indices 12 a triangle, the viewer's
// pick attribute 4 a vertex) and as they would be with:
//   - 16-bit indices where the part has at most 65535 vertices (6 a triangle);
//   - octahedral normals (2 a vertex);
//   - positions on a 16-bit grid over the part's box (6 a vertex) where the grid's worst error, sqrt(3)/2 of its
//     step (the box's largest extent / 65535), is within a fraction of the part's linear deflection, at several
//     fractions; with the triangles such a grid collapses (two corners on one grid point);
//   - a 16-bit pick attribute where the part has fewer than 65535 faces (2 a vertex);
//   - 16-bit indices for every part (in chunks), as a bound.
// Also the triangles' order as the backend leaves it: the vertices a FIFO cache of 32 misses per triangle (ACMR),
// each face alone, against the least a mesh can have (its vertices once each).
// Several files at once (runner.ts: CHILDREN, MESH_WORKERS).
// Usage: node corpus_checks/thin_survey.ts [file-list.txt] [max MB, default 1000]  (progress on standard error)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { deflectionFor, floatPositions, meshDeflections, modelSize, TARGETS, tessellateScene, type Mesh }
  from '../packages/cad-scene/src/index.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { KernePool, PooledTessellator } from '../packages/kerne-workers/src/node.ts';
import { checkHeader, corpusFiles, judgeHere, triageIn } from './corpus.ts';
import { addInto, runFiles, type FileCheck } from './runner.ts';
import { logDefaults, type CheckLogs } from './log-args.ts';
import { backendOptions, poolBuilds } from './run_as.ts';

/** What its logs were made with (log-args.ts): its defaults. */
export const logs: CheckLogs = {
  thin_survey: { args: ['test_corpus/demos.txt', '1000'], env: { IDLE_MS: '0' } },
};

const MESHING = meshDeflections({ profile: 'medium' });
/** The shares of the linear deflection the grid's worst error is tried against. */
const FRACTIONS = [1, 1 / 2, 1 / 4, 1 / 8, 1 / 16];
/** The grid's steps along the box's largest extent, and the most vertices 16-bit indices reach. */
const STEPS = 65535, SMALL = 65535;
/** The simulated vertex cache's size (FIFO). */
const CACHE = 32;
let maxBytes = 1000e6, tess: PooledTessellator, workers = 1;

/** One group of parts' sums. */
const sums = () => ({
  parts: 0, triangles: 0, vertices: 0, faces: 0, lineVertices: 0,
  /** Parts with at most SMALL vertices, and their triangles. */
  smallParts: 0, smallTriangles: 0,
  /** Vertices in parts with fewer than SMALL faces. */
  pickSmallVertices: 0,
  /** Per fraction: parts the grid test admits, their vertices and triangles, and their triangles the grid collapses. */
  admitted: FRACTIONS.map(() => 0), admittedVertices: FRACTIONS.map(() => 0),
  admittedTriangles: FRACTIONS.map(() => 0), collapsed: FRACTIONS.map(() => 0),
  /** Per fraction: bytes with everything, the indices 16-bit where the part is small; and 16-bit everywhere. */
  thin: FRACTIONS.map(() => 0), thinChunked: FRACTIONS.map(() => 0),
  /** Cache misses in the backend's order, each face alone. */
  misses: 0,
});
type Sums = ReturnType<typeof sums>;
/** A file's results, or the run's. */
const fresh = () => ({ files: 0, skipped: 0, noMesh: 0, all: sums(), rows: [] as { name: string; s: Sums }[] });
type Result = ReturnType<typeof fresh>;

/** Bytes as held: positions, normals, the pick attribute, indices. */
const bytesNow = (s: Sums) => 28 * s.vertices + 12 * s.triangles;

/** A part mesh's sums. `lin`: its linear deflection, mm. */
function survey(mesh: Mesh, lin: number): Sums {
  const s = sums(), p = floatPositions(mesh), ix = mesh.indices;
  const nv = p.length / 3, nt = ix.length / 3;
  s.parts = 1; s.triangles = nt; s.vertices = nv; s.faces = mesh.faces.length;
  s.lineVertices = ((mesh.edgePositions?.length ?? 0) + (mesh.curvePositions?.length ?? 0)
    + (mesh.faceOutlinePositions?.length ?? 0)) / 3;
  const small = nv <= SMALL, pickSmall = mesh.faces.length < SMALL;
  if (small) { s.smallParts = 1; s.smallTriangles = nt; }
  if (pickSmall) s.pickSmallVertices = nv;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i++) {
    const k = i % 3, x = p[i]!;
    if (x < lo[k]!) lo[k] = x;
    if (x > hi[k]!) hi[k] = x;
  }
  const extent = Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!);
  const step = extent / STEPS, worst = Math.sqrt(3) / 2 * step;
  // Each vertex's grid point as one number (16 bits an axis: exact in a double), and the triangles with two alike.
  let collapsed = 0;
  if (step > 0) {
    const g = new Float64Array(nv);
    for (let v = 0; v < nv; v++) {
      g[v] = (Math.round((p[3 * v]! - lo[0]!) / step) * 65536 + Math.round((p[3 * v + 1]! - lo[1]!) / step)) * 65536
        + Math.round((p[3 * v + 2]! - lo[2]!) / step);
    }
    for (let t = 0; t < nt; t++) {
      const a = g[ix[3 * t]!]!, b = g[ix[3 * t + 1]!]!, c = g[ix[3 * t + 2]!]!;
      if (a === b || b === c || a === c) collapsed++;
    }
  }
  FRACTIONS.forEach((f, k) => {
    const admit = worst <= f * lin;
    if (admit) {
      s.admitted[k] = 1; s.admittedVertices[k] = nv; s.admittedTriangles[k] = nt; s.collapsed[k] = collapsed;
    }
    const perVertex = (admit ? 6 : 12) + 2 + (pickSmall ? 2 : 4);
    s.thin[k] = perVertex * nv + (small ? 6 : 12) * nt;
    s.thinChunked[k] = perVertex * nv + 6 * nt;
  });
  // The cache, each face alone: a vertex's stamp is the count of misses when it last came in; it's still there while
  // fewer than CACHE have come in since.
  const stamp = new Int32Array(nv);
  let misses = 0;
  for (const f of mesh.faces) {
    stamp.fill(-CACHE);
    let m = 0;
    for (let i = f.start; i < f.start + f.count; i++) {
      const v = ix[i]!;
      if (m - stamp[v]! >= CACHE) { m++; stamp[v] = m; }
    }
    misses += m;
  }
  s.misses = misses;
  return s;
}

function readStep(f: string): Uint8Array {
  const b = fs.readFileSync(f);
  return new Uint8Array(b[0] === 0x1f && b[1] === 0x8b ? zlib.gunzipSync(b) : b);
}

export const check: FileCheck<undefined, Result> = {
  pools: (meshWorkers) => [{ backend: 'tess-kerne', workers: meshWorkers }],
  async setup({ meshWorkers, args }) {
    await judgeHere();
    maxBytes = Number(args[1] ?? 1000) * 1e6;
    workers = meshWorkers;
    tess = new PooledTessellator(new KernePool({ ...poolBuilds(),
      backend: { module: import.meta.resolve('../packages/tess-kerne/src/index.ts'),
        export: 'KerneTessellator', ...backendOptions('tess-kerne') }, workers }));
    await tess.init();
  },
  async file(f, _job, ctx) {
    const R = fresh();
    if (fs.statSync(f).size > maxBytes) { R.skipped++; return R; }
    R.files++;
    const name = path.basename(f), row = sums();
    const { scene } = await importStep(readStep(f));
    const { meshes } = await tessellateScene(scene, tess, { target: 'rendering', ...MESHING, edges: true,
      concurrency: workers, measures: false, triage: triageIn(tess),
      onPart: (i) => ctx.progress(`${name} part ${i}`) });
    scene.parts.forEach((part, i) => {
      if (!part.brep) return;
      const mesh = meshes.get(i);
      if (!mesh?.indices.length) { R.noMesh++; return; }
      addInto(row, survey(mesh, deflectionFor(TARGETS.rendering, MESHING.linearDeflection,
        modelSize(part.brep.model))));
    });
    addInto(R.all, row);
    R.rows.push({ name, s: row });
    return R;
  },
  async teardown() {
    await tess.dispose();
  },
};

const pct = (a: number, b: number) => (b ? `${(100 * a / b).toFixed(1)}%` : '-');
const mb = (b: number) => `${(b / 2 ** 20).toFixed(1)} MiB`;
const per = (b: number, s: Sums) => (s.triangles ? (b / s.triangles).toFixed(1) : '-');
const label = (f: number) => (f === 1 ? '1' : `1/${1 / f}`);

if (import.meta.main) {
  const argv = logDefaults(import.meta.filename, logs);
  console.log(await checkHeader(undefined, { backends: ['tess-kerne'] }));
  const maxMb = Number(argv[1] ?? 1000);
  const R = fresh();
  const t0 = Date.now();
  await runFiles(import.meta.url, check, corpusFiles(argv[0]).map((f) => ({ path: f, job: undefined })),
    argv, (f, out) => {
      if ('error' in out) console.log(`${path.basename(f)}: failed: ${out.error}`);
      else addInto(R, out.result);
    });
  process.stderr.write(`${((Date.now() - t0) / 1000).toFixed(0)} s\n`);
  const s = R.all, now = bytesNow(s);
  console.log(`files ${R.files} (${R.skipped} over ${maxMb} MB skipped); profile medium, target rendering, ours `
    + `alone`);
  console.log(`part meshes ${s.parts} (${R.noMesh} B-rep parts without one), triangles ${s.triangles}, vertices `
    + `${s.vertices} (${(s.vertices / s.triangles).toFixed(3)} a triangle), faces ${s.faces}`);
  console.log(`held: ${mb(now)}, ${per(now, s)} bytes a triangle (positions ${mb(12 * s.vertices)}, normals `
    + `${mb(12 * s.vertices)}, pick attribute ${mb(4 * s.vertices)}, indices ${mb(12 * s.triangles)}); line `
    + `positions beside them ${mb(12 * s.lineVertices)}`);
  console.log(`parts of at most ${SMALL} vertices: ${s.smallParts} of ${s.parts} (${pct(s.smallParts, s.parts)}), `
    + `with ${pct(s.smallTriangles, s.triangles)} of the triangles`);
  console.log('each alone, of the bytes held:');
  console.log(`  16-bit indices in those parts: ${mb(6 * s.smallTriangles)} (${pct(6 * s.smallTriangles, now)})`);
  console.log(`  16-bit indices in every part (chunks): ${mb(6 * s.triangles)} (${pct(6 * s.triangles, now)})`);
  console.log(`  octahedral normals, 2 bytes: ${mb(10 * s.vertices)} (${pct(10 * s.vertices, now)})`);
  console.log(`  16-bit pick attribute (parts under ${SMALL} faces): ${mb(2 * s.pickSmallVertices)} `
    + `(${pct(2 * s.pickSmallVertices, now)})`);
  console.log('  16-bit positions, by the share of the deflection the grid\'s worst error may take:');
  FRACTIONS.forEach((f, k) => console.log(`    ${label(f)}: ${s.admitted[k]} parts (${pct(s.admitted[k]!, s.parts)}), `
    + `${pct(s.admittedVertices[k]!, s.vertices)} of the vertices, ${mb(6 * s.admittedVertices[k]!)} `
    + `(${pct(6 * s.admittedVertices[k]!, now)}); triangles collapsed ${s.collapsed[k]} `
    + `(${pct(s.collapsed[k]!, s.admittedTriangles[k]!)} of theirs)`));
  console.log('all together, by that share: bytes, a triangle, of the bytes held; and with 16-bit indices in every '
    + 'part:');
  FRACTIONS.forEach((f, k) => console.log(`  ${label(f)}: ${mb(s.thin[k]!)}, ${per(s.thin[k]!, s)}, `
    + `${pct(s.thin[k]!, now)}; ${mb(s.thinChunked[k]!)}, ${per(s.thinChunked[k]!, s)}, `
    + `${pct(s.thinChunked[k]!, now)}`));
  console.log(`triangle order as meshed: ${(s.misses / s.triangles).toFixed(3)} cache misses a triangle (FIFO of `
    + `${CACHE}, each face alone); the least possible ${(s.vertices / s.triangles).toFixed(3)}`);
  const q = FRACTIONS.indexOf(1 / 4);
  console.log(`by file: triangles, vertices a triangle, bytes a triangle held, thin (share ${label(FRACTIONS[q]!)}), `
    + 'thin with chunks, triangles in small parts, vertices on the grid, misses a triangle');
  for (const { name, s: r } of R.rows.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    console.log(`  ${name}: ${r.triangles}, ${(r.vertices / r.triangles).toFixed(3)}, ${per(bytesNow(r), r)}, `
      + `${per(r.thin[q]!, r)}, ${per(r.thinChunked[q]!, r)}, ${pct(r.smallTriangles, r.triangles)}, `
      + `${pct(r.admittedVertices[q]!, r.vertices)}, ${(r.misses / r.triangles).toFixed(3)}`);
  }
}
