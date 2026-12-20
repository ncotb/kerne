// The seam zip: a face whose mesh came from another backend than its neighbours' (the per-face fallback's composite)
// made to meet them where the exact join can't (join.ts: its corners off the edge's ends, its boundary leaving the
// edge, its splits turning thin triangles over). Along each run of its open edges (consecutive in a loop, each shared
// with one face meshed by the other backend, or with faces left without triangles), the face's triangles with a
// boundary segment along the run are dropped and the band they leave is triangulated again between the run's points
// (the edges' polylines, which the neighbours' meshes have exactly, never moved) and the dropped triangles' inner
// boundary, advancing along one side or the other by the triangle that faces the face's way (the shorter new edge
// where both do). Where that band isn't one strip along the run (the face's triangles span it
// to its other side) or the whole loop is open, a face of one loop is triangulated again from its loop's polylines
// alone. Only where the face's old boundary and the polylines lie within the deflection of each other, and every point
// of the dropped triangles within it of the new ones (near a vertex, within the vertex's tolerance), so the new
// triangles cover what the face's mesh covered, as close to its points.

import type { BrepData } from '@ncotb/cad-brep';
import { KeyIndex, pointKey } from './coincident.ts';
import { coded, messageOf } from './codes.ts';
import { InvariantError } from './errors.ts';
import { joinEdges, type Joined } from './join.ts';
import { edgeUsers, openEdges, openEdgesCount, openEdgesError } from './open-edges.ts';
import { NearestPoints, nearestOnPolyline, WithinBoxes } from './nearest.ts';
import { recordSewn } from './records.ts';
import { faceNeighbours, splitAfterTouch, withSplit } from './split.ts';
import type { Diagnostic } from './scene.ts';
import type { TessellationResult } from './tessellator.ts';

/** The width a zip holds to, times the deflection: the old boundary to the polylines, the old points to the new. */
export const ZIP_WIDTH = 1;
/**
 * A loop of a face zipped whole is split at two of its corners only where it has at most this many (a pair each tried,
 * so the work grows as their square).
 */
export const ZIP_SPLIT_CORNERS = 8;

/** Why a face's band (its open runs' strip) wasn't zipped. */
export type ZipBand = 'closedRun' | 'innerNotOnePath' | 'noTriangleFacing' | 'ringFacesNoWay';
const ZIP_BAND_WORDS: { readonly [B in ZipBand]: string } = { closedRun: 'a closed run',
  innerNotOnePath: 'its inner side not one path', noTriangleFacing: 'no triangle facing the face\'s way',
  ringFacesNoWay: 'a ring whose band faces no way throughout' };

const ZIP_SKIP_WORDS = {
  manyFaces: 'an open edge of three or more faces',
  notSharedAlone: 'an open edge not shared with the other backend\'s face alone',
  polylinesUnchained: 'polylines that don\'t chain',
  neighbourOffPolyline: 'its neighbour\'s mesh not on the polyline',
  boundaryOffPolylines: 'its boundary off the polylines by more than the width',
  noBoundaryAlongOpen: 'no boundary along an open edge',
  polylineOffBoundary: 'a polyline off its old boundary by more than the width',
  oldPointsOff: 'its old points off the new triangles by more than the width',
  trianglesOverlap: 'its triangles then overlapping',
  boundaryNotPolylines: 'its boundary then not its edges\' polylines',
} as const;

/**
 * Why a face wasn't zipped: a kind, or its band not zipped (and its loop neither), with why its band wasn't (none:
 * it had no closed run).
 */
export type ZipSkip = { kind: keyof typeof ZIP_SKIP_WORDS }
  | { kind: 'bandNotZipped' | 'neitherZipped'; band?: ZipBand };

/** A ZipSkip's words, for people: nothing reads them back. */
export function zipSkipWords(x: ZipSkip): string {
  if (x.kind !== 'bandNotZipped' && x.kind !== 'neitherZipped') return ZIP_SKIP_WORDS[x.kind];
  const band = 'band' in x && x.band ? ZIP_BAND_WORDS[x.band] : '';
  return x.kind === 'bandNotZipped' ? `its band not zipped (${band})`
    : `neither its band (${band}) nor its loop (no triangle facing the face's way) zipped`;
}

/** What zipFaces did to a result's faces, and why it left the rest. */
export interface Zipped {
  /** The result, zipped (`r` itself where nothing was). */
  result: TessellationResult;
  /** The edges zipped, by id: each was open and isn't. */
  zipped: number[];
  /** The faces zipped, by id. */
  faces: number[];
  /** The edges still open, by id (openEdges on the result). */
  open: number[];
  /** Why each face asked for with an open edge wasn't zipped, by id (zipSkipWords its words). */
  skipped: Map<number, ZipSkip>;
  /**
   * The open edges of three or more faces met (not a manifold in the model: left as they are, the faces with them not
   * zipped), by id, each with how far apart its polylines are where it has several (manyFacesGap).
   */
  manyFaces: { edge: number; polylines: number; gap: number }[];
}

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** A set of points' pairs (by their numbers), either way round. */
const pairs = () => new KeyIndex(2);
const pairIn = (s: KeyIndex, a: number, b: number) => (a < b ? s.get(a, b) : s.get(b, a));
const pairTo = (s: KeyIndex, a: number, b: number) => (a < b ? s.add(a, b) : s.add(b, a));

/** q's distance from polyline P. */
function project(P: readonly V3[], q: V3): { d: number } {
  if (P.length === 1) return { d: dist(P[0]!, q) };
  return { d: nearestOnPolyline(P, q)?.d ?? Infinity };
}

/** Segments' boxes, for WithinBoxes. */
function segmentBoxes(segs: readonly (readonly [V3, V3])[]): WithinBoxes {
  const b = new Float64Array(6 * segs.length);
  segs.forEach(([p, q], i) => {
    for (let c = 0; c < 3; c++) b[6 * i + c] = Math.min(p[c]!, q[c]!), b[6 * i + 3 + c] = Math.max(p[c]!, q[c]!);
  });
  return new WithinBoxes(b);
}

/** p's distance from triangle abc. */
function triDist(p: V3, a: V3, b: V3, c: V3): number {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return dist(p, a);
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return dist(p, b);
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return dist(p, c);
  const at = (s: number, u: V3, v: V3): V3 => [u[0] + s * v[0], u[1] + s * v[1], u[2] + s * v[2]];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return dist(p, at(d1 / (d1 - d3), a, ab));
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return dist(p, at(d2 / (d2 - d6), a, ac));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return dist(p, at((d4 - d3) / (d4 - d3 + d5 - d6), b, sub(c, b)));
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  return dist(p, [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w]);
}

/** A coedge of a face's loop: its edge's id, its polyline run from the coedge's start, and its vertices. */
interface Use { id: number; P: V3[] | undefined; kind: 'open' | 'free' | 'joined'; ends: { p: V3; tol: number }[] }
/** A run of a loop's open (and free) coedges: their polylines chained, open edges' ids. */
interface Run { uses: Use[]; A: V3[]; closed: boolean }

/** Triangles made from points (positions, or vertex indices of the result). */
type Corner = V3 | number;

/**
 * Zips the faces `faces` (by id) of the result along their open edges (openEdges), where each is shared with one face
 * not in `faces` whose mesh has the edge's polyline. `deflection` the request's linear deflection. A face is zipped
 * whole or not at all (said why): every open edge of it such, every one of its boundary segments along a joined edge
 * (that edge's polyline's points) or within the width of a run, every point of a run within the width of the face's
 * old boundary along it, every point of its dropped triangles within the width of the new ones, the new triangles
 * facing as its vertex normals (else the old triangles) say, its mesh then an oriented manifold whose boundary is only
 * its edges' polylines'. A result without edge polylines comes back as it is. `work`, where given, counts the old
 * points and triangles (and their trees' nodes) looked at for which way new triangles face.
 */
export function zipFaces(d: BrepData, r: TessellationResult, deflection: number, faces: ReadonlySet<number>,
  work?: { visited: number }): Zipped {
  const skipped = new Map<number, ZipSkip>();
  const many = new Map<number, { edge: number; polylines: number; gap: number }>();
  const manyFaces = () => [...many.values()].sort((a, b) => a.edge - b.edge);
  const none = (open: number[]): Zipped => ({ result: r, zipped: [], faces: [], open, skipped,
    manyFaces: manyFaces() });
  if (!r.edges || !r.edgePositions) return none([]);
  const open0 = openEdges(d, r).open;
  if (!open0.length) return none([]);
  const open = new Set(open0), users = edgeUsers(d);
  const width = ZIP_WIDTH * deflection, o = r.origin;
  let positions = Float32Array.from(r.positions);
  let normals = r.normals ? Float32Array.from(r.normals) : undefined;
  let used = positions.length / 3;
  const at = (i: number): V3 => [positions[3 * i]!, positions[3 * i + 1]!, positions[3 * i + 2]!];
  const nat = (i: number): V3 => [normals![3 * i]!, normals![3 * i + 1]!, normals![3 * i + 2]!];
  // Points by number (the same where their coordinates are), for sets and maps of them past a Map's limit.
  const points = new KeyIndex(6), kp = (p: V3) => pointKey(points, p);
  const key = (i: number) => kp(at(i));
  const add = (p: V3, n: V3 | undefined) => {
    if (3 * (used + 1) > positions.length) {
      const size = Math.max(3 * (used + 1), 2 * positions.length);
      const q = new Float32Array(size); q.set(positions.subarray(0, 3 * used)); positions = q;
      if (normals) { const m = new Float32Array(size); m.set(normals.subarray(0, 3 * used)); normals = m; }
    }
    positions.set(p, 3 * used);
    if (normals && n) normals.set(n, 3 * used);
    return used++;
  };
  const tris = new Map<number, number[]>();
  for (const f of r.faces) {
    if (f.entityId === null) continue;
    const t = tris.get(f.entityId) ?? tris.set(f.entityId, []).get(f.entityId)!;
    for (let k = f.start; k < f.start + f.count; k++) t.push(r.indices[k]!);
  }
  // Each edge's polyline (where it has exactly one with points), and all of them.
  const polyline = new Map<number, V3[] | null>(), polylines = new Map<number, V3[][]>();
  for (const e of r.edges) {
    if (e.entityId === null || e.count === 0) continue;
    const pts: V3[] = [];
    for (let i = 0; i < e.count; i++) {
      const j = 3 * (e.start + i);
      pts.push([r.edgePositions[j]!, r.edgePositions[j + 1]!, r.edgePositions[j + 2]!]);
    }
    polyline.set(e.entityId, polyline.has(e.entityId) ? null : pts);
    (polylines.get(e.entityId) ?? polylines.set(e.entityId, []).get(e.entityId)!).push(pts);
  }
  // A face's mesh edges by position (numbered in `keys`): how many of its triangles have each, and one of them (its
  // offset, its ends as that triangle runs).
  const meshEdges = (t: readonly number[]) => {
    const m = { keys: pairs(), n: [] as number[], a: [] as number[], b: [] as number[], tri: [] as number[] };
    for (let k = 0; k < t.length; k += 3) for (let j = 0; j < 3; j++) {
      const a = t[k + j]!, b = t[k + (j + 1) % 3]!, ka = key(a), kb = key(b);
      if (ka === kb) continue;
      const e = pairTo(m.keys, ka, kb);
      if (e < m.n.length) m.n[e]!++;
      else m.n.push(1), m.a.push(a), m.b.push(b), m.tri.push(k);
    }
    return m;
  };
  const vpoint = (v: number): V3 => [d.vertex.point[3 * v]! - o[0], d.vertex.point[3 * v + 1]! - o[1],
    d.vertex.point[3 * v + 2]! - o[2]];
  const vtol = (v: number) => { const t = d.vertex.tolerance[v]!; return Number.isFinite(t) ? t : 0; };
  const meshed = (f: number) => !!tris.get(f)?.length;
  const zipped: number[] = [], zippedFaces: number[] = [];

  for (const face of [...faces].sort((x, y) => x - y)) {
    const row = d.face.id.indexOf(face), t = tris.get(face);
    if (row < 0 || !t?.length) continue;
    // Its loops' coedges: open (its mesh without the edge's polyline, or open by openEdges: to be zipped against its
    // neighbour's), free (its mesh without the polyline, its other faces without triangles: no mesh to meet, only the
    // polyline), joined. (Its own mesh judged, not openEdges alone: an edge whose other face only the sliver fill
    // meshed can be left unjudged, or joined without its points.)
    const own = meshEdges(t).keys;
    const lacks = (P: readonly V3[]) => P.some((p, i) => i + 1 < P.length && kp(p) !== kp(P[i + 1]!)
      && pairIn(own, kp(p), kp(P[i + 1]!)) < 0);
    const loops: Use[][] = [];
    let bad: keyof typeof ZIP_SKIP_WORDS | undefined;
    for (let k = d.face.firstLoop[row]!, end = k + d.face.loopCount[row]!; k < end && !bad; k++) {
      if (d.loop.kind[k] !== 1) continue;
      const cs: Use[] = [];
      for (let j = d.loop.first[k]!, last = j + d.loop.count[k]!; j < last; j++) {
        const edge = d.coedge.edge[j]!, id = d.edge.id[edge]!, us = users.get(id) ?? [];
        const v0 = d.edge.start[edge]!, v1 = d.edge.end[edge]!;
        const [from, to] = d.coedge.orientation[j] !== 1 ? [v0, v1] : [v1, v0];
        let P = polyline.get(id) ?? undefined;
        // (Run from the coedge's start: the end nearer its start vertex first.)
        if (P && from >= 0 && dist(P[P.length - 1]!, vpoint(from)) < dist(P[0]!, vpoint(from))) P = [...P].reverse();
        else if (P && from < 0 && to >= 0 && dist(P[0]!, vpoint(to)) < dist(P[P.length - 1]!, vpoint(to))) {
          P = [...P].reverse();
        }
        const others = us.filter((x) => x !== face);
        let kind: Use['kind'] = 'joined';
        if (P && lacks(P) && others.length && others.every((x) => !meshed(x))) kind = 'free';
        else if (open.has(id) || (P && lacks(P))) {
          if (others.length > 1) {
            const Ps = polylines.get(id) ?? [];
            many.set(id, { edge: id, polylines: Ps.length, gap: manyFacesGap(Ps) });
            bad = 'manyFaces'; break;
          }
          if (others.length !== 1 || faces.has(others[0]!) || !P) { bad = 'notSharedAlone'; break; }
          kind = 'open';
        }
        cs.push({ id, P, kind, ends: [from, to].filter((v) => v >= 0).map((v) => ({ p: vpoint(v), tol: vtol(v) })) });
      }
      loops.push(cs);
    }
    if (bad) { skipped.set(face, { kind: bad }); continue; }
    if (!loops.flat().some((c) => c.kind === 'open')) continue;
    const fail = (x: ZipSkip) => { skipped.set(face, x); };
    // The runs: in each loop with an open coedge, the coedges open or free one after another (a loop all such, one
    // closed run from its first).
    const runs: Run[] = [];
    for (const cs of loops) {
      const n = cs.length, on = cs.map((c) => c.kind !== 'joined');
      if (!cs.some((c) => c.kind === 'open')) continue;
      const all = on.every(Boolean);
      const starts = all ? [0] : cs.flatMap((_, k) => (on[k] && !on[(k + n - 1) % n] ? [k] : []));
      for (const s of starts) {
        const run: Run = { uses: [], A: [], closed: all };
        for (let k = s, m = 0; m < n && on[k % n]; k++, m++) {
          const c = cs[k % n]!;
          // (Open and free coedges have polylines.)
          if (!c.P) throw new InvariantError('runNoPolyline', c.id);
          if (run.A.length && kp(run.A[run.A.length - 1]!) !== kp(c.P[0]!)) {
            bad = 'polylinesUnchained'; break;
          }
          for (const x of run.A.length ? c.P.slice(1) : c.P) run.A.push(x);
          run.uses.push(c);
        }
        if (bad) break;
        if (all && kp(run.A[0]!) !== kp(run.A[run.A.length - 1]!)) { bad = 'polylinesUnchained'; break; }
        if (run.uses.some((c) => c.kind === 'open')) runs.push(run);
      }
      if (bad) break;
    }
    if (bad) { fail({ kind: bad }); continue; }
    const vertices = (us: readonly Use[]) => us.flatMap((c) => c.ends);
    // The width at a point: the deflection's, or within a vertex's tolerance of it that tolerance.
    const wAt = (p: V3, vs: readonly { p: V3; tol: number }[]) => vs.reduce((m, v) => (dist(p, v.p) <= v.tol
      ? Math.max(m, v.tol) : m), width);
    // The neighbours' meshes along each open edge: with its polyline's segments, or, where the two meshes don't meet
    // (open by openEdges), a boundary within the width of every point of it (a neighbour meshed a hair off the
    // polyline: the face zipped to the polyline, the join closes the rest; ohmm-ap242 #1201's at 0.003 mm). Else
    // zipping this face can't close it, or (the meshes meeting off the polyline) would open it.
    const segsOf = new Map<number, { all: KeyIndex; rim: [V3, V3][]; near?: WithinBoxes }>();
    const meets = (c: Use) => {
      const g = users.get(c.id)!.find((x) => x !== face)!;
      if (!segsOf.has(g)) {
        const all = meshEdges(tris.get(g)!), rim: [V3, V3][] = [];
        for (let e = 0; e < all.n.length; e++) if (all.n[e] === 1) rim.push([at(all.a[e]!), at(all.b[e]!)]);
        segsOf.set(g, { all: all.keys, rim });
      }
      const s = segsOf.get(g)!;
      if (c.P!.every((p, i) => i + 1 === c.P!.length || kp(p) === kp(c.P![i + 1]!)
        || pairIn(s.all, kp(p), kp(c.P![i + 1]!)) >= 0)) return true;
      if (!open.has(c.id)) return false;
      // (The rim's segments within the width of each point: found in a tree of their boxes.)
      const near = s.near ??= segmentBoxes(s.rim);
      const v0 = near.visited;
      const all = c.P!.every((p) => {
        const w = wAt(p, c.ends);
        return near.some(p, w, (k) => project(s.rim[k]!, p).d <= w);
      });
      if (work) work.visited += near.visited - v0;
      return all;
    };
    if (runs.some((run) => run.uses.some((c) => c.kind === 'open' && !meets(c)))) {
      fail({ kind: 'neighbourOffPolyline' }); continue;
    }
    // Its boundary segments: along a joined edge (both ends that edge's polyline's points), else a run's (the
    // nearest, within the width).
    const me = meshEdges(t);
    const joinedPts = loops.flat().filter((c) => c.kind === 'joined' && c.P).map((c) => {
      const x = new KeyIndex(1);
      for (const p of c.P!) x.add(kp(p));
      return x;
    });
    const along = runs.map(() => [] as { a: number; b: number; tri: number }[]);
    for (let e = 0; e < me.n.length; e++) {
      if (me.n[e] !== 1) continue;
      const s = { a: me.a[e]!, b: me.b[e]!, tri: me.tri[e]! }, ka = key(s.a), kb = key(s.b);
      if (joinedPts.some((x) => x.get(ka) >= 0 && x.get(kb) >= 0)) continue;
      let best = -1, bd = Infinity;
      runs.forEach((run, k) => {
        const vs = vertices(run.uses), da = project(run.A, at(s.a)).d, db = project(run.A, at(s.b)).d;
        if (da <= wAt(at(s.a), vs) && db <= wAt(at(s.b), vs) && Math.max(da, db) < bd) {
          best = k; bd = Math.max(da, db);
        }
      });
      if (best < 0) { bad = 'boundaryOffPolylines'; break; }
      along[best]!.push(s);
    }
    if (bad) { fail({ kind: bad }); continue; }
    // Every point of a run within the width of the face's old boundary along it.
    for (let k = 0; k < runs.length && !bad; k++) {
      const run = runs[k]!, segs = along[k]!, vs = vertices(run.uses);
      if (!segs.length) { bad = 'noBoundaryAlongOpen'; break; }
      // (Whether some segment lies within the width: those near found in a tree of their boxes.)
      const ends = segs.map((x) => [at(x.a), at(x.b)] as [V3, V3]), near = segmentBoxes(ends);
      for (const p of run.A) {
        const w = wAt(p, vs);
        if (!near.some(p, w, (i) => project(ends[i]!, p).d <= w)) {
          bad = 'polylineOffBoundary'; break;
        }
      }
      if (work) work.visited += near.visited;
    }
    if (bad) { fail({ kind: bad }); continue; }
    const pos = (x: Corner): V3 => (typeof x === 'number' ? at(x) : x);
    // Which way a triangle should face: the face's vertex normals at its corners (a polyline point's its nearest old
    // point's), else the old triangle nearest it.
    const olds: number[] = [], oldSeen = new KeyIndex(1);
    for (const v of t) if (oldSeen.get(v) < 0) oldSeen.add(v), olds.push(v);
    // (The nearest old point, and old triangle by their centres, the first of equal distances; the first point where
    // its own distance isn't a number, the first triangle where none is a number below infinity.)
    let oldTree: NearestPoints | undefined, centreTree: NearestPoints | undefined;
    const nearOld = (p: V3) => {
      const first = dist(at(olds[0]!), p);
      if (first !== first) return olds[0]!;
      oldTree ??= new NearestPoints(olds.map(at));
      const i = oldTree.nearest(p);
      if (work) work.visited += oldTree.visited, oldTree.visited = 0;
      return olds[i < 0 ? 0 : i]!;
    };
    const refOf = (c: readonly Corner[]): V3 => {
      if (normals) {
        const n: V3 = [0, 0, 0];
        for (const x of c) {
          const m = nat(typeof x === 'number' ? x : nearOld(x));
          n[0] += m[0]; n[1] += m[1]; n[2] += m[2];
        }
        return n;
      }
      const p = c.map(pos), g: V3 = [0, 1, 2].map((x) => (p[0]![x]! + p[1]![x]! + p[2]![x]!) / 3) as V3;
      centreTree ??= new NearestPoints(Array.from({ length: t.length / 3 }, (_, k) => {
        const q = [0, 1, 2].map((x) => at(t[3 * k + x]!));
        return [0, 1, 2].map((x) => (q[0]![x]! + q[1]![x]! + q[2]![x]!) / 3) as V3;
      }));
      const i = centreTree.nearest(g), best = 3 * Math.max(0, i);
      if (work) work.visited += centreTree.visited, centreTree.visited = 0;
      const q = [0, 1, 2].map((x) => at(t[best + x]!));
      return cross(sub(q[1]!, q[0]!), sub(q[2]!, q[0]!));
    };
    const facing = (c: readonly Corner[]) => {
      const p = c.map(pos);
      return dot(cross(sub(p[1]!, p[0]!), sub(p[2]!, p[0]!)), refOf(c));
    };
    const flat = (c: readonly Corner[]) => {
      const [a, b, e] = c.map((x) => kp(pos(x)));
      return a === b || b === e || a === e;
    };
    // The band between two sides, each from the run's start to its end, zipped: at each step the triangle advancing
    // one side or the other that faces the way the face does (wound as made, or the other way throughout), of the two
    // the one with the shorter new edge. Undefined where neither does, either way. (Of no area where two corners are
    // one point: left out.)
    const zip = (sideA: readonly Corner[], sideB: readonly Corner[]): Corner[][] | undefined => {
      for (const s of [1, -1]) {
        const band: Corner[][] = [];
        let i = 0, j = 0, ok = true;
        while (ok && (i + 1 < sideA.length || j + 1 < sideB.length)) {
          const cA = i + 1 < sideA.length ? [sideA[i]!, sideA[i + 1]!, sideB[j]!] : undefined;
          const cB = j + 1 < sideB.length ? [sideA[i]!, sideB[j + 1]!, sideB[j]!] : undefined;
          const good = (c: Corner[] | undefined) => !!c && (flat(c) || s * facing(c) > 0);
          const gA = good(cA), gB = good(cB);
          // (Neither side on to its last point while the other has more than one to go: the face's end is fanned
          // from the points before it, not from a corner on its own line.)
          const lastA = i + 2 === sideA.length && j + 2 < sideB.length, lastB = j + 2 === sideB.length
            && i + 2 < sideA.length;
          const takeA = gA && (!gB || (lastB ? true : lastA ? false : dist(pos(sideA[i + 1]!), pos(sideB[j]!))
            <= dist(pos(sideA[i]!), pos(sideB[j + 1]!))));
          if (takeA) { band.push(cA!); i++; } else if (gB) { band.push(cB!); j++; } else ok = false;
        }
        if (ok) return band.filter((c) => !flat(c)).map((c) => (s > 0 ? c : [c[0]!, c[2]!, c[1]!]));
      }
      return undefined;
    };
    // A closed loop's points (`corners` the indices where one coedge's polyline meets the next) split where farthest
    // from its start, both halves run from the start, and zipped; where those halves don't zip, split at two of its
    // corners instead (a loop of at most ZIP_SPLIT_CORNERS), of the splits whose halves zip the one whose longest new
    // edge is shortest. (A strip's right split pairs its two long sides; a wrong one pairs a side with an end, its
    // triangles reaching across the end along the strip. The farthest point fails where the strip curls: on a helix
    // it isn't the other end. The area and the triangle count don't tell the splits apart, nor the edges' total
    // length by much: LMP1 #172490's thread, 263.343 mm^2 and 11,735 triangles either way, 9,156 against 9,178 mm,
    // the longest edge 0.338 against 1.008 mm.)
    const zipLoop = (L: readonly V3[], corners: readonly number[]) => {
      let far = 0;
      L.forEach((p, i) => { if (dist(p, L[0]!) > dist(L[far]!, L[0]!)) far = i; });
      const z = far ? zip(L.slice(0, far + 1), [L[0]!, ...L.slice(far).reverse()]) : undefined;
      if (z || corners.length < 2 || corners.length > ZIP_SPLIT_CORNERS) return z;
      let best: Corner[][] | undefined, bestEdge = Infinity;
      for (let x = 0; x < corners.length; x++) for (let y = x + 1; y < corners.length; y++) {
        const i = corners[x]!, j = corners[y]!;
        const zz = zip(L.slice(i, j + 1), [...L.slice(j), ...L.slice(0, i + 1)].reverse());
        if (!zz) continue;
        let longest = 0;
        for (const c of zz) {
          const p = c.map(pos);
          longest = Math.max(longest, dist(p[0]!, p[1]!), dist(p[1]!, p[2]!), dist(p[2]!, p[0]!));
        }
        if (longest < bestEdge) { best = zz; bestEdge = longest; }
      }
      return best;
    };
    // The bands, run by run: the dropped triangles' boundary not along the run as one path, from near its start.
    // (Each triangle's mark by its first corner's place in `t`, and the triangles in the order first marked.)
    const drop = new Uint8Array(t.length), dropOrder: number[] = [];
    for (const segs of along) for (const s of segs) if (!drop[s.tri]) drop[s.tri] = 1, dropOrder.push(s.tri);
    // (A closed run: the whole loop, from its polylines alone, below.)
    let made: Corner[][] | undefined = runs.some((x) => x.closed) ? undefined : [];
    let band: ZipBand | undefined = runs.some((x) => x.closed) ? 'closedRun' : undefined;
    for (let k = 0; k < runs.length && made; k++) {
      const run = runs[k]!, segs = along[k]!;
      const runSegs = pairs();
      for (const s of segs) pairTo(runSegs, key(s.a), key(s.b));
      const mine: number[] = [];
      for (const s of segs) mine.push(t[s.tri]!, t[s.tri + 1]!, t[s.tri + 2]!);
      const inner: [number, number][] = [];
      const me2 = meshEdges(mine);
      for (let e = 0; e < me2.n.length; e++) {
        const c = { a: me2.a[e]!, b: me2.b[e]!, tri: me2.tri[e]! };
        if (me2.n[e] !== 1 || pairIn(runSegs, key(c.a), key(c.b)) >= 0) continue;
        const j = [0, 1, 2].find((x) => mine[c.tri + x] === c.a)!;
        inner.push(mine[c.tri + (j + 1) % 3] === c.b ? [c.a, c.b] : [c.b, c.a]);
      }
      // (Each point's segment out of it, by the point's number in `from`; the points segments go into.)
      const from = new KeyIndex(1), next: [number, number][] = [], into = new KeyIndex(1);
      let path = inner.length > 0;
      for (const s of inner) {
        const k = key(s[0]);
        if (from.get(k) >= 0) path = false;
        next[from.add(k)] = s;
        into.add(key(s[1]));
      }
      const heads = inner.filter((s) => into.get(key(s[0])) < 0);
      if (!path || heads.length !== 1) { made = undefined; band = 'innerNotOnePath'; break; }
      const B: number[] = [heads[0]![0]];
      for (let s: [number, number] | undefined = heads[0], n = 0; s && n <= inner.length; n++) {
        B.push(s[1]);
        const k = from.get(key(s[1]));
        s = k < 0 ? undefined : next[k];
      }
      if (B.length !== inner.length + 1) { made = undefined; band = 'innerNotOnePath'; break; }
      const A0 = run.A[0]!, A1 = run.A[run.A.length - 1]!, b0 = at(B[0]!), b1 = at(B[B.length - 1]!);
      if (dist(b0, A0) + dist(b1, A1) > dist(b0, A1) + dist(b1, A0)) B.reverse();
      const zipped1 = zip(run.A, B);
      if (!zipped1) { made = undefined; band = 'noTriangleFacing'; break; }
      for (const x of zipped1) made.push(x);
    }
    let keep: number[] = [];
    let dropped = dropOrder;
    let vs = vertices(runs.flatMap((x) => x.uses));
    if (made) {
      for (let k = 0; k < t.length; k += 3) if (!drop[k]) keep.push(t[k]!, t[k + 1]!, t[k + 2]!);
    }
    // Else a ring (two loops, each one closed run): the band between the loops' polylines, from their nearest points,
    // the second the way whose point a quarter round lies nearer the first's (ohmm-ap242 #1201's four bands between
    // two circles, SMLib's, whose loops' polylines tess-kerne's neighbours have).
    if (!made && loops.length === 2 && runs.length === 2 && runs.every((x) => x.closed)) {
      const A = runs[0]!.A, ring = runs[1]!.A.slice(0, -1), A0 = A[0]!;
      let m = 0;
      ring.forEach((p, k) => { if (dist(p, A0) < dist(ring[m]!, A0)) m = k; });
      const fwd = [...ring.slice(m), ...ring.slice(0, m), ring[m]!], back = [...fwd].reverse();
      const qa = A[Math.floor(A.length / 4)]!, q = Math.floor(fwd.length / 4);
      made = zip(A, dist(fwd[q]!, qa) <= dist(back[q]!, qa) ? fwd : back);
      if (made) {
        keep = [];
        dropped = [];
        for (let k = 0; k < t.length; k += 3) dropped.push(k);
        vs = vertices(loops.flat());
      } else band = 'ringFacesNoWay';
    }
    // Else a face of one loop, again from its loop's polylines alone.
    if (!made) {
      if (loops.length !== 1 || loops[0]!.some((c) => !c.P)) {
        fail({ kind: 'bandNotZipped', ...(band ? { band } : {}) }); continue;
      }
      const L: V3[] = [], corners: number[] = [];
      for (const c of loops[0]!) {
        if (L.length && kp(L[L.length - 1]!) !== kp(c.P![0]!)) { bad = 'polylinesUnchained'; break; }
        if (!corners.length || corners[corners.length - 1] !== Math.max(L.length - 1, 0)) {
          corners.push(Math.max(L.length - 1, 0));
        }
        for (const x of L.length ? c.P!.slice(1) : c.P!) L.push(x);
      }
      if (bad || kp(L[0]!) !== kp(L[L.length - 1]!)) { fail({ kind: 'polylinesUnchained' }); continue; }
      made = zipLoop(L.slice(0, -1), corners.filter((i) => i < L.length - 1));
      if (!made) {
        fail({ kind: 'neitherZipped', ...(band ? { band } : {}) });
        continue;
      }
      keep = [];
      dropped = [];
      for (let k = 0; k < t.length; k += 3) dropped.push(k);
      vs = vertices(loops[0]!);
    }
    // Every point of the dropped triangles within the width of the new ones.
    const newTris = made.map((c) => c.map(pos) as [V3, V3, V3]);
    // (Each position once: the last vertex there.)
    const oldAt = new KeyIndex(1), oldPts: number[] = [];
    for (const k of dropped) for (let j = 0; j < 3; j++) oldPts[oldAt.add(key(t[k + j]!))] = t[k + j]!;
    // (A point is off where every new triangle's distance is a number beyond the width there. The triangles near
    // found in a tree of their boxes; those whose distance may not be a number, of no area to rounding or with a
    // coordinate not finite, tried for every point.)
    const boxes = new Float64Array(6 * newTris.length), always: number[] = [];
    newTris.forEach(([a, b, c], i) => {
      for (let x = 0; x < 3; x++) {
        boxes[6 * i + x] = Math.min(a[x]!, b[x]!, c[x]!), boxes[6 * i + 3 + x] = Math.max(a[x]!, b[x]!, c[x]!);
      }
      const ab = sub(b, a), ac = sub(c, a), l = dot(ab, ab) * dot(ac, ac), g = l - dot(ab, ac) ** 2;
      if (!(g > 1e-9 * l) || ![...a, ...b, ...c].every(Number.isFinite)) always.push(i);
    });
    const near = new WithinBoxes(boxes);
    const within = (p: V3, w: number) => (i: number) => {
      const [a, b, c] = newTris[i]!;
      return !(triDist(p, a, b, c) > w);
    };
    let off = false;
    for (const i of oldPts) {
      const p = at(i), w = wAt(p, vs), ok = within(p, w);
      if (work) work.visited += always.length;
      if (!always.some(ok) && !near.some(p, w, ok)) { off = true; break; }
    }
    if (work) work.visited += near.visited;
    if (off) { fail({ kind: 'oldPointsOff' }); continue; }
    // New vertices for the polylines' points (each its nearest old point's normal).
    const freshAt = new KeyIndex(1), fresh: number[] = [];
    const vertex = (x: Corner) => {
      if (typeof x === 'number') return x;
      const s = freshAt.add(kp(x));
      if (s === fresh.length) fresh.push(add(x, normals ? nat(nearOld(x)) : undefined));
      return fresh[s]!;
    };
    const now = [...keep];
    for (const c of made) for (const x of c) now.push(vertex(x));
    // An oriented manifold then: each mesh edge in at most two of its triangles, run opposite ways.
    // (Each edge's ways so far: 1 from its lower point's number, 2 from the higher's.)
    const runs2 = pairs(), ways: number[] = [];
    let crossed = false;
    for (let k = 0; k < now.length && !crossed; k += 3) for (let j = 0; j < 3; j++) {
      const ka = kp(pos(now[k + j]!)), kb = kp(pos(now[k + (j + 1) % 3]!));
      if (ka === kb) continue;
      const s2 = pairTo(runs2, ka, kb), way = ka < kb ? 1 : 2, w0 = ways[s2] ?? 0;
      if (w0 & way || w0 === 3) { crossed = true; break; }
      ways[s2] = w0 | way;
    }
    if (crossed) { fail({ kind: 'trianglesOverlap' }); continue; }
    // Its boundary then: only its edges' polylines' segments.
    const on = pairs();
    for (const c of loops.flat()) if (c.P) c.P.forEach((p, i) => { if (i + 1 < c.P!.length) pairTo(on, kp(p),
      kp(c.P![i + 1]!)); });
    const then = meshEdges(now);
    if (then.n.some((n, e) => n === 1 && pairIn(on, key(then.a[e]!), key(then.b[e]!)) < 0)) {
      fail({ kind: 'boundaryNotPolylines' }); continue;
    }
    tris.set(face, now);
    zippedFaces.push(face);
    for (const run of runs) for (const c of run.uses) if (c.kind === 'open') zipped.push(c.id);
  }
  if (!zippedFaces.length) return none(open0);
  const indices: number[] = [], outFaces: TessellationResult['faces'] = [], seen = new Set<number>();
  for (const f of r.faces) {
    if (f.entityId !== null && seen.has(f.entityId)) continue;
    const t = f.entityId === null ? Array.from(r.indices.subarray(f.start, f.start + f.count)) : tris.get(f.entityId)!;
    if (f.entityId !== null) seen.add(f.entityId);
    outFaces.push({ ...f, start: indices.length, count: t.length });
    for (const i of t) indices.push(i);
  }
  const zippedResult: TessellationResult = { ...r, positions: positions.slice(0, 3 * used),
    indices: Uint32Array.from(indices), faces: outFaces, ...(normals ? { normals: normals.slice(0, 3 * used) } : {}) };
  // (Classes: each point added made one with the points at it in its face's neighbours.)
  const n0 = r.positions.length / 3;
  const result = withSplit(zippedResult, splitAfterTouch(r, n0, zippedResult,
    Uint32Array.from({ length: used - n0 }, (_, k) => n0 + k), faceNeighbours(d)));
  const still = openEdges(d, result).open;
  return { result, zipped: zipped.filter((id) => !still.includes(id)), faces: zippedFaces, open: still, skipped,
    manyFaces: manyFaces() };
}

/** How far apart an edge's polylines are: the farthest any point of one lies from another (0 for fewer than two). */
export function manyFacesGap(Ps: readonly (readonly V3[])[]): number {
  let m = 0;
  for (const P of Ps) for (const Q of Ps) if (P !== Q) for (const p of P) m = Math.max(m, project(Q, p).d);
  return m;
}

/** The note for open edges of three or more faces, which the zip leaves to the join. */
export const manyFacesMessage = (edges: Zipped['manyFaces']): string => messageOf('mesh.manyFaces', { edges });

/** The note for edges zipped. */
export const zippedMessage = (edges: number[], faces: number[]): string => messageOf('mesh.zipped', { edges, faces });

/**
 * zipFaces on a result whose diagnostics say it's open along edges (openEdgesCount), before it's joined: of `faces`,
 * those with an edge the exact join would leave open (joinEdges), zipped along every edge of theirs whose polyline
 * their mesh lacks (so the join never moves their points first). Its diagnostics made to say what is left: the
 * open-edge errors replaced by one for the edges still open, and a note of those zipped. Its triage records get each
 * face's edges still open (recordSewn).
 */
export function zipResult(d: BrepData, r: TessellationResult, deflection: number, faces: ReadonlySet<number>):
  TessellationResult {
  return zipJoin(d, r, deflection, faces).result;
}

/**
 * zipResult, and where it comes back with `r`'s mesh (`r` itself, or with the note of edges of three or more faces)
 * having joined it to see what the join leaves open, that join (joinEdges of `r`), for joinResult to take rather than
 * joining `r` again.
 */
export function zipJoin(d: BrepData, r: TessellationResult, deflection: number, faces: ReadonlySet<number>):
  { result: TessellationResult; joined?: Joined } {
  if (!faces.size || !openEdgesCount(r.diagnostics)) return { result: r };
  const users = edgeUsers(d), need = new Set<number>(), joined = joinEdges(d, r, deflection);
  for (const e of joined.open) for (const f of users.get(e) ?? []) if (faces.has(f)) need.add(f);
  if (!need.size) return { result: r, joined };
  const z = zipFaces(d, r, deflection, need);
  const many: Diagnostic[] = z.manyFaces.length ? [coded('info', 'mesh.manyFaces', { edges: z.manyFaces })] : [];
  // (Nothing zipped: the result's mesh as it was, so the join made of it still holds.)
  if (!z.zipped.length) return { result: many.length ? { ...r, diagnostics: [...r.diagnostics, ...many] } : r, joined };
  const diagnostics: Diagnostic[] = [coded('info', 'mesh.zipped', { edges: z.zipped, faces: z.faces }), ...many,
    ...r.diagnostics.filter((x) => !openEdgesCount([x]))];
  if (z.open.length) diagnostics.push(openEdgesError(z.open));
  const out = { ...z.result, diagnostics };
  return { result: out.records ? { ...out, records: recordSewn(out.records, d, z.open, true, out) } : out };
}
