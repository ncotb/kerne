// Thin meshes: a Mesh's positions on a 16-bit grid, its normals as oct16, its triangles reordered for the vertex
// cache and its vertices renumbered in order of first use, its indices 16 bits where they fit (the encoders in
// thin.ts); and the accessors that give any mesh's arrays as plain ones, for the consumers that need them. A decoded
// copy is the caller's to drop: hold it only while the part is written or judged.

import type { Mesh, TessellationParameters } from './scene.ts';
import { type SplitClasses, splitAfterCollapse, splitAfterRenumber, withSplit } from './split.ts';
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
}

/**
 * A mesh made thin: positions quantized where `options.quantizeWithin` admits the grid (the triangles it collapses
 * dropped, the classes by topology joined across them), normals as oct16 unless `options.octNormals` is false, each
 * face's triangles reordered for the vertex cache, vertices renumbered in order of first use (normals and classes
 * with them), indices narrowed where they fit. Its tessParams, where it has them, say what was done. Arrays already
 * thin are kept as they are; the mesh given is left as it is.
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
      const kept = dropCollapsed(indices, faces, quantized);
      if (kept.dropped.length) {
        classes = splitAfterCollapse(classes, dequantizePositions(quantized, grid), indices, kept.dropped);
        faces = faces.map((f, k) => ({ ...f, start: kept.faces[k]!.start, count: kept.faces[k]!.count }));
        indices = kept.indices;
      }
      positions = undefined;
    }
  }
  const order = firstUseOrder(indices = reorderForCache(indices, faces, nv), nv);
  indices = renumberIndices(indices, order);
  let normals = mesh.normals, oct = mesh.octNormals;
  if (normals && (options.octNormals ?? true)) {
    oct = octEncode(normals);
    normals = undefined;
  }
  const { positions: _p, quantizedPositions: _q, quantization: _g, normals: _n, octNormals: _o, ...rest } = mesh;
  const out: Mesh = { ...rest, faces, indices: narrowIndices(indices, nv) };
  if (positions) out.positions = permuteVertices(positions, order, 3);
  if (quantized) out.quantizedPositions = permuteVertices(quantized, order, 3);
  if (quantization) out.quantization = quantization;
  if (normals) out.normals = permuteVertices(normals, order, 3);
  if (oct) out.octNormals = permuteVertices(oct, order, 2);
  if (mesh.tessParams) {
    out.tessParams = { ...mesh.tessParams, ...(oct ? { octNormals: true } : {}),
      ...(quantization ? { positionStep: quantization.step } : {}) };
  }
  return withSplit(out, splitAfterRenumber(classes, new Int32Array(order), nv));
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
