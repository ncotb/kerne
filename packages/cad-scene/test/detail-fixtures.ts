// Polyhedra and solids of revolution built by hand for the details matchers' tests (detail-match.test.ts,
// detail-anchors.test.ts): their faces, edges and vertices known by construction, ids from a base.

import { BrepBuilder } from '@ncotb/cad-brep';
import { DETAIL_TIERS, type DetailMatchOutput, type Mesh } from '../src/index.ts';

export type V3 = [number, number, number];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const unit = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l + 0, a[1] / l + 0, a[2] / l + 0];
};

/** A polyhedron: its points, and its faces as loops of point indices, counter-clockwise seen from outside. */
export interface Poly { points: V3[]; faces: number[][] }

/** Ids by construction: vertex i `base + 1 + i`, edge k (as first met) `base + 200 + k`, face j `base + 500 + j`. */
export const vertexId = (base: number, i: number) => base + 1 + i;
export const faceId = (base: number, j: number) => base + 500 + j;

/** A poly's edges in the order first met, each as its two points' indices (smaller first). */
export function edgesOf(p: Poly): [number, number][] {
  const out: [number, number][] = [], seen = new Set<string>();
  for (const f of p.faces) for (let k = 0; k < f.length; k++) {
    const a = f[k]!, c = f[(k + 1) % f.length]!, key = `${Math.min(a, c)},${Math.max(a, c)}`;
    if (!seen.has(key)) seen.add(key), out.push([Math.min(a, c), Math.max(a, c)]);
  }
  return out;
}

export const cross = (a: V3, c: V3): V3 => [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2],
  a[0] * c[1] - a[1] * c[0]];

/** How a test's model differs from a plain one. */
export interface ModelOptions {
  /** False: the edges without ranges, as STEP's are (their parameters only from their vertices). */
  ranged?: boolean;
  /** The part's uncertainty (1e-6 by default). */
  uncertainty?: number;
  /** Faces turned over: the same plane, the other sense, the loop run the other way (inside still on its left). */
  flipped?: number[];
  /** Faces on a linear extrusion of a line in place of their plane (the same points, another kind of surface). */
  extruded?: number[];
  /**
   * Faces on a cylinder of radius 1e7 in place of their plane, touching it at the loop's centre with the same normal:
   * their points within a ten-millionth of it, well inside the tolerance (the same points, another kind).
   */
  bent?: number[];
  /** The radius of `bent`'s cylinders (1e7 by default). */
  bentRadius?: number;
  /**
   * Edges (by edgesOf's order) on a circle of radius 1e7 through their ends in place of their line, bowed toward
   * `arcToward` (a unit vector across them): their points within a hundred-millionth of the line for an edge of
   * length 1 (the same points, another kind of curve). Their ranges from their vertices.
   */
  arced?: number[];
  /** Which way an arced edge bows. */
  arcToward?: V3;
  /** Faces' ids other than faceId's, by face. */
  ids?: Record<number, number>;
  /** Vertices' own tolerances, by point. */
  vertexTolerance?: Record<number, number>;
  /** Each plane's origin moved this far along its x direction: the same plane, other parameters (mm). */
  originShift?: number;
}

/** The poly as a solid of one closed shell of planes, its ids from `base` (vertexId, faceId, edges'). */
export function model(p: Poly, base = 0, o: ModelOptions = {}): ArrayBuffer {
  const b = new BrepBuilder({ uncertainty: o.uncertainty ?? 1e-6 }), bend = o.bentRadius ?? 1e7;
  const vs = p.points.map((point, i) => b.addVertex({ point, id: vertexId(base, i),
    ...(o.vertexTolerance?.[i] !== undefined ? { tolerance: o.vertexTolerance[i] } : {}) }));
  const edges = new Map<string, number>();
  edgesOf(p).forEach(([a, c], k) => {
    const d = sub(p.points[c]!, p.points[a]!), arced = o.arced?.includes(k);
    // An arc: its centre 1e7 behind the ends' middle, x toward the middle, y along the edge (a to c the short way).
    const m: V3 = [0, 1, 2].map((i) => (p.points[a]![i]! + p.points[c]![i]!) / 2) as V3, x = o.arcToward ?? [0, 0, 1];
    const curve = arced
      ? b.addCurve({ kind: 'circle', position: { origin: [m[0] - 1e7 * x[0], m[1] - 1e7 * x[1], m[2] - 1e7 * x[2]],
        axis: cross(x, unit(d)), xDir: x }, radius: 1e7 })
      : b.addCurve({ kind: 'line', point: p.points[a]!, direction: unit(d), magnitude: Math.hypot(d[0], d[1], d[2]) });
    edges.set(`${a},${c}`, b.addEdge({ curve, start: vs[a]!, end: vs[c]!, sameSense: true,
      ...(o.ranged === false || arced ? {} : { range: [0, 1] as [number, number] }), id: base + 200 + k }));
  });
  const faces = p.faces.map((loop, j) => {
    // Newell's normal: right for any planar loop, convex or not.
    const n: V3 = [0, 0, 0];
    for (let k = 0; k < loop.length; k++) {
      const a = p.points[loop[k]!]!, c = p.points[loop[(k + 1) % loop.length]!]!;
      n[0] += (a[1] - c[1]) * (a[2] + c[2]);
      n[1] += (a[2] - c[2]) * (a[0] + c[0]);
      n[2] += (a[0] - c[0]) * (a[1] + c[1]);
    }
    const p0 = p.points[loop[0]!]!, axis = unit(n), xDir = unit(sub(p.points[loop[1]!]!, p0));
    // An extrusion's normal is its curve's tangent crossed with its direction: xDir x (axis x xDir) = axis.
    const c: V3 = [0, 0, 0];
    for (const v of loop) for (let k = 0; k < 3; k++) c[k] = c[k]! + p.points[v]![k]! / loop.length;
    const plane = o.extruded?.includes(j)
      ? b.addSurface({ kind: 'extrusion', curve: b.addCurve({ kind: 'line', point: p0, direction: xDir, magnitude: 1 }),
        direction: cross(axis, xDir), magnitude: 1 })
      : o.bent?.includes(j)
      ? b.addSurface({ kind: 'cylinder', position: { origin: [c[0] - bend * axis[0], c[1] - bend * axis[1],
        c[2] - bend * axis[2]], axis: xDir, xDir: axis }, radius: bend })
      : b.addSurface({ kind: 'plane', position: { origin: [p0[0] + (o.originShift ?? 0) * xDir[0],
        p0[1] + (o.originShift ?? 0) * xDir[1], p0[2] + (o.originShift ?? 0) * xDir[2]], axis, xDir } });
    const run = o.flipped?.includes(j) ? [...loop].reverse() : loop;
    const coedges = run.map((a, k) => {
      const c = run[(k + 1) % run.length]!;
      return { edge: edges.get(`${Math.min(a, c)},${Math.max(a, c)}`)!, orientation: a < c ? 'forward' as const
        : 'reversed' as const };
    });
    return b.addFace({ surface: plane, sameSense: !o.flipped?.includes(j), loops: [{ kind: 'edge', bound: 'outer',
      sense: true, coedges }], id: o.ids?.[j] ?? faceId(base, j) });
  });
  const shell = b.addShell({ kind: 'closed', faces: faces.map((face) => ({ face, sense: true })) });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }] }) });
  return b.finish().buffer;
}

/**
 * The poly's mesh as a backend's would be: each face a fan about its loop's centre, each fan triangle cut in four
 * twice (so a face's samples spread over it), its range's source the face's id.
 */
export function mesh(p: Poly, base = 0): Mesh {
  const pos: number[] = [], idx: number[] = [], faces: Mesh['faces'] = [];
  const put = (q: V3) => (pos.push(q[0], q[1], q[2]), pos.length / 3 - 1);
  const mid = (a: V3, c: V3): V3 => [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2, (a[2] + c[2]) / 2];
  const cut = (a: V3, c: V3, d: V3, depth: number) => {
    if (!depth) { idx.push(put(a), put(c), put(d)); return; }
    const ac = mid(a, c), cd = mid(c, d), da = mid(d, a);
    cut(a, ac, da, depth - 1), cut(ac, c, cd, depth - 1), cut(da, cd, d, depth - 1), cut(ac, cd, da, depth - 1);
  };
  p.faces.forEach((loop, j) => {
    const start = idx.length, c: V3 = [0, 0, 0];
    for (const v of loop) for (let k = 0; k < 3; k++) c[k] = c[k]! + p.points[v]![k]! / loop.length;
    for (let k = 0; k < loop.length; k++) cut(c, p.points[loop[k]!]!, p.points[loop[(k + 1) % loop.length]!]!, 2);
    faces.push({ source: faceId(base, j), start, count: idx.length - start });
  });
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx), faces, origin: [0, 0, 0] } as never;
}

/** A box from the origin to `s`: corner k at bit 0 x, bit 1 y, bit 2 z; faces -z, +z, -y, +y, -x, +x. */
export function box(s: V3, at: V3 = [0, 0, 0]): Poly {
  const points = Array.from({ length: 8 }, (_, k): V3 => [at[0] + (k & 1 ? s[0] : 0), at[1] + (k & 2 ? s[1] : 0),
    at[2] + (k & 4 ? s[2] : 0)]);
  return { points, faces: [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]] };
}

/** Several polys as one (their faces in one shell: the matcher reads topology, not shells). */
export function joined(ps: Poly[]): Poly {
  const points: V3[] = [], faces: number[][] = [];
  for (const p of ps) {
    const o = points.length;
    for (const q of p.points) points.push(q);
    for (const f of p.faces) faces.push(f.map((v) => v + o));
  }
  return { points, faces };
}

export const faceKey = (base: number, j: number) => `faces/face#${faceId(base, j)}`;
export const vertexKey = (base: number, i: number) => `vertices/vertex#${vertexId(base, i)}`;
export const edgeKey = (base: number, k: number) => `edges/edge#${base + 200 + k}`;
export const tiers = (out: DetailMatchOutput) => Object.fromEntries(DETAIL_TIERS.flatMap((t, k) => (out.byTier[k] ? [[t,
  out.byTier[k]]] : [])));

/**
 * A solid of revolution about +z as STEP writes one, with ids from `base` as model()'s: no edge has a range, each
 * circle is closed on its one vertex (at +x), a periodic face's seam an edge. 'can': a cylinder of radius 1 from z 0
 * to 1 with its two discs; 'frustum': a cone from radius 1 at z 0 to 2 at z 1 with its discs; 'dome': the upper
 * half of a sphere of radius 1 on its disc; 'shifted': the can with its vertices and seam at -x, and the side's own
 * p-curves, u running from pi to 3 pi (a period over from [0, 2 pi) where its closed form puts some of its points).
 * Faces: the bottom disc, the top disc (not the dome's), the curved face.
 */
export function revolved(kind: 'can' | 'frustum' | 'dome' | 'shifted', base = 0): ArrayBuffer {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const z: V3 = [0, 0, 1], x: V3 = [1, 0, 0], r1 = kind === 'frustum' ? 2 : 1, sx = kind === 'shifted' ? -1 : 1;
  const at = (o: V3) => ({ origin: o, axis: z, xDir: x });
  const v0 = b.addVertex({ point: [sx, 0, 0], id: vertexId(base, 0) });
  const bottom = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: at([0, 0, 0]), radius: 1 }), start: v0,
    end: v0, sameSense: true, id: base + 200 });
  const faces: number[] = [];
  const face = (surface: number, sameSense: boolean, coedges: [number, 'forward' | 'reversed'][], j: number) =>
    faces.push(b.addFace({ surface, sameSense, loops: [{ kind: 'edge', bound: 'outer', sense: true,
      coedges: coedges.map(([edge, orientation]) => ({ edge, orientation })) }], id: faceId(base, j) }));
  // The bottom disc faces -z: its loop runs clockwise seen from +z.
  face(b.addSurface({ kind: 'plane', position: at([0, 0, 0]) }), false, [[bottom, 'reversed']], 0);
  if (kind === 'dome') {
    // The sphere's normal points out; the face above the equator, on the loop's left as u grows.
    face(b.addSurface({ kind: 'sphere', position: at([0, 0, 0]), radius: 1 }), true, [[bottom, 'forward']], 2);
  } else {
    const v1 = b.addVertex({ point: [sx * r1, 0, 1], id: vertexId(base, 1) });
    const top = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: at([0, 0, 1]), radius: r1 }), start: v1,
      end: v1, sameSense: true, id: base + 201 });
    const d = sub([sx * r1, 0, 1], [sx, 0, 0]), len = Math.hypot(d[0], d[1], d[2]);
    const seam = b.addEdge({ curve: b.addCurve({ kind: 'line', point: [sx, 0, 0], direction: unit(d), magnitude: len }),
      start: v0, end: v1, sameSense: true, id: base + 202 });
    face(b.addSurface({ kind: 'plane', position: at([0, 0, 1]) }), true, [[top, 'forward']], 1);
    // Round the side with its normal out: along the bottom (u growing), up the seam, back along the top, down.
    const side = kind === 'can' ? b.addSurface({ kind: 'cylinder', position: at([0, 0, 0]), radius: 1 })
      : b.addSurface({ kind: 'cone', position: at([0, 0, 0]), radius: 1, semiAngle: Math.PI / 4 });
    if (kind !== 'shifted') {
      face(side, true, [[bottom, 'forward'], [seam, 'forward'], [top, 'reversed'], [seam, 'reversed']], 2);
    } else {
      // A circle's parameter is its angle, the cylinder's u too: the circles' p-curves are u = t at v 0 and 1, over
      // [pi, 3 pi]; the seam's, v = s at u 3 pi (going up) and pi (coming down).
      const line = (point: [number, number], direction: [number, number]) => b.addCurve({ kind: 'line', point,
        direction, magnitude: 1 });
      const use = (edge: number, orientation: 'forward' | 'reversed', pcurve: number, range: [number, number]) =>
        ({ edge, orientation, pcurve, range });
      faces.push(b.addFace({ surface: side, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
        coedges: [use(bottom, 'forward', line([0, 0], [1, 0]), [Math.PI, 3 * Math.PI]),
          use(seam, 'forward', line([3 * Math.PI, 0], [0, 1]), [0, 1]),
          use(top, 'reversed', line([0, 1], [1, 0]), [Math.PI, 3 * Math.PI]),
          use(seam, 'reversed', line([Math.PI, 0], [0, 1]), [0, 1])] }], id: faceId(base, 2) }));
    }
  }
  const shell = b.addShell({ kind: 'closed', faces: faces.map((f) => ({ face: f, sense: true })) });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }] }) });
  return b.finish().buffer;
}

/** A mesh of one triangle per face id, each where `at` puts it. */
export function tris(ids: number[], at: (k: number) => number): Mesh {
  const pos: number[] = [];
  ids.forEach((_, k) => pos.push(at(k), 0, 0, at(k) + 1, 0, 0, at(k), 1, 0));
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(ids.flatMap((_, k) => [3 * k, 3 * k + 1,
    3 * k + 2])), faces: ids.map((source, k) => ({ source, start: 3 * k, count: 3 })), origin: [0, 0, 0] } as never;
}
