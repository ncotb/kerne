// Faces whose p-curves lie wholly off their surface's domain, modelled on the corpus's: a sphere's triangle from its
// south pole to its equator with v a period above the latitude (bm2_pe_t4-A #971 face #355), and an extrusion of a
// B-spline profile over [0, 1] whose p-curves run u from pi to 2 pi (trj4_k1_top-pe-214 #4779 face #1529). With
// `off` false, the same faces with their p-curves in the domain.
import { BrepBuilder, type BrepData } from '../../cad-brep/src/index.ts';

const PI = Math.PI;
type V = [number, number, number];

/** A p-curve: the segment from p to q in (u, v), on [0, 1] (parameterized otherwise than its edge's curve). */
const segment = (b: BrepBuilder, p: number[], q: number[]) => b.addCurve({ kind: 'bspline', degree: 1, knots: [0, 1],
  multiplicities: [2, 2], poles: [p, q], closed: false, selfIntersect: false, form: 'polyline_form' });

/**
 * The triangle on a sphere of radius R about z between the meridians at u = pi/2 and pi, from the south pole to the
 * equator: area R^2 pi / 2. Its p-curves' v a period (2 pi) above the latitude where `off`; u moved by `du` (whole
 * periods: still on the domain, u being periodic); the equator's p-curve left out where `bare` (to be projected).
 */
export function sphereTriangle(R: number, off: boolean, du = 0, bare = false): BrepData {
  const b = new BrepBuilder(), dv = off ? 2 * PI : 0;
  const s = b.addSurface({ kind: 'sphere', radius: R, position: { origin: [0, 0, 0], axis: [0, 0, 1],
    xDir: [1, 0, 0] } });
  const S = b.addVertex({ point: [0, 0, -R] }), A = b.addVertex({ point: [0, R, 0] }),
    B = b.addVertex({ point: [-R, 0, 0] });
  // A meridian at angle phi: t from -pi/2 (south) to pi/2.
  const meridian = (phi: number) => b.addCurve({ kind: 'circle', radius: R, position: { origin: [0, 0, 0],
    axis: [Math.sin(phi), -Math.cos(phi), 0], xDir: [Math.cos(phi), Math.sin(phi), 0] } });
  const equator = b.addCurve({ kind: 'circle', radius: R, position: { origin: [0, 0, 0], axis: [0, 0, 1],
    xDir: [1, 0, 0] } });
  const toA = b.addEdge({ curve: meridian(PI / 2), start: S, end: A, sameSense: true, range: [-PI / 2, 0] });
  const toB = b.addEdge({ curve: meridian(PI), start: S, end: B, sameSense: true, range: [-PI / 2, 0] });
  const AB = b.addEdge({ curve: equator, start: A, end: B, sameSense: true, range: [PI / 2, PI] });
  // Counterclockwise in (u, v) (S_u x S_v the outward normal): up u = pi, back along the equator, down u = pi/2.
  b.addFace({ surface: s, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', coedges: [
    { edge: toB, orientation: 'forward', pcurve: segment(b, [PI + du, -PI / 2 + dv], [PI + du, dv]) },
    { edge: AB, orientation: 'reversed', ...bare ? {} : { pcurve: segment(b, [PI / 2 + du, dv], [PI + du, dv]) } },
    { edge: toA, orientation: 'reversed', pcurve: segment(b, [PI / 2 + du, -PI / 2 + dv], [PI / 2 + du, dv]) }] }] });
  return b.finish();
}

/**
 * The rectangle u in [0, 1], v in [0, h] on the extrusion along z of a degree-2 B-spline profile on [0, 1] along x
 * from 0 to 2 (straight, its speed varying): area 2 h. Its p-curves' u from pi to 2 pi where `off`.
 */
export function extrusionRectangle(h: number, off: boolean): BrepData {
  const b = new BrepBuilder();
  const profile = b.addCurve({ kind: 'bspline', degree: 2, knots: [0, 1], multiplicities: [3, 3],
    poles: [[0, 0, 0], [0.5, 0, 0], [2, 0, 0]], closed: false, selfIntersect: false, form: 'unspecified' });
  const s = b.addSurface({ kind: 'extrusion', curve: profile, direction: [0, 0, 1], magnitude: 1 });
  const P: V[] = [[0, 0, 0], [2, 0, 0], [2, 0, h], [0, 0, h]];
  const v = P.map((point) => b.addVertex({ point }));
  const line = (p: V, d: V, len: number, start: number, end: number) => b.addEdge({ start, end, sameSense: true,
    curve: b.addCurve({ kind: 'line', point: p, direction: d, magnitude: 1 }), range: [0, len] });
  const bottom = line(P[0]!, [1, 0, 0], 2, v[0]!, v[1]!), right = line(P[1]!, [0, 0, 1], h, v[1]!, v[2]!);
  const top = line(P[3]!, [1, 0, 0], 2, v[3]!, v[2]!), left = line(P[0]!, [0, 0, 1], h, v[0]!, v[3]!);
  const u = (x: number) => off ? PI + PI * x : x;
  // Counterclockwise in (u, v).
  b.addFace({ surface: s, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', coedges: [
    { edge: bottom, orientation: 'forward', pcurve: segment(b, [u(0), 0], [u(1), 0]) },
    { edge: right, orientation: 'forward', pcurve: segment(b, [u(1), 0], [u(1), h]) },
    { edge: top, orientation: 'reversed', pcurve: segment(b, [u(0), h], [u(1), h]) },
    { edge: left, orientation: 'reversed', pcurve: segment(b, [u(0), 0], [u(0), h]) }] }] });
  return b.finish();
}
