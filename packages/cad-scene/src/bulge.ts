// How far a face's mesh may legitimately be over the face's area: its boundary chords' bulge past the boundary curves
// within the surface. Each boundary side (a side of the face's triangles used once, corners welded by position) is a
// chord of one of the face's edge curves; the curve's nearest points to points along the chord are offset from them
// across the chord within the surface (along n x t, n the surface's normal at the middle, t the chord's direction),
// and those offsets integrated along the chord are the segment's area between chord and curve. Only the offset across
// counts: the offset along the normal (the chord's sag into the surface) moves no area past the boundary, and is
// d-sized on any curved edge.

import { type BrepData, LOOP_KIND, normalAt, type SurfaceEvaluator, surfaceEvaluator } from '@ncotb/cad-brep';
import { Geometry, geomModule } from '@ncotb/cad-geom';
import { KeyIndex, pointKey } from './coincident.ts';
import type { Mesh } from './scene.ts';
import { floatPositions } from './thin-mesh.ts';

type V3 = [number, number, number];

/**
 * The bulge (mm^2) of face `source`'s mesh in `mesh` (its ranges, positions plus the mesh's origin in the model's
 * frame), against model `d`'s face of that id; undefined where it can't be measured: no such face, no surface
 * evaluator, an edge of it without a curve or parameters (cad-geom's edgeParams), or a boundary side whose middle has
 * no nearest curve point. The nearest points are cad-geom's (invertCurve over each edge's parameters), so the
 * thread's cad-geom module must be loaded (geomModule; GeometryError 'notReady' otherwise). Pass the same `cache` for
 * a part's faces, and dispose of it after (it holds the model's Geometry).
 */
export function chordBulge(d: BrepData, mesh: Mesh, source: number, cache?: BulgeCache): number | undefined {
  if (!cache) {
    using own = newBulgeCache(d);
    return chordBulge(d, mesh, source, own);
  }
  const f = cache.rowOf.get(source);
  if (f === undefined) return undefined;
  const S = surfaceEvaluator(d, d.face.surface[f]!, cache.surfaces);
  if (!S) return undefined;
  const g = cache.geometry ??= new Geometry(geomModule(), new Uint8Array(d.buffer));
  // Each edge's curve and parameters, start to end (as the edge runs: increasing or not).
  const edges: [number, number, number][] = [];
  for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
    if (d.loop.kind[l] !== LOOP_KIND.edge) continue;
    for (let k = d.loop.first[l]!; k < d.loop.first[l]! + d.loop.count[l]!; k++) {
      const e = d.coedge.edge[k]!, c = d.edge.curve[e]!, r = c >= 0 ? g.edgeParams(e) : undefined;
      if (!r || r.status !== 'ok' || !Number.isFinite(r.t0) || !Number.isFinite(r.t1)) return undefined;
      edges.push([c, Math.min(r.t0, r.t1), Math.max(r.t0, r.t1)]);
    }
  }
  if (!edges.length) return undefined;
  const p = floatPositions(mesh), ix = mesh.indices, o = mesh.origin;
  // (Vertices one where their positions are: numbered in the order they first come, past a Map's limit.)
  const ids = new KeyIndex(6), points: V3[] = [];
  const vertex = (i: number) => {
    const v = pointKey(ids, [p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!]);
    if (v === points.length) points.push([p[3 * i]! + o[0], p[3 * i + 1]! + o[1], p[3 * i + 2]! + o[2]]);
    return v;
  };
  const sideKeys = new KeyIndex(2), sides: [number, number, number][] = [];
  for (const r of mesh.faces) {
    if (r.source !== source) continue;
    for (let t = r.start; t < r.start + r.count; t += 3) {
      for (let q = 0; q < 3; q++) {
        const a = vertex(ix[t + q]!), b = vertex(ix[t + (q + 1) % 3]!);
        if (a === b) continue;
        const k = a < b ? sideKeys.add(a, b) : sideKeys.add(b, a);
        if (k < sides.length) sides[k]![2]++;
        else sides.push([a, b, 1]);
      }
    }
  }
  // The chords' sample points (the quarter and eighth points), every boundary side's, then each one's nearest point
  // on the face's edges: one search per edge for them all.
  // (Typed and sized first: a face's boundary can have millions of sides.)
  const chordOf = (a: number, b: number) => Math.hypot(points[b]![0] - points[a]![0], points[b]![1] - points[a]![1],
    points[b]![2] - points[a]![2]) > 0;
  let count = 0;
  for (const [a, b, uses] of sides) if (uses === 1 && chordOf(a, b)) count++;
  const chords = new Uint32Array(2 * count), samples = new Float64Array(3 * (SAMPLES - 1) * count);
  let w = 0;
  for (const [a, b, uses] of sides) {
    if (uses !== 1 || !chordOf(a, b)) continue;
    const A = points[a]!, B = points[b]!;
    chords[2 * w] = a, chords[2 * w + 1] = b;
    for (let k = 1; k < SAMPLES; k++) {
      const s = k / SAMPLES, i = 3 * (w * (SAMPLES - 1) + k - 1);
      samples[i] = A[0] + s * (B[0] - A[0]), samples[i + 1] = A[1] + s * (B[1] - A[1]);
      samples[i + 2] = A[2] + s * (B[2] - A[2]);
    }
    w++;
  }
  const n = samples.length / 3, best = new Float64Array(n).fill(Infinity), feet = new Float64Array(3 * n);
  const tol = Number.isFinite(d.part.uncertainty[0]) && d.part.uncertainty[0]! > 0 ? d.part.uncertainty[0]! : 1e-5;
  for (const [c, lo, hi] of edges) {
    if (!n) break;
    const inv = g.invertCurve(c, samples, lo, hi, tol);
    if (inv.status !== 'ok') continue;
    for (let i = 0; i < n; i++) {
      if (inv.statuses[i] === 0 && inv.distance[i]! < best[i]!) {
        best[i] = inv.distance[i]!;
        feet.set(inv.foot.subarray(3 * i, 3 * i + 3), 3 * i);
      }
    }
  }
  let bulge = 0;
  for (let j = 0; j < chords.length / 2; j++) {
    const A = points[chords[2 * j]!]!, B = points[chords[2 * j + 1]!]!;
    const t: V3 = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], L = Math.hypot(...t);
    // The curve's offsets at the chord's quarter and eighth points, integrated by Simpson's rule (0 at the ends):
    // exact for a parabola, within a percent or two for a half circle, which 2/3 L s underestimates by 18%.
    let nm: V3 | undefined, area = 0;
    for (let k = 1; k < SAMPLES; k++) {
      const i = j * (SAMPLES - 1) + k - 1;
      if (!(best[i]! < Infinity)) return undefined;
      const m: V3 = [samples[3 * i]!, samples[3 * i + 1]!, samples[3 * i + 2]!];
      const near: V3 = [feet[3 * i]!, feet[3 * i + 1]!, feet[3 * i + 2]!];
      if (k === SAMPLES / 2) {
        const uv = S.params?.(near) ?? g.nearestParams(d.face.surface[f]!, near, tol);
        // (No normal there, a pole or a degenerate spot: the whole offsets, an overestimate.)
        nm = (uv && normalAt(S, uv[0], uv[1])) as V3 | undefined;
      }
      offsets[k] = [near[0] - m[0], near[1] - m[1], near[2] - m[2]];
    }
    const across = nm && cross(nm, t);
    for (let k = 1; k < SAMPLES; k++) {
      const off = offsets[k]!;
      area += (k % 2 ? 4 : 2) * (across ? Math.abs(dot(off, across)) / L : Math.hypot(...off));
    }
    bulge += area * L / (3 * SAMPLES);
  }
  return bulge;
}

/** Intervals along each boundary side (even, for Simpson's rule). */
const SAMPLES = 8;
const offsets: V3[] = new Array(SAMPLES);

/** What a part's faces' chordBulge calls share: its rows by face id, its surfaces' evaluators, its Geometry. */
export interface BulgeCache extends Disposable {
  rowOf: Map<number, number>;
  surfaces: Map<number, SurfaceEvaluator | undefined>;
  /** The model's cad-geom Geometry, opened on the first face measured; disposed with the cache. */
  geometry?: Geometry;
}

/** A cache for model `d`'s faces' chordBulge calls; dispose of it after them (`using`). */
export function newBulgeCache(d: BrepData): BulgeCache {
  const rowOf = new Map<number, number>();
  for (let f = 0; f < d.face.id.length; f++) rowOf.set(d.face.id[f]!, f);
  const cache: BulgeCache = { rowOf, surfaces: new Map(), [Symbol.dispose]: () => {
    cache.geometry?.dispose();
    cache.geometry = undefined;
  } };
  return cache;
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
