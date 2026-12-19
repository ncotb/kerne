// finDrop: a fin of no thickness still joined to its shell, dropped. A plate thinner than the part's tolerance, two
// opposite faces joined by rim faces as narrow as the plate is thick, has its rims removed by sliverCollapse, which
// leaves its two faces back to back on the same edges: a fin, both faces meshing the same polygon. flatPieceDrop takes
// such a pair only where it has come off the shell; a fin is still joined to the rest of it along its root, each of
// its two faces through edges of its own there (the plate's two sides, apart by its thickness).
//
// Recognised by topology and geometry alone: two faces of one shell sharing an edge, used once each way by them (the
// rim), each lying, at a grid of points inside its loops, within the tolerance of a point inside the other whose
// normal is opposite (flat.ts' onOpposites), and each with edges of its own the other doesn't use (the root; none
// would be a detached piece, flatPieceDrop's). The root's edges pair up, one of each face's, each pair coincident: its
// ends at vertices within the tolerance of each other, its curves within the tolerance of each other along their
// length. Where they don't, the fin is left (said, with why).
//
// Dropped: both faces removed; the second face's root vertices merged into the first's (their tolerances grown to
// reach them) and every other use of each of its root edges made a use of its pair's (as coincidentEdges merges: bare,
// the pair's tolerance grown to cover it), so the shell is closed along the root where the fin was; a loop that runs
// out along a root edge and back (a notch the fin stood in) loses that spike, and a face left with nothing but edges
// it runs there and back (a band round a hole through the fin, as narrow as the fin is thick) is removed too. The
// rim's edges, used by nothing else, go with the faces. Refused where it would remove a face an item names or leave a
// shell with no faces, or where a merged vertex would move a remaining edge's end by more than MOVE_PART of its
// length.
//
// Runs after sliverCollapse (which makes fins), before the curves' fixes, so they measure the merged edges and project
// the bare uses. Rows are removed and renumbered; the result carries each row's given row, as coincidentEdges' does.

import { type BrepData, ITEM_KIND, LOOP_KIND, ORIENTATION, rowCount } from '@ncotb/cad-brep';
import { Geometry, type GeomModule } from '@ncotb/cad-geom';
import type { FinLeftWhy } from '@ncotb/cad-scene';
import { tolerances } from '../measure.ts';
import { type CoincidentResult, Topo } from './coincident.ts';
import { type FaceSamples, onOpposites, samples } from './flat.ts';
import { dist, MOVE_PART, sampled, toPolyline } from './sliver.ts';
import { GROWTH } from './tolerance.ts';

/** A fin dropped, as said in the diagnostic (ids). */
export interface Fin {
  /** Its two faces, the first the one whose root edges are kept. */
  faces: [number, number];
  /** The root's edge pairs merged: the kept edge, then the merged one. */
  root: [number, number][];
  /** Faces left with nothing but edges run there and back, removed with it. */
  bands: number[];
  /** The farthest the root's pairs lie apart, and the farthest a remaining edge's end moved (mm). */
  width: number;
  moved: number;
  tolerance: number;
}

export interface FinLeft { faces: [number, number]; why: FinLeftWhy }

export type FinResult = Pick<CoincidentResult, 'model' | 'vertexFrom' | 'edgeFrom' | 'coedgeFrom' | 'faceFrom'>
  & { fins: Fin[]; left: FinLeft[] };

/** Samples along a root edge (its pair's are twice as many, as a polyline). */
const SAMPLES = 32;

/**
 * Whether the point at `at` in `p` lies farther than `tol` from `box` (x lo, x hi, y lo, y hi, z lo, z hi, as
 * cad-geom's Boxes), along any axis.
 */
export function offBox(box: ArrayLike<number>, p: ArrayLike<number>, at: number, tol: number): boolean {
  for (let j = 0; j < 3; j++) {
    const x = p[at + j]!;
    if (box[2 * j]! - x > tol || x - box[2 * j + 1]! > tol) return true;
  }
  return false;
}

/**
 * Work done, for the growth tests: coedges walked making faces' edge sets, points projected onto a surface, points
 * found off a surface by its box alone (not projected), faces sampled, loops visited by the edits.
 */
export const finWork = { setVisits: 0, projected: 0, boxed: 0, sampled: 0, loopVisits: 0 };

/**
 * finDrop's edits of a Topo, which nothing else edits meanwhile, by indexes made once: each edge's coedges, each
 * coedge's loop and whether it's still in it, each loop's face, each vertex's edges and vertex loops. So a fin's
 * edits visit the rows it touches, not the model; despike and uses answer as Topo's do.
 */
class Edits {
  readonly t: Topo;
  private readonly byEdge: number[][];
  private readonly loopOf: Int32Array;
  private readonly live: Uint8Array;
  private readonly faceOf: Int32Array;
  private readonly edgesAt: number[][];
  private readonly vertexLoopsAt: number[][];
  /** Faces whose loops were emptied since the last despike (Topo's despike filters every face's loops). */
  private readonly emptied = new Set<number>();
  private filtered = false;

  constructor(t: Topo) {
    this.t = t;
    this.byEdge = t.e.map(() => []);
    t.c.forEach((x, c) => { if (x.edge >= 0) this.byEdge[x.edge]!.push(c); });
    this.loopOf = new Int32Array(t.c.length).fill(-1), this.live = new Uint8Array(t.c.length);
    t.l.forEach((l, li) => { for (const c of l.coedges) this.loopOf[c] = li, this.live[c] = 1; });
    this.faceOf = new Int32Array(t.l.length).fill(-1);
    t.f.forEach((f, fi) => { for (const l of f.loops) this.faceOf[l] = fi; });
    this.edgesAt = t.v.map(() => []), this.vertexLoopsAt = t.v.map(() => []);
    t.e.forEach((x, e) => {
      if (x.start >= 0) this.edgesAt[x.start]!.push(e);
      if (x.end >= 0 && x.end !== x.start) this.edgesAt[x.end]!.push(e);
    });
    t.l.forEach((l, li) => { if (l.kind !== LOOP_KIND.edge && l.vertex >= 0) this.vertexLoopsAt[l.vertex]!.push(li); });
  }

  /** The face's loops emptied. */
  empty(f: number): void {
    for (const l of this.t.f[f]!.loops) {
      finWork.loopVisits++;
      for (const c of this.t.l[l]!.coedges) this.live[c] = 0;
      this.t.l[l]!.coedges = [];
    }
    this.emptied.add(f);
  }

  /** Vertex v merged into w: every edge end and vertex loop at v put at w. */
  merge(v: number, w: number): void {
    for (const e of this.edgesAt[v]!) {
      const x = this.t.e[e]!;
      if (x.start === v) x.start = w;
      if (x.end === v) x.end = w;
      this.edgesAt[w]!.push(e);
    }
    for (const l of this.vertexLoopsAt[v]!) this.t.l[l]!.vertex = w, this.vertexLoopsAt[w]!.push(l);
    this.edgesAt[v] = [], this.vertexLoopsAt[v] = [];
  }

  /** Each use of `from` (in a loop or not) a bare use of `to`, reversed where `flip`. */
  reassign(from: number, to: number, flip: boolean): void {
    for (const c of this.byEdge[from]!) {
      const x = this.t.c[c]!;
      x.edge = to, x.pcurve = -1, x.range = [NaN, NaN];
      if (flip) x.orientation = x.orientation === ORIENTATION.reversed ? ORIENTATION.forward : ORIENTATION.reversed;
      this.byEdge[to]!.push(c);
    }
    this.byEdge[from] = [];
  }

  /** The edge's uses in loops. */
  uses(e: number): number {
    let n = 0;
    for (const c of this.byEdge[e]!) n += this.live[c]!;
    return n;
  }

  /** As Topo's despike: each loop's consecutive uses of e there and back removed (repeatedly); loops left empty
   * removed from their faces, faces left with none removed; e dead if unused. */
  despike(e: number): void {
    const t = this.t, loops = new Set<number>();
    for (const c of this.byEdge[e]!) if (this.live[c]) loops.add(this.loopOf[c]!);
    for (const li of loops) {
      finWork.loopVisits++;
      const cs = t.l[li]!.coedges;
      let again = cs.length > 0;
      while (again && cs.length) {
        again = false;
        for (let k = 0; k < cs.length; k++) {
          const a = t.c[cs[k]!]!, b = t.c[cs[(k + 1) % cs.length]!]!;
          if (cs.length > 1 && a.edge === e && b.edge === e && a.orientation !== b.orientation) {
            if (k + 1 < cs.length) this.live[cs[k]!] = 0, this.live[cs[k + 1]!] = 0, cs.splice(k, 2);
            else this.live[cs[k]!] = 0, this.live[cs[0]!] = 0, cs.splice(k, 1), cs.splice(0, 1);
            again = true;
            break;
          }
        }
      }
    }
    // (The first time, every face, as Topo's; after, the faces whose loops changed since.)
    const faces = this.filtered ? new Set([...this.emptied, ...[...loops].map((l) => this.faceOf[l]!)])
      : new Set(t.f.keys());
    this.filtered = true, this.emptied.clear();
    for (const f of faces) {
      if (f < 0) continue;
      const face = t.f[f]!;
      finWork.loopVisits += face.loops.length;
      face.loops = face.loops.filter((l) => t.l[l]!.kind !== LOOP_KIND.edge || t.l[l]!.coedges.length > 0);
      if (!face.loops.length && !t.removedFaces.has(f)) t.removedFaces.add(f);
    }
    if (!this.uses(e)) t.deadEdges.add(e);
  }
}

/** A face's coedges through its edge loops. */
function coedgesOf(d: BrepData, f: number): number[] {
  const out: number[] = [];
  for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
    if (d.loop.kind[l] !== LOOP_KIND.edge) continue;
    for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) out.push(c);
  }
  return out;
}

/** Drops the model's fins (see above): the model rewritten, the fins, the fins left; none if there are neither. */
export function dropFins(module: GeomModule, d: BrepData): FinResult | undefined {
  const tol = tolerances(d).part, p = d.vertex.point;
  // Per edge, its uses: [face, coedge]; per face, its shell.
  const uses: [number, number][][] = Array.from({ length: rowCount(d, 'edge') }, () => []);
  for (let f = 0; f < rowCount(d, 'face'); f++) for (const c of coedgesOf(d, f)) uses[d.coedge.edge[c]!]!.push([f, c]);
  const shellOf = new Int32Array(rowCount(d, 'face')).fill(-1), shellSize: number[] = [];
  for (let s = 0; s < rowCount(d, 'shell'); s++) {
    shellSize.push(d.shell.count[s]!);
    for (let j = d.shell.first[s]!; j < d.shell.first[s]! + d.shell.count[s]!; j++) shellOf[d.faceUse.face[j]!] = s;
  }
  // Per vertex, the edges ending there.
  const at: number[][] = Array.from({ length: rowCount(d, 'vertex') }, () => []);
  for (let e = 0; e < rowCount(d, 'edge'); e++) {
    for (const v of new Set([d.edge.start[e]!, d.edge.end[e]!])) if (v >= 0) at[v]!.push(e);
  }
  const named = new Set<number>();
  for (let i = 0; i < d.item.kind.length; i++) if (d.item.kind[i] === ITEM_KIND.face) named.add(d.item.ref[i]!);
  // Candidate pairs: two faces of one shell sharing an edge used once each way by them and by nothing else.
  const nF = rowCount(d, 'face');
  const found: number[] = [];
  for (let e = 0; e < uses.length; e++) {
    const u = uses[e]!;
    if (u.length !== 2) continue;
    const [[a, ca], [b, cb]] = u as [[number, number], [number, number]];
    if (a === b || shellOf[a]! < 0 || shellOf[a] !== shellOf[b]
      || d.coedge.orientation[ca] === d.coedge.orientation[cb]) continue;
    found.push(Math.min(a, b) * nF + Math.max(a, b));
  }
  // (Each pair once, in the order of their faces.)
  found.sort((x, y) => x - y);
  const pairs = found.filter((x, i) => !i || x !== found[i - 1]);
  if (!pairs.length) return undefined;
  // Per face, its edges' count; per candidate pair, the edges its faces share and whether one of those has other uses
  // (not the rim), from every edge's pairs of faces (an edge has few uses), so no pair walks a face's edges.
  const edgeCount = new Int32Array(nF), seen = new Int32Array(rowCount(d, 'edge')).fill(-1);
  for (let f = 0; f < nF; f++) {
    for (const c of coedgesOf(d, f)) {
      const e = d.coedge.edge[c]!;
      if (seen[e] !== f) seen[e] = f, edgeCount[f] = edgeCount[f]! + 1;
    }
  }
  const sharedKeys: number[] = [];
  for (let e = 0; e < uses.length; e++) {
    const fs = [...new Set(uses[e]!.map(([f]) => f))].sort((x, y) => x - y), other = uses[e]!.length !== 2 ? 1 : 0;
    for (let i = 0; i < fs.length; i++) {
      for (let j = i + 1; j < fs.length; j++) sharedKeys.push(2 * (fs[i]! * nF + fs[j]!) + other);
    }
  }
  sharedKeys.sort((x, y) => x - y);
  const shared = new Int32Array(pairs.length), notRim = new Uint8Array(pairs.length);
  for (let i = 0, k = 0; i < pairs.length; i++) {
    while (k < sharedKeys.length && Math.floor(sharedKeys[k]! / 2) < pairs[i]!) k++;
    for (; k < sharedKeys.length && Math.floor(sharedKeys[k]! / 2) === pairs[i]!; k++) {
      shared[i] = shared[i]! + 1;
      if (sharedKeys[k]! % 2) notRim[i] = 1;
    }
  }
  using g = new Geometry(module, new Uint8Array(d.buffer));
  // (The model's editable copy made once a fin is dropped.)
  let topo: Topo | undefined, edits: Edits | undefined;
  const fins: Fin[] = [], left: FinLeft[] = [], taken = new Set<number>();
  const removedIn = new Map<number, number>();
  // (Each face's edges and samples made once, when first asked.)
  const edgeSets: (Set<number> | undefined)[] = [];
  const edgesOf = (f: number) => edgeSets[f] ??= new Set(coedgesOf(d, f).map((c) => (finWork.setVisits++,
    d.coedge.edge[c]!)));
  const sampleSets: (FaceSamples | null | undefined)[] = [];
  const samplesOf = (f: number) => {
    if (sampleSets[f] === undefined) finWork.sampled++, sampleSets[f] = samples(g, d, f) ?? null;
    return sampleSets[f] ?? undefined;
  };
  // (A first test onOpposites implies: a's first sample within tol of b's surface, in b's box, the normals there
  // opposite. Constant work for a pair, where onSurface and onOpposites grow with the faces.)
  const backToBack = (a: number, b: number) => {
    const s = samplesOf(a), t = samplesOf(b);
    if (!s || !t) return false;
    finWork.projected++;
    const inv = g.invertSurface(d.face.surface[b]!, s.points.slice(0, 3), t.box, tol);
    if (inv.status !== 'ok' || !(inv.distance[0]! <= tol)) return false;
    const ev = g.faceEval(b, [inv.params[0]!, inv.params[1]!], 1);
    if (ev.status !== 'ok') return false;
    const x = ev.values, sense = d.face.sameSense[b] ? 1 : -1;
    const m = [x[4]! * x[8]! - x[5]! * x[7]!, x[5]! * x[6]! - x[3]! * x[8]!, x[3]! * x[7]! - x[4]! * x[6]!];
    return sense * (m[0]! * s.normals[0]! + m[1]! * s.normals[1]! + m[2]! * s.normals[2]!) < 0;
  };
  const len = (e: number) => {
    const s = d.edge.start[e]!, x = d.edge.end[e]!;
    const q = sampled(g, d, e, 9);
    if (!q) return s >= 0 && x >= 0 ? dist(p, 3 * s, p, 3 * x) : 0;
    let n = 0;
    for (let i = 0; i + 1 < 9; i++) n += dist(q.P, 3 * i, q.P, 3 * i + 3);
    return n;
  };
  // Per face, its loops' start vertices (onSurface's points) and the set of them, made once.
  const vertexLists: number[][] = [], vertexSets: Set<number>[] = [];
  const verticesOf = (f: number) => vertexLists[f] ??= coedgesOf(d, f).map((c) => (finWork.setVisits++,
    d.edge.start[d.coedge.edge[c]!]!)).filter((v) => v >= 0);
  const vertexSet = (f: number) => vertexSets[f] ??= new Set(verticesOf(f));
  // (The first test, implied by onSurface: f's first vertex that isn't h's within tol of h's surface, found as
  // onSurface finds it. A shared vertex lies on both and tells nothing; none unshared passes.)
  // (A point farther than tol from a box that holds the whole surface (cad-geom's bound) is off it: no projection,
  // which on a B-spline searches its whole domain. Each surface's box made once.)
  const boxes = new Map<number, Float64Array | null>();
  const surfaceBox = (sf: number) => {
    let b = boxes.get(sf);
    if (b === undefined) {
      const si = g.surfaceInfo(sf), r = g.surfaceBound(sf, [si.u[0], si.u[1], si.v[0], si.v[1]]);
      boxes.set(sf, b = r.status === 'ok' && r.statuses[0] === 0 ? r.boxes : null);
    }
    return b;
  };
  const vertexOn = (f: number, h: number) => {
    const hv = vertexSet(h), v = verticesOf(f).find((x) => !hv.has(x));
    if (v === undefined) return true;
    const sf = d.face.surface[h]!;
    const box = surfaceBox(sf);
    if (box && offBox(box, p, 3 * v, tol)) return finWork.boxed++, false;
    finWork.projected++;
    const si = g.surfaceInfo(sf);
    const inv = g.invertSurface(sf, [p[3 * v]!, p[3 * v + 1]!, p[3 * v + 2]!], [si.u[0], si.u[1], si.v[0], si.v[1]],
      tol);
    return inv.status === 'ok' && inv.distance[0]! <= tol;
  };
  // (Each face's vertices within the tolerance of the other's surface.)
  const onSurface = (f: number, h: number) => {
    const pts: number[] = [];
    for (const v of verticesOf(f)) pts.push(p[3 * v]!, p[3 * v + 1]!, p[3 * v + 2]!);
    if (!pts.length) return false;
    finWork.projected += pts.length / 3;
    const sf = d.face.surface[h]!, si = g.surfaceInfo(sf);
    const inv = g.invertSurface(sf, pts, [si.u[0], si.u[1], si.v[0], si.v[1]], tol);
    return inv.status === 'ok' && Array.from(inv.distance).every((x) => x <= tol);
  };
  for (let i = 0; i < pairs.length; i++) {
    const a = Math.floor(pairs[i]! / nF), b = pairs[i]! % nF;
    if (taken.has(a) || taken.has(b)) continue;
    // (Each with edges of its own; every shared edge the rim: used by these two alone, once each way.)
    if (edgeCount[a]! <= shared[i]! || edgeCount[b]! <= shared[i]! || notRim[i]) continue;
    if (!vertexOn(a, b) || !vertexOn(b, a) || !backToBack(a, b) || !onSurface(a, b) || !onSurface(b, a)
      || !onOpposites(g, d, [a, b], tol, samplesOf)) continue;
    const EA = edgesOf(a), EB = edgesOf(b);
    const FA = [...EA].filter((e) => !EB.has(e)), FB = [...EB].filter((e) => !EA.has(e));
    const ids: [number, number] = [d.face.id[a]!, d.face.id[b]!];
    const leave = (why: FinLeftWhy) => left.push({ faces: ids, why });
    if (named.has(a) || named.has(b)) {
      leave({ kind: 'named', face: d.face.id[named.has(a) ? a : b]! });
      continue;
    }
    // The second face's root vertices onto the first's: each to its nearest root vertex of the first within the
    // tolerance (a vertex both use stays).
    const vA = new Set(FA.flatMap((e) => [d.edge.start[e]!, d.edge.end[e]!]));
    const map = new Map<number, number>();
    let unpaired: number | undefined;
    for (const e of FB) {
      for (const v of [d.edge.start[e]!, d.edge.end[e]!]) {
        if (v < 0 || vA.has(v) || map.has(v)) continue;
        let best = -1, bd = Infinity;
        for (const w of vA) {
          if (w < 0) continue;
          const x = dist(p, 3 * v, p, 3 * w);
          if (x < bd) bd = x, best = w;
        }
        if (best < 0 || bd > tol) unpaired = e;
        else map.set(v, best);
      }
    }
    if (unpaired !== undefined) {
      leave({ kind: 'rootUnpaired', edge: d.edge.id[unpaired]! });
      continue;
    }
    const to = (v: number) => map.get(v) ?? v;
    // Each root edge of the second face paired with the nearest unpaired root edge of the first between the same
    // vertices (either way), measured along its length.
    const root: [number, number, boolean][] = [], paired = new Set<number>();
    let width = 0, why: FinLeftWhy | undefined;
    for (const eb of FB) {
      const ends = [to(d.edge.start[eb]!), to(d.edge.end[eb]!)].sort((x, y) => x - y);
      const Bs = sampled(g, d, eb, SAMPLES + 1);
      let best = -1, bestOff = Infinity, bestFlip = false;
      for (const ea of FA) {
        if (paired.has(ea)) continue;
        const ae = [d.edge.start[ea]!, d.edge.end[ea]!].sort((x, y) => x - y);
        if (ae[0] !== ends[0] || ae[1] !== ends[1]) continue;
        const As = sampled(g, d, ea, 2 * SAMPLES + 1);
        let off = Infinity, flip = to(d.edge.start[eb]!) !== d.edge.start[ea];
        if (Bs && As) {
          off = 0;
          for (let k = 0; k <= SAMPLES; k++) off = Math.max(off, toPolyline(Bs.P, 3 * k, As.P, 2 * SAMPLES + 1).d);
          // (A closed edge's way, which its vertices can't tell: where a quarter along it lies along the other.)
          if (ae[0] === ae[1]) flip = toPolyline(Bs.P, 3 * (SAMPLES / 4), As.P, 2 * SAMPLES + 1).at > SAMPLES;
        }
        if (off < bestOff) bestOff = off, best = ea, bestFlip = flip;
      }
      if (best < 0) {
        why = { kind: 'rootUnpaired', edge: d.edge.id[eb]! };
        break;
      }
      if (!(bestOff <= tol)) {
        why = { kind: 'rootApart', edges: [d.edge.id[best]!, d.edge.id[eb]!], apart: bestOff };
        break;
      }
      paired.add(best), root.push([best, eb, bestFlip]), width = Math.max(width, bestOff);
    }
    if (!why && paired.size !== FA.length) {
      why = { kind: 'rootUnpaired', edge: d.edge.id[FA.find((e) => !paired.has(e))!]! };
    }
    if (why) {
      leave(why);
      continue;
    }
    const s = shellOf[a]!;
    if (shellSize[s]! - (removedIn.get(s) ?? 0) <= 2) {
      leave({ kind: 'shellEmptied' });
      continue;
    }
    // The moves: every remaining edge at a merged vertex, its end moved by the vertex's distance to its target.
    let moved = 0, far: FinLeftWhy | undefined;
    const finEdges = new Set([...EA, ...EB]);
    for (const [v, w] of map) {
      const m = dist(p, 3 * v, p, 3 * w);
      moved = Math.max(moved, m);
      for (const e of at[v]!) {
        if (far || finEdges.has(e)) continue;
        const l = len(e);
        if (m > MOVE_PART * l) far = { kind: 'edgeMovedFar', edge: d.edge.id[e]!, length: l, moved: m };
      }
    }
    if (far) {
      leave(far);
      continue;
    }
    const t = topo ??= new Topo(d), x = edits ??= new Edits(t);
    // Applied: the faces' loops emptied, vertices merged, the second face's root edges replaced by their pairs, the
    // spikes and the bands removed.
    for (const f of [a, b]) x.empty(f), t.removedFaces.add(f), taken.add(f);
    for (const [v, w] of map) x.merge(v, w);
    for (const [v, w] of map) {
      const reach = dist(p, 3 * v, p, 3 * w) + (t.v[v]!.tol || 0);
      if (reach > (t.v[w]!.tol || 0)) t.v[w]!.tol = reach;
    }
    // (Each use of eb a bare use of ea, running the same way along the curve: reversed where the two run apart.)
    for (const [ea, eb, flip] of root) {
      x.reassign(eb, ea, flip);
      t.deadEdges.add(eb);
      const want = Math.max(GROWTH * width, d.edge.tolerance[eb]! || 0);
      if (want > (t.e[ea]!.tol || 0)) t.e[ea]!.tol = want;
    }
    for (const [ea] of root) x.despike(ea);
    // Bands: faces using a root edge whose every use is there and back within the face.
    const bands: number[] = [];
    const near = new Set<number>();
    for (const [ea, eb] of root) for (const [f] of [...uses[ea]!, ...uses[eb]!]) if (f !== a && f !== b) near.add(f);
    for (const f of near) {
      if (t.removedFaces.has(f)) continue;
      const count = new Map<number, [number, number]>();
      for (const l of t.f[f]!.loops) {
        for (const c of t.l[l]!.coedges) {
          const k = count.get(t.c[c]!.edge) ?? [0, 0];
          k[t.c[c]!.orientation === ORIENTATION.reversed ? 1 : 0]++;
          count.set(t.c[c]!.edge, k);
        }
      }
      if (!count.size || [...count.values()].some(([x, y]) => x !== 1 || y !== 1)) continue;
      if (named.has(f) || shellSize[shellOf[f]!]! - (removedIn.get(shellOf[f]!) ?? 0) - 2 <= 1) continue;
      x.empty(f), t.removedFaces.add(f), taken.add(f), bands.push(d.face.id[f]!);
      removedIn.set(shellOf[f]!, (removedIn.get(shellOf[f]!) ?? 0) + 1);
    }
    removedIn.set(s, (removedIn.get(s) ?? 0) + 2);
    for (const f of [a, b]) for (const e of edgesOf(f)) if (!x.uses(e)) t.deadEdges.add(e);
    for (const f of near) if (t.removedFaces.has(f)) for (const e of edgesOf(f)) if (!x.uses(e)) t.deadEdges.add(e);
    fins.push({ faces: ids, root: root.map(([x, y]) => [d.edge.id[x]!, d.edge.id[y]!]), bands, width, moved,
      tolerance: tol });
  }
  if (!fins.length && !left.length) return undefined;
  return { ...(topo ?? new Topo(d)).write(), fins, left };
}
