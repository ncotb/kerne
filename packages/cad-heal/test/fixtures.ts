// Test models other tests share, each built as the test file named above it uses it: what id-edits.test.ts heals with
// every fix (each fix acting on one of them, or on models.ts' or scene.ts'), and those files' own fixtures.
import { BrepBuilder, type BrepData, openBrep, rowCount, writeBrep } from '@ncotb/cad-brep';
import { box } from '../../cad-brep/test/models.ts';
import { cylinderSide, line2 } from './models.ts';

const TWO_PI = 2 * Math.PI;

// canonical.test.ts's.
// The cylinder's side whose seam-up use's p-curve is a trimmed line: the seam's edge has no range (its vertices give
// [0, 5]) and no use range, the trim over [0, end] on the line u = 2 pi. A trim's end short of 5 by rounding has
// healing write the edge's range onto it (the p-curve's domain): the trims are then the edge's range, and rule 4 takes
// the basis. One farther off is kept, as the builder keeps it.
export const seamTrimmed = (end: number, start = 0) => cylinderSide({ seamUp: {
  pcurve: { kind: 'trimmed', basis: 0, trim1: { parameter: start }, trim2: { parameter: end }, sense: true,
    preference: 'unspecified' }, basis: line2([TWO_PI, 0], [0, 1]) } }).finish();

// sense.test.ts's.
/**
 * A can: the cylinder r 2 about z from z = 0 to 5 (face 1: the bottom circle (edge 11) forward, the seam (13) up at
 * u = 2 pi, the top circle (12) back, the seam down at u = 0), the top disk (face 2, the plane z = 5 facing +z, the top
 * circle forward) and the bottom disk (face 3, the plane z = 0 facing -z, the bottom circle back), a solid's closed
 * shell, every face's loops with its sense. `side`: the side's sense flipped ('sense'), its loop reversed ('loops'),
 * both; `bottom`: the bottom disk turned whole (sense and loop: its own loop with its sense, the shell's edge used
 * twice the same way); `alone`: the side alone in a sheet. `dome`: the top a hemisphere (face 2, the sphere r 2 about
 * (0, 0, 5): the top circle forward, then the meridian in y = 0 (edge 14) up to the pole and back down, as
 * ec_turbine-A #11034's cap), its loop reversed where `dome` is 'loops'. `twice`: in place of the disks one face (3,
 * the plane z = 0) meeting the side at both circles, a loop each, both used back (the bottom circle as the bottom disk
 * uses it, the top against the top disk's use): a neighbour sharing two edges, one each way where the side's loop is
 * reversed. `disks`: both disks' senses flipped (their loops against them); 'spline' too, each disk on a flat bilinear
 * B-spline patch (4 x 4 about the axis, its normal as the plane's). `split`: the side two bands (face 1 below, face 4
 * above, each with its own seam), parted by the circle z = 2.5 (edge 15), `side` applied to both.
 */
export function can({ side = 'none', bottom = false, alone = false, dome = 'none', twice = false, disks = false,
  split = false }: {
  side?: 'none' | 'sense' | 'loops' | 'both'; bottom?: boolean; alone?: boolean; dome?: 'none' | 'built' | 'loops';
  twice?: boolean; disks?: boolean | 'spline'; split?: boolean } = {}): BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const axis = (z: number) => ({ origin: [0, 0, z], axis: [0, 0, 1], xDir: [1, 0, 0] });
  const v0 = b.addVertex({ point: [2, 0, 0], id: 101 }), v1 = b.addVertex({ point: [2, 0, 5], id: 102 });
  const circle = (z: number) => b.addCurve({ kind: 'circle', position: axis(z), radius: 2 });
  const e11 = b.addEdge({ curve: circle(0), start: v0, end: v0, sameSense: true, range: [0, 2 * Math.PI], id: 11 });
  const e12 = b.addEdge({ curve: circle(5), start: v1, end: v1, sameSense: true, range: [0, 2 * Math.PI], id: 12 });
  const e13 = b.addEdge({ curve: b.addCurve({ kind: 'line', point: [2, 0, 0], direction: [0, 0, 1], magnitude: 1 }),
    start: v0, end: v1, sameSense: true, range: [0, 5], id: 13 });
  const use = (edge: number, o: 'forward' | 'reversed') => ({ edge, orientation: o });
  // (The patch's u along x, v along y; at z = 0 facing -z, v along -y.)
  const flat = (z: number, up: boolean) => disks === 'spline' ? b.addSurface({ kind: 'bspline', uDegree: 1, vDegree: 1,
    uKnots: [-2, 2], vKnots: [-2, 2], uMultiplicities: [2, 2], vMultiplicities: [2, 2], uClosed: false,
    vClosed: false, selfIntersect: false, form: 'unspecified',
    poles: [-2, 2].map((x) => [-2, 2].map((y) => [x, up ? y : -y, z])) })
    : b.addSurface({ kind: 'plane',
      position: up ? axis(z) : { origin: [0, 0, z], axis: [0, 0, -1], xDir: [1, 0, 0] } });
  const flip = (o: 'forward' | 'reversed') => o === 'forward' ? 'reversed' as const : 'forward' as const;
  const band = (lo: number, up: number, seam: number, id: number) => {
    let uses = [use(lo, 'forward'), use(seam, 'forward'), use(up, 'reversed'), use(seam, 'reversed')];
    if (side === 'loops' || side === 'both') uses = uses.reverse().map((u) => use(u.edge, flip(u.orientation)));
    return { face: b.addFace({ surface: b.addSurface({ kind: 'cylinder', position: axis(0), radius: 2 }),
      sameSense: side !== 'sense' && side !== 'both', id, loops: [{ kind: 'edge', bound: 'outer', coedges: uses }] }),
    sense: true };
  };
  const faces = [];
  if (split) {
    const vm = b.addVertex({ point: [2, 0, 2.5], id: 104 });
    const e15 = b.addEdge({ curve: circle(2.5), start: vm, end: vm, sameSense: true, range: [0, 2 * Math.PI], id: 15 });
    const seam = (s: number, e: number, z: number, id: number) => b.addEdge({ curve: b.addCurve({ kind: 'line',
      point: [2, 0, z], direction: [0, 0, 1], magnitude: 1 }), start: s, end: e, sameSense: true, range: [0, 2.5],
    id });
    faces.push(band(e11, e15, seam(v0, vm, 0, 16), 1), band(e15, e12, seam(vm, v1, 2.5, 17), 4));
  } else faces.push(band(e11, e12, e13, 1));
  if (twice) {
    faces.push({ face: b.addFace({ surface: b.addSurface({ kind: 'plane', position: axis(0) }), sameSense: true,
      id: 3, loops: [{ kind: 'edge', bound: 'outer', coedges: [use(e11, 'reversed')] },
        { kind: 'edge', bound: 'inner', coedges: [use(e12, 'reversed')] }] }), sense: true });
  } else if (!alone && dome !== 'none') {
    const pole = b.addVertex({ point: [0, 0, 7], id: 103 });
    const meridian = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: { origin: [0, 0, 5], axis: [0, -1, 0],
      xDir: [1, 0, 0] }, radius: 2 }), start: v1, end: pole, sameSense: true, range: [0, Math.PI / 2], id: 14 });
    let cap = [use(e12, 'forward'), use(meridian, 'forward'), use(meridian, 'reversed')];
    if (dome === 'loops') cap = cap.reverse().map((u) => use(u.edge, flip(u.orientation)));
    faces.push({ face: b.addFace({ surface: b.addSurface({ kind: 'sphere', position: axis(5), radius: 2 }),
      sameSense: true, id: 2, loops: [{ kind: 'edge', bound: 'outer', coedges: cap }] }), sense: true });
  } else if (!alone) {
    faces.push({ face: b.addFace({ surface: flat(5, true), sameSense: !disks, id: 2,
      loops: [{ kind: 'edge', bound: 'outer', coedges: [use(e12, 'forward')] }] }), sense: true });
  }
  if (!alone && !twice) {
    faces.push({ face: b.addFace({ surface: flat(0, false), sameSense: !bottom !== !!disks,
      id: 3,
      loops: [{ kind: 'edge', bound: 'outer', coedges: [use(e11, bottom ? 'forward' : 'reversed')] }] }),
      sense: true });
  }
  const shell = b.addShell({ kind: alone ? 'open' : 'closed', faces });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: alone ? 'sheet' : 'solid',
    members: [{ ref: shell, sense: true }] }) });
  return b.finish();
}

// tight.test.ts's.
export type P = [number, number, number];

/**
 * A strip 10 mm long and 0.0004 mm wide (a bilinear B-spline, (10 u, 0.0004 v, 0)) and a face on it whose one loop
 * is two chains meeting at (0, 0.0004, 0) and (10, 0.0004, 0): A along the side v = 1 (a line), B a quadratic whose
 * middle pole is `b` (into the strip by y, off it by z). No p-curves; edges' tolerance `tol`.
 */
export function strip(b: P, tol = 0.1): BrepData {
  const w = 0.0004, k = new BrepBuilder({ uncertainty: 1e-6 });
  const surface = k.addSurface({ kind: 'bspline', uDegree: 1, vDegree: 1, uKnots: [0, 1], vKnots: [0, 1],
    uMultiplicities: [2, 2], vMultiplicities: [2, 2], poles: [[[0, 0, 0], [0, w, 0]], [[10, 0, 0], [10, w, 0]]],
    uClosed: false, vClosed: false, selfIntersect: false, form: 'unspecified' });
  const p0 = k.addVertex({ point: [0, w, 0] }), p1 = k.addVertex({ point: [10, w, 0] });
  const ea = k.addEdge({ curve: k.addCurve({ kind: 'line', point: [0, w, 0], direction: [1, 0, 0], magnitude: 1 }),
    start: p0, end: p1, sameSense: true, range: [0, 10], tolerance: tol, id: 21 });
  const eb = k.addEdge({ curve: k.addCurve({ kind: 'bspline', degree: 2, knots: [0, 1], multiplicities: [3, 3],
    poles: [[0, w, 0], b, [10, w, 0]], closed: false, selfIntersect: false, form: 'unspecified' }), start: p0, end: p1,
  sameSense: true, range: [0, 1], tolerance: tol, id: 22 });
  k.addFace({ surface, sameSense: true, id: 9, loops: [{ kind: 'edge', bound: 'outer', coedges: [
    { edge: ea, orientation: 'forward' }, { edge: eb, orientation: 'reversed' }] }] });
  return k.finish();
}

// overshoot.test.ts's.
export interface OvershootOpts {
  pcurve?: 'none' | 'edge' | 'own' | 'snapped';
  extra?: 'none' | 'tight' | 'loose' | 'used';
  tolV?: number;
  lift?: number;
  shift?: number;
  tolE?: number;
  b?: 'line' | 'lens' | 'throughEnd';
  reverse?: boolean;
  qy?: number;
}

/**
 * One face (id 1) on the plane z = 0, its loop A, B, C: A (id 11) along the x axis from (10, 0) toward V, on past
 * the origin to (-o, 0); B (id 12) from (0, -o) up the y axis to (0, 10), `lift` above the plane; C (id 13) from
 * there back to (10, 0). A and B cross at the origin and each runs o past it; V (id 21) is at (-o / 2, -o / 2), its
 * tolerance `tolV` (o by default, so both curves' ends are within it). A's and B's tolerance `tolE` (1e-3: their
 * p-curves' ends at their parameters then miss V, and the face API takes their own), the others' 1e-3, uncertainty
 * 1e-6.
 * `pcurve`: the uses' p-curves ((u, v) is (x, y)), none with a range: 'edge' lines at their edge's parameter, B's
 * from `shift` along u to (0, 10); 'own'
 * B-spline segments over [0, 1] (their own parameter); 'snapped' segments at their edge's
 * parameter that end at V's point, so the loop doesn't cross itself in (u, v). `extra`: an edge D (id 14) out of V
 * starting at (-3 o, -3 o), toward W = (-5, -5): 'tight', its tolerance 0.3 o, used by no face; 'loose', 5 o; 'used',
 * 5 o and used by face 2 (id 2) with G1 (id 15) from W to U = (-5, -3 o) and G2 (id 16) from U back along y = -3 o to
 * (-3 o, -3 o) at V, tolerance 5 o, D's use's p-curve a segment over [0, 1] from (-4 o, -4 o) to W. `b`: 'lens', B
 * a parabola from A's end (-o, 0) crossing A at the origin, so the two end together; 'throughEnd', B the line x = -o
 * from (-o, -o) to Q = (-o, 10), through A's end. `reverse`: the loop C, B, A, each use reversed, so B comes before
 * A at V (with `pcurve` 'none' only). `qy`: Q's y, B's far end (10; not with `b` 'lens').
 */
export function overshoot(o: number,
  { pcurve = 'none', extra = 'none', tolV = o, lift = 0, shift = 0, tolE = 1e-3, b: bKind = 'line', reverse = false,
    qy = 10 }:
    OvershootOpts = {}):
  BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const V = b.addVertex({ point: [-o / 2, -o / 2, 0], tolerance: tolV, id: 21 });
  const qx = bKind === 'throughEnd' ? -o : 0;
  const P0 = b.addVertex({ point: [10, 0, 0] }), Q = b.addVertex({ point: [qx, qy, 0] });
  const line = (p: number[], d: number[]) => ({ kind: 'line' as const, point: p, direction: d, magnitude: 1 });
  const seg = (p: number[], q: number[], t = 1) => b.addCurve({ kind: 'bspline', degree: 1, knots: [0, t],
    multiplicities: [2, 2], poles: [p, q], closed: false, selfIntersect: false, form: 'unspecified' });
  const A = b.addEdge({ curve: b.addCurve(line([10, 0, 0], [-1, 0, 0])), start: P0, end: V, sameSense: true,
    range: [0, 10 + o], tolerance: tolE, id: 11 });
  // (The lens's B: a parabola from A's end through the origin at its parameter 0.1, to (0, 10).)
  const B = bKind === 'lens' ? b.addEdge({ curve: b.addCurve({ kind: 'bspline', degree: 2, knots: [0, 1],
    multiplicities: [3, 3], poles: [[-o, 0, 0], [4.5 * o, -1 / 1.8, 0], [0, 10, 0]], closed: false,
    selfIntersect: false, form: 'unspecified' }), start: V, end: Q, sameSense: true, range: [0, 1], tolerance: tolE,
    id: 12 })
    : b.addEdge({ curve: b.addCurve(line([qx, -o, lift], [0, 1, 0])), start: V, end: Q, sameSense: true,
      range: [0, qy + o], tolerance: tolE, id: 12 });
  const lc = Math.hypot(10 - qx, qy);
  const C = b.addEdge({ curve: b.addCurve(line([qx, qy, 0], [(10 - qx) / lc, -qy / lc, 0])), start: Q, end: P0,
    sameSense: true, range: [0, lc], tolerance: 1e-3, id: 13 });
  const use = (edge: number, pc: number, rev = false) => ({ edge, orientation: rev ? 'reversed' as const
    : 'forward' as const, ...(pc >= 0 ? { pcurve: pc } : {}) });
  const faces: { face: number; sense: boolean }[] = [];
  if (extra !== 'none') {
    const W = b.addVertex({ point: [-5, -5, 0] }), t = extra === 'tight' ? 0.3 * o : 5 * o;
    const D = b.addEdge({ curve: b.addCurve(line([-3 * o, -3 * o, 0], [-Math.SQRT1_2, -Math.SQRT1_2, 0])), start: V,
      end: W, sameSense: true, range: [0, (5 - 3 * o) * Math.SQRT2], tolerance: t, id: 14 });
    if (extra === 'used') {
      const U = b.addVertex({ point: [-5, -3 * o, 0] });
      const G1 = b.addEdge({ curve: b.addCurve(line([-5, -5, 0], [0, 1, 0])), start: W, end: U, sameSense: true,
        range: [0, 5 - 3 * o], tolerance: 1e-3, id: 15 });
      const G2 = b.addEdge({ curve: b.addCurve(line([-5, -3 * o, 0], [1, 0, 0])), start: U, end: V, sameSense: true,
        range: [0, 5 - 3 * o], tolerance: t, id: 16 });
      faces.push({ face: b.addFace({ surface: plane, sameSense: true, id: 2, loops: [{ kind: 'edge', bound: 'outer',
        coedges: [use(D, seg([-4 * o, -4 * o], [-5, -5])), use(G1, -1), use(G2, -1)] }] }), sense: true });
    }
  }
  const pcA = pcurve === 'edge' ? b.addCurve(line([10, 0], [-1, 0])) : pcurve === 'own' ? seg([10, 0], [-o, 0])
    : pcurve === 'snapped' ? seg([10, 0], [-o / 2, -o / 2], 10 + o) : -1;
  const pcB = pcurve === 'edge' ? b.addCurve(line([shift, -o], [-shift / Math.hypot(shift, 10 + o),
    (10 + o) / Math.hypot(shift, 10 + o)])) : pcurve === 'own' ? seg([0, -o], [0, 10])
    : pcurve === 'snapped' ? seg([-o / 2, -o / 2], [0, 10], 10 + o) : -1;
  faces.unshift({ face: b.addFace({ surface: plane, sameSense: true, id: 1,
    loops: [{ kind: 'edge', bound: 'outer', coedges: reverse ? [use(C, -1, true), use(B, pcB, true), use(A, pcA, true)]
      : [use(A, pcA), use(B, pcB), use(C, -1)] }] }), sense: true });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

// touch.test.ts's.
export interface TouchOpts {
  at?: 'edge' | 'vertex';
  gap?: number;
  x?: number;
  pcurve?: 'none' | 'edge' | 'own';
  neighbour?: boolean;
  joined?: boolean;
  vloop?: boolean;
  second?: boolean;
}

/**
 * Face 1 (id 1) on the plane z = 0: its outer loop the square (0, 0), (10, 0), (10, 10), (0, 10), its bottom edge
 * (id 11, from P1 = (0, 0) to P2 = (10, 0), parameter x) or, `at` 'vertex', two edges (11 to M = (x, 0), id 22; 12
 * from M on); its hole a triangle H (id 21) = (x, gap), (x + 1, 3), (x - 1, 3), run clockwise. `x` 5 by default. Vertex
 * and edge tolerances 1e-3, uncertainty 1e-6. `pcurve`: the bottom edge's use's p-curve ((u, v) is (x, y)), none with
 * a range: 'edge' a line at its edge's parameter, 'own' a B-spline segment over [0, 1]. `neighbour`: face 2 (id 2)
 * below, (0, 0), (0, -10), (10, -10), (10, 0), using the bottom edge(s) back. `joined`: an edge (id 19) from H to M,
 * used by no face. `vloop`: face 2 (`neighbour` on) has an inner vertex loop at H. `second`: a second hole, the
 * triangle (3, 10) (id 31), (4, 7), (2, 7), touching the top edge (id 13, from (10, 10) to (0, 10)) mid-span.
 */
export function touching({ at = 'edge', gap = 0, x = 5, pcurve = 'none', neighbour = false, joined = false,
  vloop = false, second = false }: TouchOpts = {}): BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const vx = (p: number[], id = 0) => b.addVertex({ point: [p[0]!, p[1]!, 0], tolerance: 1e-3, ...(id ? { id } : {}) });
  const P1 = vx([0, 0]), P2 = vx([10, 0]), P3 = vx([10, 10]), P4 = vx([0, 10]);
  const H = vx([x, gap], 21), H2 = vx([x + 1, 3]), H3 = vx([x - 1, 3]);
  const line = (p: number[], q: number[], id = 0, s = 0) => {
    const l = Math.hypot(q[0]! - p[0]!, q[1]! - p[1]!), dir = [(q[0]! - p[0]!) / l, (q[1]! - p[1]!) / l, 0];
    return { curve: b.addCurve({ kind: 'line', point: [p[0]! - s * dir[0]!, p[1]! - s * dir[1]!, 0], direction: dir,
      magnitude: 1 }), range: [s, s + l] as [number, number], ...(id ? { id } : {}) };
  };
  const edge = (from: number, to: number, p: number[], q: number[], id = 0, s = 0) =>
    b.addEdge({ ...line(p, q, id, s), start: from, end: to, sameSense: true, tolerance: 1e-3 });
  const use = (e: number, orientation: 'forward' | 'reversed' = 'forward', pc = -1) =>
    ({ edge: e, orientation, ...(pc >= 0 ? { pcurve: pc } : {}) });
  // The bottom: one edge, or two meeting at M.
  let bottom: number[];
  let M = -1;
  const pcOf = (p: number[], q: number[], s: number) => pcurve === 'edge' ? b.addCurve({ kind: 'line',
    point: [p[0]! - s, 0], direction: [1, 0], magnitude: 1 }) : pcurve === 'own' ? b.addCurve({ kind: 'bspline',
    degree: 1, knots: [0, 1], multiplicities: [2, 2], poles: [p, q], closed: false, selfIntersect: false,
    form: 'unspecified' }) : -1;
  const bottomUses: ReturnType<typeof use>[] = [];
  if (at === 'edge') {
    bottom = [edge(P1, P2, [0, 0], [10, 0], 11)];
    bottomUses.push(use(bottom[0]!, 'forward', pcOf([0, 0], [10, 0], 0)));
  } else {
    M = vx([x, 0], 22);
    bottom = [edge(P1, M, [0, 0], [x, 0], 11), edge(M, P2, [x, 0], [10, 0], 12, x)];
    bottomUses.push(use(bottom[0]!, 'forward', pcOf([0, 0], [x, 0], 0)), use(bottom[1]!, 'forward', pcOf([x, 0],
      [10, 0], x)));
  }
  const right = edge(P2, P3, [10, 0], [10, 10]), top = edge(P3, P4, [10, 10], [0, 10], 13);
  const left = edge(P4, P1, [0, 10], [0, 0]);
  // The hole, clockwise: H to H3 to H2 and back.
  const h1 = edge(H, H3, [x, gap], [x - 1, 3]), h2 = edge(H3, H2, [x - 1, 3], [x + 1, 3]);
  const h3 = edge(H2, H, [x + 1, 3], [x, gap]);
  if (joined && M >= 0) edge(H, M, [x, gap], [x, 0], 19);
  // The second hole, clockwise: (3, 10) to (4, 7) to (2, 7).
  function secondHole() {
    const S = vx([3, 10], 31), S2 = vx([4, 7]), S3 = vx([2, 7]);
    return { kind: 'edge' as const, bound: 'inner' as const, coedges: [use(edge(S, S2, [3, 10], [4, 7])),
      use(edge(S2, S3, [4, 7], [2, 7])), use(edge(S3, S, [2, 7], [3, 10]))] };
  }
  const faces: { face: number; sense: boolean }[] = [{ face: b.addFace({ surface: plane, sameSense: true, id: 1,
    loops: [{ kind: 'edge', bound: 'outer', coedges: [...bottomUses, use(right), use(top), use(left)] },
      { kind: 'edge', bound: 'inner', coedges: [use(h1), use(h2), use(h3)] },
      ...(second ? [secondHole()] : [])] }), sense: true }];
  if (neighbour) {
    const Q1 = vx([0, -10]), Q2 = vx([10, -10]);
    const a = edge(P1, Q1, [0, 0], [0, -10]), c = edge(Q1, Q2, [0, -10], [10, -10]);
    const e2 = edge(Q2, P2, [10, -10], [10, 0]);
    faces.push({ face: b.addFace({ surface: plane, sameSense: true, id: 2, loops: [{ kind: 'edge', bound: 'outer',
      coedges: [use(a), use(c), use(e2), ...[...bottom].reverse().map((e) => use(e, 'reversed'))] },
    ...(vloop ? [{ kind: 'vertex' as const, bound: 'inner' as const, sense: true, vertex: H }] : [])] }),
    sense: true });
  }
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

// split.test.ts's.
export interface SplitOpts {
  h?: number;
  lean?: number;
  keep?: 'A' | 'D';
  sheet?: boolean;
  sewn?: boolean;
  broken?: boolean;
  edgeTol?: number;
  uncertainty?: number;
}

/**
 * Face 1 (id 1) on the plane z = 0, the rectangle A = (0, 0), B = (10, 0), C = (10, h), D = (0, h) (h 1 by default)
 * with one vertex V (id 5) for both A and D, at A (`keep` 'D': at D): the bottom (id 11) V to B, the right (id 12) B
 * to C, the top (id 13) C to V, its curve ending at D + (lean, 0) (lean 0 by default), and the left (id 14) from V
 * back to V, its curve from D down to A: trj3_s1-al #6704's #768. The part's uncertainty 1, its rows' tolerances
 * unset. `sheet`: face 2 (id 2), the square (0, 0), (0, -10), (-10, -10), (-10, 0), at V by edges of its own (ids 21
 * to 24). `sewn`: face 3 (id 3), the rectangle D, (0, 2h), (10, 2h), C below face 1's top, using it back, its left
 * edge (id 31) from (0, 2h) to V on a curve ending at D. `broken` (with `sheet`): face 2's last edge ends at a vertex
 * of its own at (0, 0), not V, so its loop doesn't close at V in topology. `edgeTol`: every edge's tolerance (unset by
 * default); `uncertainty` the part's (1 by default).
 */
export function apart({ h = 1, lean = 0, keep = 'A', sheet = false, sewn = false, broken = false, edgeTol = NaN,
  uncertainty = 1 }: SplitOpts = {}): BrepData {
  const b = new BrepBuilder({ uncertainty });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const vx = (p: number[], id = 0) => b.addVertex({ point: [p[0]!, p[1]!, 0], ...(id ? { id } : {}) });
  const V = vx(keep === 'A' ? [0, 0] : [0, h], 5), B = vx([10, 0]), C = vx([10, h]);
  const edge = (from: number, to: number, p: number[], q: number[], id = 0) => {
    const l = Math.hypot(q[0]! - p[0]!, q[1]! - p[1]!), dir = [(q[0]! - p[0]!) / l, (q[1]! - p[1]!) / l, 0];
    return b.addEdge({ curve: b.addCurve({ kind: 'line', point: [p[0]!, p[1]!, 0], direction: dir, magnitude: 1 }),
      range: [0, l], start: from, end: to, sameSense: true, ...(Number.isFinite(edgeTol) ? { tolerance: edgeTol } : {}),
      ...(id ? { id } : {}) });
  };
  const use = (e: number, orientation: 'forward' | 'reversed' = 'forward') => ({ edge: e, orientation });
  const top = edge(C, V, [10, h], [lean, h], 13);
  const faces: { face: number; sense: boolean }[] = [{ face: b.addFace({ surface: plane, sameSense: true, id: 1,
    loops: [{ kind: 'edge', bound: 'outer', coedges: [use(edge(V, B, [0, 0], [10, 0], 11)),
      use(edge(B, C, [10, 0], [10, h], 12)), use(top), use(edge(V, V, [0, h], [0, 0], 14))] }] }), sense: true }];
  if (sheet) {
    const Q1 = vx([0, -10]), Q2 = vx([-10, -10]), Q3 = vx([-10, 0]);
    faces.push({ face: b.addFace({ surface: plane, sameSense: true, id: 2, loops: [{ kind: 'edge', bound: 'outer',
      coedges: [use(edge(V, Q3, [0, 0], [-10, 0], 21)), use(edge(Q3, Q2, [-10, 0], [-10, -10], 22)),
        use(edge(Q2, Q1, [-10, -10], [0, -10], 23)),
        use(edge(Q1, broken ? vx([0, 0]) : V, [0, -10], [0, 0], 24))] }] }), sense: true });
  }
  if (sewn) {
    const E = vx([0, 2 * h]), F = vx([10, 2 * h]);
    faces.push({ face: b.addFace({ surface: plane, sameSense: true, id: 3, loops: [{ kind: 'edge', bound: 'outer',
      coedges: [use(top, 'reversed'), use(edge(C, F, [10, h], [10, 2 * h])), use(edge(F, E, [10, 2 * h], [0, 2 * h])),
        use(edge(E, V, [0, 2 * h], [0, h], 31))] }] }), sense: true });
  }
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

// close.test.ts's.
/**
 * Two faces (ids 1, 2) on the sphere of radius 10 about the origin, each a half of the cap about its north pole cut
 * along y = 0, each loop one use of a half circle at the polar angle `theta` (0.08 rad: its points 0.8 mm from the
 * pole) between V1 = (r, 0, z) and V2 = (-r, 0, z) (ids 5, 6): face 1's through +y (edge 11), face 2's through -y
 * (edge 12), so each face's loop is open, its closure across the pole missing; and face 3 (id 3) the rest of the
 * sphere, bounded by both edges used back, its south pole a natural one, all one shell (`rest` false: without it, the
 * halves two shells sharing no edge). Uncertainty `tol` (1 mm by default); edge tolerances not given, vertices'
 * `vertexTol` (not given by default). `closed`: face 1's edge a whole circle from V1 back to V1 instead (a loop
 * that's closed), alone. `tilt`: the circle's plane turned about y by that angle (rad), V1 then nearer the pole than
 * V2. `flip`: edge 11 from V2 to V1 against its curve, face 1 using it reversed (the same loop).
 */
export function halfCaps({ tol = 1, theta = 0.08, closed = false, rest = true, tilt = 0, flip = false,
  vertexTol = undefined as number | undefined } = {}): BrepData {
  const b = new BrepBuilder({ uncertainty: tol });
  const R = 10, rho = R * Math.sin(theta), h = R * Math.cos(theta);
  const n = [Math.sin(tilt), 0, Math.cos(tilt)], u = [Math.cos(tilt), 0, -Math.sin(tilt)];
  const C = n.map((x) => h * x) as [number, number, number];
  const sphere = b.addSurface({ kind: 'sphere', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: R });
  const circle = b.addCurve({ kind: 'circle', position: { origin: C, axis: n as [number, number, number],
    xDir: u as [number, number, number] }, radius: rho });
  const at = (s: number) => C.map((x, k) => x + s * rho * u[k]!) as [number, number, number];
  const V1 = b.addVertex({ point: at(1), id: 5, tolerance: vertexTol });
  const V2 = b.addVertex({ point: at(-1), id: 6, tolerance: vertexTol });
  const e1 = b.addEdge({ curve: circle, range: [0, closed ? 2 * Math.PI : Math.PI], start: flip ? V2 : V1,
    end: closed ? V1 : flip ? V1 : V2, sameSense: !flip, id: 11 });
  const e2 = b.addEdge({ curve: circle, range: [Math.PI, 2 * Math.PI], start: V2, end: V1, sameSense: true, id: 12 });
  // (Seen from outside the sphere above the pole, each loop counterclockwise about the region nearer the pole.)
  const face = (e: number, id: number, orientation: 'forward' | 'reversed') => b.addFace({ surface: sphere,
    sameSense: true, id, loops: [{ kind: 'edge', bound: 'outer', coedges: [{ edge: e, orientation }] }] });
  const faces = [{ face: face(e1, 1, flip ? 'reversed' : 'forward'), sense: true },
    ...closed ? [] : [{ face: face(e2, 2, 'forward'), sense: true }]];
  if (rest && !closed) {
    faces.push({ face: b.addFace({ surface: sphere, sameSense: true, id: 3, loops: [{ kind: 'edge', bound: 'outer',
      coedges: [{ edge: e2, orientation: 'reversed' }, { edge: e1, orientation: flip ? 'forward' : 'reversed' }] }] }),
      sense: true });
  }
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

// collapse.test.ts' poleEdgeDrop.
/**
 * Two faces (ids 1, 2) on the sphere of radius 10 about the origin, each a half of the cap about its north pole N = (0,
 * 0, 10) cut along y = 0, closed through the pole, and face 3 (id 3) the rest of the sphere, all one shell; uncertainty
 * `tol` (0.01 by default). The cap's rim, at the polar angle 0.08, runs between V1 = (r, 0, z) and V2 = (-r, 0, z) (ids
 * 5, 6): face 1's half through +y (edge 11), face 2's through -y (edge 12). Meridian arcs run from V1 up to P1 (edge
 * 14) and from P2 down to V2 (edge 13), and between P2 and P1 (ids 7, 8, both at N) edge 15 on a cubic B-spline whose
 * eleven poles are all N, on knots 2 to 10, as a curve-bounded surface's boundary at its nose is in trj3_s1-al-214
 * (#1090): face 1 runs V1 V2 P2 P1, face 2 the other way round. `one`: P2 the same vertex as P1 (edge 15 closed).
 * `off`: the B-spline's poles, P1 and P2 moved that far along +y off the pole (the curve still one point, not at the
 * pole; the arcs still end at the pole). `flat`: face 2 on the plane z = 10 instead (no pole). `loose`: edge 16 too, on
 * the same curve from P1 to P3 (id 9, at N), used by no face.
 */
export function poleEdges({ tol = 0.01, one = false, off = 0, flat = false, loose = false } = {}): BrepData {
  const b = new BrepBuilder({ uncertainty: tol });
  const R = 10, theta = 0.08, rho = R * Math.sin(theta), h = R * Math.cos(theta);
  const sphere = b.addSurface({ kind: 'sphere', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: R });
  const rim = b.addCurve({ kind: 'circle', position: { origin: [0, 0, h], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: rho });
  // (In the plane y = 0: R (cos t, 0, sin t), V1 at t = pi / 2 - theta, the pole at pi / 2, V2 at pi / 2 + theta.)
  const meridian = b.addCurve({ kind: 'circle', position: { origin: [0, 0, 0], axis: [0, -1, 0], xDir: [1, 0, 0] },
    radius: R });
  const N: [number, number, number] = [0, off, R];
  const point = b.addCurve({ kind: 'bspline', degree: 3, knots: [2, 3, 4, 5, 6, 7, 8, 9, 10],
    multiplicities: [4, 1, 1, 1, 1, 1, 1, 1, 4], poles: Array.from({ length: 11 }, () => [...N]), closed: false,
    selfIntersect: false, form: 'unspecified' });
  const V1 = b.addVertex({ point: [rho, 0, h], id: 5 }), V2 = b.addVertex({ point: [-rho, 0, h], id: 6 });
  const P1 = b.addVertex({ point: N, id: 7 }), P2 = one ? P1 : b.addVertex({ point: N, id: 8 });
  const e11 = b.addEdge({ curve: rim, range: [0, Math.PI], start: V1, end: V2, sameSense: true, id: 11 });
  const e12 = b.addEdge({ curve: rim, range: [Math.PI, 2 * Math.PI], start: V2, end: V1, sameSense: true, id: 12 });
  const e13 = b.addEdge({ curve: meridian, range: [Math.PI / 2, Math.PI / 2 + theta], start: P2, end: V2,
    sameSense: true, id: 13 });
  const e14 = b.addEdge({ curve: meridian, range: [Math.PI / 2 - theta, Math.PI / 2], start: V1, end: P1,
    sameSense: true, id: 14 });
  const e15 = b.addEdge({ curve: point, range: [2, 10], start: P2, end: P1, sameSense: true, id: 15 });
  const loop = (uses: [number, 'forward' | 'reversed'][]) => [{ kind: 'edge' as const, bound: 'outer' as const,
    coedges: uses.map(([edge, orientation]) => ({ edge, orientation })) }];
  const f1 = b.addFace({ surface: sphere, sameSense: true, id: 1, loops: loop([[e11, 'forward'], [e13, 'reversed'],
    [e15, 'forward'], [e14, 'reversed']]) });
  if (loose) {
    b.addEdge({ curve: point, range: [2, 10], start: P1, end: b.addVertex({ point: N, id: 9 }), sameSense: true,
      id: 16 });
  }
  const plane = flat ? b.addSurface({ kind: 'plane', position: { origin: [0, 0, R], axis: [0, 0, 1],
    xDir: [1, 0, 0] } }) : sphere;
  const f2 = b.addFace({ surface: plane, sameSense: true, id: 2, loops: loop([[e12, 'forward'], [e14, 'forward'],
    [e15, 'reversed'], [e13, 'forward']]) });
  const f3 = b.addFace({ surface: sphere, sameSense: true, id: 3, loops: loop([[e12, 'reversed'],
    [e11, 'reversed']]) });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces: [f1, f2, f3].map((face) => ({ face, sense: true })) }), sense: true }] }) });
  return b.finish();
}

// join.test.ts's.
export type Pt = [number, number];

/**
 * A curve-bounded face (id 1) on the plane z = 0 (its normal +z, `sense` the face's), uncertainty 0.01: the square
 * (0, 0) (10, 0) (10, 10) (0, 10), its segments ids 11 to 14 counterclockwise, and with `hole` the square (4, 4) to
 * (6, 6), ids 21 to 24 clockwise; each segment a line trimmed to its length, with no vertices, as a source's
 * boundary curves give them. `turn`: the uses given against the way their loop runs (the source's wrong senses);
 * `order`: the outer loop's uses in this order (indices into the four); `holeAll`: the hole's uses turned and
 * listed in reverse (so it chains as given, running the way the outer loop does); `bound`: the hole's bound; `gap`:
 * segment 12 ending `gap` short of (10, 10); `trimmedAgainst`: segment 11 a trim of a line from (10, 0) to (0, 0)
 * with sense .F. (trims 10 to 0), which runs (0, 0) to (10, 0) by Part 42; `outerInner`: the outer loop said inner
 * too. `uncertainty`: the part's (NaN: none stated).
 */
export interface FaceOptions { turn?: number[]; order?: number[]; hole?: boolean; holeAll?: boolean;
  bound?: 'inner' | 'unknown'; gap?: number; trimmedAgainst?: boolean; sense?: boolean; outerInner?: boolean;
  uncertainty?: number }

export function joinFace({ turn = [], order = [0, 1, 2, 3], hole = false, holeAll = false, bound = 'inner', gap = 0,
  trimmedAgainst = false, sense = true, outerInner = false, uncertainty = 0.01 }: FaceOptions = {}): BrepData {
  const b = new BrepBuilder(Number.isNaN(uncertainty) ? {} : { uncertainty });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const seg = (p: Pt, q: Pt, id: number, against = false) => {
    const d = [q[0] - p[0], q[1] - p[1]], l = Math.hypot(d[0]!, d[1]!);
    if (against) {
      const basis = b.addCurve({ kind: 'line', point: [q[0], q[1], 0], direction: [-d[0]! / l, -d[1]! / l, 0],
        magnitude: 1 });
      const curve = b.addCurve({ kind: 'trimmed', basis, trim1: { parameter: l }, trim2: { parameter: 0 },
        sense: false, preference: 'parameter' });
      return b.addEdge({ curve, sameSense: true, id });
    }
    const basis = b.addCurve({ kind: 'line', point: [p[0], p[1], 0], direction: [d[0]! / l, d[1]! / l, 0],
      magnitude: 1 });
    const curve = b.addCurve({ kind: 'trimmed', basis, trim1: { parameter: 0 }, trim2: { parameter: l - gapOf(id) },
      sense: true, preference: 'parameter' });
    return b.addEdge({ curve, sameSense: true, id });
  };
  const gapOf = (id: number) => id === 12 ? gap : 0;
  const ring = (ps: Pt[], first: number, turned: (i: number) => boolean, against = -1) => ps.map((p, i) => ({
    edge: seg(p, ps[(i + 1) % ps.length]!, first + i, i === against),
    orientation: turned(i) ? 'reversed' as const : 'forward' as const }));
  const outer = ring([[0, 0], [10, 0], [10, 10], [0, 10]], 11, (i) => turn.includes(i), trimmedAgainst ? 0 : -1);
  const loops = [{ kind: 'edge' as const, bound: outerInner ? 'inner' as const : 'outer' as const,
    coedges: order.map((i) => outer[i]!) }];
  if (hole) {
    const h = ring([[4, 4], [4, 6], [6, 6], [6, 4]], 21, () => holeAll);
    loops.push({ kind: 'edge', bound: bound as 'inner', coedges: holeAll ? h.reverse() : h });
  }
  b.addItem({ kind: 'face', ref: b.addFace({ surface: plane, sameSense: sense, id: 1, loops }), id: 1 });
  return b.finish();
}

// fin.test.ts's.
export type V3 = [number, number, number];

/**
 * A unit cube (faces 21-26: bottom, top, then the sides) with a fin standing on its top: a plate `th` thick, faces A
 * (#51, the plane y = 0.5, facing -y) and B (#52, y = 0.5 + th, facing +y) from x = 0.25 to 0.75 and z = 1 to 1.5, as
 * sliverCollapse leaves it: its rim (the plate's sides and top, edges #61-63) one edge each, used by A one way and B
 * the other, its rim's bottom corners P0 (0.25, 0.5, 1) and P1 (0.75, 0.5, 1) shared. Its root: A's two edges P0 -> M
 * -> P1 (#64, #65; M (0.5, 0.5, 1)) and B's P0 -> M' -> P1 (#66, #67; M' (mx, 0.5 + th, 1)), the top's slot between
 * them its hole. With `bulge`, B's root one edge, an arc from P0 to P1 bowing out by `bulge` in +y (no M'); with
 * `straight`, B's root one line from P0 to P1. With `hole`, a round hole of radius 0.1 through the fin at (0.5, 1.25):
 * A's circle #71 and B's #72 (B's running the other way round its axis with `flipped`), the hole's wall #53 a cylinder
 * between them. With `spur`, an edge 0.02 long from M' along +y (#68), the top's slot running out along it and back.
 * With `own`, the fin's faces a shell of their own. With `bump`, B's surface a bilinear B-spline whose middle pole
 * stands `bump` further out (+y). With `cap`, a third face on the rim's top edge #62 (a triangle in z = 1.5, #55). With
 * `sameWay`, B's outer loop run the other way (its rim edges used as A uses them), its surface as before. With `wide`,
 * the fin from x = 0 to 1, the cube's top two faces meeting at its root (#22 in front, y < 0.5, along A's root; #27
 * behind, along B's), the cube's top edges at x = 0 and 1 split at P0 and P1. With `plug`, A's hole (#71, radius 0.03)
 * alone, filled by a disc in A's plane facing into the plate (#54). The part's uncertainty 0.01.
 */
export interface Fin { th: number; mx?: number; bulge?: number; straight?: boolean; hole?: boolean; flipped?: boolean;
  name?: number; spur?: boolean; own?: boolean; bump?: number; cap?: boolean; plug?: boolean; wide?: boolean;
  sameWay?: boolean }

export function finned(x: Fin): BrepData {
  const b = new BrepBuilder({ uncertainty: 0.01 }), th = x.th, yB = 0.5 + th;
  const V = (point: V3, id: number) => b.addVertex({ point, id });
  const line = (p: V3, q: V3, s: number, t: number, id: number) => {
    const dv: V3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], m = Math.hypot(...dv);
    return b.addEdge({ curve: b.addCurve({ kind: 'line', point: p, direction: dv.map((c) => c / m) as V3,
      magnitude: m }), start: s, end: t, sameSense: true, range: [0, 1], id });
  };
  const plane = (origin: V3, axis: V3, xDir: V3) => b.addSurface({ kind: 'plane', position: { origin, axis, xDir } });
  const fw = (edge: number) => ({ edge, orientation: 'forward' as const });
  const rv = (edge: number) => ({ edge, orientation: 'reversed' as const });
  // The cube's corners k: x = k & 1, y = k & 2, z = k & 4.
  const C: V3[] = Array.from({ length: 8 }, (_, k) => [k & 1 ? 1 : 0, k & 2 ? 1 : 0, k & 4 ? 1 : 0]);
  const cv = C.map((p, k) => V(p, 1 + k));
  const E = new Map<string, number>();
  const ce = (i: number, j: number) => {
    const key = `${Math.min(i, j)},${Math.max(i, j)}`;
    if (!E.has(key)) E.set(key, line(C[Math.min(i, j)]!, C[Math.max(i, j)]!, cv[Math.min(i, j)]!, cv[Math.max(i, j)]!,
      9 + E.size));
    return E.get(key)!;
  };
  // A loop through corners, each counter-clockwise seen from outside.
  const lo = x.wide ? 0 : 0.25, hi = x.wide ? 1 : 0.75;
  const P0: V3 = [lo, 0.5, 1], P1: V3 = [hi, 0.5, 1], T0: V3 = [lo, 0.5, 1.5], T1: V3 = [hi, 0.5, 1.5];
  const M: V3 = [0.5, 0.5, 1], Mb: V3 = [x.mx ?? 0.5, yB, 1];
  const p0 = V(P0, 31), p1 = V(P1, 32), t0 = V(T0, 33), t1 = V(T1, 34);
  // (With `wide`, the cube's top edges at x = 0 and 1 split at P0 and P1: corner to P0 or P1, and on.)
  const split = x.wide ? new Map([['4,6', [line(C[4]!, P0, cv[4]!, p0, 41), line(P0, C[6]!, p0, cv[6]!, 42)]],
    ['5,7', [line(C[5]!, P1, cv[5]!, p1, 43), line(P1, C[7]!, p1, cv[7]!, 44)]]]) : undefined;
  const quad = (q: number[]) => q.flatMap((i, k) => {
    const j = q[(k + 1) % 4]!, pieces = split?.get(`${Math.min(i, j)},${Math.max(i, j)}`);
    if (pieces) return i < j ? pieces.map(fw) : [...pieces].reverse().map(rv);
    const e = ce(i, j);
    return [i < j ? fw(e) : rv(e)];
  });
  const r1 = line(P1, T1, p1, t1, 61), r2 = line(T1, T0, t1, t0, 62), r3 = line(T0, P0, t0, p0, 63);
  // (With `bulge`, A's root one line, #64.)
  const aRoot = x.bulge !== undefined ? [line(P0, P1, p0, p1, 64)] : (() => {
    const m = V(M, 35);
    return [line(P0, M, p0, m, 64), line(M, P1, m, p1, 65)];
  })();
  let spur = -1;  // (The top's alone: B's root is the rest.)
  let bRoot: { edge: number; orientation: 'forward' | 'reversed' }[];  // (P0 to P1)
  if (x.bulge !== undefined) {
    // (A circle in z = 1 through P0 and P1, its sagitta `bulge` toward +y.)
    const s = x.bulge, R = (0.0625 + s * s) / (2 * s), c: V3 = [0.5, 0.5 + s - R, 1];
    const t = (p: V3) => Math.atan2(p[1] - c[1], p[0] - c[0]);
    const circle = b.addCurve({ kind: 'circle', position: { origin: c, axis: [0, 0, 1], xDir: [1, 0, 0] },
      radius: R });
    bRoot = [rv(b.addEdge({ curve: circle, start: p1, end: p0, sameSense: true, range: [t(P1), t(P0)], id: 66 }))];
  } else if (x.straight) {
    bRoot = [fw(line(P0, P1, p0, p1, 66))];
  } else {
    const mb = V(Mb, 36);
    spur = x.spur ? (() => {
      const X: V3 = [Mb[0], Mb[1] + 0.02, 1];
      return line(Mb, X, mb, V(X, 39), 68);
    })() : -1;
    bRoot = [fw(line(P0, Mb, p0, mb, 66)), fw(line(Mb, P1, mb, p1, 67))];
    if (spur >= 0) bRoot.splice(1, 0, fw(spur), rv(spur));
  }
  const back = (cs: typeof bRoot) => [...cs].reverse()
    .map((c) => c.orientation === 'forward' ? rv(c.edge) : fw(c.edge));
  const faces: { face: number; sense: boolean }[] = [];
  const add = (face: number) => faces.push({ face, sense: true });
  add(b.addFace({ surface: plane([0, 0, 0], [0, 0, -1], [0, 1, 0]), sameSense: true, id: 21,
    loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: quad([0, 2, 3, 1]) }] }));
  if (x.wide) {
    // The top in front (corners 4, 5, then P1 and back along A's root) and behind (along B's root, then 7, 6).
    const [s46, s57] = [split!.get('4,6')!, split!.get('5,7')!];
    add(b.addFace({ surface: plane([0, 0, 1], [0, 0, 1], [1, 0, 0]), sameSense: true, id: 22,
      loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: [fw(ce(4, 5)), fw(s57[0]!),
        ...back(aRoot.map(fw)), rv(s46[0]!)] }] }));
    add(b.addFace({ surface: plane([0, 0, 1], [0, 0, 1], [1, 0, 0]), sameSense: true, id: 27,
      loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: [...bRoot, fw(s57[1]!), rv(ce(6, 7)),
        rv(s46[1]!)] }] }));
  } else {
    // The top, the slot its hole: clockwise seen from above, out along B's root and back along A's.
    add(b.addFace({ surface: plane([0, 0, 1], [0, 0, 1], [1, 0, 0]), sameSense: true, id: 22,
      loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: quad([4, 5, 7, 6]) },
        { kind: 'edge', bound: 'inner', sense: true, coedges: [...bRoot, ...back(aRoot.map(fw))] }] }));
  }
  [[0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]].forEach((q, k) => {
    const o = C[q[0]!]!, xd = C[q[1]!]!.map((c, i) => c - o[i]!) as V3, yd = C[q[3]!]!.map((c, i) => c - o[i]!);
    const n: V3 = [xd[1] * yd[2]! - xd[2] * yd[1]!, xd[2] * yd[0]! - xd[0] * yd[2]!, xd[0] * yd[1]! - xd[1] * yd[0]!];
    add(b.addFace({ surface: plane(o, n.map((c) => c + 0) as V3, xd), sameSense: true, id: 23 + k,
      loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: quad(q) }] }));
  });
  // The hole: circles of radius 0.1 about (0.5, y, 1.25), each with a vertex at x = 0.6; A's runs round +y, B's
  // round +y too, or round -y with `flipped`.
  const holeA: typeof bRoot = [], holeB: typeof bRoot = [];
  let wall: { cA: number; cB: number } | undefined, plug = -1;
  if (x.hole || x.plug) {
    // (The plug's small enough that B's grid points, which onOpposites takes, all miss it.)
    const r = x.plug ? 0.03 : 0.1;
    const circ = (y: number, axis: V3, id: number, vid: number) => {
      const v = V([0.5 + r, y, 1.25], vid);
      return b.addEdge({ curve: b.addCurve({ kind: 'circle', position: { origin: [0.5, y, 1.25], axis,
        xDir: [1, 0, 0] }, radius: r }), start: v, end: v, sameSense: true, range: [0, 2 * Math.PI], id });
    };
    const cA = circ(0.5, [0, 1, 0], 71, 37);
    holeA.push(fw(cA));
    if (x.plug) {
      plug = cA;
    } else {
      const cB = circ(yB, x.flipped ? [0, -1, 0] : [0, 1, 0], 72, 38);
      // (Round +y is clockwise seen from -y, as A's hole runs; B's hole runs round -y, clockwise seen from +y.)
      holeB.push(x.flipped ? fw(cB) : rv(cB));
      wall = { cA, cB };
    }
  }
  const A = b.addFace({ surface: plane([0, 0.5, 0], [0, -1, 0], [1, 0, 0]), sameSense: true, id: 51,
    loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: [...aRoot.map(fw), fw(r1), fw(r2), fw(r3)] },
      ...(holeA.length ? [{ kind: 'edge' as const, bound: 'inner' as const, sense: true, coedges: holeA }] : [])] });
  // (The bump's patch: u along -x from x = 0.75, v along +z, so its normal is +y.)
  const k = [0, 0.25, 0.5, 0.75, 1];
  const bSurface = x.bump === undefined ? plane([0, yB, 0], [0, 1, 0], [-1, 0, 0]) : b.addSurface({ kind: 'bspline',
    uDegree: 1, vDegree: 1, uKnots: k, vKnots: k, uMultiplicities: [2, 1, 1, 1, 2], vMultiplicities: [2, 1, 1, 1, 2],
    poles: k.map((u, i) => k.map((v, j) => [0.75 - 0.5 * u, yB + (i === 2 && j === 2 ? x.bump! : 0), 1 + 0.5 * v])),
    uClosed: false, vClosed: false, selfIntersect: false, form: 'unspecified' });
  const B = b.addFace({ surface: bSurface, sameSense: true, id: 52,
    loops: [{ kind: 'edge', bound: 'outer', sense: true,
      coedges: x.sameWay ? [...bRoot, fw(r1), fw(r2), fw(r3)]
        : [rv(r3), rv(r2), rv(r1), ...back(bRoot.filter((c) => c.edge !== spur))] },
      ...(holeB.length ? [{ kind: 'edge' as const, bound: 'inner' as const, sense: true, coedges: holeB }] : [])] });
  const finFaces: typeof faces = [];
  if (x.own) finFaces.push({ face: A, sense: true }, { face: B, sense: true });
  else add(A), add(B);
  if (wall) {
    // The wall faces the hole's axis: a cylinder about +y used against its sense, each circle the other way to its
    // fin face's use.
    const cyl = b.addSurface({ kind: 'cylinder', position: { origin: [0.5, 0, 1.25], axis: [0, 1, 0],
      xDir: [1, 0, 0] }, radius: 0.1 });
    add(b.addFace({ surface: cyl, sameSense: false, id: 53, loops: [
      { kind: 'edge', bound: 'outer', sense: true, coedges: [rv(wall.cA)] },
      { kind: 'edge', bound: 'outer', sense: true, coedges: [x.flipped ? rv(wall.cB) : fw(wall.cB)] }] }));
  }
  if (plug >= 0) {
    add(b.addFace({ surface: plane([0, 0.5, 0], [0, 1, 0], [1, 0, 0]), sameSense: true, id: 54,
      loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: [rv(plug)] }] }));
  }
  if (x.cap) {
    const X: V3 = [0.5, 0.6, 1.5], xv = V(X, 40);
    add(b.addFace({ surface: plane([0, 0, 1.5], [0, 0, 1], [1, 0, 0]), sameSense: true, id: 55,
      loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: [fw(r2), fw(line(T0, X, t0, xv, 69)),
        fw(line(X, T1, xv, t1, 70))] }] }));
  }
  const shell = b.addShell({ kind: 'closed', faces });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }] }) });
  if (finFaces.length) {
    const own = b.addShell({ kind: 'open', faces: finFaces });
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: own, sense: true }] }) });
  }
  if (x.name !== undefined) b.addItem({ kind: 'face', ref: x.name === 51 ? A : B, id: 900 });
  return b.finish();
}

// flat.test.ts's.
/**
 * A lens: two faces at z = 0.5 sharing their edges, from x = `at`: the first a plane facing up, the second `lens`
 * above facing down (a slit's walls once their edges are merged), a unit square, or with `l` an L (the square less its
 * corner from (0.4, 0.4)). With `bump`, the second a degree-1 B-spline surface facing up, its face's sense false, its
 * middle pole raised by `bump` (a pyramid 0.16 wide at its foot, between the points a 6 x 6 grid takes; 0: flat).
 * With `open`, the second face's first edge its own, of the same line (the lens not closed); with `same`, the second
 * face's loop runs the edges the first's way (each edge used twice one way). Faces' ids from `id`, edges' from id - 10.
 */
export interface Lens {
  lens: number; at?: number; id?: number; l?: boolean; bump?: number; open?: boolean; same?: boolean;
}

export type Piece = Lens | { box: [number, number, number]; at?: number };

export function lens(b: BrepBuilder, x: Lens): number {
  const at = x.at ?? 2, z = 0.5, id = x.id ?? 51, gap = x.lens;
  const xy = x.l ? [[0, 0], [1, 0], [1, 0.4], [0.4, 0.4], [0.4, 1], [0, 1]] : [[0, 0], [1, 0], [1, 1], [0, 1]];
  const corners = xy.map(([u, v]): [number, number, number] => [at + u!, v!, z]);
  const vs = corners.map((point) => b.addVertex({ point }));
  const edgeOf = (k: number, eid: number) => {
    const p = corners[k]!, q = corners[(k + 1) % corners.length]!, d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    const line = b.addCurve({ kind: 'line', point: p, direction: d, magnitude: 1 });
    return b.addEdge({ curve: line, start: vs[k]!, end: vs[(k + 1) % corners.length]!, sameSense: true,
      range: [0, 1], id: eid });
  };
  const edges = corners.map((_, k) => edgeOf(k, id - 10 + k));
  const up = b.addFace({ surface: b.addSurface({ kind: 'plane', position: { origin: [at, 0, z], axis: [0, 0, 1],
    xDir: [1, 0, 0] } }), sameSense: true, id, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges: edges.map((edge) => ({ edge, orientation: 'forward' as const })) }] });
  let surface: number, sameSense = true;
  if (x.bump !== undefined) {
    const k = [0, 0.42, 0.5, 0.58, 1];
    surface = b.addSurface({ kind: 'bspline', uDegree: 1, vDegree: 1, uKnots: k, vKnots: k,
      uMultiplicities: [2, 1, 1, 1, 2], vMultiplicities: [2, 1, 1, 1, 2],
      poles: k.map((u, i) => k.map((v, j) => [at + u, v, z + gap + (i === 2 && j === 2 ? x.bump! : 0)])),
      uClosed: false, vClosed: false, selfIntersect: false, form: 'unspecified' });
    sameSense = false;
  } else {
    surface = b.addSurface({ kind: 'plane', position: { origin: [at, 0, z + gap], axis: [0, 0, -1],
      xDir: [1, 0, 0] } });
  }
  const own = x.open ? [edgeOf(0, id + 100), ...edges.slice(1)] : edges;
  const coedges = x.same ? own.map((edge) => ({ edge, orientation: 'forward' as const }))
    : [...own].reverse().map((edge) => ({ edge, orientation: 'reversed' as const }));
  const down = b.addFace({ surface, sameSense, id: id + 1, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges }] });
  return b.addShell({ kind: 'closed', faces: [{ face: up, sense: true }, { face: down, sense: true }] });
}

/**
 * One closed shell: a unit cube's (ids 1-26) unless `cube` is false, with the pieces in it, detached: lenses, or
 * closed boxes of a size (pieces with volume) from x = `at` (default 2), ids from 200. The part's uncertainty 0.01.
 */
export function shellOf(pieces: Piece[], cube = true): BrepData {
  const b = new BrepBuilder({ uncertainty: 0.01 });
  const shells: number[] = cube ? [box(b, [1, 1, 1])] : [];
  for (const p of pieces) shells.push('box' in p ? box(b, p.box, [p.at ?? 2, 0, 0], 200) : lens(b, p));
  for (const s of shells) {
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: s, sense: true }] }) });
  }
  return inOneShell(b.finish());
}

/**
 * A model of solids of one shell each as one solid of one shell, its uses the shells' in order; written as columns,
 * since the builder makes each piece of a shell a shell of its own.
 */
export function inOneShell(d: BrepData): BrepData {
  let n = 0;
  for (let s = 0; s < rowCount(d, 'shell'); s++) n += d.shell.count[s]!;
  const columns: Record<string, ArrayLike<number>> = {
    'shell.kind': [d.shell.kind[0]!], 'shell.declared': [d.shell.declared[0]!], 'shell.first': [0],
    'shell.count': [n], 'shell.id': [d.shell.id[0]!],
    'body.kind': [d.body.kind[0]!], 'body.declared': [d.body.declared[0]!], 'body.first': [0], 'body.count': [1],
    'body.id': [d.body.id[0]!], 'member.ref': [0],
    'item.kind': [d.item.kind[0]!], 'item.ref': [0], 'item.id': [d.item.id[0]!],
  };
  return writeBrep((c) => columns[`${c.table}.${c.column}`]
    ?? (d as unknown as Record<string, Record<string, ArrayLike<number>>>)[c.table]![c.column]!);
}

// sew.test.ts's.
/** A planar face on the given corners (counter-clockwise about `normal`), each edge and vertex its own. */
export interface Quad {
  corners: P[];
  normal: P;
}

/** The six faces of the box [0, s]^3, each counter-clockwise seen from outside. */
export function boxFaces(s = 10): Quad[] {
  return [
    { corners: [[0, 0, 0], [0, s, 0], [s, s, 0], [s, 0, 0]], normal: [0, 0, -1] },
    { corners: [[0, 0, s], [s, 0, s], [s, s, s], [0, s, s]], normal: [0, 0, 1] },
    { corners: [[0, 0, 0], [s, 0, 0], [s, 0, s], [0, 0, s]], normal: [0, -1, 0] },
    { corners: [[0, s, 0], [0, s, s], [s, s, s], [s, s, 0]], normal: [0, 1, 0] },
    { corners: [[0, 0, 0], [0, 0, s], [0, s, s], [0, s, 0]], normal: [-1, 0, 0] },
    { corners: [[s, 0, 0], [s, s, 0], [s, s, s], [s, 0, s]], normal: [1, 0, 0] },
  ];
}

export interface SewOpts {
  /** How the faces are held: a sheet body each (the default), one sheet body of one shell per face, or loose. */
  hold?: 'bodies' | 'loose';
  /** Faces (indices) built inside out: their loop and normal both reversed. */
  inside?: number[];
  /**
   * An item naming each body (`hold` 'bodies') or each loose face ('loose'), and a loose point's after them (with
   * `copies`, a copy's).
   */
  items?: boolean;
  /** The loose faces' items holding their faces' ids, as an importer gives them, in place of ids 8000 + k. */
  itemRowIds?: boolean;
  /** Each body a copy (the copy table: its id a copy of 5000 + k's). */
  copies?: boolean;
  uncertainty?: number;
  /** Per face, a translation of its corners. */
  shift?: (f: number) => P;
  /** Per face and edge (its index in the loop), a translation of the edge's line alone (its vertices kept). */
  lineShift?: (f: number, i: number) => P;
  /** A face (index) built on a bilinear B-spline patch through its corners in place of its plane. */
  spline?: number;
  /**
   * Faces (indices) given a hole, a square of a quarter its size about its middle on edges of its own (ids
   * 100 k + 51..), its bound unknown (as a curve-bounded face's are); and faces whose outer loop's bound is unknown
   * too.
   */
  holes?: number[];
  unbounded?: number[];
}

/**
 * The faces as a part, each face's edges and vertices its own (ids: face k is 100 k, its edges 100 k + 1.., its body
 * 20000 + k), the part's uncertainty 0.01 unless given, the rows' tolerances unset.
 */
export function sewPart(quads: Quad[], { hold = 'bodies', inside = [], items = false, itemRowIds = false,
  copies = false, uncertainty = 0.01, shift = () => [0, 0, 0], lineShift = () => [0, 0, 0], spline = -1, holes = [],
  unbounded = [] }: SewOpts = {}): BrepData {
  const b = new BrepBuilder({ uncertainty });
  quads.forEach((q, k) => {
    const t = shift(k), turned = inside.includes(k);
    const cs = q.corners.map((c) => [c[0] + t[0], c[1] + t[1], c[2] + t[2]] as P);
    if (turned) cs.reverse();
    const n = turned ? q.normal.map((x) => -x) as P : q.normal;
    const x0 = cs[1]!.map((x, i) => x - cs[0]![i]!), l0 = Math.hypot(...x0);
    // (The patch's u from corner 0 to 1, v from 0 to 3: its normal u x v, the face's.)
    const surface = k === spline ? b.addSurface({ kind: 'bspline', uDegree: 1, vDegree: 1, uKnots: [0, 1],
      vKnots: [0, 1], uMultiplicities: [2, 2], vMultiplicities: [2, 2], uClosed: false, vClosed: false,
      selfIntersect: false, form: 'unspecified', poles: [[cs[0]!, cs[3]!], [cs[1]!, cs[2]!]] })
      : b.addSurface({ kind: 'plane', position: { origin: cs[0]!, axis: n, xDir: x0.map((x) => x / l0) as P } });
    const vs = cs.map((point) => b.addVertex({ point }));
    const coedges = cs.map((p, i) => {
      const r = cs[(i + 1) % cs.length]!, d = r.map((x, j) => x - p[j]!), l = Math.hypot(...d), o = lineShift(k, i);
      const edge = b.addEdge({ curve: b.addCurve({ kind: 'line', point: p.map((x, j) => x + o[j]!) as P,
        direction: d.map((x) => x / l) as P,
        magnitude: 1 }), range: [0, l], start: vs[i]!, end: vs[(i + 1) % vs.length]!, sameSense: true,
      id: 100 * (k + 1) + i + 1 });
      return { edge, orientation: 'forward' as const };
    });
    const loops: Parameters<typeof b.addFace>[0]['loops'] = [{ kind: 'edge',
      bound: unbounded.includes(k) ? 'unknown' : 'outer', coedges }];
    if (holes.includes(k)) {
      const mid = [0, 1, 2].map((j) => cs.reduce((a, c) => a + c[j]!, 0) / 4);
      const hs = cs.map((c) => c.map((x, j) => mid[j]! + (x - mid[j]!) / 4) as P).reverse();
      const hv = hs.map((point) => b.addVertex({ point }));
      loops.push({ kind: 'edge', bound: 'unknown', coedges: hs.map((p, i) => {
        const r = hs[(i + 1) % 4]!, d = r.map((x, j) => x - p[j]!), l = Math.hypot(...d);
        const edge = b.addEdge({ curve: b.addCurve({ kind: 'line', point: p, direction: d.map((x) => x / l) as P,
          magnitude: 1 }), range: [0, l], start: hv[i]!, end: hv[(i + 1) % 4]!, sameSense: true,
        id: 100 * (k + 1) + 51 + i });
        return { edge, orientation: 'forward' as const };
      }) });
    }
    const face = b.addFace({ surface, sameSense: true, id: 100 * (k + 1), loops });
    if (hold === 'bodies') {
      const body = b.addBody({ kind: 'sheet', id: 20000 + k, members: [{ ref: b.addShell({ kind: 'open',
        faces: [{ face, sense: true }] }), sense: true }] });
      if (items) b.addItem({ kind: 'body', ref: body });
      if (copies) b.addCopy({ id: 20000 + k, source: 5000 + k, path: [] });
    } else if (items) b.addItem({ kind: 'face', ref: face, ...itemRowIds ? {} : { id: 8000 + k } });
  });
  if (items) b.addItem({ kind: 'point', point: [1, 2, 3], id: 9000 });
  if (items && copies) b.addCopy({ id: 9000, source: 9500, path: [] });
  return b.finish();
}

// rebuild.test.ts's.
export interface BoxOpts {
  /** Edge 0-1's line moved by this (its direction kept). */
  shift?: V3;
  /** Edge 0-1's line turned: its end this far off the chord, across it in y. */
  tilt?: number;
  /** Edge 0-1 a quadratic B-spline from corner 0 to corner 1, its middle pole moved by this. */
  bow?: V3;
  /** Edge 0-1's line run from corner 1 to corner 0, the edge against it. */
  against?: boolean;
  /** Edge 0-1's uses given p-curves at the true edge (by the line's parameter). */
  pcurves?: boolean;
  /** Corner 1 moved by this. */
  corner1?: V3;
  /** Edge 0-1's tolerance. */
  tolerance?: number;
  uncertainty?: number;
}

/**
 * A box 4 x 3 x 2 (cad-brep's test box, closed, its faces' planes through their corners) whose edge from corner 0
 * (0, 0, 0) to corner 1 (4, 0, 0), between the bottom (z = 0) and the front (y = 0), has the curve `opts` says.
 * Returns the model and that edge's row.
 */
export function rebuildBox(opts: BoxOpts = {}): { d: BrepData; e: number } {
  const b = new BrepBuilder({ uncertainty: opts.uncertainty ?? 1e-6 });
  const size: V3 = [4, 3, 2];
  const corner = (k: number): V3 => [k & 1 ? size[0] : 0, k & 2 ? size[1] : 0, k & 4 ? size[2] : 0];
  const sub = (a: V3, c: V3): V3 => [a[0] - c[0], a[1] - c[1], a[2] - c[2]];
  const cross = (a: V3, c: V3): V3 => [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]];
  const unit = (a: V3): V3 => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };
  const at = (k: number): V3 => {
    const p = corner(k), m = k === 1 ? opts.corner1 ?? [0, 0, 0] : [0, 0, 0];
    return [p[0] + m[0]!, p[1] + m[1]!, p[2] + m[2]!];
  };
  const vs = Array.from({ length: 8 }, (_, k) => b.addVertex({ point: at(k), id: 1 + k }));
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const edges = new Map<string, number>(), starts = new Map<string, number>();
  let moved = -1;
  for (const q of quads) for (let j = 0; j < 4; j++) {
    const a = q[j]!, c = q[(j + 1) % 4]!, key = `${Math.min(a, c)},${Math.max(a, c)}`;
    if (edges.has(key)) continue;
    const [s, t] = a < c ? [a, c] : [c, a];
    const p = corner(s), d = sub(corner(t), p);
    let curve: number, sameSense = true, range: [number, number] = [0, 1];
    if (key === '0,1' && opts.bow) {
      const m: V3 = [2 + opts.bow[0], opts.bow[1], opts.bow[2]];
      curve = b.addCurve({ kind: 'bspline', degree: 2, knots: [0, 1], multiplicities: [3, 3], poles: [p, m, at(1)],
        closed: false, selfIntersect: false, form: 'unspecified' });
    } else if (key === '0,1') {
      const sh = opts.shift ?? [0, 0, 0];
      const dir = unit([d[0], opts.tilt ?? 0, 0]);
      const from: V3 = opts.against ? [4 + sh[0], sh[1], sh[2]] : sh;
      curve = b.addCurve({ kind: 'line', point: from, direction: opts.against ? [-dir[0], -dir[1], -dir[2]] : dir,
        magnitude: 4 });
      if (opts.against) sameSense = false, range = [1, 0];
    } else {
      curve = b.addCurve({ kind: 'line', point: p, direction: unit(d), magnitude: Math.hypot(...d) });
    }
    const e = b.addEdge({ curve, start: vs[s]!, end: vs[t]!, sameSense, range, id: 9 + edges.size,
      ...(key === '0,1' && opts.tolerance !== undefined ? { tolerance: opts.tolerance } : {}) });
    if (key === '0,1') moved = e;
    edges.set(key, e), starts.set(key, s);
  }
  // The true edge's image on the bottom (u along y, v along x) and the front (u along x, v along z), by the line's
  // parameter (x = 4 t; run back where the line runs from corner 1).
  const pc = (face: number) => {
    const [p, dir] = opts.against ? [face === 0 ? [0, 4] : [4, 0], face === 0 ? [0, -1] : [-1, 0]]
      : [[0, 0], face === 0 ? [0, 1] : [1, 0]];
    return b.addCurve({ kind: 'line', point: p, direction: dir, magnitude: 4 });
  };
  const faces = quads.map((q, j) => {
    const p0 = corner(q[0]!), x = unit(sub(corner(q[1]!), p0)), n = unit(cross(x, sub(corner(q[3]!), p0)));
    const plane = b.addSurface({ kind: 'plane', position: { origin: p0, axis: n.map((c) => c + 0), xDir: x } });
    const coedges = q.map((a, i) => {
      const c = q[(i + 1) % 4]!, key = `${Math.min(a, c)},${Math.max(a, c)}`;
      return { edge: edges.get(key)!, orientation: starts.get(key) === a ? 'forward' as const : 'reversed' as const,
        ...(key === '0,1' && opts.pcurves ? { pcurve: pc(j) } : {}) };
    });
    return b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges }],
      id: 30 + j });
  });
  const shell = b.addShell({ kind: 'closed', faces: faces.map((face) => ({ face, sense: true })) });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }] }) });
  return { d: b.finish(), e: moved };
}

// corner.test.ts's.
export interface CornersOpts {
  /** The through edges' stretches past their crossings bent off the line between the corners. */
  bent?: boolean;
  /** The triangle's plane this far above z = 0. */
  lift?: number;
  /** A fifth edge out of V, used by a face of its own. */
  fifth?: boolean;
  /** V's tolerance. */
  tolV?: number;
  /** The side lines' tolerance. */
  tolS?: number;
  /** The side edges' uses in the quads with p-curves that reach V from above, so no loop crosses itself in (u, v). */
  calm?: boolean;
  /** The cap with an inner vertex loop at V. */
  vloop?: boolean;
  /** The through edges' p-curves this far along v from their curves. */
  pcOff?: number;
  /** The triangle the first face row, before the cap. */
  triangleFirst?: boolean;
}

/**
 * Four faces on the plane z = 0 meeting at V (id 21) = (0, 0), tolerance `tolV` (0.3), standing for two corners X1 =
 * (-0.25, 0) and X2 = (0.25, 0) as cornerSplit's: the cap (id 1) below y = 0, its top the through edges t1 (id 11,
 * a line from A1 = (-2, 0) to V) and t2 (id 12, from V to A2 = (2, 0)); the triangle (id 2) between the side edges s1
 * (id 13, a degree-1 B-spline from B1 = (-0.25, 2) down to (-0.25, -0.1), then to V) and s2 (id 14, its mirror image,
 * from V), its top from B2 = (0.25, 2) to B1; the quads Q1 (id 3: t1, s1 back to B1, then to (-2, 2) and A1) and Q2
 * (id 4: t2, then (2, 2) and B2, s2 back to V), in each of which the through edge and the side edge cross at a corner
 * and run on past it to V. Other edges ids 60 on, vertices 50 on; tolerances 1e-3 (the side edges' `tolS`),
 * uncertainty 1e-6; (u, v) is (x, y), the through edges' uses in the quads with p-curves at their edges' parameters,
 * the rest bare.
 * `bent`: t1 and t2 degree-1 B-splines with a pole at their corner, their stretches to V ending 0.05 above it.
 * `lift`: the triangle's plane z = lift (its edges lie off it). `fifth`: an edge (id 40) from V down to (0, -2)
 * splitting the cap in two faces (ids 1 and 5). `calm`: s1's and s2's uses in the quads with p-curves from their
 * top corners by (-/+0.1, 0.1) to V, so no loop crosses itself in (u, v). `vloop`: the cap has an inner vertex loop
 * at V. `pcOff`: the through edges' p-curves moved this far along v. `triangleFirst`: the triangle the first face
 * row.
 */
export function corners({ bent = false, lift = 0, fifth = false, tolV = 0.3, tolS = 1e-3, calm = false,
  vloop = false, pcOff = 0, triangleFirst = false }:
  CornersOpts = {}):
  BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const plane = (z: number) => b.addSurface({ kind: 'plane', position: { origin: [0, 0, z], axis: [0, 0, 1],
    xDir: [1, 0, 0] } });
  const flat = plane(0), top = lift ? plane(lift) : flat;
  let nextV = 50, nextE = 60;
  const vx = (x: number, y: number, id = nextV++) => b.addVertex({ point: [x, y, 0], tolerance: 1e-3, id });
  const V = b.addVertex({ point: [0, 0, 0], tolerance: tolV, id: 21 });
  const A1 = vx(-2, 0), A2 = vx(2, 0), B1 = vx(-0.25, 2), B2 = vx(0.25, 2), C1 = vx(-2, 2), C2 = vx(2, 2);
  const D1 = vx(-2, -2), D2 = vx(2, -2);
  const line = (p: number[], q: number[]) => {
    const L = Math.hypot(q[0]! - p[0]!, q[1]! - p[1]!);
    return { curve: b.addCurve({ kind: 'line', point: [p[0]!, p[1]!, 0], direction: [(q[0]! - p[0]!) / L,
      (q[1]! - p[1]!) / L, 0], magnitude: 1 }), range: [0, L] as [number, number] };
  };
  const poly = (ps: number[][]) => ({ curve: b.addCurve({ kind: 'bspline', degree: 1,
    knots: ps.map((_, i) => i), multiplicities: ps.map((_, i) => i === 0 || i === ps.length - 1 ? 2 : 1),
    poles: ps.map((p) => [p[0]!, p[1]!, 0]), closed: false, selfIntersect: false, form: 'unspecified' }),
  range: [0, ps.length - 1] as [number, number] });
  const edge = (c: { curve: number; range: [number, number] }, start: number, end: number, id = nextE++,
    tolerance = 1e-3) => b.addEdge({ ...c, start, end, sameSense: true, tolerance, id });
  const T1 = bent ? [[-2, 0], [-0.25, 0], [0, 0.05]] : [[-2, 0], [0, 0]];
  const T2 = bent ? [[0, 0.05], [0.25, 0], [2, 0]] : [[0, 0], [2, 0]];
  const t1 = edge(bent ? poly(T1) : line(T1[0]!, T1[1]!), A1, V, 11);
  const t2 = edge(bent ? poly(T2) : line(T2[0]!, T2[1]!), V, A2, 12);
  // (Their uses in the quads with p-curves at their edges' parameters: their curves in (u, v).)
  const pc = (ps0: number[][]) => {
    const ps = ps0.map((p) => [p[0]!, p[1]! + pcOff]);
    return b.addCurve(bent ? { kind: 'bspline', degree: 1, knots: ps.map((_, i) => i),
      multiplicities: ps.map((_, i) => i === 0 || i === ps.length - 1 ? 2 : 1), poles: ps, closed: false,
      selfIntersect: false, form: 'unspecified' } : { kind: 'line', point: ps[0]!, direction: [1, 0], magnitude: 1 });
  };
  const s1 = edge(poly([[-0.25, 2], [-0.25, -0.1], [0, 0]]), B1, V, 13, tolS);
  const s2 = edge(poly([[0, 0], [0.25, -0.1], [0.25, 2]]), V, B2, 14, tolS);
  const fw = (e: number) => ({ edge: e, orientation: 'forward' as const });
  const rv = (e: number) => ({ edge: e, orientation: 'reversed' as const });
  const face = (surface: number, id: number,
    coedges: { edge: number; orientation: 'forward' | 'reversed'; pcurve?: number }[]) => ({
    face: b.addFace({ surface, sameSense: true, id, loops: [{ kind: 'edge', bound: 'outer', coedges },
      ...(vloop && id === 1 ? [{ kind: 'vertex' as const, bound: 'inner' as const, sense: true, vertex: V }] : [])] }),
    sense: true });
  const faces: { face: number; sense: boolean }[] = [];
  const triangle = () => face(top, 2, [fw(s2), fw(edge(line([0.25, 2], [-0.25, 2]), B2, B1)), fw(s1)]);
  if (triangleFirst) faces.push(triangle());
  const bottomL = edge(line([-2, 0], [-2, -2]), A1, D1), bottomR = edge(line([2, -2], [2, 0]), D2, A2);
  if (fifth) {
    const M = vx(0, -2), down = edge(line([0, 0], [0, -2]), V, M, 40);
    const l = edge(line([-2, -2], [0, -2]), D1, M), r = edge(line([0, -2], [2, -2]), M, D2);
    faces.push(face(flat, 1, [rv(t1), fw(bottomL), fw(l), rv(down)]));
    faces.push(face(flat, 5, [rv(t2), fw(down), fw(r), fw(bottomR)]));
  } else {
    faces.push(face(flat, 1, [rv(t2), rv(t1), fw(bottomL), fw(edge(line([-2, -2], [2, -2]), D1, D2)),
      fw(bottomR)]));
  }
  if (!triangleFirst) faces.push(triangle());
  // (calm: s1's and s2's p-curves at their edges' parameters, from B1 by (-0.1, 0.1) to V and mirrored.)
  const side = (e: number, ps: number[][]) => calm ? { ...rv(e), pcurve: b.addCurve({ kind: 'bspline', degree: 1,
    knots: [0, 1, 2], multiplicities: [2, 1, 2], poles: ps, closed: false, selfIntersect: false,
    form: 'unspecified' }) } : rv(e);
  faces.push(face(flat, 3, [{ ...fw(t1), pcurve: pc(T1) }, side(s1, [[-0.25, 2], [-0.1, 0.1], [0, 0]]),
    fw(edge(line([-0.25, 2], [-2, 2]), B1, C1)),
    fw(edge(line([-2, 2], [-2, 0]), C1, A1))]));
  faces.push(face(flat, 4, [{ ...fw(t2), pcurve: pc(T2) }, fw(edge(line([2, 0], [2, 2]), A2, C2)),
    fw(edge(line([2, 2], [0.25, 2]), C2, B2)), side(s2, [[0, 0], [0.1, 0.1], [0.25, 2]])]));
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

/**
 * An n x n grid of unit squares on the plane z = 0, sewn: each inner vertex has four edges, each used twice, in four
 * faces, and every edge's curve ends at its vertices.
 */
export function grid(n: number): BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const V: number[] = [];
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) V.push(b.addVertex({ point: [j, i, 0], tolerance: 1e-6 }));
  const at = (i: number, j: number) => V[i * (n + 1) + j]!;
  const edge = (p: number[], q: number[], start: number, end: number) => b.addEdge({ curve: b.addCurve({ kind: 'line',
    point: [p[0]!, p[1]!, 0], direction: [q[0]! - p[0]!, q[1]! - p[1]!, 0], magnitude: 1 }), range: [0, 1], start,
  end, sameSense: true, tolerance: 1e-6 });
  // (h[i][j] from (j, i) along x, v[i][j] from (j, i) along y.)
  const h: number[][] = [], v: number[][] = [];
  for (let i = 0; i <= n; i++) {
    h.push([]), v.push([]);
    for (let j = 0; j <= n; j++) {
      if (j < n) h[i]!.push(edge([j, i], [j + 1, i], at(i, j), at(i, j + 1)));
      if (i < n) v[i]!.push(edge([j, i], [j, i + 1], at(i, j), at(i + 1, j)));
    }
  }
  const faces: { face: number; sense: boolean }[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    faces.push({ face: b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', coedges: [
      { edge: h[i]![j]!, orientation: 'forward' }, { edge: v[i]![j + 1]!, orientation: 'forward' },
      { edge: h[i + 1]![j]!, orientation: 'reversed' }, { edge: v[i]![j]!, orientation: 'reversed' }] }] }),
    sense: true });
  }
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open', faces }),
    sense: true }] }) });
  return b.finish();
}

// surface.test.ts's.
type P3 = [number, number, number];

/**
 * A model of bare B-spline surfaces, each a surface item (`poles[i][j]` per surface, u index i; ids 10, 20, ...),
 * clamped with knots 0 and 1 (`round`'s knots in u where given, or in v with `inV`, for a direction of more than two
 * poles); `b` a builder to add them to (the part's other rows already in it).
 */
export function bareSurfaces(surfaces: P3[][][], round?: { knots: number[]; mults: number[] }, inV = false,
  b = new BrepBuilder({ uncertainty: 1e-4 })): BrepData {
  const knots = (n: number, use: boolean) => round && use && n > 2 ? round
    : { knots: [0, 1], mults: [n, n] };
  surfaces.forEach((poles, k) => {
    const u = knots(poles.length, !inV), v = knots(poles[0]!.length, inV);
    const p = u === round ? round.mults[0]! - 1 : poles.length - 1;
    const q = v === round ? round.mults[0]! - 1 : poles[0]!.length - 1;
    b.addItem({ kind: 'surface', ref: b.addSurface({ kind: 'bspline', uDegree: p, vDegree: q, uKnots: u.knots,
      vKnots: v.knots, uMultiplicities: u.mults, vMultiplicities: v.mults, poles, uClosed: null, vClosed: null,
      selfIntersect: false, form: 'unspecified', id: 10 * (k + 1) }) });
  });
  return b.finish();
}

/**
 * A spindle: four patches round the z axis from a nose pole N (0, 0, 2) to a tail pole T (0, 0, -2) through the ring
 * (+/-1, 0, 0), (0, +/-1, 0), each patch quadratic in u (N, a ring point pair, T) and linear in v (from one ring point
 * to the next). With `inward`, the ring runs clockwise seen from +z, so each patch's normal (u down, v round) faces
 * the axis; else counter-clockwise, outward. With `jitter`, each patch's nose poles moved that far apart along x
 * (within the tolerance: still a pole).
 */
export function spindle(inward: boolean, jitter = 0): P3[][][] {
  const N: P3 = [0, 0, 2], T: P3 = [0, 0, -2];
  const ring: P3[] = [[1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0]];
  if (inward) ring.reverse();
  return ring.map((r, k) => [[N, [jitter, 0, 2]], [r, ring[(k + 1) % 4]!], [T, T]]);
}

// loops-reversed.test.ts's.
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: V3): V3 => [a[0] / len(a), a[1] / len(a), a[2] / len(a)];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * Builds planar faces from loops of point indices, each loop in the order it's to run (outer counter-clockwise about
 * the face's outward normal, holes clockwise), an edge per pair of points made once, a face's plane from its first
 * loop's first three points. Ids: vertices from `idBase` + 1, edges from + 100, faces from + 200, loops from + 300.
 * `pcurve` gives a use its p-curve's curve row, by face, loop and use index.
 */
export function planarFaces(b: BrepBuilder, points: V3[], faces: number[][][], idBase = 0,
  pcurve?: (face: number, loop: number, use: number) => number | undefined): number[] {
  const vs = points.map((point, k) => b.addVertex({ point, id: idBase + 1 + k }));
  const edges = new Map<string, { edge: number; start: number }>();
  let loopId = idBase + 300;
  return faces.map((loops, j) => {
    const q = loops[0]!, p0 = points[q[0]!]!, x = unit(sub(points[q[1]!]!, p0));
    const n = unit(cross(x, sub(points[q[2]!]!, points[q[1]!]!)));
    const surface = b.addSurface({ kind: 'plane', position: { origin: p0, axis: n.map((c) => c + 0),
      xDir: x.map((c) => c + 0) } });
    return b.addFace({ surface, sameSense: true, id: idBase + 200 + j, loops: loops.map((l, k) => ({
      kind: 'edge' as const, bound: 'unknown' as const, sense: true, id: ++loopId,
      coedges: l.map((a, i) => {
        const c = l[(i + 1) % l.length]!, key = `${Math.min(a, c)},${Math.max(a, c)}`;
        let e = edges.get(key);
        if (!e) {
          const d = sub(points[c]!, points[a]!);
          const curve = b.addCurve({ kind: 'line', point: points[a]!, direction: unit(d), magnitude: len(d) });
          e = { edge: b.addEdge({ curve, start: vs[a]!, end: vs[c]!, sameSense: true, range: [0, 1],
            id: idBase + 100 + edges.size }), start: a };
          edges.set(key, e);
        }
        const pc = pcurve?.(j, k, i);
        return { edge: e.edge, orientation: e.start === a ? 'forward' as const : 'reversed' as const,
          ...(pc === undefined ? {} : { pcurve: pc }) };
      }) })) });
  });
}

/**
 * A 4 x 4 x 1 mm plate with a 2 x 2 mm square hole through it, a solid of one closed shell, at x offset `dx`; ids
 * from `idBase`. Face 0 the top (its outline, then its hole), 1 the bottom, 2-5 the outer sides, 6-9 the hole's walls.
 * `more`: `points` after the plate's 16 (outer bottom 0-3, outer top 4-7, inner bottom 8-11, inner top 12-15, each
 * counter-clockwise about +z from -x -y), `faces` after its 10, open `shells` of faces by index after its own, and
 * `pcurve` the top's first use (from outer top 0 to 1) given a p-curve from the file.
 */
export function plate(b: BrepBuilder, dx = 0, idBase = 0,
  more: { points?: V3[]; faces?: number[][][]; shells?: number[][]; pcurve?: boolean } = {}): number {
  const sq = (h: number, z: number): V3[] => [[-h, -h, z], [h, -h, z], [h, h, z], [-h, h, z]]
    .map((p) => [p[0]! + dx, p[1]!, p[2]!] as V3);
  // (Outer bottom 0-3, outer top 4-7, inner bottom 8-11, inner top 12-15.)
  const pts = [...sq(2, 0), ...sq(2, 1), ...sq(1, 0), ...sq(1, 1), ...(more.points ?? [])];
  const ob = (i: number) => i % 4, ot = (i: number) => 4 + (i % 4), ib = (i: number) => 8 + (i % 4);
  const it = (i: number) => 12 + (i % 4), r4 = [0, 1, 2, 3];
  const faces = [
    [[ot(0), ot(1), ot(2), ot(3)], [it(0), it(3), it(2), it(1)]],
    [[ob(0), ob(3), ob(2), ob(1)], [ib(0), ib(1), ib(2), ib(3)]],
    ...r4.map((i) => [[ob(i), ob(i + 1), ot(i + 1), ot(i)]]),
    ...r4.map((i) => [[ib(i + 1), ib(i), it(i), it(i + 1)]]),
  ];
  // (The top's plane: origin outer top 0, x along +x, normal +z; its first use runs 4 mm along +x from there.)
  const line = more.pcurve ? b.addCurve({ kind: 'line', point: [0, 0], direction: [1, 0], magnitude: 4 }) : undefined;
  const fs = planarFaces(b, pts, [...faces, ...(more.faces ?? [])], idBase,
    (f, l, i) => (f === 0 && l === 0 && i === 0 ? line : undefined));
  const shell = b.addShell({ kind: 'closed', faces: fs.slice(0, 10).map((face) => ({ face, sense: true })),
    id: idBase + 400 });
  const body = b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }], id: idBase + 401 });
  b.addItem({ kind: 'body', ref: body, id: idBase + 402 });
  for (const [k, m] of (more.shells ?? []).entries()) {
    const open = b.addShell({ kind: 'open', faces: m.map((i) => ({ face: fs[i]!, sense: true })),
      id: idBase + 410 + k });
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: open, sense: true }],
      id: idBase + 420 + k }), id: idBase + 430 + k });
  }
  return shell;
}

/** `n` plates side by side, as built. */
export function plates(n = 1): BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  for (let k = 0; k < n; k++) plate(b, 10 * k, 1000 * k);
  return b.finish();
}

/** Loop row `l` of `d` reversed in place (its uses' order and orientations), its face's sense kept. */
export function reverseLoop(d: BrepData, l: number): void {
  const a = d.loop.first[l]!, n = d.loop.count[l]!;
  for (const col of [d.coedge.edge, d.coedge.orientation, d.coedge.pcurve, d.coedge.id]) {
    col.set(Array.from(col.subarray(a, a + n)).reverse(), a);
  }
  for (let c = a; c < a + n; c++) d.coedge.orientation[c] = 1 - d.coedge.orientation[c]!;
}

/**
 * plates(n) with each plate's top outline (its face 0's first loop) run the other way, and with `bottom` its bottom's
 * (face 1's) too; its shells open as imported.
 */
export function planted(n = 1, bottom = false): BrepData {
  const d = openBrep(new Uint8Array(plates(n).buffer.slice(0)));
  for (let k = 0; k < n; k++) {
    const f = Array.from(d.face.id).indexOf(1000 * k + 200);
    reverseLoop(d, d.face.firstLoop[f]!);
    if (bottom) reverseLoop(d, d.face.firstLoop[Array.from(d.face.id).indexOf(1000 * k + 201)]!);
  }
  for (let s = 0; s < d.shell.kind.length; s++) d.shell.kind[s] = 2;
  return d;
}

/**
 * The plate (plate()'s `more`) with its hole's four walls turned whole, sense and loops, as a rim sewn the other way
 * (wgehaeuse_surface's and the k1 model's planes); with `topSense` the top's sense flipped too, its loops then
 * against it. The top's and the bottom's holes then use every edge the same way as a wall, their outlines clean, and
 * each still winds opposite its outline. Its shells open as imported.
 */
export function rimTurned(topSense = false, more: Parameters<typeof plate>[3] = {}): BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  plate(b, 0, 0, more);
  const d = openBrep(new Uint8Array(b.finish().buffer.slice(0)));
  const row = (id: number) => Array.from(d.face.id).indexOf(id);
  for (let id = 206; id <= 209; id++) {
    reverseLoop(d, d.face.firstLoop[row(id)]!);
    d.face.sameSense[row(id)] = d.face.sameSense[row(id)] ? 0 : 1;
  }
  if (topSense) d.face.sameSense[row(200)] = d.face.sameSense[row(200)] ? 0 : 1;
  for (let s = 0; s < d.shell.kind.length; s++) d.shell.kind[s] = 2;
  return d;
}
