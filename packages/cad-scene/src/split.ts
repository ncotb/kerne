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
  /**
   * Vertex i is a split of `splitOf[i]`, its class's smallest index; absent with `splitOfBy`, every vertex its own.
   */
  splitOf?: Uint32Array;
  /** How the classes were made; absent (with `splitOf` absent too), the classes unknown. */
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

/**
 * Each corner's fan, and the vertices with more than one: over a triangle list of `vertexCount` vertices (a mesh's
 * merged indices, or a face's range of them), corners at one vertex are one fan where their triangles share an edge
 * at it, whatever its other uses (an edge used three times, or twice the same way, joins every triangle on it: those
 * are edge problems, not vertex ones). An edge whose ends are one vertex joins nothing; a triangle's own corners at
 * one vertex are one fan, and a triangle with all three there is no fan of it (`multiFan` doesn't count it). Fans are
 * numbered in the order of their first corners; `multiFan` ascending. Linear: a counting sort of the corners by
 * vertex, a stamp per vertex. `work` counts the elements of the arrays it made and the corners it walked, for tests
 * of growth (a call per face of a part must cost the part's size, not faces x vertices).
 */
export function fansOf(merged: Uint32Array, vertexCount: number):
  { fanOfCorner: Uint32Array; multiFan: Uint32Array; work: number } {
  const nc = merged.length - merged.length % 3;
  // (A few corners of many vertices, as a face's range: its vertices numbered densely in ascending order first, by a
  // sort of its corners, so nothing here is sized by the whole mesh's vertices.)
  if (vertexCount > 2 * nc + 64) {
    const order = new Uint32Array(nc);
    for (let k = 0; k < nc; k++) order[k] = k;
    order.sort((x, y) => merged[x]! - merged[y]!);
    const local = new Uint32Array(nc), ids = new Uint32Array(nc);
    let n = 0;
    for (let j = 0; j < nc; j++) {
      const k = order[j]!;
      if (j === 0 || merged[k] !== merged[order[j - 1]!]) ids[n++] = merged[k]!;
      local[k] = n - 1;
    }
    const r = fansOf(local, n);
    const multiFan = new Uint32Array(r.multiFan.length);
    for (let j = 0; j < multiFan.length; j++) multiFan[j] = ids[r.multiFan[j]!]!;
    // (The sort's comparisons counted as nc log nc.)
    return { fanOfCorner: r.fanOfCorner, multiFan,
      work: r.work + 3 * nc + Math.ceil(nc * Math.log2(nc + 1)) + multiFan.length };
  }
  // Union-find over corners, each root its component's smallest corner.
  const parent = new Uint32Array(nc);
  for (let k = 0; k < nc; k++) parent[k] = k;
  let work = nc;
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]!]!;
    return x;
  };
  const join = (a: number, b: number) => {
    const x = find(a), y = find(b);
    if (x < y) parent[y] = x; else if (y < x) parent[x] = y;
  };
  // The corners by vertex (a counting sort: from[v] to from[v + 1] in byVertex).
  const from = new Uint32Array(vertexCount + 1);
  work += vertexCount + 1;
  for (let k = 0; k < nc; k++) from[merged[k]! + 1]!++;
  for (let v = 1; v <= vertexCount; v++) from[v]! += from[v - 1]!;
  const at = from.slice(0, vertexCount), byVertex = new Uint32Array(nc);
  work += vertexCount + nc;
  for (let k = 0; k < nc; k++) byVertex[at[merged[k]!]!++] = k;
  // Per vertex, each edge's other end's first corner seen there (stamped with the vertex + 1: no clearing).
  const stamp = new Uint32Array(vertexCount), firstAt = new Uint32Array(vertexCount);
  work += 2 * vertexCount + nc;
  for (let v = 0; v < vertexCount; v++) {
    for (let j = from[v]!; j < from[v + 1]!; j++) {
      const k = byVertex[j]!, t = k - k % 3;
      for (let c = t; c < t + 3; c++) {
        if (c === k) continue;
        const w = merged[c]!;
        if (w === v) join(k, c);
        else if (stamp[w] === v + 1) join(k, firstAt[w]!);
        else stamp[w] = v + 1, firstAt[w] = k;
      }
    }
  }
  const fanOfCorner = new Uint32Array(nc), number = new Uint32Array(nc).fill(0xffffffff);
  work += 2 * nc;
  let fans = 0;
  for (let k = 0; k < nc; k++) {
    const r = find(k);
    if (number[r] === 0xffffffff) number[r] = fans++;
    fanOfCorner[k] = number[r]!;
  }
  // The vertices with two fans or more (a triangle with all three corners at one vertex not counted).
  const seen = new Uint32Array(fans), multi = new Uint32Array(vertexCount);
  work += fans + vertexCount + nc;
  let count = 0;
  for (let v = 0; v < vertexCount; v++) {
    let n = 0;
    for (let j = from[v]!; j < from[v + 1]!; j++) {
      const k = byVertex[j]!, t = k - k % 3;
      if (merged[t] === v && merged[t + 1] === v && merged[t + 2] === v) continue;
      const f = fanOfCorner[k]!;
      if (seen[f] !== v + 1) seen[f] = v + 1, n++;
    }
    if (n > 1) multi[count++] = v;
  }
  return { fanOfCorner, multiFan: multi.slice(0, count), work: work + count };
}

/**
 * The classes with each one whose vertices form more than one fan (fansOf's, on the merged indices) split into one
 * class per fan: a point where shells touch, or a shell is pinched, one class for each side. Fans that share a vertex
 * index stay one (no new vertex is made), and so do fans that share a face where `faceOf` gives each vertex's face (-1
 * for none): by topology, a class only fans of different faces meet in comes apart, one a face's own mesh meets
 * itself in stays a defect to report. A vertex of a split class no triangle uses becomes its own.
 */
export function splitPerFan(m: SplitClasses, indices: Uint32Array, faceOf?: Float64Array): SplitClasses {
  const s = m.splitOf;
  if (!s || !m.splitOfBy) return m;
  const n = s.length, merged = mergedIndices({ splitOf: s, indices });
  const { fanOfCorner, multiFan } = fansOf(merged, n);
  if (!multiFan.length) return m;
  const multi = new Uint8Array(n);
  for (let j = 0; j < multiFan.length; j++) multi[multiFan[j]!] = 1;
  let fans = 0;
  for (let k = 0; k < fanOfCorner.length; k++) fans = Math.max(fans, fanOfCorner[k]! + 1);
  const parent = new Uint32Array(fans);
  for (let f = 0; f < fans; f++) parent[f] = f;
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]!]!;
    return x;
  };
  const join = (a: number, b: number) => {
    const x = find(a), y = find(b);
    if (x < y) parent[y] = x; else if (y < x) parent[x] = y;
  };
  const NONE = 0xffffffff, fanOfVertex = new Uint32Array(n).fill(NONE);
  const byFace = new KeyIndex(2);
  let firstOfFace = new Uint32Array(16);
  for (let k = 0; k < fanOfCorner.length; k++) {
    if (!multi[merged[k]!]) continue;
    const v = indices[k]!, f = fanOfCorner[k]!;
    if (fanOfVertex[v] === NONE) fanOfVertex[v] = f; else join(f, fanOfVertex[v]!);
    const face = faceOf ? faceOf[v]! : -1;
    if (face < 0) continue;
    const key = byFace.size, id = byFace.add(merged[k]!, face);
    if (id === key) {
      if (id >= firstOfFace.length) {
        const g = new Uint32Array(2 * firstOfFace.length);
        g.set(firstOfFace), firstOfFace = g;
      }
      firstOfFace[id] = f;
    } else join(f, firstOfFace[id]!);
  }
  const least = new Uint32Array(fans).fill(NONE);
  for (let v = 0; v < n; v++) {
    if (fanOfVertex[v] === NONE) continue;
    const g = find(fanOfVertex[v]!);
    if (v < least[g]!) least[g] = v;
  }
  const out = s.slice();
  for (let v = 0; v < n; v++) {
    if (!multi[s[v]!]) continue;
    out[v] = fanOfVertex[v] === NONE ? v : least[find(fanOfVertex[v]!)]!;
  }
  return stored(out, m.splitOfBy);
}

/**
 * Classes by exact position (-0 and 0 one), split per fan (splitPerFan, every fan apart): each vertex a split of the
 * first vertex at its position whose triangles share an edge with its own there. Coincidence without a shared edge
 * so reads as shells touching, never as a vertex joining them.
 */
export function splitByPosition(positions: Float32Array, indices: Uint32Array): SplitClasses {
  const { remap, positions: distinct } = weld(positions);
  const n = remap.length, first = new Uint32Array(distinct.length / 3).fill(0xffffffff);
  const splitOf = new Uint32Array(n);
  for (let v = 0; v < n; v++) {
    const w = remap[v]!;
    if (first[w] === 0xffffffff) first[w] = v;
    splitOf[v] = first[w]!;
  }
  return splitPerFan(stored(splitOf, 'position'), indices);
}

/**
 * A mesh read from a file without a model (no topology to say which vertices are one point) given its classes by
 * welding exact positions, once (splitByPosition; `position`); one whose classes are known is left as it is. In place.
 * @throws TypeError where the mesh holds no float positions (a file's meshes always do).
 */
export function classesByPosition<T extends SplitClasses &
  { positions?: Float32Array; indices: Uint16Array | Uint32Array }>(m: T): T {
  if (m.splitOfBy) return m;
  if (!m.positions) throw new TypeError('a mesh without float positions');
  const c = splitByPosition(m.positions, m.indices instanceof Uint32Array ? m.indices : Uint32Array.from(m.indices));
  if (c.splitOf) m.splitOf = c.splitOf;
  m.splitOfBy = 'position';
  return m;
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
 * its merged indices where its classes are known, else on classes by position and fan; `by` says which.
 */
export function topologyProblems(m: SplitClasses & { positions: Float32Array; indices: Uint32Array }):
  { by: SplitOfBy; problems: ManifoldProblem[] } {
  if (m.splitOfBy) return { by: m.splitOfBy, problems: manifoldProblems(m.positions, mergedIndices(m)) };
  const c = splitByPosition(m.positions, m.indices);
  return { by: 'position', problems: manifoldProblems(m.positions, mergedIndices({ ...c, indices: m.indices })) };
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
 * The classes by topology after triangles with two corners at one position are dropped (`dropped`: each one's first
 * corner in `indices`): each such pair of corners made one class, since the dropped triangle was all that kept apart
 * the edges it joined to them (a model edge shorter than a float32 step, its ends one position in the output, its two
 * vertices still apart by topology). No fan comes apart: the corners joined are one face's, whose fans a class keeps
 * together (splitPerFan). Classes by position are left as they are: there two corners at one position are one class
 * already unless they're in fans that only touch, and joining those would join pieces the drop keeps apart.
 */
export function splitAfterCollapse(m: SplitClasses, positions: Float32Array, indices: Uint32Array,
  dropped: ArrayLike<number>): SplitClasses {
  if (m.splitOfBy !== 'topology') return m;
  const nv = positions.length / 3, parent = new Uint32Array(nv);
  for (let v = 0; v < nv; v++) parent[v] = m.splitOf ? m.splitOf[v]! : v;
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]!]!;
    return x;
  };
  // (-0 and 0 one position, as in a class.)
  const same = (a: number, b: number) => positions[3 * a] === positions[3 * b]
    && positions[3 * a + 1] === positions[3 * b + 1] && positions[3 * a + 2] === positions[3 * b + 2];
  let joined = false;
  for (let k = 0; k < dropped.length; k++) {
    const t = dropped[k]!;
    for (let i = 0; i < 3; i++) {
      const a = indices[t + i]!, b = indices[t + (i + 1) % 3]!;
      if (!same(a, b)) continue;
      const x = find(a), y = find(b);
      if (x === y) continue;
      if (x < y) parent[y] = x; else parent[x] = y;
      joined = true;
    }
  }
  if (!joined) return m;
  const out = new Uint32Array(nv);
  for (let v = 0; v < nv; v++) out[v] = find(v);
  return stored(out, 'topology');
}

/**
 * The classes of meshes laid end to end (each one's vertices after the ones before it; `positions` all of them):
 * known only where every one's are. Where all are by topology, each keeps its own (points shared across them are the
 * join's to pair), but meshes with one `source` are copies of one vertex array (glTF primitives sharing a POSITION
 * accessor): vertex i of each a split of the first's vertex i's representative. Else they're welded again by
 * position, since a weld's classes span the whole mesh.
 */
export function splitConcat(parts: readonly (SplitClasses & { vertices: number; source?: unknown })[],
  positions: Float32Array, indices: Uint32Array): SplitClasses {
  if (!parts.every((p) => p.splitOfBy)) return {};
  if (!parts.every((p) => p.splitOfBy === 'topology')) return splitByPosition(positions, indices);
  const by: SplitOfBy = 'topology';
  const firstOf = new Map<unknown, { base: number; vertices: number }>();
  const shares = (p: (typeof parts)[number]) => p.source !== undefined
    && firstOf.get(p.source)?.vertices === p.vertices;
  let base = 0, shared = false;
  for (const p of parts) {
    if (shares(p)) shared = true;
    else if (p.source !== undefined && !firstOf.has(p.source)) firstOf.set(p.source, { base, vertices: p.vertices });
    base += p.vertices;
  }
  if (!shared && !parts.some((p) => p.splitOf)) return { splitOfBy: by };
  const out = new Uint32Array(base);
  base = 0;
  for (const p of parts) {
    const first = p.source !== undefined ? firstOf.get(p.source) : undefined;
    if (first && first.base !== base && first.vertices === p.vertices) {
      for (let v = 0; v < p.vertices; v++) out[base + v] = out[first.base + v]!;
    } else if (p.splitOf) for (let v = 0; v < p.vertices; v++) out[base + v] = base + p.splitOf[v]!;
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
 * Each vertex's face (its id; -1 for none, or no face uses it): a vertex several faces use takes the last's, as a
 * backend's vertices are its face's own.
 */
export function vertexFaces(r: { positions: Float32Array; indices: Uint32Array;
  faces: readonly { entityId: number | null; start: number; count: number }[] }): Float64Array {
  const faceOf = new Float64Array(r.positions.length / 3).fill(-1);
  for (const f of r.faces) if (f.entityId !== null) {
    for (let k = f.start; k < f.start + f.count; k++) faceOf[r.indices[k]!] = f.entityId;
  }
  return faceOf;
}

/**
 * The classes after a repair touched the vertices `touched`: moved them, added them, or joined an edge at their
 * position (the first `n` vertices numbered as before, every vertex of a class moved with it). By topology: each
 * touched vertex made one with the vertices at its exact position in its face or one sharing a model edge with it
 * (`neighbours`, faceNeighbours'), as the repair made them one along that edge; two shells touching elsewhere stay
 * apart. By position: made again by position.
 */
export function splitAfterTouch(m: SplitClasses, n: number,
  r: { positions: Float32Array; indices: Uint32Array; faces: readonly { entityId: number | null; start: number;
    count: number }[] }, touched: ArrayLike<number>,
  neighbours: (a: number | null, b: number | null) => boolean): SplitClasses {
  if (m.splitOfBy !== 'topology') return splitByPosition(r.positions, r.indices);
  const nv = r.positions.length / 3;
  const parent = new Uint32Array(nv);
  for (let v = 0; v < nv; v++) parent[v] = v < n && m.splitOf ? m.splitOf[v]! : v;
  const faceOf = vertexFaces(r);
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
  // (A face sharing a model edge with another can meet it again at a point no edge joins there: split again per fan.)
  return splitPerFan(stored(out, 'topology'), r.indices, faceOf);
}
