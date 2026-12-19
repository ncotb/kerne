// The builder's canonical topology (README.md, "The canonical model"): each rule on a model built in a
// source's forms, against what the rule says the rows become; the result valid, and itself again when built anew.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { BrepBuilder, type BrepData, brepHasCode, decode, openBrep, rowCount, validateBrep } from '../src/index.ts';
import type { Coedge, Curve, Loop } from '../src/types.ts';
import { keepCurves } from './models.ts';

const XY = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
/** A square's corners, its sides as line edges (k from corner k to k + 1), ids 1-4 and 11-14 from `base`. */
/** A unit square's sides, each edge's range its line's parameters, 0 to 1, where `ranged`. */
function square(b: BrepBuilder, z = 0, base = 0, ranged = false) {
  const c = [[0, 0, z], [1, 0, z], [1, 1, z], [0, 1, z]];
  const vs = c.map((point, k) => b.addVertex({ point, id: base + 1 + k }));
  const es = c.map((p, k) => {
    const q = c[(k + 1) % 4]!;
    const line = b.addCurve({ kind: 'line', point: p, direction: q.map((x, j) => x - p[j]!), magnitude: 1 });
    return b.addEdge({ curve: line, start: vs[k]!, end: vs[(k + 1) % 4]!, sameSense: true, id: base + 11 + k,
      ...(ranged ? { range: [0, 1] as [number, number] } : {}) });
  });
  return { vs, es, plane: b.addSurface({ kind: 'plane', position: { ...XY, origin: [0, 0, z] } }) };
}
const forward = (es: number[], ids: number[] = []): Coedge[] => es.map((edge, k) => ({ edge,
  orientation: 'forward', ...(ids[k] ? { id: ids[k] } : {}) }));
const errors = (d: BrepData) => validateBrep(d).filter((x) => x.severity === 'error');
const uses = (l: Loop) => l.kind === 'edge' ? l.coedges.map((c) => [c.edge, c.orientation, c.id]) : l.kind;
/** The model given to a builder again, row by row: the same bytes if canonical. */
function rebuilt(d: BrepData): BrepData {
  const b = new BrepBuilder(decode.part(d));
  for (let k = 0; k < rowCount(d, 'curve'); k++) b.addCurve(decode.curve(d, k));
  for (let k = 0; k < rowCount(d, 'surface'); k++) b.addSurface(decode.surface(d, k));
  for (let k = 0; k < rowCount(d, 'vertex'); k++) b.addVertex(decode.vertex(d, k));
  for (let k = 0; k < rowCount(d, 'edge'); k++) b.addEdge(decode.edge(d, k));
  for (let k = 0; k < rowCount(d, 'face'); k++) b.addFace(decode.face(d, k));
  for (let k = 0; k < rowCount(d, 'shell'); k++) b.addShell(decode.shell(d, k));
  for (let k = 0; k < rowCount(d, 'body'); k++) b.addBody(decode.body(d, k));
  for (let k = 0; k < rowCount(d, 'item'); k++) b.addItem(decode.item(d, k));
  for (let k = 0; k < rowCount(d, 'copy'); k++) b.addCopy(decode.copy(d, k));
  return b.finish();
}
const sameBytes = (a: BrepData, b: BrepData) => assert.deepEqual(new Uint8Array(b.buffer), new Uint8Array(a.buffer));


/** A decoded row without its id: for the rules' tests whose rows are given without ids (each then a fresh one). */
const noId = <T extends { id?: number }>(x: T): Omit<T, 'id'> => { const { id: _, ...r } = x; return r; };
test('rule 1: a loop against its bound runs as listed: its coedges in reverse order, each turned; ids kept', () => {
  const b = new BrepBuilder();
  const { es, plane } = square(b);
  const f = b.addFace({ surface: plane, sameSense: true, id: 30, loops: [{ kind: 'edge', bound: 'outer', sense: false,
    coedges: [...forward(es.slice(0, 3), [41, 42, 43]), { edge: es[3]!, orientation: 'internal', id: 44 }],
    id: 40 }] });
  b.addItem({ kind: 'face', ref: f });
  const d = b.finish();
  const l = decode.face(d, 0).loops[0]!;
  assert.deepEqual([uses(l), l.id], [[[es[3], 'internal', 44], [es[2], 'reversed', 43], [es[1], 'reversed', 42],
    [es[0], 'reversed', 41]], 40]);
  assert.deepEqual(errors(d), []);
  sameBytes(d, rebuilt(d));
});

test('rule 2: reversed uses baked into the faces; a face used both ways copied, the copy under a fresh id', () => {
  const b = new BrepBuilder();
  const { es, plane } = square(b);
  const loop = (id: number): Loop => ({ kind: 'edge', bound: 'outer', sense: true,
    coedges: forward(es, [id + 1, id + 2, id + 3, id + 4]), id });
  // Face 0 used reversed only (through a reversed member: a shell used reversed), face 1 both ways.
  const f0 = b.addFace({ surface: plane, sameSense: true, loops: [loop(40)], id: 30 });
  const f1 = b.addFace({ surface: plane, sameSense: false, loops: [loop(45)], id: 31 });
  const s0 = b.addShell({ kind: 'open', faces: [{ face: f0, sense: true }], id: 50 });
  const s1 = b.addShell({ kind: 'open', faces: [{ face: f1, sense: false }], id: 51 });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: s0, sense: false }], id: 60 }) });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: s1, sense: true }], id: 61 }) });
  b.addItem({ kind: 'face', ref: f1, id: 70 });
  const d = b.finish();
  assert.deepEqual(errors(d), []);
  const turned = [[es[3], 'reversed', 44], [es[2], 'reversed', 43], [es[1], 'reversed', 42], [es[0], 'reversed', 41]];
  const g0 = decode.face(d, 0), g1 = decode.face(d, 1);
  assert.deepEqual([g0.id, g0.sameSense, uses(g0.loops[0]!)], [30, false, turned]);
  // Face 1 itself as given (the item's, forward), its copy turned over with fresh ids above the largest (70).
  assert.deepEqual([g1.id, g1.sameSense, uses(g1.loops[0]!)], [31, false, forward(es, [46, 47, 48, 49]).map((c) =>
    [c.edge, c.orientation, c.id])]);
  assert.equal(rowCount(d, 'face'), 3);
  const g2 = decode.face(d, 2), l2 = g2.loops[0]!;
  assert.ok(l2.kind === 'edge');
  const fresh = [g2.id, l2.id, ...l2.coedges.map((c) => c.id)];
  // (The coedges' taken in the source's order, then the loop turned.)
  assert.deepEqual(fresh, [71, 72, 76, 75, 74, 73]);
  assert.deepEqual([g2.sameSense, l2.coedges.map((c) => [c.edge, c.orientation])],
    [true, turned.map(([e, o]) => [e, o])]);
  // Each fresh id a copy of its source (no instances: an empty path).
  const copies = Array.from({ length: rowCount(d, 'copy') }, (_, k) => decode.copy(d, k));
  assert.deepEqual(copies.map((c) => [c.id, c.source, c.path]), [[71, 31, []], [72, 45, []], [73, 46, []],
    [74, 47, []], [75, 48, []], [76, 49, []]]);
  // The shells: forward uses only, the second sheet's of the copy.
  const shells = Array.from({ length: rowCount(d, 'shell') }, (_, k) => decode.shell(d, k));
  assert.deepEqual(shells.map((s) => [s.faces.map((u) => u.face), s.id]), [[[0], 50], [[2], 51]]);
  sameBytes(d, rebuilt(d));
});

test('rule 2: a solid\'s void, its shell used reversed: its faces turned over, facing into the void', () => {
  const b = new BrepBuilder();
  const box = (z: number, base: number) => {
    // A flat box of two squares facing apart (top up, bottom down), their sides shared: closed by its edges.
    const { es, plane } = square(b, z, base);
    const top = b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
      coedges: forward(es) }], id: base + 21 });
    const bottom = b.addFace({ surface: plane, sameSense: false, loops: [{ kind: 'edge', bound: 'outer',
      sense: false, coedges: forward(es) }], id: base + 22 });
    return b.addShell({ kind: 'closed', faces: [{ face: top, sense: true }, { face: bottom, sense: true }] });
  };
  const outer = box(0, 0), inner = box(5, 100);
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: outer, sense: true },
    { ref: inner, sense: false }] }) });
  const d = b.finish();
  assert.deepEqual(errors(d), []);
  const faces = Array.from({ length: rowCount(d, 'face') }, (_, k) => decode.face(d, k));
  assert.deepEqual(faces.map((f) => [f.id, f.sameSense]), [[21, true], [22, false], [121, false], [122, true]]);
  const shells = Array.from({ length: rowCount(d, 'shell') }, (_, k) => decode.shell(d, k).kind);
  assert.deepEqual(shells, ['closed', 'closed']);
  sameBytes(d, rebuilt(d));
});

test('rule 3: poly loops as edge loops of line edges, one per pair of corners, shared by the faces that have it',
  () => {
  const b = new BrepBuilder();
  const p = [[0, 0, 0], [2, 0, 0], [0, 3, 0], [0, 0, 4]];
  const v = p.map((point, k) => b.addVertex({ point, id: 1 + k }));
  const plane = b.addSurface({ kind: 'plane', position: XY });
  const tri = (t: number[], sense = true) => b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'poly',
    bound: 'outer', sense, vertices: t.map((k) => v[k]!) }] });
  // Two triangles sharing corners 0 and 1 (the second the other way along that side), one against its bound.
  const f = [tri([0, 2, 1]), tri([0, 1, 3]), tri([1, 2, 3], false)];
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces: f.map((face) => ({ face, sense: true })) }), sense: true }] }) });
  const d = b.finish();
  assert.deepEqual(errors(d), []);
  // Each side: a line from its lower vertex row to its higher, parameter 0 to 1 (magnitude its length).
  const sides = new Map<string, number>();
  for (let e = 0; e < rowCount(d, 'edge'); e++) {
    const x = decode.edge(d, e), c = decode.curve(d, x.curve!);
    assert.ok(c.kind === 'line' && x.start! < x.end! && x.sameSense);
    const a = p[x.start!]!, z = p[x.end!]!, len = Math.hypot(...z.map((q, i) => q - a[i]!));
    assert.deepEqual([c.point, c.magnitude], [a, len]);
    assert.ok(c.direction.every((q, i) => Math.abs(q - (z[i]! - a[i]!) / len) < 1e-15));
    sides.set(`${x.start}-${x.end}`, e);
  }
  assert.deepEqual([...sides.keys()].sort(), ['0-1', '0-2', '0-3', '1-2', '1-3', '2-3']);
  const corners = (k: number) => {
    const l = decode.face(d, k).loops[0]!;
    assert.ok(l.kind === 'edge');
    return l.coedges.map((c) => {
      const x = decode.edge(d, c.edge);
      return c.orientation === 'forward' ? `${x.start}>${x.end}` : `${x.end}>${x.start}`;
    });
  };
  assert.deepEqual([corners(0), corners(1)], [['0>2', '2>1', '1>0'], ['0>1', '1>3', '3>0']]);
  // Against its bound: the polygon the other way round.
  assert.deepEqual(corners(2), ['1>3', '3>2', '2>1']);
  sameBytes(d, rebuilt(d));
});

test('rule 7: a degenerate edge out of its loop; a loop of nothing else a vertex loop at its vertex', () => {
  const b = new BrepBuilder();
  const { vs, es, plane } = square(b);
  const pole = b.addEdge({ start: vs[2]!, end: vs[2]!, sameSense: true, degenerate: true, id: 9 });
  const f = b.addFace({ surface: plane, sameSense: true, loops: [
    { kind: 'edge', bound: 'outer', sense: true, coedges: [...forward(es.slice(0, 2)), { edge: pole,
      orientation: 'forward' }, ...forward(es.slice(2))] },
    { kind: 'edge', bound: 'inner', sense: true, coedges: [{ edge: pole, orientation: 'reversed' }], id: 8 }] });
  b.addItem({ kind: 'face', ref: f });
  const d = b.finish();
  assert.deepEqual(errors(d), []);
  const [outer, inner] = decode.face(d, 0).loops;
  // (The outer loop's coedges given without ids: fresh ones.)
  assert.deepEqual(uses(outer!), forward(es).map((c, k) => [c.edge, c.orientation, 20 + k]));
  assert.deepEqual(inner, { kind: 'vertex', vertex: vs[2], bound: 'inner', id: 8 });
  // (The edge's row kept, used by nothing, without its flag.)
  assert.deepEqual(decode.edge(d, pole), { start: vs[2], end: vs[2], sameSense: true, id: 9 });
  sameBytes(d, rebuilt(d));
});

test('rule 9: the one outer loop first; several outer, or none, as given', () => {
  const b = new BrepBuilder();
  const { vs, plane } = square(b);
  const vl = (vertex: number, bound: 'outer' | 'inner' | 'unknown'): Loop => ({ kind: 'vertex', bound, sense: true,
    vertex });
  const face = (loops: Loop[]) => b.addItem({ kind: 'face', ref: b.addFace({ surface: plane, sameSense: true,
    loops }) });
  face([vl(vs[0]!, 'inner'), vl(vs[1]!, 'outer'), vl(vs[2]!, 'inner')]);
  face([vl(vs[0]!, 'inner'), vl(vs[1]!, 'outer'), vl(vs[2]!, 'outer')]);
  face([vl(vs[0]!, 'unknown'), vl(vs[1]!, 'unknown')]);
  const d = b.finish();
  const order = (k: number) => decode.face(d, k).loops.map((l) => l.kind === 'vertex' ? l.vertex : -1);
  assert.deepEqual([order(0), order(1), order(2)], [[1, 0, 2], [0, 1, 2], [0, 1]]);
  sameBytes(d, rebuilt(d));
});

test('rule 8: shells by topology: open shells sharing edges merged, a shell in pieces split, closed by its edges',
  () => {
  const b = new BrepBuilder();
  // Two squares side by side sharing an edge (x = 1), a third apart; a fourth square's face against itself twice
  // over makes no shell closed.
  const c = [[0, 0, 0], [1, 0, 0], [2, 0, 0], [0, 1, 0], [1, 1, 0], [2, 1, 0]];
  const v = c.map((point) => b.addVertex({ point }));
  const edge = (i: number, j: number) => b.addEdge({ curve: b.addCurve({ kind: 'line', point: c[i]!,
    direction: c[j]!.map((x, k) => x - c[i]![k]!), magnitude: 1 }), start: v[i]!, end: v[j]!, sameSense: true });
  const [e01, e14, e43, e30, e12, e25, e54] = [edge(0, 1), edge(1, 4), edge(4, 3), edge(3, 0), edge(1, 2),
    edge(2, 5), edge(5, 4)];
  const plane = b.addSurface({ kind: 'plane', position: XY });
  const quad = (coedges: Coedge[], id: number) => b.addFace({ surface: plane, sameSense: true, id,
    loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges }] });
  const left = quad(forward([e01, e14, e43, e30]), 1);
  const right = quad([{ edge: e12, orientation: 'forward' }, { edge: e25, orientation: 'forward' },
    { edge: e54, orientation: 'forward' }, { edge: e14, orientation: 'reversed' }], 2);
  const sq = square(b, 5, 100);
  const apart = quad(forward(sq.es), 3);
  // One sheet: left alone and right with the face apart, each said open; they share e14, so left and right merge,
  // the face apart its own piece.
  const s1 = b.addShell({ kind: 'open', faces: [{ face: left, sense: true }], id: 50 });
  const s2 = b.addShell({ kind: 'faceSet', faces: [{ face: right, sense: true }, { face: apart, sense: true }],
    id: 51 });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: s1, sense: true },
    { ref: s2, sense: true }] }) });
  // A shell said closed whose edges aren't: open by them, the source's claim kept as declared.
  const s3 = b.addShell({ kind: 'closed', faces: [{ face: apart, sense: true }], id: 52 });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: s3, sense: true }] }) });
  const d = b.finish();
  assert.deepEqual(errors(d), []);
  const shells = Array.from({ length: rowCount(d, 'shell') }, (_, k) => decode.shell(d, k));
  assert.deepEqual(shells.map((s) => [s.faces.map((u) => decode.face(d, u.face).id), s.kind, s.declared, s.id]), [
    [[1, 2], 'open', 'open', 50], [[3], 'open', 'faceSet', 51], [[3], 'open', 'closed', 52]]);
  const bodies = Array.from({ length: rowCount(d, 'body') }, (_, k) => decode.body(d, k));
  assert.deepEqual(bodies.map((x) => [x.kind, x.members.map((m) => m.ref)]), [['sheet', [0, 1]], ['solid', [2]]]);
  sameBytes(d, rebuilt(d));
});

test('rule 11: a sheet of one closed shell is a solid, the source\'s kind declared; of two, a sheet', () => {
  const b = new BrepBuilder();
  const box = (z: number, base: number) => {
    const { es, plane } = square(b, z, base);
    const top = b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
      coedges: forward(es) }] });
    const bottom = b.addFace({ surface: plane, sameSense: false, loops: [{ kind: 'edge', bound: 'outer',
      sense: false, coedges: forward(es) }] });
    return b.addShell({ kind: 'open', faces: [{ face: top, sense: true }, { face: bottom, sense: true }] });
  };
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: box(0, 0), sense: true }], id: 60 }) });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: box(3, 100), sense: true },
    { ref: box(6, 200), sense: true }], id: 61 }) });
  const d = b.finish();
  assert.deepEqual(errors(d), []);
  const bodies = Array.from({ length: rowCount(d, 'body') }, (_, k) => decode.body(d, k));
  assert.deepEqual(bodies.map((x) => [x.id, x.kind, x.declared, x.members.map((m) => decode.shell(d, m.ref).kind)]),
    [[60, 'solid', 'sheet', ['closed']], [61, 'sheet', 'sheet', ['closed', 'closed']]]);
  sameBytes(d, rebuilt(d));
});

test('the builder can go on after finish: the same rows, the same canonical bytes', () => {
  const b = new BrepBuilder();
  const { es, plane } = square(b);
  const f = b.addFace({ surface: plane, sameSense: true, id: 30, loops: [{ kind: 'poly', bound: 'outer', sense: false,
    vertices: [0, 1, 2] }] });
  b.addItem({ kind: 'face', ref: f });
  // (A face used both ways too: its copy's fresh id the same each time.)
  const g = b.addFace({ surface: plane, sameSense: true, id: 31, loops: [{ kind: 'edge', bound: 'outer',
    sense: true, coedges: forward(es) }] });
  for (const sense of [true, false]) {
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
      faces: [{ face: g, sense }] }), sense: true }] }) });
  }
  const once = b.finish(), twice = b.finish();
  assert.equal(rowCount(once, 'copy'), 1);
  sameBytes(once, twice);
  // And more after it: the rows given before keep their places.
  b.addItem({ kind: 'face', ref: b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer',
    sense: true, coedges: forward(es) }] }) });
  const more = b.finish();
  assert.equal(rowCount(more, 'face'), 4);
  // (Its loop given without an id: its fresh id derived again at each finish, after the new face's coedges, which come
  // first in table order: ids.ts. The rows given with ids keep them.)
  const without = (d: BrepData) => { const x = decode.face(d, 0); return { ...x, loops: x.loops.map(({ id: _, ...l }) =>
    l) }; };
  assert.deepEqual(without(more), without(once));
});

test('rule 8, closed exactly: every edge once each way (not twice the same way), internal uses aside; faces without '
  + 'edges keep the source\'s claim', () => {
  const b = new BrepBuilder();
  const { es, plane } = square(b);
  const face = (sameSense: boolean, coedges: Coedge[]) => b.addFace({ surface: plane, sameSense,
    loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges }] });
  const turned = es.map((edge) => ({ edge, orientation: 'reversed' as const })).reverse();
  // Two faces back to back (closed), with an internal use on one; two using every edge the same way (open).
  const top = face(true, [...forward(es), { edge: es[0]!, orientation: 'internal' }]), bottom = face(false, turned);
  const again = face(true, forward(es)), same = face(true, forward(es));
  const shell = (faces: number[], kind: 'closed' | 'open') => b.addShell({ kind, faces: faces.map((f) => ({ face: f,
    sense: true })) });
  // Whole spheres (no loops): their shells as the source says.
  const sphere = b.addSurface({ kind: 'sphere', position: XY, radius: 1 });
  const whole = () => b.addFace({ surface: sphere, sameSense: true, loops: [] });
  for (const [faces, kind] of [[[top, bottom], 'closed'], [[again, same], 'closed'], [[whole()], 'open'],
    [[whole()], 'closed']] as const) {
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell([...faces], kind), sense: true },
      { ref: shell([whole()], 'open'), sense: true }] }) });
  }
  const d = b.finish();
  assert.deepEqual(errors(d), []);
  const kinds = Array.from({ length: rowCount(d, 'body') }, (_, k) => decode.body(d, k).members.map((m) =>
    decode.shell(d, m.ref).kind)[0]);
  assert.deepEqual(kinds, ['closed', 'open', 'open', 'closed']);
});

test('rule 8, ids: a shell split keeps its id on its first piece, the others copies of it', () => {
  const b = new BrepBuilder();
  const a = square(b, 0, 0), z = square(b, 5, 100);
  const face = (s: typeof a) => b.addFace({ surface: s.plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer',
    sense: true, coedges: forward(s.es) }] });
  const f = [face(a), face(z), face(a), face(z)];
  for (const kind of ['open', 'closed'] as const) {
    const pair = kind === 'open' ? [f[0]!, f[1]!] : [f[2]!, f[3]!];
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind, id: kind === 'open'
      ? 50 : 51, faces: pair.map((face) => ({ face, sense: true })) }), sense: true }] }) });
  }
  const d = b.finish();
  const ids = Array.from({ length: rowCount(d, 'shell') }, (_, k) => decode.shell(d, k).id!);
  // (Each later piece a copy: a fresh id above every given one, its copy row naming its shell's.)
  assert.deepEqual([ids[0], ids[2]], [50, 51]);
  assert.ok(ids[1]! > 51 && ids[3]! > 51);
  const copies = new Map(Array.from({ length: rowCount(d, 'copy') }, (_, k) => [d.copy.id[k]!, d.copy.source[k]!]));
  assert.deepEqual([copies.get(ids[1]!), copies.get(ids[3]!)], [50, 51]);
});

test('rule 8, a second pass: a closed shell split into an open piece then a closed one, given again, the same', () => {
  const b = new BrepBuilder();
  const { es, plane } = square(b);
  const sphere = b.addSurface({ kind: 'sphere', position: { ...XY, origin: [9, 0, 0] }, radius: 1 });
  const flat = b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges: forward(es) }] }), ball = b.addFace({ surface: sphere, sameSense: true, loops: [] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: b.addShell({ kind: 'closed', id: 7,
    faces: [{ face: flat, sense: true }, { face: ball, sense: true }] }), sense: true }] }) });
  const d = b.finish();
  const shells = () => Array.from({ length: rowCount(d, 'shell') }, (_, k) => decode.shell(d, k));
  // (The second piece a copy of shell 7: a fresh id.)
  assert.deepEqual(shells().map((s) => [s.kind, s.declared, s.id]), [['open', 'closed', 7],
    ['closed', 'closed', 15]]);
  sameBytes(d, rebuilt(d));
});

test('rule 8: a shell the source calls closed isn\'t merged with an open one it shares an edge with', () => {
  const b = new BrepBuilder();
  const { es, plane } = square(b);
  const turned = es.map((edge) => ({ edge, orientation: 'reversed' as const })).reverse();
  const top = b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges: forward(es) }] });
  const bottom = b.addFace({ surface: plane, sameSense: false, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges: turned }] });
  const flap = b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges: forward(es) }] });
  const shell = (kind: 'closed' | 'open', faces: number[]) => b.addShell({ kind, faces: faces.map((face) => ({ face,
    sense: true })) });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell('closed', [top, bottom]),
    sense: true }, { ref: shell('open', [flap]), sense: true }] }) });
  const d = b.finish();
  assert.deepEqual(Array.from({ length: rowCount(d, 'shell') }, (_, k) => decode.shell(d, k)).map((x) => [x.kind,
    x.faces.length]), [['closed', 2], ['open', 1]]);
});

test('validateBrep: a body\'s open shells sharing an edge (they\'d be one)', () => {
  const b = new BrepBuilder();
  const { es, plane } = square(b);
  // (Two faces sharing one edge, an open shell; their loops left unclosed, which validation says too.)
  const f = [0, 1].map((k) => b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer',
    sense: true, coedges: k === 0 ? forward(es.slice(0, 2)) : [{ edge: es[1]!, orientation: 'reversed' },
      { edge: es[2]!, orientation: 'forward' }] }] }));
  const apart = square(b, 5, 100);
  const g = b.addFace({ surface: apart.plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges: forward(apart.es) }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
    faces: [...f, g].map((face) => ({ face, sense: true })) }), sense: true }] }) });
  const d = b.finish();
  // Its two shells (the pair, the square apart): the square swapped with one of the pair, they share edges.
  assert.equal(rowCount(d, 'shell'), 2);
  const copy = openBrep(d.buffer.slice(0));
  [copy.faceUse.face[1], copy.faceUse.face[2]] = [copy.faceUse.face[2]!, copy.faceUse.face[1]!];
  assert.ok(validateBrep(copy).some((v) => brepHasCode(v, 'brep.shellsShare') && v.data.row === 0
    && isDeepStrictEqual(v.data.shells, [0, 1])),
    JSON.stringify(validateBrep(copy)));
});

test('fresh ids: the builder\'s face copies and a bake\'s copies never share one', () => {
  const b = new BrepBuilder();
  const { es, plane } = square(b, 0, 0);
  const f = b.addFace({ surface: plane, sameSense: true, id: 30, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges: forward(es) }] });
  for (const sense of [true, false]) {
    const it = b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
      faces: [{ face: f, sense }] }), sense: true }] }) });
    if (sense) b.addItem({ kind: 'instance', ref: it, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 5, 0, 0], id: 90 });
  }
  const d = b.finish();
  assert.deepEqual(validateBrep(d), []);
  const ids = Array.from({ length: rowCount(d, 'copy') }, (_, k) => decode.copy(d, k).id);
  assert.equal(new Set(ids).size, ids.length);
  // From a first fresh id given: the same.
  const c = new BrepBuilder({}, { firstFreshId: 1000 });
  const s = square(c, 0, 0);
  const h = c.addFace({ surface: s.plane, sameSense: true, id: 30, loops: [{ kind: 'edge', bound: 'outer',
    sense: true, coedges: forward(s.es) }] });
  for (const sense of [true, false]) {
    const it = c.addItem({ kind: 'body', ref: c.addBody({ kind: 'sheet', members: [{ ref: c.addShell({ kind: 'open',
      faces: [{ face: h, sense }] }), sense: true }] }) });
    if (sense) c.addItem({ kind: 'instance', ref: it, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 5, 0, 0], id: 90 });
  }
  const e = c.finish();
  assert.deepEqual(validateBrep(e), []);
  const eids = Array.from({ length: rowCount(e, 'copy') }, (_, k) => decode.copy(e, k).id);
  assert.ok(eids.every((x) => x >= 1000) && new Set(eids).size === eids.length, `${eids}`);
});

test('rule 4: an edge with both vertices on a trimmed curve is on its basis, turned where the trim runs against it',
  () => {
  const b = new BrepBuilder();
  const { vs, plane } = square(b);
  const line = b.addCurve({ kind: 'line', point: [0, 0, 0], direction: [1, 0, 0], magnitude: 1, id: 5 });
  const back = b.addCurve({ kind: 'trimmed', basis: line, trim1: { parameter: 1 }, trim2: { parameter: 0 },
    sense: false, preference: 'parameter' });
  const twice = b.addCurve({ kind: 'trimmed', basis: back, trim1: { parameter: 1 }, trim2: { parameter: 0 },
    sense: true, preference: 'parameter' });
  const e = [b.addEdge({ curve: back, start: vs[1]!, end: vs[0]!, sameSense: true, range: [1, 0] }),
    b.addEdge({ curve: twice, start: vs[1]!, end: vs[0]!, sameSense: true }),
    b.addEdge({ curve: back, sameSense: true })];
  b.addItem({ kind: 'face', ref: b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge',
    bound: 'outer', sense: true, coedges: [{ edge: e[0]!, orientation: 'forward' }, { edge: e[1]!,
      orientation: 'reversed' }] }, { kind: 'edge', bound: 'inner', sense: true, coedges: [{ edge: e[2]!,
      orientation: 'forward' }] }] }) });
  const d = b.finish();
  assert.deepEqual(errors(d), []);
  // The range stays (the trim's parameters are the basis's); without one, the trim's, from start to end; an edge
  // without vertices keeps its trim, its bound.
  assert.deepEqual(noId(decode.edge(d, e[0]!)), { curve: line, start: vs[1], end: vs[0], sameSense: false,
    range: [1, 0] });
  assert.deepEqual(noId(decode.edge(d, e[1]!)), { curve: line, start: vs[1], end: vs[0], sameSense: false,
    range: [1, 0] });
  assert.deepEqual(noId(decode.edge(d, e[2]!)), { curve: back, sameSense: true });
});

test('rule 4 for p-curves: a use of an edge with both vertices whose trimmed p-curve runs over the edge\'s range has '
  + 'its basis instead, the trim\'s parameters its range from the edge\'s start (a range given kept); a trim over '
  + 'other parameters, of an edge without a range or without both vertices kept', () => {
  const b = new BrepBuilder();
  const { vs, es, plane } = square(b, 0, 0, true);
  // The bottom side's p-curve (u, v) = (t, 0), a trim of it, and a trim of that against its sense; the second face's
  // segment, an edge without vertices, on a trim of its own.
  const line = b.addCurve({ kind: 'line', point: [0, 0], direction: [1, 0], magnitude: 1 });
  const trim = b.addCurve({ kind: 'trimmed', basis: line, trim1: { parameter: 0 }, trim2: { parameter: 1 },
    sense: true, preference: 'parameter' });
  const twice = b.addCurve({ kind: 'trimmed', basis: trim, trim1: { parameter: 1 }, trim2: { parameter: 0 },
    sense: false, preference: 'parameter' });
  const loose = b.addCurve({ kind: 'trimmed', basis: b.addCurve({ kind: 'line', point: [0, 2], direction: [1, 0],
    magnitude: 1 }), trim1: { parameter: 0 }, trim2: { parameter: 1 }, sense: true, preference: 'parameter' });
  const segment = b.addEdge({ curve: b.addCurve({ kind: 'trimmed', basis: b.addCurve({ kind: 'line',
    point: [0, 2, 0], direction: [1, 0, 0], magnitude: 1 }), trim1: { parameter: 0 }, trim2: { parameter: 1 },
  sense: true, preference: 'parameter' }), sameSense: true });
  const coedges = forward(es);
  coedges[0] = { ...coedges[0]!, pcurve: trim };
  coedges[1] = { ...coedges[1]!, pcurve: trim, range: [0.25, 0.75] };
  coedges[2] = { ...coedges[2]!, pcurve: twice };
  const f = b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true,
    coedges }] });
  const g = b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'unknown', sense: true,
    coedges: [{ edge: segment, orientation: 'forward', pcurve: loose }] }] });
  // A third face's edge with its start vertex only.
  const half = b.addCurve({ kind: 'trimmed', basis: b.addCurve({ kind: 'line', point: [0, 3], direction: [1, 0],
    magnitude: 1 }), trim1: { parameter: 0 }, trim2: { parameter: 1 }, sense: true, preference: 'parameter' });
  const h = b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'unknown', sense: true,
    coedges: [{ edge: b.addEdge({ curve: b.addCurve({ kind: 'line', point: [0, 0, 0], direction: [0, 0, 1],
      magnitude: 1 }), start: vs[0]!, sameSense: true }), orientation: 'forward', pcurve: half }] }] });
  // A fourth face's edge from (1, 0) to (0, 0) against its curve, its use's p-curve the bottom side's trim: the range
  // from the edge's start, (1, 0), at 1.
  const back = b.addEdge({ curve: b.addCurve({ kind: 'line', point: [0, 0, 0], direction: [1, 0, 0], magnitude: 1 }),
    start: vs[1]!, end: vs[0]!, sameSense: false, range: [1, 0] });
  // Edges as the bottom side's, their uses on its trim: one over [0, 2] (a p-curve parameterized otherwise than its
  // edge, as trj4_k1_geo-pe-203's lines over [0, 1] on arcs over [0, 1.16]; one from another start), one without a
  // range, one over its edge's but for rounding.
  const other = (range?: [number, number]) => b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge',
    bound: 'unknown', sense: true, coedges: [{ edge: b.addEdge({ curve: b.addCurve({ kind: 'line',
      point: [0, 0, 0], direction: [0.5, 0, 0], magnitude: 1 }), start: vs[0]!, end: vs[1]!, sameSense: true,
    ...(range ? { range } : {}) }), orientation: 'forward', pcurve: trim }] }] });
  const longer = other([0, 2]), shifted = other([-1, 1]), bare = other(), near = other([0, 1 + 4e-16]);
  const k = b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'unknown', sense: true,
    coedges: [{ edge: back, orientation: 'forward', pcurve: trim }] }] });
  // A fifth's from (1, 0) to (0, 0) along its curve, a trim of a line against its sense, so rule 4 turns its sense;
  // its use's p-curve runs as that trim does, from (1, 0): the range from the edge's start at 1 still.
  const along = b.addEdge({ curve: b.addCurve({ kind: 'trimmed', basis: b.addCurve({ kind: 'line', point: [0, 0, 0],
    direction: [1, 0, 0], magnitude: 1 }), trim1: { parameter: 1 }, trim2: { parameter: 0 }, sense: false,
  preference: 'parameter' }), start: vs[1]!, end: vs[0]!, sameSense: true });
  const against = b.addCurve({ kind: 'trimmed', basis: line, trim1: { parameter: 1 }, trim2: { parameter: 0 },
    sense: false, preference: 'parameter' });
  const j = b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'unknown', sense: true,
    coedges: [{ edge: along, orientation: 'forward', pcurve: against }] }] });
  b.addItem({ kind: 'face', ref: f });
  b.addItem({ kind: 'face', ref: g });
  b.addItem({ kind: 'face', ref: h });
  b.addItem({ kind: 'face', ref: k });
  b.addItem({ kind: 'face', ref: j });
  b.addItem({ kind: 'face', ref: longer });
  b.addItem({ kind: 'face', ref: bare });
  b.addItem({ kind: 'face', ref: near });
  b.addItem({ kind: 'face', ref: shifted });
  const d = b.finish();
  const uses = (face: number) => {
    const l = decode.face(d, face).loops[0]!;
    return l.kind === 'edge' ? l.coedges.map((c) => [c.pcurve, c.range]) : [];
  };
  // (The trim of a trim against its sense runs against the line, from 1 to 0, so not over its edge's 0 to 1: kept.)
  assert.deepEqual(uses(f), [[line, [0, 1]], [line, [0.25, 0.75]], [twice, undefined], [undefined, undefined]]);
  assert.deepEqual(uses(longer), [[trim, undefined]]);
  assert.deepEqual(uses(shifted), [[trim, undefined]]);
  assert.deepEqual(uses(bare), [[trim, undefined]]);
  // Within rounding of the edge's: its basis.
  assert.deepEqual(uses(near), [[line, [0, 1]]]);
  assert.deepEqual(uses(g), [[loose, undefined]]);
  assert.deepEqual(uses(h), [[half, undefined]]);
  assert.deepEqual(uses(k), [[line, [1, 0]]]);
  assert.deepEqual(decode.edge(d, along).sameSense, false);
  assert.deepEqual(uses(j), [[line, [1, 0]]]);
});

test('rule 5: a face with loops on a rectangular trim is on its basis; a trim reversing a direction, or a face '
  + 'without loops, kept', () => {
  const b = new BrepBuilder();
  const { es, plane } = square(b);
  const trim = (uSense: boolean) => b.addSurface({ kind: 'rectangularTrimmed', basis: plane, u1: 0, u2: 1, v1: 0,
    v2: 1, uSense, vSense: true });
  const kept = trim(true), against = trim(false);
  const twice = b.addSurface({ kind: 'rectangularTrimmed', basis: kept, u1: 0, u2: 1, v1: 0, v2: 1, uSense: true,
    vSense: true });
  const loops = (): Loop[] => [{ kind: 'edge', bound: 'outer', sense: true, coedges: forward(es) }];
  for (const surface of [kept, twice, against]) b.addItem({ kind: 'face', ref: b.addFace({ surface, sameSense: true,
    loops: loops() }) });
  b.addItem({ kind: 'face', ref: b.addFace({ surface: kept, sameSense: true, loops: [] }) });
  // A face on the trim used both ways: its copy on the basis too.
  const both = b.addFace({ surface: kept, sameSense: true, loops: loops() });
  for (const sense of [true, false]) {
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: b.addShell({ kind: 'open',
      faces: [{ face: both, sense }] }), sense: true }] }) });
  }
  const d = b.finish();
  assert.deepEqual(Array.from({ length: 6 }, (_, k) => decode.face(d, k).surface),
    [plane, plane, against, kept, plane, plane]);
});

/** A B-spline's point at t, by the Cox-de Boor recursion over its flat knots (rational: weights). */
function deBoor(p: number, u: number[], poles: number[][], t: number, w?: number[]): number[] {
  const N = (i: number, k: number): number => {
    if (k === 0) {
      // The last nonempty span closed on the right, so the range's end evaluates.
      const last = u.findLastIndex((x) => x < u[u.length - 1]!);
      return (u[i]! <= t && t < u[i + 1]!) || (i === last && t === u[i + 1]) ? 1 : 0;
    }
    const a = u[i + k]! > u[i]! ? (t - u[i]!) / (u[i + k]! - u[i]!) * N(i, k - 1) : 0;
    const z = u[i + k + 1]! > u[i + 1]! ? (u[i + k + 1]! - t) / (u[i + k + 1]! - u[i + 1]!) * N(i + 1, k - 1) : 0;
    return a + z;
  };
  const out = poles[0]!.map(() => 0);
  let den = 0;
  poles.forEach((q, i) => {
    const n = N(i, p) * (w ? w[i]! : 1);
    den += n;
    q.forEach((x, j) => { out[j]! += n * x; });
  });
  return out.map((x) => x / den);
}

test('rule 6: an unclamped B-spline clamped to its valid range, the same curve or surface there', () => {
  const b = new BrepBuilder();
  // A degree 1 curve on uniform knots 0..4: valid on [1, 3], its poles already the points there.
  const lin = b.addCurve({ kind: 'bspline', degree: 1, knots: [0, 1, 2, 3, 4], multiplicities: [1, 1, 1, 1, 1],
    poles: [[0, 0, 0], [1, 2, 0], [3, 1, 0]], closed: false, selfIntersect: false, form: 'unspecified' });
  // A rational cubic on uniform knots, and one already clamped at one end.
  const poles = [[0, 0, 0], [1, 2, 0], [3, 2, 1], [4, 0, 0], [5, -1, 2], [7, 0, 1]];
  const weights = [1, 0.5, 2, 1, 0.7, 1.3];
  const flat = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  const cubic = b.addCurve({ kind: 'bspline', degree: 3, knots: flat, multiplicities: flat.map(() => 1), poles,
    weights, closed: false, selfIntersect: false, form: 'unspecified' });
  const half = b.addCurve({ kind: 'bspline', degree: 3, knots: [0, 1, 2, 3, 4, 5], multiplicities: [4, 1, 1, 1, 1, 1],
    poles: poles.slice(0, 5), closed: false, selfIntersect: false, form: 'unspecified' });
  const s = b.addSurface({ kind: 'bspline', uDegree: 2, vDegree: 1, uKnots: [0, 1, 2, 3, 4, 5, 6],
    vKnots: [0, 1], uMultiplicities: [1, 1, 1, 1, 1, 1, 1], vMultiplicities: [2, 2],
    poles: [0, 1, 2, 3].map((i) => [0, 1].map((j) => [i, j, (i * 7 + j * 3) % 4])), uClosed: false, vClosed: false,
    selfIntersect: false, form: 'unspecified' });
  // A surface unclamped in v only, and a curve whose knots don't fit its poles (left as given, validation's to say).
  const sv = b.addSurface({ kind: 'bspline', uDegree: 1, vDegree: 2, uKnots: [0, 1], vKnots: [0, 1, 2, 3, 4, 5, 6],
    uMultiplicities: [2, 2], vMultiplicities: [1, 1, 1, 1, 1, 1, 1],
    poles: [0, 1].map((i) => [0, 1, 2, 3].map((j) => [i, j, (i * 3 + j * 7) % 4])), uClosed: false, vClosed: false,
    selfIntersect: false, form: 'unspecified' });
  const bad = b.addCurve({ kind: 'bspline', degree: 1, knots: [0, 1, 2, 3, 4, 5], multiplicities: [1, 1, 1, 1, 1, 1],
    poles: [[0, 0, 0], [1, 0, 0], [2, 0, 0]], closed: false, selfIntersect: false, form: 'unspecified' });
  keepCurves(b, [lin, cubic, half, bad].map((row) => ({ row, dim: 3 })));
  const d = b.finish();
  // (Valid, but for the curve given so: knots and poles fit.)
  assert.deepEqual(errors(d).map((x) => brepHasCode(x, 'brep.geometry') ? [x.data.table, x.data.row, x.data.kind]
    : x.code), [['curve', bad, 'bspline']]);
  const cb = decode.curve(d, bad);
  assert.ok(cb.kind === 'bspline');
  assert.deepEqual([cb.knots, cb.multiplicities], [[0, 1, 2, 3, 4, 5], [1, 1, 1, 1, 1, 1]]);
  const y = decode.surface(d, sv);
  assert.ok(y.kind === 'bspline');
  assert.deepEqual([y.uKnots, y.uMultiplicities, y.vKnots, y.vMultiplicities, y.poles.length, y.poles[0]!.length],
    [[0, 1], [2, 2], [2, 3, 4], [3, 1, 3], 2, 4]);
  const c0 = decode.curve(d, lin);
  assert.ok(c0.kind === 'bspline');
  assert.deepEqual([c0.knots, c0.multiplicities, c0.poles], [[1, 2, 3], [2, 1, 2], [[0, 0, 0], [1, 2, 0], [3, 1, 0]]]);
  const near = (a: number[], z: number[]) => Math.hypot(...a.map((x, i) => x - z[i]!)) < 1e-12;
  for (const [k, given] of [[cubic, { u: flat, poles, weights }], [half, { u: [0, 0, 0, 0, 1, 2, 3, 4, 5],
    poles: poles.slice(0, 5) }]] as const) {
    const c = decode.curve(d, k);
    assert.ok(c.kind === 'bspline');
    assert.deepEqual([c.multiplicities[0], c.multiplicities.at(-1)], [4, 4]);
    const u = c.knots.flatMap((x, i) => Array<number>(c.multiplicities[i]!).fill(x));
    const [a, z] = [u[0]!, u.at(-1)!];
    assert.deepEqual([a, z], k === cubic ? [3, 6] : [0, 2]);
    for (let i = 0; i <= 30; i++) {
      const t = a + (z - a) * i / 30;
      assert.ok(near(deBoor(3, u, c.poles, t, c.weights), deBoor(3, [...given.u], given.poles.map((x) => [...x]), t,
        'weights' in given ? [...given.weights] : undefined)), `curve ${k} at ${t}`);
    }
  }
  const x = decode.surface(d, s);
  assert.ok(x.kind === 'bspline');
  assert.deepEqual([x.uKnots, x.uMultiplicities, x.vKnots, x.vMultiplicities], [[2, 3, 4], [3, 1, 3], [0, 1], [2, 2]]);
  const uf = [2, 2, 2, 3, 4, 4, 4], given = [0, 1, 2, 3, 4, 5, 6];
  for (let i = 0; i <= 20; i++) {
    for (const v of [0, 0.4, 1]) {
      const t = 2 + 2 * i / 20;
      // (At v: each column's u curve's points, then the line between them.)
      const at = (pts: number[][][], knots: number[]) => {
        const cols = [0, 1].map((j) => deBoor(2, knots, pts.map((r) => r[j]!), t));
        return cols[0]!.map((c, k) => c * (1 - v) + cols[1]![k]! * v);
      };
      assert.ok(near(at(x.poles, uf), at([0, 1, 2, 3].map((r) => [0, 1].map((j) => [r, j, (r * 7 + j * 3) % 4])),
        given)), `surface at ${t}, ${v}`);
    }
  }
});

test('rule 10: a curve-bounded face\'s segments joined where their ends meet within the uncertainty, a vertex between '
  + 'them; their trims unwrapped to ranges', () => {
  const b = new BrepBuilder({ uncertainty: 0.01 });
  const plane = b.addSurface({ kind: 'plane', position: XY });
  // (A line from p, parameter 1 at q.)
  const line = (p: number[], q: number[]) => {
    const v = q.map((x, j) => x - p[j]!), n = Math.hypot(...v);
    return b.addCurve({ kind: 'line', point: p, direction: v.map((x) => x / n), magnitude: n });
  };
  const trim = (c: number, t1: number, t2: number, sense = true) => b.addCurve({ kind: 'trimmed', basis: c,
    trim1: { parameter: t1 }, trim2: { parameter: t2 }, sense, preference: 'parameter' });
  // A triangle of three segments: the second trimmed against its line and used reversed, the third 0.004 short of
  // the first's start.
  const s0 = trim(line([0, 0, 0], [1, 0, 0]), 0, 1), s1 = trim(line([1, 0, 0], [0, 1, 0]), 1, 0, false);
  const s2 = trim(line([0, 1, 0], [0, 0, 0]), 0, 0.996);
  const e = [s0, s1, s2].map((curve, k) => b.addEdge({ curve, sameSense: true, id: 10 + k }));
  b.addItem({ kind: 'face', ref: b.addFace({ surface: plane, sameSense: true, id: 20, loops: [{ kind: 'edge',
    bound: 'outer', sense: true, coedges: [{ edge: e[0]!, orientation: 'forward' }, { edge: e[1]!,
      orientation: 'reversed' }, { edge: e[2]!, orientation: 'forward' }] }] }) });
  // A circle of one segment, the loop's ends one point.
  const circle = b.addCurve({ kind: 'circle', position: { ...XY, origin: [5, 0, 0] }, radius: 1 });
  const ring = b.addEdge({ curve: trim(circle, 0, 2 * Math.PI), sameSense: true });
  b.addItem({ kind: 'face', ref: b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge',
    bound: 'outer', sense: true, coedges: [{ edge: ring, orientation: 'forward' }] }] }) });
  const d = b.finish();
  assert.deepEqual(errors(d), []);
  assert.deepEqual(b.diagnostics, []);
  const ed = e.map((k) => decode.edge(d, k)), pt = (v: number | undefined) => decode.vertex(d, v!);
  // Corners: (1, 0, 0) where 0 meets 1 (exactly), (0, 1, 0) where 1 meets 2, the midpoint of (0, 0.004, 0) and
  // (0, 0, 0) where 2 meets 0, its tolerance the gap.
  assert.deepEqual([pt(ed[0]!.end).point, pt(ed[0]!.end).tolerance], [[1, 0, 0], undefined]);
  assert.deepEqual([ed[0]!.start, ed[1]!.end, ed[1]!.start, ed[2]!.start, ed[2]!.end],
    [ed[2]!.end, ed[0]!.end, ed[2]!.start, ed[1]!.start, ed[0]!.start]);
  const c = pt(ed[0]!.start);
  assert.ok(Math.abs(c.point[1]! - 0.002) < 1e-15 && Math.abs(c.tolerance! - 0.004) < 1e-15, JSON.stringify(c));
  // On their lines now, ranges from the trims: the second against its line, from 1 to 0; ids kept.
  assert.deepEqual(ed.map((x) => [decode.curve(d, x.curve!).kind, x.sameSense, x.range, x.id]), [
    ['line', true, [0, 1], 10], ['line', false, [1, 0], 11], ['line', true, [0, 0.996], 12]]);
  const r = decode.edge(d, ring);
  assert.deepEqual([r.start === r.end, decode.curve(d, r.curve!).kind, r.range], [true, 'circle', [0, 2 * Math.PI]]);
  sameBytes(d, rebuilt(d));
});

test('rule 10: segments farther apart than the uncertainty, of no ends of their own, or bounding a face whose loops '
  + 'are all inner: left as they are, said (but the last)', () => {
  const b = new BrepBuilder({ uncertainty: 0.001 });
  const plane = b.addSurface({ kind: 'plane', position: XY });
  const seg = (p: number[], q: number[], bounded = true) => {
    const l = b.addCurve({ kind: 'line', point: p, direction: q.map((x, j) => x - p[j]!), magnitude: 1 });
    return b.addEdge({ curve: bounded ? b.addCurve({ kind: 'trimmed', basis: l, trim1: { parameter: 0 },
      trim2: { parameter: 1 }, sense: true, preference: 'parameter' }) : l, sameSense: true });
  };
  const face = (es: number[], bound: 'outer' | 'inner', id: number) => b.addItem({ kind: 'face', ref: b.addFace({
    surface: plane, sameSense: true, id, loops: [{ kind: 'edge', bound, sense: true, coedges: forward(es) }] }) });
  face([seg([0, 0, 0], [1, 0, 0]), seg([1, 0, 0], [0, 0.002, 0])], 'outer', 1);
  face([seg([0, 0, 0], [1, 0, 0]), seg([1, 0, 0], [0, 0, 0], false)], 'outer', 2);
  face([seg([0, 0, 0], [1, 0, 0]), seg([1, 0, 0], [0, 0, 0])], 'inner', 3);
  const d = b.finish();
  for (let e = 0; e < rowCount(d, 'edge'); e++) assert.equal(decode.edge(d, e).start, undefined, `edge ${e}`);
  assert.deepEqual(b.diagnostics.map((x) => [x.severity, x.code, x.data]), [
    ['warning', 'brep.faceSegmentsApart', { id: 1 }], ['warning', 'brep.faceSegmentNoEnds', { id: 2 }]]);
});

test('rule 10 without an uncertainty: within the builder\'s joinTolerance (default 1e-6), scaled with a placed '
  + 'item', () => {
  // A unit square of four trimmed lines on z = 0, its fourth `gap` short of the first's start, as a face item at
  // `scale` (a transform's uniform scale, so the copy is baked).
  const vertices = (gap: number, options: { joinTolerance?: number }, scale = 1, uncertainty?: number) => {
    const b = new BrepBuilder(uncertainty === undefined ? {} : { uncertainty }, options);
    const plane = b.addSurface({ kind: 'plane', position: XY });
    const c = [[0, 0], [1, 0], [1, 1], [0, 1]], dir = [[1, 0], [0, 1], [-1, 0], [0, -1]];
    const es = [0, 1, 2, 3].map((k) => b.addEdge({ curve: b.addCurve({ kind: 'trimmed', basis: b.addCurve({
      kind: 'line', point: [...c[k]!, 0], direction: [...dir[k]!, 0], magnitude: 1 }), trim1: { parameter: 0 },
    trim2: { parameter: k === 3 ? 1 - gap : 1 }, sense: true, preference: 'parameter' }), sameSense: true }));
    const face = b.addFace({ surface: plane, sameSense: true, id: 1, loops: [{ kind: 'edge', bound: 'outer',
      sense: true, coedges: forward(es) }] });
    b.addItem({ kind: 'face', ref: face,
      ...(scale === 1 ? {} : { transform: [scale, 0, 0, 0, scale, 0, 0, 0, scale, 0, 0, 0] }) });
    const d = b.finish();
    assert.deepEqual(errors(d), []);
    return rowCount(d, 'vertex');
  };
  // The default: 5e-7 joined, 2e-6 not.
  assert.deepEqual([vertices(5e-7, {}), vertices(2e-6, {})], [4, 0]);
  // Given: 2e-6 joined within 1e-5, 2e-5 not; the part's uncertainty, where it has one, decides instead.
  assert.deepEqual([vertices(2e-6, { joinTolerance: 1e-5 }), vertices(2e-5, { joinTolerance: 1e-5 }),
    vertices(2e-6, { joinTolerance: 1e-5 }, 1, 1e-6)], [4, 0, 0]);
  // Baked at a tenth: 5e-6 apart against 2e-6 given, so 5e-7 against 2e-7 in the copy, still apart (unscaled, or
  // the default, would join the copy); joined where the source is.
  assert.deepEqual([vertices(5e-6, { joinTolerance: 2e-6 }, 0.1), vertices(5e-6, { joinTolerance: 1e-5 }, 0.1)],
    [0, 4]);
});

test('rule 10: an untrimmed segment joined takes the range its ends were taken at; a second pass the same', () => {
  const b = new BrepBuilder({ uncertainty: 0.01 });
  const plane = b.addSurface({ kind: 'plane', position: XY });
  // Two B-spline segments, untrimmed, knots from 2 to 5: across and back, the second ending 0.004 short.
  const spline = (p: number[], q: number[]) => b.addCurve({ kind: 'bspline', degree: 1, knots: [2, 5],
    multiplicities: [2, 2], poles: [p, q], form: 'unspecified', closed: false, selfIntersect: false });
  const es = [spline([0, 0, 0], [1, 0, 0]), spline([1, 0, 0], [0, 0.004, 0])].map((curve) => b.addEdge({ curve,
    sameSense: true }));
  b.addItem({ kind: 'face', ref: b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer',
    sense: true, coedges: forward(es) }] }) });
  const d = b.finish();
  assert.deepEqual(b.diagnostics, []);
  const ed = es.map((e) => decode.edge(d, e));
  assert.deepEqual(ed.map((e) => e.range), [[2, 5], [2, 5]]);
  // The corner between the second's end and the first's start: their midpoint, the ends where the ranges put them.
  assert.deepEqual(decode.vertex(d, ed[0]!.start!).point, [0, 0.002, 0]);
  // (Given again, the ends are the same and so is the vertex; a range found from the vertices would move them.)
  sameBytes(d, rebuilt(d));
});

test('rule 10: a segment with only a p-curve: its ends the p-curve\'s on the surface', () => {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const cyl = b.addSurface({ kind: 'cylinder', position: XY, radius: 2 });
  // On the cylinder, u along the circle, v up: a quarter turn at v = 0 and back down a line at u = pi/2... as one
  // closed loop: u from 0 to pi/2 at v = 0, then v 0 to 1, then back along u, then down.
  const p2 = (point: number[], direction: number[], magnitude: number) => b.addCurve({ kind: 'trimmed', basis:
    b.addCurve({ kind: 'line', point, direction, magnitude }), trim1: { parameter: 0 }, trim2: { parameter: 1 },
    sense: true, preference: 'parameter' });
  const pcs = [p2([0, 0], [1, 0], Math.PI / 2), p2([Math.PI / 2, 0], [0, 1], 1), p2([Math.PI / 2, 1], [-1, 0],
    Math.PI / 2), p2([0, 1], [0, -1], 1)];
  const es = pcs.map(() => b.addEdge({ sameSense: true }));
  b.addItem({ kind: 'face', ref: b.addFace({ surface: cyl, sameSense: true, loops: [{ kind: 'edge', bound: 'outer',
    sense: true, coedges: es.map((edge, k) => ({ edge, orientation: 'forward' as const, pcurve: pcs[k] })) }] }) });
  const d = b.finish();
  assert.deepEqual(b.diagnostics, []);
  const corners = es.map((e) => decode.vertex(d, decode.edge(d, e).start!).point.map((x) => +x.toFixed(12) + 0));
  assert.deepEqual(corners, [[2, 0, 0], [0, 2, 0], [0, 2, 1], [2, 0, 1]]);
  // Each use's range where the ends were taken (the edge has no curve of its own to range over).
  const loop = decode.face(d, 0).loops[0]!;
  assert.deepEqual(loop.kind === 'edge' && loop.coedges.map((c) => c.range), [[0, 1], [0, 1], [0, 1], [0, 1]]);
  assert.deepEqual(es.map((e) => decode.edge(d, e).range), [undefined, undefined, undefined, undefined]);
  sameBytes(d, rebuilt(d));
});

test('rule 8: a shell of faces without edges open on a plane, cylinder, cone or extrusion; else as its source '
  + 'says', () => {
  const sphere = { kind: 'sphere' as const, position: XY, radius: 1 };
  const plane = { kind: 'plane' as const, position: XY };
  const cases: [typeof sphere | typeof plane, 'closed' | 'open', 'closed' | 'open'][] = [
    [plane, 'closed', 'open'], [plane, 'open', 'open'], [sphere, 'closed', 'closed'], [sphere, 'open', 'open'],
    [{ kind: 'cylinder', position: XY, radius: 1 } as never, 'closed', 'open'],
    [{ kind: 'cone', position: XY, radius: 1, semiAngle: 0.3 } as never, 'closed', 'open'],
    [{ kind: 'torus', position: XY, majorRadius: 2, minorRadius: 1 } as never, 'closed', 'closed'],
  ];
  for (const [surface, declared, kind] of cases) {
    const b = new BrepBuilder();
    const face = b.addFace({ surface: b.addSurface(surface), sameSense: true, loops: [] });
    const shell = b.addShell({ kind: declared, faces: [{ face, sense: true }] });
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }] }) });
    const d = b.finish();
    assert.deepEqual([decode.shell(d, 0).kind, decode.shell(d, 0).declared], [kind, declared],
      `${surface.kind} ${declared}`);
  }
  // An extrusion's face of no edges too: its profile swept without end.
  const b = new BrepBuilder();
  const line = b.addCurve({ kind: 'line', point: [0, 0, 0], direction: [1, 0, 0], magnitude: 1 });
  const face = b.addFace({ surface: b.addSurface({ kind: 'extrusion', curve: line, direction: [0, 0, 1],
    magnitude: 1 } as never), sameSense: true, loops: [] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: b.addShell({ kind: 'closed',
    faces: [{ face, sense: true }] }), sense: true }] }) });
  assert.equal(decode.shell(b.finish(), 0).kind, 'open');
});

/**
 * A closed B-spline of degree 1 round the unit square from the origin (its junction), parameter k at corner k (0 to
 * 4), its vertices A at (0, 0.5) (3.5) and B at (0.5, 0) (0.5), and a line from B to A (parameter 0 at B).
 */
function closedSquare(b: BrepBuilder) {
  const curve = b.addCurve({ kind: 'bspline', degree: 1, knots: [0, 1, 2, 3, 4], multiplicities: [2, 1, 1, 1, 2],
    poles: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 0]], closed: true, selfIntersect: false,
    form: 'unspecified' });
  const A = b.addVertex({ point: [0, 0.5, 0] }), B = b.addVertex({ point: [0.5, 0, 0] });
  const line = b.addCurve({ kind: 'line', point: [0.5, 0, 0], direction: [-Math.SQRT1_2, Math.SQRT1_2, 0],
    magnitude: Math.SQRT1_2 });
  const back = b.addEdge({ curve: line, start: B, end: A, sameSense: true, range: [0, 1], id: 29 });
  const plane = b.addSurface({ kind: 'plane', position: XY });
  return { curve, A, B, back, plane };
}

test('rule 12: an edge running across a closed B-spline\'s junction split there, a vertex at the junction, the second '
  + 'half under a fresh id; its uses each two, in order, forward and reversed, their p-curves dropped; said; given '
  + 'without a range, the same', () => {
  for (const ranged of [true, false]) {
    const b = new BrepBuilder();
    const { curve, A, B, back, plane } = closedSquare(b);
    const e = b.addEdge({ curve, start: A, end: B, sameSense: true, id: 20, ...(ranged ? { range: [3.5, 0.5] } : {}) });
    const pc = b.addCurve({ kind: 'line', point: [0, 0.5], direction: [0, -1], magnitude: 1 });
    const f1 = b.addFace({ surface: plane, sameSense: true, id: 30, loops: [{ kind: 'edge', bound: 'outer',
      sense: true, coedges: [{ edge: e, orientation: 'forward', id: 41, pcurve: pc, range: [0, 1] },
        { edge: back, orientation: 'forward', id: 42 }] }] });
    const f2 = b.addFace({ surface: plane, sameSense: false, id: 31, loops: [{ kind: 'edge', bound: 'outer',
      sense: true, coedges: [{ edge: back, orientation: 'reversed', id: 43 },
        { edge: e, orientation: 'reversed', id: 44 }] }] });
    for (const f of [f1, f2]) b.addItem({ kind: 'face', ref: f });
    const d = b.finish();
    assert.deepEqual(errors(d), []);
    assert.equal(rowCount(d, 'edge'), 3);
    assert.equal(rowCount(d, 'vertex'), 3);
    assert.deepEqual(decode.vertex(d, 2).point, [0, 0, 0]);
    assert.deepEqual(decode.edge(d, e), { curve, start: A, end: 2, sameSense: true, range: [3.5, 4], id: 20 });
    const second = decode.edge(d, 2);
    assert.deepEqual({ ...second, id: undefined }, { curve, start: 2, end: B, sameSense: true, range: [0, 0.5],
      id: undefined });
    const copies = Array.from({ length: rowCount(d, 'copy') }, (_, k) => decode.copy(d, k));
    const sourceOf = (id: number | undefined) => copies.find((c) => c.id === id)?.source;
    assert.equal(sourceOf(second.id), 20);
    // Face 1 uses it forward: the first half, then the second; face 2 reversed: the second half first.
    const l1 = decode.face(d, 0).loops[0]!, l2 = decode.face(d, 1).loops[0]!;
    assert.ok(l1.kind === 'edge' && l2.kind === 'edge');
    assert.deepEqual(l1.coedges.map((c) => [c.edge, c.orientation]), [[e, 'forward'], [2, 'forward'],
      [back, 'forward']]);
    assert.deepEqual(l2.coedges.map((c) => [c.edge, c.orientation]), [[back, 'reversed'], [2, 'reversed'],
      [e, 'reversed']]);
    assert.deepEqual([l1.coedges[0]!.id, sourceOf(l1.coedges[1]!.id)], [41, 41]);
    assert.deepEqual([l2.coedges[2]!.id, sourceOf(l2.coedges[1]!.id)], [44, 44]);
    for (const c of [l1.coedges[0]!, l1.coedges[1]!]) assert.deepEqual([c.pcurve, c.range], [undefined, undefined]);
    assert.deepEqual(b.diagnostics.map((x) => [x.severity, x.code, x.data]),
      [['warning', 'brep.edgeSplitAtJunction', { id: 20 }]]);
    sameBytes(d, rebuilt(d));
  }
});

test('rule 12: against the curve (sameSense false), the halves run down to its start and from its end', () => {
  const b = new BrepBuilder();
  const { curve, A, B, back, plane } = closedSquare(b);
  const e = b.addEdge({ curve, start: B, end: A, sameSense: false, range: [0.5, 3.5] });
  b.addItem({ kind: 'face', ref: b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer',
    sense: true, coedges: [{ edge: e, orientation: 'forward' }, { edge: back, orientation: 'reversed' }] }] }) });
  const d = b.finish();
  assert.deepEqual(errors(d), []);
  assert.deepEqual(noId(decode.edge(d, e)), { curve, start: B, end: 2, sameSense: false, range: [0.5, 0] });
  assert.deepEqual(noId(decode.edge(d, 2)), { curve, start: 2, end: A, sameSense: false, range: [4, 3.5] });
  const l = decode.face(d, 0).loops[0]!;
  assert.ok(l.kind === 'edge');
  assert.deepEqual(l.coedges.map((c) => [c.edge, c.orientation]), [[e, 'forward'], [2, 'forward'],
    [back, 'reversed']]);
  sameBytes(d, rebuilt(d));
});

test('rule 12: an edge ending at the junction is not split, its range written as the end it runs to; a periodic '
  + 'curve\'s range across its period left as given; a wire\'s edge split, both halves its members', () => {
  const b = new BrepBuilder();
  const { curve, A, B } = closedSquare(b);
  const J = b.addVertex({ point: [0, 0, 0] });
  const into = b.addEdge({ curve, start: A, end: J, sameSense: true, range: [3.5, 0] });
  const from = b.addEdge({ curve, start: J, end: B, sameSense: true, range: [4, 0.5] });
  const bare = b.addEdge({ curve, start: A, end: J, sameSense: true });
  const circle = b.addCurve({ kind: 'circle', position: XY, radius: 1 });
  const P = b.addVertex({ point: [Math.cos(5), Math.sin(5), 0] }), Q = b.addVertex({ point: [Math.cos(1),
    Math.sin(1), 0] });
  const arc = b.addEdge({ curve: circle, start: P, end: Q, sameSense: true, range: [5, 1] });
  const across = b.addEdge({ curve, start: A, end: B, sameSense: true, range: [3.5, 0.5] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'wire', members: [into, from, bare, arc, across].map((ref) =>
    ({ ref, sense: true })) }) });
  const d = b.finish();
  assert.deepEqual(errors(d), []);
  assert.equal(rowCount(d, 'edge'), 7);
  assert.deepEqual(decode.edge(d, into).range, [3.5, 4]);
  assert.deepEqual(decode.edge(d, from).range, [0, 0.5]);
  assert.equal(decode.edge(d, bare).range, undefined);
  assert.deepEqual(decode.edge(d, arc).range, [5, 1]);
  assert.deepEqual(decode.body(d, 0).members.map((m) => m.ref), [into, from, bare, arc, across, 6]);
  assert.equal(b.diagnostics.length, 1);
  sameBytes(d, rebuilt(d));
});

test('rule 4 for p-curves on an edge ending at a closed curve\'s junction: its use\'s trim measured against the '
  + 'edge\'s range as given, not as rule 12 writes it', () => {
  const b = new BrepBuilder();
  const { curve, A, plane } = closedSquare(b);
  const J = b.addVertex({ point: [0, 0, 0] });
  const into = b.addEdge({ curve, start: A, end: J, sameSense: true, range: [3.5, 0] });
  const line = b.addCurve({ kind: 'line', point: [0, 0], direction: [1, 0], magnitude: 1 });
  const down = b.addCurve({ kind: 'trimmed', basis: line, trim1: { parameter: 3.5 }, trim2: { parameter: 0 },
    sense: false, preference: 'parameter' });
  const f = b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'unknown', sense: true,
    coedges: [{ edge: into, orientation: 'forward', pcurve: down }] }] });
  b.addItem({ kind: 'face', ref: f });
  const d = b.finish();
  assert.deepEqual(decode.edge(d, into).range, [3.5, 4]);
  const l = decode.face(d, f).loops[0]!;
  assert.deepEqual(l.kind === 'edge' ? l.coedges.map((c) => [c.pcurve, c.range]) : [], [[line, [3.5, 0]]]);
});

test('rule 12: an edge with one vertex on the curve off its junction runs a whole turn from it: split at the '
  + 'junction, the vertex both halves\' other end, either sense, either side; its use two uses; said', () => {
  for (const [sameSense, at] of [[true, 3.5], [false, 3.5], [true, 0.5], [false, 0.5]] as const) {
    const b = new BrepBuilder();
    const { curve, A: A0, B: B0, plane } = closedSquare(b);
    const A = at === 3.5 ? A0 : B0;
    const e = b.addEdge({ curve, start: A, end: A, sameSense, id: 20 });
    b.addItem({ kind: 'face', ref: b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge',
      bound: 'outer', sense: true, coedges: [{ edge: e, orientation: 'forward', id: 41 }] }] }) });
    const d = b.finish();
    assert.deepEqual(errors(d), []);
    assert.equal(rowCount(d, 'edge'), 3);
    assert.deepEqual(decode.vertex(d, 2).point, [0, 0, 0]);
    assert.deepEqual(decode.edge(d, e), { curve, start: A, end: 2, sameSense, range: sameSense ? [at, 4] : [at, 0],
      id: 20 });
    assert.deepEqual({ ...decode.edge(d, 2), id: undefined }, { curve, start: 2, end: A, sameSense,
      range: sameSense ? [0, at] : [4, at], id: undefined });
    const l = decode.face(d, 0).loops[0]!;
    assert.ok(l.kind === 'edge');
    assert.deepEqual(l.coedges.map((c) => [c.edge, c.orientation]), [[e, 'forward'], [2, 'forward']]);
    assert.deepEqual(b.diagnostics.map((x) => [x.severity, x.code, x.data]),
      [['warning', 'brep.edgeSplitAtJunction', { id: 20 }]]);
    sameBytes(d, rebuilt(d));
  }
});

test('rule 12: an edge with one vertex is not split with its vertex at the junction (within the closing distance), '
  + 'off the curve, or with a range given; nor on a periodic curve', () => {
  const b = new BrepBuilder({ uncertainty: 1e-3 });
  const { curve, plane: _ } = closedSquare(b);
  const J = b.addVertex({ point: [5e-4, 5e-4, 0] }), off = b.addVertex({ point: [0.5, 0.5, 0] });
  const near = b.addVertex({ point: [0, 0.5 + 2e-3, 2e-3] }), A2 = b.addVertex({ point: [0, 0.5, 0] });
  const circle = b.addCurve({ kind: 'circle', position: XY, radius: 1 });
  const P = b.addVertex({ point: [0, 1, 0] });
  const edges = [b.addEdge({ curve, start: J, end: J, sameSense: true }),
    b.addEdge({ curve, start: off, end: off, sameSense: true }),
    b.addEdge({ curve, start: near, end: near, sameSense: false }),
    b.addEdge({ curve, start: A2, end: A2, sameSense: true, range: [3.5, 7.5] }),
    b.addEdge({ curve: circle, start: P, end: P, sameSense: true })];
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'wire', members: edges.map((ref) => ({ ref, sense: true })) }) });
  const d = b.finish();
  assert.equal(rowCount(d, 'edge'), 6);
  assert.deepEqual(b.diagnostics, []);
  for (const k of [0, 1, 2, 4]) assert.equal(decode.edge(d, edges[k]!).range, undefined);
  assert.deepEqual(decode.edge(d, edges[3]!).range, [3.5, 7.5]);
});

test('rule 12: a curve closed within the uncertainty: the junction\'s vertex between its ends, its tolerance their gap',
  () => {
  const gap = 4e-4, b = new BrepBuilder({ uncertainty: 1e-3 });
  const curve = b.addCurve({ kind: 'bspline', degree: 1, knots: [0, 1, 2, 3, 4], multiplicities: [2, 1, 1, 1, 2],
    poles: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, gap, 0]], closed: false, selfIntersect: false,
    form: 'unspecified' });
  const A = b.addVertex({ point: [0, 0.5, 0] }), B = b.addVertex({ point: [0.5, 0, 0] });
  const e = b.addEdge({ curve, start: A, end: B, sameSense: true, range: [3.5, 0.5] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'wire', members: [{ ref: e, sense: true }] }) });
  const d = b.finish();
  assert.equal(rowCount(d, 'edge'), 2);
  assert.deepEqual(noId(decode.vertex(d, 2)), { point: [0, gap / 2, 0], tolerance: gap });
  // Farther apart than the uncertainty: not closed, not split.
  const b2 = new BrepBuilder({ uncertainty: 1e-4 });
  const c2 = b2.addCurve({ kind: 'bspline', degree: 1, knots: [0, 1, 2, 3, 4], multiplicities: [2, 1, 1, 1, 2],
    poles: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, gap, 0]], closed: false, selfIntersect: false,
    form: 'unspecified' });
  const A2 = b2.addVertex({ point: [0, 0.5, 0] }), B2 = b2.addVertex({ point: [0.5, 0, 0] });
  const e2 = b2.addEdge({ curve: c2, start: A2, end: B2, sameSense: true, range: [3.5, 0.5] });
  b2.addItem({ kind: 'body', ref: b2.addBody({ kind: 'wire', members: [{ ref: e2, sense: true }] }) });
  assert.equal(rowCount(b2.finish(), 'edge'), 1);
  assert.deepEqual(b2.diagnostics, []);
});

test('rule 13: curves nothing references left out, the rest in order: the same bytes as the model built without '
  + 'them; curveRows maps addCurve\'s indices to the buffer\'s rows', () => {
  // One model through every kind of reference to a curve (an edge's, a use's p-curve, curve items, a trim's basis,
  // a composite's segment, an offset's basis, swept surfaces' curves and directrices), built with curves nothing
  // references among its own (a 2D line first, a 3D circle, a 2D B-spline, a 3D line, and a trimmed p-curve whose
  // use rule 4 points at its basis), and without.
  const make = (orphans: boolean) => {
    const b = new BrepBuilder({ uncertainty: 1e-6 });
    const kept: number[] = [], left: number[] = [];
    const orphan = (c: Curve) => { if (orphans) left.push(b.addCurve(c)); };
    const add = (c: Curve) => { const k = b.addCurve(c); kept.push(k); return k; };
    orphan({ kind: 'line', point: [5, 5], direction: [0, 1], magnitude: 2, id: 900 });
    const plane = b.addSurface({ kind: 'plane', position: XY, id: 50 });
    const [v0, v1] = [[0, 0, 0], [1, 0, 0]].map((point) => b.addVertex({ point }));
    const edge = b.addEdge({ curve: add({ kind: 'line', point: [0, 0, 0], direction: [1, 0, 0], magnitude: 1, id: 1 }),
      start: v0, end: v1, sameSense: true, range: [0, 1], id: 20 });
    orphan({ kind: 'circle', position: XY, radius: 7, id: 901 });
    const p = add({ kind: 'line', point: [0, 0], direction: [1, 0], magnitude: 1, id: 2 });
    let pcurve = p;
    if (orphans) {
      pcurve = b.addCurve({ kind: 'trimmed', basis: p, trim1: { parameter: 0 }, trim2: { parameter: 1 }, sense: true,
        preference: 'parameter', id: 904 });
      left.push(pcurve);
    }
    b.addItem({ kind: 'face', ref: b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge',
      bound: 'outer', sense: true, coedges: [{ edge, orientation: 'forward', pcurve, range: [0, 1] }] }], id: 30 }) });
    const basis = add({ kind: 'circle', position: XY, radius: 2, id: 3 });
    orphan({ kind: 'bspline', degree: 1, knots: [0, 1], multiplicities: [2, 2], poles: [[0, 0], [3, 1]],
      closed: false, selfIntersect: false, form: 'unspecified', id: 902 });
    b.addItem({ kind: 'curve', ref: add({ kind: 'trimmed', basis, trim1: { parameter: 0.5 }, trim2: { parameter: 2 },
      sense: true, preference: 'parameter', id: 4 }) });
    const seg = add({ kind: 'line', point: [0, 1, 0], direction: [0, 1, 0], magnitude: 3, id: 5 });
    orphan({ kind: 'circle', position: XY, radius: 8, id: 905 });
    const seg2 = add({ kind: 'line', point: [0, 4, 0], direction: [1, 0, 0], magnitude: 1, id: 13 });
    b.addItem({ kind: 'curve', ref: add({ kind: 'composite', segments: [{ curve: seg, sameSense: false,
      transition: 'continuous' }, { curve: seg2, sameSense: true, transition: 'discontinuous' }],
    selfIntersect: false, id: 6 }) });
    const base = add({ kind: 'line', point: [0, 0, 1], direction: [1, 0, 0], magnitude: 1, id: 7 });
    b.addSurface({ kind: 'extrusion', curve: add({ kind: 'offset', basis: base, distance: 0.5, selfIntersect: false,
      refDirection: [0, 0, 1], id: 8 }), direction: [0, 0, 1], magnitude: 1, id: 51 });
    const swept = add({ kind: 'circle', position: XY, radius: 0.5, id: 9 });
    orphan({ kind: 'line', point: [9, 9, 9], direction: [0, 0, 1], magnitude: 1, id: 903 });
    b.addSurface({ kind: 'curveSwept', curve: swept, directrix: add({ kind: 'line', point: [0, 0, 0],
      direction: [0, 1, 0], magnitude: 1, id: 10 }), referenceSurface: plane, id: 52 });
    const swept2 = add({ kind: 'circle', position: XY, radius: 0.25, id: 11 });
    b.addSurface({ kind: 'fixedReferenceSwept', curve: swept2, directrix: add({ kind: 'line', point: [0, 0, 0],
      direction: [1, 0, 0], magnitude: 2, id: 12 }), fixedReference: [0, 0, 1], id: 53 });
    // A surface nothing references: kept.
    b.addSurface({ kind: 'cylinder', position: XY, radius: 4, id: 54 });
    return { b, kept, left };
  };
  const a = make(true), z = make(false), da = a.b.finish(), dz = z.b.finish();
  assert.ok(Buffer.from(da.buffer).equals(Buffer.from(dz.buffer)));
  assert.deepEqual(Array.from(da.curve.id), [1, 2, 3, 4, 5, 13, 6, 7, 8, 9, 10, 11, 12]);
  assert.deepEqual(Array.from(da.surface.id), [50, 51, 52, 53, 54]);
  assert.equal(a.left.length, 6);
  // curveRows: each kept curve's row, in order; those left out -1; without any, every index its own row.
  for (const [row, k] of a.kept.entries()) assert.equal(a.b.curveRows![k], row);
  for (const k of a.left) assert.equal(a.b.curveRows![k], -1);
  assert.deepEqual(Array.from(z.b.curveRows!), z.kept);
  // The builder goes on: finished again, and again after another curve nothing references, the same bytes.
  assert.ok(Buffer.from(a.b.finish().buffer).equals(Buffer.from(dz.buffer)));
  const more = a.b.addCurve({ kind: 'circle', position: XY, radius: 9 });
  assert.ok(Buffer.from(a.b.finish().buffer).equals(Buffer.from(dz.buffer)));
  assert.equal(a.b.curveRows![more], -1);
});

test('rule 13 with transformed items: the bake leaves out what nothing references, and gives no curveRows', () => {
  const b = new BrepBuilder();
  b.addCurve({ kind: 'circle', position: XY, radius: 7, id: 901 });
  const line = b.addCurve({ kind: 'line', point: [0, 0, 0], direction: [1, 0, 0], magnitude: 1, id: 1 });
  b.addCurve({ kind: 'line', point: [5, 5], direction: [0, 1], magnitude: 2, id: 900 });
  b.addItem({ kind: 'curve', ref: line });
  b.finish();
  assert.deepEqual(Array.from(b.curveRows!), [-1, 0, -1]);
  b.addItem({ kind: 'curve', ref: line, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 3, 0, 0] });
  const d = b.finish();
  // The line drawn twice (as given and moved): its two copies, nothing else.
  assert.equal(rowCount(d, 'curve'), 2);
  assert.equal(b.curveRows, undefined);
});
