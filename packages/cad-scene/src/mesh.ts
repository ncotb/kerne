// Mesh topology shared by the exporters: vertices welded by position, whether a welded mesh is a closed, oriented
// manifold of positive volume (what 3MF's model objects must be), triangles with two corners at one position
// dropped, and closed shells turned outward when they are inside out and can't be the boundaries of voids (the last
// two are input fixes made in memory: CLAUDE.md); meshes and measures scaled to millimetres, for importers reading
// other units.

import type { Measures, Mesh, Part, Scene } from './scene.ts';
import { coded, messageOf } from './codes.ts';
import type { ManifoldProblem } from './export-codes.ts';
import { fansOf, splitAfterCollapse, withSplit } from './split.ts';
import { fatMesh, floatPositions, wideIndices } from './thin-mesh.ts';

/**
 * A mesh scaled by `k` (millimetres per its unit): positions, origin and box; normals as they are. A thin mesh comes
 * back with plain arrays (fatMesh).
 */
export function scaleMesh(mesh: Mesh, k: number): Mesh {
  if (k === 1) return mesh;
  const times = (a: Float32Array) => a.map((x) => x * k);
  const fat = fatMesh(mesh);
  const out: Mesh = { ...fat, origin: mesh.origin.map((x) => x * k) as Mesh['origin'],
    positions: times(fat.positions!) };
  if (mesh.box) out.box = { min: mesh.box.min.map((x) => x * k) as Mesh['origin'],
    max: mesh.box.max.map((x) => x * k) as Mesh['origin'] };
  if (mesh.edgePositions) out.edgePositions = times(mesh.edgePositions);
  if (mesh.curvePositions) out.curvePositions = times(mesh.curvePositions);
  if (mesh.points) out.points = times(mesh.points);
  if (mesh.faceOutlinePositions) out.faceOutlinePositions = times(mesh.faceOutlinePositions);
  return out;
}

/**
 * A part's meshes (`meshesFromFile` and slots) each replaced by `f` of it, a mesh held in several places mapped once,
 * so the slots still refer to the meshes the part holds.
 */
export function partMeshesMapped(part: Part, f: (m: Mesh) => Mesh): Pick<Part, 'meshesFromFile'
  | 'meshForRendering' | 'meshForManufacturing' | 'meshForAnalysis' | 'meshForExport'> {
  const done = new Map<Mesh, Mesh>();
  const g = (m: Mesh) => done.get(m) ?? done.set(m, f(m)).get(m)!;
  const out: ReturnType<typeof partMeshesMapped> = {};
  if (part.meshesFromFile) out.meshesFromFile = part.meshesFromFile.map(g);
  for (const slot of ['meshForRendering', 'meshForManufacturing', 'meshForAnalysis', 'meshForExport'] as const) {
    const m = part[slot];
    if (m) out[slot] = g(m);
  }
  return out;
}

/**
 * A part read in another unit made millimetres (`k` millimetres per that unit): its meshes and its measures; its
 * placements are the caller's (each transform times scaling(1 / k)).
 */
export function scalePart(part: Part, k: number): void {
  if (k === 1) return;
  part.origin = part.origin.map((x) => x * k) as Part['origin'];
  Object.assign(part, partMeshesMapped(part, (m) => scaleMesh(m, k)));
  if (part.measures) part.measures = { ...part.measures, faces: new Map([...part.measures.faces].map(([f, x]) =>
    [f, { ...x, area: x.area * k * k, perimeter: x.perimeter * k }])) };
}

/**
 * Welded vertices: each vertex's index among the distinct positions, and those positions; `probes` the slots the
 * hash table was probed at past each vertex's first (its work beyond one per vertex, counted for tests).
 */
export function weld(positions: Float32Array): { remap: Uint32Array; positions: Float32Array; probes: number } {
  const n = positions.length / 3;
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
  // -0 and 0 are one position.
  const key = (i: number) => (positions[i] === 0 ? 0 : bits[i]!);
  let size = 1;
  while (size < 2 * n) size *= 2;
  const table = new Int32Array(size).fill(-1);
  const remap = new Uint32Array(n);
  // (Typed: every vertex its own, three per corner, would pass a number[]'s limit on a large part.)
  const out = new Float32Array(3 * n);
  let count = 0, probes = 0;
  for (let v = 0; v < n; v++) {
    const x = key(3 * v), y = key(3 * v + 1), z = key(3 * v + 2);
    // (The high bits mixed into the low ones the slot takes: a product's low bits are only its factor's, and round
    // coordinates' low mantissa bits are all zero, which put a grid's vertices in a few slots, quadratic to probe.)
    let h = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77) ^ Math.imul(z, 0xc2b2ae3d);
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
    let slot = (h ^ (h >>> 16)) & (size - 1);
    for (;;) {
      const w = table[slot]!;
      if (w < 0) {
        table[slot] = v;
        remap[v] = count;
        out[3 * count] = positions[3 * v]! + 0, out[3 * count + 1] = positions[3 * v + 1]! + 0;
        out[3 * count + 2] = positions[3 * v + 2]! + 0, count++;
        break;
      }
      if (key(3 * w) === x && key(3 * w + 1) === y && key(3 * w + 2) === z) { remap[v] = remap[w]!; break; }
      slot = (slot + 1) & (size - 1), probes++;
    }
  }
  return { remap, positions: out.slice(0, 3 * count), probes };
}

/**
 * What keeps a welded mesh from being a closed, oriented manifold of positive volume (a 3MF `model`); none if it is.
 * `triangles` by vertex class (split.ts' mergedIndices), so a vertex whose triangles form more than one fan (fansOf)
 * is non-manifold, and two shells touching at a point with a class per fan are not.
 */
export function manifoldProblems(positions: Float32Array, triangles: Uint32Array): ManifoldProblem[] {
  const nv = positions.length / 3;
  const n = triangles.length;
  // Each edge as (lower vertex x count + higher) x 2 + direction, sorted so an edge's uses are adjacent (exact in
  // a double below 2^53, so for fewer than 6.7e7 vertices).
  const keys = new Float64Array(n);
  let volume = 0;
  for (let t = 0; t < n; t += 3) {
    const a = triangles[t]!, b = triangles[t + 1]!, c = triangles[t + 2]!;
    keys[t] = a < b ? (a * nv + b) * 2 : (b * nv + a) * 2 + 1;
    keys[t + 1] = b < c ? (b * nv + c) * 2 : (c * nv + b) * 2 + 1;
    keys[t + 2] = c < a ? (c * nv + a) * 2 : (a * nv + c) * 2 + 1;
    const ax = positions[3 * a]!, ay = positions[3 * a + 1]!, az = positions[3 * a + 2]!;
    const bx = positions[3 * b]!, by = positions[3 * b + 1]!, bz = positions[3 * b + 2]!;
    const cx = positions[3 * c]!, cy = positions[3 * c + 1]!, cz = positions[3 * c + 2]!;
    volume += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  keys.sort();
  let boundary = 0, nonManifold = 0, misoriented = 0;
  for (let i = 0; i < n;) {
    const edge = Math.floor(keys[i]! / 2);
    let forward = 0, back = 0;
    for (; i < n && Math.floor(keys[i]! / 2) === edge; i++) if (keys[i]! % 2) back++; else forward++;
    if (forward + back === 1) boundary++;
    else if (forward + back > 2) nonManifold++;
    else if (forward !== 1) misoriented++;
  }
  const problems: ManifoldProblem[] = [];
  if (boundary) problems.push({ kind: 'boundary', edges: boundary });
  if (nonManifold) problems.push({ kind: 'nonManifold', edges: nonManifold });
  if (misoriented) problems.push({ kind: 'misoriented', edges: misoriented });
  const vertices = fansOf(triangles, nv).multiFan.length;
  if (vertices) problems.push({ kind: 'nonManifoldVertices', vertices });
  if (n / 3 < 4) problems.push({ kind: 'fewTriangles', triangles: n / 3 });
  else if (!problems.length && !(volume > 0)) problems.push({ kind: 'insideOut' });
  return problems;
}

/** The diagnostic's message for `n` triangles dropped by dropDegenerate. */
export const degenerateMessage = (n: number) => messageOf('mesh.degenerate', { count: n });

/**
 * How a face failed to mesh (the package's README.md): `failed`, no triangles for a face with something to mesh;
 * `partly`, its triangles short of its area; `excess`, its triangles well over its area (the mesh, or the backend's
 * view of the face, is wrong); `unverified`, triangles but no area to judge them by (the measuring backend found the
 * face's geometry unsound, or gave an impossible area). A viewer shows all but `partly` as failed.
 */
export type FaceFailure = 'failed' | 'partly' | 'excess' | 'unverified';

/**
 * The tolerances a face's mesh area M is judged by against its measured area A (FaceMeasures; d the linear
 * deflection the mesh was made with, P the face's perimeter, all in millimetres):
 *
 *   partly when  A - M > max(MISSING_FRACTION x A, BOUNDARY_SLACK x d x P)
 *   excess when  M - A > max(EXCESS_FRACTION x A, BOUNDARY_SLACK x d x P), or where the caller measures the
 *                face's boundary chords' bulge B (faceFailures' `excessSlack`),
 *                M - A > max(EXCESS_FRACTION x A, BULGE_FACTOR x B)
 *
 * The fractions are relative tolerances: how far short of (or over) the face's area its triangles may be. The other
 * term is an allowance in area for a legitimate mesh, which may lie up to d inside the true surface along the face's
 * boundary and so lose up to a strip d wide all round it; it decides for small or long, thin faces (a 0.05 mm^2 face
 * meshed as one triangle), the fraction for large ones. Healthy faces sit far inside either: over the corpus the median
 * M / A is 0.9994 (p1 0.987, p99 1.021). A face under d x d has nothing to mesh at that deflection. The values were
 * chosen from a survey of the corpus checked against a second backend's meshes: 3 %, 10 % and 1 kept every flag it
 * confirmed real, with 9 it showed false. Over its area a mesh can't lose that strip, only gain where its boundary's
 * chords cut past the boundary curve within the surface (each by the segment between chord and curve, bulge.ts): on a
 * narrow face d x P exceeds its whole area (a fillet's band 0.16 mm wide, P 364 mm: 36 mm^2 against 28.6) and would
 * hide any mesh, so where the bulge is measured it replaces d x P for excess.
 */
export const MISSING_FRACTION = 0.03;
/** The excess allowed as a fraction of the face's area (the formula above). */
export const EXCESS_FRACTION = 0.1;
/** The boundary strip allowed, as a multiple of d x P (the formula above). */
export const BOUNDARY_SLACK = 1;
/**
 * How many times its boundary chords' bulge a face's mesh may be over its area: sound meshes reach 1.0-1.2 times it
 * (the estimate a percent low on arcs, a little tilt), the corpus's lanterns and folds from 1.4 up (a few folded faces
 * fall below 1: not flagged).
 */
export const BULGE_FACTOR = 1.5;
/** An area beyond any part's, in its units squared: a measure not to be trusted (OCCT has given 8e100). */
export const MAX_PLAUSIBLE_AREA = 1e20;

/**
 * Faces that failed to mesh, by source id. Without measures, a face fails only with no triangles in any range (or,
 * `expected` the part's face list from the source, none at all: a backend may leave a face out). With `measured`
 * (the part's measures and the linear deflection the mesh was made with, in millimetres), each face is judged
 * by its measured area as FaceFailure and the tolerances above say, and a measured face the mesh lacks counts too.
 * `excessSlack(source)`: the face's boundary chords' bulge in mm^2 (bulge.ts), asked only for a face over by more
 * than EXCESS_FRACTION but within d x P; undefined keeps d x P.
 */
export function faceFailures(mesh: Mesh, opts: { expected?: readonly number[];
  measured?: { measures: Measures; deflection: number; excessSlack?: (source: number) => number | undefined } } = {}):
  Map<number, FaceFailure> {
  const p = floatPositions(mesh), ix = mesh.indices;
  const triangleArea = (start: number, count: number) => {
    let a = 0;
    for (let t = start; t < start + count; t += 3) {
      const [i, j, k] = [3 * ix[t]!, 3 * ix[t + 1]!, 3 * ix[t + 2]!];
      const u = [p[j]! - p[i]!, p[j + 1]! - p[i + 1]!, p[j + 2]! - p[i + 2]!];
      const v = [p[k]! - p[i]!, p[k + 1]! - p[i + 1]!, p[k + 2]! - p[i + 2]!];
      a += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
    }
    return a;
  };
  const m = opts.measured;
  // (Areas only where there are measures to judge them by: without, a face fails only with no triangles.)
  const meshed = new Map<number, { area: number; triangles: number }>();
  for (const f of mesh.faces) {
    if (f.source === null) continue;
    const e = meshed.get(f.source) ?? { area: 0, triangles: 0 };
    if (f.count) {
      e.triangles += f.count;
      if (m) e.area += triangleArea(f.start, f.count);
    }
    meshed.set(f.source, e);
  }
  const faces = new Set([...opts.expected ?? [], ...meshed.keys(), ...m?.measures.faces.keys() ?? []]);
  const out = new Map<number, FaceFailure>();
  for (const s of faces) {
    const e = meshed.get(s) ?? { area: 0, triangles: 0 };
    const measures = m?.measures.faces.get(s);
    if (!m || !measures) {
      if (!e.triangles) out.set(s, 'failed');
      continue;
    }
    // (A face meshed once in each shell using it: its triangles against that many times its measures.)
    const n = measures.uses ?? 1, a = measures.area * n, perimeter = measures.perimeter * n;
    if (!measures.valid || !Number.isFinite(a) || a < 0 || a > MAX_PLAUSIBLE_AREA || !(perimeter >= 0)) {
      out.set(s, e.triangles ? 'unverified' : 'failed');
      continue;
    }
    const d = m.deflection;
    if (a < d * d) continue;
    if (!e.triangles) { out.set(s, 'failed'); continue; }
    const slack = BOUNDARY_SLACK * d * perimeter;
    if (a - e.area > Math.max(MISSING_FRACTION * a, slack)) out.set(s, 'partly');
    else if (e.area - a > EXCESS_FRACTION * a) {
      const bulge = e.area - a > slack ? undefined : n === 1 ? m.excessSlack?.(s) : undefined;
      if (e.area - a > (bulge === undefined ? slack : BULGE_FACTOR * bulge)) out.set(s, 'excess');
    }
  }
  return out;
}

/**
 * The mesh without its triangles that have two corners at one position (exactly, -0 as 0): they cover nothing, and in a
 * welded mesh they would join pieces that only touch there. Removing one never opens the mesh, since its two other
 * edges are one edge both ways: by position, and by classes made by topology once its corners at one position are
 * made one class (splitAfterCollapse), which they may not be where a model edge is shorter than a float32 step. Slivers
 * with three distinct corners on a line stay: their long edge is a neighbour's too. Faces keep their entries (with
 * fewer triangles, perhaps none); vertices, normals and edges are shared with the original. Returns the same mesh if
 * nothing was dropped.
 */
export function dropDegenerate(mesh: Mesh): { mesh: Mesh; dropped: number } {
  const ix = wideIndices(mesh), p = floatPositions(mesh);
  const same = (a: number, b: number) => a === b || (
    p[3 * a] === p[3 * b] && p[3 * a + 1] === p[3 * b + 1] && p[3 * a + 2] === p[3 * b + 2]);
  const degenerate = (t: number) => same(ix[t]!, ix[t + 1]!) || same(ix[t + 1]!, ix[t + 2]!) || same(
    ix[t + 2]!, ix[t]!);
  let dropped = 0;
  for (let t = 0; t < ix.length; t += 3) if (degenerate(t)) dropped++;
  if (!dropped) return { mesh, dropped };
  const indices = new Uint32Array(ix.length - 3 * dropped);
  let at = 0;
  const keep = (start: number, end: number) => {
    const from = at;
    for (let t = start; t < end; t += 3) if (!degenerate(t)) { indices.set(ix.subarray(t, t + 3), at); at += 3; }
    return at - from;
  };
  // Faces partition the indices, in order or not; each keeps its place among them. (A range emptied here is judged
  // by its face's measures, where the part has them: faceFailures.)
  const faces = mesh.faces.map((f) => {
    const start = at;
    const count = keep(f.start, f.start + f.count);
    return { ...f, start, count };
  });
  if (!mesh.faces.length) keep(0, ix.length);
  if (mesh.splitOfBy !== 'topology') return { mesh: { ...mesh, indices, faces }, dropped };
  const gone = new Uint32Array(dropped);
  for (let t = 0, k = 0; t < ix.length; t += 3) if (degenerate(t)) gone[k++] = t;
  const c = splitAfterCollapse(mesh, p, ix, gone);
  return { mesh: withSplit({ ...mesh, indices, faces }, c), dropped };
}

/** Directions for the enclosure test's rays: unlikely to run along a CAD model's edges or faces. */
const RAYS = [[0.5773, 0.5774, 0.5775], [-0.6123, 0.3521, 0.7081], [0.2281, -0.8467, 0.4806]].map((d) => {
  const n = Math.hypot(d[0]!, d[1]!, d[2]!);
  return d.map((x) => x / n);
});

/**
 * The mesh with its inside-out closed shells turned over: each connected piece of the welded mesh that is closed and
 * oriented with negative volume, and that no other piece encloses, so can't be a void's boundary. Its triangles'
 * winding is reversed, and its normals too if they followed the winding. A piece counts as enclosed if a ray from one
 * of its vertices crosses a closed piece an odd number of times in any of three directions, or if an open piece's
 * bounding box contains its own; those are left as they are. Returns the same mesh if nothing was turned. `work`, where
 * given, counts the boxes and triangles the enclosure test looks at.
 */
export function orientShells(mesh: Mesh, work?: { visited: number }): { mesh: Mesh; turned: number } {
  if (!mesh.indices.length) return { mesh, turned: 0 };
  // (Read plain: a thin mesh turned comes back with plain arrays.)
  const fat = fatMesh(mesh), ix = fat.indices as Uint32Array;
  const { remap, positions: p } = weld(fat.positions!);
  const nv = p.length / 3;
  // Pieces: connected by the welded vertices of triangles that aren't degenerate.
  const parent = Int32Array.from({ length: nv }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]!]!;
    return x;
  };
  const welded = (t: number) => [remap[ix[t]!]!, remap[ix[t + 1]!]!, remap[ix[t + 2]!]!] as const;
  for (let t = 0; t < ix.length; t += 3) {
    const [a, b, c] = welded(t);
    if (a === b || b === c || c === a) continue;
    parent[find(a)] = find(b);
    parent[find(b)] = find(c);
  }
  interface Piece { triangles: number[]; volume: number; lo: number[]; hi: number[] }
  // (In the order of their first triangles; each root's piece, -1 for none: a mesh of loose triangles has as many
  // pieces as triangles.)
  const pieces: Piece[] = [], pieceOf = new Int32Array(nv).fill(-1);
  for (let t = 0; t < ix.length; t += 3) {
    const [a, b, c] = welded(t);
    if (a === b || b === c || c === a) continue;
    const root = find(a);
    if (pieceOf[root]! < 0) {
      pieceOf[root] = pieces.length;
      pieces.push({ triangles: [], volume: 0, lo: [Infinity, Infinity, Infinity],
        hi: [-Infinity, -Infinity, -Infinity] });
    }
    const piece = pieces[pieceOf[root]!]!;
    piece.triangles.push(a, b, c);
    piece.volume += triple(p, a, b, c);
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) {
      piece.lo[k] = Math.min(piece.lo[k]!, p[3 * v + k]!);
      piece.hi[k] = Math.max(piece.hi[k]!, p[3 * v + k]!);
    }
  }
  if (!pieces.some((piece) => piece.volume < 0)) return { mesh, turned: 0 };
  // (Per piece: 0 not yet judged, 1 closed, 2 not.)
  const closed = new Uint8Array(pieces.length);
  const isClosed = (k: number) => {
    if (!closed[k]) {
      const problems = manifoldProblems(p, Uint32Array.from(pieces[k]!.triangles));
      closed[k] = problems.every((x) => x.kind === 'insideOut') ? 1 : 2;
    }
    return closed[k] === 1;
  };
  const turn = new Uint8Array(pieces.length);
  let turned = 0;
  // The pieces that can enclose one, found in a tree of their boxes rather than among them all: those whose box a ray
  // meets (every triangle a ray crosses is in it, the boxes grown by far more than rounding; and a box containing the
  // piece's contains the ray's start).
  let span = 0;
  for (let k = 0; k < 3 * nv; k++) span = Math.max(span, Math.abs(p[k]!));
  const tree = new BoxTree(pieces, 1e-6 * (span + 1));
  const seen = new Int32Array(pieces.length).fill(-1);
  for (let k = 0; k < pieces.length; k++) {
    const piece = pieces[k]!;
    if (!(piece.volume < 0) || !isClosed(k)) continue;
    const v = piece.triangles[0]!;
    const origin = [p[3 * v]!, p[3 * v + 1]!, p[3 * v + 2]!];
    const near: number[] = [], take = (o: number) => { if (o !== k && seen[o] !== k) seen[o] = k, near.push(o); };
    for (const d of RAYS) tree.alongRay(origin, d, take);
    near.sort((a, b) => a - b);
    let enclosed = false;
    for (const other of near) {
      const q = pieces[other]!;
      if (work) work.visited += q.triangles.length / 3;
      if (isClosed(other)) enclosed = RAYS.some((d) => crossings(p, q.triangles, origin, d) % 2 === 1);
      else enclosed = [0, 1, 2].every((k) => q.lo[k]! <= piece.lo[k]! && q.hi[k]! >= piece.hi[k]!);
      if (enclosed) break;
    }
    if (!enclosed) turn[k] = 1, turned++;
  }
  if (work) work.visited += tree.visited;
  if (!turned) return { mesh, turned: 0 };

  const indices = Uint32Array.from(ix);
  const normals = fat.normals ? Float32Array.from(fat.normals) : undefined;
  // Per piece turned: whether its normals followed its winding (then they're turned too).
  const agree = new Float64Array(pieces.length);
  const n = fat.normals, q = fat.positions!;
  for (let t = 0; t < ix.length; t += 3) {
    const k = pieceOf[find(remap[ix[t]!]!)]!;
    if (!turn[k]) continue;
    indices[t + 1] = ix[t + 2]!;
    indices[t + 2] = ix[t + 1]!;
    if (!n) continue;
    const [a, b, c] = [ix[t]!, ix[t + 1]!, ix[t + 2]!];
    const u = [0, 1, 2].map((k) => q[3 * b + k]! - q[3 * a + k]!),
      w = [0, 1, 2].map((k) => q[3 * c + k]! - q[3 * a + k]!);
    const g = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
    let dot = 0;
    for (let k = 0; k < 3; k++) dot += g[k]! * (n[3 * a + k]! + n[3 * b + k]! + n[3 * c + k]!);
    agree[k] = agree[k]! + Math.sign(dot);
  }
  if (normals) {
    const flipped = new Uint8Array(q.length / 3);
    for (let t = 0; t < ix.length; t++) {
      const v = ix[t]!;
      const k = pieceOf[find(remap[v]!)]!;
      if (!turn[k] || !(agree[k]! > 0) || flipped[v]) continue;
      flipped[v] = 1;
      for (let k = 0; k < 3; k++) normals[3 * v + k] = -normals[3 * v + k]!;
    }
  }
  const out: Mesh = { ...fat, indices };
  if (normals) out.normals = normals;
  return { mesh: out, turned };
}

/**
 * A tree of items' boxes (each node's box its children's; a leaf one item's), grown by `pad`: the items whose boxes
 * a ray meets, without going through them all. `visited` counts the nodes looked at.
 */
class BoxTree {
  private readonly box: Float64Array;
  private readonly kids: Int32Array;
  private readonly size: number;
  visited = 0;

  constructor(items: readonly { lo: number[]; hi: number[] }[], pad: number) {
    const n = items.length;
    this.size = n;
    this.box = new Float64Array(6 * Math.max(1, 2 * n - 1));
    // (Per node: its children, or -1 and the item's number for a leaf.)
    this.kids = new Int32Array(2 * Math.max(1, 2 * n - 1));
    let nodes = 0;
    const build = (ids: number[]): number => {
      const node = nodes++;
      for (let c = 0; c < 3; c++) {
        let lo = Infinity, hi = -Infinity;
        for (const i of ids) lo = Math.min(lo, items[i]!.lo[c]!), hi = Math.max(hi, items[i]!.hi[c]!);
        this.box[6 * node + c] = lo - pad, this.box[6 * node + 3 + c] = hi + pad;
      }
      if (ids.length === 1) { this.kids[2 * node] = -1, this.kids[2 * node + 1] = ids[0]!; return node; }
      // (Split at the median of the boxes' centres along the axis they spread most.)
      const mid = (i: number, c: number) => items[i]!.lo[c]! + items[i]!.hi[c]!;
      let axis = 0, most = -1;
      for (let c = 0; c < 3; c++) {
        let lo = Infinity, hi = -Infinity;
        for (const i of ids) lo = Math.min(lo, mid(i, c)), hi = Math.max(hi, mid(i, c));
        if (hi - lo > most) most = hi - lo, axis = c;
      }
      const sorted = [...ids].sort((a, b) => mid(a, axis) - mid(b, axis) || a - b), half = sorted.length >> 1;
      const left = build(sorted.slice(0, half)), right = build(sorted.slice(half));
      this.kids[2 * node] = left, this.kids[2 * node + 1] = right;
      return node;
    };
    if (n) build(Array.from({ length: n }, (_, i) => i));
  }

  /** Calls `take` with each item whose box the line from `o` along `d` (no component zero) meets ahead of `o`. */
  alongRay(o: readonly number[], d: readonly number[], take: (item: number) => void): void {
    const visit = (node: number) => {
      this.visited++;
      let t0 = 0, t1 = Infinity;
      for (let c = 0; c < 3; c++) {
        const a = (this.box[6 * node + c]! - o[c]!) / d[c]!, b = (this.box[6 * node + 3 + c]! - o[c]!) / d[c]!;
        t0 = Math.max(t0, Math.min(a, b)), t1 = Math.min(t1, Math.max(a, b));
      }
      if (t0 > t1) return;
      if (this.kids[2 * node] === -1) take(this.kids[2 * node + 1]!);
      else visit(this.kids[2 * node]!), visit(this.kids[2 * node + 1]!);
    };
    if (this.size) visit(0);
  }
}

/** Six times the signed volume of the tetrahedron from the origin to a triangle. */
function triple(p: Float32Array, a: number, b: number, c: number): number {
  const ax = p[3 * a]!, ay = p[3 * a + 1]!, az = p[3 * a + 2]!;
  const bx = p[3 * b]!, by = p[3 * b + 1]!, bz = p[3 * b + 2]!;
  const cx = p[3 * c]!, cy = p[3 * c + 1]!, cz = p[3 * c + 2]!;
  return ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
}

/** How many of these triangles a ray crosses (Moeller-Trumbore), not counting hits behind its origin or at it. */
function crossings(p: Float32Array, triangles: number[], o: number[], d: number[]): number {
  let n = 0;
  for (let t = 0; t < triangles.length; t += 3) {
    const a = 3 * triangles[t]!, b = 3 * triangles[t + 1]!, c = 3 * triangles[t + 2]!;
    const e1 = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!];
    const e2 = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!];
    const h = [d[1]! * e2[2]! - d[2]! * e2[1]!, d[2]! * e2[0]! - d[0]! * e2[2]!, d[0]! * e2[1]! - d[1]! * e2[0]!];
    const det = e1[0]! * h[0]! + e1[1]! * h[1]! + e1[2]! * h[2]!;
    if (det === 0) continue;
    const s = [o[0]! - p[a]!, o[1]! - p[a + 1]!, o[2]! - p[a + 2]!];
    const u = (s[0]! * h[0]! + s[1]! * h[1]! + s[2]! * h[2]!) / det;
    if (u < 0 || u > 1) continue;
    const r = [s[1]! * e1[2]! - s[2]! * e1[1]!, s[2]! * e1[0]! - s[0]! * e1[2]!, s[0]! * e1[1]! - s[1]! * e1[0]!];
    const v = (d[0]! * r[0]! + d[1]! * r[1]! + d[2]! * r[2]!) / det;
    if (v < 0 || u + v > 1) continue;
    if ((e2[0]! * r[0]! + e2[1]! * r[1]! + e2[2]! * r[2]!) / det > 0) n++;
  }
  return n;
}

/**
 * Drops triangles with two corners at one position (dropDegenerate) from every part's file meshes (meshesFromFile),
 * as tessellateScene does from its own meshes: the importers' repair of the meshes files give (the package's
 * README.md), so every consumer of an imported scene gets it. Such a triangle draws nothing and holds no gap closed; a
 * codec's quantization makes them (GLBs with Draco or meshopt). Each part dropping any gets an info diagnostic in the
 * scene's. Returns the triangles dropped.
 */
export function dropSourceDegenerate(scene: Scene): number {
  // (A mesh held twice is repaired once, counted once.)
  const done = new Map<Mesh, Mesh>();
  let total = 0;
  for (const part of scene.parts) {
    let n = 0;
    const files = part.meshesFromFile ?? [];
    for (let k = 0; k < files.length; k++) {
      let mesh = done.get(files[k]!);
      if (!mesh) {
        const d = dropDegenerate(files[k]!);
        done.set(files[k]!, (mesh = d.mesh));
        n += d.dropped;
      }
      files[k] = mesh;
    }
    if (!n) continue;
    total += n;
    const source = part.sources[0];
    scene.diagnostics.push({ ...coded('info', 'mesh.degenerate', { count: n }), ...(source ? { source } : {}) });
  }
  return total;
}
