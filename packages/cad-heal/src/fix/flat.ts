// flatPieceDrop: a shell's detached closed piece that encloses no volume, every face of it lying on an opposite face
// of the same piece within the part's tolerance, dropped. Such a piece is what's left of a slit narrower than the
// tolerance (two walls facing each other, closed by slivers): once sliverCollapse removes the slivers and
// coincidentEdges merges the walls' edges with the solid's, the walls come off the solid as a shell piece of their
// own, a lens whose faces lie on each other, which every consumer meshes over the solid's own surfaces. By the
// tolerance's meaning a slit that narrow is no slit: the solid is whole without it.
//
// Recognised by geometry and topology alone: a piece (faces of one shell joined by shared edges) that isn't the
// shell's only one, closed (each of its edges used twice in it, once each way), its signed volume within the
// tolerance times half its area (a slab as thin as the tolerance; cad-oracle's flux), and each face's points (a grid
// inside its loops) each within the tolerance of a point inside another face of the piece whose normal is opposite.
// Each shell's largest piece (the most faces; the first of those) is kept unjudged, so a shell is never emptied and
// the solid's own faces are never measured for it.

import { type BrepData, LOOP_KIND, rowCount } from '@ncotb/cad-brep';
import { Geometry, type GeomModule, SIDE } from '@ncotb/cad-geom';
import { JUDGE_REL_TOL, Oracle, type OracleModule } from '@ncotb/cad-oracle';
import { tolerances } from '../measure.ts';
import { type CoincidentResult, Topo } from './coincident.ts';

/** A piece dropped: its faces by id (0: none), its area and signed volume, the tolerance it was judged at. */
export interface FlatPiece {
  faces: number[];
  area: number;
  volume: number;
  tolerance: number;
}

export interface FlatResult extends Omit<CoincidentResult, 'merged' | 'removed' | 'pcurvesDropped'> {
  pieces: FlatPiece[];
}

/** Grid points per side of a face's (u, v) box, and points per loop piece for the box. */
const GRID = 6, ALONG = 8;

/** Each shell's pieces: its faces (rows) grouped by the edges their edge loops share, in the order first used. */
export function shellPieces(d: BrepData): number[][][] {
  const out: number[][][] = [];
  for (let s = 0; s < rowCount(d, 'shell'); s++) {
    const faces: number[] = [];
    for (let j = d.shell.first[s]!; j < d.shell.first[s]! + d.shell.count[s]!; j++) faces.push(d.faceUse.face[j]!);
    const parent = faces.map((_, i) => i);
    const find = (i: number): number => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
      return i;
    };
    // (Per edge row, the first of this shell's faces seen using it: a typed array, no hash per edge.)
    const first = new Int32Array(rowCount(d, 'edge')).fill(-1);
    faces.forEach((f, i) => {
      for (const c of coedgesOf(d, f)) {
        const e = d.coedge.edge[c]!, k = first[e]!;
        if (k < 0) first[e] = i;
        else parent[find(i)] = find(k);
      }
    });
    const group = new Map<number, number[]>();
    faces.forEach((f, i) => {
      const r = find(i);
      (group.get(r) ?? group.set(r, []).get(r)!).push(f);
    });
    out.push([...group.values()]);
  }
  return out;
}

/** A face's coedge rows, through its edge loops. */
function coedgesOf(d: BrepData, f: number): number[] {
  const out: number[] = [];
  for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
    if (d.loop.kind[l] !== LOOP_KIND.edge) continue;
    for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) out.push(c);
  }
  return out;
}

/** Whether every edge the faces use is used twice among them, once each way. */
function closed(d: BrepData, faces: number[]): boolean {
  const ways = new Map<number, [number, number]>();
  for (const f of faces) {
    for (const c of coedgesOf(d, f)) {
      const w = ways.get(d.coedge.edge[c]!) ?? [0, 0];
      w[d.coedge.orientation[c] === 0 ? 0 : 1]++;
      ways.set(d.coedge.edge[c]!, w);
    }
  }
  if (!ways.size) return false;
  for (const [a, b] of ways.values()) if (a !== 1 || b !== 1) return false;
  return true;
}

/** A face's points inside its loops (a grid over its (u, v) box), their outward normals, and the box. */
export interface FaceSamples {
  uv: number[]; points: number[]; normals: number[]; box: [number, number, number, number];
}

/** A face's samples (FaceSamples); none if none. */
export function samples(g: Geometry, d: BrepData, f: number): FaceSamples | undefined {
  const p = g.facePieces(f);
  if (p.status !== 'ok' || !p.coedge.length) return undefined;
  const box: [number, number, number, number] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let i = 0; i < p.coedge.length; i++) {
    const t0 = p.travel[2 * i]!, t1 = p.travel[2 * i + 1]!;
    const ts = Array.from({ length: ALONG + 1 }, (_, k) => t0 + (t1 - t0) * k / ALONG);
    const ev = g.evalCoedge(p.coedge[i]!, ts, 0);
    if (ev.status !== 'ok') return undefined;
    for (let k = 0; k < ts.length; k++) {
      const u = ev.values[3 * k]!, v = ev.values[3 * k + 1]!;
      box[0] = Math.min(box[0], u), box[1] = Math.max(box[1], u), box[2] = Math.min(box[2], v);
      box[3] = Math.max(box[3], v);
    }
  }
  if (!box.every(Number.isFinite)) return undefined;
  const grid: number[] = [];
  for (let i = 0; i < GRID; i++) {
    for (let j = 0; j < GRID; j++) {
      grid.push(box[0] + (box[1] - box[0]) * (i + 0.5) / GRID, box[2] + (box[3] - box[2]) * (j + 0.5) / GRID);
    }
  }
  const sides = g.classifyOnFace(f, grid);
  if (sides.status !== 'ok') return undefined;
  const uv: number[] = [];
  for (let k = 0; k < GRID * GRID; k++) {
    if (SIDE[sides.sides[k]!] === 'in') uv.push(grid[2 * k]!, grid[2 * k + 1]!);
  }
  if (!uv.length) return undefined;
  const ev = g.faceEval(f, uv, 1);
  if (ev.status !== 'ok') return undefined;
  const sense = d.face.sameSense[f] ? 1 : -1, points: number[] = [], normals: number[] = [];
  for (let k = 0; k < uv.length / 2; k++) {
    const x = ev.values.subarray(9 * k, 9 * k + 9);
    const n = [x[4]! * x[8]! - x[5]! * x[7]!, x[5]! * x[6]! - x[3]! * x[8]!, x[3]! * x[7]! - x[4]! * x[6]!];
    const len = Math.hypot(n[0]!, n[1]!, n[2]!);
    if (!(len > 0)) return undefined;
    points.push(x[0]!, x[1]!, x[2]!), normals.push(sense * n[0]! / len, sense * n[1]! / len, sense * n[2]! / len);
  }
  return { uv, points, normals, box };
}

/**
 * Whether every face of the piece has its points each within tol of a point inside an opposite face of it. `cached`,
 * optional: each face's samples, as samples() gives them, for a caller that asks of a face many times.
 */
export function onOpposites(g: Geometry, d: BrepData, faces: number[], tol: number,
  cached?: (f: number) => FaceSamples | undefined): boolean {
  const S = new Map<number, FaceSamples>();
  for (const f of faces) {
    const s = cached ? cached(f) : samples(g, d, f);
    if (!s) return false;
    S.set(f, s);
  }
  for (const f of faces) {
    const a = S.get(f)!, n = a.points.length / 3, met = new Uint8Array(n);
    let left = n;
    for (const h of faces) {
      if (h === f || !left) continue;
      const b = S.get(h)!, inv = g.invertSurface(d.face.surface[h]!, a.points, b.box, tol);
      if (inv.status !== 'ok') continue;
      const near: number[] = [], which: number[] = [];
      for (let k = 0; k < n; k++) {
        if (!met[k] && inv.distance[k]! <= tol) near.push(inv.params[2 * k]!, inv.params[2 * k + 1]!), which.push(k);
      }
      if (!which.length) continue;
      const sides = g.classifyOnFace(h, near, tol), ev = g.faceEval(h, near, 1);
      if (sides.status !== 'ok' || ev.status !== 'ok') continue;
      const sense = d.face.sameSense[h] ? 1 : -1;
      which.forEach((k, j) => {
        if (SIDE[sides.sides[j]!] === 'out') return;
        const x = ev.values.subarray(9 * j, 9 * j + 9);
        const m = [x[4]! * x[8]! - x[5]! * x[7]!, x[5]! * x[6]! - x[3]! * x[8]!, x[3]! * x[7]! - x[4]! * x[6]!];
        const dot = sense * (m[0]! * a.normals[3 * k]! + m[1]! * a.normals[3 * k + 1]! + m[2]! * a.normals[3 * k + 2]!);
        if (dot < 0) met[k] = 1, left--;
      });
    }
    if (left) return false;
  }
  return true;
}

/** The piece's area and signed volume (about its vertices' box's centre), or none where a measure fails. */
function measures(o: Oracle, d: BrepData, faces: number[]):
  { area: number; volume: number; error: number } | undefined {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const f of faces) {
    for (const c of coedgesOf(d, f)) {
      for (const v of [d.edge.start[d.coedge.edge[c]!]!, d.edge.end[d.coedge.edge[c]!]!]) {
        if (v < 0) continue;
        for (let i = 0; i < 3; i++) {
          lo[i] = Math.min(lo[i]!, d.vertex.point[3 * v + i]!), hi[i] = Math.max(hi[i]!, d.vertex.point[3 * v + i]!);
        }
      }
    }
  }
  const c: [number, number, number] = [0, 1, 2].map((i) => Number.isFinite(lo[i]!) ? (lo[i]! + hi[i]!) / 2 : 0) as
    [number, number, number];
  let area = 0, volume = 0, error = 0;
  for (const f of faces) {
    const m = o.face(f), flux = o.faceFlux(f, c);
    if (m.area.status !== 'ok' || !flux.every((e) => e.status === 'ok' && Number.isFinite(e.value))) return undefined;
    area += m.area.value;
    for (const e of flux) volume += e.value / 3, error += e.error / 3;
  }
  return { area, volume, error };
}

/** Drops each shell's flat pieces (see above): the model rewritten, the pieces, each row's given row; none if none. */
export function dropFlatPieces(geom: GeomModule, om: OracleModule, d: BrepData): FlatResult | undefined {
  const all = shellPieces(d);
  if (all.every((ps) => ps.length < 2)) return undefined;
  const tol = tolerances(d).part, flat: { faces: number[]; area: number; volume: number }[] = [];
  using g = new Geometry(geom, new Uint8Array(d.buffer));
  using o = new Oracle(om, d.buffer, { relTol: JUDGE_REL_TOL });
  for (const pieces of all) {
    if (pieces.length < 2) continue;
    const largest = pieces.reduce((a, b) => b.length > a.length ? b : a);
    for (const faces of pieces) {
      if (faces === largest || !closed(d, faces)) continue;
      const m = measures(o, d, faces);
      if (!m || Math.abs(m.volume) > tol * m.area / 2 + m.error) continue;
      if (onOpposites(g, d, faces, tol)) flat.push({ faces, area: m.area, volume: m.volume });
    }
  }
  if (!flat.length) return undefined;
  const t = new Topo(d);
  for (const x of flat) {
    for (const f of x.faces) {
      t.removedFaces.add(f);
      for (const c of coedgesOf(d, f)) t.deadEdges.add(d.coedge.edge[c]!);
    }
  }
  return { ...t.write(), pieces: flat.map((x) => ({ faces: x.faces.map((f) => d.face.id[f]!), area: x.area,
    volume: x.volume, tolerance: tol })) };
}
