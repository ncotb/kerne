// A part's details matched from anchors, for a text loaded without its binary: what a save writes of each detail a key
// holds (detailEvidence: its evidence, from the part's model or file meshes), and the details of the part as it is now
// found from that evidence alone (matchAnchoredDetails), by the tiers matchPartDetails uses where the evidence allows.
//
// Evidence, every point in the part's model frame in millimetres (the B-rep's; a mesh's positions are its origin's
// plus its floats): a face its surface's kind (`surf`), a hash of its surface row (`sh`: kind, reals and ints, exact),
// the surface's scalar (`sv`, surfaceScalar's), its counts of vertices and edges (`nv`, `ne`), its first VS_CAP
// vertices (`vs`, in the model's order: its loops in order, each loop's coedges in order, each one's edge's start then
// end, each vertex once),
// up to OVERLAP_SAMPLES points strictly inside it (`in`) and its facing normal at the first (`nf`), its persistent id
// (`pid`); an edge its curve's kind (`crv`), its ends (`ends`: its vertices, start then end), its middle (`mid`) and
// its faces (`fs`, their details); a vertex its point (`p`); a point item its point, a curve item its ends and middle;
// a mesh-only detail its content's hash (`ch`) and whether its ids are its file's own and kept (`kept`). Each with
// `tol`, the looser of its rows' tolerances (a face's, its vertices' and edges'), at least the part's uncertainty.
// What is read from the model is as it is there; what is computed (`in`, `nf`, `mid`, `sv`, a curve item's places)
// is rounded to ROUND_DIGITS significant digits, so a last bit that differs between hosts or modules changes nothing
// saved; matching allows a computed value its rounding beside the tolerance (SLACK).
//
// Faces: 1 persistent ids, unique both ways; 2 unchanged, `sh` equal, the same counts, `vs` coincident one to one and
// the first inside point on the face now with its facing (a fast path only: a re-export changes last bits of a
// surface's parameters, so a miss goes on to the next tier); 3 overlap, the inside points classified on the faces now
// of the same surface kind and scalar, indexed by their boxes (FaceGrid), a face matched to the one face holding its
// points where no other anchored face's are there. There is no neighbour tier (anchors keep no adjacency), and an
// earlier face no anchor keeps isn't seen, so a held face merged with one that isn't is matched to the merged face.
// Edges: the same curve's kind with coincident ends and middle first, then by their two faces as matched (a held
// edge's faces are anchored for it: support anchors). Vertices and items by position. Mesh-only parts by kept ids,
// else by content. A held detail with no evidence is lost with no candidates and counted (`unanchored`).

import { CURVE_KIND, ITEM_KIND, SURFACE_KIND } from '@ncotb/cad-brep';
import { type Geometry, init, SIDE, STATUS } from '@ncotb/cad-geom';
import {
  type Budget, classifiedIn, contentKeys, DETAIL_TIERS, DETAIL_WORK_PER_ROW, type DetailMatchOutput,
  type DetailSide, dist, dot, each, FaceGrid, facing, type Found, type Held, INSIDE_STEPS, itemPlaces, keyOf,
  Matches, maxTol, meshIds, Model, Near, oneToOne, onSurface, over, OVERLAP_SAMPLES, partSize, readHeld, settle,
  surfaceScalar, type V3, wireEdge, withinRows,
} from './detail-match.ts';
import { sha256Js } from './sha256.ts';

/** The most vertices a face's evidence lists (`vs`), the first in loop order. */
export const VS_CAP = 16;
/** The significant digits a computed value in evidence is rounded to. */
export const ROUND_DIGITS = 9;

/** What a save keeps of one detail, to find it again without the earlier model (this module's header). */
export interface DetailEvidence {
  /** The detail (`faces/face#12`), as keys below a part say it. */
  detail: string;
  /** The looser of its rows' tolerances, at least the part's uncertainty (mm). */
  tol: number;
  /** A face's persistent id in its file. */
  pid?: string;
  /** A face's surface's kind (SURFACE_KIND's name). */
  surf?: string;
  /** A hash of a face's surface row: its kind, reals and ints (hex). */
  sh?: string;
  /** A face's surface's scalar (surfaceScalar's: a plane's offset, a radius, a semi-angle; 0 for the rest). */
  sv?: number;
  /** A face's count of vertices. */
  nv?: number;
  /** A face's count of edges. */
  ne?: number;
  /** A face's first VS_CAP vertices' points in loop order, x y z each. */
  vs?: number[];
  /** Points strictly inside a face, x y z each. */
  in?: number[];
  /** A face's facing normal at its first inside point. */
  nf?: number[];
  /** An edge's or curve's curve kind (CURVE_KIND's name). */
  crv?: string;
  /** An edge's or curve item's ends, x y z each (one point for an edge closed on one vertex). */
  ends?: number[];
  /** An edge's or curve item's middle. */
  mid?: number[];
  /** An edge's faces' details, ascending. */
  fs?: string[];
  /** A vertex's or point item's point. */
  p?: number[];
  /** A curve detail that is a curve item, not a wire's edge. */
  item?: boolean;
  /** A mesh-only detail's content hash (hex). */
  ch?: string;
  /** Whether a mesh-only part's detail ids are its file's own and kept (Part.detailIdsKept). */
  kept?: boolean;
}

/** What to write evidence of: the part, and the details held. */
export interface DetailEvidenceInput {
  /** The part (its model, or its file meshes). */
  side: DetailSide;
  /** The details held, each once. */
  held: readonly string[];
}

/** The evidence written. */
export interface DetailEvidenceOutput {
  /** The held details' evidence in the held order, then the faces a held edge lies between that aren't held. */
  evidence: DetailEvidence[];
  /** The held details the part has no such row for (no evidence), in the held order. */
  missing: string[];
  /** The work done. */
  work: number;
}

/** What to match: the part now, the evidence saved, the details held (those the evidence is of; support aside). */
export interface AnchoredMatchInput {
  /** The part now. */
  now: DetailSide;
  /** The evidence the text keeps of the part's details (held and support). */
  evidence: readonly DetailEvidence[];
  /** The details held, each once. */
  held: readonly string[];
}

const round = (x: number) => Number(x.toPrecision(ROUND_DIGITS)) || 0;
/**
 * A computed value's rounding, relative to its largest coordinate: a unit in its last kept digit (twice the most
 * rounding moves it), so a computed point is compared within the tolerance plus slackOf(it).
 */
const SLACK = 10 ** (1 - ROUND_DIGITS);
const slackOf = (p: readonly number[]) => SLACK * Math.max(Math.abs(p[0]!), Math.abs(p[1]!), Math.abs(p[2]!));
const nameOf = (table: Record<string, number>, v: number) => Object.keys(table).find((k) => table[k] === v);
const hex = (h: Uint8Array) => Array.from(h, (x) => x.toString(16).padStart(2, '0')).join('');
const point = (xs: readonly number[] | undefined, k = 0): V3 | undefined => (xs && xs.length >= 3 * k + 3
  ? [xs[3 * k]!, xs[3 * k + 1]!, xs[3 * k + 2]!] : undefined);

/** Each surface row's end in the reals pool and in the ints pool: the next row's start above its own, else the end. */
function surfaceEnds(x: Model): { reals: Int32Array; ints: Int32Array } {
  const d = x.d, n = d.surface.kind.length;
  const endsOf = (start: ArrayLike<number>, size: number) => {
    const order = Array.from({ length: n }, (_, s) => s).sort((a, c) => start[a]! - start[c]! || a - c);
    const out = new Int32Array(n);
    for (let k = n - 1, next = size; k >= 0; k--) {
      const s = order[k]!;
      out[s] = Math.max(start[s]!, next);
      if (k > 0 && start[order[k - 1]!]! < start[s]!) next = start[s]!;
    }
    return out;
  };
  return { reals: endsOf(d.surface.real, d.pool.surfaceReal.length), ints: endsOf(d.surface.int,
    d.pool.surfaceInt.length) };
}

/** The hash of a surface row (its kind, its reals, its ints), exact. */
function surfaceHash(x: Model, s: number, ends: { reals: Int32Array; ints: Int32Array }): string {
  const d = x.d, r0 = d.surface.real[s]!, i0 = d.surface.int[s]!;
  const reals = r0 < 0 ? new Float64Array(0) : d.pool.surfaceReal.subarray(r0, Math.max(ends.reals[s]!, r0));
  const ints = i0 < 0 ? new Int32Array(0) : d.pool.surfaceInt.subarray(i0, Math.max(ends.ints[s]!, i0));
  const xs = new Float64Array(1 + reals.length + ints.length);
  xs[0] = d.surface.kind[s]!;
  xs.set(reals, 1);
  xs.set(ints, 1 + reals.length);
  return hex(sha256Js(xs));
}

/**
 * Up to `n` points strictly inside face f with the facing normal at each: a step to the left of its loops' pieces
 * (insidePoint's steps), the pieces taken by a stride over them so the points spread along the boundary.
 */
function insidePoints(m: Model, g: Geometry, f: number, tol: number, n: number): { p: V3; n: V3 }[] {
  const row = m.d.face.surface[f]!;
  const pieces = row < 0 ? undefined : g.facePieces(f);
  if (!pieces || pieces.status !== 'ok' || !pieces.coedge.length) return [];
  const count = pieces.coedge.length, take = Math.min(n, count), out: { p: V3; n: V3 }[] = [];
  for (let i = 0; i < take; i++) {
    const k = Math.floor(((i + 0.5) * count) / take);
    const t0 = pieces.travel[2 * k]!, t1 = pieces.travel[2 * k + 1]!;
    const e = g.evalCoedge(pieces.coedge[k]!, [(t0 + t1) / 2], 1);
    if (e.status !== 'ok' || STATUS[e.statuses[0]!] !== 'ok') continue;
    const d = [e.values[3]! * (t1 - t0), e.values[4]! * (t1 - t0)];
    if (!(Math.hypot(d[0]!, d[1]!) > 0)) continue;
    const uv = INSIDE_STEPS.flatMap((step) => [e.values[0]! - step * d[1]!, e.values[1]! + step * d[0]!]);
    const sides = g.classifyOnFace(f, uv, tol);
    if (sides.status !== 'ok') continue;
    for (let j = 0; j < INSIDE_STEPS.length; j++) {
      if (STATUS[sides.statuses[j]!] !== 'ok' || SIDE[sides.sides[j]!] !== 'in') continue;
      const at: [number, number] = [uv[2 * j]!, uv[2 * j + 1]!];
      const q = g.evalSurface(row, at, 0), nn = facing(m, g, f, at);
      if (q.status !== 'ok' || STATUS[q.statuses[0]!] !== 'ok' || !nn) continue;
      out.push({ p: [q.values[0]!, q.values[1]!, q.values[2]!], n: nn });
      break;
    }
  }
  return out;
}

/** The looser of a face's own, its vertices' and its edges' tolerances. */
function faceTol(x: Model, f: number): number {
  let t = x.tol('face', f);
  for (const v of each(x.faceVertices, f)) t = Math.max(t, x.tol('vertex', v));
  for (const e of each(x.faceEdges, f)) t = Math.max(t, x.tol('edge', e));
  return t;
}

/** The evidence of a B-rep part's held details and their support faces. */
async function brepEvidence(input: DetailEvidenceInput, held: { h: Held; detail: string }[], count: Budget):
  Promise<DetailEvidenceOutput> {
  const x = new Model(input.side.model!, count);
  try {
    const g = x.geom(await init());
    x.place(g);
    const ends = surfaceEnds(x), pids = input.side.facePersistentIds;
    const out: DetailEvidence[] = [], missing: string[] = [];
    const support = new Set<number>(), heldFaces = new Set<number>();
    const faceEvidence = (f: number, detail: string): DetailEvidence => {
      count.work++;
      const s = x.d.face.surface[f]!, tol = faceTol(x, f), e: DetailEvidence = { detail, tol };
      const pid = pids?.[f];
      if (pid !== undefined) e.pid = pid;
      if (s >= 0) {
        e.surf = nameOf(SURFACE_KIND, x.d.surface.kind[s]!) ?? String(x.d.surface.kind[s]);
        e.sh = surfaceHash(x, s, ends);
        e.sv = round(surfaceScalar(x, f).value);
      }
      const vs = each(x.faceVertices, f);
      e.nv = vs.length;
      e.ne = each(x.faceEdges, f).length;
      e.vs = [];
      for (let k = 0; k < Math.min(vs.length, VS_CAP); k++) for (const c of x.points[vs[k]!]!) e.vs.push(c);
      const inside = insidePoints(x, g, f, x.tol('face', f), OVERLAP_SAMPLES);
      count.work += inside.length;
      if (inside.length) {
        e.in = inside.flatMap((q) => q.p.map(round));
        e.nf = inside[0]!.n.map(round);
      }
      return e;
    };
    const edgeEvidence = (r: number, detail: string, withFaces: boolean): DetailEvidence => {
      count.work++;
      const e: DetailEvidence = { detail, tol: x.tol('edge', r) }, c = x.d.edge.curve[r]!;
      if (c >= 0) e.crv = nameOf(CURVE_KIND, x.d.curve.kind[c]!) ?? String(x.d.curve.kind[c]);
      const a = x.d.edge.start[r]!, b = x.d.edge.end[r]!;
      e.ends = [];
      for (const v of a >= 0 ? [a] : []) for (const c of x.points[v]!) e.ends.push(c);
      for (const v of b >= 0 && b !== a ? [b] : []) for (const c of x.points[v]!) e.ends.push(c);
      const mid = x.mids[r];
      if (mid) e.mid = mid.map(round);
      if (withFaces) {
        const fs = [...each(x.edgeFaces, r)];
        e.fs = fs.map((f) => keyOf('face', x.d.face.id[f]!)).sort();
        for (const f of fs) support.add(f);
      }
      return e;
    };
    const items = itemPlaces(x);
    for (const { h, detail } of held) {
      if (h.kind === 'face') {
        const f = x.faces.row(h.id);
        if (f < 0) missing.push(detail);
        else heldFaces.add(f), out.push(faceEvidence(f, detail));
      } else if (h.kind === 'edge') {
        const r = x.edges.row(h.id);
        if (r < 0) missing.push(detail);
        else out.push(edgeEvidence(r, detail, true));
      } else if (h.kind === 'vertex') {
        const v = x.vertices.row(h.id);
        if (v < 0) missing.push(detail);
        else out.push({ detail, tol: x.tol('vertex', v), p: [...x.points[v]!] });
      } else if (h.kind === 'point') {
        const r = x.pointItems.row(h.id), pl = r < 0 ? undefined : items[r];
        if (!pl) missing.push(detail);
        else out.push({ detail, tol: x.uncertainty, p: [...pl[0]!] });
      } else {
        const r = x.curveItems.row(h.id), pl = r < 0 ? undefined : items[r];
        if (pl) {
          const c = x.d.item.ref[r]!;
          out.push({ detail, tol: x.uncertainty, crv: nameOf(CURVE_KIND, x.d.curve.kind[c]!) ?? String(
            x.d.curve.kind[c]), ends: [...pl[0]!, ...pl[2]!].map(round), mid: pl[1]!.map(round), item: true });
          continue;
        }
        const e = wireEdge(x, h.id);
        if (e < 0) missing.push(detail);
        else out.push(edgeEvidence(e, detail, false));
      }
    }
    for (const f of [...support].sort((a, c) => x.d.face.id[a]! - x.d.face.id[c]!)) {
      if (!heldFaces.has(f)) out.push(faceEvidence(f, keyOf('face', x.d.face.id[f]!)));
    }
    return { evidence: out, missing, work: count.work };
  } finally {
    x.dispose();
  }
}

/** The held details as matchPartDetails reads them (a group or `detected` left out), each once. */
function heldOf(held: readonly string[]): { h: Held; detail: string }[] {
  const out: { h: Held; detail: string }[] = [], seen = new Set<string>();
  for (const detail of held) {
    const h = readHeld(detail);
    if (h && !seen.has(detail)) seen.add(detail), out.push({ h, detail });
  }
  return out;
}

/**
 * The evidence of a part's held details (this module's header): a B-rep part's from its model (the thread's cad-geom
 * module, init()), a mesh-only part's from its file meshes.
 */
export async function detailEvidence(input: DetailEvidenceInput): Promise<DetailEvidenceOutput> {
  const held = heldOf(input.held), count: Budget = { work: 0, limit: Infinity, ended: false };
  if (!held.length) return { evidence: [], missing: [], work: 0 };
  if (input.side.model !== undefined) return brepEvidence(input, held, count);
  const meshes = input.side.fileMeshes ?? [], out: DetailEvidence[] = [], missing: string[] = [];
  const keys = new Map<string, Map<number, string>>();
  for (const { h, detail } of held) {
    if (h.kind === 'edge' || h.kind === 'vertex') {
      if (meshIds(meshes, h.kind).has(h.id)) out.push({ detail, tol: 0, ...(input.side.idsKept ? { kept: true }
        : {}) });
      else missing.push(detail);
      continue;
    }
    let k = keys.get(h.kind);
    if (!k) keys.set(h.kind, k = await contentKeys(meshes, h.kind, count));
    const ch = k.get(h.id);
    if (ch === undefined) missing.push(detail);
    else out.push({ detail, tol: 0, ch, ...(input.side.idsKept ? { kept: true } : {}) });
  }
  return { evidence: out, missing, work: count.work };
}

/** detailEvidence as a pool's job (kerne-workers' `run`): its input copied in, the thread's cad-geom module. */
export function detailEvidenceJob(input: DetailEvidenceInput): Promise<DetailEvidenceOutput> {
  return detailEvidence(input);
}

/** The faces' tiers from anchored faces (`faces`, their evidence) onto the model now. */
function anchoredFaces(now: Model, gn: Geometry, input: AnchoredMatchInput, faces: DetailEvidence[], b: Budget):
  Matches {
  const nfn = now.d.face.id.length, m = new Matches(faces.length, nfn), count = b;
  // 1: persistent ids, unique both ways.
  const pn = input.now.facePersistentIds;
  if (pn) {
    const rows = new Map<string, number[]>(), once = new Map<string, number>();
    pn.forEach((id, j) => {
      if (id === undefined) return;
      const l = rows.get(id);
      if (l) l.push(j);
      else rows.set(id, [j]);
    });
    for (const a of faces) if (a.pid !== undefined) once.set(a.pid, (once.get(a.pid) ?? 0) + 1);
    faces.forEach((a, i) => {
      const js = a.pid === undefined ? undefined : rows.get(a.pid);
      if (js && js.length === 1 && once.get(a.pid!) === 1) m.match(i, js[0]!, 1);
      else if (js) m.tie(i, js);
    });
  }
  // 2: unchanged, by the surface row's hash: candidates by a vertex near the first of `vs`.
  let tolV = Math.max(maxTol(now, 'vertex'), maxTol(now, 'edge'));
  for (const a of faces) if (Number.isFinite(a.tol)) tolV = Math.max(tolV, a.tol);
  const nearV = new Near(2 * tolV, now.points), ends = surfaceEnds(now), shNow = new Map<number, string>();
  const shOf = (s: number) => {
    let h = shNow.get(s);
    if (h === undefined) count.work++, shNow.set(s, h = surfaceHash(now, s, ends));
    return h;
  };
  const pairs: [number, number][] = [];
  faces.forEach((a, i) => {
    const v0 = point(a.vs);
    if (m.wasTo[i]! >= 0 || a.sh === undefined || !v0 || over(b)) return;
    const cands = new Set<number>();
    for (const v of nearV.within(v0, tolV, count)) for (const g of each(now.vertexFaces, v)) {
      if (m.nowTo[g]! < 0) cands.add(g);
    }
    for (const g of [...cands].sort((x, y) => x - y)) if (unchangedAnchored(now, gn, a, g, tolV, shOf, count)) {
      pairs.push([i, g]);
    }
  });
  settle(pairs, m, 2, count);
  // 3: overlap, the inside points on the faces now of the same surface kind and scalar, by the faces' grid.
  const todo = faces.map((_, i) => i).filter((i) => m.wasTo[i]! < 0 && (faces[i]!.in?.length ?? 0) >= 3);
  if (!todo.length || over(b)) return m;
  const size = Math.max(partSize(now), 1);
  const free = Array.from({ length: nfn }, (_, g) => g).filter((g) => m.nowTo[g]! < 0);
  const grid = new FaceGrid(now, gn, free, (g) => now.tol('face', g), size, count);
  const keyNow: ({ kind: number; value: number } | undefined)[] = [];
  for (const g of free) keyNow[g] = surfaceScalar(now, g);
  const holds = todo.map((i) => {
    const a = faces[i]!, kind = a.surf === undefined ? -1 : (SURFACE_KIND as Record<string, number>)[a.surf] ?? -1;
    const w = (kind === SURFACE_KIND.cone ? a.tol / size : a.tol) + SLACK * Math.abs(a.sv ?? 0);
    const out = new Set<number>();
    if (kind < 0 || over(b)) return out;
    for (let k = 0; k < a.in!.length / 3; k++) {
      const p = point(a.in, k)!;
      for (const list of [grid.at(p), grid.everywhere]) for (const g of list) {
        count.work++;
        const key = keyNow[g];
        if (out.has(g) || !key || key.kind !== kind || Math.abs(key.value - (a.sv ?? 0)) > w) continue;
        const tg = Math.max(now.tol('face', g), a.tol) + slackOf(p);
        const at = onSurface(now, () => gn, g, p, tg);
        if (at && at.distance <= tg && classifiedIn(gn, g, at.uv, tg)) out.add(g);
      }
    }
    return out;
  });
  const holders = new Map<number, number>();
  for (const hs of holds) for (const g of hs) holders.set(g, (holders.get(g) ?? 0) + 1);
  todo.forEach((i, k) => {
    const hs = holds[k]!, only = hs.size === 1 ? [...hs][0]! : -1;
    if (only >= 0 && holders.get(only) === 1 && m.nowTo[only]! < 0) m.match(i, only, 3);
    else if (hs.size) m.tie(i, hs);
  });
  return m;
}

/**
 * Whether now's face g is the anchored face `a` unchanged: its surface row's hash `a.sh`, as many vertices and edges,
 * `vs` coincident one to one with g's vertices, and `a`'s first inside point on g, inside it, facing as `nf` does.
 */
function unchangedAnchored(now: Model, gn: Geometry, a: DetailEvidence, g: number, tol: number,
  shOf: (s: number) => string, count: { work: number }): boolean {
  const s = now.d.face.surface[g]!, gv = each(now.faceVertices, g);
  count.work += gv.length;
  if (s < 0 || shOf(s) !== a.sh || gv.length !== a.nv || each(now.faceEdges, g).length !== a.ne) return false;
  const gvSet = new Set(gv), n = a.vs!.length / 3, hits: number[][] = [];
  for (let k = 0; k < n; k++) {
    const p = point(a.vs, k)!;
    hits.push([...gvSet].filter((w) => withinRows(dist(p, now.points[w]!), a.tol, now.tol('vertex', w))));
  }
  const p = point(a.in), nf = point(a.nf);
  if (!oneToOne(hits) || !p || !nf) return false;
  const tg = Math.max(now.tol('face', g), a.tol, tol) + slackOf(p), at = onSurface(now, () => gn, g, p, tg);
  if (!at || at.distance > tg || !classifiedIn(gn, g, at.uv, tg)) return false;
  const nb = facing(now, gn, g, at.uv);
  return !!nb && dot(nf, nb) > 0;
}

/** The anchored edges onto the model now: the same curve's kind, ends and middle, then their two faces as matched. */
function anchoredEdges(now: Model, edges: DetailEvidence[], faceOf: (detail: string) => number, b: Budget):
  Matches {
  const m = new Matches(edges.length, now.d.edge.id.length), count = b;
  let tolV = Math.max(maxTol(now, 'vertex'), maxTol(now, 'edge')), slack = 0;
  for (const a of edges) {
    if (Number.isFinite(a.tol)) tolV = Math.max(tolV, a.tol);
    const mid = point(a.mid);
    if (mid) slack = Math.max(slack, slackOf(mid));
  }
  const nearMid = new Near(2 * (tolV + slack), now.mids), byCurve: [number, number][] = [];
  edges.forEach((a, i) => {
    const mid = point(a.mid);
    if (!mid || over(b)) return;
    const mine = Array.from({ length: (a.ends?.length ?? 0) / 3 }, (_, k) => point(a.ends, k)!);
    for (const g of nearMid.within(mid, tolV + slack, count)) {
      const c = now.d.edge.curve[g]!, crv = c < 0 ? undefined : nameOf(CURVE_KIND, now.d.curve.kind[c]!)
        ?? String(now.d.curve.kind[c]);
      if (crv !== a.crv || m.nowTo[g]! >= 0) continue;
      const t = Math.max(a.tol, now.tol('edge', g));
      if (dist(mid, now.mids[g]!) > t + slackOf(mid)) continue;
      const theirs = [now.d.edge.start[g]!, now.d.edge.end[g]!].filter((v, k, l) => v >= 0 && (k === 0 || v !== l[0]))
        .map((v) => now.points[v]!);
      if (theirs.length !== mine.length) continue;
      if (mine.every((q) => theirs.some((r) => dist(q, r) <= t)) && theirs.every((r) => mine.some((q) => dist(q, r)
        <= t))) byCurve.push([i, g]);
    }
  });
  settle(byCurve, m, 6, count);
  const between = (a: number, c: number) => each(now.faceEdges, a).filter((e) => each(now.edgeFaces, e).includes(c));
  const byFaces: [number, number][] = [];
  edges.forEach((a, i) => {
    if (m.wasTo[i]! >= 0 || a.fs?.length !== 2 || over(b)) return;
    const ga = faceOf(a.fs[0]!), gb = faceOf(a.fs[1]!);
    if (ga < 0 || gb < 0) return;
    const theirs = between(ga, gb).filter((e) => m.nowTo[e]! < 0);
    count.work += theirs.length;
    if (theirs.length === 1) byFaces.push([i, theirs[0]!]);
    else if (theirs.length) m.tie(i, theirs);
  });
  settle(byFaces, m, 5, count);
  return m;
}

/** Anchored points (vertices, or items by their places) onto places now by position, unique both ways. */
function byPosition(places: readonly (V3[] | undefined)[], anchored: { at: V3[]; tol: number }[],
  tolNow: (j: number) => number, b: Budget): Matches {
  const m = new Matches(anchored.length, places.length);
  let tol = 0;
  for (let j = 0; j < places.length; j++) if (places[j]) tol = Math.max(tol, tolNow(j));
  for (const a of anchored) if (Number.isFinite(a.tol)) tol = Math.max(tol, a.tol);
  const near = new Near(2 * Math.max(tol, 1e-12), places.map((p) => p?.[0])), pairs: [number, number][] = [];
  anchored.forEach((a, i) => {
    if (over(b)) return;
    const there = near.within(a.at[0]!, tol, b).filter((j) => {
      const q = places[j]!, t = Math.max(a.tol, tolNow(j));
      return q.length === a.at.length && a.at.every((p, k) => dist(p, q[k]!) <= t);
    });
    for (const j of there) pairs.push([i, j]);
  });
  settle(pairs, m, 7, b);
  return m;
}

/** A B-rep part's held details from their evidence. */
async function anchoredBrep(input: AnchoredMatchInput, held: { h: Held; detail: string }[],
  byDetail: Map<string, DetailEvidence>, b: Budget): Promise<(Found | undefined)[]> {
  const now = new Model(input.now.model!, b);
  try {
    const d = now.d;
    b.limit = DETAIL_WORK_PER_ROW * (d.face.id.length + d.edge.id.length + d.vertex.id.length + d.item.id.length
      + input.evidence.length + 1);
    const gn = now.geom(await init());
    now.place(gn);
    const faces = input.evidence.filter((e) => readHeld(e.detail)?.kind === 'face');
    const edgesOf = input.evidence.filter((e) => {
      const k = readHeld(e.detail)?.kind;
      return k === 'edge' || (k === 'curve' && !e.item);
    });
    const faceMatches = anchoredFaces(now, gn, input, faces, b);
    const faceAt = new Map(faces.map((e, i) => [e.detail, i]));
    const faceOf = (detail: string) => {
      const i = faceAt.get(detail);
      return i === undefined ? -1 : faceMatches.wasTo[i]!;
    };
    const edgeMatches = anchoredEdges(now, edgesOf, faceOf, b);
    const edgeAt = new Map(edgesOf.map((e, i) => [e.detail, i]));
    const vertices = input.evidence.filter((e) => readHeld(e.detail)?.kind === 'vertex' && point(e.p));
    const vertexMatches = byPosition(now.points.map((p) => [p]), vertices.map((e) => ({ at: [point(e.p)!],
      tol: e.tol })), (j) => now.tol('vertex', j), b);
    const vertexAt = new Map(vertices.map((e, i) => [e.detail, i]));
    const places = itemPlaces(now);
    const kindAt = (kind: number) => places.map((p, k) => (d.item.kind[k] === kind ? p : undefined));
    const pts = input.evidence.filter((e) => readHeld(e.detail)?.kind === 'point' && point(e.p));
    const curves = input.evidence.filter((e) => e.item && point(e.mid) && (e.ends?.length ?? 0) === 6);
    const pointMatches = byPosition(kindAt(ITEM_KIND.point), pts.map((e) => ({ at: [point(e.p)!], tol: e.tol })),
      () => now.uncertainty, b);
    const curveMatches = byPosition(kindAt(ITEM_KIND.curve), curves.map((e) => ({ at: [point(e.ends, 0)!,
      point(e.mid)!, point(e.ends, 1)!], tol: e.tol + Math.max(slackOf(e.ends!), slackOf(e.ends!.slice(3)),
      slackOf(e.mid!)) })), () => now.uncertainty, b);
    const pointAt = new Map(pts.map((e, i) => [e.detail, i])), curveAt = new Map(curves.map((e, i) => [e.detail, i]));
    const result = (m: Matches, i: number | undefined, ids: ArrayLike<number>): Found => {
      if (i === undefined) return { tier: 0, candidates: [] };
      const to = m.wasTo[i]!;
      return to >= 0 ? { to: ids[to]!, tier: m.tier[i]!, candidates: [] }
        : { tier: 0, candidates: [...m.ties.get(i) ?? []].map((j) => ids[j]!) };
    };
    return held.map(({ h, detail }) => {
      if (!byDetail.has(detail)) return undefined;
      if (h.kind === 'face') return result(faceMatches, faceAt.get(detail), d.face.id);
      if (h.kind === 'edge') return result(edgeMatches, edgeAt.get(detail), d.edge.id);
      if (h.kind === 'vertex') return result(vertexMatches, vertexAt.get(detail), d.vertex.id);
      if (h.kind === 'point') return result(pointMatches, pointAt.get(detail), d.item.id);
      if (byDetail.get(detail)!.item) return result(curveMatches, curveAt.get(detail), d.item.id);
      return result(edgeMatches, edgeAt.get(detail), d.edge.id);
    });
  } finally {
    now.dispose();
  }
}

/** A mesh-only part's held details from their evidence: by kept ids, else by content, unique both ways. */
async function anchoredMeshes(input: AnchoredMatchInput, held: { h: Held; detail: string }[],
  byDetail: Map<string, DetailEvidence>, b: Budget): Promise<(Found | undefined)[]> {
  const now = input.now.fileMeshes ?? [], keys = new Map<string, Map<string, number[]>>();
  const counts = new Map<string, number>();
  for (const e of input.evidence) if (e.ch !== undefined) counts.set(e.ch, (counts.get(e.ch) ?? 0) + 1);
  const out: (Found | undefined)[] = [];
  for (const { h, detail } of held) {
    b.work++;
    const e = byDetail.get(detail);
    if (!e) { out.push(undefined); continue; }
    if (e.kept && input.now.idsKept) {
      out.push(meshIds(now, h.kind).has(h.id) ? { to: h.id, tier: 8, candidates: [] } : { tier: 0, candidates: [] });
      continue;
    }
    if (e.ch === undefined || h.kind === 'edge' || h.kind === 'vertex') { out.push({ tier: 0, candidates: [] });
      continue; }
    let k = keys.get(h.kind);
    if (!k) {
      const n = await contentKeys(now, h.kind, b), byKey = new Map<string, number[]>();
      for (const [id, v] of n) {
        const l = byKey.get(v);
        if (l) l.push(id);
        else byKey.set(v, [id]);
      }
      keys.set(h.kind, k = byKey);
    }
    const there = [...k.get(e.ch) ?? []].sort((x, y) => x - y);
    out.push(there.length === 1 && counts.get(e.ch) === 1 ? { to: there[0]!, tier: 9, candidates: [] }
      : { tier: 0, candidates: there });
  }
  return out;
}

/**
 * The held details of one part found from the evidence a text keeps of them (this module's header), as
 * matchPartDetails says them, with `unanchored` the held details no evidence is of. B-rep parts need the thread's
 * cad-geom module (init()).
 */
export async function matchAnchoredDetails(input: AnchoredMatchInput): Promise<DetailMatchOutput> {
  const out: DetailMatchOutput = { moved: [], same: [], lost: [], byTier: DETAIL_TIERS.map(() => 0),
    overlapSkipped: 0, ended: false, work: 0, unanchored: 0 };
  const held = heldOf(input.held), byDetail = new Map<string, DetailEvidence>();
  for (const e of input.evidence) if (!byDetail.has(e.detail)) byDetail.set(e.detail, e);
  const b: Budget = { work: 0, limit: Infinity, ended: false };
  const found = !held.length ? [] : input.now.model !== undefined ? await anchoredBrep(input, held, byDetail, b)
    : await anchoredMeshes(input, held, byDetail, b);
  found.forEach((f, k) => {
    const { h, detail } = held[k]!;
    if (!f) out.unanchored!++;
    if (!f || f.to === undefined) {
      const cands = [...new Set(f?.candidates ?? [])].sort((x, y) => x - y).map((id) => keyOf(h.kind, id));
      out.lost.push({ detail, candidates: cands });
      return;
    }
    out.byTier[f.tier]!++;
    if (f.to === h.id) out.same.push(detail);
    else out.moved.push([detail, keyOf(h.kind, f.to, h.suffix)]);
  });
  out.ended = b.ended;
  out.work = b.work;
  return out;
}

/** matchAnchoredDetails as a pool's job (kerne-workers' `run`): its input copied in, the thread's cad-geom module. */
export function anchoredMatchJob(input: AnchoredMatchInput): Promise<DetailMatchOutput> {
  return matchAnchoredDetails(input);
}
