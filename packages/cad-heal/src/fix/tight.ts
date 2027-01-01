// pcurveTight: a face whose bare uses (coedges without p-curves), projected at the face API's tolerance, give a loop
// that bounds next to nothing in (u, v) while their exact feet on the surface bound a region: the loose fit has
// collapsed the face (Kuka #4099's #28466, a strip 0.0004 mm wide whose two chains stand up to 0.00093 mm off it, the
// loose fit putting both along v = 1, its exact feet keeping one 0.00073 below). Those uses are given p-curves
// projected within the curves' fit tolerance (healCurves, as the pcurveMissing fixes make them), or tighter where the
// fit there still collapses the loop, down to MIN_FIT. Only where the loose image's (u, v) area is under LOOSE_SHARE of
// the domain's (cheap: the projections the curves' fixes make anyway) are the loop's points inverted (its exact feet);
// a face whose exact feet bound as little (a thin face along a side its surface spans, its loose fit right) is left,
// and so is one whose loop winds a period (its image doesn't close) or doesn't chain. Each loop's coedges are taken
// in the order they run (chained), whatever order the source lists them in.

import { type BrepData, LOOP_KIND, ORIENTATION, SURFACE_KIND } from '@ncotb/cad-brep';
import type { Geometry } from '@ncotb/cad-geom';
import { spaced } from '../measure.ts';

/** The loose image's (u, v) area at most this share of the domain's (its finite spans, else the image's): worth
 * inverting. */
export const LOOSE_SHARE = 1e-6;
/** The loose image's area under this share of the exact feet's: collapsed. */
export const COLLAPSED_SHARE = 1e-3;
/** A tighter fit's image at least this share of the exact feet's: kept. */
export const KEPT_SHARE = 0.5;
/** The tightest fit tried (mm), from the curves' fit tolerance down by tens. */
export const MIN_FIT = 1e-7;
/** Samples a coedge. */
const N = 17;

type V = [number, number, number];

export interface Tight {
  /** The faces caught, by row, with the tolerance their bare uses are to be projected within. */
  fit: Map<number, number>;
  /** Faces caught whose fit collapses the loop even at MIN_FIT, by row (left as they are). */
  left: number[];
}

/**
 * The signed (u, v) area of a closed sequence of (u, v), unwrapped across the periods (0: none), and the sum of its
 * terms' magnitudes (what its rounding scales with); the area NaN where, unwrapped, it doesn't close (a loop winding a
 * period, whose area means nothing here).
 */
export function uvArea(uv: Float64Array | number[], pu: number, pv: number): { area: number; magnitude: number } {
  const n = uv.length / 2;
  let a = 0, mag = 0, pu0 = uv[0]!, pv0 = uv[1]!;
  const unwrap = (x: number, prev: number, p: number) => p > 0 ? x - p * Math.round((x - prev) / p) : x;
  for (let i = 1; i < n; i++) {
    const u = unwrap(uv[2 * i]!, pu0, pu), v = unwrap(uv[2 * i + 1]!, pv0, pv);
    a += pu0 * v - u * pv0, mag += Math.abs(pu0 * v) + Math.abs(u * pv0), pu0 = u, pv0 = v;
  }
  // Back to the start: the same point, not a period away.
  if ((pu > 0 && Math.abs(pu0 - uv[0]!) > pu / 2) || (pv > 0 && Math.abs(pv0 - uv[1]!) > pv / 2)) {
    return { area: NaN, magnitude: mag / 2 };
  }
  a += pu0 * uv[1]! - uv[0]! * pv0, mag += Math.abs(pu0 * uv[1]!) + Math.abs(uv[0]! * pv0);
  return { area: a / 2, magnitude: mag / 2 };
}

/**
 * One loop's signed (u, v) area (uvArea's: NaN where it winds a period) and its rounding's bound, as loopsArea's: its
 * points times the unit roundoff, a margin of 4 on that, times its terms' magnitudes.
 */
export function loopArea(uv: Float64Array | number[], pu: number, pv: number): { area: number; noise: number } {
  const r = uvArea(uv, pu, pv);
  return { area: r.area, noise: 4 * (uv.length / 2) * Number.EPSILON * r.magnitude };
}

/**
 * Loops' (u, v) area (each a closed sequence of (u, v), unwrapped across the periods (0: none); NaN where one winds a
 * period) and its rounding's bound: the shoelace sum's, its points times the unit roundoff, a margin of 4 on that,
 * times its terms' magnitudes.
 */
export function loopsArea(loops: (Float64Array | number[])[], pu: number, pv: number):
  { area: number; noise: number } {
  let a = 0, mag = 0, n = 0;
  for (const uv of loops) {
    const r = uvArea(uv, pu, pv);
    a += r.area, mag += r.magnitude, n += uv.length / 2;
  }
  return { area: Math.abs(a), noise: 4 * n * Number.EPSILON * mag };
}

/**
 * Whether a face's loose image (its area `loose`) has collapsed what its exact feet bound: under COLLAPSED_SHARE of
 * their area, where that area is past its rounding. Exact feet bounding nothing past rounding (loops that are lines in
 * (u, v), a band round a surface that doesn't close) collapse nothing, whatever the loose image's own rounding gives.
 */
export function collapsed(loose: number, exact: { area: number; noise: number }): boolean {
  return exact.area > exact.noise && loose < COLLAPSED_SHARE * exact.area;
}

/**
 * Loop `l`'s coedges in the order they run, each starting where the last ended (a source may list them otherwise:
 * the builder lists them so, a source needn't); undefined where they don't make one closed chain.
 */
export function chained(d: BrepData, l: number): number[] | undefined {
  const first = d.loop.first[l]!, n = d.loop.count[l]!;
  // (An internal or external use bounds nothing on either side: no chain.)
  for (let c = first; c < first + n; c++) if (d.coedge.orientation[c]! > ORIENTATION.reversed) return undefined;
  const ends = (c: number) => {
    const e = d.coedge.edge[c]!, fwd = d.coedge.orientation[c] === ORIENTATION.forward;
    return fwd ? [d.edge.start[e]!, d.edge.end[e]!] : [d.edge.end[e]!, d.edge.start[e]!];
  };
  // Each vertex's coedges starting there, lowest row first: the next is the lowest left starting where the last ends.
  const from = new Map<number, number[]>(), taken = new Set([first]), out = [first];
  for (let c = first; c < first + n; c++) {
    const v = ends(c)[0]!;
    (from.get(v) ?? from.set(v, []).get(v)!).push(c);
  }
  const at = new Map<number, number>();
  while (out.length < n) {
    const v = ends(out[out.length - 1]!)[1]!, cs = from.get(v) ?? [];
    let k = at.get(v) ?? 0;
    while (k < cs.length && taken.has(cs[k]!)) k++;
    at.set(v, k);
    if (k === cs.length) return undefined;
    out.push(cs[k]!), taken.add(cs[k]!);
  }
  return ends(out[out.length - 1]!)[1] === ends(first)[0] ? out : undefined;
}

/** The faces of `d` pcurveTight catches (`g` its geometry), and the tolerance each is to be fitted at. */
export function tightFaces(g: Geometry, d: BrepData, fitTolerance: number): Tight {
  const out: Tight = { fit: new Map(), left: [] };
  for (let f = 0; f < d.face.id.length; f++) {
    const surface = d.face.surface[f]!;
    if (d.surface.kind[surface] === SURFACE_KIND.plane) continue;
    // The face's edge loops' coedges, and whether any is bare.
    const loops: number[][] = [];
    let bare = false;
    let chains = true;
    for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
      if (d.loop.kind[l] !== LOOP_KIND.edge) continue;
      const cs = chained(d, l);
      if (!cs) { chains = false; break; }
      for (const c of cs) if (d.coedge.pcurve[c]! < 0) bare = true;
      loops.push(cs);
    }
    if (!chains || !bare || !loops.length) continue;
    const si = g.surfaceInfo(surface);
    if (si.status !== 'ok') continue;
    // Each coedge's samples along its use, their points and their loose (u, v).
    const ts = new Map<number, number[]>(), xyz = new Map<number, V[]>(), loose = new Map<number, Float64Array>();
    let ok = true;
    for (const c of loops.flat()) {
      const e = d.coedge.edge[c]!, r = g.edgeParams(e);
      if (r.status !== 'ok' || d.edge.curve[e]! < 0) { ok = false; break; }
      const fwd = d.coedge.orientation[c] === ORIENTATION.forward;
      const t = fwd ? spaced(r.t0, r.t1, N) : spaced(r.t1, r.t0, N);
      const ev = g.evalCoedge(c, t, 0), p = g.evalCurve(d.edge.curve[e]!, t, 0).values;
      if (ev.status !== 'ok') { ok = false; break; }
      ts.set(c, t), loose.set(c, Float64Array.from({ length: 2 * N }, (_, i) => ev.values[3 * (i >> 1) + (i & 1)]!));
      xyz.set(c, Array.from({ length: N }, (_, i) => [p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!] as V));
    }
    if (!ok) continue;
    const imageArea = (uvOf: (c: number) => ArrayLike<number>) =>
      loopsArea(loops.map((cs) => cs.flatMap((c) => Array.from(uvOf(c)))), si.uPeriod, si.vPeriod);
    // The loose image's area against the domain's (each direction's span where finite, else the image's own).
    const looseArea = imageArea((c) => loose.get(c)!).area;
    const all = loops.flat().flatMap((c) => Array.from(loose.get(c)!));
    const extent = (k: number, lo: number, hi: number) => {
      if (Number.isFinite(lo) && Number.isFinite(hi)) return hi - lo;
      let a = Infinity, b = -Infinity;
      for (let i = k; i < all.length; i += 2) a = Math.min(a, all[i]!), b = Math.max(b, all[i]!);
      return b - a;
    };
    const domain = extent(0, si.u[0], si.u[1]) * extent(1, si.v[0], si.v[1]);
    if (!(looseArea <= LOOSE_SHARE * domain)) continue;
    // The exact feet: the loop's points inverted onto the surface.
    const exact = new Map<number, Float64Array>();
    const box = [si.u[0], si.u[1], si.v[0], si.v[1]];
    for (const c of loops.flat()) {
      const inv = g.invertSurface(surface, xyz.get(c)!.flat(), box, 1e-12);
      exact.set(c, Float64Array.from(inv.params));
    }
    const exactImage = imageArea((c) => exact.get(c)!), exactArea = exactImage.area;
    if (!collapsed(looseArea, exactImage)) continue;
    // The loosest fit, from the curves' fit tolerance down, whose image keeps the area: its bare uses projected at it
    // (the given p-curves' images as they are).
    let found = NaN;
    for (let tol = fitTolerance; tol >= MIN_FIT * (1 - 1e-9) && Number.isNaN(found); tol /= 10) {
      const at = new Map<number, ArrayLike<number>>();
      let made = true;
      for (const c of loops.flat()) {
        if (d.coedge.pcurve[c]! >= 0) { at.set(c, loose.get(c)!); continue; }
        const p = g.projectCoedge(c, tol, ts.get(c)!);
        if (!('uv' in p) || p.uv.some((x) => Number.isNaN(x))) { made = false; break; }
        at.set(c, p.uv);
      }
      if (made && imageArea((c) => at.get(c)!).area >= KEPT_SHARE * exactArea) found = tol;
    }
    if (Number.isNaN(found)) out.left.push(f);
    else out.fit.set(f, found);
  }
  return out;
}
