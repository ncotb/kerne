// Thin meshes (thin-mesh.ts): thinMesh against expectations worked out here (the grid computed by its definition,
// each face's triangles as grid points, normals from the surface's formula, classes by shared grid points), fatMesh
// and the accessors, and tessellateScene's options.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init } from '@ncotb/cad-geom';
import { checkSplitOf, fatMesh, firstUseOrder, floatNormals, floatPositions, type Mesh, octDecode, positionError,
  renumberIndices, reorderForCache, tessellateScene, thinMesh, vertexCount, wideIndices, type Scene,
  type TessellationParameters, type TessellationRequest, type TessellationResult,
  type Tessellator, hasCode, PoolError, poolThinner, thinJob,
  type ThinRequest, thinSourceMeshes } from '../src/index.ts';
import { tagged } from './models.ts';

await init();

/** The surface z = h(x, y), in millimetres, and its unit normal. */
const h = (x: number, y: number) => 3 * Math.sin(x / 25) * Math.cos(y / 30);
function normalAt(x: number, y: number): [number, number, number] {
  const hx = 3 / 25 * Math.cos(x / 25) * Math.cos(y / 30), hy = -3 / 30 * Math.sin(x / 25) * Math.sin(y / 30);
  const l = Math.hypot(hx, hy, 1);
  return [-hx / l, -hy / l, 1 / l];
}

const PARAMS: TessellationParameters = { primaryBackend: 'fake', primaryBackendVersion: '1', target: 'rendering',
  deflectionLimitMillimeters: 0.1, surfaceAngleLimitDegrees: 15, edgeAngleLimitDegrees: 7.5,
  minTriCornerLimitDegrees: 10, keepFailingFaces: false };

/**
 * Two faces of 8 x 8 quads on the surface, side by side along x = 80 (face 7's last column and face 9's first at the
 * same points, apart as vertices, one class each by topology), triangles shuffled; face 9 also has a triangle far
 * smaller than the grid's step. Every vertex its normal from the formula.
 */
function fixture(): Mesh {
  const pos: number[] = [], nrm: number[] = [], splitOf: number[] = [];
  const vertex = (x: number, y: number, of?: number) => {
    pos.push(x, y, h(x, y));
    nrm.push(...normalAt(x, y));
    splitOf.push(of ?? splitOf.length);
    return splitOf.length - 1;
  };
  const grid = (x0: number, shared?: number[][]) => {
    const id: number[][] = [];
    for (let i = 0; i <= 8; i++) {
      id.push([]);
      for (let j = 0; j <= 8; j++) id[i]!.push(i === 0 && shared ? vertex(x0, 10 * j, shared[8]![j]!)
        : vertex(x0 + 10 * i, 10 * j));
    }
    return id;
  };
  const a = grid(0), b = grid(80, a);
  const tris = (id: number[][]) => {
    const t: number[][] = [];
    for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
      t.push([id[i]![j]!, id[i + 1]![j]!, id[i + 1]![j + 1]!], [id[i]![j]!, id[i + 1]![j + 1]!, id[i]![j + 1]!]);
    }
    // Shuffled by a fixed permutation.
    return t.map((x, k) => [x, (k * 37) % t.length] as const).sort((p, q) => p[1] - q[1]).map((p) => p[0]);
  };
  const ta = tris(a), tb = tris(b);
  const tiny = [vertex(120, 45), vertex(120.0002, 45, undefined), vertex(120, 45.0002)];
  tb.splice(40, 0, tiny);
  const indices = Uint32Array.from([...ta.flat(), ...tb.flat()]);
  return { origin: [5, 6, 7], positions: Float32Array.from(pos), normals: Float32Array.from(nrm), indices,
    faces: [{ source: 7, start: 0, count: 3 * ta.length }, { source: 9, start: 3 * ta.length, count: 3 * tb.length }],
    splitOf: Uint32Array.from(splitOf), splitOfBy: 'topology', tessParams: PARAMS, provenance: 'tessellated' };
}

/** The grid by its definition: the smallest corner, and the largest extent over 65535. */
function expectedGrid(p: Float32Array): { min: number[]; step: number } {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i++) {
    min[i % 3] = Math.min(min[i % 3]!, p[i]!);
    max[i % 3] = Math.max(max[i % 3]!, p[i]!);
  }
  return { min, step: Math.max(max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!) / 65535 };
}

/** Each face's triangles as their corners' grid points (corners in order), sorted; those at fewer than 3 dropped. */
function gridTriangles(faces: Mesh['faces'], ix: ArrayLike<number>, key: (v: number) => string): string[][] {
  return faces.map((f) => {
    const out: string[] = [];
    for (let t = f.start; t < f.start + f.count; t += 3) {
      const k = [key(ix[t]!), key(ix[t + 1]!), key(ix[t + 2]!)];
      if (new Set(k).size === 3) out.push(k.join(' '));
    }
    return out.sort();
  });
}

test('thinMesh: positions on the part\'s grid, collapsed triangles dropped, faces kept, normals as oct16, indices '
  + '16 bits, renumbered in first use', () => {
  const mesh = fixture(), copy = structuredClone(mesh);
  const out = thinMesh(mesh, { quantizeWithin: 1 });
  assert.deepEqual(mesh, copy, 'the mesh given is left as it is');
  assert.equal(out.positions, undefined);
  assert.equal(out.normals, undefined);
  assert.ok(out.quantizedPositions instanceof Uint16Array);
  assert.ok(out.octNormals instanceof Int8Array);
  assert.ok(out.indices instanceof Uint16Array);
  const g = expectedGrid(mesh.positions!);
  assert.deepEqual(out.quantization, { min: g.min, step: g.step });
  assert.deepEqual(out.tessParams, { ...PARAMS, octNormals: true, positionStep: g.step });
  assert.deepEqual(out.origin, mesh.origin);
  // Faces: the same, in order, partitioning the indices; face 9 one triangle fewer.
  assert.deepEqual(out.faces.map((f) => [f.source, f.count]), [[7, 384], [9, 384]]);
  assert.deepEqual(out.faces.map((f) => f.start), [0, 384]);
  assert.equal(out.indices.length, 768);
  // The same triangles, as grid points.
  const q = out.quantizedPositions!, p = mesh.positions!;
  const inKey = (v: number) => [0, 1, 2].map((k) => Math.round((p[3 * v + k]! - g.min[k]!) / g.step)).join(',');
  const outKey = (v: number) => `${q[3 * v]},${q[3 * v + 1]},${q[3 * v + 2]}`;
  assert.deepEqual(gridTriangles(out.faces, out.indices, outKey), gridTriangles(mesh.faces, mesh.indices, inKey));
  // Vertices numbered in order of first use.
  let next = 0;
  for (const v of out.indices) if (v === next) next++; else assert.ok(v < next, `vertex ${v} before ${next}`);
  // Normals within oct16's bound of the formula's at each vertex.
  const n = octDecode(out.octNormals!);
  for (let v = 0; v < vertexCount(out); v++) {
    const x = g.min[0]! + q[3 * v]! * g.step, y = g.min[1]! + q[3 * v + 1]! * g.step;
    const e = normalAt(x, y);
    const c = n[3 * v]! * e[0] + n[3 * v + 1]! * e[1] + n[3 * v + 2]! * e[2];
    assert.ok(Math.acos(Math.min(1, c)) * 180 / Math.PI < 0.64, `vertex ${v}`);
  }
  // Classes: valid, and one exactly where vertices share a grid point (the shared column, the collapsed triangle).
  const fat = fatMesh(out);
  assert.deepEqual(checkSplitOf(fat), []);
  assert.equal(out.splitOfBy, 'topology');
  const firstAt = new Map<string, number>();
  for (let v = 0; v < vertexCount(out); v++) {
    const k = outKey(v);
    if (!firstAt.has(k)) firstAt.set(k, v);
    assert.equal(out.splitOf![v], firstAt.get(k), `vertex ${v}`);
  }
});

test('thinMesh: floats kept without quantizeWithin or where the grid is too coarse; normals kept with octNormals '
  + 'false; 32-bit indices past 65535 vertices', () => {
  const mesh = fixture();
  const plain = thinMesh(mesh, { octNormals: false });
  assert.ok(plain.positions instanceof Float32Array && plain.normals instanceof Float32Array);
  assert.equal(plain.quantizedPositions, undefined);
  assert.equal(plain.octNormals, undefined);
  assert.deepEqual(plain.tessParams, PARAMS);
  assert.ok(plain.indices instanceof Uint16Array);
  // Each vertex moved with its position and normal: the triangles the same by position.
  const key = (m: Mesh) => (v: number) => Array.from(m.positions!.subarray(3 * v, 3 * v + 3)).join(',')
    + ';' + Array.from(m.normals!.subarray(3 * v, 3 * v + 3)).join(',');
  assert.deepEqual(gridTriangles(plain.faces, plain.indices, key(plain)),
    gridTriangles(mesh.faces, mesh.indices, key(mesh)));
  assert.equal(plain.faces[1]!.count, 387, 'nothing collapses without a grid');
  // The order reorderForCache gives (its own test in thin.test.ts), renumbered in first use.
  const nv = mesh.positions!.length / 3, reordered = reorderForCache(wideIndices(mesh), mesh.faces, nv);
  assert.deepEqual(Array.from(plain.indices), Array.from(renumberIndices(reordered, firstUseOrder(reordered, nv))));
  // keepCollapsed: on the grid, the triangle it collapses kept, the face's count as given.
  const keep = thinMesh(mesh, { quantizeWithin: 1, keepCollapsed: true });
  assert.ok(keep.quantizedPositions);
  assert.equal(keep.faces[1]!.count, 387);
  assert.equal(thinMesh(mesh, { quantizeWithin: 1 }).faces[1]!.count, 384);
  // A grid whose error passes an eighth of 0.01 mm: floats.
  const coarse = thinMesh(mesh, { quantizeWithin: 0.01 });
  assert.ok(coarse.positions instanceof Float32Array);
  assert.equal(coarse.quantization, undefined);
  assert.equal(coarse.tessParams!.positionStep, undefined);
  // 65536 vertices: 32 bits.
  const big: Mesh = { origin: [0, 0, 0], positions: new Float32Array(3 * 65536).map((_, i) => i),
    indices: Uint32Array.of(0, 1, 65535), faces: [{ source: 1, start: 0, count: 3 }] };
  const wide = thinMesh(big);
  assert.ok(wide.indices instanceof Uint32Array);
  assert.deepEqual(Array.from(wide.indices), [0, 1, 2]);
  assert.ok(thinMesh({ ...big, positions: big.positions!.subarray(0, 3 * 65535),
    indices: Uint32Array.of(0, 1, 65534) }).indices instanceof Uint16Array);
});

test('fatMesh and the accessors: plain arrays, a plain mesh\'s own', () => {
  const mesh = fixture();
  assert.equal(fatMesh(mesh), mesh);
  assert.equal(floatPositions(mesh), mesh.positions);
  assert.equal(floatNormals(mesh), mesh.normals);
  assert.equal(wideIndices(mesh), mesh.indices);
  assert.equal(vertexCount(mesh), mesh.positions!.length / 3);
  const narrow = { ...mesh, indices: Uint16Array.from(mesh.indices) }, widened = fatMesh(narrow);
  assert.notEqual(widened, narrow);
  assert.ok(widened.indices instanceof Uint32Array);
  assert.equal(widened.positions, mesh.positions);
  const thin = thinMesh(mesh, { quantizeWithin: 1 });
  const fat = fatMesh(thin);
  assert.equal(fat.quantizedPositions, undefined);
  assert.equal(fat.quantization, undefined);
  assert.equal(fat.octNormals, undefined);
  assert.ok(fat.indices instanceof Uint32Array);
  assert.deepEqual(Array.from(fat.indices), Array.from(thin.indices));
  const q = thin.quantizedPositions!, s = thin.quantization!;
  assert.equal(fat.positions.length, q.length);
  for (let i = 0; i < q.length; i++) assert.equal(fat.positions[i], Math.fround(s.min[i % 3]! + q[i]! * s.step));
  assert.deepEqual(fat.normals, octDecode(thin.octNormals!));
  assert.deepEqual(floatPositions(thin), fat.positions);
  assert.deepEqual(floatNormals(thin), fat.normals);
  assert.deepEqual(wideIndices(thin), fat.indices);
  assert.equal(vertexCount(thin), q.length / 3);
  assert.equal(floatNormals({}), undefined);
  assert.throws(() => floatPositions({}), TypeError);
});

/** A scene of one B-rep part, and a backend giving one triangle with normals. */
function oneTriangle(): { scene: Scene; tess: Tessellator } {
  const scene: Scene = { unit: 'millimetre', components: [], roots: [], materials: [], layers: [], overrides: [],
    properties: {}, diagnostics: [], parts: [{ brep: { model: tagged(0) }, name: 'p', sources: [], properties: {},
      origin: [0, 0, 0] }] };
  const tess: Tessellator = {
    info: { name: 'fake', version: '1', license: 'x', formats: ['cad-brep'], supportsFaceIds: true,
      supportsEdges: false, supportsCurves: false },
    async init() {},
    dispose() {},
    async tessellate(req: TessellationRequest): Promise<TessellationResult> {
      // (0.3 is off the grid: its grid point lies above it.)
      return { origin: req.origin!, positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0.3),
        normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1), indices: Uint32Array.of(0, 1, 2), faces: [],
        splitOfBy: 'position', diagnostics: [] };
    },
  };
  return { scene, tess };
}

test('tessellateScene: every mesh reordered with narrow indices; octNormals and quantizePositions (rendering only) '
  + 'the lossy parts, both on by default', async () => {
  const run = async (opts: Partial<Parameters<typeof tessellateScene>[2]>) => {
    const { scene, tess } = oneTriangle();
    const r = await tessellateScene(scene, tess, { target: 'rendering', linearDeflection: 1, ...opts });
    return r.meshes.get(0)!;
  };
  const plain = await run({ octNormals: false, quantizePositions: false });
  assert.ok(plain.positions instanceof Float32Array && plain.normals instanceof Float32Array);
  assert.ok(plain.indices instanceof Uint16Array, 'thin with both off: indices narrowed');
  assert.equal(plain.tessParams!.octNormals, undefined);
  assert.equal(plain.tessParams!.positionStep, undefined);
  const oct = await run({ quantizePositions: false });
  assert.deepEqual(Array.from(octDecode(oct.octNormals!)), [0, 0, 1, 0, 0, 1, 0, 0, 1]);
  assert.equal(oct.normals, undefined);
  assert.ok(oct.positions instanceof Float32Array);
  assert.ok(oct.indices instanceof Uint16Array);
  assert.equal(oct.tessParams!.octNormals, true);
  const grid = await run({ octNormals: false });
  assert.equal(grid.tessParams!.positionStep, 1 / 65535);
  assert.ok(grid.quantizedPositions instanceof Uint16Array);
  assert.ok(grid.normals instanceof Float32Array, 'normals as they are without octNormals');
  // The box the grid's points span, which passes the floats' at z = 0.3.
  const step = 1 / 65535, top = Math.fround(Math.round(Math.fround(0.3) / step) * step);
  assert.ok(top > Math.fround(0.3));
  assert.deepEqual(grid.box, { min: [0, 0, 0], max: [1, 1, top] });
  assert.deepEqual(plain.box, { min: [0, 0, 0], max: [1, 1, Math.fround(0.3)] });
  // The defaults: both.
  const both = await run({});
  assert.ok(both.quantizedPositions instanceof Uint16Array && both.octNormals instanceof Int8Array);
  assert.equal(both.positions, undefined);
  assert.equal(both.normals, undefined);
  assert.equal(both.tessParams!.octNormals, true);
  assert.equal(both.tessParams!.positionStep, 1 / 65535);
  // A grid whose error passes an eighth of the deflection: floats.
  const fine = await run({ linearDeflection: 1e-6 });
  assert.ok(fine.positions instanceof Float32Array);
  assert.equal(fine.tessParams!.positionStep, undefined);
  for (const target of ['manufacturing', 'analysis'] as const) {
    const m = await run({ target });
    assert.ok(m.positions instanceof Float32Array, target);
    assert.equal(m.tessParams!.positionStep, undefined, target);
    assert.equal(m.tessParams!.octNormals, true, target);
    assert.ok(m.octNormals instanceof Int8Array, target);
  }
});

test('tessellateScene with a thinner: the mesh it gives the part\'s, the same as thinned here, asked with the plain '
  + 'mesh and thinMesh\'s options; one that rejects fails the part (tessellation.failed, its data\'s thinning and the '
  + 'pool\'s code), its slot left empty, the mesh not thinned on this thread', async () => {
  const opts = { target: 'rendering', linearDeflection: 1 } as const;
  const a = oneTriangle();
  const here = (await tessellateScene(a.scene, a.tess, opts)).meshes.get(0)!;
  const asked: ThinRequest[] = [];
  const b = oneTriangle();
  const there = (await tessellateScene(b.scene, b.tess, { ...opts, thinner: async (req) => {
    asked.push(req);
    return thinJob(structuredClone(req));
  } })).meshes.get(0)!;
  assert.deepEqual(there, here);
  assert.equal(b.scene.parts[0]!.meshForRendering, there);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.options.octNormals, true);
  assert.equal(typeof asked[0]!.options.quantizeWithin, 'number');
  assert.ok(asked[0]!.mesh.positions instanceof Float32Array && asked[0]!.mesh.normals instanceof Float32Array);
  assert.ok(asked[0]!.mesh.indices instanceof Uint32Array);
  // Manufacturing's: no grid asked; with both off, neither.
  const m = oneTriangle(), mAsked: ThinRequest[] = [];
  await tessellateScene(m.scene, m.tess, { ...opts, target: 'manufacturing', thinner: async (req) => {
    mAsked.push(req);
    return thinJob(req);
  } });
  assert.deepEqual(mAsked.map((x) => x.options), [{ octNormals: true }]);
  const off = oneTriangle(), offAsked: ThinRequest[] = [];
  await tessellateScene(off.scene, off.tess, { ...opts, octNormals: false, quantizePositions: false,
    thinner: async (req) => {
      offAsked.push(req);
      return thinJob(req);
    } });
  assert.deepEqual(offAsked.map((x) => x.options), [{ octNormals: false }]);
  // dropDegenerate: false keeps the triangles the grid collapses too.
  const deg = oneTriangle(), degAsked: ThinRequest[] = [];
  await tessellateScene(deg.scene, deg.tess, { ...opts, dropDegenerate: false, thinner: async (req) => {
    degAsked.push(req);
    return thinJob(req);
  } });
  assert.deepEqual(degAsked.map((x) => x.options.keepCollapsed), [true]);
  assert.equal(asked[0]!.options.keepCollapsed, undefined);
  const c = oneTriangle();
  c.scene.parts[0]!.meshForRendering = here;
  const failed = await tessellateScene(c.scene, c.tess, { ...opts, thinner: async () => {
    throw new PoolError('thinning timed out', 'cpuTimeout', { job: 'thinJob', timeoutMs: 5 });
  } });
  assert.equal(failed.meshes.get(0), undefined);
  assert.equal(c.scene.parts[0]!.meshForRendering, undefined);
  assert.deepEqual(failed.diagnostics.filter((d) => hasCode(d, 'tessellation.failed'))
    .map((d) => [d.severity, d.data.thinning, d.data.errorCode, d.data.timeoutMs]), [['error', true, 'cpuTimeout', 5]]);
  // A plain error (no pool's code): the part failed all the same.
  const e = oneTriangle();
  const threw = await tessellateScene(e.scene, e.tess, { ...opts, thinner: async () => { throw new Error('no'); } });
  assert.equal(threw.meshes.get(0), undefined);
  assert.deepEqual(threw.diagnostics.filter((d) => hasCode(d, 'tessellation.failed'))
    .map((d) => [d.data.thinning, d.data.errorCode]), [[true, undefined]]);
});

test('poolThinner: thinJob run under the pool\'s limits; its PoolErrors rethrown with code and fields kept, any '
  + 'other error as a jobFailed naming the job', async () => {
  const runs: unknown[] = [];
  const ok = poolThinner({ timeoutMs: 7, cpuTimeoutMs: 9, run: async <T>(job: unknown, input: unknown,
    o?: unknown) => {
    runs.push([job, o]);
    return thinJob(input as ThinRequest) as T;
  } }, 'm');
  const mesh = fixture();
  assert.deepEqual(await ok({ mesh, options: { octNormals: false } }), thinMesh(fixture(), { octNormals: false }));
  assert.deepEqual(runs, [[{ module: 'm', export: 'thinJob' }, { timeoutMs: 7, cpuTimeoutMs: 9 }]]);
  const late = poolThinner({ run: async () => {
    throw new PoolError('x', 'cpuTimeout', { job: 'thinJob', timeoutMs: 9 });
  } }, 'm');
  await assert.rejects(late({ mesh, options: {} }), (e: unknown) => e instanceof PoolError && e.code === 'cpuTimeout'
    && e.timeoutMs === 9 && e.job === 'thinJob');
  const odd = poolThinner({ run: async () => { throw new Error('odd'); } }, 'm');
  await assert.rejects(odd({ mesh, options: {} }), (e: unknown) => e instanceof PoolError && e.code === 'jobFailed'
    && e.job === 'thinJob');
});

test('positionError: half the step on each axis, 0 without a grid', () => {
  assert.equal(positionError({ positionStep: 2 }), Math.sqrt(3));
  assert.equal(positionError({ positionStep: 0.5 }), Math.sqrt(3) / 4);
  assert.equal(positionError({}), 0);
  assert.equal(positionError(undefined), 0);
});

/** The largest angle in degrees between corresponding unit normals of `a` and `b` (3 numbers a vertex). */
function worstAngle(a: Float32Array, b: Float32Array): number {
  let worst = 0;
  for (let i = 0; i < a.length; i += 3) {
    const d = (a[i]! * b[i]! + a[i + 1]! * b[i + 1]! + a[i + 2]! * b[i + 2]!)
      / Math.hypot(a[i]!, a[i + 1]!, a[i + 2]!) / Math.hypot(b[i]!, b[i + 1]!, b[i + 2]!);
    worst = Math.max(worst, Math.acos(Math.min(1, d)) * 180 / Math.PI);
  }
  return worst;
}

test('thinMesh with keepOrder: triangles, vertices, positions and classes as given; indices narrowed, normals as '
  + 'oct16', () => {
  const given = fixture(), plain = fixture();
  const m = thinMesh(given, { keepOrder: true });
  assert.ok(m.indices instanceof Uint16Array);
  assert.deepEqual([...m.indices], [...plain.indices]);
  assert.deepEqual(m.faces, plain.faces);
  assert.ok(Buffer.from(m.positions!.buffer).equals(Buffer.from(plain.positions!.buffer)));
  assert.deepEqual([...m.splitOf!], [...plain.splitOf!]);
  assert.equal(m.normals, undefined);
  // (oct16's worst error, precise rounding, is under a degree.)
  assert.ok(worstAngle(floatNormals(m)!, plain.normals!) < 1);
  assert.equal(m.tessParams?.octNormals, true);
  // The mesh given left as it was.
  assert.ok(given.indices instanceof Uint32Array && given.normals);
  // octNormals false: the normals' own floats.
  const f = thinMesh(fixture(), { keepOrder: true, octNormals: false });
  assert.ok(Buffer.from(f.normals!.buffer).equals(Buffer.from(plain.normals!.buffer)));
  assert.equal(f.octNormals, undefined);
});

test('thinSourceMeshes: every file mesh thin in its own order, one held twice thinned once; none without normals '
  + 'given them; 32-bit indices kept past 65535 vertices; octNormals false keeps floats', () => {
  const file = (n: number, normals: boolean): Mesh => {
    // n vertices on a line of triangles (each three consecutive vertices), its normals all +z.
    const t = Math.floor(n / 3);
    return { origin: [0, 0, 0], positions: Float32Array.from({ length: 3 * n }, (_, i) => i % 3 === 0 ? i : 0),
      ...(normals ? { normals: Float32Array.from({ length: 3 * n }, (_, i) => i % 3 === 2 ? 1 : 0) } : {}),
      indices: Uint32Array.from({ length: 3 * t }, (_, i) => (i * 7) % (3 * t)),
      faces: [{ source: 1, start: 0, count: 3 * t }], provenance: 'file' };
  };
  const shared = file(30, true), bare = file(30, false), big = file(65536, true);
  const parts = [{ meshesFromFile: [shared, bare] }, { meshesFromFile: [shared, big] }, {}];
  const scene = { parts } as unknown as Scene;
  thinSourceMeshes(scene);
  const [a, b] = [scene.parts[0]!.meshesFromFile!, scene.parts[1]!.meshesFromFile!];
  assert.equal(a[0], b[0]);
  assert.notEqual(a[0], shared);
  assert.ok(a[0]!.indices instanceof Uint16Array && a[0]!.octNormals && !a[0]!.normals);
  assert.deepEqual([...a[0]!.indices], [...shared.indices]);
  assert.ok(Buffer.from(a[0]!.positions!.buffer).equals(Buffer.from(shared.positions!.buffer)));
  assert.ok(worstAngle(floatNormals(a[0]!)!, shared.normals!) < 1);
  assert.equal(a[1]!.normals, undefined);
  assert.equal(a[1]!.octNormals, undefined);
  assert.ok(a[1]!.indices instanceof Uint16Array);
  assert.ok(b[1]!.indices instanceof Uint32Array && b[1]!.octNormals);
  assert.deepEqual([...b[1]!.indices], [...big.indices]);
  assert.equal(a[0]!.tessParams, undefined);
  assert.equal(scene.parts[2]!.meshesFromFile, undefined);
  const off = { parts: [{ meshesFromFile: [file(30, true)] }] } as unknown as Scene;
  thinSourceMeshes(off, { octNormals: false });
  const o = off.parts[0]!.meshesFromFile![0]!;
  assert.ok(o.indices instanceof Uint16Array && o.normals instanceof Float32Array && !o.octNormals);
});
