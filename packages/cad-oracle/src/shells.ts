// A closed shell's signed volume from its faces' exact geometry (the divergence theorem: the sum over its faces of
// (p - c) . n / 3, faceFlux about its box's centre c), with an error estimate, for orienting shells
// (cad-heal's orientShells): positive, the shell faces out of what it encloses; negative, into it. Unknown where it
// can't be sure of the sign. Beside it, a ShellSide's answer (point classification: shell-side.ts's RayShellSide).

import { type Estimate, type FaceMeasure, Oracle, type OracleModule, type OracleWhy, trusted } from './index.ts';
import { JUDGE_REL_TOL, type ModelLike } from './judge.ts';
// (A type only: shell-side.ts imports this module.)
import type { ShellSide } from './shell-side.ts';

/** cad-brep's layout.ts kinds this reads (cad-oracle doesn't depend on cad-brep at runtime). */
const SOLID = 1, CLOSED = 1, VERTEX_LOOP = 2;
/**
 * A face's area must be within this of its value for the shell's volume to be known: healing's own level, tighter than
 * judging's (judge.ts's JUDGE_RELATIVE), as a volume's sign decides which way a shell is turned.
 */
const FACE_RELATIVE = 1e-3;
/** The volume's sign is known where |V| exceeds this many times its error estimate. */
const SIGN_MARGIN = 4;

/**
 * Why a shell's volume's sign isn't sure: not closed, a face's area not trusted or its moments failed (its row), or
 * |V| within `margin` x its error.
 */
export type ShellVolumeWhy = { kind: 'notClosed' } | { kind: 'areaUntrusted' | 'momentsFailed'; face: number }
  | { kind: 'signUnsure'; margin: number };

/** A ShellVolumeWhy's words, for people: nothing reads them back. */
export function shellVolumeWhyWords(w: ShellVolumeWhy): string {
  switch (w.kind) {
    case 'notClosed': return 'the shell isn\'t closed';
    case 'areaUntrusted': return `face row ${w.face}'s area isn't trusted`;
    case 'momentsFailed': return `face row ${w.face}'s moments failed`;
    case 'signUnsure': return `|V| within ${w.margin} x its error`;
  }
}

/** One solid shell's measures for orientation. */
export interface ShellVolume {
  /** The shell's row. */
  shell: number;
  /** Its signed volume (the model's units cubed), its error estimate; NaN where not computed. */
  volume: number;
  /** The volume's error estimate; NaN where not computed. */
  error: number;
  /** The volume's sign is sure; else why not (shellVolumeWhyWords its words). */
  known: boolean;
  /** Why the sign isn't sure, where it isn't. */
  why?: ShellVolumeWhy;
  /** ShellSide's answer for one of its faces (the first with loops); 'unknown' with no ShellSide given. */
  side: 'outside' | 'inside' | 'unknown';
  /** Why `side` is unknown, where it is (ORACLE_WHY_WORDS its words). */
  sideWhy?: OracleWhy;
}

/** The tables shellVolumes reads (cad-brep's BrepData has them). */
export interface ShellModel extends ModelLike {
  /** Vertices' points, three numbers a row. */
  vertex: { point: ArrayLike<number> };
  /** Edges' start and end vertices. */
  edge: { start: ArrayLike<number>; end: ArrayLike<number> };
  /** Coedges' edges. */
  coedge: { edge: ArrayLike<number> };
  /** Loops' kinds and their coedges' range (a vertex loop's: its vertex's). */
  loop: { kind: ArrayLike<number>; first: ArrayLike<number>; count: ArrayLike<number> };
  /** Faces' ids, their loops' range and their tolerances. */
  face: { id: ArrayLike<number>; firstLoop: ArrayLike<number>; loopCount: ArrayLike<number>;
    tolerance: ArrayLike<number> };
  /** Shells' kinds (closed or open) and their face uses' range. */
  shell: { kind: ArrayLike<number>; first: ArrayLike<number>; count: ArrayLike<number> };
  /** Face uses' faces. */
  faceUse: { face: ArrayLike<number> };
  /** Bodies' kinds (solid or not) and their members' range. */
  body: { kind: ArrayLike<number>; first: ArrayLike<number>; count: ArrayLike<number> };
  /** Body members' shell rows. */
  member: { ref: ArrayLike<number> };
}

/**
 * Every shell of the model's solids: its signed volume and error, known where its kind is closed, every face's area
 * trusted within 1e-3 (cad-oracle's trusted: no flags but projectedBoundary, edgesPlaced and winds, its boundary's
 * bound known) and |V| > 4 x its error; and `sides`' answer (none given: 'unknown'). The error is the moments'
 * quadrature errors plus, per face, its boundary's bound (mm^2: FaceMeasure.boundary) times the largest distance from
 * the centre / 3 (a boundary moved sweeps at most that area, each point of it at most that far from c). The
 * quadrature's tolerance `relTol`, by default judging's (JUDGE_REL_TOL). `faces`: a face row's measure already taken on
 * this model at that relTol (an Oracle's `face`, or `faceAndFlux`'s measure), reused instead of measured again; `flux`:
 * its faceFlux about `center` (shellBox's c) taken so (faceAndFlux's); each undefined where it hasn't one.
 */
export function shellVolumes(module: OracleModule, model: ShellModel, opts: { sides?: ShellSide; eps?: number;
  relTol?: number; faces?: (face: number) => FaceMeasure | undefined;
  flux?: (face: number, center: [number, number, number]) => [Estimate, Estimate, Estimate] | undefined } = {}):
  ShellVolume[] {
  const sides = opts.sides, out: ShellVolume[] = [];
  const shells = solidShells(model);
  if (!shells.length) return out;
  using o = new Oracle(module, model.buffer, { relTol: opts.relTol ?? JUDGE_REL_TOL });
  for (const s of shells) {
    const { faces, firstWithLoops, c, reach } = shellBox(model, s);
    let volume = 0, error = 0, why: ShellVolumeWhy | undefined;
    if (model.shell.kind[s] !== CLOSED) why = { kind: 'notClosed' };
    for (const f of faces) {
      if (why) break;
      const m = opts.faces?.(f) ?? o.face(f);
      if (!trusted(m, FACE_RELATIVE)) { why = { kind: 'areaUntrusted', face: f }; break; }
      const ok = (e: Estimate) => e.status === 'ok' && Number.isFinite(e.value) && Number.isFinite(e.error);
      const parts = opts.flux?.(f, c) ?? o.faceFlux(f, c);
      if (!parts.every(ok)) { why = { kind: 'momentsFailed', face: f }; break; }
      volume += parts.reduce((a, e) => a + e.value, 0) / 3;
      error += parts.reduce((a, e) => a + e.error, 0) / 3 + (m.boundary > 0 ? m.boundary * reach / 3 : 0);
    }
    // (A volume summed over every face, its sign unsure, is still reported.)
    const summed = !why;
    if (!why && !(Math.abs(volume) > SIGN_MARGIN * error)) why = { kind: 'signUnsure', margin: SIGN_MARGIN };
    const eps = opts.eps ?? 10 * (firstWithLoops >= 0 && Number.isFinite(model.face.tolerance[firstWithLoops]!)
      ? model.face.tolerance[firstWithLoops]! : 1e-3);
    const a: { side: ShellVolume['side']; why?: OracleWhy } = !sides ? { side: 'unknown', why: 'noClassification' }
      : firstWithLoops >= 0 ? sides.side(model as never, s, firstWithLoops, eps)
        : { side: 'unknown', why: 'noFaceWithLoops' };
    out.push({ shell: s, volume: summed ? volume : NaN, error: summed ? error : NaN, known: !why,
      ...(why ? { why } : {}), side: a.side, ...(a.why ? { sideWhy: a.why } : {}) });
  }
  return out;
}

/** The shells of the model's solids, each once, in the order shellVolumes takes them. */
export function solidShells(model: ShellModel): number[] {
  const shells: number[] = [];
  for (let b = 0; b < model.body.kind.length; b++) {
    if (model.body.kind[b] !== SOLID) continue;
    for (let j = model.body.first[b]!; j < model.body.first[b]! + model.body.count[b]!; j++) {
      shells.push(model.member.ref[j]!);
    }
  }
  return [...new Set(shells)];
}

/**
 * Shell row s's faces, its first face with loops (-1 for none), and the box of its vertices: its centre c (the origin
 * where it has none), which shellVolumes' moments are about, and its half-diagonal `reach` (the farthest a vertex is
 * from c; NaN where it has none). Only vertex points count, so a face's sense flipped leaves it as it is.
 */
export function shellBox(model: ShellModel, s: number):
  { faces: number[]; firstWithLoops: number; c: [number, number, number]; reach: number } {
  const faces: number[] = [];
  for (let j = model.shell.first[s]!; j < model.shell.first[s]! + model.shell.count[s]!; j++) {
    faces.push(model.faceUse.face[j]!);
  }
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let firstWithLoops = -1;
  for (const f of faces) {
    if (firstWithLoops < 0 && model.face.loopCount[f]! > 0) firstWithLoops = f;
    for (let l = model.face.firstLoop[f]!; l < model.face.firstLoop[f]! + model.face.loopCount[f]!; l++) {
      for (let k = model.loop.first[l]!; k < model.loop.first[l]! + model.loop.count[l]!; k++) {
        const vs = model.loop.kind[l] === VERTEX_LOOP ? [k] : [model.edge.start[model.coedge.edge[k]!]!,
          model.edge.end[model.coedge.edge[k]!]!];
        for (const v of vs) {
          if (v < 0) continue;
          for (let c = 0; c < 3; c++) {
            const x = model.vertex.point[3 * v + c]!;
            lo[c] = Math.min(lo[c]!, x), hi[c] = Math.max(hi[c]!, x);
          }
        }
      }
    }
  }
  const boxed = lo.every(Number.isFinite);
  const c: [number, number, number] = boxed ? [0, 1, 2].map((i) => (lo[i]! + hi[i]!) / 2) as [number, number,
    number] : [0, 0, 0];
  const reach = boxed ? Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) / 2 : NaN;
  return { faces, firstWithLoops, c, reach };
}
