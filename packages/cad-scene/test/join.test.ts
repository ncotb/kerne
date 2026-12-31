import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrepBuilder, type BrepData, decode } from '@ncotb/cad-brep';
import { box, cornerCubes, cube } from '../../cad-brep/test/models.ts';
import { quads, withMesh, withPoint, withPolygon } from './meshes.ts';
import { TARGETS, coded, earsOf, FallbackTessellator, hasCode, JOIN_CORNER, JOIN_SNAP, joinEdges, openEdges,
  openEdgesError,
  openEdgesMessage, type Scene, tessellateScene, type TessellationRequest, type TessellationResult, type Tessellator,
  tidyJob, type TidyRequest } from '../src/index.ts';
import { checkSplitOf, splitByPosition, topologyProblems } from '../src/split.ts';
import { fansOf, mergedIndices, NO_MESH_JUDGE, setMeshJudge } from '../src/index.ts';
import './geom-module.ts';

// (No mesh judge on this thread: the faces a judge would take stay CHECK.unmeasured.)
setMeshJudge(NO_MESH_JUDGE);

const d = cube().finish();
const D = 0.1;
/** The note for model edges `edges` joined. */
const joinedNote = (edges: number[]) => coded('info', 'mesh.joined', { edges });

/** The edge ids of a face (by id), as its loop uses them. */
function edgesOf(m: BrepData, face: number): number[] {
  const loop = decode.face(m, [...m.face.id].indexOf(face)).loops[0]!;
  return loop.kind === 'edge' ? loop.coedges.map((c) => decode.edge(m, c.edge).id!) : [];
}

/** Each face's triangles' area, and each triangle's normal against its face's first (all positive: none turned). */
function areas(r: TessellationResult) {
  const p = (i: number) => [0, 1, 2].map((k) => r.positions[3 * i + k]!);
  const out = new Map<number, number>();
  let turned = 0;
  for (const f of r.faces) {
    let first: number[] | undefined, a = 0;
    for (let t = f.start; t < f.start + f.count; t += 3) {
      const [x, y, z] = [0, 1, 2].map((j) => p(r.indices[t + j]!));
      const u = y!.map((v, i) => v - x![i]!), w = z!.map((v, i) => v - x![i]!);
      const n = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
      a += Math.hypot(...n) / 2;
      first ??= n;
      if (n[0]! * first[0]! + n[1]! * first[1]! + n[2]! * first[2]! <= 0) turned++;
    }
    out.set(f.entityId!, (out.get(f.entityId!) ?? 0) + a);
  }
  return { out, turned };
}

/** The points of edge `id`'s polylines, in order. */
const polyline = (r: TessellationResult, id: number) => r.edges!.filter((e) => e.entityId === id)
  .flatMap((e) => Array.from(r.edgePositions!.subarray(3 * e.start, 3 * (e.start + e.count))));

test('join: a T-junction (one face with a point of its own along a side) split in its neighbour, the polyline too',
  () => {
  const [side] = edgesOf(d, 21);
  const r = withPoint(quads(d), 21, 0);
  assert.deepEqual(openEdges(d, r).open, [side]);
  const j = joinEdges(d, r, D);
  assert.deepEqual([j.joined, j.open, [...j.skipped]], [[side], [], []]);
  assert.deepEqual(openEdges(d, j.result).open, []);
  // The neighbour's triangle on the side made two (its 2 now 3); every face's area kept, none turned over.
  const neighbour = [...d.face.id].find((f) => f !== 21 && edgesOf(d, f).includes(side!))!;
  assert.equal(j.result.faces.find((f) => f.entityId === neighbour)!.count, 9);
  const before = areas(r), after = areas(j.result);
  assert.equal(after.turned, 0);
  for (const [f, a] of before.out) assert.ok(Math.abs(after.out.get(f)! - a) < 1e-6, `face ${f}`);
  // The polyline the side's three points; the new point a copy of face 21's (the same numbers).
  const pl = polyline(j.result, side!);
  assert.equal(pl.length, 9);
  assert.deepEqual(pl.slice(3, 6), Array.from(r.positions.subarray(r.positions.length - 3)));
  // Deterministic: the same input, the same output.
  assert.deepEqual(joinEdges(d, r, D).result, j.result);
  // Classes: the new point one with face 21's (made again by position), the cube closed over them.
  const s = j.result.splitOf!, last = j.result.positions.length / 3 - 1;
  assert.equal(s[last], s[r.positions.length / 3 - 1]);
  assert.deepEqual([checkSplitOf(j.result), topologyProblems(j.result)], [[], { by: 'position', problems: [] }]);
  // By topology: kept so, the new point made one with face 21's along the side; the cube closed over them.
  const jt = joinEdges(d, { ...r, ...splitByPosition(r.positions, r.indices), splitOfBy: 'topology' }, D).result;
  assert.equal(jt.splitOf![last], jt.splitOf![r.positions.length / 3 - 1]);
  assert.deepEqual([checkSplitOf(jt), topologyProblems(jt)], [[], { by: 'topology', problems: [] }]);
});

test('join: by topology, the points already at a joined edge\'s points made one with the other side\'s there, '
  + 'moved or not; points elsewhere left apart', () => {
  // Face 21 with a point of its own along one side (only that side open), its vertices in classes of their own (as a
  // fallback's face composed into a primary's mesh): its corners coincide with its neighbours' but aren't one. Each
  // side tried: the vertex numbered 0 (face 21's corner 0) on the joined side, then off it.
  for (const corner of [0, 2]) {
    const side = edgesOf(d, 21)[corner]!;
    const q = quads(d), r = withPoint(q, 21, corner);
    const f21 = q.faces.find((f) => f.entityId === 21)!, base = q.indices[f21.start]!;
    const own = new Set([base, base + 1, base + 2, base + 3, r.positions.length / 3 - 1]);
    const n = r.positions.length / 3, pos = (v: number) => Array.from(r.positions.subarray(3 * v, 3 * v + 3)).join();
    const splitOf = new Uint32Array(n);
    for (let v = 0; v < n; v++) {
      splitOf[v] = v;
      if (own.has(v)) continue;
      for (let w = 0; w < v; w++) if (!own.has(w) && pos(w) === pos(v)) { splitOf[v] = w; break; }
    }
    const rt: TessellationResult = { ...r, splitOf, splitOfBy: 'topology' };
    assert.deepEqual(checkSplitOf(rt), []);
    const j = joinEdges(d, rt, D);
    assert.deepEqual([j.joined, j.open], [[side], []]);
    const s = j.result.splitOf!;
    // The classes of the vertices at a vertex's position.
    const at = (v: number) => {
      const out = new Set<number>();
      for (let w = 0; w < j.result.positions.length / 3; w++) {
        if (Array.from(j.result.positions.subarray(3 * w, 3 * w + 3)).join() === pos(v)) out.add(s[w]!);
      }
      return out;
    };
    // The side's ends (face 21's corners `corner` and the next, never moved: already on the polyline) one class each
    // with every face's there; the point along the side one with the neighbour's copies of it.
    const c = (k: number) => base + (corner + k) % 4;
    assert.deepEqual([at(c(0)).size, at(c(1)).size, at(n - 1).size], [1, 1, 1], `side ${corner}`);
    // Face 21's other corners, on edges not joined, still apart from their neighbours'.
    assert.deepEqual([at(c(2)).size, at(c(3)).size], [2, 2], `side ${corner}`);
    assert.deepEqual(checkSplitOf(j.result), []);
  }
});

test('join: a face split along two of its edges in one call (its triangles found again after the first split)',
  () => {
  // Every face n and two of its sides, each other face along them with a point of its own on it: n split twice (in
  // either of its triangles first).
  const sideOf = (f: number, e: number) => edgesOf(d, f).indexOf(e);
  let cases = 0;
  for (const n of d.face.id) for (const [x, y] of [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]] as const) {
    const ex = edgesOf(d, n)[x]!, ey = edgesOf(d, n)[y]!;
    const fx = [...d.face.id].find((f) => f !== n && edgesOf(d, f).includes(ex))!;
    const fy = [...d.face.id].find((f) => f !== n && edgesOf(d, f).includes(ey))!;
    const r = withPoint(withPoint(quads(d), fx, sideOf(fx, ex)), fy, sideOf(fy, ey));
    const both = [ex, ey].sort((a, b) => a - b);
    assert.deepEqual(openEdges(d, r).open, both);
    const j = joinEdges(d, r, D);
    assert.deepEqual([j.joined.sort((a, b) => a - b), j.open], [both, []], `face ${n}, sides ${x} ${y}`);
    // n's two triangles four; every face's area kept, none turned over.
    assert.equal(j.result.faces.find((f) => f.entityId === n)!.count, 12);
    const before = areas(r), after = areas(j.result);
    assert.equal(after.turned, 0);
    for (const [f, a] of before.out) assert.ok(Math.abs(after.out.get(f)! - a) < 1e-6, `face ${f}`);
    cases++;
  }
  assert.equal(cases, 36);
});

test('join: a point off the side within the deflection is a point of both; beyond it the edge stays open', () => {
  const [side] = edgesOf(d, 21);
  // Face 21's own point 0.05 off its side, in its plane (inward): within the deflection.
  const base = quads(d), f21 = base.faces.find((f) => f.entityId === 21)!;
  const c = (k: number) => Array.from(base.positions.subarray(3 * base.indices[f21.start + k]!,
    3 * base.indices[f21.start + k]! + 3));
  const [c0, c1, c2] = [0, 1, 2].map(c);
  // (Inward: from the side towards the face's opposite corner, perpendicular to the side.)
  const dir = c2!.map((x, i) => x - c1![i]!);
  const near = withPoint(base, 21, 0, 0.5, dir.map((x) => 0.05 * x) as [number, number, number]);
  assert.ok(c0);
  const j = joinEdges(d, near, D);
  assert.deepEqual([j.joined, j.open], [[side], []]);
  // 0.2 off (beyond it): the face's boundary leaves the edge, not joined.
  const far = withPoint(base, 21, 0, 0.5, dir.map((x) => 0.2 * x) as [number, number, number]);
  const k = joinEdges(d, far, D);
  assert.deepEqual([k.joined, k.open, k.skipped.get(side!)], [[], [side], 'boundaryLeaves']);
  assert.equal(k.result, far);
});

test('join: a corner within the snap distance or JOIN_CORNER moved onto the edge\'s end everywhere; beyond, not joined',
  () => {
  const ids = edgesOf(d, 21);
  const at = [ids[0]!, ids[3]!].sort((a, b) => a - b);
  // Face 21's copy of its first corner moved by 0.9 x the snap distance: the two edges at it open, then both joined,
  // and the third face at the corner still meets both (the point the same everywhere).
  const small = quads(d, { face: 21, corner: 0, by: [0, 0, 0.9 * JOIN_SNAP * D] });
  assert.deepEqual(openEdges(d, small).open.sort((a, b) => a - b), at);
  const j = joinEdges(d, small, D);
  assert.deepEqual([j.joined.sort((a, b) => a - b), j.open], [at, []]);
  assert.deepEqual(openEdges(d, j.result).open, []);
  // By topology (the corner apart from its copies as given): the moved point made one with those it was moved to.
  const jt = joinEdges(d, { ...small, ...splitByPosition(small.positions, small.indices), splitOfBy: 'topology' },
    D).result;
  assert.deepEqual([checkSplitOf(jt), topologyProblems(jt)], [[], { by: 'topology', problems: [] }]);
  // Beyond it, within JOIN_CORNER of the deflection: the corner moved onto the edge's end (everywhere), joined.
  const near = quads(d, { face: 21, corner: 0, by: [0, 0, 0.9 * JOIN_CORNER * D] });
  const j2 = joinEdges(d, near, D);
  assert.deepEqual([j2.joined.sort((a, b) => a - b), j2.open], [at, []]);
  // Beyond that (within the deflection): the corners apart, not joined.
  const big = quads(d, { face: 21, corner: 0, by: [0, 0, 1.1 * JOIN_CORNER * D] });
  const k = joinEdges(d, big, D);
  assert.deepEqual(k.joined, []);
  assert.equal(k.skipped.get(ids[0]!), 'cornersApart');
  // Beyond the deflection: the corner off the edge's end.
  const off = joinEdges(d, quads(d, { face: 21, corner: 0, by: [0, 0, 2 * D] }), D);
  assert.equal(off.skipped.get(ids[0]!), 'cornerOffEnd');
  // (The face whose corner it is named for each edge it leaves open.)
  assert.equal(off.culprits.get(ids[0]!), 21);
});

test('join: a point one edge\'s join moved, moved again by the next\'s, with every other point there', () => {
  // Face 21's first corner off the model's by under JOIN_CORNER, and one of the two edges at it drawn to there: the
  // other's join moves the face's corner onto the model's, then this one's every point there onto its own end.
  const ids = edgesOf(d, 21), by = 0.9 * JOIN_CORNER * D;
  for (const ex of [0, 3]) {
    const r = quads(d, { face: 21, corner: 0, by: [0, 0, by] });
    const e = r.edges!.find((x) => x.entityId === ids[ex])!;
    for (let k = e.start; k < e.start + e.count; k++) {
      const p = r.edgePositions!.subarray(3 * k, 3 * k + 3);
      if (p[0] === 0 && p[1] === 0 && p[2] === 0) p[2] = by;
    }
    assert.deepEqual(openEdges(d, r).open, [ids[0]!, ids[3]!].sort((a, b) => a - b));
    const j = joinEdges(d, r, D);
    assert.deepEqual(j.open, []);
    // (Every point near the corner at one position: the end of the edge joined last.)
    const at = new Set<string>();
    for (let i = 0; i < j.result.positions.length / 3; i++) {
      const p = Array.from(j.result.positions.subarray(3 * i, 3 * i + 3));
      if (Math.hypot(...p) < 2 * D) at.add(p.join());
    }
    assert.deepEqual([...at], [ex === 3 ? `0,0,${Math.fround(by)}` : '0,0,0'], `edge ${ids[ex]}`);
    assert.deepEqual(openEdges(d, j.result).open, []);
  }
});

test('join: an edge with as many points as analysis density gives (past the stack\'s limit on spread arguments) '
  + 'rebuilt whole', () => {
  const [side] = edgesOf(d, 21);
  const r = withPoint(quads(d), 21, 0);
  // Another edge of face 21's polyline replaced by N points along it, in a polyline of its own.
  const other = edgesOf(d, 21)[2]!, e = r.edges!.findIndex((x) => x.entityId === other);
  const p = r.edgePositions!, s = 3 * r.edges![e]!.start, N = 300_000;
  const a = Array.from(p.subarray(s, s + 3)), b = Array.from(p.subarray(s + 3, s + 6));
  const dense = new Float32Array(3 * N);
  for (let i = 0; i < N; i++) for (let k = 0; k < 3; k++) dense[3 * i + k] = a[k]! + (b[k]! - a[k]!) * i / (N - 1);
  const ep = new Float32Array(p.length + dense.length);
  ep.set(p), ep.set(dense, p.length);
  const edges = r.edges!.map((x, k) => k === e ? { ...x, start: p.length / 3, count: N } : x);
  const j = joinEdges(d, { ...r, edges, edgePositions: ep }, D);
  assert.deepEqual([j.joined, j.open], [[side], []]);
  assert.deepEqual(polyline(j.result, other), Array.from(dense));
  assert.equal(polyline(j.result, side!).length, 9);
});

test('join: an edge\'s polyline in pieces (either way round) made one; nothing open, the result itself', () => {
  const [side] = edgesOf(d, 21);
  const r = withPoint(quads(d), 21, 0);
  // The side's polyline as two pieces meeting at its middle, the second reversed.
  const e = r.edges!.findIndex((x) => x.entityId === side);
  const p = r.edgePositions!, s = 3 * r.edges![e]!.start;
  const a = Array.from(p.subarray(s, s + 3)), b = Array.from(p.subarray(s + 3, s + 6));
  const m = a.map((x, i) => (x + b[i]!) / 2);
  const ep = Float32Array.from([...p, ...a, ...m, ...b, ...m]);
  const n = p.length / 3;
  const edges = [...r.edges!.filter((_, k) => k !== e), { ...r.edges![e]!, start: n, count: 2 },
    { ...r.edges![e]!, start: n + 2, count: 2 }];
  // (With the T-junction's point exactly the pieces' middle, the side is shared: the neighbour lacks it.)
  const pieces = { ...r, edges, edgePositions: ep };
  assert.deepEqual(openEdges(d, pieces).open, [side]);
  const j = joinEdges(d, pieces, D);
  assert.deepEqual([j.joined, j.open], [[side], []]);
  assert.equal(j.result.edges!.filter((x) => x.entityId === side).length, 1);
  assert.equal(polyline(j.result, side!).length, 9);
  // A result with nothing open, or without polylines, comes back as it is.
  const plain = quads(d);
  assert.equal(joinEdges(d, plain, D).result, plain);
  const bare = { ...r, edges: undefined, edgePositions: undefined };
  assert.deepEqual(joinEdges(d, bare, D),
    { result: bare, joined: [], open: [], skipped: new Map(), flips: new Map(), culprits: new Map(), visited: 0 });
});

test('join: normals for the new points; a face in two ranges made one; faces without an id kept as they are', () => {
  const [side] = edgesOf(d, 21);
  const r = withPoint(quads(d), 21, 0);
  const neighbour = [...d.face.id].find((f) => f !== 21 && edgesOf(d, f).includes(side!))!;
  // Normals: each vertex's index as its x, to see which the new point's copied.
  const normals = new Float32Array(r.positions.length);
  for (let i = 0; i < normals.length / 3; i++) normals[3 * i] = i;
  // The neighbour's two triangles as two ranges, an id-less copy of face 26 after them.
  const nb = r.faces.find((f) => f.entityId === neighbour)!;
  const f26 = r.faces.find((f) => f.entityId === 26)!;
  const faces = [...r.faces.filter((f) => f !== nb), { ...nb, count: 3 }, { ...nb, start: nb.start + 3, count: 3 }];
  const indices = Uint32Array.from([...r.indices, ...r.indices.subarray(f26.start, f26.start + f26.count)]);
  faces.push({ entityId: null, start: r.indices.length, count: f26.count });
  const j = joinEdges(d, { ...r, normals, faces, indices }, D);
  assert.deepEqual(j.joined, [side]);
  const out = j.result;
  assert.equal(out.normals!.length, out.positions.length);
  const added = out.positions.length / 3 - 1;
  // (The new point's normal is one of the split triangle's corners': the neighbour's vertices.)
  assert.ok([...out.indices].includes(added));
  const corners = new Set(r.indices.subarray(nb.start, nb.start + nb.count));
  assert.ok(corners.has(out.normals![3 * added]!), String(out.normals![3 * added]));
  assert.equal(out.faces.filter((f) => f.entityId === neighbour).length, 1);
  assert.equal(out.faces.find((f) => f.entityId === neighbour)!.count, 9);
  const bareFace = out.faces.find((f) => f.entityId === null)!;
  assert.deepEqual(Array.from(out.indices.subarray(bareFace.start, bareFace.start + bareFace.count)),
    Array.from(r.indices.subarray(f26.start, f26.start + f26.count)));
  // The faces partition the indices.
  assert.equal(out.faces.reduce((n, f) => n + f.count, 0), out.indices.length);
});

/**
 * The cube's result with face 21 bulging out past its first side: a point of its own 0.3 (of the cube's size) out
 * from the side's middle, and inside the bulge a vertex 0.1 out, every triangle of the face a corner of it; the
 * neighbour along the side lacks the point (open). Moving the point onto the side carries it past that vertex,
 * turning a triangle of face 21 over. With `toward`, the point is also that far into the neighbour's side of the
 * edge, and the neighbour a fan around a vertex 0.1 in from the side's middle, so inserting the point there turns
 * one of its triangles over too. With `corner`, face 21's corner at the side's start is that far past it along the
 * side (of the cube's size).
 */
function bulge(toward = 0, corner = 0) {
  const [side] = edgesOf(d, 21);
  const base = quads(d), f21 = base.faces.find((f) => f.entityId === 21)!;
  const vtx = (i: number) => Array.from(base.positions.subarray(3 * i, 3 * i + 3));
  const c = (k: number) => vtx(base.indices[f21.start + k]!);
  const [c0, c1, c2, , c3] = [0, 1, 2, 0, 5].map(c);
  const out = c1!.map((x, i) => x - c2![i]!);
  const mid = c0!.map((x, i) => (x + c1![i]!) / 2);
  // Into the neighbour: from the side to its corner off it, square to the side.
  const nbr = [...d.face.id].find((f) => f !== 21 && edgesOf(d, f).includes(side!))!;
  const fn = base.faces.find((f) => f.entityId === nbr)!;
  const ring = [0, 1, 2, 5].map((k) => base.indices[fn.start + k]!);
  const u = c1!.map((x, i) => x - c0![i]!), uu = u.reduce((s, x) => s + x * x, 0);
  const off = vtx(ring.find((i) => vtx(i).some((x, j) => Math.abs(x - c0![j]!) > 1e-9)
    && vtx(i).some((x, j) => Math.abs(x - c1![j]!) > 1e-9))!).map((x, i) => x - c0![i]!);
  const along = off.reduce((s, x, i) => s + x * u[i]!, 0) / uu;
  const into = off.map((x, i) => x - along * u[i]!);
  const m = mid.map((x, i) => x + 0.3 * out[i]! + toward * into[i]!), q = mid.map((x, i) => x + 0.1 * out[i]!);
  const qn = mid.map((x, i) => x + 0.1 * into[i]!);
  const n = base.positions.length / 3;
  const c0s = c0!.map((x, i) => x - corner * u[i]!);
  const positions = Float32Array.from([...base.positions, ...c0s, ...m, ...c1!, ...c2!, ...c3!, ...q, ...qn]);
  const [C0, M, C1, C2, C3, Q, QN] = [n, n + 1, n + 2, n + 3, n + 4, n + 5, n + 6];
  const fan = [C0, M, Q, M, C1, Q, C1, C2, Q, C2, C3, Q, C3, C0, Q];
  const nfan = ring.flatMap((i, k) => [i, ring[(k + 1) % 4]!, QN]);
  const indices: number[] = [];
  const faces = base.faces.map((f) => {
    const start = indices.length;
    if (f.entityId === 21) indices.push(...fan);
    else if (f.entityId === nbr && toward) indices.push(...nfan);
    else indices.push(...base.indices.subarray(f.start, f.start + f.count));
    return { ...f, start, count: indices.length - start };
  });
  return { side: side!, nbr, m, r: { ...base, positions, indices: Uint32Array.from(indices), faces } };
}

test('join: where moving a point onto the edge would turn a triangle over, the point is kept and the neighbour split '
  + 'at it', () => {
  const { side, nbr, m, r } = bulge();
  assert.deepEqual(openEdges(d, r).open, [side]);
  const j = joinEdges(d, r, 0.5);
  assert.deepEqual([j.joined, j.open], [[side], []]);
  // The point where it was, on the joined polyline and a corner of the neighbour's.
  const pl = polyline(j.result, side);
  assert.equal(pl.length, 9);
  assert.deepEqual(pl.slice(3, 6), Array.from(Float32Array.from(m)));
  const nf = j.result.faces.find((f) => f.entityId === nbr)!;
  const has = [...j.result.indices.subarray(nf.start, nf.start + nf.count)].some((i) => [0, 1, 2]
    .every((k) => j.result.positions[3 * i + k] === Math.fround(m[k]!)));
  assert.ok(has);
  assert.equal(areas(j.result).turned, 0);
  // So with its corner off the edge's end within JOIN_CORNER of the deflection, the corner moved onto it (its other
  // edge there open too, and joined).
  const k = bulge(0, 0.2);
  assert.ok(0.2 < JOIN_CORNER * 0.5);
  const jk = joinEdges(d, k.r, 0.5);
  assert.ok(jk.joined.includes(k.side));
  assert.deepEqual([jk.open, jk.skipped], [[], new Map()]);
  // (Every move checked, the corner's and the point's: still none turned.)
  assert.equal(areas(jk.result).turned, 0);
});

test('join: every moved point\'s triangles checked for turning over, not only the first\'s', () => {
  // Face 21 (u along its first side, v inward): its corner 0.1 off the edge's end (moved onto it, first), a point N
  // on the side, and M 0.3 outside it with Q inside the bulge, so moving M onto the side would turn N M Q and M C1 Q
  // over, neither of them at the corner.
  const [side] = edgesOf(d, 21);
  const base = quads(d), f21 = base.faces.find((f) => f.entityId === 21)!;
  const c = (k: number) => Array.from(base.positions.subarray(3 * base.indices[f21.start + k]!,
    3 * base.indices[f21.start + k]! + 3));
  const [c0, c1, , c3] = [0, 1, 2, 5].map(c);
  const u = c1!.map((x, i) => x - c0![i]!), v = c3!.map((x, i) => x - c0![i]!);
  const uv = (a: number, b: number) => c0!.map((x, i) => x + a * u[i]! + b * v[i]!);
  const pts = [uv(-0.1, 0), uv(0.3, 0), uv(0.6, -0.3), uv(1, 0), uv(1, 1), uv(0, 1), uv(0.6, -0.1)];
  const n = base.positions.length / 3, [C0, N, M, C1, C2, C3, Q] = pts.map((_, k) => n + k);
  const tris = [C0, N, C3, N, M, Q, M, C1, Q, N, Q, C3, Q, C1, C2, Q, C2, C3].map((i) => i!);
  const indices: number[] = [];
  const faces = base.faces.map((f) => {
    const start = indices.length;
    if (f.entityId === 21) indices.push(...tris);
    else indices.push(...base.indices.subarray(f.start, f.start + f.count));
    return { ...f, start, count: indices.length - start };
  });
  const r = { ...base, positions: Float32Array.from([...base.positions, ...pts.flat()]), indices: Uint32Array.from(
    indices), faces };
  assert.equal(areas(r).turned, 0);
  const j = joinEdges(d, r, 0.5);
  assert.ok(j.joined.includes(side!));
  // M kept where it is (the neighbour split at it), none turned.
  assert.deepEqual(polyline(j.result, side!).slice(6, 9), Array.from(Float32Array.from(pts[2]!)));
  assert.equal(areas(j.result).turned, 0);
});

test('join: where moving the point would turn a triangle over and inserting it would too, the edge is left', () => {
  const { side, r } = bulge(0.3);
  assert.deepEqual(openEdges(d, r).open, [side]);
  const j = joinEdges(d, r, 0.5);
  assert.equal(j.skipped.get(side), 'splitFlips');
  assert.deepEqual(j.flips.get(side), { moved: 'moveTurns', kept: 'fanTurns' });
  assert.ok(!j.joined.includes(side));
});

// (Face 21 is the cube's z = 0 face, (0, 0) to (1, 1), its triangles facing -z; edge 9 its side at x = 0, which it
// shares with the x = 0 face. At deflection D the snap distance is JOIN_SNAP x D = 0.001: points closer to the edge's
// polyline than that aren't moved onto it.)
const [A, B, C, DD] = [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]];
/** The x = 0 face meshed as a fan from `n`, a point of its own along edge 9 (its corners the cube's). */
function nbrAt(r: TessellationResult, n: number[]): TessellationResult {
  const nbr = [...d.face.id].find((f) => f !== 21 && edgesOf(d, f).includes(9))!;
  return withMesh(r, nbr, [n, [0, 1, 0], [0, 1, 1], [0, 0, 1], [0, 0, 0]], [0, 2, 1, 0, 3, 2, 0, 4, 3]);
}

test('join: splitFlips\' why, fanTurns: a sliver along the edge, the neighbour\'s point beyond its third corner',
  () => {
  // Face 21's side along edge 9 one triangle with its third corner c 0.0005 inside; the neighbour's point p 0.0008
  // inside (within the snap distance, so kept where it is either way), between A and c along the edge: the fan's
  // [A, p, c] faces +z.
  const c = [0.0005, 0.5, 0];
  const r = nbrAt(withMesh(quads(d), 21, [A, B, C, DD, c], [0, 1, 4, 4, 1, 2, 4, 2, 3, 4, 3, 0]), [0.0008, 0.3, 0]);
  assert.deepEqual(openEdges(d, r).open, [9]);
  const j = joinEdges(d, r, D);
  assert.equal(j.skipped.get(9), 'splitFlips');
  assert.deepEqual(j.flips.get(9), { moved: 'fanTurns', kept: 'fanTurns' });
});

test('join: one triangle with two sides along the edge, each split: cut as one polygon (its corners and the points '
  + 'on its sides) into ears facing as it did', () => {
  // Face 21's side along edge 9 A, M, B, M 0.0005 outside (kept), all three one triangle; the neighbour's points q1
  // and q2 0.0004 outside at y = 0.25 and 0.75, so each of the triangle's two sides along the edge is split (each fan
  // facing -z as the triangle does).
  const M = [-0.0005, 0.5, 0];
  const nbr = [...d.face.id].find((f) => f !== 21 && edgesOf(d, f).includes(9))!;
  // (Edge 9's polyline through M, so its open sides are seen: openEdges judges mesh edges between its points.)
  let r = withMesh(quads(d), 21, [A, M, B, C, DD], [0, 1, 2, 0, 2, 3, 0, 3, 4], new Map([[9, [A, M, B]]]));
  r = withMesh(r, nbr, [[-0.0004, 0.25, 0], [-0.0004, 0.75, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1], [0, 0, 0]],
    [0, 1, 3, 1, 2, 3, 0, 3, 4, 0, 4, 5]);
  assert.deepEqual(openEdges(d, r).open, [9]);
  const j = joinEdges(d, r, D);
  assert.deepEqual([j.joined, j.open, j.skipped.get(9)], [[9], [], undefined]);
  // Face 21's triangle [A, M, B] now five points, A q1 M q2 B, in three triangles, none turned; its area grown by
  // the slivers A q1 M and M q2 B (q1 and q2 outside its sides), each |(-0.0004)(0.5) - (-0.0005)(0.25)| / 2.
  const f = j.result.faces.find((x) => x.entityId === 21)!;
  assert.equal(f.count / 3, 3 + 2);
  const before = areas(r), after = areas(j.result);
  assert.equal(after.turned, 0);
  assert.ok(Math.abs(after.out.get(21)! - before.out.get(21)! - 2 * 3.75e-5) < 1e-9);
});

test('join: splitFlips\' why, moveTurns: a point moved onto the neighbour\'s turns its thin triangles over', () => {
  // Face 21 a fan from c (0.0002 outside at y = 0.75) with M on its side along edge 9, 0.0005 outside and 0.0005 past
  // the neighbour's point N at y = 0.5: M and N one point, N's (the first along the edge), and moving M there turns
  // [M, B, c] and [A, M, c] to face +z; no segment is split.
  const M = [-0.0005, 0.5005, 0], c = [-0.0002, 0.75, 0];
  // (Edge 9's polyline through N.)
  const r = nbrAt(withMesh(quads(d), 21, [A, M, B, C, DD, c], [0, 1, 5, 1, 2, 5, 2, 3, 5, 3, 4, 5, 4, 0, 5],
    new Map([[9, [A, [0, 0.5, 0], B]]])), [0, 0.5, 0]);
  assert.deepEqual(openEdges(d, r).open, [9]);
  const j = joinEdges(d, r, D);
  assert.equal(j.skipped.get(9), 'splitFlips');
  assert.deepEqual(j.flips.get(9), { moved: 'moveTurns', kept: 'moveTurns' });
});


/** A one-part scene of the cube. */
const scene = (): Scene => ({ unit: 'millimetre', components: [], roots: [], materials: [], layers: [], overrides: [],
  properties: {}, diagnostics: [], parts: [{ name: 'p', sources: [{ format: 'step', id: 7 }], properties: {},
    origin: [0, 0, 0], brep: { model: d } }] });

/** A backend answering with `r` and the open-edge error its open edges make (as every backend gives it). */
function backend(r: TessellationResult) {
  const asked: TessellationRequest[] = [];
  const t: Tessellator & { asked: TessellationRequest[] } = { asked,
    info: { name: 'fake', version: '1', license: 'x', formats: ['cad-brep'], supportsFaceIds: true,
      supportsEdges: true, supportsCurves: false },
    init: async () => {},
    tessellate: async (req) => {
      asked.push(req);
      const n = openEdges(d, r).open.length;
      return { ...r, diagnostics: n ? [openEdgesError(n)] : [] };
    },
    dispose: () => {} };
  return t;
}

test('tessellateScene with a tidier: each part joined, filled and oriented by it, as here; one that fails or times out '
  + 'fails the part, an error naming its tidying, nothing tidied here instead', async () => {
  const tj = withPoint(quads(d), 21, 0);
  const s0 = scene(), here = await tessellateScene(s0, backend(tj), { target: 'rendering', linearDeflection: D });
  assert.ok(here.diagnostics.some((x) => hasCode(x, 'mesh.joined') && x.data.edges.length === 1));
  const asked: TidyRequest[] = [];
  const tidier = async (q: TidyRequest) => { asked.push(q); return structuredClone(tidyJob(structuredClone(q))); };
  const s1 = scene(), there = await tessellateScene(s1, backend(tj), { target: 'rendering', linearDeflection: D,
    tidier });
  assert.deepEqual(there.diagnostics, here.diagnostics);
  assert.deepEqual(s1.parts[0]!.meshForRendering, s0.parts[0]!.meshForRendering);
  assert.deepEqual(asked.map((q) => [q.options.join, q.options.fill, q.options.orient, q.options.zip, q.compose]),
    [[true, true, true, false, undefined]]);
  assert.ok(asked[0]!.model.buffer === d.buffer && asked[0]!.options.deflection === D);
  // (Off, each step off in the tidier's request; all off, no tidier asked.)
  asked.length = 0;
  await tessellateScene(scene(), backend(tj), { target: 'rendering', linearDeflection: D, tidier, join: false });
  await tessellateScene(scene(), backend(tj), { target: 'rendering', linearDeflection: D, tidier, join: false,
    fill: false,
    orient: false });
  assert.deepEqual(asked.map((q) => [q.options.join, q.options.fill, q.options.orient]), [[false, true, true]]);
  // One that times out in its worker: the part fails (no mesh, and failed as a backend's failure is), the error
  // naming the tidying; nothing joins it here instead.
  const timedOut = 'tidying (join, fill, orient) timed out after 200 ms of CPU time';
  const s2 = scene();
  const failed = await tessellateScene(s2, backend(tj), { target: 'rendering', linearDeflection: D,
    tidier: async () => { throw new Error(timedOut); } });
  assert.deepEqual(failed.diagnostics, [{ ...coded('error', 'tessellation.failed', { error: timedOut }),
    source: { format: 'step', id: 7 } }]);
  assert.equal(s2.parts[0]!.meshForRendering, undefined);
  assert.equal(failed.meshes.size, 0);
  // (As a backend that times out leaves it.)
  const s3 = scene(), timing = backend(tj);
  const lost = await tessellateScene(s3, { ...timing, info: timing.info, tessellate: async () => {
    throw new Error(timedOut); } }, { target: 'rendering', linearDeflection: D });
  assert.deepEqual({ ...s3, parts: s3.parts.map((x) => ({ ...x, work: undefined })), diagnostics: lost.diagnostics },
    { ...s2, parts: s2.parts.map((x) => ({ ...x, work: undefined })), diagnostics: failed.diagnostics });
});

test('tessellateScene joins each part (edges asked for, kept only if asked), the open-edge error made the edges left',
  async () => {
  const tj = withPoint(quads(d), 21, 0);
  const t = backend(tj), s = scene();
  const { diagnostics: all } = await tessellateScene(s, t, { target: 'rendering', measures: false,
    linearDeflection: D });
  // (The target's verdicts aside: the join's report and the open-edge error are what's tested.)
  const judged = (x: { code?: string }) => x.code === 'face.verdict' || x.code === 'target.summary';
  const diagnostics = all.filter((x) => !judged(x));
  assert.equal(t.asked[0]!.edges, true);
  assert.deepEqual(diagnostics, [{ ...joinedNote(joinEdges(d, tj, D).joined), source: { format: 'step', id: 7 } }]);
  const mesh = s.parts[0]!.meshForRendering!;
  assert.equal(mesh.edges, undefined);
  // Asked for edges: the joined polylines kept.
  const s2 = scene();
  await tessellateScene(s2, backend(tj), { target: 'rendering', measures: false, linearDeflection: D, edges: true });
  assert.equal(s2.parts[0]!.meshForRendering!.edges!.length, 12);
  // One edge joinable, another not (a corner off by more than the deflection): the error the one left.
  const both = withPoint(quads(d, { face: 22, corner: 0, by: [0, 0, 3 * D] }), 21, 0);
  const s3 = scene();
  const r3 = await tessellateScene(s3, backend(both), { target: 'rendering', measures: false, linearDeflection: D });
  const left = openEdges(d, joinEdges(d, both, D).result).open;
  assert.ok(left.length > 0);
  assert.deepEqual(r3.diagnostics.filter((x) => !judged(x)), [{ ...joinedNote(joinEdges(d, both, D).joined),
    source: { format: 'step', id: 7 } },
    { ...openEdgesError(left), severity: 'warning', source: { format: 'step', id: 7 } }]);
  // (A warning under rendering, whose crit-manifold only warns; an error under manufacturing.)
  const r3m = await tessellateScene(scene(), backend(both), { target: 'manufacturing', keepFailingFaces: true,
    measures: false, linearDeflection: D });
  assert.deepEqual(r3m.diagnostics.filter((x) => hasCode(x, 'mesh.openEdges')).map((x) => x.severity), ['error']);
  // Opted out (and the fill): as the backend gave it, edges not asked for.
  const off = backend(tj), s4 = scene();
  const r4 = await tessellateScene(s4, off, { target: 'rendering', measures: false, linearDeflection: D, join: false,
    fill: false });
  assert.equal(off.asked[0]!.edges, undefined);
  assert.deepEqual(r4.diagnostics.filter((x) => !judged(x)).map((x) => [x.code, x.data]),
    [['mesh.openEdges', { count: 1 }]]);
});

// (A todo: the records' within-face crit-manifold is measured before the join; the package's docs/dev-notes.md,
// "Backlog".)
test('the fallback judges joined results: a primary open only where a join closes it isn\'t sent to the fallback '
  + '(manufacturing, where an open mesh is an error)', { todo: 'records measured before the join' }, async () => {
  const a = backend(withPoint(quads(d), 21, 0)), b = backend(quads(d));
  const t = new FallbackTessellator(a, b);
  await t.init();
  const req: TessellationRequest = { target: TARGETS.manufacturing, format: 'cad-brep', data: new Uint8Array(d.buffer),
    origin: [0, 0, 0], linearDeflection: D, angularDeflection: 0.5 };
  const r = await t.tessellate(req);
  assert.equal(b.asked.length, 0);
  assert.deepEqual(r.diagnostics, [joinedNote(joinEdges(d, withPoint(quads(d), 21, 0), D).joined)]);
  assert.equal(r.edges, undefined);
  // Without the join, the primary is open and the fallback (closed) kept.
  const off = new FallbackTessellator(backend(withPoint(quads(d), 21, 0)), b, { join: false });
  await off.init();
  assert.equal((await off.tessellate(req)).backend, 'fake 1');
  assert.equal(b.asked.length, 1);
});

/**
 * Two discs sharing a closed edge (a circle, radius 2), each meshed as a fan of eight points round it (the first the
 * vertex), the second wound the other way and with a point of its own between its points `k` and `k + 1`, `inward`
 * from the circle.
 */
function discs(k: number, inward: number) {
  const b = new BrepBuilder();
  const position = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const circle = b.addCurve({ kind: 'circle', position, radius: 2 });
  const v = b.addVertex({ point: [2, 0, 0] });
  const edge = b.addEdge({ curve: circle, start: v, end: v, sameSense: true, id: 1 });
  const plane = b.addSurface({ kind: 'plane', position });
  const disc = (id: number, forward: boolean) => b.addFace({ surface: plane, sameSense: forward, id,
    loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: [{ edge, orientation: forward ? 'forward'
      : 'reversed' }] }] });
  const up = disc(3, true), down = disc(4, false);
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces: [{ face: up, sense: true }, { face: down, sense: true }] }), sense: true }] }) });
  const m = b.finish();
  const N = 8, at = (a: number, rr = 2) => [rr * Math.cos(a), rr * Math.sin(a), 0];
  const ring = Array.from({ length: N }, (_, j) => at((2 * Math.PI * j) / N));
  const extra = at((2 * Math.PI * (k + 0.5)) / N, 2 - inward);
  const positions = [0, 0, 0, ...ring.flat(), 0, 0, 0, ...ring.flat(), ...extra];
  const c1 = 0, c2 = N + 1, x = 2 * N + 2;
  const tri: number[] = [];
  for (let j = 0; j < N; j++) tri.push(c1, 1 + j, 1 + (j + 1) % N);
  const second: number[] = [];
  for (let j = 0; j < N; j++) {
    const p = c2 + 1 + j, q = c2 + 1 + (j + 1) % N;
    if (j === k) second.push(c2, x, p, c2, q, x);
    else second.push(c2, q, p);
  }
  const r: TessellationResult = { origin: [0, 0, 0], positions: Float32Array.from(positions),
    indices: Uint32Array.from([...tri, ...second]), faces: [{ entityId: 3, start: 0, count: tri.length },
      { entityId: 4, start: tri.length, count: second.length }],
    edges: [{ entityId: 1, start: 0, count: N + 1, kind: 'shared' }],
    edgePositions: Float32Array.from([...ring.flat(), ...ring[0]!]), splitOfBy: 'position', diagnostics: [] };
  return { m, r, N };
}

test('join: a closed edge (a circle two discs share, one with a point of its own on it) joined round', () => {
  // (The extra point on the circle, 0.15 off the chord it splits: within a deflection of 0.5.)
  const { m, r, N } = discs(2, 0);
  assert.deepEqual(openEdges(m, r).open, [1]);
  const j = joinEdges(m, r, 0.5);
  assert.deepEqual([j.joined, j.open, [...j.skipped]], [[1], [], []]);
  assert.equal(polyline(j.result, 1).length, 3 * (N + 2));
  assert.equal(areas(j.result).turned, 0);
  // Its own point just after the vertex and off the polyline, its point before the vertex on it: the walk goes on
  // to the next point along, not round the circle the wrong way to the nearer.
  const near = discs(0, 0.05);
  const k = joinEdges(near.m, near.r, 0.5);
  assert.deepEqual([k.joined, k.open], [[1], []]);
});

test('join: at a corner, the walk goes along the edge, not along the next one where a point of it is nearer', () => {
  // Face 21's polygon: its corners, a point of its own on its first side 0.05 into the face, and one on its last
  // side 0.02 from its first corner (nearer the first side's polyline than the first point).
  const base = quads(d), f21 = base.faces.find((f) => f.entityId === 21)!;
  const c = (k: number) => Array.from(base.positions.subarray(3 * base.indices[f21.start + k]!,
    3 * base.indices[f21.start + k]! + 3));
  const [c0, c1, c2, , c3] = [0, 1, 2, 0, 5].map(c);
  const inward = c2!.map((x, i) => x - c1![i]!);
  const m = c0!.map((x, i) => (x + c1![i]!) / 2 + 0.05 * inward[i]!);
  const n = c0!.map((x, i) => x + 0.02 * (c3![i]! - x));
  const r = withPolygon(base, 21, [c2!, c3!, n, c0!, m, c1!]);
  const ids = edgesOf(d, 21);
  const j = joinEdges(d, r, D);
  assert.deepEqual([j.joined.sort((a, b) => a - b), j.open], [[ids[0]!, ids[3]!].sort((a, b) => a - b), []]);
});

test('join: a polyline of no points (an edge a backend couldn\'t draw) is none', () => {
  const [sd] = edgesOf(d, 21);
  const r = withPoint(quads(d), 21, 0);
  const extra = { ...r, edges: [{ entityId: sd!, start: 0, count: 0, kind: 'shared' as const }, ...r.edges!] };
  assert.deepEqual(joinEdges(d, extra, D).joined, [sd]);
});

test('join: a face\'s boundary zig-zagging across the edge (within the deflection) joined, its points moved onto it',
  () => {
  // Face 21's first side as 11 points of its own, 0.05 either side of it in turn (steps 0.083 along, 0.1 across):
  // walked along its loop, moved onto the side, the neighbour split at them.
  const [side] = edgesOf(d, 21);
  const base = quads(d), f21 = base.faces.find((f) => f.entityId === 21)!;
  const c = (k: number) => Array.from(base.positions.subarray(3 * base.indices[f21.start + k]!,
    3 * base.indices[f21.start + k]! + 3));
  const [c0, c1, c2, , c3] = [0, 1, 2, 0, 5].map(c);
  const inward = c2!.map((x, i) => x - c1![i]!);
  const zig = Array.from({ length: 11 }, (_, k) => c0!.map((x, i) => x + ((k + 1) / 12) * (c1![i]! - x)
    + (k % 2 ? -0.05 : 0.05) * inward[i]!));
  const r = withPolygon(base, 21, [c2!, c3!, c0!, ...zig, c1!]);
  assert.deepEqual(openEdges(d, r).open, [side]);
  const j = joinEdges(d, r, D);
  assert.deepEqual([j.joined, j.open], [[side], []]);
  assert.equal(areas(j.result).turned, 0);
  // Every point of the joined polyline on the side (moved onto it, to single precision).
  const pl = polyline(j.result, side!);
  for (let k = 0; k < pl.length; k += 3) {
    const p = pl.slice(k, k + 3), t = p.map((x, i) => x - c0![i]!), along = c1!.map((x, i) => x - c0![i]!);
    const s2 = t.reduce((sum, x, i) => sum + x * along[i]!, 0) / along.reduce((sum, x) => sum + x * x, 0);
    assert.ok(Math.hypot(...t.map((x, i) => x - s2 * along[i]!)) < 1e-6);
  }
  assert.equal(pl.length / 3, 13);
});

test('join: two faces\' points within the snap distance one point of the joined edge', () => {
  // Face 21's point on its first side's middle, and the neighbour's own point half the snap distance from it along
  // the side.
  const [side] = edgesOf(d, 21);
  const neighbour = [...d.face.id].find((f) => f !== 21 && edgesOf(d, f).includes(side!))!;
  const r1 = withPoint(quads(d), 21, 0);
  const pl = polyline(r1, side!), a = pl.slice(0, 3), b = pl.slice(3, 6);
  const nb = r1.faces.find((f) => f.entityId === neighbour)!;
  const corners = [...new Set(r1.indices.subarray(nb.start, nb.start + nb.count))];
  const P = (i: number) => Array.from(r1.positions.subarray(3 * i, 3 * i + 3));
  const k = (p: number[]) => p.join();
  const onA = corners.findIndex((i) => k(P(i)) === k(a)), onB = corners.findIndex((i) => k(P(i)) === k(b));
  // (The neighbour's corners in its loop's order: its point between the two on the side.)
  const loop = [...corners];
  const ia = loop.indexOf(corners[onA]!), ib = loop.indexOf(corners[onB]!);
  const order = ib === (ia + 1) % 4 ? loop.slice(ia).concat(loop.slice(0, ia))
    : loop.slice(ib).concat(loop.slice(0, ib));
  const m21 = Array.from(r1.positions.subarray(r1.positions.length - 3));
  const ab = b.map((x, i) => x - a[i]!), len = Math.hypot(...ab);
  const mid = m21.map((x, i) => x + 0.5 * JOIN_SNAP * D * ab[i]! / len);
  const pts = order.map(P);
  const r2 = withPolygon(r1, neighbour, [pts[0]!, mid, ...pts.slice(1)]);
  // The side's polyline through face 21's point (as a backend draws it from one of its faces).
  const e = r2.edges!.findIndex((x) => x.entityId === side), n = r2.edgePositions!.length / 3;
  const r = { ...r2, edgePositions: Float32Array.from([...r2.edgePositions!, ...a, ...m21, ...b]),
    edges: r2.edges!.map((x, i) => (i === e ? { ...x, start: n, count: 3 } : x)) };
  assert.deepEqual(openEdges(d, r).open, [side]);
  const j = joinEdges(d, r, D);
  assert.deepEqual([j.joined, j.open], [[side], []]);
  assert.equal(polyline(j.result, side!).length, 9);
});

test('join: a sliver face (all its boundary within the deflection of the edge) walked the short way', () => {
  // A box 1 x 1 x 0.05: its side faces 0.05 wide; the top face with a point of its own on its edge with a side.
  const b = new BrepBuilder();
  const shell = box(b, [1, 1, 0.05]);
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }] }) });
  const m = b.finish();
  const big = [...m.face.id].find((f) => {
    const row = [...m.face.id].indexOf(f), lp = decode.face(m, row).loops[0]!;
    if (lp.kind !== 'edge') return false;
    const ps = lp.coedges.map((c) => { const e = decode.edge(m, c.edge); return Array.from(m.vertex.point.subarray(
      3 * e.start!, 3 * e.start! + 3)); });
    return ps.every((p) => p[2] === ps[0]![2]);
  })!;
  const e = edgesOf(m, big)[0]!;
  const r = withPoint(quads(m), big, 0);
  assert.deepEqual(openEdges(m, r).open, [e]);
  const j = joinEdges(m, r, D);
  assert.deepEqual([j.joined, j.open], [[e], []]);
  assert.equal(polyline(j.result, e).length, 9);
});

test('join: a closed edge joined whichever way round its boundary the walk meets first', () => {
  for (const reversed of [false, true]) {
    const { m, r } = discs(2, 0);
    // The triangles listed backwards: the walk's first neighbour the other one.
    const tris: number[][] = [];
    for (let k = 0; k < r.indices.length; k += 3) tris.push([...r.indices.subarray(k, k + 3)]);
    const faces = r.faces.map((f) => ({ ...f }));
    const list = reversed ? r.faces.flatMap((f) => tris.slice(f.start / 3, (f.start + f.count) / 3).reverse())
      : tris;
    const j = joinEdges(m, { ...r, faces, indices: Uint32Array.from(list.flat()) }, 0.5);
    assert.deepEqual([j.joined, j.open], [[1], []], `reversed ${reversed}`);
  }
});

/** `r` (quads) with each face's quad a grid of g x g cells, each two triangles wound as the quad's, each edge's
 * polyline g segments. */
function grids(r: TessellationResult, g: number): TessellationResult {
  const positions: number[] = [], indices: number[] = [];
  const faces = r.faces.map((f) => {
    const c = [0, 1, 2, 3].map((k) => Array.from(r.positions.subarray(3 * (r.indices[f.start]! + k),
      3 * (r.indices[f.start]! + k) + 3)));
    const base = positions.length / 3, start = indices.length;
    for (let j = 0; j <= g; j++) for (let i = 0; i <= g; i++) {
      const u = i / g, v = j / g;
      positions.push(...[0, 1, 2].map((x) => (1 - u) * (1 - v) * c[0]![x]! + u * (1 - v) * c[1]![x]!
        + u * v * c[2]![x]! + (1 - u) * v * c[3]![x]!));
    }
    const at = (i: number, j: number) => base + j * (g + 1) + i;
    for (let j = 0; j < g; j++) for (let i = 0; i < g; i++) {
      indices.push(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i, j + 1));
    }
    return { ...f, start, count: indices.length - start };
  });
  const edgePositions: number[] = [];
  const edges = r.edges!.map((e) => {
    const p = Array.from(r.edgePositions!.subarray(3 * e.start, 3 * e.start + 6)), start = edgePositions.length / 3;
    for (let i = 0; i <= g; i++) edgePositions.push(...[0, 1, 2].map((x) => p[x]! + (i / g) * (p[x + 3]! - p[x]!)));
    return { ...e, start, count: g + 1 };
  });
  return { ...r, positions: Float32Array.from(positions), indices: Uint32Array.from(indices), faces,
    edgePositions: Float32Array.from(edgePositions), edges };
}

/** n unit boxes, each face an 8 x 8 grid; each box's first face's first corner moved 0.02 along both its sides
 * (inside JOIN_CORNER): its two edges there open, joined with the corner moved back onto their end (so every edge's
 * flip check runs). */
function boxes(n: number) {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  for (let k = 0; k < n; k++) {
    const shell = box(b, [1, 1, 1], [2 * k, 0, 0], 100 * k);
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }] }) });
  }
  const m = b.finish();
  const r = grids(quads(m), 8);
  for (const f of r.faces) {
    if (f.entityId! % 100 !== 21) continue;
    const i = r.indices[f.start]!;
    r.positions[3 * i]! += 0.02;
    r.positions[3 * i + 1]! += 0.02;
  }
  return { m, r };
}

test('join: its work grows with the part\'s size, not its size times its open edges (each edge\'s flip check takes '
  + 'only the triangles at the points it moves)', () => {
  const work = (n: number) => {
    const { m, r } = boxes(n);
    const j = joinEdges(m, r, D);
    assert.equal(openEdges(m, r).open.length, 2 * n);
    assert.deepEqual([j.joined.length, j.open], [2 * n, []]);
    // (Every box's moved corner back on its edges' end.)
    for (const f of j.result.faces) if (f.entityId! % 100 === 21) {
      const i = j.result.indices[f.start]!, k = Math.floor(f.entityId! / 100);
      assert.deepEqual(Array.from(j.result.positions.subarray(3 * i, 3 * i + 3)), [2 * k, 0, 0]);
    }
    return j.visited;
  };
  // (Counted, not timed: on a loaded host the times of the linear and the quadratic are too close to tell apart.)
  const w1 = work(40), w4 = work(160);
  assert.ok(w4 <= 4.2 * w1, `40 boxes ${w1}, 160 boxes ${w4}`);
});

test('join: not an open edge whose polylines don\'t chain, or shorter than the snap distance', () => {
  const [side] = edgesOf(d, 21);
  const r = withPoint(quads(d), 21, 0);
  const skip = (x: TessellationResult) => joinEdges(d, x, D).skipped.get(side!);
  // The control: joined.
  assert.deepEqual(joinEdges(d, r, D).joined, [side]);
  // A second piece a unit off its ends (past the deflection): not chained.
  const mine = r.edges!.findIndex((e) => e.entityId === side), e = r.edges![mine]!;
  const pts = Array.from(polyline(r, side!));
  const ep = Float32Array.from([...r.edgePositions!, ...pts.map((x, k) => (k % 3 === 2 ? x + 1 : x))]);
  assert.equal(skip({ ...r, edgePositions: ep, edges: [...r.edges!, { ...e, start: r.edgePositions!.length / 3 }] }),
    'polylinesUnchained');
  // Face 21's point 5e-4 along the side from its first corner, the side's polyline only that far: open there, and
  // shorter than the snap distance (1e-3 at D); 2e-3 long, past it, it isn't that.
  assert.equal(JOIN_SNAP * D, 1e-3);
  const short = (at: number) => {
    const x = withPoint(quads(d), 21, 0, at), q = Float32Array.from(x.edgePositions!);
    for (let j = 0; j < 3; j++) q[3 * (e.start + 1) + j] = q[3 * e.start + j]! + at * (q[3 * (e.start + 1) + j]!
      - q[3 * e.start + j]!);
    return { ...x, edgePositions: q };
  };
  assert.deepEqual(openEdges(d, short(5e-4)).open, [side]);
  assert.equal(skip(short(5e-4)), 'tooShort');
  assert.notEqual(skip(short(2e-3)), 'tooShort');
});

test('join: not an edge whose faces\' points can\'t be put in one order along it within the snap distance', () => {
  // Face 21's side along edge 9 doubling back: A, p on the edge at y = 0.5, q 0.0004 inside at y = 0.4985 (past the
  // snap distance from p, behind it along the edge), B. Its points in order along the edge are A, q, p, B, but its
  // path meets p's cluster before q's. (Edge 9's polyline through p, so the edge is open before the join.)
  const p = [0, 0.5, 0], q = [0.0004, 0.4985, 0];
  const r = withMesh(quads(d), 21, [A, p, q, B, C, DD], [0, 1, 2, 2, 3, 4, 0, 2, 4, 0, 4, 5],
    new Map([[9, [A, p, B]]]));
  assert.deepEqual(openEdges(d, r).open, [9]);
  const j = joinEdges(d, r, D);
  assert.deepEqual([j.skipped.get(9), j.joined.includes(9)], ['cornersApartSnap', false]);
  // A corner off the edge's end within the snap distance, every face's copy moved there: joined.
  const t = quads(d), f26 = t.faces.find((f) => f.entityId === 26)!, corner = t.indices[f26.start + 1]!;
  assert.deepEqual(Array.from(t.positions.subarray(3 * corner, 3 * corner + 3)), [1, 1, 0]);
  const moved = Float32Array.from(t.positions);
  moved[3 * corner] = moved[3 * corner]! + 7e-4;
  const edge = edgesOf(d, 21).find((e) => edgesOf(d, 26).includes(e))!;
  const jm = joinEdges(d, { ...t, positions: moved }, D);
  assert.deepEqual([jm.skipped.get(edge), jm.joined.includes(edge), openEdges(d, jm.result).open], [undefined, true,
    []]);
});

test('join: a cut overlapping a triangle across the edge is refused (cutOverlaps); the same cut without it joins',
  () => {
  // The two-split fixture 100 times wider across the edge (M 0.05 outside, q1 and q2 0.04 outside: not moved, past
  // the snap distance 0.001), so the cut's ears reach past the snap distance from the edge.
  const M = [-0.05, 0.5, 0], q1 = [-0.04, 0.25, 0], q2 = [-0.04, 0.75, 0], W = [0.3, 0.5, 0];
  const nbr = [...d.face.id].find((f) => f !== 21 && edgesOf(d, f).includes(9))!;
  const face21 = withMesh(quads(d), 21, [A, M, B, C, DD], [0, 1, 2, 0, 2, 3, 0, 3, 4], new Map([[9, [A, M, B]]]));
  const plain = withMesh(face21, nbr, [q1, q2, [0, 1, 0], [0, 1, 1], [0, 0, 1], [0, 0, 0]],
    [0, 1, 3, 1, 2, 3, 0, 3, 4, 0, 4, 5]);
  assert.deepEqual(joinEdges(d, plain, D).joined, [9]);
  // The neighbour's triangle [q1, q2, (0, 1, 1)] replaced by three about W, one of them [q1, q2, W] folded onto face
  // 21's plane over its side of the edge: whatever ears the polygon A q1 M q2 B is cut into, one has its centroid
  // inside [q1, q2, W] (A M B's at (-1/60, 1/2), A q2 B's at (-1/75, 7/12), q1 q2 B's at (-2/75, 2/3): each further
  // than 0.0133 from its sides).
  const folded = withMesh(face21, nbr, [q1, q2, [0, 1, 0], [0, 1, 1], [0, 0, 1], [0, 0, 0], W],
    [0, 1, 6, 6, 1, 3, 0, 6, 3, 1, 2, 3, 0, 3, 4, 0, 4, 5]);
  assert.deepEqual(openEdges(d, folded).open, [9]);
  const j = joinEdges(d, folded, D);
  assert.equal(j.skipped.get(9), 'splitFlips');
  assert.deepEqual(j.flips.get(9), { moved: 'cutOverlaps', kept: 'cutOverlaps' });
  // A small triangle across the edge under the cut: [q1, q2, W'] with W' 0.035 outside, its centroid (-0.03833, 1/2)
  // inside whichever ear holds it (further than 0.0017 from its sides), while no ear's centroid is inside it.
  const under = withMesh(face21, nbr, [q1, q2, [0, 1, 0], [0, 1, 1], [0, 0, 1], [0, 0, 0], [-0.035, 0.5, 0]],
    [0, 1, 6, 6, 1, 3, 0, 6, 3, 1, 2, 3, 0, 3, 4, 0, 4, 5]);
  assert.deepEqual(joinEdges(d, under, D).flips.get(9), { moved: 'cutOverlaps', kept: 'cutOverlaps' });
  // The fold facing +z (its three triangles reversed) against face 21's -z: the two sides of a knife edge, not one
  // covering the other: joined.
  const knife = withMesh(face21, nbr, [q1, q2, [0, 1, 0], [0, 1, 1], [0, 0, 1], [0, 0, 0], W],
    [1, 0, 6, 1, 6, 3, 6, 0, 3, 1, 2, 3, 0, 3, 4, 0, 4, 5]);
  assert.deepEqual(joinEdges(d, knife, D).joined, [9]);
});

/** The ears' summed area in the z = 0 plane, each signed (anticlockwise positive), and the least of them. */
function earAreas(p: [number, number, number][], ears: [number, number, number][]) {
  let sum = 0, least = Infinity;
  for (const [a, b, c] of ears) {
    const s = ((p[b]![0] - p[a]![0]) * (p[c]![1] - p[a]![1]) - (p[b]![1] - p[a]![1]) * (p[c]![0] - p[a]![0])) / 2;
    sum += s;
    least = Math.min(least, s);
  }
  return { sum, least };
}

test('earsOf: a polygon cut into its ears, each facing as it does, their areas its area', () => {
  const up: [number, number, number] = [0, 0, 1];
  // A square: two ears, area 1.
  const sq: [number, number, number][] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];
  const e1 = earsOf(sq, up, 16)!;
  assert.equal(e1.length, 2);
  assert.equal(earAreas(sq, e1).sum, 1);
  // An L (a 2 x 2 square less its 1 x 1 corner), its reflex corner at (1, 1): four ears, area 3, none turned.
  const L: [number, number, number][] = [[0, 0, 0], [2, 0, 0], [2, 1, 0], [1, 1, 0], [1, 2, 0], [0, 2, 0]];
  const e2 = earsOf(L, up, 16)!;
  assert.equal(e2.length, 4);
  const a2 = earAreas(L, e2);
  assert.equal(a2.sum, 3);
  assert.ok(a2.least > 0);
  // A triangle with three points along one side (a split side): four ears, area 1/2, none of no area.
  const T: [number, number, number][] = [[0, 0, 0], [0.25, 0, 0], [0.5, 0, 0], [0.75, 0, 0], [1, 0, 0], [0, 1, 0]];
  const e3 = earsOf(T, up, 16)!, a3 = earAreas(T, e3);
  assert.equal(e3.length, 4);
  assert.equal(a3.sum, 0.5);
  assert.ok(a3.least > 0);
  // The same triangle started at a point on its side (that point and its neighbours on a line: no ear there).
  const T2 = [...T.slice(1), T[0]!], e4 = earsOf(T2, up, 16)!, a4 = earAreas(T2, e4);
  assert.deepEqual([e4.length, a4.sum], [4, 0.5]);
  assert.ok(a4.least > 0);
  // One point on a side, the polygon started there: two ears, neither of no area.
  const Q: [number, number, number][] = [[0.5, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 0]];
  const e6 = earsOf(Q, up, 16)!, a6 = earAreas(Q, e6);
  assert.deepEqual([e6.length, a6.sum], [2, 0.5]);
  assert.ok(a6.least > 0);
  // As many points as allowed.
  assert.equal(earsOf(sq, up, 4)!.length, 2);
  // In a tilted plane (the L turned a quarter about x, facing -y): as in z = 0.
  const tilt = L.map(([x, y]) => [x, 0, y] as [number, number, number]);
  assert.equal(earsOf(tilt, [0, -1, 0], 16)!.length, 4);
});

test('earsOf: none where it can\'t be cut: turned, crossing itself, pinched, too many, on a line, no normal', () => {
  const up: [number, number, number] = [0, 0, 1];
  const sq: [number, number, number][] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];
  // Clockwise seen from n.
  assert.equal(earsOf([...sq].reverse(), up, 16), undefined);
  assert.equal(earsOf(sq, [0, 0, -1], 16), undefined);
  // A bow tie.
  assert.equal(earsOf([[0, 0, 0], [1, 1, 0], [1, 0, 0], [0, 1, 0]], up, 16), undefined);
  // Two triangles meeting at a point (the point twice): its four ears would need two of no area.
  assert.equal(earsOf([[0, 0, 0], [1, -1, 0], [1, 1, 0], [0, 0, 0], [-1, 1, 0], [-1, -1, 0]], up, 16), undefined);
  // More points than allowed.
  assert.equal(earsOf(sq, up, 3), undefined);
  // All on a line; no normal.
  assert.equal(earsOf([[0, 0, 0], [1, 0, 0], [2, 0, 0]], up, 16), undefined);
  assert.equal(earsOf(sq, [0, 0, 0], 16), undefined);
});

test('join: two cubes touching at a corner, each shell\'s copies of it moved off differently (cube 1\'s face 22 along '
  + 'z, cube 2\'s face 121 along x): every copy within the snap distance of the corner moved onto it, joined, nothing '
  + 'open, the corner one point', () => {
  const d = cornerCubes(false).finish(), snap = JOIN_SNAP * D;
  const at = (r: TessellationResult, g: number) => {
    const f = r.faces.find((x) => x.entityId === g)!;
    for (let k = f.start; k < f.start + f.count; k++) {
      const v = r.indices[k]!;
      if ([0, 1, 2].every((i) => Math.abs(r.positions[3 * v + i]! - 1) < 1e-6)) return v;
    }
    return -1;
  };
  for (const [by22, by121] of [[0.3, 0.3], [0.9, 0.6]] as const) {
    const r0 = quads(d), p = Float32Array.from(r0.positions);
    p[3 * at(r0, 22) + 2]! += by22 * snap;
    p[3 * at(r0, 121)]! += by121 * snap;
    const r = { ...r0, positions: p, ...splitByPosition(p, r0.indices), splitOfBy: 'position' as const };
    assert.equal(openEdges(d, r).open.length > 0, true, `${by22} ${by121}`);
    const j = joinEdges(d, r, D);
    assert.deepEqual([j.skipped.size, openEdges(d, j.result).open], [0, []], `${by22} ${by121}`);
    // The cubes' fans at the corner kept apart (each shell's its own vertex class), the classes sound.
    const fans = fansOf(mergedIndices(j.result), j.result.positions.length / 3).multiFan.length;
    assert.deepEqual([fans, checkSplitOf(j.result), topologyProblems(j.result).problems], [0, [], []]);
    // Every face's copy of the corner at (1, 1, 1) exactly.
    for (const g of [22, 24, 26, 121, 123, 125]) {
      const v = at(r0, g);
      assert.deepEqual(Array.from(j.result.positions.subarray(3 * v, 3 * v + 3)), [1, 1, 1], `${g}`);
    }
  }
});
