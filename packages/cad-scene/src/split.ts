// Which vertices of a mesh are one point: `splitOf` (vertex i is a split of splitOf[i], its class's smallest index)
// and `splitOfBy` (how the classes were made). splitOfBy with splitOf: computed, some vertex a split of another;
// splitOfBy alone: computed, every vertex its own (the array isn't kept); neither: unknown (a Mesh only: every
// TessellationResult has splitOfBy). Every vertex of a class has the same position (float32 bits, -0 and 0 one).
// Everything here is linear in the vertices and corners, with typed arrays only.

import type { BrepData } from '@ncotb/cad-brep';
import { KeyIndex } from './coincident.ts';
import { manifoldProblems, weld } from './mesh.ts';
import { edgeUsers } from './open-edges.ts';
import type { ManifoldProblem } from './export-codes.ts';

/** How a mesh's classes were made: from the model's topology, or by welding exact positions. */
export type SplitOfBy = 'topology' | 'position';

/** A mesh's classes as its fields hold them. */
export interface SplitClasses {
  splitOf?: Uint32Array;
  splitOfBy?: SplitOfBy;
}

/** What keeps `splitOf` from being valid for its mesh: each problem's first vertex, and how many vertices have it. */
export type SplitOfProblem = { kind: 'length'; length: number; vertices: number }
  | { kind: 'outOfRange' | 'notIdempotent' | 'notSmallest' | 'positionDiffers'; vertex: number; count: number };

/** The classes as stored: the array only where some vertex is a split of another. */
function stored(splitOf: Uint32Array, by: SplitOfBy): SplitClasses {
  for (let v = 0; v < splitOf.length; v++) if (splitOf[v] !== v) return { splitOf, splitOfBy: by };
  return { splitOfBy: by };
}

/** Classes by exact position (-0 and 0 one): each vertex a split of the first vertex at its position. */
export function splitByPosition(positions: Float32Array): SplitClasses {
  const { remap, positions: distinct } = weld(positions);
  const n = remap.length, first = new Uint32Array(distinct.length / 3).fill(0xffffffff);
  const splitOf = new Uint32Array(n);
  for (let v = 0; v < n; v++) {
    const w = remap[v]!;
    if (first[w] === 0xffffffff) first[w] = v;
    splitOf[v] = first[w]!;
  }
  return stored(splitOf, 'position');
}

/** Each vertex's representative: `splitOf[v]`, or v itself where the classes are the identity or unknown. */
export function representative(m: SplitClasses, v: number): number {
  return m.splitOf ? m.splitOf[v]! : v;
}

/** Each corner's representative: the mesh's topology with its splits merged (the indices themselves if none). */
export function mergedIndices(m: SplitClasses & { indices: Uint32Array }): Uint32Array {
  const s = m.splitOf;
  if (!s) return m.indices;
  const out = new Uint32Array(m.indices.length);
  for (let k = 0; k < out.length; k++) out[k] = s[m.indices[k]!]!;
  return out;
}

/** The vertices that are splits of another, each with its representative: pairs (vertex, representative). */
export function mergePairs(m: SplitClasses): Uint32Array {
  const s = m.splitOf;
  if (!s) return new Uint32Array(0);
  let n = 0;
  for (let v = 0; v < s.length; v++) if (s[v] !== v) n++;
  const out = new Uint32Array(2 * n);
  for (let v = 0, k = 0; v < s.length; v++) if (s[v] !== v) out[k++] = v, out[k++] = s[v]!;
  return out;
}

/**
 * What keeps the mesh from being a closed, oriented manifold of positive volume (manifoldProblems' kinds), judged on
 * its merged indices where its classes are known, else on a weld by position; `by` says which.
 */
export function topologyProblems(m: SplitClasses & { positions: Float32Array; indices: Uint32Array }):
  { by: SplitOfBy; problems: ManifoldProblem[] } {
  if (m.splitOfBy) return { by: m.splitOfBy, problems: manifoldProblems(m.positions, mergedIndices(m)) };
  const { remap, positions } = weld(m.positions);
  const ix = new Uint32Array(m.indices.length);
  for (let k = 0; k < ix.length; k++) ix[k] = remap[m.indices[k]!]!;
  return { by: 'position', problems: manifoldProblems(positions, ix) };
}

/** What keeps `splitOf` from being valid for `positions` (none if it is, or is absent). */
export function checkSplitOf(m: SplitClasses & { positions: Float32Array }): SplitOfProblem[] {
  const s = m.splitOf, n = m.positions.length / 3;
  if (!s) return [];
  if (s.length !== n) return [{ kind: 'length', length: s.length, vertices: n }];
  const found = new Map<'outOfRange' | 'notIdempotent' | 'notSmallest' | 'positionDiffers',
    { vertex: number; count: number }>();
  const note = (kind: 'outOfRange' | 'notIdempotent' | 'notSmallest' | 'positionDiffers', v: number) => {
    const f = found.get(kind);
    if (f) f.count++; else found.set(kind, { vertex: v, count: 1 });
  };
  const p = m.positions;
  // (-0 and 0 one: compared as numbers, NaN never equal.)
  const same = (a: number, b: number) => p[3 * a] === p[3 * b] && p[3 * a + 1] === p[3 * b + 1]
    && p[3 * a + 2] === p[3 * b + 2];
  for (let v = 0; v < n; v++) {
    const r = s[v]!;
    if (r >= n) { note('outOfRange', v); continue; }
    if (s[r] !== r) note('notIdempotent', v);
    else if (r > v) note('notSmallest', v);
    if (r !== v && !same(v, r)) note('positionDiffers', v);
  }
  return [...found].map(([kind, f]) => ({ kind, ...f }));
}

/**
 * The classes after vertices are copied: vertex `n + k` a copy of vertex `copies[k]` (so a split of its class),
 * the first n kept as they are.
 */
export function splitAfterCopies(m: SplitClasses, n: number, copies: ArrayLike<number>): SplitClasses {
  if (!m.splitOfBy) return {};
  if (!copies.length) return m.splitOf ? { splitOf: m.splitOf, splitOfBy: m.splitOfBy } : { splitOfBy: m.splitOfBy };
  const out = new Uint32Array(n + copies.length);
  if (m.splitOf) out.set(m.splitOf); else for (let v = 0; v < n; v++) out[v] = v;
  for (let k = 0; k < copies.length; k++) out[n + k] = out[copies[k]!]!;
  return { splitOf: out, splitOfBy: m.splitOfBy };
}

/**
 * The classes after renumbering: `renum[v]` each old vertex's new index (-1 where dropped), `count` the new vertices.
 * Each class's representative becomes its smallest kept member.
 */
export function splitAfterRenumber(m: SplitClasses, renum: Int32Array, count: number): SplitClasses {
  if (!m.splitOfBy) return {};
  const s = m.splitOf;
  if (!s) return { splitOfBy: m.splitOfBy };
  const least = new Uint32Array(s.length).fill(0xffffffff);
  for (let v = 0; v < s.length; v++) {
    const w = renum[v]!;
    if (w >= 0 && w < least[s[v]!]!) least[s[v]!] = w;
  }
  const out = new Uint32Array(count);
  for (let v = 0; v < s.length; v++) if (renum[v]! >= 0) out[renum[v]!] = least[s[v]!]!;
  return stored(out, m.splitOfBy);
}

/**
 * The classes of meshes laid end to end (each one's vertices after the ones before it; `positions` all of them):
 * known only where every one's are. Where all are by topology, each keeps its own (points shared across them are the
 * join's to pair); else they're welded again by position, since a weld's classes span the whole mesh.
 */
export function splitConcat(parts: readonly (SplitClasses & { vertices: number })[], positions: Float32Array):
  SplitClasses {
  if (!parts.every((p) => p.splitOfBy)) return {};
  if (!parts.every((p) => p.splitOfBy === 'topology')) return splitByPosition(positions);
  const by: SplitOfBy = 'topology';
  if (!parts.some((p) => p.splitOf)) return { splitOfBy: by };
  const out = new Uint32Array(parts.reduce((n, p) => n + p.vertices, 0));
  let base = 0;
  for (const p of parts) {
    if (p.splitOf) for (let v = 0; v < p.vertices; v++) out[base + v] = base + p.splitOf[v]!;
    else for (let v = 0; v < p.vertices; v++) out[base + v] = base + v;
    base += p.vertices;
  }
  return { splitOf: out, splitOfBy: by };
}

/** A result's or mesh's fields with its classes replaced (both fields set or removed as the classes say). */
export function withSplit<T extends SplitClasses>(m: T, c: SplitClasses): T {
  const { splitOf: _s, splitOfBy: _b, ...rest } = m;
  const out = { ...rest, ...(c.splitOf ? { splitOf: c.splitOf } : {}),
    ...(c.splitOfBy ? { splitOfBy: c.splitOfBy } : {}) };
  return out as T;
}

/**
 * Whether two faces (by id) are one, or share a model edge: the faces whose points a repair may make one along an
 * edge. Faces without an id neighbour none.
 */
export function faceNeighbours(d: BrepData): (a: number | null, b: number | null) => boolean {
  const pairs = new KeyIndex(2);
  for (const faces of edgeUsers(d).values()) for (const a of faces) for (const b of faces) {
    if (a < b) pairs.add(a, b);
  }
  return (a, b) => a !== null && b !== null && (a === b || pairs.get(Math.min(a, b), Math.max(a, b)) >= 0);
}

/**
 * The classes after a repair moved or added the vertices `touched` (the first `n` vertices numbered as before, every
 * vertex of a class moved with it). By topology: each touched vertex made one with the vertices at its exact position
 * in its face or one sharing a model edge with it (`neighbours`, faceNeighbours'), as the repair made them one along
 * that edge; two shells touching elsewhere stay apart. By position: made again by position.
 */
export function splitAfterTouch(m: SplitClasses, n: number,
  r: { positions: Float32Array; indices: Uint32Array; faces: readonly { entityId: number | null; start: number;
    count: number }[] }, touched: ArrayLike<number>,
  neighbours: (a: number | null, b: number | null) => boolean): SplitClasses {
  if (m.splitOfBy !== 'topology') return splitByPosition(r.positions);
  const nv = r.positions.length / 3;
  const parent = new Uint32Array(nv);
  for (let v = 0; v < nv; v++) parent[v] = v < n && m.splitOf ? m.splitOf[v]! : v;
  // (Each vertex's face, -1 for none; a vertex several faces use takes the last's: a backend's vertices are its
  // face's own.)
  const faceOf = new Float64Array(nv).fill(-1);
  for (const f of r.faces) if (f.entityId !== null) {
    for (let k = f.start; k < f.start + f.count; k++) faceOf[r.indices[k]!] = f.entityId;
  }
  // The vertices at each position, by the weld's numbering (a counting sort: from[p] to from[p + 1] in list).
  const { remap, positions: distinct } = weld(r.positions);
  const from = new Uint32Array(distinct.length / 3 + 1), list = new Uint32Array(nv);
  for (let v = 0; v < nv; v++) from[remap[v]! + 1]!++;
  for (let p = 1; p < from.length; p++) from[p]! += from[p - 1]!;
  const at = from.slice(0, -1);
  for (let v = 0; v < nv; v++) list[at[remap[v]!]!++] = v;
  // (Roots are their classes' smallest vertices: the smaller root kept.)
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]!]!;
    return x;
  };
  const face = (v: number) => (faceOf[v]! < 0 ? null : faceOf[v]!);
  for (let k = 0; k < touched.length; k++) {
    const t = touched[k]!, p = remap[t]!;
    for (let j = from[p]!; j < from[p + 1]!; j++) {
      const c = list[j]!;
      if (c === t || !neighbours(face(t), face(c))) continue;
      const a = find(t), b = find(c);
      if (a < b) parent[b] = a; else if (b < a) parent[a] = b;
    }
  }
  const out = new Uint32Array(nv);
  for (let v = 0; v < nv; v++) out[v] = find(v);
  return stored(out, 'topology');
}
