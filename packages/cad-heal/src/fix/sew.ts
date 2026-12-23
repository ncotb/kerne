// edgeSew: faces that don't share their edges sewn where those edges lie on each other. A free edge (one use in the
// part) is sewn to another when both ends of each lie within the larger of their vertices' tolerances of the other's
// (either way round) and their midpoints within the larger of the two edges' tolerances, and when each is the other's
// only such candidate: an edge with several (three faces at one edge, a seam given as two edges beside a neighbour's)
// is left, and said, so sewing never makes an edge used three times. The pair becomes one edge (the lower row, its
// tolerance grown to the other's), the other's use moved onto it bare (its p-curve was in the other curve's
// parameter), their vertices merged (the cluster's lowest row, its tolerance grown to reach every merged point; a pair
// whose clusters would spread past their tolerances, or take both ends of an edge, collapsing it, left, said). Two
// edges of one face are never paired: a face narrower than its tolerance would be sewn onto itself.
//
// Sewing alone closes no shell where sources keep each face apart (a sheet body per face, or loose faces in no shell)
// and healing doesn't re-form shells, so it re-forms them where it sewed: the sheet bodies its sewn edges connect
// joined into one (the lowest row's, its id kept; the first item naming one of them names it, the others dropped, as
// each item is drawn once), loose faces it connects given a shell and sheet body of their own (ids left for
// withFreshIds; their unknown bounds inner where they have an outer one, as an advanced face's are), and their
// faces' shells re-formed by connectivity as
// cad-brep's rule 8 forms them, each closed exactly when every edge its faces use is used twice in it, a body of one
// closed shell a solid (rule 11). Closed shells it didn't touch stay as they are.
//
// Runs early, after segmentJoin and vertexSplit, on the source's edges: coincidentEdges merges a free edge into its
// neighbour in its own face, leaving its partner none (trj4_k1_top-tc-214 #5699's #4962), and the orientation fixes
// turn each open face alone; orientShells then orients the shells it makes. Again after coincidentEdges, trimOvershoot,
// cornerSplit and vertexOnEdge where the fixes since grew tolerances or gave edges new curves (index.ts), so the pairs
// they bring within reach are sewn in the same healing. Rows change; the result carries each row's given row, as
// coincidentEdges' does.

import { BODY_KIND, BOUND, type BrepData, ITEM_KIND, LOOP_KIND, ORIENTATION, rowCount, SHELL_KIND, writeBrep }
  from '@ncotb/cad-brep';
import { Geometry, type GeomModule } from '@ncotb/cad-geom';
import { edgeRange, tolerances } from '../measure.ts';
import { type CoincidentResult, Topo } from './coincident.ts';

/** One pair sewn, as said in the diagnostic (ids): the edge kept, the one sewn onto it, the larger of their ends' and
 * midpoints' gaps (mm) and the tolerance it's within. */
export interface Sewn {
  edge: number;
  other: number;
  gap: number;
  tolerance: number;
}

/** A body sewing joined others into (ids). */
export interface Joined {
  body: number;
  bodies: number[];
}

export type SewResult = Pick<CoincidentResult, 'model' | 'vertexFrom' | 'edgeFrom' | 'coedgeFrom' | 'faceFrom'> & {
  sewn: Sewn[];
  /** Free edges with several candidates, left (ids). */
  unsewn: number[];
  /** Pairs left because merging their vertices would spread a vertex past its tolerance (edge ids, each pair's). */
  apart: [number, number][];
  joined: Joined[];
  /** The bodies made of loose faces: each one's faces (ids). */
  made: number[][];
  /** The shells sewing re-formed, how many of them closed, and the bodies it made solids (ids, 0 for a made one). */
  shells: number;
  closed: number;
  solids: number;
};

const dist = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number) =>
  Math.hypot(a[i]! - b[j]!, a[i + 1]! - b[j + 1]!, a[i + 2]! - b[j + 2]!);

/** Union-find over n rows, the root of a set its lowest row. */
function sets(n: number) {
  const up = Int32Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    while (up[x] !== x) up[x] = up[up[x]!]!, x = up[x]!;
    return x;
  };
  const join = (a: number, b: number) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) ra < rb ? up[rb] = ra : up[ra] = rb;
  };
  return { find, join };
}

/** A candidate pair: free edges e < o, `fwd` where e's start is o's start, and their gap. */
interface Pair {
  e: number;
  o: number;
  fwd: boolean;
  gap: number;
  tol: number;
}

/** The free edges' pairs: each free edge's candidates by a sorted grid of their vertices' cells (no all-pairs). */
function candidates(g: Geometry, d: BrepData, free: number[], faceOf: Int32Array): Map<number, Pair[]> {
  const tol = tolerances(d), P = d.vertex.point;
  let cell = 0;
  for (const e of free) cell = Math.max(cell, tol.vertex(d.edge.start[e]!), tol.vertex(d.edge.end[e]!));
  // Each free edge's start, then end, by its cell; a candidate shares a cell or a neighbour with e's start.
  const n = 2 * free.length, cx = new Float64Array(n), cy = new Float64Array(n), cz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const e = free[i >> 1]!, v = i & 1 ? d.edge.end[e]! : d.edge.start[e]!;
    cx[i] = Math.floor(P[3 * v]! / cell), 
    cy[i] = Math.floor(P[3 * v + 1]! / cell), cz[i] = Math.floor(P[3 * v + 2]! / cell);
  }
  const cmp = (i: number, x: number, y: number, z: number) => cx[i]! - x || cy[i]! - y || cz[i]! - z;
  const order = Int32Array.from({ length: n }, (_, i) => i).sort((a, b) => cmp(a, cx[b]!, cy[b]!, cz[b]!) || a - b);
  const first = (x: number, y: number, z: number) => {
    let lo = 0, hi = n;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      cmp(order[m]!, x, y, z) < 0 ? lo = m + 1 : hi = m;
    }
    return lo;
  };
  const near = (a: number, b: number) => a === b || dist(P, 3 * a, P, 3 * b) <= Math.max(tol.vertex(a), tol.vertex(b));
  // The point a fraction f along an edge (from its start: edgeParams' t0 is at the start whatever the edge's sense).
  const along = (e: number, f: number) => {
    const r = edgeRange(g, e), c = d.edge.curve[e]!;
    const q = r && c >= 0 ? g.evalCurve(c, [r[0] + f * (r[1] - r[0])], 0) : undefined;
    return q && q.status === 'ok' && q.statuses[0] === 0 ? q.values : undefined;
  };
  const mids = new Map<number, Float64Array | undefined>();
  const mid = (e: number) => {
    if (!mids.has(e)) mids.set(e, along(e, 0.5));
    return mids.get(e);
  };
  const out = new Map<number, Pair[]>();
  for (let k = 0; k < free.length; k++) {
    const e = free[k]!, s = d.edge.start[e]!, t = d.edge.end[e]!, seen = new Set<number>();
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const x = cx[2 * k]! + dx, y = cy[2 * k]! + dy, z = cz[2 * k]! + dz;
      for (let m = first(x, y, z); m < n && cmp(order[m]!, x, y, z) === 0; m++) {
        const o = free[order[m]! >> 1]!;
        if (o === e || seen.has(o) || faceOf[o] === faceOf[e]) continue;
        seen.add(o);
        const os = d.edge.start[o]!, ot = d.edge.end[o]!;
        let fwd = near(s, os) && near(t, ot);
        const rev = near(s, ot) && near(t, os);
        if (!fwd && !rev) continue;
        const a = mid(e), b = mid(o), tm = Math.max(tol.edge(e), tol.edge(o));
        if (!a || !b) continue;
        let gm = dist(a, 0, b, 0);
        if (gm > tm) continue;
        if (fwd && rev) {
          // (Ends that match either way round (closed edges: a full circle's start is its end) can't say which way
          // o runs against e, and nor can a midpoint (a full circle's is opposite its start either way): the points a
          // quarter along say, e's against o's a quarter and three quarters along, the nearer taken.)
          const qa = along(e, 0.25), q1 = along(o, 0.25), q3 = along(o, 0.75);
          if (!qa || !q1 || !q3) continue;
          const d1 = dist(qa, 0, q1, 0), d3 = dist(qa, 0, q3, 0);
          if (Math.min(d1, d3) > tm) continue;
          fwd = d1 <= d3, gm = Math.max(gm, Math.min(d1, d3));
        }
        const [vs, vt] = fwd ? [os, ot] : [ot, os];
        const gap = Math.max(gm, dist(P, 3 * s, P, 3 * vs), dist(P, 3 * t, P, 3 * vt));
        const tv = Math.max(tol.vertex(s), tol.vertex(t), tol.vertex(os), tol.vertex(ot));
        (out.get(e) ?? out.set(e, []).get(e)!).push({ e: Math.min(e, o), o: Math.max(e, o), fwd, gap,
          tol: Math.max(tm, tv) });
      }
    }
  }
  return out;
}

/** edgeSew on a model: its free edges sewn and the shells they join re-formed, or undefined where none is sewn. */
export function sewEdges(module: GeomModule, d: BrepData, firstFreshId?: number): SewResult | undefined {
  const ne = rowCount(d, 'edge'), uses = new Int32Array(ne);
  for (let c = 0; c < rowCount(d, 'coedge'); c++) uses[d.coedge.edge[c]!]!++;
  const free: number[] = [];
  for (let e = 0; e < ne; e++) {
    if (uses[e] === 1 && d.edge.curve[e]! >= 0 && d.edge.start[e]! >= 0 && d.edge.end[e]! >= 0) free.push(e);
  }
  if (free.length < 2) return undefined;
  // Each free edge's face (its one use's).
  const faceOf = new Int32Array(ne).fill(-1);
  for (let f = 0; f < rowCount(d, 'face'); f++) {
    for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
      if (d.loop.kind[l] !== LOOP_KIND.edge) continue;
      for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) faceOf[d.coedge.edge[c]!] = f;
    }
  }
  const g = new Geometry(module, new Uint8Array(d.buffer));
  let cands: Map<number, Pair[]>;
  try {
    cands = candidates(g, d, free, faceOf);
  } finally {
    g.dispose();
  }
  // Each edge's only candidate, where its only candidate's only candidate is it.
  const unsewn = new Set<number>(), pairs: Pair[] = [];
  for (const [e, ps] of cands) {
    if (ps.length > 1) unsewn.add(e);
    else if (ps[0]!.e === e && cands.get(ps[0]!.o)?.length === 1) pairs.push(ps[0]!);
  }
  if (!pairs.length && !unsewn.size) return undefined;
  pairs.sort((a, b) => a.gap - b.gap || a.e - b.e);
  // Vertices merged pair by pair, the clusters' points within their tolerances of each other.
  const tol = tolerances(d), P = d.vertex.point, nv = rowCount(d, 'vertex'), vset = sets(nv);
  const members = new Map<number, number[]>(), of = (v: number) => members.get(v) ?? [v];
  const taken: Pair[] = [], apart: [number, number][] = [];
  // Each vertex's edges: a merge putting an edge's two vertices in one (an edge shorter than the tolerance collapsed,
  // shortEdgeCollapse's to do or not) is refused as one spreading past the tolerances is.
  const atFirst = new Int32Array(nv + 1), at = new Int32Array(2 * ne);
  for (let e = 0; e < ne; e++) {
    const s0 = d.edge.start[e]!, e0 = d.edge.end[e]!;
    if (s0 >= 0) atFirst[s0 + 1]!++;
    if (e0 >= 0 && e0 !== s0) atFirst[e0 + 1]!++;
  }
  for (let v = 0; v < nv; v++) atFirst[v + 1]! += atFirst[v]!;
  const fill = atFirst.slice(0, nv);
  for (let e = 0; e < ne; e++) {
    const s0 = d.edge.start[e]!, e0 = d.edge.end[e]!;
    if (s0 >= 0) at[fill[s0]!++] = e;
    if (e0 >= 0 && e0 !== s0) at[fill[e0]!++] = e;
  }
  for (const p of pairs) {
    const [os, ot] = p.fwd ? [d.edge.start[p.o]!, d.edge.end[p.o]!] : [d.edge.end[p.o]!, d.edge.start[p.o]!];
    const links: [number, number][] = [[d.edge.start[p.e]!, os], [d.edge.end[p.e]!, ot]];
    // The clusters the two links would make, checked before either is merged.
    const roots = new Map<number, Set<number>>();
    for (const [a, b] of links) {
      const ra = vset.find(a), rb = vset.find(b);
      const s = new Set([...roots.get(ra) ?? of(ra), ...roots.get(rb) ?? of(rb)]);
      for (const r of [ra, rb]) roots.set(r, s);
      for (const x of s) roots.set(vset.find(x), s);
    }
    const ok = [...new Set(roots.values())].every((s) => {
      const xs = [...s];
      return xs.every((u) => xs.every((w) => dist(P, 3 * u, P, 3 * w) <= Math.max(tol.vertex(u), tol.vertex(w))))
        && xs.every((u) => {
          for (let k = atFirst[u]!; k < atFirst[u + 1]!; k++) {
            const e = at[k]!, other = d.edge.start[e] === u ? d.edge.end[e]! : d.edge.start[e]!;
            if (other !== u && s.has(other)) return false;
          }
          return true;
        });
    });
    if (!ok) {
      apart.push([d.edge.id[p.e]!, d.edge.id[p.o]!]);
      continue;
    }
    for (const [a, b] of links) {
      const ra = vset.find(a), rb = vset.find(b);
      if (ra === rb) continue;
      const merged = [...of(ra), ...of(rb)];
      vset.join(ra, rb);
      members.delete(ra), members.delete(rb), members.set(vset.find(ra), merged);
    }
    taken.push(p);
  }
  if (!taken.length && !unsewn.size) return undefined;
  const said = { sewn: [] as Sewn[], unsewn: [...unsewn].sort((a, b) => a - b).map((e) => d.edge.id[e]!), apart };
  // Nothing sewn: the model as it is, its rows its own (said only).
  if (!taken.length) {
    const own = (t: 'vertex' | 'edge' | 'coedge' | 'face') => Int32Array.from({ length: rowCount(d, t) }, (_, i) => i);
    return { model: d, vertexFrom: own('vertex'), edgeFrom: own('edge'), coedgeFrom: own('coedge'),
      faceFrom: own('face'), ...said, joined: [], made: [], shells: 0, closed: 0, solids: 0 };
  }
  const t = new Topo(d, firstFreshId);
  for (const e of t.e) {
    if (e.start >= 0) e.start = vset.find(e.start);
    if (e.end >= 0) e.end = vset.find(e.end);
  }
  for (const l of t.l) if (l.kind !== LOOP_KIND.edge && l.vertex >= 0) l.vertex = vset.find(l.vertex);
  for (const [v, ms] of members) {
    const need = ms.reduce((m, u) => Math.max(m, dist(P, 3 * v, P, 3 * u) + (u === v ? 0 : tol.vertex(u))), 0);
    if (need > tol.vertex(v)) t.v[v]!.tol = need;
  }
  for (const p of taken) {
    const need = Math.max(tol.edge(p.e), tol.edge(p.o), p.gap);
    if (need > tol.edge(p.e)) t.e[p.e]!.tol = need;
    t.replace(p.o, p.e, p.fwd);
  }
  const w = t.write();
  said.sewn = taken.map((p) => ({ edge: d.edge.id[p.e]!, other: d.edge.id[p.o]!, gap: p.gap, tolerance: p.tol }));
  const base = { vertexFrom: w.vertexFrom, edgeFrom: w.edgeFrom, coedgeFrom: w.coedgeFrom, faceFrom: w.faceFrom,
    ...said };
  // The written model's rows: the sewn edges' (each a kept pair's e).
  const eTo = new Int32Array(ne).fill(-1);
  w.edgeFrom.forEach((g0, i) => { if (g0 >= 0) eTo[g0] = i; });
  const sewnRows = new Set(taken.map((p) => eTo[p.e]!));
  return { ...reshell(w.model, sewnRows), ...base };
}

/**
 * The shells and bodies of `m` re-formed where sewn edges (rows of `m`) join faces: the sheet bodies they connect
 * joined, the loose faces they connect given a body, those faces' open shells re-formed by connectivity.
 */
function reshell(m: BrepData, sewnRows: Set<number>): Pick<SewResult, 'model' | 'joined' | 'made' | 'shells'
  | 'closed' | 'solids'> {
  const nf = rowCount(m, 'face'), ns = rowCount(m, 'shell'), nb = rowCount(m, 'body');
  // Each face's coedges' edges, its shell and body (-1: loose).
  const faceEdges: number[][] = Array.from({ length: nf }, () => []);
  for (let f = 0; f < nf; f++) {
    for (let l = m.face.firstLoop[f]!; l < m.face.firstLoop[f]! + m.face.loopCount[f]!; l++) {
      if (m.loop.kind[l] !== LOOP_KIND.edge) continue;
      for (let c = m.loop.first[l]!; c < m.loop.first[l]! + m.loop.count[l]!; c++) {
        faceEdges[f]!.push(m.coedge.edge[c]!);
      }
    }
  }
  const shellOf = new Int32Array(nf).fill(-1), bodyOfShell = new Int32Array(ns).fill(-1);
  for (let s = 0; s < ns; s++) {
    for (let u = m.shell.first[s]!; u < m.shell.first[s]! + m.shell.count[s]!; u++) shellOf[m.faceUse.face[u]!] = s;
  }
  for (let b = 0; b < nb; b++) {
    if (m.body.kind[b] === BODY_KIND.wire) continue;
    for (let k = m.body.first[b]!; k < m.body.first[b]! + m.body.count[b]!; k++) bodyOfShell[m.member.ref[k]!] = b;
  }
  const bodyOf = (f: number) => shellOf[f]! >= 0 ? bodyOfShell[shellOf[f]!]! : -1;
  // Units: a body (row b), or a loose face (nb + f). Joined by sewn edges, and loose faces by any edge they share.
  const unit = (f: number) => bodyOf(f) >= 0 ? bodyOf(f) : nb + f;
  const u = sets(nb + nf), facesOfEdge = new Map<number, number[]>();
  for (let f = 0; f < nf; f++) {
    for (const e of faceEdges[f]!) (facesOfEdge.get(e) ?? facesOfEdge.set(e, []).get(e)!).push(f);
  }
  const touched = new Set<number>();
  for (const [e, fs] of facesOfEdge) {
    const loose = fs.filter((f) => bodyOf(f) < 0);
    if (sewnRows.has(e)) {
      for (const f of fs) touched.add(unit(f)), u.join(unit(fs[0]!), unit(f));
    } else if (loose.length > 1) for (const f of loose) u.join(unit(loose[0]!), unit(f));
  }
  const roots = new Set([...touched].map((x) => u.find(x)));
  // The groups sewing touched, by root, each its units.
  const groups = new Map<number, number[]>();
  for (let x = 0; x < nb + nf; x++) {
    if (x < nb && rowCount(m, 'body') && m.body.kind[x] === BODY_KIND.wire) continue;
    if (x >= nb && bodyOf(x - nb) >= 0) continue;
    const r = u.find(x);
    if (!roots.has(r)) continue;
    (groups.get(r) ?? groups.set(r, []).get(r)!).push(x);
  }
  // The new tables: shells re-formed in the groups (closed shells they hold kept), bodies joined or made.
  const keepShell = new Int32Array(ns).fill(1), bodyGone = new Int32Array(nb).fill(-1);
  const newShells: { faces: number[]; closed: boolean; declared: number; id: number }[] = [];
  const groupBody: { body: number; shells: number[]; kept: number[]; units: number[] }[] = [];
  const joined: Joined[] = [], made: number[][] = [];
  let closedCount = 0;
  for (const units of groups.values()) {
    const bodies = units.filter((x) => x < nb), loose = units.filter((x) => x >= nb).map((x) => x - nb);
    const faces: number[] = [...loose], kept: number[] = [];
    for (const b of bodies) {
      for (let k = m.body.first[b]!; k < m.body.first[b]! + m.body.count[b]!; k++) {
        const s = m.member.ref[k]!;
        if (m.shell.kind[s] === SHELL_KIND.closed) {
          kept.push(s);
          continue;
        }
        keepShell[s] = 0;
        for (let q = m.shell.first[s]!; q < m.shell.first[s]! + m.shell.count[s]!; q++) faces.push(m.faceUse.face[q]!);
      }
    }
    // The faces' shells by connectivity (any edge two of them use), each face in order of its row.
    faces.sort((a, b) => a - b);
    const inGroup = new Set(faces), fs = sets(nf);
    for (const f of faces) {
      for (const e of faceEdges[f]!) for (const o of facesOfEdge.get(e)!) if (inGroup.has(o)) fs.join(f, o);
    }
    const comps = new Map<number, number[]>();
    for (const f of faces) (comps.get(fs.find(f)) ?? comps.set(fs.find(f), []).get(fs.find(f))!).push(f);
    const shells: number[] = [];
    for (const cf of comps.values()) {
      const n = new Map<number, number>();
      // (As validateBrep reads rule 8: every edge used twice, once each way; else open, for orientShells to turn.)
      for (const f of cf) {
        for (let l = m.face.firstLoop[f]!; l < m.face.firstLoop[f]! + m.face.loopCount[f]!; l++) {
          if (m.loop.kind[l] !== LOOP_KIND.edge) continue;
          for (let c = m.loop.first[l]!; c < m.loop.first[l]! + m.loop.count[l]!; c++) {
            const e = m.coedge.edge[c]!, o = m.coedge.orientation[c]!;
            n.set(e, (n.get(e) ?? 0) + (o === ORIENTATION.forward ? 1 : o === ORIENTATION.reversed ? 1000 : 1e6));
          }
        }
      }
      const closed = [...n.values()].every((x) => x === 1001);
      if (closed) closedCount++;
      // Its id and declared kind the first given shell's its faces came from; loose faces' none (fresh), open.
      const from = cf.map((f) => shellOf[f]!).filter((s) => s >= 0).sort((a, b) => a - b)[0];
      shells.push(newShells.length);
      newShells.push({ faces: cf, closed, declared: from === undefined ? SHELL_KIND.open : m.shell.declared[from]!,
        id: from === undefined ? 0 : m.shell.id[from]! });
    }
    const body = bodies.reduce((a, b) => a < 0 || b < a ? b : a, -1);
    for (const b of bodies) if (b !== body) bodyGone[b] = body;
    if (bodies.length > 1) joined.push({ body: m.body.id[body]!, 
      bodies: bodies.filter((b) => b !== body).map((b) => m.body.id[b]!) });
    if (body < 0) made.push(faces.map((f) => m.face.id[f]!));
    groupBody.push({ body, shells, kept, units });
  }
  // Shells, numbered here: the kept ones in order, then the re-formed ones; their rows are written below in the order
  // the bodies' members first use them (then any no body uses), as BrepBuilder.finish orders shells, so the result is
  // canonical (a rebuild from JSON gives it back).
  const shellTo = new Int32Array(ns).fill(-1);
  const sh: { kind: number; declared: number; faces: ArrayLike<number>; id: number }[] = [];
  const pushShell = (kind: number, declared: number, faces: ArrayLike<number>, id: number) =>
    sh.push({ kind, declared, faces, id }) - 1;
  for (let s = 0; s < ns; s++) {
    if (!keepShell[s]) continue;
    shellTo[s] = pushShell(m.shell.kind[s]!, m.shell.declared[s]!,
      m.faceUse.face.subarray(m.shell.first[s]!, m.shell.first[s]! + m.shell.count[s]!), m.shell.id[s]!);
  }
  const newTo = newShells.map((x) => pushShell(x.closed ? SHELL_KIND.closed : SHELL_KIND.open, x.declared, x.faces,
    x.id));
  // Body rows: the kept ones in order (a joined body's members its closed shells, then its re-formed ones), the made
  // ones after; a body of one closed shell a solid, a solid staying one.
  const bd = { kind: [] as number[], declared: [] as number[], first: [] as number[], count: [] as number[],
    id: [] as number[] }, member: number[] = [], bodyTo = new Int32Array(nb).fill(-1);
  const byBody = new Map(groupBody.filter((x) => x.body >= 0).map((x) => [x.body, x]));
  let solids = 0;
  const pushBody = (kind: number, declared: number, members: number[], id: number, was: number) => {
    const k = kind !== BODY_KIND.wire && members.length === 1 && sh[members[0]!]!.kind === SHELL_KIND.closed
      ? BODY_KIND.solid : kind;
    if (k === BODY_KIND.solid && was !== BODY_KIND.solid) solids++;
    bd.kind.push(k), bd.declared.push(declared), bd.first.push(member.length), bd.count.push(members.length);
    bd.id.push(id);
    for (const x of members) member.push(x);
    return bd.kind.length - 1;
  };
  for (let b = 0; b < nb; b++) {
    if (bodyGone[b]! >= 0) continue;
    const refs = Array.from(m.member.ref.subarray(m.body.first[b]!, m.body.first[b]! + m.body.count[b]!));
    const gb = byBody.get(b);
    if (m.body.kind[b] === BODY_KIND.wire) {
      bodyTo[b] = pushBody(BODY_KIND.wire, m.body.declared[b]!, refs, m.body.id[b]!, BODY_KIND.wire);
      continue;
    }
    const members = gb ? [...gb.kept.map((s) => shellTo[s]!), ...gb.shells.map((i) => newTo[i]!)]
      : refs.map((s) => shellTo[s]!);
    bodyTo[b] = pushBody(m.body.kind[b]!, m.body.declared[b]!, members, m.body.id[b]!, m.body.kind[b]!);
  }
  for (const gb of groupBody) {
    if (gb.body >= 0) continue;
    pushBody(BODY_KIND.sheet, BODY_KIND.sheet, gb.shells.map((i) => newTo[i]!), 0, 0);
  }
  for (let b = 0; b < nb; b++) if (bodyGone[b]! >= 0) bodyTo[b] = bodyTo[bodyGone[b]!]!;
  // The shell rows in order of first use (a wire body's members are edges, not shells).
  const row = new Int32Array(sh.length).fill(-1), order: number[] = [];
  for (let b = 0; b < bd.kind.length; b++) {
    if (bd.kind[b] === BODY_KIND.wire) continue;
    for (let k = bd.first[b]!; k < bd.first[b]! + bd.count[b]!; k++) {
      if (row[member[k]!]! < 0) row[member[k]!] = order.push(member[k]!) - 1;
      member[k] = row[member[k]!]!;
    }
  }
  for (let i = 0; i < sh.length; i++) if (row[i]! < 0) row[i] = order.push(i) - 1;
  const shell = { kind: [] as number[], declared: [] as number[], first: [] as number[], count: [] as number[],
    id: [] as number[] }, faceUse: number[] = [];
  for (const i of order) {
    const x = sh[i]!;
    shell.kind.push(x.kind), shell.declared.push(x.declared), shell.first.push(faceUse.length);
    shell.count.push(x.faces.length), shell.id.push(x.id);
    for (let j = 0; j < x.faces.length; j++) faceUse.push(x.faces[j]!);
  }
  // Each item is drawn once (cad-brep's README, "Items"). Items naming a joined body name the body it joined, the first
  // kept, the others dropped; a face item whose face is now in a body's shell (a loose face sewn) is drawn by that
  // body: dropped where an item names the body, else made its item (its row kept), the body's first. An item that
  // held the id of the row it named holds its new row's (0 for a made body, given the body's at healing's exit:
  // cad-brep's withFreshIds), never the old one's, which the face still holds (validateBrep's duplicateId); an item
  // with an id of its own keeps it.
  const bodyOfFace = new Int32Array(nf).fill(-1);
  for (let b = 0; b < bd.kind.length; b++) {
    if (bd.kind[b] === BODY_KIND.wire) continue;
    for (let k = bd.first[b]!; k < bd.first[b]! + bd.count[b]!; k++) {
      for (const f of Array.from(sh[member[k]!]!.faces)) if (bodyOfFace[f]! < 0) bodyOfFace[f] = b;
    }
  }
  const named = new Uint8Array(bd.kind.length);
  for (let i = 0; i < m.item.kind.length; i++) {
    if (m.item.kind[i] === ITEM_KIND.body && m.item.ref[i]! >= 0) named[bodyTo[m.item.ref[i]!]!] = 1;
  }
  const item = { kind: [] as number[], ref: [] as number[], id: [] as number[] };
  const kept = new Uint8Array(bd.kind.length);
  for (let i = 0; i < m.item.kind.length; i++) {
    let kind = m.item.kind[i]!, ref = m.item.ref[i]!, id = m.item.id[i]!;
    if (kind === ITEM_KIND.body && ref >= 0) {
      const was = ref;
      ref = bodyTo[was]!;
      if (kept[ref]) continue;
      kept[ref] = 1;
      if (id === m.body.id[was]) id = bd.id[ref]!;
    } else if (kind === ITEM_KIND.face && ref >= 0 && bodyOfFace[ref]! >= 0) {
      const b = bodyOfFace[ref]!;
      if (named[b] || kept[b]) continue;
      if (id === m.face.id[ref]) id = bd.id[b]!;
      kind = ITEM_KIND.body, ref = b, kept[b] = 1;
    }
    item.kind.push(kind), item.ref.push(ref), item.id.push(id);
  }
  // A loose face now in a shell is an advanced face (written so: step-export), whose bounds besides its outer one are
  // inner (step-import's rule for advanced faces); a curve-bounded face's are unknown where its source said nothing.
  // Marked inner where it has an outer bound, so the model says what writing it says.
  let bound: Uint8Array | undefined;
  for (let f = 0; f < nf; f++) {
    if (shellOf[f]! >= 0 || bodyOfFace[f]! < 0) continue;
    const l0 = m.face.firstLoop[f]!, l1 = l0 + m.face.loopCount[f]!;
    let outer = false;
    for (let l = l0; l < l1; l++) if (m.loop.bound[l] === BOUND.outer) outer = true;
    if (!outer) continue;
    for (let l = l0; l < l1; l++) {
      if (m.loop.bound[l] !== BOUND.unknown) continue;
      bound ??= Uint8Array.from(m.loop.bound);
      bound[l] = BOUND.inner;
    }
  }
  const columns: Record<string, ArrayLike<number>> = {
    'shell.kind': shell.kind, 'shell.declared': shell.declared, 'shell.first': shell.first,
    'shell.count': shell.count, 'shell.id': shell.id, 'faceUse.face': faceUse, 'body.kind': bd.kind,
    'body.declared': bd.declared,
    'body.first': bd.first, 'body.count': bd.count, 'body.id': bd.id, 'member.ref': member, 'item.kind': item.kind,
    'item.ref': item.ref, 'item.id': item.id, ...(bound ? { 'loop.bound': bound } : {}),
  };
  // The copy table without the rows of ids the joins and re-formed shells dropped (validateBrep's copyWithoutRow).
  const held = new Set<number>();
  for (const t of ['curve', 'surface', 'vertex', 'edge', 'coedge', 'loop', 'face'] as const) {
    for (const x of m[t].id) if (x) held.add(x);
  }
  for (const ids of [shell.id, bd.id, item.id]) for (const x of ids) if (x) held.add(x);
  const copies: number[] = [];
  for (let k = 0; k < rowCount(m, 'copy'); k++) if (held.has(m.copy.id[k]!)) copies.push(k);
  if (copies.length !== rowCount(m, 'copy')) {
    const path: number[] = [], first: number[] = [];
    for (const k of copies) {
      first.push(path.length);
      for (let j = m.copy.first[k]!; j < m.copy.first[k]! + m.copy.count[k]!; j++) path.push(m.pool.copyPath[j]!);
    }
    Object.assign(columns, { 'copy.id': copies.map((k) => m.copy.id[k]!), 'copy.source': copies.map((k) =>
      m.copy.source[k]!), 'copy.first': first, 'copy.count': copies.map((k) => m.copy.count[k]!),
    'pool.copyPath': path });
  }
  const model = writeBrep((c) => columns[`${c.table}.${c.column}`]
    ?? (m as unknown as Record<string, Record<string, ArrayLike<number>>>)[c.table]![c.column]!);
  return { model, joined, made, shells: newShells.length, closed: closedCount, solids };
}
