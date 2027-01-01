// orientShells, in steps on the healed model, last:
//   - loops: in a shell whose every edge is used by two of its faces but some twice the same way, the faces turned
//     (sense and loops) so each edge is used once each way, the fewer per connected group of faces (a 2-colouring over
//     the shared edges; a shell where none exists, or whose faces to turn another shell uses, left as built), the
//     shell's kind then by its topology (closed);
//   - faces: a face whose loops run against its sense (cad-oracle's `orientation` flag: the loops' signed sum
//     negative, where that's its only flag and the face's area is more than 4 x its error and its perimeter times the
//     part's tolerance) where its neighbours agree with its loops (every edge it shares with another face used once
//     each way) gets its sense flipped to its loops', in closed shells and sheets alike, but only where its loops'
//     winding in 3D about its normal (loopWinding) confirms they run against it: the flag alone can be false; a face
//     with no neighbour to tell, or whose winding refuses or can't confirm the flip, is left as built, with a note;
//   - shells: a solid's closed shell facing into its material turned. Which way it faces is decided from its exact
//     geometry: the signed volume (cad-oracle's shellVolumes) and point classification (cad-oracle's RayShellSide,
//     with its second ray), reconciled (both agree: by it; one unsure: the other, with a warning; they disagree: left
//     as built, a warning). Which way it must face is by nesting (cad-oracle's nesting: the shells of the body holding
//     it): out where an even number do (an outer shell, a lump inside a void), in where an odd number do (a void); a
//     shell whose nesting can't be told is left as built.
// Turning a shell turns each of its faces: its sense flipped and its loops run the other way (each edge loop's coedge
// rows reversed in place, each orientation flipped; a coedge's range is in its edge's order, so it stays), the same
// operation undoing it, which healing again does before putting the source's values back.

import { BODY_KIND, type BrepData, LOOP_KIND, ORIENTATION, rowCount, SHELL_KIND, writeBrep } from '@ncotb/cad-brep';
import type { Geometry } from '@ncotb/cad-geom';
import { coded, type Diagnostic, type EdgeTwiceWhy, type LoopHeldWhy, type Row } from '@ncotb/cad-scene';
import { type Estimate, type FaceMeasure, Oracle, type OracleModule, shellVolumes, type ShellVolume }
  from '@ncotb/cad-oracle';
import type { ShellSide } from '@ncotb/cad-oracle/shell-side';
import { spaced } from '../measure.ts';
import { chained, loopArea } from './tight.ts';

/** One solid shell's verdict: turned or not, by what. */
export interface ShellVerdict {
  shell: number;
  volume: ShellVolume;
  /** Whether it faces the wrong way as built (then turned); unknown where the methods couldn't say. */
  wrong: boolean | undefined;
  by?: 'volume' | 'side' | 'both';
}

/** The face rows shell `s` uses. */
export function facesOf(model: BrepData, s: number): number[] {
  const out: number[] = [];
  for (let j = model.shell.first[s]!; j < model.shell.first[s]! + model.shell.count[s]!; j++) {
    out.push(model.faceUse.face[j]!);
  }
  return out;
}

/** Per edge row, the uses (coedge rows) of its faces' edge loops among `faces`. */
function edgeUses(model: BrepData, faces: Iterable<number>): Map<number, { face: number; c: number }[]> {
  const uses = new Map<number, { face: number; c: number }[]>();
  for (const f of faces) {
    for (let l = model.face.firstLoop[f]!; l < model.face.firstLoop[f]! + model.face.loopCount[f]!; l++) {
      if (model.loop.kind[l] !== LOOP_KIND.edge) continue;
      for (let c = model.loop.first[l]!; c < model.loop.first[l]! + model.loop.count[l]!; c++) {
        const e = model.coedge.edge[c]!;
        (uses.get(e) ?? uses.set(e, []).get(e)!).push({ face: f, c });
      }
    }
  }
  return uses;
}

/**
 * The faces step: the faces of shells whose loops run against their senses (`against`, the oracle's orientation
 * flag), split into those to flip (`inClosed`, `inSheets`: every edge they share with another face of their shell
 * used once each way, so the neighbours agree with the loops, and `confirm` agreeing that the loops run against the
 * sense, given the faces sharing its edges) and those left (`alone`: no neighbour shares an edge; `disputed`: a shared
 * edge used twice the same way; `refused`: `confirm` finds the loops with the sense; `unconfirmed`: `confirm` can't
 * tell).
 */
export function faceSenses(model: BrepData, against: (face: number) => boolean,
  confirm: (face: number, neighbours: readonly number[]) => boolean | undefined = () => true) {
  const inClosed: number[] = [], inSheets: number[] = [], alone: number[] = [], disputed: number[] = [];
  const refused: number[] = [], unconfirmed: number[] = [];
  const seen = new Set<number>();
  for (let s = 0; s < rowCount(model, 'shell'); s++) {
    const faces = [...new Set(facesOf(model, s))], uses = edgeUses(model, faces);
    for (const f of faces) {
      if (seen.has(f) || !against(f)) continue;
      seen.add(f);
      let shared = 0, agree = true;
      const neighbours = new Set<number>();
      // (The face's own edges, each once: not every edge of the shell per face flagged.)
      const own = new Set<number>();
      for (let l = model.face.firstLoop[f]!; l < model.face.firstLoop[f]! + model.face.loopCount[f]!; l++) {
        if (model.loop.kind[l] !== LOOP_KIND.edge) continue;
        for (let c = model.loop.first[l]!; c < model.loop.first[l]! + model.loop.count[l]!; c++) {
          own.add(model.coedge.edge[c]!);
        }
      }
      for (const e of own) {
        const u = uses.get(e)!;
        const mine = u.filter((x) => x.face === f), others = u.filter((x) => x.face !== f);
        if (!mine.length || !others.length) continue;
        shared++;
        for (const x of others) neighbours.add(x.face);
        // (Used once each way across the pair: a forward and a reversed use.)
        const dir = (x: { c: number }) => model.coedge.orientation[x.c];
        if (!(u.length === 2 && dir(u[0]!) !== dir(u[1]!))) agree = false;
      }
      if (!shared) alone.push(f);
      else if (!agree) disputed.push(f);
      else {
        const c = confirm(f, [...neighbours]);
        (c === undefined ? unconfirmed : !c ? refused : model.shell.kind[s] === 1 ? inClosed : inSheets).push(f);
      }
    }
  }
  return { inClosed, inSheets, alone, disputed, refused, unconfirmed };
}

/**
 * Whether a face's surface closes round what its loops leave out too: closed both ways (a torus), or one way with a
 * pole at each end of the other (a sphere), or not told (faceInfo or the singularities failing). Its loops may then
 * run against its sense rightly (the face the surface less what they bound: tess-kerne's edges.cpp meshes a sphere's
 * or torus's face with one loop so where its neighbours confirm it, LMP1 #172535's tori among them), and the
 * oracle's orientation flag has been wrong on such tori (their loops integrated a period off).
 */
export function closedRound(g: Geometry, model: BrepData, f: number): boolean {
  const info = g.faceInfo(f);
  if (info.status !== 'ok') return true;
  if (info.uPeriod > 0 && info.vPeriod > 0) return true;
  const sing = g.surfaceSingularities(model.face.surface[f]!);
  return sing.status !== 'ok' || sing.singularities.length >= 2;
}

/**
 * The faces step's confirmation that a face's loops run against its sense (faceSenses' `confirm`): its loops' 3D
 * winding (loopWinding) where that tells; else, on a surface that doesn't close round (closedRound), its neighbours
 * (the faces sharing its edges, each used once each way, so its loops run with theirs): more of them whose loops run
 * with their senses than against. A neighbour's side: its winding, a neighbour this step flips (`flagged`, its winding
 * against) counted with; where its winding can't tell, the oracle's measure (`measure`) where its area is more than
 * 4 x its error and it has no flag but orientation or a projected boundary; else, or on a surface closing round, none.
 * Undefined (left) where neither tells.
 */
export function confirmAgainst(g: Geometry, model: BrepData, f: number, neighbours: readonly number[],
  flagged: (face: number) => boolean, measure: (face: number) => FaceMeasure): boolean | undefined {
  const w = loopWinding(g, model, f);
  if (w !== undefined) return w === -1;
  if (closedRound(g, model, f)) return undefined;
  const side = (n: number): 1 | -1 | undefined => {
    const v = loopWinding(g, model, n);
    if (v === -1 && flagged(n)) return 1;
    if (v !== undefined) return v;
    if (closedRound(g, model, n)) return undefined;
    const m = measure(n);
    if (m.area.status !== 'ok' || !(m.area.value > 4 * m.area.error)) return undefined;
    if (!m.flags.every((x) => x === 'orientation' || x === 'projectedBoundary')) return undefined;
    return m.flags.includes('orientation') ? -1 : 1;
  };
  let with_ = 0, against = 0;
  for (const n of neighbours) {
    const s = side(n);
    if (s === 1) with_++;
    else if (s === -1) against++;
  }
  return with_ > against ? true : undefined;
}

/** loopWinding's samples per edge, and its grid's points across the face's (u, v) box each way. */
const WINDING_SAMPLES = 24, WINDING_GRID = 24;

/**
 * Which way a face's loops run about its normal (its sense applied), independently of the oracle's signed sum: their
 * winding in 3D about the normal at a point inside the face, projected onto the tangent plane there. The point: on a
 * grid over the loops' (u, v) box, the one inside them (whichever way they run) farthest from them. The loops: the
 * model's own, each edge loop's coedges in order, each its edge's 3D curve sampled the way the coedge uses it (not
 * facePieces' p-curves, which are turned so the face lies on their left, hiding the answer). 1: with the sense; -1:
 * against it; undefined where it can't be told: where the surface closes round what the loops leave out too (a
 * torus, a sphere: the face may be the surface less what they bound, so its loops may run against its sense
 * rightly), where loops running round a period bound no face, where no point is inside or the projection is edge-on
 * (a band round a cylinder seen from its side winds 0), or where the side the face lies on at the loops' sample
 * nearest the point (left of their direction about the normal, or right) says otherwise (a strip curved past a half
 * turn folds in projection).
 */
export function loopWinding(g: Geometry, model: BrepData, f: number): 1 | -1 | undefined {
  const info = g.faceInfo(f);
  if (info.status !== 'ok') return undefined;
  const P2 = [info.uPeriod, info.vPeriod];
  if (closedRound(g, model, f)) return undefined;
  const samples = (t0: number, t1: number) => spaced(t0, t1, WINDING_SAMPLES + 1);
  const p = g.facePieces(f);
  if (p.status !== 'ok' || !p.coedge.length) return undefined;
  const uv: number[] = [], starts: number[] = [];
  for (let k = 0; k < p.coedge.length; k++) {
    starts.push(uv.length / 2);
    const e = g.evalCoedge(p.coedge[k]!, samples(p.travel[2 * k]!, p.travel[2 * k + 1]!), 0);
    if (e.status !== 'ok') return undefined;
    // (Values: 3 per point, z 0; a point not evaluated skipped.)
    for (let i = 0; i <= WINDING_SAMPLES; i++) if (e.statuses[i] === 0) uv.push(e.values[3 * i]!, e.values[3 * i + 1]!);
  }
  if (!uv.every(Number.isFinite)) return undefined;
  const end = (k: number) => k + 1 < starts.length ? starts[k + 1]! : uv.length / 2;
  // Where the surface closes one way, the loops' travels round it summed (each piece's, from its first point to its
  // last): a whole period, not cancelling (a band's two loops run opposite ways), they bound no face
  // (Checking_Fixture_Clamping #5594's #8400, its one loop round its cylinder once). (Not half: a loop closed along a
  // pole line, not a piece, travels anything up to one, PRO7071 #403's half cones' pi.)
  for (const c of [0, 1]) {
    if (!(P2[c]! > 0)) continue;
    let sum = 0;
    for (let k = 0; k < starts.length; k++) sum += uv[2 * (end(k) - 1) + c]! - uv[2 * starts[k]! + c]!;
    if (Math.abs(sum) > 0.9 * P2[c]!) return undefined;
  }
  const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
  for (let i = 0; i < uv.length; i++) {
    lo[i % 2] = Math.min(lo[i % 2]!, uv[i]!), hi[i % 2] = Math.max(hi[i % 2]!, uv[i]!);
  }
  const grid: number[] = [];
  for (let i = 0; i < WINDING_GRID; i++) {
    for (let j = 0; j < WINDING_GRID; j++) {
      grid.push(lo[0]! + (hi[0]! - lo[0]!) * (i + 0.5) / WINDING_GRID,
        lo[1]! + (hi[1]! - lo[1]!) * (j + 0.5) / WINDING_GRID);
    }
  }
  // Inside by the loops' (u, v) pieces alone, whichever way they run (geom2d's classification goes by their
  // direction, so a face whose loops run against its sense comes out the complement): crossings even or odd of a ray
  // along +v where u closes, else along +u, the other coordinate (`across`) folded by its period.
  const along = P2[0]! > 0 ? 1 : 0, across = 1 - along, period = P2[across]!;
  const inside = (x: number, y: number) => {
    let n = 0;
    for (let k = 0; k < starts.length; k++) {
      for (let i = starts[k]! + 1; i < end(k); i++) {
        const a = [uv[2 * i - 2]! - x, uv[2 * i - 1]! - y], b = [uv[2 * i]! - x, uv[2 * i + 1]! - y];
        if (period > 0) {
          const shift = Math.round((a[across]! + b[across]!) / 2 / period) * period;
          a[across] = a[across]! - shift, b[across] = b[across]! - shift;
        }
        if ((a[across]! > 0) === (b[across]! > 0)) continue;
        const t = a[across]! / (a[across]! - b[across]!);
        if (a[along]! + t * (b[along]! - a[along]!) > 0) n++;
      }
    }
    return n % 2 === 1;
  };
  let best = -1, far = 0;
  for (let k = 0; k < grid.length / 2; k++) {
    const x = grid[2 * k]!, y = grid[2 * k + 1]!;
    if (!inside(x, y)) continue;
    let m = Infinity;
    for (let i = 0; i < uv.length; i += 2) m = Math.min(m, Math.hypot(uv[i]! - x, uv[i + 1]! - y));
    if (m > far) far = m, best = k;
  }
  if (best < 0) return undefined;
  const at = g.faceEval(f, [grid[2 * best]!, grid[2 * best + 1]!], 1);
  if (at.status !== 'ok' || at.statuses[0] !== 0) return undefined;
  const v = at.values, P = [v[0]!, v[1]!, v[2]!], su = [v[3]!, v[4]!, v[5]!], sv = [v[6]!, v[7]!, v[8]!];
  const cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!,
    a[0]! * b[1]! - a[1]! * b[0]!];
  const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const N = cross(su, sv).map((x) => model.face.sameSense[f] ? x : -x), nl = Math.hypot(...N);
  if (!(nl > 0)) return undefined;
  const n = N.map((x) => x / nl), a = Math.abs(n[0]!) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const e1u = a.map((x, c) => x - dot(a, n) * n[c]!), e1 = e1u.map((x) => x / Math.hypot(...e1u)), e2 = cross(n, e1);
  let total = 0, near = Infinity, side = 0;
  for (let l = model.face.firstLoop[f]!; l < model.face.firstLoop[f]! + model.face.loopCount[f]!; l++) {
    if (model.loop.kind[l] !== LOOP_KIND.edge) continue;
    let prev: number | undefined;
    for (let c = model.loop.first[l]!; c < model.loop.first[l]! + model.loop.count[l]!; c++) {
      const e = model.coedge.edge[c]!, curve = model.edge.curve[e]!;
      if (curve < 0) continue;
      const ep = g.edgeParams(e);
      if (ep.status !== 'ok') return undefined;
      const [t0, t1] = model.coedge.orientation[c] === ORIENTATION.reversed ? [ep.t1, ep.t0] : [ep.t0, ep.t1];
      const ev = g.evalCurve(curve, samples(t0, t1), 0);
      if (ev.status !== 'ok') return undefined;
      const at3 = (i: number) => [0, 1, 2].map((k) => ev.values[3 * i + k]!);
      for (let i = 0; i <= WINDING_SAMPLES; i++) {
        if (ev.statuses[i] !== 0) continue;
        const X = [0, 1, 2].map((k) => ev.values[3 * i + k]! - P[k]!), ang = Math.atan2(dot(X, e2), dot(X, e1));
        const dist = Math.hypot(...X);
        if (dist < near) {
          // (The interior's side of the boundary at its sample nearest the point: P - B against n x T.)
          const a = at3(Math.max(0, i - 1)), b = at3(Math.min(WINDING_SAMPLES, i + 1));
          const T = b.map((x, k) => x - a[k]!);
          near = dist, side = Math.sign(dot(cross(n, T), X.map((x) => -x)));
        }
        if (prev !== undefined) {
          let d = ang - prev;
          while (d > Math.PI) d -= 2 * Math.PI;
          while (d < -Math.PI) d += 2 * Math.PI;
          total += d;
        }
        prev = ang;
      }
    }
  }
  const w = total / (2 * Math.PI), r = Math.round(w);
  return Math.abs(w - r) <= 0.1 && (r === 1 || r === -1) && side === r ? r : undefined;
}

/**
 * The loops step: per shell whose every edge is used by two of its faces, some twice the same way, the faces to turn
 * so each edge is used once each way (`turn`, by shell), or why it's left (`left`).
 */
export function loopTurns(model: BrepData):
  { turn: Map<number, number[]>; left: { shell: number; why: EdgeTwiceWhy }[] } {
  const turn = new Map<number, number[]>(), left: { shell: number; why: EdgeTwiceWhy }[] = [];
  const users = new Map<number, number>();
  for (let s = 0; s < rowCount(model, 'shell'); s++) {
    for (const f of new Set(facesOf(model, s))) users.set(f, (users.get(f) ?? 0) + 1);
  }
  for (let s = 0; s < rowCount(model, 'shell'); s++) {
    const faces = [...new Set(facesOf(model, s))], uses = edgeUses(model, faces);
    let same = false, twice = true;
    for (const u of uses.values()) {
      if (u.length !== 2) twice = false;
      else if (model.coedge.orientation[u[0]!.c] === model.coedge.orientation[u[1]!.c]) same = true;
    }
    if (!twice || !same) continue;
    // Faces turned or not (0, 1) so that across each edge the uses differ: same-way uses, one of the two turned.
    const adj = new Map<number, { g: number; flip: number }[]>();
    let ok = true;
    for (const u of uses.values()) {
      const [a, b] = u as [{ face: number; c: number }, { face: number; c: number }];
      const flip = model.coedge.orientation[a.c] === model.coedge.orientation[b.c] ? 1 : 0;
      if (a.face === b.face) { if (flip) ok = false; continue; }
      (adj.get(a.face) ?? adj.set(a.face, []).get(a.face)!).push({ g: b.face, flip });
      (adj.get(b.face) ?? adj.set(b.face, []).get(b.face)!).push({ g: a.face, flip });
    }
    const colour = new Map<number, number>(), out: number[] = [];
    for (const f0 of faces) {
      if (!ok || colour.has(f0)) continue;
      const group = [f0];
      colour.set(f0, 0);
      for (let i = 0; i < group.length && ok; i++) {
        const f = group[i]!;
        for (const { g, flip } of adj.get(f) ?? []) {
          const want = colour.get(f)! ^ flip;
          if (!colour.has(g)) colour.set(g, want), group.push(g);
          else if (colour.get(g) !== want) ok = false;
        }
      }
      const ones = group.filter((f) => colour.get(f) === 1), zeros = group.filter((f) => colour.get(f) === 0);
      for (const f of ones.length <= zeros.length ? ones : zeros) out.push(f);
    }
    if (!ok) left.push({ shell: s, why: 'noTurning' });
    else if (out.some((f) => users.get(f)! > 1)) left.push({ shell: s, why: 'sharedFace' });
    else turn.set(s, out);
  }
  return { turn, left };
}

/** loopReversals' result: the loops to reverse, their faces (rows), and the coedges it visited (its work). */
export interface LoopReversals {
  /** Edge loop rows, ascending. */
  loops: number[];
  /** Their faces' rows, ascending, each once. */
  faces: number[];
  /** Per face, in `faces`' order: its full loops picked (in `loops`) and its clean ones, whose winding loopSigns
   * compares them with. */
  picks: { face: number; full: number[]; clean: number[] }[];
  /** Coedges visited, for a test of its growth. */
  visited: number;
}

/**
 * The loops step's first part (loopsReversed): per shell, the edge loops that alone run the wrong way. An edge
 * conflicts where the shell uses it exactly twice, by two faces, the same way both times; a loop is full where every
 * one of its coedges conflicts, clean where none does. A full loop is reversed (its face's sense kept) where its face
 * has another loop that's clean (the face's own evidence which way it runs: ec_exhaust-A #3141's outline against its
 * hole, which agrees with the bore) and no conflicting edge's other use is in a loop that's full too (then which of
 * the two is wrong isn't told: the k1 model's hole beside its single-loop face). Faces of one loop, loose faces and a
 * face two shells use are never touched: whole faces are loopTurns'. One pass over the shell's coedges, each edge's
 * uses counted by its row. Topology can't tell such a loop from one whose neighbours are what's turned (a hole's rim
 * faces sewn the other way): loopSigns judges the picks by winding.
 */
export function loopReversals(model: BrepData): LoopReversals {
  const nc = rowCount(model, 'coedge'), ne = rowCount(model, 'edge');
  const loopOf = new Int32Array(nc).fill(-1), faceOf = new Int32Array(nc).fill(-1);
  // (Per edge row, its uses in the shell being read: how many, the first two's coedges, and the shell they were counted
  // for, so the arrays serve every shell without being cleared.)
  const n = new Int32Array(ne), first = new Int32Array(ne), second = new Int32Array(ne);
  const seen = new Int32Array(ne).fill(-1);
  const fullAt = new Int32Array(rowCount(model, 'loop')).fill(-1), fullIs = new Uint8Array(rowCount(model, 'loop'));
  const users = new Int32Array(rowCount(model, 'face'));
  for (let s = 0; s < rowCount(model, 'shell'); s++) for (const f of new Set(facesOf(model, s))) users[f]!++;
  const loops: number[] = [], faces = new Set<number>(), picks: LoopReversals['picks'] = [];
  let visited = 0;
  for (let s = 0; s < rowCount(model, 'shell'); s++) {
    const fs = [...new Set(facesOf(model, s))];
    for (const f of fs) {
      for (let l = model.face.firstLoop[f]!; l < model.face.firstLoop[f]! + model.face.loopCount[f]!; l++) {
        if (model.loop.kind[l] !== LOOP_KIND.edge) continue;
        for (let c = model.loop.first[l]!; c < model.loop.first[l]! + model.loop.count[l]!; c++) {
          visited++;
          const e = model.coedge.edge[c]!;
          loopOf[c] = l, faceOf[c] = f;
          if (seen[e] !== s) seen[e] = s, n[e] = 0;
          if (n[e] === 0) first[e] = c;
          else if (n[e] === 1) second[e] = c;
          n[e]!++;
        }
      }
    }
    // The other use of coedge c's edge where it conflicts, else -1.
    const other = (c: number) => {
      const e = model.coedge.edge[c]!, a = first[e]!, b = second[e]!;
      if (n[e] !== 2 || faceOf[a] === faceOf[b]) return -1;
      if (model.coedge.orientation[a] !== model.coedge.orientation[b]) return -1;
      return c === a ? b : a;
    };
    // (Each loop's answer kept for this shell: the guard asks of a neighbour's loop once per conflicting coedge.)
    const full = (l: number) => {
      if (fullAt[l] === s) return fullIs[l] === 1;
      const a = model.loop.first[l]!, m = model.loop.count[l]!;
      let all = m > 0;
      for (let c = a; c < a + m && all; c++) { visited++; if (other(c) < 0) all = false; }
      fullAt[l] = s, fullIs[l] = all ? 1 : 0;
      return all;
    };
    for (const f of fs) {
      if (users[f]! > 1) continue;
      const own: number[] = [];
      for (let l = model.face.firstLoop[f]!; l < model.face.firstLoop[f]! + model.face.loopCount[f]!; l++) {
        if (model.loop.kind[l] === LOOP_KIND.edge) own.push(l);
      }
      if (own.length < 2) continue;
      const fulls = own.filter(full);
      if (!fulls.length) continue;
      const clean = own.some((l) => {
        for (let c = model.loop.first[l]!; c < model.loop.first[l]! + model.loop.count[l]!; c++) {
          visited++;
          if (other(c) >= 0) return false;
        }
        return true;
      });
      if (!clean) continue;
      let told = true;
      for (const l of fulls) {
        for (let c = model.loop.first[l]!; c < model.loop.first[l]! + model.loop.count[l]! && told; c++) {
          visited++;
          if (full(loopOf[other(c)]!)) told = false;
        }
      }
      if (!told) continue;
      for (const l of fulls) loops.push(l);
      faces.add(f);
      const cleans = own.filter((l) => {
        for (let c = model.loop.first[l]!; c < model.loop.first[l]! + model.loop.count[l]!; c++) {
          if (other(c) >= 0) return false;
        }
        return true;
      });
      picks.push({ face: f, full: fulls, clean: cleans });
    }
  }
  picks.sort((a, b) => a.face - b.face);
  return { loops: loops.sort((a, b) => a - b), faces: [...faces].sort((a, b) => a - b), picks, visited };
}

/** Samples a use for its loop's (u, v) area. */
const AREA_SAMPLES = 17;

/** A loop loopReversals picked that loopSigns left as it is: its clean partner and both signed (u, v) areas. */
export interface HeldLoop {
  /** The face's row. */
  face: number;
  /** The loop's row. */
  loop: number;
  /** The clean loop of its face it was compared with (the first that held it). */
  partner: number;
  /** The loop's signed (u, v) area (NaN where not read, or where it winds a period). */
  area: number;
  /** Its partner's. */
  partnerArea: number;
  /** The larger of the two areas' rounding bounds (NaN where either wasn't read). */
  bound: number;
  /** Why it's held. */
  why: LoopHeldWhy;
}

/**
 * Loop l's signed (u, v) area on face surface's periods (tight.ts' loopArea: NaN where it winds one), from its uses
 * sampled along the way each runs; undefined where its uses don't chain or one can't be evaluated.
 */
function loopUvArea(g: Geometry, model: BrepData, l: number, pu: number, pv: number):
  { area: number; noise: number } | undefined {
  const cs = chained(model, l);
  if (!cs) return undefined;
  const uv: number[] = [];
  for (const c of cs) {
    const r = g.edgeParams(model.coedge.edge[c]!);
    if (r.status !== 'ok' || !Number.isFinite(r.t0) || !Number.isFinite(r.t1)) return undefined;
    const fwd = model.coedge.orientation[c] === ORIENTATION.forward;
    const t = fwd ? spaced(r.t0, r.t1, AREA_SAMPLES) : spaced(r.t1, r.t0, AREA_SAMPLES);
    const ev = g.evalCoedge(c, t, 0);
    if (ev.status !== 'ok' || ev.statuses.some((x) => x)) return undefined;
    const st = ev.values.length / t.length;
    for (let i = 0; i < t.length; i++) uv.push(ev.values[st * i]!, ev.values[st * i + 1]!);
  }
  return loopArea(uv, pu, pv);
}

/**
 * loopReversals' picks (the loops step's first part, topology's) judged by winding: a full loop is reversed only
 * where, as it stands, it winds in (u, v) the same way as each clean loop of its face (their signed areas, each past
 * its rounding bound, of one sign: a hole running as its outline does, or an outline as its hole, ec_exhaust-A's
 * flanges). Where they already wind opposite ways the loops agree with each other and the neighbours using the full
 * loop's edges the same way are what's turned (a hole's rim sewn the other way, wgehaeuse_surface's and the k1
 * model's): held, the loops step and the faces step left to them. Also held where a loop's area is within its bound,
 * winds a period, or can't be read.
 */
export function loopSigns(g: Geometry, model: BrepData, picked: LoopReversals):
  { loops: number[]; faces: number[]; held: HeldLoop[] } {
  const loops: number[] = [], faces: number[] = [], held: HeldLoop[] = [];
  for (const p of picked.picks) {
    const si = g.surfaceInfo(model.face.surface[p.face]!);
    const pu = si.status === 'ok' ? si.uPeriod : 0, pv = si.status === 'ok' ? si.vPeriod : 0;
    const areas = new Map<number, ReturnType<typeof loopUvArea>>();
    const area = (l: number) => {
      if (!areas.has(l)) areas.set(l, si.status === 'ok' ? loopUvArea(g, model, l, pu, pv) : undefined);
      return areas.get(l);
    };
    let reversed = false;
    for (const l of p.full) {
      let hold: HeldLoop | undefined;
      for (const k of p.clean) {
        const a = area(l), b = area(k);
        const why: LoopHeldWhy | undefined = !a || !b ? 'unread'
          : Number.isNaN(a.area) || Number.isNaN(b.area) ? 'winds'
          : !(Math.abs(a.area) > a.noise) || !(Math.abs(b.area) > b.noise) ? 'withinBound'
          : (a.area > 0) !== (b.area > 0) ? 'opposite' : undefined;
        if (why) {
          hold = { face: p.face, loop: l, partner: k, area: a?.area ?? NaN, partnerArea: b?.area ?? NaN,
            bound: a && b ? Math.max(a.noise, b.noise) : NaN, why };
          break;
        }
      }
      if (hold) held.push(hold);
      else loops.push(l), reversed = true;
    }
    if (reversed) faces.push(p.face);
  }
  return { loops: loops.sort((a, b) => a - b), faces, held };
}

/** The model with the faces' senses flipped (loops as they are). */
export function flipSenses(model: BrepData, faces: Iterable<number>): BrepData {
  const set = new Set(faces);
  return writeBrep((c) => {
    const col = (model as unknown as Record<string, Record<string, ArrayLike<number>>>)[c.table]![c.column]!;
    if (c.table !== 'face' || c.column !== 'sameSense') return col;
    const x = Uint8Array.from(col);
    for (const f of set) x[f] = x[f] ? 0 : 1;
    return x;
  });
}

/**
 * The shells step's verdicts for every solid's shell, with what was said (disagreements, one method deciding
 * alone as warnings, shells sharing faces or whose nesting can't be told left as built). `sides` the point
 * classification (none: the volume alone, nothing said for it). `faces` and `flux`: face measures and fluxes already
 * taken on this model at judging's relTol (JUDGE_REL_TOL), as shellVolumes takes them.
 */
export function shellVerdicts(model: BrepData, module: OracleModule, sides?: ShellSide,
  faces?: (face: number) => FaceMeasure | undefined,
  flux?: (face: number, center: [number, number, number]) => [Estimate, Estimate, Estimate] | undefined):
  { verdicts: ShellVerdict[]; diagnostics: Diagnostic[] } {
  const volumes = new Map(shellVolumes(module, model, { ...sides ? { sides } : {}, ...faces ? { faces } : {},
    ...flux ? { flux } : {} }).map((v) => [v.shell, v]));
  const diagnostics: Diagnostic[] = [], verdicts: ShellVerdict[] = [];
  const name = (s: number): Row => ({ id: model.shell.id[s]!, row: s });
  const users = new Map<number, number>();
  for (let s = 0; s < rowCount(model, 'shell'); s++) {
    for (const f of new Set(facesOf(model, s))) users.set(f, (users.get(f) ?? 0) + 1);
  }
  using o = new Oracle(module, model.buffer);
  for (let b = 0; b < rowCount(model, 'body'); b++) {
    if (model.body.kind[b] !== BODY_KIND.solid) continue;
    const members: number[] = [];
    for (let j = model.body.first[b]!; j < model.body.first[b]! + model.body.count[b]!; j++) {
      members.push(model.member.ref[j]!);
    }
    // How many of the body's shells hold each (-1 where it can't be told): even, it must face out; odd, in.
    const parent = members.length > 1 ? o.nesting(b) : [-1];
    const depth = members.map((_, i) => {
      let n = 0, k = parent[i];
      while (k !== undefined && k >= 0) {
        if (++n > members.length) return -1;
        k = parent[k];
      }
      // (Ended at none, -1: that deep; at -2 (unknown) or no answer: not told.)
      return k === -1 ? n : -1;
    });
    members.forEach((s, i) => {
      const v = volumes.get(s);
      if (!v) return;
      if (depth[i]! < 0) {
        verdicts.push({ shell: s, volume: v, wrong: undefined });
        return;
      }
      const out = depth[i]! % 2 === 0;
      const byVolume = v.known ? v.volume > 0 : undefined;
      const bySide = v.side === 'outside' ? true : v.side === 'inside' ? false : undefined;
      if (byVolume !== undefined && bySide !== undefined && byVolume !== bySide) {
        diagnostics.push(coded('warning', 'heal.shellDisagrees', { shell: name(s), volume: v.volume,
          side: v.side === 'outside' ? 'outside' : 'inside' }));
        verdicts.push({ shell: s, volume: v, wrong: undefined });
        return;
      }
      const facesOut = byVolume ?? bySide;
      if (facesOut === undefined) { verdicts.push({ shell: s, volume: v, wrong: undefined }); return; }
      const by = byVolume !== undefined && bySide !== undefined ? 'both' : byVolume !== undefined ? 'volume' : 'side';
      const wrong = facesOut !== out;
      // (One method alone, where the other was asked: said where it turns the shell.)
      if (wrong && by !== 'both' && !(by === 'volume' && !sides)) {
        diagnostics.push(by === 'volume'
          ? coded('warning', 'heal.shellOrientedBy', { shell: name(s), by, ...(v.sideWhy ? { why: v.sideWhy } : {}) })
          : coded('warning', 'heal.shellOrientedBy', { shell: name(s), by, ...(v.why ? { why: v.why } : {}) }));
      }
      if (wrong && [...new Set(facesOf(model, s))].some((f) => users.get(f)! > 1)) {
        diagnostics.push(coded('warning', 'heal.shellShares', { shell: name(s) }));
        verdicts.push({ shell: s, volume: v, wrong: undefined });
        return;
      }
      verdicts.push({ shell: s, volume: v, wrong, by });
    });
  }
  return { verdicts, diagnostics };
}

/**
 * The model with the shells' faces turned (turnFaces).
 */
export function turnShells(model: BrepData, shells: Iterable<number>): { model: BrepData; perm: Int32Array } {
  const faces = new Set<number>();
  for (const s of shells) for (const f of facesOf(model, s)) faces.add(f);
  return turnFaces(model, faces);
}

/** A shell's kind by its topology: closed where every edge its faces' edge loops use is used twice, once each way. */
export function shellKind(model: BrepData, s: number): number {
  for (const u of edgeUses(model, new Set(facesOf(model, s))).values()) {
    if (u.length !== 2 || model.coedge.orientation[u[0]!.c] === model.coedge.orientation[u[1]!.c]) return 2;
  }
  return 1;
}

/**
 * The model with the faces turned (each face's sense flipped, each edge loop's coedge rows reversed in place and their
 * orientations flipped; with `sense` false the senses kept, only the loops reversed: the face's other side), the kinds
 * of the shells using them by their topology again and their bodies' by those, and `perm`, the coedge rows' map (new
 * row to old: its own inverse), for what's indexed by coedge (the analysis's rows). The same call on the result with
 * the same faces gives the model back.
 */
export function turnFaces(model: BrepData, faces: ReadonlySet<number>, sense = true):
  { model: BrepData; perm: Int32Array } {
  const loops: number[] = [];
  for (const f of faces) {
    for (let l = model.face.firstLoop[f]!; l < model.face.firstLoop[f]! + model.face.loopCount[f]!; l++) loops.push(l);
  }
  return turnLoops(model, loops, faces, sense ? faces : new Set());
}

/**
 * The model with edge loops `loops` (rows) reversed as turnFaces reverses a face's, their faces' senses kept, the
 * shells' and bodies' kinds by topology again, and `perm` as turnFaces gives it. `faces` the loops' faces (rows).
 */
export function reverseLoops(model: BrepData, loops: readonly number[], faces: ReadonlySet<number>):
  { model: BrepData; perm: Int32Array } {
  return turnLoops(model, loops, faces, new Set());
}

/** turnFaces and reverseLoops: `loops` reversed (vertex loops left), the senses of `senses` flipped. */
function turnLoops(model: BrepData, loops: readonly number[], faces: ReadonlySet<number>,
  senses: ReadonlySet<number>): { model: BrepData; perm: Int32Array } {
  const nc = rowCount(model, 'coedge'), perm = Int32Array.from({ length: nc }, (_, i) => i);
  const flipped = new Uint8Array(nc);
  for (const l of loops) {
    if (model.loop.kind[l] !== LOOP_KIND.edge) continue;
    const a = model.loop.first[l]!, n = model.loop.count[l]!;
    for (let i = 0; i < n; i++) perm[a + i] = a + n - 1 - i, flipped[a + i] = 1;
  }
  const turn = (o: number) => o === ORIENTATION.forward ? ORIENTATION.reversed
    : o === ORIENTATION.reversed ? ORIENTATION.forward : o;
  type Col = ArrayLike<number> & { slice(): ArrayLike<number> };
  const out = writeBrep((c) => {
    const col = (model as unknown as Record<string, Record<string, Col>>)[c.table]![c.column]!;
    if (senses.size && c.table === 'face' && c.column === 'sameSense') {
      const x = Uint8Array.from(col as ArrayLike<number>);
      for (const f of senses) x[f] = x[f] ? 0 : 1;
      return x;
    }
    if (c.table !== 'coedge') return col;
    const x = col.slice() as unknown as { [i: number]: number; length: number };
    for (let r = 0; r < nc; r++) {
      for (let w = 0; w < c.width; w++) x[r * c.width + w] = col[perm[r]! * c.width + w]!;
    }
    if (c.column === 'orientation') for (let r = 0; r < nc; r++) if (flipped[r]) x[r] = turn(x[r]!);
    return x as ArrayLike<number>;
  });
  // The kinds of the shells whose faces turned, by their topology now.
  const shells = new Set<number>();
  for (let s = 0; s < rowCount(out, 'shell'); s++) if (facesOf(out, s).some((f) => faces.has(f))) shells.add(s);
  const kinds = Uint8Array.from(out.shell.kind);
  let changed = false;
  for (const s of shells) {
    const k = shellKind(out, s);
    if (k !== kinds[s]) kinds[s] = k, changed = true;
  }
  if (!changed) return { model: out, perm };
  // The bodies of those shells by their kinds now (cad-brep's rules 8 and 11): one that holds an open shell a sheet
  // (a solid's shells are closed), a sheet of one closed shell a solid.
  const bodies = Uint8Array.from(out.body.kind);
  for (let b = 0; b < rowCount(out, 'body'); b++) {
    if (bodies[b] === BODY_KIND.wire) continue;
    const ms = Array.from(out.member.ref.subarray(out.body.first[b]!, out.body.first[b]! + out.body.count[b]!));
    if (!ms.some((x) => shells.has(x))) continue;
    if (ms.some((x) => kinds[x] !== SHELL_KIND.closed)) bodies[b] = BODY_KIND.sheet;
    else if (ms.length === 1) bodies[b] = BODY_KIND.solid;
  }
  return { model: writeBrep((c) => c.table === 'shell' && c.column === 'kind' ? kinds
    : c.table === 'body' && c.column === 'kind' ? bodies
    : (out as unknown as Record<string, Record<string, ArrayLike<number>>>)[c.table]![c.column]!), perm };
}
