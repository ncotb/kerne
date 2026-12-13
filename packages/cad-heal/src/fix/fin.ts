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
import { onOpposites } from './flat.ts';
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
  const found: [number, number][] = [];
  for (let e = 0; e < uses.length; e++) {
    const u = uses[e]!;
    if (u.length !== 2) continue;
    const [[a, ca], [b, cb]] = u as [[number, number], [number, number]];
    if (a === b || shellOf[a]! < 0 || shellOf[a] !== shellOf[b]
      || d.coedge.orientation[ca] === d.coedge.orientation[cb]) continue;
    found.push([Math.min(a, b), Math.max(a, b)]);
  }
  // (Each pair once, in the order of their faces.)
  found.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const pairs = found.filter((x, i) => !i || x[0] !== found[i - 1]![0] || x[1] !== found[i - 1]![1]);
  if (!pairs.length) return undefined;
  using g = new Geometry(module, new Uint8Array(d.buffer));
  // (The model's editable copy made once a fin is dropped.)
  let topo: Topo | undefined;
  const fins: Fin[] = [], left: FinLeft[] = [], taken = new Set<number>();
  const removedIn = new Map<number, number>();
  const edgesOf = (f: number) => new Set(coedgesOf(d, f).map((c) => d.coedge.edge[c]!));
  const len = (e: number) => {
    const s = d.edge.start[e]!, x = d.edge.end[e]!;
    const q = sampled(g, d, e, 9);
    if (!q) return s >= 0 && x >= 0 ? dist(p, 3 * s, p, 3 * x) : 0;
    let n = 0;
    for (let i = 0; i + 1 < 9; i++) n += dist(q.P, 3 * i, q.P, 3 * i + 3);
    return n;
  };
  // (A cheap first test: each face's vertices within the tolerance of the other's surface.)
  const onSurface = (f: number, h: number) => {
    const pts: number[] = [];
    for (const c of coedgesOf(d, f)) {
      const v = d.edge.start[d.coedge.edge[c]!]!;
      if (v >= 0) pts.push(p[3 * v]!, p[3 * v + 1]!, p[3 * v + 2]!);
    }
    if (!pts.length) return false;
    const sf = d.face.surface[h]!, si = g.surfaceInfo(sf);
    const inv = g.invertSurface(sf, pts, [si.u[0], si.u[1], si.v[0], si.v[1]], tol);
    return inv.status === 'ok' && Array.from(inv.distance).every((x) => x <= tol);
  };
  for (const [a, b] of pairs) {
    if (taken.has(a) || taken.has(b)) continue;
    const EA = edgesOf(a), EB = edgesOf(b);
    const FA = [...EA].filter((e) => !EB.has(e)), FB = [...EB].filter((e) => !EA.has(e));
    if (!FA.length || !FB.length) continue;
    // (Every shared edge the rim: used by these two alone, once each way.)
    if ([...EA].some((e) => EB.has(e) && uses[e]!.length !== 2)) continue;
    if (!onSurface(a, b) || !onSurface(b, a) || !onOpposites(g, d, [a, b], tol)) continue;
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
    const t = topo ??= new Topo(d);
    // Applied: the faces' loops emptied, vertices merged, the second face's root edges replaced by their pairs, the
    // spikes and the bands removed.
    for (const f of [a, b]) {
      for (const l of t.f[f]!.loops) t.l[l]!.coedges = [];
      t.removedFaces.add(f), taken.add(f);
    }
    for (const x of t.e) {
      if (map.has(x.start)) x.start = map.get(x.start)!;
      if (map.has(x.end)) x.end = map.get(x.end)!;
    }
    for (const l of t.l) if (l.kind !== LOOP_KIND.edge && map.has(l.vertex)) l.vertex = map.get(l.vertex)!;
    for (const [v, w] of map) {
      const reach = dist(p, 3 * v, p, 3 * w) + (t.v[v]!.tol || 0);
      if (reach > (t.v[w]!.tol || 0)) t.v[w]!.tol = reach;
    }
    // (Each use of eb a bare use of ea, running the same way along the curve: reversed where the two run apart.)
    for (const [ea, eb, flip] of root) {
      for (const x of t.c) {
        if (x.edge !== eb) continue;
        x.edge = ea, x.pcurve = -1, x.range = [NaN, NaN];
        if (flip) x.orientation = x.orientation === ORIENTATION.reversed ? ORIENTATION.forward : ORIENTATION.reversed;
      }
      t.deadEdges.add(eb);
      const want = Math.max(GROWTH * width, d.edge.tolerance[eb]! || 0);
      if (want > (t.e[ea]!.tol || 0)) t.e[ea]!.tol = want;
    }
    for (const [ea] of root) t.despike(ea);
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
      for (const l of t.f[f]!.loops) t.l[l]!.coedges = [];
      t.removedFaces.add(f), taken.add(f), bands.push(d.face.id[f]!);
      removedIn.set(shellOf[f]!, (removedIn.get(shellOf[f]!) ?? 0) + 1);
    }
    removedIn.set(s, (removedIn.get(s) ?? 0) + 2);
    for (const f of [a, b]) for (const e of edgesOf(f)) if (!t.uses(e)) t.deadEdges.add(e);
    for (const f of near) if (t.removedFaces.has(f)) for (const e of edgesOf(f)) if (!t.uses(e)) t.deadEdges.add(e);
    fins.push({ faces: ids, root: root.map(([x, y]) => [d.edge.id[x]!, d.edge.id[y]!]), bands, width, moved,
      tolerance: tol });
  }
  if (!fins.length && !left.length) return undefined;
  return { ...(topo ?? new Topo(d)).write(), fins, left };
}
