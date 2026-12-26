// The encoders thin meshes are made with, as pure functions over typed arrays: normals in 2 bytes (octahedral, oct16
// encoded precisely: Cigolle et al., "A Survey of Efficient Representations for Independent Unit Vectors", JCGT 2014),
// positions on one 16-bit grid per part, triangles reordered for the GPU's vertex cache within each face's range
// (Forsyth's "Linear-Speed Vertex Cache Optimisation"), vertices renumbered in order of first use, and indices narrowed
// to 16 bits where every vertex fits. Each is linear in the mesh (the reorder bounds the triangles it scores a step).

import type { Vec3 } from './scene.ts';

/** An oct16 component's largest value (snorm8: components are -127 to 127, -128 never made). */
const OCT_MAX = 127;

/** The square point (x, y) of a vector's octahedral map, each on [-1, 1]; the vector nonzero and finite. */
function toOct(x: number, y: number, z: number): [number, number] {
  const l1 = Math.abs(x) + Math.abs(y) + Math.abs(z);
  const px = x / l1, py = y / l1;
  if (z > 0) return [px, py];
  // The lower hemisphere's folds reflected over the diagonals.
  return [(1 - Math.abs(py)) * (px >= 0 ? 1 : -1), (1 - Math.abs(px)) * (py >= 0 ? 1 : -1)];
}

/** The unit vector of square point (ex, ey), into `out` at `at`. */
function fromOct(ex: number, ey: number, out: Float64Array | Float32Array, at: number): void {
  let x = ex, y = ey;
  const z = 1 - Math.abs(ex) - Math.abs(ey);
  if (z < 0) {
    x = (1 - Math.abs(ey)) * (ex >= 0 ? 1 : -1);
    y = (1 - Math.abs(ex)) * (ey >= 0 ? 1 : -1);
  }
  const l = Math.hypot(x, y, z);
  out[at] = x / l;
  out[at + 1] = y / l;
  out[at + 2] = z / l;
}

/** An oct16 component as the number it stands for (snorm8). */
function octComponent(c: number): number {
  return Math.max(c / OCT_MAX, -1);
}

/**
 * Normals (3 numbers a vertex) as oct16 (2 a vertex), each the best of the four roundings of its square point
 * (floor or ceiling per component, the one whose decoded vector is nearest the normal: the paper's precise variant).
 * A normal needn't be unit length; a zero one comes back as +z.
 */
export function octEncode(normals: Float32Array): Int8Array {
  const n = normals.length / 3, out = new Int8Array(2 * n), v = new Float64Array(3);
  for (let i = 0; i < n; i++) {
    const x = normals[3 * i]!, y = normals[3 * i + 1]!, z = normals[3 * i + 2]!;
    const l1 = Math.abs(x) + Math.abs(y) + Math.abs(z);
    // A zero or non-finite normal has no direction to compare candidates with: (0, 0), which decodes to +z.
    if (!(l1 > 0) || !Number.isFinite(l1)) continue;
    const [sx, sy] = toOct(x, y, z);
    const fx = Math.floor(sx * OCT_MAX), fy = Math.floor(sy * OCT_MAX);
    let bx = fx, by = fy, best = -Infinity;
    for (let dx = 0; dx <= 1; dx++) {
      for (let dy = 0; dy <= 1; dy++) {
        const cx = fx + dx, cy = fy + dy;
        if (cx > OCT_MAX || cy > OCT_MAX) continue;
        fromOct(octComponent(cx), octComponent(cy), v, 0);
        const cosine = v[0]! * x + v[1]! * y + v[2]! * z;
        if (cosine > best) { best = cosine; bx = cx; by = cy; }
      }
    }
    out[2 * i] = bx;
    out[2 * i + 1] = by;
  }
  return out;
}

/** Oct16 normals (2 numbers a vertex) as unit vectors (3 a vertex). */
export function octDecode(oct: Int8Array): Float32Array {
  const n = oct.length / 2, out = new Float32Array(3 * n), v = new Float64Array(3);
  for (let i = 0; i < n; i++) {
    fromOct(octComponent(oct[2 * i]!), octComponent(oct[2 * i + 1]!), v, 0);
    out[3 * i] = v[0]!;
    out[3 * i + 1] = v[1]!;
    out[3 * i + 2] = v[2]!;
  }
  return out;
}

/** The largest grid number: positions take 16 bits. */
const GRID_MAX = 65535;

/**
 * A part's position grid: a position (relative to the mesh's origin) is `min + q * step` for its grid numbers q, one
 * step for all three axes (so a scale by it keeps normals).
 */
export interface Quantization {
  /** The smallest coordinate on each axis, relative to the mesh's origin. */
  min: Vec3;
  /** The spacing of the grid on every axis: the largest extent over 65535; 0 where every position is one point. */
  step: number;
}

/** The grid over positions (3 numbers a vertex): their smallest corner, and the largest extent over 65535. */
export function positionGrid(positions: Float32Array): Quantization {
  if (positions.length === 0) return { min: [0, 0, 0], step: 0 };
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const x = positions[i + k]!;
      if (x < lo[k]!) lo[k] = x;
      if (x > hi[k]!) hi[k] = x;
    }
  }
  const extent = Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!);
  return { min: [lo[0]!, lo[1]!, lo[2]!], step: extent / GRID_MAX };
}

/** The farthest a position can lie from its grid point: half a step on each axis. */
export function gridError(grid: Pick<Quantization, 'step'>): number {
  return Math.sqrt(3) / 2 * grid.step;
}

/** The share of a part's absolute linear deflection its grid's error may reach for it to be quantized. */
export const GRID_FRACTION = 1 / 8;

/** Whether the grid's error is within GRID_FRACTION of `linear`, the part's absolute linear deflection. */
export function gridAdmits(grid: Quantization, linear: number): boolean {
  return gridError(grid) <= GRID_FRACTION * linear;
}

/** Positions (3 numbers a vertex) as their nearest grid numbers. */
export function quantizePositions(positions: Float32Array, grid: Quantization): Uint16Array {
  const out = new Uint16Array(positions.length);
  if (grid.step === 0) return out;
  for (let i = 0; i < positions.length; i++) {
    const q = Math.round((positions[i]! - grid.min[i % 3]!) / grid.step);
    out[i] = q < 0 ? 0 : q > GRID_MAX ? GRID_MAX : q;
  }
  return out;
}

/** Grid numbers (3 a vertex) as positions relative to the mesh's origin. */
export function dequantizePositions(quantized: Uint16Array, grid: Quantization): Float32Array {
  const out = new Float32Array(quantized.length);
  for (let i = 0; i < quantized.length; i++) out[i] = grid.min[i % 3]! + quantized[i]! * grid.step;
  return out;
}

/**
 * The triangles whose corners don't all lie at distinct grid points dropped, each face's range shrunk to the
 * triangles it keeps (a face that keeps none stays, empty), so the ranges still partition the indices; `dropped` the
 * dropped triangles, each by its first corner's place in `indices`.
 */
export function dropCollapsed(indices: Uint32Array, faces: readonly { start: number; count: number }[],
  quantized: Uint16Array): { indices: Uint32Array; faces: { start: number; count: number }[]; dropped: Uint32Array } {
  const out = new Uint32Array(indices.length), dropped = new Uint32Array(indices.length / 3);
  let gone = 0;
  const same = (a: number, b: number) => quantized[3 * a] === quantized[3 * b]
    && quantized[3 * a + 1] === quantized[3 * b + 1] && quantized[3 * a + 2] === quantized[3 * b + 2];
  let at = 0;
  const ranges = faces.map((f) => {
    const start = at;
    for (let i = f.start; i < f.start + f.count; i += 3) {
      const a = indices[i]!, b = indices[i + 1]!, c = indices[i + 2]!;
      if (same(a, b) || same(b, c) || same(c, a)) { dropped[gone++] = i; continue; }
      out[at++] = a;
      out[at++] = b;
      out[at++] = c;
    }
    return { start, count: at - start };
  });
  return { indices: out.slice(0, at), faces: ranges, dropped: dropped.slice(0, gone) };
}

/** The vertex cache the reorder scores for. */
const CACHE = 32;
/** Forsyth's weights: the last triangle's corners, the decay down the cache, the boost for few triangles left. */
const LAST_TRIANGLE = 0.75, DECAY = 1.5, VALENCE_SCALE = 2, VALENCE_POWER = 0.5;
/**
 * The most of a cached vertex's remaining triangles scored for the next pick: keeps a step's work bounded where a
 * vertex has thousands (a pole's fan), whose valence boost is negligible anyway.
 */
const MAX_SCAN = 64;

/** Forsyth's score of a vertex at `position` in the cache (-1: not in it) with `left` triangles left to draw. */
function vertexScore(position: number, left: number): number {
  if (left === 0) return -1;
  let s = 0;
  if (position >= 0) s = position < 3 ? LAST_TRIANGLE : Math.pow(1 - (position - 3) / (CACHE - 3), DECAY);
  return s + VALENCE_SCALE * Math.pow(left, -VALENCE_POWER);
}

/**
 * The triangles reordered for a vertex cache within each face's range, so the ranges stay valid: Forsyth's greedy
 * order, each triangle's corners kept in their order (so its winding). `vertices` is the mesh's vertex count.
 * Deterministic.
 */
export function reorderForCache(indices: Uint32Array, faces: readonly { start: number; count: number }[],
  vertices: number): Uint32Array {
  const out = indices.slice();
  const local = new Int32Array(vertices).fill(-1);
  for (const f of faces) reorderFace(indices, f.start, f.count / 3, local, out);
  return out;
}

/** One face's `n` triangles from `start` reordered into `out`; `local` all -1, as it's left. */
function reorderFace(indices: Uint32Array, start: number, n: number, local: Int32Array, out: Uint32Array): void {
  if (n < 2) return;
  // The face's vertices numbered from 0, and each corner by that number.
  const corner = new Int32Array(3 * n), globals: number[] = [];
  for (let i = 0; i < 3 * n; i++) {
    const g = indices[start + i]!;
    if (local[g] === -1) { local[g] = globals.length; globals.push(g); }
    corner[i] = local[g]!;
  }
  for (const g of globals) local[g] = -1;
  const m = globals.length;
  // Each vertex's remaining triangles, a run of `tris` from `first`, `left` long; `slot` is each corner's place in
  // its vertex's run, so a drawn triangle comes out by a swap with the run's last.
  const left = new Int32Array(m), first = new Int32Array(m + 1);
  for (let i = 0; i < 3 * n; i++) left[corner[i]!]!++;
  for (let v = 0; v < m; v++) first[v + 1] = first[v]! + left[v]!;
  const tris = new Int32Array(3 * n), slot = new Int32Array(3 * n), fill = first.slice(0, m);
  for (let i = 0; i < 3 * n; i++) {
    const v = corner[i]!;
    slot[i] = fill[v]!;
    tris[fill[v]!++] = i;
  }
  const position = new Int32Array(m).fill(-1), score = new Float64Array(m);
  for (let v = 0; v < m; v++) score[v] = vertexScore(-1, left[v]!);
  const drawn = new Uint8Array(n);
  let cache = new Int32Array(CACHE + 3), next = new Int32Array(CACHE + 3), cached = 0;
  const triScore = (t: number) => score[corner[3 * t]!]! + score[corner[3 * t + 1]!]! + score[corner[3 * t + 2]!]!;
  let best = 0, bestScore = -Infinity;
  for (let t = 0; t < n; t++) {
    const s = triScore(t);
    if (s > bestScore) { bestScore = s; best = t; }
  }
  let cursor = 0;
  for (let k = 0; k < n; k++) {
    if (best < 0) {
      while (drawn[cursor]) cursor++;
      best = cursor;
    }
    const t = best;
    drawn[t] = 1;
    for (let j = 0; j < 3; j++) out[start + 3 * k + j] = indices[start + 3 * t + j]!;
    for (let j = 0; j < 3; j++) {
      const c = 3 * t + j, v = corner[c]!, last = first[v]! + --left[v]!;
      const moved = tris[last]!;
      tris[slot[c]!] = moved;
      slot[moved] = slot[c]!;
      tris[last] = c;
      slot[c] = last;
    }
    // The drawn triangle's corners to the cache's front, the rest after them; those past its size fall out.
    let size = 0;
    for (let j = 0; j < 3; j++) {
      const v = corner[3 * t + j]!;
      let seen = false;
      for (let i = 0; i < size; i++) if (next[i] === v) seen = true;
      if (!seen) next[size++] = v;
    }
    for (let i = 0; i < cached; i++) {
      const v = cache[i]!;
      if (v !== corner[3 * t] && v !== corner[3 * t + 1] && v !== corner[3 * t + 2]) next[size++] = v;
    }
    for (let i = 0; i < size; i++) {
      const v = next[i]!;
      position[v] = i < CACHE ? i : -1;
      score[v] = vertexScore(position[v]!, left[v]!);
    }
    [cache, next] = [next, cache];
    cached = Math.min(size, CACHE);
    best = -1;
    bestScore = -Infinity;
    for (let i = 0; i < cached; i++) {
      const v = cache[i]!, end = first[v]! + Math.min(left[v]!, MAX_SCAN);
      for (let r = first[v]!; r < end; r++) {
        const u = (tris[r]! / 3) | 0, s = triScore(u);
        if (s > bestScore) { bestScore = s; best = u; }
      }
    }
  }
}

/** Vertex numbers in order of first use by `indices`, then the unused ones in their order: old -> new. */
export function firstUseOrder(indices: Uint32Array, vertices: number): Uint32Array {
  const order = new Uint32Array(vertices).fill(0xffffffff);
  let next = 0;
  for (let i = 0; i < indices.length; i++) if (order[indices[i]!] === 0xffffffff) order[indices[i]!] = next++;
  for (let v = 0; v < vertices; v++) if (order[v] === 0xffffffff) order[v] = next++;
  return order;
}

/** Indices renumbered by `order` (old -> new). */
export function renumberIndices(indices: Uint32Array, order: Uint32Array): Uint32Array {
  const out = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i++) out[i] = order[indices[i]!]!;
  return out;
}

/** A per-vertex array of `stride` numbers a vertex, its vertices moved to their places by `order` (old -> new). */
export function permuteVertices<A extends Float32Array | Uint16Array | Int8Array | Uint32Array>(array: A,
  order: Uint32Array, stride: number): A {
  const out = new (array.constructor as new (n: number) => A)(array.length);
  for (let v = 0; v < order.length; v++) {
    for (let k = 0; k < stride; k++) out[order[v]! * stride + k] = array[v * stride + k]!;
  }
  return out;
}

/**
 * Indices as 16 bits where the mesh has at most 65535 vertices (65535 itself is kept back: it's WebGL's primitive
 * restart value), else as they are.
 */
export function narrowIndices(indices: Uint32Array, vertices: number): Uint16Array | Uint32Array {
  return vertices <= 65535 ? new Uint16Array(indices) : indices;
}
