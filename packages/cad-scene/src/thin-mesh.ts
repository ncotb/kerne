// Thin meshes: a Mesh's positions on a 16-bit grid, its normals as oct16, its triangles reordered for the vertex
// cache and its vertices renumbered in order of first use, its indices 16 bits where they fit (the encoders in
// thin.ts); and the accessors that give any mesh's arrays as plain ones, for the consumers that need them. A decoded
// copy is the caller's to drop: hold it only while the part is written or judged.

import { PoolError } from './errors.ts';
import type { Mesh, Scene, TessellationParameters } from './scene.ts';
import { type SplitClasses, splitAfterCollapse, splitAfterRenumber, withSplit } from './split.ts';
import type { WorkMeter } from './tessellator.ts';
import { dequantizePositions, dropCollapsed, firstUseOrder, gridAdmits, gridError, narrowIndices, octDecode, octEncode,
  permuteVertices, positionGrid, quantizePositions, renumberIndices, reorderForCache } from './thin.ts';

/** A mesh with plain arrays: float positions, 32-bit indices (fatMesh's). */
export type PlainMesh = Mesh & { positions: Float32Array; indices: Uint32Array };

/**
 * The farthest a tessellated mesh's positions can lie from where they were made: its grid's error (gridError, half
 * `params.positionStep` on each axis), 0 for float positions or no params. Its faceTriageRecords were measured before
 * the grid: what reports a mesh's distance from its faces from them adds this.
 */
export function positionError(params: Pick<TessellationParameters, 'positionStep'> | undefined): number {
  return params?.positionStep ? gridError({ step: params.positionStep }) : 0;
}

/** A mesh's positions as floats (3 numbers a vertex, minus its origin): its own array where it holds them so. */
export function floatPositions(mesh: Pick<Mesh, 'positions' | 'quantizedPositions' | 'quantization'>): Float32Array {
  if (mesh.positions) return mesh.positions;
  if (mesh.quantizedPositions && mesh.quantization) {
    return dequantizePositions(mesh.quantizedPositions, mesh.quantization);
  }
  throw new TypeError('a mesh without positions');
}

/** A mesh's normals as floats (3 numbers a vertex): its own array where it holds them so; absent: it has none. */
export function floatNormals(mesh: Pick<Mesh, 'normals' | 'octNormals'>): Float32Array | undefined {
  return mesh.normals ?? (mesh.octNormals && octDecode(mesh.octNormals));
}

/** A mesh's indices as 32 bits: its own array where it holds them so. */
export function wideIndices(mesh: Pick<Mesh, 'indices'>): Uint32Array {
  return mesh.indices instanceof Uint32Array ? mesh.indices : new Uint32Array(mesh.indices);
}

/** A mesh's vertex count, however its positions are held. */
export function vertexCount(mesh: Pick<Mesh, 'positions' | 'quantizedPositions'>): number {
  return (mesh.positions ?? mesh.quantizedPositions)!.length / 3;
}

/** What thinMesh does beyond reordering, renumbering and narrowing, which it always does. */
export interface ThinOptions {
  /** Normals as oct16 (Mesh.octNormals). Default true. */
  octNormals?: boolean;
  /**
   * The part's absolute linear deflection in millimetres, to quantize positions where the grid's error is within
   * GRID_FRACTION of it (gridAdmits); absent: positions kept as floats.
   */
  quantizeWithin?: number;
  /** Keep the triangles the grid collapses rather than dropping them (tessellateScene's `dropDegenerate: false`). */
  keepCollapsed?: boolean;
  /**
   * Keep the triangles and vertices in the order given, neither reordered for the vertex cache nor renumbered (a
   * file's mesh, whose order round-trips: thinSourceMeshes).
   */
  keepOrder?: boolean;
}

/**
 * A mesh made thin: positions quantized where `options.quantizeWithin` admits the grid (the triangles it collapses
 * dropped unless `options.keepCollapsed`, the classes by topology joined across them), normals as oct16 unless
 * `options.octNormals` is false, each face's triangles reordered for the vertex cache, vertices renumbered in order
 * of first use (normals and classes with them) unless `options.keepOrder`, indices narrowed where they fit. Its
 * tessParams, where it has them,
 * say what was done. Arrays already thin are kept as they are; the mesh given is left as it is.
 */
export function thinMesh(mesh: Mesh, options: ThinOptions = {}): Mesh {
  const nv = vertexCount(mesh);
  let indices = wideIndices(mesh), faces = mesh.faces;
  let classes: SplitClasses = { splitOf: mesh.splitOf, splitOfBy: mesh.splitOfBy };
  let positions = mesh.positions, quantized = mesh.quantizedPositions, quantization = mesh.quantization;
  if (positions && options.quantizeWithin !== undefined) {
    const grid = positionGrid(positions);
    if (gridAdmits(grid, options.quantizeWithin)) {
      quantized = quantizePositions(positions, grid);
      quantization = grid;
      const kept = options.keepCollapsed ? undefined : dropCollapsed(indices, faces, quantized);
      if (kept?.dropped.length) {
        classes = splitAfterCollapse(classes, dequantizePositions(quantized, grid), indices, kept.dropped);
        faces = faces.map((f, k) => ({ ...f, start: kept.faces[k]!.start, count: kept.faces[k]!.count }));
        indices = kept.indices;
      }
      positions = undefined;
    }
  }
  const order = options.keepOrder ? undefined : firstUseOrder(indices = reorderForCache(indices, faces, nv), nv);
  if (order) indices = renumberIndices(indices, order);
  const permute = <T extends Float32Array | Uint16Array | Int8Array>(a: T, n: number): T =>
    order ? permuteVertices(a, order, n) : a;
  let normals = mesh.normals, oct = mesh.octNormals;
  if (normals && (options.octNormals ?? true)) {
    oct = octEncode(normals);
    normals = undefined;
  }
  const { positions: _p, quantizedPositions: _q, quantization: _g, normals: _n, octNormals: _o, ...rest } = mesh;
  const out: Mesh = { ...rest, faces, indices: narrowIndices(indices, nv) };
  if (positions) out.positions = permute(positions, 3);
  if (quantized) out.quantizedPositions = permute(quantized, 3);
  if (quantization) out.quantization = quantization;
  if (normals) out.normals = permute(normals, 3);
  if (oct) out.octNormals = permute(oct, 2);
  if (mesh.tessParams) {
    out.tessParams = { ...mesh.tessParams, ...(oct ? { octNormals: true } : {}),
      ...(quantization ? { positionStep: quantization.step } : {}) };
  }
  return order ? withSplit(out, splitAfterRenumber(classes, new Int32Array(order), nv)) : withSplit(out, classes);
}

/** What thinSourceMeshes does to a file's meshes. */
export interface SourceThinOptions {
  /** Normals as oct16 (Mesh.octNormals). Default true. */
  octNormals?: boolean;
}

/**
 * Makes every part's file meshes (meshesFromFile) thin as read: indices 16 bits where they fit and normals as oct16
 * unless `options.octNormals` is false, their triangles, vertices and positions in the file's order (thinMesh's
 * `keepOrder`), so they round-trip but for the normals' encoding. The importers' last step, after
 * dropSourceDegenerate, on their own thread, as the parse and that repair are. A mesh held twice is made thin once,
 * and stays one object; a mesh without normals keeps none.
 */
export function thinSourceMeshes(scene: Scene, options: SourceThinOptions = {}): void {
  const done = new Map<Mesh, Mesh>();
  const opts: ThinOptions = { keepOrder: true, octNormals: options.octNormals ?? true };
  for (const part of scene.parts) {
    const files = part.meshesFromFile;
    if (!files) continue;
    for (let k = 0; k < files.length; k++) {
      let mesh = done.get(files[k]!);
      if (!mesh) done.set(files[k]!, (mesh = thinMesh(files[k]!, opts)));
      files[k] = mesh;
    }
  }
}

/**
 * A mesh with plain arrays: float positions and normals, 32-bit indices (the grid's and oct16's loss and the
 * reordering stay; tessParams still say what was done). A mesh already plain is returned as it is.
 */
export function fatMesh(mesh: Mesh): PlainMesh {
  if (mesh.positions && !mesh.octNormals && mesh.indices instanceof Uint32Array) return mesh as PlainMesh;
  const { quantizedPositions: _q, quantization: _g, octNormals: _o, ...rest } = mesh;
  const out: PlainMesh = { ...rest, positions: floatPositions(mesh), indices: wideIndices(mesh) };
  const normals = floatNormals(mesh);
  if (normals) out.normals = normals;
  return out;
}

/** A thinning request: a part's mesh as tessellateScene made it, and what thinMesh is to do with it. */
export interface ThinRequest {
  /** The mesh, plain (thinJob makes it thin). */
  mesh: Mesh;
  /** thinMesh's options. */
  options: ThinOptions;
}

/** Makes a mesh thin somewhere (thinJob's work, the same output); rejects where it fails or times out there. */
export type Thinner = (req: ThinRequest, meter?: WorkMeter) => Promise<Mesh>;

/** thinMesh as a pool's job (kerne-workers' `run`). */
export function thinJob(req: ThinRequest): Mesh {
  return thinMesh(req.mesh, req.options);
}

/** What poolThinner needs of a pool: kerne-workers' KernePool, its `run` and its limits. */
export interface ThinRunner {
  /** Runs `job`'s export on `input` in a worker under the given limits, resolving to its output. */
  run<T>(job: { module: string; export: string }, input: unknown,
    opts?: { meter?: WorkMeter; timeoutMs?: number; cpuTimeoutMs?: number }): Promise<T>;
  /** Its requests' limit on wall time (ms, 0 none), which a thinning runs under too. */
  readonly timeoutMs?: number;
  /** Its requests' limit on CPU time (ms, 0 none), which a thinning runs under too. */
  readonly cpuTimeoutMs?: number;
}

/**
 * A Thinner running thinJob in `pool`'s workers under the pool's limits; `module` the specifier the workers import
 * cad-scene by (as poolTidier's). Its errors are the pool's PoolErrors, code and fields kept, their messages naming
 * the thinning; tessellateScene fails the part on one, never thinning it on the calling thread instead.
 */
export function poolThinner(pool: ThinRunner, module: string): Thinner {
  const job = { module, export: 'thinJob' };
  return (req, meter) => pool.run<Mesh>(job, req, { ...(meter ? { meter } : {}),
    ...(pool.timeoutMs ? { timeoutMs: pool.timeoutMs } : {}), ...(pool.cpuTimeoutMs ? { cpuTimeoutMs:
    pool.cpuTimeoutMs } : {}) }).catch((e: unknown) => {
    if (!(e instanceof PoolError)) {
      throw new PoolError(`thinning failed: ${e instanceof Error ? e.message : e}`, 'jobFailed', { job: job.export });
    }
    throw new PoolError(e.code === 'timeout' || e.code === 'cpuTimeout' ? `thinning timed out after ${e.timeoutMs} ms`
      + `${e.code === 'cpuTimeout' ? ' of CPU time' : ''}` : `thinning failed: ${e.message}`, e.code, e);
  });
}
