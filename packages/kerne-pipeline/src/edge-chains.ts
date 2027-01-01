// Edges found on a mesh (edges.ts's segments) joined into polylines, as Mesh.edges holds a source's: segments meeting
// at a grid point (the detection's own) chained through every point two of them share, a polyline ending where one,
// three or more meet, a closed loop where all its points are shared by two. Sharp edges and boundaries chain apart
// (kinds `shared` and `free`), neither named by the source (source null). Linear: the points are numbered by a
// KeyIndex on the grid, each point's segments listed once, each segment walked once.

import { type EdgeKind, KeyIndex, type Mesh, pointKey } from '@ncotb/cad-scene';
import type { EdgeSegments } from './edges.ts';

/** Polylines for a mesh: Mesh.edgePositions and Mesh.edges; `work`, the steps taken, for a test of its growth. */
export interface EdgeChains {
  /** The polylines' points, concatenated, 3 numbers a point, in the segments' coordinates. */
  edgePositions: Float32Array;
  /** Each polyline: where its points are, its kind, and for a sharp one its largest dihedral (radians). */
  edges: NonNullable<Mesh['edges']>;
  /** Segments and points visited. */
  work: number;
}

/**
 * The segments chained into polylines, their points on a grid of `scale` steps a unit (findEdges' `scale`) one where
 * they round to the same grid point. The sharp segments first, then the boundaries; within each, chains start at the
 * points not shared by exactly two segments, in the order the points were first met, then the loops left, from their
 * first segment. A polyline's points are its segments' own (the first segment's start, then each segment's end).
 */
export function chainEdges(segments: EdgeSegments, scale: number): EdgeChains {
  const n = Math.floor(segments.positions.length / 6);
  const out = new Float32Array(3 * (2 * n));
  const edges: EdgeChains['edges'] = [];
  const count = { work: 0, points: 0 };
  chainRange(segments, 0, segments.sharp, scale, 'shared', out, edges, count);
  chainRange(segments, segments.sharp, n, scale, 'free', out, edges, count);
  return { edgePositions: out.slice(0, 3 * count.points), edges, work: count.work };
}

function chainRange(s: EdgeSegments, from: number, to: number, scale: number, kind: EdgeKind, out: Float32Array,
  edges: EdgeChains['edges'], count: { work: number; points: number }): void {
  const n = to - from;
  if (n <= 0) return;
  const p = s.positions;
  // Each segment end's grid point, numbered in the order met.
  const grid = new KeyIndex(6), end = new Int32Array(2 * n);
  for (let i = 0; i < 2 * n; i++) {
    const o = 3 * (2 * from + i);
    end[i] = pointKey(grid, [Math.round(p[o]! * scale), Math.round(p[o + 1]! * scale), Math.round(p[o + 2]! * scale)]);
    count.work++;
  }
  // Each point's segment ends, by counting sort (CSR): degree, offsets, then the ends.
  const v = grid.size, start = new Int32Array(v + 1);
  for (let i = 0; i < 2 * n; i++) start[end[i]! + 1]!++;
  for (let k = 0; k < v; k++) start[k + 1]! += start[k]!;
  const at = new Int32Array(2 * n), fill = start.slice(0, v);
  for (let i = 0; i < 2 * n; i++) at[fill[end[i]!]!++] = i;
  const used = new Uint8Array(n), cursor = start.slice(0, v);
  const degree = (k: number) => start[k + 1]! - start[k]!;
  // The next unused segment end at a point (its cursor passes the used ones once).
  const nextAt = (k: number) => {
    while (cursor[k]! < start[k + 1]!) {
      const e = at[cursor[k]!]!;
      count.work++;
      if (!used[e >> 1]) return e;
      cursor[k]!++;
    }
    return -1;
  };
  const put = (endIndex: number) => {
    const o = 3 * (2 * from + endIndex), q = 3 * count.points++;
    out[q] = p[o]!; out[q + 1] = p[o + 1]!; out[q + 2] = p[o + 2]!;
  };
  // A polyline from the segment end `e` on, through every point two segments share.
  const walk = (e: number) => {
    const first = count.points;
    let angle = -1;
    put(e);
    for (;;) {
      const seg = e >> 1, other = e ^ 1;
      used[seg] = 1;
      count.work++;
      if (kind === 'shared') angle = Math.max(angle, Math.acos(Math.min(1, Math.max(-1, s.cosines[from + seg]!))));
      put(other);
      const k = end[other]!;
      if (degree(k) !== 2) break;
      const e2 = nextAt(k);
      if (e2 < 0) break;
      e = e2;
    }
    edges.push({ source: null, start: first, count: count.points - first, kind,
      ...(kind === 'shared' ? { dihedral: angle } : {}) });
  };
  for (let k = 0; k < v; k++) {
    if (degree(k) === 2) continue;
    for (let e = nextAt(k); e >= 0; e = nextAt(k)) walk(e);
  }
  // Loops: every point on them shared by two.
  for (let seg = 0; seg < n; seg++) if (!used[seg]) walk(2 * seg);
}
