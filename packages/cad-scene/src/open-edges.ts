// The model edges a part's mesh is open along, from a backend's result and the part's B-rep model alone: whatever the
// backend says. Backends that mesh faces together and never join them (OCCT) don't know when their faces'
// meshes miss each other along an edge; this tells, and the same error message is given by every backend (SMLib's
// wrapper counts its own while joining).

import { type BrepData, openBrep } from '@ncotb/cad-brep';
import { weld } from './mesh.ts';
import type { TessellationResult } from './tessellator.ts';
import { coded, hasCode, messageOf } from './codes.ts';
import type { Diagnostic } from './scene.ts';

/** The error's message for a result open along `n` model edges (every backend's wording: codes.ts's). */
export function openEdgesMessage(n: number): string {
  return messageOf('mesh.openEdges', { count: n });
}

/** The error for a result open along the model edges `edges` (ids), or along `edges` of them where only counted. */
export function openEdgesError(edges: readonly number[] | number): Diagnostic {
  return coded('error', 'mesh.openEdges', typeof edges === 'number' ? { count: edges }
    : { count: edges.length, edges: [...edges] });
}

/** The open edges the open-edge errors (mesh.openEdges) count, summed over `diagnostics` (0 if none). */
export function openEdgesCount(diagnostics: readonly Diagnostic[]): number {
  let n = 0;
  for (const d of diagnostics) if (d.severity === 'error' && hasCode(d, 'mesh.openEdges')) n += d.data.count;
  return n;
}

/** Each edge id's faces, by id, as the model's loops use them (faces and edges without an id left out). */
export function edgeUsers(d: BrepData): Map<number, number[]> {
  const users = new Map<number, number[]>();
  const f = d.face, l = d.loop, c = d.coedge;
  for (let row = 0; row < f.surface.length; row++) {
    const face = f.id[row]!;
    if (!face) continue;
    for (let k = f.firstLoop[row]!, end = k + f.loopCount[row]!; k < end; k++) {
      // (LOOP_KIND edge: 1; vertex and poly loops have no edges.)
      if (l.kind[k] !== 1) continue;
      for (let j = l.first[k]!, last = j + l.count[k]!; j < last; j++) {
        const id = d.edge.id[c.edge[j]!]!;
        if (!id) continue;
        const us = users.get(id);
        if (!us) users.set(id, [face]);
        else if (!us.includes(face)) us.push(face);
      }
    }
  }
  return users;
}

/**
 * The model edges (ids) along which the result's mesh is open: among those two or more faces use whose faces all
 * have triangles, the ones whose polyline has a segment that only one triangle has, and those a gap off the polyline
 * runs from: a mesh edge only one triangle has, not along any polyline (its ends not both points of one), with an end
 * on the polyline of an edge the triangle's face uses (the join moved the faces' copies of a point apart, each off the
 * polyline). Vertices are one where their positions are the same numbers (as output: single precision, minus the
 * origin), so the faces' meshes must share their points exactly. Mesh edges are placed on model edges by the result's
 * edge polylines: such an edge without one can't be judged (`unjudged`). A segment from a point to itself is no gap,
 * nor a polyline segment no triangle has (a polyline finer than the faces' meshes, or every face's mesh leaving it
 * together). A result without edges judges none.
 */
export function openEdges(d: BrepData, r: Pick<TessellationResult, 'positions' | 'indices' | 'faces' | 'edges' |
  'edgePositions'>): { open: number[]; unjudged: number[] } {
  if (!r.edges || !r.edgePositions || !r.indices.length) return { open: [], unjudged: [] };
  const users = edgeUsers(d);
  const meshed = new Set<number>();
  for (const f of r.faces) if (f.count > 0 && f.entityId !== null) meshed.add(f.entityId);
  const judged = (id: number | null) => {
    const us = id === null ? undefined : users.get(id);
    return !!us && us.length >= 2 && us.every((f) => meshed.has(f));
  };
  // Mesh vertices then edge points, welded together.
  const nv = r.positions.length / 3, ne = r.edgePositions.length / 3;
  const all = new Float32Array(3 * (nv + ne));
  all.set(r.positions);
  all.set(r.edgePositions, 3 * nv);
  const { remap, positions } = weld(all);
  const n = positions.length / 3;
  const key = (a: number, b: number) => (a < b ? a * n + b : b * n + a);
  // Only mesh edges with both ends on a judged edge's polyline can be on one: counted, the rest not.
  const onEdge = new Uint8Array(n);
  const drawn = new Set<number>();
  for (const e of r.edges) {
    if (!judged(e.entityId)) continue;
    drawn.add(e.entityId!);
    for (let k = e.start; k < e.start + e.count; k++) onEdge[remap[nv + k]!] = 1;
  }
  // Each such edge's uses, sorted (a Map holds at most 2^24 entries; the keys are exact in a double below 2^53, so
  // for fewer than 9.4e7 positions).
  const ix = r.indices;
  let m = 0;
  for (let t = 0; t + 2 < ix.length; t += 3) for (let j = 0; j < 3; j++) {
    const a = remap[ix[t + j]!]!, b = remap[ix[t + (j + 1) % 3]!]!;
    if (a !== b && onEdge[a] && onEdge[b]) m++;
  }
  const keys = new Float64Array(m);
  m = 0;
  for (let t = 0; t + 2 < ix.length; t += 3) for (let j = 0; j < 3; j++) {
    const a = remap[ix[t + j]!]!, b = remap[ix[t + (j + 1) % 3]!]!;
    if (a !== b && onEdge[a] && onEdge[b]) keys[m++] = key(a, b);
  }
  keys.sort();
  // (How many uses a key has: the first index past it less the first at it.)
  const from = (k: number) => {
    let lo = 0, hi = m;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (keys[mid]! < k) lo = mid + 1; else hi = mid; }
    return lo;
  };
  const uses = (k: number) => from(k + 1) - from(k);
  const open = new Set<number>();
  for (const e of r.edges) {
    if (!drawn.has(e.entityId!) || open.has(e.entityId!)) continue;
    for (let k = e.start; k + 1 < e.start + e.count; k++) {
      const a = remap[nv + k]!, b = remap[nv + k + 1]!;
      if (a !== b && uses(key(a, b)) === 1) { open.add(e.entityId!); break; }
    }
  }
  gapsOffPolylines(r, remap, positions, nv, n, judged, users, open);
  const unjudged = [...users.keys()].filter((id) => judged(id) && !drawn.has(id));
  return { open: [...open], unjudged };
}

/**
 * A gap runs beside a polyline leaving its end where their directions there are within 15 degrees (its cosine): the
 * join moves a point a fraction of the deflection off a segment, a small angle; a mesh's boundary along an edge
 * without a polyline (unjudged) leaves a corner at a larger one.
 */
const BESIDE = Math.cos(Math.PI / 12);

/**
 * openEdges' gaps off the polylines, added to `open`: each mesh edge only one triangle has whose ends aren't both
 * points of one polyline, beside (BESIDE) the polyline of a judged edge its triangle's face uses at an end. Sorted
 * keys and binary searches, no hash.
 */
function gapsOffPolylines(r: Pick<TessellationResult, 'indices' | 'faces' | 'edges'>, remap: ArrayLike<number>,
  positions: ArrayLike<number>, nv: number, n: number, judged: (id: number | null) => boolean,
  users: ReadonlyMap<number, number[]>, open: Set<number>): void {
  const ix = r.indices, edges = r.edges!;
  // Every mesh edge's key, sorted, to count its uses.
  const key = (a: number, b: number) => (a < b ? a * n + b : b * n + a);
  let m = 0;
  for (let t = 0; t + 2 < ix.length; t += 3) for (let j = 0; j < 3; j++) {
    if (remap[ix[t + j]!] !== remap[ix[t + (j + 1) % 3]!]) m++;
  }
  const keys = new Float64Array(m);
  m = 0;
  for (let t = 0; t + 2 < ix.length; t += 3) for (let j = 0; j < 3; j++) {
    const a = remap[ix[t + j]!]!, b = remap[ix[t + (j + 1) % 3]!]!;
    if (a !== b) keys[m++] = key(a, b);
  }
  keys.sort();
  const from = (k: number) => {
    let lo = 0, hi = m;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (keys[mid]! < k) lo = mid + 1; else hi = mid; }
    return lo;
  };
  // Each polyline point (its index among the polylines' points), sorted by its welded point: a point's uses.
  let np = 0;
  for (const e of edges) np += e.count;
  const owner = new Int32Array(np), order = new Uint32Array(np);
  edges.forEach((e, i) => owner.fill(i, e.start, e.start + e.count));
  for (let k = 0; k < np; k++) order[k] = k;
  const pointOf = (k: number) => remap[nv + k]!;
  order.sort((x, y) => pointOf(x) - pointOf(y) || x - y);
  const usesAt = (v: number): number[] => {
    let lo = 0, hi = np;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (pointOf(order[mid]!) < v) lo = mid + 1; else hi = mid; }
    const out: number[] = [];
    for (; lo < np && pointOf(order[lo]!) === v; lo++) out.push(order[lo]!);
    return out;
  };
  // The cosine of the angle at `a` between the way to `c` and the way to `b` (points' welded indices).
  const cosAt = (a: number, b: number, c: number) => {
    let dot = 0, lb = 0, lc = 0;
    for (let j = 0; j < 3; j++) {
      const u = positions[3 * b + j]! - positions[3 * a + j]!, w = positions[3 * c + j]! - positions[3 * a + j]!;
      dot += u * w, lb += u * u, lc += w * w;
    }
    return lb > 0 && lc > 0 ? dot / Math.sqrt(lb * lc) : -1;
  };
  for (const f of r.faces) {
    if (f.entityId === null) continue;
    for (let t = f.start; t + 2 < f.start + f.count; t += 3) for (let j = 0; j < 3; j++) {
      const a = remap[ix[t + j]!]!, b = remap[ix[t + (j + 1) % 3]!]!;
      if (a === b) continue;
      const k = key(a, b);
      if (from(k + 1) - from(k) !== 1) continue;
      const ua = usesAt(a), ub = usesAt(b);
      if (ua.some((x) => ub.some((y) => owner[x] === owner[y]))) continue;
      // From each end on a polyline, the polyline leaving it most nearly toward the other end, within BESIDE: the
      // one the gap runs beside; its edge open where it's judged and this face uses it.
      for (const [at, to, us] of [[a, b, ua], [b, a, ub]] as const) {
        let best = -1, bestCos = BESIDE;
        for (const k of us) {
          const i = owner[k]!, e = edges[i]!;
          for (const q of [k - 1, k + 1]) {
            if (q < e.start || q >= e.start + e.count) continue;
            const c = cosAt(at, pointOf(q), to);
            if (c > bestCos) bestCos = c, best = i;
          }
        }
        const id = best >= 0 ? edges[best]!.entityId : null;
        if (id !== null && judged(id) && users.get(id)!.includes(f.entityId)) open.add(id);
      }
    }
  }
}

/** The error diagnostic for a result's open edges (openEdges), or none; the model or its buffer's bytes. */
export function openEdgesDiagnostic(model: BrepData | Uint8Array, r: Parameters<typeof openEdges>[1]):
  Diagnostic | undefined {
  const { open } = openEdges(model instanceof Uint8Array ? openBrep(model) : model, r);
  return open.length ? openEdgesError(open) : undefined;
}
