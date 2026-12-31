// The exact join: a backend's result made to share its points along the model edges where its faces' meshes don't
// meet (openEdges), where each face reaches the whole edge and only the points differ. Each face's own boundary along
// the edge is found from its triangles (mesh edges one of its triangles has, near the edge's polyline); the points of
// all of them, in order along the edge, are the joined edge's: points closer than the snap distance one (moved to one
// of them, everywhere it is), and each face's boundary segments split at the points it lacks, the triangle on each
// into a fan from its third corner. The faces' points are moved onto the edge's polyline first, or where that would
// turn a triangle over kept where they are; where both would, the edge is left as it was. Edges where a
// face's boundary stops short of the edge, leaves it, or puts a corner elsewhere aren't joined: no splitting can close
// them. The edge's polylines become one, the joined points.

import type { BrepData } from '@ncotb/cad-brep';
import { Coincident, facesByVertex, IdMap, KeyIndex, pointKey } from './coincident.ts';
import { coded, messageOf } from './codes.ts';
import { InvariantError } from './errors.ts';
import { edgeUsers, openEdges, openEdgesCount, openEdgesError } from './open-edges.ts';
import { nearestOnPolyline } from './nearest.ts';
import { recordEdgesAgain, recordSewn } from './records.ts';
import { faceNeighbours, splitAfterTouch, withSplit } from './split.ts';
import type { Diagnostic } from './scene.ts';
import type { TessellationResult } from './tessellator.ts';

/** Points closer than this fraction of the linear deflection are one point of the joined edge. */
export const JOIN_SNAP = 0.01;
/** A face's corner within this fraction of the linear deflection of the edge's end is moved onto it. */
export const JOIN_CORNER = 0.5;

/** Why an open edge wasn't joined. */
export type JoinSkip = keyof typeof JOIN_SKIP_WORDS;

/** Each JoinSkip's words, for people: nothing reads them back. */
export const JOIN_SKIP_WORDS = {
  polylinesUnchained: 'polylines don\'t chain', tooShort: 'too short',
  cornerOffEnd: 'a face\'s corner off the edge\'s end', boundaryLeaves: 'a face\'s boundary leaves the edge',
  cornersApart: 'the faces\' corners apart by more than the corner distance',
  cornersApartSnap: 'a face\'s points out of order along the edge by more than the snap distance',
  splitFlips: 'a split would turn a triangle over', stillOpen: 'joined, still open',
} as const;

/**
 * Why a split was refused (splitFlips), each way it was tried: `fanTurns` a triangle of a split's fan (from the third
 * corner of the triangle it replaces) turned against that triangle or of no area, and its polygon couldn't be cut
 * into ears instead (earsOf); `twoSplits` one triangle split on two of its sides, and its polygon couldn't be cut;
 * `cutOverlaps` a polygon's ears overlap a triangle of a face across the edge (covers); `moveTurns` a point moved
 * onto the joined points turns over a triangle it's a corner of (in any face).
 */
export type SplitFlipsWhy = 'fanTurns' | 'moveTurns' | 'twoSplits' | 'cutOverlaps';

/** What joinEdges did to a result's open edges, and why it left the rest. */
export interface Joined {
  /** The result, joined (`r` itself where nothing was). */
  result: TessellationResult;
  /** The edges joined, by id: each was open and isn't. */
  joined: number[];
  /** The edges still open, by id (openEdges on the joined result). */
  open: number[];
  /** Why each open edge wasn't joined, by id (JOIN_SKIP_WORDS its words). */
  skipped: Map<number, JoinSkip>;
  /**
   * For edges skipped as splitFlips: why, the faces' points moved onto the edge's polyline first (`moved`; absent
   * where that way stopped before splitting, its corners apart by more than the snap distance), and kept where they
   * are (`kept`, tried after).
   */
  flips: Map<number, { moved?: SplitFlipsWhy; kept: SplitFlipsWhy }>;
  /** For edges not joined for one face's boundary (its corner off the edge's end, or leaving the edge): that face. */
  culprits: Map<number, number>;
  /**
   * The triangles and vertices the join went through, indexing and checking: its work, counted so tests can tell it
   * grows with the part's size and not with its size times its open edges, as time on a loaded host can't.
   */
  visited: number;
}

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * The most points a split triangle's polygon may have to be cut into ears (earsOf, quadratic in them at worst): a
 * triangle with more is left as it was, the edge refused, so a part's join stays linear in its size.
 */
export const POLYGON_MOST = 256;

/**
 * Whether t's centroid is inside triangle s (anticlockwise about its normal), further than `margin` from each of its
 * sides, and within `off` of its plane.
 */
function covers(s: V3[], t: V3[], off: number, margin: number): boolean {
  const n = cross(sub(s[1]!, s[0]!), sub(s[2]!, s[0]!)), l = Math.hypot(n[0], n[1], n[2]);
  if (!(l > 0)) return false;
  const c: V3 = [(t[0]![0] + t[1]![0] + t[2]![0]) / 3, (t[0]![1] + t[1]![1] + t[2]![1]) / 3,
    (t[0]![2] + t[1]![2] + t[2]![2]) / 3];
  if (!(Math.abs(dot(sub(c, s[0]!), n)) / l <= off)) return false;
  for (let k = 0; k < 3; k++) {
    const e = sub(s[(k + 1) % 3]!, s[k]!);
    if (!(dot(cross(e, sub(c, s[k]!)), n) / l / Math.hypot(e[0], e[1], e[2]) > margin)) return false;
  }
  return true;
}

/**
 * A simple polygon (points in order, facing `n`: anticlockwise seen from its tip) cut into triangles by its ears,
 * each as three indices into `p` in the polygon's order, facing as it does; none where it can't be (more than `most`
 * points, a point of it inside or on an ear it would need, or turned: not simple, or not facing `n`). The points are
 * taken in the plane square to `n`.
 */
export function earsOf(p: readonly V3[], n: V3, most: number): [number, number, number][] | undefined {
  const m = p.length, nl = Math.hypot(n[0], n[1], n[2]);
  if (m < 3 || m > most || !(nl > 0)) return undefined;
  const u: V3 = [n[0] / nl, n[1] / nl, n[2] / nl];
  // (A first axis in the plane: the longest of the polygon's first sides, less its part along n.)
  let e1: V3 = [0, 0, 0];
  for (let k = 0; k < m && !(Math.hypot(e1[0], e1[1], e1[2]) > 0); k++) {
    const d = sub(p[(k + 1) % m]!, p[k]!), a = dot(d, u);
    e1 = [d[0] - a * u[0], d[1] - a * u[1], d[2] - a * u[2]];
  }
  const l1 = Math.hypot(e1[0], e1[1], e1[2]);
  if (!(l1 > 0)) return undefined;
  e1 = [e1[0] / l1, e1[1] / l1, e1[2] / l1];
  const e2 = cross(u, e1);
  const x = new Float64Array(m), y = new Float64Array(m);
  for (let k = 0; k < m; k++) x[k] = dot(p[k]!, e1), y[k] = dot(p[k]!, e2);
  const turn = (a: number, b: number, c: number) =>
    (x[b]! - x[a]!) * (y[c]! - y[a]!) - (y[b]! - y[a]!) * (x[c]! - x[a]!);
  const next = new Int32Array(m), prev = new Int32Array(m);
  for (let k = 0; k < m; k++) next[k] = (k + 1) % m, prev[k] = (k + m - 1) % m;
  const out: [number, number, number][] = [];
  let left = m, i = 0, stall = 0;
  while (left > 3) {
    const a = prev[i]!, c = next[i]!;
    let ear = turn(a, i, c) > 0;
    // (No other point inside the ear or on its sides: on one, the ear's cut would pass through it.)
    if (ear) {
      for (let k = next[c]!; k !== a; k = next[k]!) {
        if (turn(a, i, k) >= 0 && turn(i, c, k) >= 0 && turn(c, a, k) >= 0) { ear = false; break; }
      }
    }
    if (ear) {
      out.push([a, i, c]);
      next[a] = c, prev[c] = a, left--, stall = 0, i = c;
    } else if (++stall > left) return undefined;
    else i = next[i]!;
  }
  const a = prev[i]!, c = next[i]!;
  if (!(turn(a, i, c) > 0)) return undefined;
  out.push([a, i, c]);
  return out;
}
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The parameter (arc length from the start) of q's nearest point on polyline P, its distance, and the point. */
function project(P: readonly V3[], cum: readonly number[], q: V3): { t: number; d: number; at: V3 } {
  if (P.length === 1) return { t: 0, d: dist(P[0]!, q), at: P[0]! };
  const x = nearestOnPolyline(P, q);
  return x ? { t: cum[x.i]! + x.s * x.l, d: x.d, at: x.at } : { t: 0, d: Infinity, at: P[0]! };
}

/**
 * Joins the result's open edges (openEdges) where a split can close them. `deflection` the request's linear
 * deflection: a face's boundary within it of an edge's polyline is along the edge, and points within JOIN_SNAP of it
 * are one. A result without edge polylines, or without open edges, comes back as it is.
 */
export function joinEdges(d: BrepData, r: TessellationResult, deflection: number): Joined {
  const skipped = new Map<number, JoinSkip>(), culprits = new Map<number, number>();
  const flips = new Map<number, { moved?: SplitFlipsWhy; kept: SplitFlipsWhy }>();
  if (!r.edges || !r.edgePositions) return { result: r, joined: [], open: [], skipped, flips, culprits, visited: 0 };
  const open = openEdges(d, r).open.sort((a, b) => a - b);
  if (!open.length) return { result: r, joined: [], open: [], skipped, flips, culprits, visited: 0 };
  let visited = 0;
  const users = edgeUsers(d);
  const tol = deflection, snap = JOIN_SNAP * deflection;
  // Mutable copies: positions (grown as points are added), normals, each face's triangles (its ranges as one).
  let positions = Float32Array.from(r.positions);
  let normals = r.normals ? Float32Array.from(r.normals) : undefined;
  let used = positions.length / 3;
  // (The vertices moved, for the classes: those added are all past the first n0.)
  const n0 = used, shifted: number[] = [];
  // (The joined edges' points, for the classes: every vertex at one is made one with its neighbours' there, moved or
  // not, as points a backend already had at the joined point were apart from the other side's.)
  const joinedAt = new KeyIndex(6);
  const grow = (n: number) => {
    if (3 * (used + n) <= positions.length) return;
    const size = Math.max(3 * (used + n), 2 * positions.length);
    const p = new Float32Array(size); p.set(positions.subarray(0, 3 * used)); positions = p;
    if (normals) { const q = new Float32Array(size); q.set(normals.subarray(0, 3 * used)); normals = q; }
  };
  const at = (i: number): V3 => [positions[3 * i]!, positions[3 * i + 1]!, positions[3 * i + 2]!];
  // Points by number (the same where their coordinates are), for sets and maps of them past a Map's limit.
  const points = new KeyIndex(6), kp = (p: V3) => pointKey(points, p), key = (i: number) => kp(at(i));
  const tris = new Map<number, number[]>();
  for (const f of r.faces) {
    if (f.entityId === null) continue;
    const t = tris.get(f.entityId) ?? tris.set(f.entityId, []).get(f.entityId)!;
    for (let k = f.start; k < f.start + f.count; k++) t.push(r.indices[k]!);
  }
  // Every vertex by its position, for moving a point everywhere it is (made when first needed).
  let byKey: Coincident | undefined;
  const vertices = () => {
    if (!byKey) {
      byKey = new Coincident();
      for (let i = 0; i < used; i++) byKey.add(i, positions[3 * i]!, positions[3 * i + 1]!, positions[3 * i + 2]!);
      visited += used;
    }
    return byKey;
  };
  // The triangles at a vertex, so an edge's moves check only the triangles they touch (going through the whole part
  // for each edge is its size times its open edges: hours on a large part). Each vertex's faces (a face's vertices
  // only grow: a fan keeps its triangle's corners and adds new points), and each face's triangles by corner, in order
  // (made when first needed, again after its triangles change).
  // (Each vertex's faces at from[i] to from[i + 1] in list; a vertex added since has only the face it was added to.)
  let facesOf: { from: Uint32Array; list: Float64Array; added: number[] } | undefined;
  const faceUsers = () => {
    if (!facesOf) {
      facesOf = { ...facesByVertex(tris, used), added: [] };
      for (const t of tris.values()) visited += t.length / 3;
    }
    const { from, list, added } = facesOf, n = from.length - 1;
    return (i: number): ArrayLike<number> => (i < n ? list.subarray(from[i]!, from[i + 1]!) : [added[i - n]!]);
  };
  const byCorner = new Map<number, IdMap<number[]>>();
  const cornersOf = (f: number) => {
    let m = byCorner.get(f);
    if (!m) {
      m = new IdMap();
      const t = tris.get(f)!;
      for (let k = 0; k < t.length; k += 3) for (let j = 0; j < 3; j++) {
        const i = t[k + j]!, ks = m.getOr(i, () => []);
        if (ks[ks.length - 1] !== k) ks.push(k);
      }
      visited += t.length / 3;
      byCorner.set(f, m);
    }
    return m;
  };
  let edges = r.edges.map((e) => ({ ...e })), edgePoints: number[][] = r.edges.map((e) =>
    Array.from(r.edgePositions!.subarray(3 * e.start, 3 * (e.start + e.count))));
  // Each edge's polylines with points, by id; those a join makes one dropped at the end (so the offsets hold).
  const polylinesOf = new Map<number, number[]>(), dropped = new Set<number>();
  edges.forEach((e, k) => {
    if (e.entityId !== null && e.count > 0) (polylinesOf.get(e.entityId) ?? polylinesOf.set(e.entityId, [])
      .get(e.entityId)!).push(k);
  });
  const joined: number[] = [];

  for (const id of open) {
    const faces = users.get(id);
    // (openEdges reports only edges whose faces all have triangles, placed by their polylines.)
    if (!faces || faces.length < 2 || faces.some((f) => !tris.get(f)?.length)) {
      throw new InvariantError('openEdgeFaces', id);
    }
    // The edge's polylines chained into one, end to end within the deflection (reversed as needed); unchainable
    // ones aren't joined.
    // (Its polylines with points: a backend gives one of none for an edge it couldn't draw.)
    const mine = polylinesOf.get(id) ?? [];
    if (!mine.length) throw new InvariantError('openEdgeNoPolyline', id);
    const pts = (k: number): V3[] => { const a = edgePoints[k]!, out: V3[] = [];
      for (let i = 0; i + 2 < a.length; i += 3) out.push([a[i]!, a[i + 1]!, a[i + 2]!]); return out; };
    let P = pts(mine[0]!);
    const rest = mine.slice(1).map(pts);
    while (rest.length) {
      const end = P[P.length - 1]!, start = P[0]!;
      // (The nearest of the four ways a piece can meet the chain.)
      let best: { k: number; way: number; d: number } | undefined;
      rest.forEach((q, k) => [dist(q[0]!, end), dist(q[q.length - 1]!, end), dist(q[q.length - 1]!, start),
        dist(q[0]!, start)].forEach((dq, way) => { if (!best || dq < best.d) best = { k, way, d: dq }; }));
      if (!best || best.d > tol) break;
      const q = rest.splice(best.k, 1)[0]!;
      if (best.way === 0) P = [...P, ...q.slice(1)];
      else if (best.way === 1) P = [...P, ...q.reverse().slice(1)];
      else if (best.way === 2) P = [...q.slice(0, -1), ...P];
      else P = [...q.reverse().slice(0, -1), ...P];
    }
    if (rest.length || P.length < 2) { skipped.set(id, 'polylinesUnchained'); continue; }
    const cum = [0];
    for (let i = 0; i + 1 < P.length; i++) cum.push(cum[i]! + dist(P[i]!, P[i + 1]!));
    const L = cum[cum.length - 1]!;
    if (!(L > snap)) { skipped.set(id, 'tooShort'); continue; }
    // Each face's boundary along the edge: a simple path from the edge's start to its end.
    interface Seg { a: number; b: number; ta: number; tb: number }
    const paths: { face: number; segs: Seg[] }[] = [];
    let ok = true;
    // (A path's points are within the deflection of the polyline, so in its box grown by the deflection: a face's
    // boundary there, every mesh edge with an end in the box, is all a path can take, each point's neighbours as on
    // the whole boundary, found by comparing numbers rather than keying every mesh edge of a large face for each of
    // its edges. A walk cut short by the box's boundary's size, as long as its points, is done again on the whole.)
    const lo = [0, 1, 2].map((c) => P.reduce((m, p) => Math.min(m, p[c]!), Infinity) - tol);
    const hi = [0, 1, 2].map((c) => P.reduce((m, p) => Math.max(m, p[c]!), -Infinity) + tol);
    const near = (i: number) => {
      const x = positions[3 * i]!, y = positions[3 * i + 1]!, z = positions[3 * i + 2]!;
      return x >= lo[0]! && x <= hi[0]! && y >= lo[1]! && y <= hi[1]! && z >= lo[2]! && z <= hi[2]!;
    };
    const walk = (f: number, whole: boolean): { segs: Seg[]; why?: JoinSkip; cut: boolean } => {
      const t = tris.get(f)!;
      visited += t.length / 3;
      // (Each mesh edge by its points' numbers: how many triangles have it, its ends as the first runs it.)
      const count = new KeyIndex(2), uses: { n: number; a: number; b: number }[] = [];
      const inside = [true, true, true];
      for (let k = 0; k < t.length; k += 3) {
        if (!whole) {
          let m = 0;
          for (let j = 0; j < 3; j++) m += +(inside[j] = near(t[k + j]!));
          if (!m) continue;
        }
        for (let j = 0; j < 3; j++) {
          if (!inside[j] && !inside[(j + 1) % 3]) continue;
          const a = t[k + j]!, b = t[k + (j + 1) % 3]!, ka = key(a), kb = key(b);
          if (ka === kb) continue;
          const e = ka < kb ? count.add(ka, kb) : count.add(kb, ka);
          if (e < uses.length) uses[e]!.n++; else uses.push({ n: 1, a, b });
        }
      }
      // The face's boundary (mesh edges one of its triangles has) as a graph on positions: at each point its
      // neighbours, with the vertex indices at this end (a) and the other (b).
      const nbrs = new IdMap<{ k: number; a: number; b: number }[]>();
      for (const { n, a, b } of uses) {
        if (n !== 1) continue;
        const ka = key(a), kb = key(b);
        nbrs.getOr(ka, () => []).push({ k: kb, a, b });
        nbrs.getOr(kb, () => []).push({ k: ka, a: b, b: a });
      }
      // Walked along its boundary loop from its point nearest the edge's start to its point nearest the edge's end,
      // each way round, every point within the deflection of the edge's polyline: the way that gets there (the
      // shorter; on a closed edge, whose ends are one point, both do: the one setting off along the polyline).
      const nearest = (q: V3) => {
        let best: { k: number; i: number; d: number } | undefined;
        for (const [k, ns] of nbrs) {
          const i = ns[0]!.a, dq = dist(at(i), q);
          if (!best || dq < best.d) best = { k, i, d: dq };
        }
        return best;
      };
      const from = nearest(P[0]!), to = nearest(P[P.length - 1]!);
      let segs: Seg[] = [], cut = false;
      let why: JoinSkip | undefined = !from || !to || from.d > tol || to.d > tol ? 'cornerOffEnd' : undefined;
      if (!why) {
        let best: Seg[] | undefined;
        for (const first of nbrs.get(from!.k)!) {
          const path: Seg[] = [];
          let prev = from!.k, step = first, t = 0, gone = false, n = 0;
          for (; n <= nbrs.size; n++) {
            const pr = project(P, cum, at(step.b));
            if (pr.d > tol) { gone = true; break; }
            const tb = step.k === to!.k ? L : pr.t;
            path.push({ a: step.a, b: step.b, ta: t, tb });
            t = tb;
            if (step.k === to!.k) break;
            // On along the loop: the neighbour not come from (where several, the nearest the polyline).
            const on = nbrs.get(step.k)!.filter((x) => x.k !== prev);
            if (!on.length) { gone = true; break; }
            prev = step.k;
            step = on.length === 1 ? on[0]! : on.reduce((m, x) => (project(P, cum, at(x.b)).d
              < project(P, cum, at(m.b)).d ? x : m));
          }
          if (n > nbrs.size) cut = true;
          if (gone || path[path.length - 1]?.b === undefined || key(path[path.length - 1]!.b) !== to!.k) continue;
          if (!best || path.length < best.length
            || (path.length === best.length && project(P, cum, at(path[0]!.b)).t < project(P, cum, at(best[0]!.b)).t)) {
            best = path;
          }
        }
        if (best) segs = best;
        else why = 'boundaryLeaves';
      }
      return { segs, why, cut };
    };
    for (const f of faces) {
      let w = walk(f, false);
      if (w.cut) w = walk(f, true);
      if (w.why) { skipped.set(id, w.why); culprits.set(id, f); ok = false; break; }
      paths.push({ face: f, segs: w.segs });
    }
    if (!ok) continue;
    // Each face's corners moved onto the edge's ends where within JOIN_CORNER of them, however close: a copy within
    // the snap distance left to cluster could cluster with another face's corner moved by an edge joined before (two
    // shells touching at the point), and the faces' corners would stay apart.
    const corners = new IdMap<V3>();
    let corner = false;
    for (const { segs } of paths) {
      for (const [i, end] of [[segs[0]!.a, P[0]!], [segs[segs.length - 1]!.b, P[P.length - 1]!]] as const) {
        const dd = dist(at(i), end);
        if (dd > 0 && dd <= JOIN_CORNER * deflection) corners.set(key(i), end);
        else if (dd > snap) corner = true;
      }
    }
    if (corner) { skipped.set(id, 'cornersApart'); continue; }
    // Joined one of two ways, the first that turns no triangle over: each face's points between its ends moved onto
    // the polyline where off it by more than the snap distance (within the deflection: the walk's), so that splitting
    // a neighbour at them can't turn its thin triangles over; else the points kept where they are, which moving can
    // (a face's own thin triangles along the edge).
    const plan = (onto: boolean) => {
      // (Single precision, as they'll be stored.)
      const f32 = (p: V3): V3 => [Math.fround(p[0]), Math.fround(p[1]), Math.fround(p[2])];
      const pre = corners.copy();
      if (onto) for (const { segs } of paths) for (let k = 0; k + 1 < segs.length; k++) {
        const pr = project(P, cum, at(segs[k]!.b));
        if (pr.d > snap) pre.set(key(segs[k]!.b), f32(pr.at));
      }
      const ppos = (i: number): V3 => pre.get(key(i)) ?? at(i);
      // The joined points: every face's, in order along the edge, those within the snap distance of a point one (it
      // standing for them: the first along the edge, then by the faces' order in the model).
      const all: { t: number; p: V3; face: number }[] = [];
      for (const { face, segs } of paths) {
        all.push({ t: segs[0]!.ta, p: ppos(segs[0]!.a), face });
        for (const s of segs) all.push({ t: s.tb, p: ppos(s.b), face });
      }
      all.sort((x, y) => x.t - y.t || faces.indexOf(x.face) - faces.indexOf(y.face));
      const clusters: { t: number; p: V3; members: V3[] }[] = [];
      for (const x of all) {
        const last = clusters[clusters.length - 1];
        if (last && dist(last.p, x.p) <= snap) last.members.push(x.p);
        else clusters.push({ t: x.t, p: x.p, members: [x.p] });
      }
      // Each face's points their clusters, in order along its path (on a closed edge, its first and last points are one
      // position in the first and the last cluster); its ends the first and last (its corners the same as the others').
      const has = (c: (typeof clusters)[number], p: V3) => c.members.some((m) => m[0] === p[0] && m[1] === p[1]
        && m[2] === p[2]);
      // (Each segment's first and last cluster, by path and segment.)
      const placed: [number, number][][] = paths.map(() => []);
      let apart = false;
      for (const [w, { segs }] of paths.entries()) {
        let ci = has(clusters[0]!, ppos(segs[0]!.a)) ? 0 : -1;
        for (const [g, sg] of segs.entries()) {
          if (ci < 0) break;
          let cb = ci;
          while (cb < clusters.length && !has(clusters[cb]!, ppos(sg.b))) cb++;
          if (cb === clusters.length) { ci = -1; break; }
          placed[w]![g] = [ci, cb];
          ci = cb;
        }
        if (ci !== clusters.length - 1) { apart = true; break; }
      }
      if (apart) return 'cornersApartSnap' as const;
      // The plan: points moved onto their cluster's (by their positions before any move), and each face's segments
      // split at the clusters between their ends.
      // (Each point's cluster: the first with it.)
      const clusterOf = new IdMap<(typeof clusters)[number]>();
      for (const c of clusters) for (const m of c.members) if (!clusterOf.has(kp(m))) clusterOf.set(kp(m), c);
      // (By position: a vertex there, and where it goes.)
      const moves = new IdMap<{ v: number; p: V3 }>();
      for (const { segs } of paths) {
        const ends = [segs[0]!.a, ...segs.map((x) => x.b)];
        for (const i of ends) {
          const p = ppos(i), c = clusterOf.get(kp(p))!;
          if (c.p[0] !== at(i)[0] || c.p[1] !== at(i)[1] || c.p[2] !== at(i)[2]) moves.set(key(i), { v: i, p: c.p });
        }
      }
      const moved = (i: number): V3 => moves.get(key(i))?.p ?? at(i);
      const fans: { face: number; tri: number; fan: (number | V3)[][] }[] = [];
      // (The first refusal's why: the plan stops at it.)
      let flipped: SplitFlipsWhy | undefined;
      const pos = (p: number | V3) => (typeof p === 'number' ? moved(p) : p);
      // Each triangle split, by face and its offset: its sides split (j from its corner j to j + 1), each the points
      // along it from corner j.
      const splits = new KeyIndex(2), sides: { face: number; tri: number; at: Map<number, (number | V3)[]> }[] = [];
      for (const [w, { face, segs }] of paths.entries()) {
        const t = tris.get(face)!;
        for (const [g, s] of segs.entries()) {
          const [ca, cb] = placed[w]![g]!;
          if (cb - ca <= 1) continue;
          const inner = clusters.slice(ca + 1, cb).map((c) => c.p);
          // The triangle with this boundary segment, and its winding along it.
          let tri = -1, forward = true, side = -1;
          // (The first in the face with it: of the triangles at its first end, in order.)
          for (const k of cornersOf(face).get(s.a) ?? []) {
            visited++;
            for (let j = 0; j < 3 && tri < 0; j++) {
              const x = t[k + j]!, y = t[k + (j + 1) % 3]!;
              if ((x === s.a && y === s.b) || (x === s.b && y === s.a)) {
                tri = k; forward = x === s.a; side = j; break;
              }
            }
          }
          // (A boundary segment is a side of exactly one of the face's triangles, by the walk's construction.)
          if (tri < 0) throw new InvariantError('segmentNoTriangle', id);
          const chain: (number | V3)[] = [s.a, ...inner, s.b];
          if (!forward) chain.reverse();
          const e = splits.add(face, tri);
          if (e === sides.length) sides.push({ face, tri, at: new Map() });
          sides[e]!.at.set(side, chain);
        }
        if (flipped) break;
      }
      // The triangles across the edge (of the other faces along it, at their boundary segments' ends), for the cuts.
      let across: V3[][] | undefined;
      const acrossOf = (face: number) => {
        if (across) return across;
        across = [];
        const seen = new KeyIndex(2);
        for (const { face: g, segs } of paths) {
          if (g === face) continue;
          const t = tris.get(g)!;
          for (const s of segs) for (const i of [s.a, s.b]) for (const k of cornersOf(g).get(i) ?? []) {
            visited++;
            if (seen.size === seen.add(g, k)) across.push([pos(t[k]!), pos(t[k + 1]!), pos(t[k + 2]!)]);
          }
        }
        return across;
      };
      // Whether a cut covers a triangle across the edge or is covered by one, the two facing the same way: one's
      // centroid inside the other, further than the snap distance from its sides and within the deflection of its
      // plane (an overlap past the slivers two faces' boundaries make along an edge: where the triangle cut already
      // lay over the other face, a cut would keep the overlap the refusal hides). (Facing opposite ways they're the
      // two sides of a knife edge, as close as its faces are, not one covering the other.)
      const overlaps = (cut: V3[][], face: number) => {
        for (const o of acrossOf(face)) for (const c of cut) {
          visited++;
          const nc = cross(sub(c[1]!, c[0]!), sub(c[2]!, c[0]!)), no = cross(sub(o[1]!, o[0]!), sub(o[2]!, o[0]!));
          if (!(dot(nc, no) > 0)) continue;
          if (covers(c, o, deflection, snap) || covers(o, c, deflection, snap)) return true;
        }
        return false;
      };
      // Each replaced: by a fan from its third corner where it's split on one side and none of the fan turns over
      // against it (or is of no area); else by its polygon (its corners and every point on its sides) cut into ears
      // that keep its facing.
      if (!flipped) for (const { face, tri, at: by } of sides) {
        const t = tris.get(face)!;
        const n0 = cross(sub(pos(t[tri + 1]!), pos(t[tri]!)), sub(pos(t[tri + 2]!), pos(t[tri]!)));
        const facing = (p: number | V3, q: number | V3, o: number | V3) =>
          dot(cross(sub(pos(q), pos(p)), sub(pos(o), pos(p))), n0) > 0;
        if (by.size === 1) {
          const [j, chain] = [...by][0]!;
          const c = t[tri + (j + 2) % 3]!;
          const fan = chain.slice(0, -1).map((p, k) => [p, chain[k + 1]!, c]);
          if (fan.every(([p, q, o]) => facing(p!, q!, o!))) { fans.push({ face, tri, fan }); continue; }
        }
        const ring: (number | V3)[] = [];
        for (let j = 0; j < 3; j++) {
          const chain = by.get(j);
          if (chain) for (let k = 0; k + 1 < chain.length; k++) ring.push(chain[k]!);
          else ring.push(t[tri + j]!);
        }
        const ears = earsOf(ring.map(pos), n0, POLYGON_MOST);
        visited += ring.length;
        if (!ears) { flipped = by.size > 1 ? 'twoSplits' : 'fanTurns'; break; }
        const fan = ears.map(([a, b, c]) => [ring[a]!, ring[b]!, ring[c]!]);
        // (Each ear faces as the triangle did: earsOf cuts in the plane square to n0, keeping its facing.)
        if (overlaps(fan.map((x) => x.map(pos)), face)) { flipped = 'cutOverlaps'; break; }
        fans.push({ face, tri, fan });
      }
      // Nor any triangle a moved point is a corner of (in any face: a corner's position moves everywhere it is).
      if (!flipped && moves.size) {
        const vs = vertices(), users = faceUsers();
        check: for (const { v } of moves.values()) for (const i of vs.at(v)) for (const f of Array.from(users(i))) {
          const t = tris.get(f)!;
          for (const o of cornersOf(f).get(i) ?? []) {
            visited++;
            const c3 = [t[o]!, t[o + 1]!, t[o + 2]!];
            const n0 = cross(sub(at(c3[1]!), at(c3[0]!)), sub(at(c3[2]!), at(c3[0]!)));
            const n1 = cross(sub(moved(c3[1]!), moved(c3[0]!)), sub(moved(c3[2]!), moved(c3[0]!)));
            // (Turned over; one made of no area, as points merged within the snap distance make, is dropped later.)
            if (dot(n0, n1) < 0) { flipped = 'moveTurns'; break check; }
          }
        }
      }
      if (flipped) return flipped;
      return { clusters, moves, fans };
    };
    const moved = plan(true), done = typeof moved === 'string' ? plan(false) : moved;
    if (typeof done === 'string') {
      // (A split refused the second way: its whys; else the points apart, the second way's refusal.)
      if (done === 'cornersApartSnap') skipped.set(id, done);
      else {
        skipped.set(id, 'splitFlips');
        flips.set(id, { ...(moved === 'cornersApartSnap' ? {} : { moved: moved as SplitFlipsWhy }), kept: done });
      }
      continue;
    }
    const { clusters, moves, fans } = done;
    // Applied: moves everywhere the point is, then the fans (each new point a new vertex at the cluster's point).
    // (Each move's vertices taken before any moves: a point moved onto another's old position moves once and stays
    // indexed.)
    if (moves.size) {
      const vs = vertices(), moving = [...moves.values()].map(({ v, p }) => [p, vs.at(v)] as const);
      for (const { v } of moves.values()) vs.clear(v);
      for (const [p, is] of moving) for (const i of is) {
        positions.set(p, 3 * i);
        shifted.push(i);
        vs.add(i, p[0], p[1], p[2]);
      }
    }
    // (Fans replace their triangles from the last in each face, so earlier offsets stay right.)
    fans.sort((x, y) => x.face - y.face || y.tri - x.tri);
    for (const { face, tri, fan } of fans) {
      const t = tris.get(face)!;
      const old = [t[tri]!, t[tri + 1]!, t[tri + 2]!];
      const flat: number[] = [];
      for (const corner of fan) for (const p of corner) {
        if (typeof p === 'number') { flat.push(p); continue; }
        grow(1);
        positions.set(p, 3 * used);
        // (A new point's normal: its segment's first end's.)
        if (normals) normals.set(normals.subarray(3 * old[0]!, 3 * old[0]! + 3), 3 * used);
        byKey?.add(used, p[0], p[1], p[2]);
        facesOf?.added.push(face);
        flat.push(used++);
      }
      // (Not splice's spread arguments: a fan's points are as many as the edge's samples.)
      const tail = t.splice(tri + 3);
      t.length = tri;
      for (const x of flat) t.push(x);
      for (const x of tail) t.push(x);
      byCorner.delete(face);
    }
    // The edge's polylines one: the joined points.
    const first = mine[0]!;
    edgePoints[first] = clusters.flatMap((c) => c.p);
    // (A cluster's point is a vertex's position or one rounded to it, f32: the same numbers as the vertices there.)
    for (const c of clusters) pointKey(joinedAt, c.p);
    edges[first] = { ...edges[first]!, count: clusters.length };
    for (const k of mine.slice(1)) dropped.add(k);
    joined.push(id);
  }
  if (!joined.length) return { result: r, joined, open, skipped, flips, culprits, visited };
  edges = edges.filter((_, k) => !dropped.has(k));
  edgePoints = edgePoints.filter((_, k) => !dropped.has(k));
  // Rebuilt: each face's triangles at its first range (its later ranges dropped), the edges' polylines in order.
  const indices: number[] = [], outFaces: TessellationResult['faces'] = [], seen = new Set<number>();
  for (const f of r.faces) {
    if (f.entityId !== null && seen.has(f.entityId)) continue;
    const t = f.entityId === null ? Array.from(r.indices.subarray(f.start, f.start + f.count)) : tris.get(f.entityId)!;
    if (f.entityId !== null) seen.add(f.entityId);
    outFaces.push({ ...f, start: indices.length, count: t.length });
    for (const i of t) indices.push(i);
  }
  // (Set, not pushed as spread arguments: an edge's points at analysis density pass the stack's limit on arguments.)
  const ep = new Float32Array(edgePoints.reduce((n, p) => n + p.length, 0));
  let put = 0;
  edges = edges.map((e, k) => { const s = put / 3; ep.set(edgePoints[k]!, put), put += edgePoints[k]!.length;
    return { ...e, start: s }; });
  const joinedResult: TessellationResult = { ...r, positions: positions.slice(0, 3 * used),
    indices: Uint32Array.from(indices), faces: outFaces, edges, edgePositions: ep,
    ...(normals ? { normals: normals.slice(0, 3 * used) } : {}) };
  // (Classes: each point moved or added, and each at a joined edge's point, made one with the points at it along the
  // edges it was joined on. A vertex both moved and at a joined point is listed twice: a union again changes nothing.)
  const touched = new Uint32Array(shifted.length + used);
  let next = 0;
  for (const i of shifted) touched[next++] = i;
  for (let i = n0; i < used; i++) touched[next++] = i;
  for (let i = 0; i < n0; i++) if (pointKey(joinedAt, at(i), false) >= 0) touched[next++] = i;
  const result = withSplit(joinedResult, splitAfterTouch(r, n0, joinedResult, touched.subarray(0, next),
    faceNeighbours(d)));
  const still = openEdges(d, result).open.sort((a, b) => a - b);
  for (const id of joined) if (still.includes(id)) skipped.set(id, 'stillOpen');
  return { result, joined: joined.filter((id) => !still.includes(id)), open: still, skipped, flips, culprits, visited };
}

/** The note for edges joined. */
export const joinedMessage = (edges: number[]): string => messageOf('mesh.joined', { edges });

/**
 * joinEdges on a result whose diagnostics say it's open along edges (openEdgesCount), its diagnostics made to say what
 * is left: the open-edge errors replaced by one for the edges still open, and a note of those joined. Others as they
 * are. Its triage records (TessellationResult.records), where it has them, get each face's edges still open
 * (crit-manifold, sewn: recordSewn); their other values stay the backend's mesh's, as shipped. `joined`, where the
 * caller has it: joinEdges of `r` at this deflection (zipJoin's), taken rather than joined again.
 */
export function joinResult(d: BrepData, r: TessellationResult, deflection: number, joined?: Joined):
  TessellationResult {
  // (The edges whose polylines the join made again, of the points it joined, are measured again: crit-edge-distance.)
  const sewn = (x: TessellationResult, open: readonly number[], rewritten: readonly number[] = []):
    TessellationResult => {
    if (!x.records) return x;
    const records = recordSewn(x.records, d, open, !!(x.edges && x.edgePositions), x);
    return { ...x, records: records.edges && rewritten.length
      ? { ...records, edges: recordEdgesAgain(records.edges, d, x, rewritten) } : records };
  };
  if (!openEdgesCount(r.diagnostics)) return sewn(r, []);
  const j = joined ?? joinEdges(d, r, deflection);
  if (!j.joined.length) return sewn(r, j.open);
  const diagnostics: Diagnostic[] = [coded('info', 'mesh.joined', { edges: j.joined }),
    ...r.diagnostics.filter((x) => !openEdgesCount([x]))];
  if (j.open.length) diagnostics.push(openEdgesError(j.open));
  return sewn({ ...j.result, diagnostics }, j.open, rewrittenEdges(j));
}

/** The edges whose polylines a join made again: those it joined, and those joined but still open. */
export function rewrittenEdges(j: Pick<Joined, 'joined' | 'skipped'>): number[] {
  const out = [...j.joined];
  for (const [id, why] of j.skipped) if (why === 'stillOpen') out.push(id);
  return out.sort((a, b) => a - b);
}
