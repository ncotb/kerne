import assert from 'node:assert/strict';
import test from 'node:test';
import { analysisFor, BODY_KIND, BOUND, BrepBuilder, type BrepData, brepFromJson, brepToJson, FACING, FACING_FROM,
  ITEM_KIND, openAnalysis, ORIENTATION, rowCount, SHELL_KIND, writeBrep } from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { healFix } from '@ncotb/cad-scene';
import { grewFrom } from '../src/curves.ts';
import { healPart } from '../src/index.ts';
import { sewEdges } from '../src/fix/sew.ts';
import { turnFaces } from '../src/fix/shells.ts';
import { dataOf, fixErrors, freshIdsApart, healedAgain } from './util.ts';

const module = await init();

type P = [number, number, number];

/** A planar face on the given corners (counter-clockwise about `normal`), each edge and vertex its own. */
interface Quad {
  corners: P[];
  normal: P;
}

/** The six faces of the box [0, s]^3, each counter-clockwise seen from outside. */
function boxFaces(s = 10): Quad[] {
  return [
    { corners: [[0, 0, 0], [0, s, 0], [s, s, 0], [s, 0, 0]], normal: [0, 0, -1] },
    { corners: [[0, 0, s], [s, 0, s], [s, s, s], [0, s, s]], normal: [0, 0, 1] },
    { corners: [[0, 0, 0], [s, 0, 0], [s, 0, s], [0, 0, s]], normal: [0, -1, 0] },
    { corners: [[0, s, 0], [0, s, s], [s, s, s], [s, s, 0]], normal: [0, 1, 0] },
    { corners: [[0, 0, 0], [0, 0, s], [0, s, s], [0, s, 0]], normal: [-1, 0, 0] },
    { corners: [[s, 0, 0], [s, s, 0], [s, s, s], [s, 0, s]], normal: [1, 0, 0] },
  ];
}

interface Opts {
  /** How the faces are held: a sheet body each (the default), one sheet body of one shell per face, or loose. */
  hold?: 'bodies' | 'loose';
  /** Faces (indices) built inside out: their loop and normal both reversed. */
  inside?: number[];
  /**
   * An item naming each body (`hold` 'bodies') or each loose face ('loose'), and a loose point's after them (with
   * `copies`, a copy's).
   */
  items?: boolean;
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
function part(quads: Quad[], { hold = 'bodies', inside = [], items = false, copies = false, uncertainty = 0.01,
  shift = () => [0, 0, 0], lineShift = () => [0, 0, 0], spline = -1, holes = [], unbounded = [] }: Opts = {}):
  BrepData {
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
    } else if (items) b.addItem({ kind: 'face', ref: face, id: 8000 + k });
  });
  if (items) b.addItem({ kind: 'point', point: [1, 2, 3], id: 9000 });
  if (items && copies) b.addCopy({ id: 9000, source: 9500, path: [] });
  return b.finish();
}

/**
 * The box [0, s]^3 with its first five faces (boxFaces' order) in one sheet body's open shell, sharing their edges and
 * vertices, and its sixth loose on edges and vertices of its own, lying on the shell's open rim (face ids as part's);
 * with `items`, the lid's face item, then the body's.
 */
function openBoxAndLid(s = 10, items = false): BrepData {
  const b = new BrepBuilder({ uncertainty: 0.01 }), quads = boxFaces(s);
  const vertices = new Map<string, number>(), edges = new Map<string, { edge: number; from: string }>();
  const key = (p: P) => p.join(',');
  const lid = new Map<string, number>();
  const vertex = (p: P, own: boolean) => {
    const m = own ? lid : vertices;
    if (!m.has(key(p))) m.set(key(p), b.addVertex({ point: p }));
    return m.get(key(p))!;
  };
  const faces = quads.map((q, k) => {
    const own = k === 5, cs = q.corners;
    const x0 = cs[1]!.map((x, i) => x - cs[0]![i]!), l0 = Math.hypot(...x0);
    const surface = b.addSurface({ kind: 'plane', position: { origin: cs[0]!, axis: q.normal,
      xDir: x0.map((x) => x / l0) as P } });
    const coedges = cs.map((p, i) => {
      const r = cs[(i + 1) % cs.length]!, pair = [key(p), key(r)].sort().join('|');
      const shared = own ? undefined : edges.get(pair);
      if (shared) {
        return { edge: shared.edge, orientation: shared.from === key(p) ? 'forward' as const : 'reversed' as const };
      }
      const d = r.map((x, j) => x - p[j]!), l = Math.hypot(...d);
      const edge = b.addEdge({ curve: b.addCurve({ kind: 'line', point: p, direction: d.map((x) => x / l) as P,
        magnitude: 1 }), range: [0, l], start: vertex(p, own), end: vertex(r, own), sameSense: true,
      id: 100 * (k + 1) + i + 1 });
      if (!own) edges.set(pair, { edge, from: key(p) });
      return { edge, orientation: 'forward' as const };
    });
    return b.addFace({ surface, sameSense: true, id: 100 * (k + 1),
      loops: [{ kind: 'edge', bound: 'outer', coedges }] });
  });
  const body = b.addBody({ kind: 'sheet', id: 1000, members: [{ ref: b.addShell({ kind: 'open',
    faces: faces.slice(0, 5).map((face) => ({ face, sense: true })) }), sense: true }] });
  if (items) {
    b.addItem({ kind: 'face', ref: faces[5]!, id: 7000 });
    b.addItem({ kind: 'body', ref: body, id: 7001 });
  }
  return b.finish();
}

/** Each edge's uses (rows of d): how many, and whether two run opposite ways. */
function uses(d: BrepData): { counts: number[]; opposite: boolean[] } {
  const counts = new Array<number>(rowCount(d, 'edge')).fill(0), first = new Array<number>(counts.length).fill(-1);
  const opposite = new Array<boolean>(counts.length).fill(false);
  for (let c = 0; c < rowCount(d, 'coedge'); c++) {
    const e = d.coedge.edge[c]!, o = d.coedge.orientation[c]!;
    if (counts[e]!++ === 1) opposite[e] = o !== first[e];
    else first[e] = o;
  }
  return { counts, opposite };
}

test('edgeSew: a box of six sheet bodies, one face each, sewn into one closed shell, a solid', () => {
  const d = part(boxFaces());
  assert.equal(rowCount(d, 'body'), 6);
  const r = sewEdges(module, d)!;
  assert.ok(r);
  // Twelve box edges, each two faces' own edges lying on each other.
  assert.equal(r.sewn.length, 12);
  assert.deepEqual(r.unsewn, []);
  assert.deepEqual(r.apart, []);
  assert.deepEqual(r.joined, [{ body: 20000, bodies: [20001, 20002, 20003, 20004, 20005] }]);
  assert.deepEqual(r.made, []);
  assert.equal(r.shells, 1);
  assert.equal(r.closed, 1);
  assert.equal(r.solids, 1);
  const m = r.model;
  assert.deepEqual(fixErrors(m), []);
  assert.equal(rowCount(m, 'edge'), 12);
  assert.equal(rowCount(m, 'vertex'), 8);
  assert.equal(rowCount(m, 'body'), 1);
  assert.equal(m.body.kind[0], BODY_KIND.solid);
  assert.equal(m.body.id[0], 20000);
  assert.equal(rowCount(m, 'shell'), 1);
  assert.equal(m.shell.kind[0], SHELL_KIND.closed);
  assert.equal(m.shell.count[0], 6);
  const u = uses(m);
  assert.ok(u.counts.every((n) => n === 2));
  assert.ok(u.opposite.every((x) => x));
  // The kept edge of each pair is the lower row; the sewn ones' rows say they're gone.
  for (const s of r.sewn) assert.ok(s.edge < s.other);
  assert.equal(new Set(r.edgeFrom).size, 12);
});

test('edgeSew: loose faces it connects given a shell and a sheet body of their own, a solid where it closes', () => {
  const r = sewEdges(module, part(boxFaces(), { hold: 'loose' }))!;
  assert.equal(r.sewn.length, 12);
  assert.deepEqual(r.joined, []);
  assert.deepEqual(r.made, [[100, 200, 300, 400, 500, 600]]);
  assert.equal(r.solids, 1);
  assert.equal(rowCount(r.model, 'body'), 1);
  assert.equal(r.model.body.kind[0], BODY_KIND.solid);
  // Its new body and shell without ids, for healing's exit to give.
  assert.equal(r.model.body.id[0], 0);
  assert.equal(r.model.shell.id[0], 0);
});

test('edgeSew in healPart: its shells in the order their bodies use them, as the builder writes them (canonical: a '
  + 'JSON round trip gives the healed model back)', async () => {
  // (The box's six sheet bodies joined into the first; a seventh face far off, its body after them, left as it is.)
  const far: Quad = { corners: [[50, 0, 0], [60, 0, 0], [60, 10, 0], [50, 10, 0]], normal: [0, 0, 1] };
  const m = (await healPart(part([...boxFaces(), far]), {}, module)).model;
  assert.deepEqual([rowCount(m, 'body'), rowCount(m, 'shell')], [2, 2]);
  assert.deepEqual([...m.member.ref], [0, 1]);
  assert.deepEqual([m.shell.count[0], m.shell.count[1]], [6, 1]);
  assert.ok(Buffer.from(brepFromJson(brepToJson(m)).buffer).equals(Buffer.from(m.buffer)));
});

test('edgeSew: a closed edge sewn to one running either way: the moved use runs as it ran (its ends say nothing)',
  () => {
    // A cylinder's wall (r 5, z 0 to 10; its circles about +z from (5, 0, 0)) and a disc closing its bottom, its loop
    // running clockwise seen from +z: on a circle about +z used reversed, or about -z used forward. Sewn, the disc's
    // use moves onto the wall's circle (the lower row), against it either way. (0: an ellipse about +z, 6 along y,
    // its ends and midpoint the circle's but a quarter along 1 mm off: left.)
    const r = 5;
    for (const axis of [1, -1, 0]) {
      const b = new BrepBuilder({ uncertainty: 0.01 });
      const circle = (z: number, a: number) => b.addCurve({ kind: 'circle', position: { origin: [0, 0, z],
        axis: [0, 0, a], xDir: [1, 0, 0] }, radius: r });
      const closed = (z: number, a: number, id: number) => {
        const v = b.addVertex({ point: [r, 0, z] });
        return b.addEdge({ curve: circle(z, a), range: [0, 2 * Math.PI], start: v, end: v, sameSense: true, id });
      };
      const bottom = closed(0, 1, 11), top = closed(10, 1, 12);
      const wall = b.addFace({ surface: b.addSurface({ kind: 'cylinder', position: { origin: [0, 0, 0],
        axis: [0, 0, 1], xDir: [1, 0, 0] }, radius: r }), sameSense: true, id: 10, loops: [
        { kind: 'edge', bound: 'outer', coedges: [{ edge: bottom, orientation: 'forward' }] },
        { kind: 'edge', bound: 'outer', coedges: [{ edge: top, orientation: 'reversed' }] }] });
      const ellipse = () => {
        const v = b.addVertex({ point: [r, 0, 0] });
        return b.addEdge({ curve: b.addCurve({ kind: 'ellipse', position: { origin: [0, 0, 0], axis: [0, 0, 1],
          xDir: [1, 0, 0] }, semiAxis1: r, semiAxis2: r + 1 }), range: [0, 2 * Math.PI], start: v, end: v,
        sameSense: true, id: 21 });
      };
      const rim = axis ? closed(0, axis, 21) : ellipse();
      const disc = b.addFace({ surface: b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, -1],
        xDir: [1, 0, 0] } }), sameSense: true, id: 20, loops: [{ kind: 'edge', bound: 'outer',
        coedges: [{ edge: rim, orientation: axis === -1 ? 'forward' : 'reversed' }] }] });
      for (const [k, face] of [wall, disc].entries()) {
        b.addBody({ kind: 'sheet', id: 100 + k, members: [{ ref: b.addShell({ kind: 'open',
          faces: [{ face, sense: true }] }), sense: true }] });
      }
      const d = b.finish(), x = sewEdges(module, d);
      if (!axis) {
        assert.deepEqual(x?.sewn ?? [], [], 'the ellipse left');
        continue;
      }
      assert.deepEqual(x!.sewn.map((s) => [s.edge, s.other]), [[11, 21]], `axis ${axis}`);
      const m = x!.model, f = [...m.face.id].indexOf(20), c = m.loop.first[m.face.firstLoop[f]!]!;
      assert.deepEqual([m.edge.id[m.coedge.edge[c]!], m.coedge.orientation[c]], [11, ORIENTATION.reversed],
        `axis ${axis}`);
      // (The wall's use as it was.)
      const w = [...m.face.id].indexOf(10), cw = m.loop.first[m.face.firstLoop[w]!]!;
      assert.deepEqual([m.edge.id[m.coedge.edge[cw]!], m.coedge.orientation[cw]], [11, ORIENTATION.forward]);
    }
  });

test('edgeSew: a box missing a face sewn into one open sheet, not a solid', () => {
  const r = sewEdges(module, part(boxFaces().slice(0, 5)))!;
  assert.equal(r.sewn.length, 8);
  assert.equal(r.shells, 1);
  assert.equal(r.closed, 0);
  assert.equal(r.solids, 0);
  assert.equal(rowCount(r.model, 'body'), 1);
  assert.equal(r.model.body.kind[0], BODY_KIND.sheet);
  assert.equal(r.model.shell.kind[0], SHELL_KIND.open);
});

test('edgeSew: two separate boxes, two solids; faces only touching another box\'s at a vertex stay apart', () => {
  const two = [...boxFaces(), ...boxFaces().map((q) => ({ ...q, corners: q.corners.map((c) => [c[0] + 10, c[1] + 10,
    c[2] + 10] as P) }))];
  const r = sewEdges(module, part(two))!;
  assert.equal(r.sewn.length, 24);
  assert.equal(r.joined.length, 2);
  assert.equal(r.solids, 2);
  assert.equal(rowCount(r.model, 'body'), 2);
  assert.deepEqual(Array.from(r.model.body.kind), [BODY_KIND.solid, BODY_KIND.solid]);
});

test('edgeSew: ends matching but midpoints apart (a line and an arc on one chord) left unsewn', () => {
  const b = new BrepBuilder({ uncertainty: 0.01 });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const vx = (x: number, y: number) => b.addVertex({ point: [x, y, 0] });
  const line = (s: number, e: number, p: P, q: P, id: number) => {
    const d = q.map((x, i) => x - p[i]!), l = Math.hypot(...d);
    return b.addEdge({ curve: b.addCurve({ kind: 'line', point: p, direction: d.map((x) => x / l) as P,
      magnitude: 1 }), range: [0, l], start: s, end: e, sameSense: true, id });
  };
  // Face 1: the half disc above the chord (0, 0)-(10, 0), its arc from (10, 0) round to (0, 0) and its chord.
  const a0 = vx(0, 0), a1 = vx(10, 0);
  const arc = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: { origin: [5, 0, 0], axis: [0, 0, 1],
    xDir: [1, 0, 0] }, radius: 5 }), range: [0, Math.PI], start: a1, end: a0, sameSense: true, id: 11 });
  b.addFace({ surface: plane, sameSense: true, id: 1, loops: [{ kind: 'edge', bound: 'outer', coedges: [
    { edge: line(a0, a1, [0, 0, 0], [10, 0, 0], 12), orientation: 'forward' },
    { edge: arc, orientation: 'forward' }] }] });
  // Face 2: the half disc below the chord, its arc (21) from (10, 0) round below to (0, 0), and its chord (22) from
  // (10, 0) to (0, 0), both used reversed.
  const b0 = vx(0, 0), b1 = vx(10, 0);
  b.addFace({ surface: plane, sameSense: true, id: 2, loops: [{ kind: 'edge', bound: 'outer', coedges: [
    { edge: b.addEdge({ curve: b.addCurve({ kind: 'circle', position: { origin: [5, 0, 0], axis: [0, 0, -1],
      xDir: [1, 0, 0] }, radius: 5 }), range: [0, Math.PI], start: b1, end: b0, sameSense: true, id: 21 }),
    orientation: 'reversed' },
    { edge: line(b1, b0, [10, 0, 0], [0, 0, 0], 22), orientation: 'reversed' }] }] });
  const d = b.finish();
  // Face 1's arc runs above the chord, face 2's below it: their ends meet but their midpoints are 10 apart. The two
  // chords (12, 22) lie on each other and are sewn.
  const r = sewEdges(module, d)!;
  assert.deepEqual(r.sewn.map((s) => [s.edge, s.other]), [[12, 22]]);
});

test('edgeSew: an edge with two candidates (three faces at one edge) left unsewn and said', () => {
  // The box's bottom and front, and a third face, a fin standing up from the bottom's front edge out of the box.
  // The fin on z = 0 beside the bottom face: its edge (0, 0, 0)-(10, 0, 0) lies on the bottom's and the front's.
  const fin: Quad = { corners: [[0, 0, 0], [10, 0, 0], [10, -10, 0], [0, -10, 0]], normal: [0, 0, -1] };
  const [bottom, , front] = boxFaces();
  const d = part([bottom!, front!, fin]);
  const r = sewEdges(module, d)!;
  assert.ok(r);
  assert.deepEqual(r.sewn, []);
  // The bottom's edge (104), the front's (201) and the fin's (301) along x at y = z = 0: each has the other two.
  assert.deepEqual(r.unsewn, [104, 201, 301]);
  // Nothing sewn: the model as given.
  assert.equal(r.model, d);
});

test('edgeSew: an edge whose only candidate has another left unsewn: being near isn\'t transitive', () => {
  // The bottom's edge 104 at y = 0, the front's 201 moved to y = 0.006, the fin's 301 to y = 0.012: 104 and 301 each
  // have only 201 (0.006 away; 0.012 from each other, past the part's 0.01), 201 has both.
  const fin: Quad = { corners: [[0, 0, 0], [10, 0, 0], [10, -10, 0], [0, -10, 0]], normal: [0, 0, -1] };
  const [bottom, , front] = boxFaces();
  const r = sewEdges(module, part([bottom!, front!, fin], { shift: (f) => [0, 0.006 * f, 0] }))!;
  assert.deepEqual(r.sewn, []);
  assert.deepEqual(r.unsewn, [201]);
});

test('edgeSew: a gap just over the tolerance left, just under it sewn', () => {
  // The top face lifted: its edges lie the lift above the side faces' top edges. The part's uncertainty 0.01.
  const lifted = (h: number) => part(boxFaces(), { shift: (f) => f === 1 ? [0, 0, h] : [0, 0, 0] });
  const under = sewEdges(module, lifted(0.0099))!;
  assert.equal(under.sewn.length, 12);
  assert.equal(under.solids, 1);
  const over = sewEdges(module, lifted(0.0101))!;
  assert.equal(over.sewn.length, 8);
  assert.equal(over.solids, 0);
});

test('edgeSew: the tolerance the larger of the two sides\', the kept rows\' grown to cover the other\'s', () => {
  // The top face (face 1: vertex and edge rows 4 to 7) lifted 0.05, past the part's 0.01: only the other pairs sewn.
  const d = part(boxFaces(), { shift: (f) => f === 1 ? [0, 0, 0.05] : [0, 0, 0] });
  assert.equal(sewEdges(module, d)!.sewn.length, 8);
  // The side faces' rows (8 to 15 of faces 2 and 3, ...) given tolerance 0.1: the top's own rows still the part's.
  const t = Float64Array.from(d.vertex.tolerance), e = Float64Array.from(d.edge.tolerance);
  for (let k = 8; k < 24; k++) t[k] = 0.1, e[k] = 0.1;
  const withTol = { ...d, vertex: { ...d.vertex, tolerance: t }, edge: { ...d.edge, tolerance: e } } as BrepData;
  const r = sewEdges(module, withTol)!;
  assert.equal(r.sewn.length, 12);
  // The top's edges kept (the lower rows), their tolerance grown to the sides' 0.1; its corners kept, grown to reach
  // the side's corners 0.05 away and their tolerance 0.1.
  for (let k = 4; k < 8; k++) {
    const er = Array.from(r.edgeFrom).indexOf(k), vr = Array.from(r.vertexFrom).indexOf(k);
    assert.ok(er >= 0 && r.model.edge.tolerance[er]! >= 0.1, `edge ${k}`);
    assert.ok(vr >= 0 && Math.abs(r.model.vertex.tolerance[vr]! - 0.15) < 1e-9, `vertex ${k}`);
  }
});

test('edgeSew: a pair whose merged vertex would spread past its tolerance left, said', () => {
  // Three faces at the box's origin corner: the bottom, the front moved 0.009 along x, the left 0.009 along y. The
  // bottom pairs with each (gaps 0.009, within the part's 0.01); the front's and the left's corners 0.0127 apart, so
  // only the first pair sewn merges the origin's vertices, the second would put the front's and the left's in one.
  const [bottom, , front, , left] = boxFaces();
  const d = part([bottom!, front!, left!], { shift: (f) => f === 1 ? [0.009, 0, 0] : f === 2 ? [0, 0.009, 0]
    : [0, 0, 0] });
  const r = sewEdges(module, d)!;
  assert.equal(r.sewn.length, 1);
  assert.equal(r.apart.length, 1);
  // Bottom's edges 101 (along y, the left's) and 104 (along x, the front's): the lower row sewn first.
  assert.deepEqual(r.sewn.map((x) => [x.edge, x.other]), [[101, 304]]);
  assert.deepEqual(r.apart, [[104, 201]]);
});

test('edgeSew: a pair whose merge would collapse an edge (its two vertices in one) left, said', () => {
  // Face 1 the square [0, 10]^2 with its corner (10, 10) cut by an edge 0.005 long (under the part's 0.01): its right
  // edge 102 ends at (10, 9.9965), its top 104 starts at (9.9965, 10). Face 2 the L round it, its edges 206 and 205
  // meeting at (10, 10), each within 0.0035 of face 1's. Sewing both would merge both ends of the cut edge into one.
  const a: Quad = { corners: [[0, 0, 0], [10, 0, 0], [10, 9.9965, 0], [9.9965, 10, 0], [0, 10, 0]], normal: [0, 0, 1] };
  const l: Quad = { corners: [[10, 0, 0], [20, 0, 0], [20, 20, 0], [0, 20, 0], [0, 10, 0], [10, 10, 0]],
    normal: [0, 0, 1] };
  const r = sewEdges(module, part([a, l]))!;
  assert.deepEqual(r.sewn.map((x) => [x.edge, x.other]), [[102, 206]]);
  assert.deepEqual(r.apart, [[104, 205]]);
});

test('edgeSew: of the items naming the bodies it joins, the first kept naming the kept body, the others dropped (each '
  + 'item is drawn once); other items as they were', () => {
  const d = part(boxFaces(), { items: true });
  const r = sewEdges(module, d)!;
  const m = r.model;
  assert.deepEqual(fixErrors(m), []);
  // The six bodies' items, then the point's: the first body's item (its id) and the point's.
  assert.deepEqual([Array.from(m.item.kind), Array.from(m.item.ref), Array.from(m.item.id)],
    [[ITEM_KIND.body, ITEM_KIND.point], [0, d.item.ref[6]!], [d.item.id[0]!, 9000]]);
  assert.deepEqual(Array.from(m.pool.itemReal.subarray(m.item.ref[1]!, m.item.ref[1]! + 3)), [1, 2, 3]);
  // A kept item's copy row kept with the kept body's.
  const c = sewEdges(module, part(boxFaces(), { items: true, copies: true }))!.model;
  assert.deepEqual([Array.from(c.copy.id), Array.from(c.copy.source)], [[20000, 9000], [5000, 9500]]);
  // Two boxes, each sewn into a solid: an item each.
  const two = [...boxFaces(), ...boxFaces().map((q) => ({ ...q, corners: q.corners.map((c) => [c[0] + 10, c[1] + 10,
    c[2] + 10] as P) }))];
  const t = part(two, { items: true }), s = sewEdges(module, t)!.model;
  assert.deepEqual([Array.from(s.item.ref), Array.from(s.item.id)],
    [[0, 1, t.item.ref[12]!], [t.item.id[0]!, t.item.id[6]!, 9000]]);
  assert.deepEqual(fixErrors(s), []);
});

test('edgeSew: loose faces\' items, once their faces are in a body\'s shell: the body\'s item, the first of them made '
  + 'it (its row and id), the others dropped, a face not sewn keeping its own; dropped where an item names the body',
  () => {
  const far: Quad = { corners: [[50, 0, 0], [60, 0, 0], [60, 10, 0], [50, 10, 0]], normal: [0, 0, 1] };
  const d = part([...boxFaces(), far], { hold: 'loose', items: true });
  const m = sewEdges(module, d)!.model;
  assert.deepEqual(fixErrors(m), []);
  assert.deepEqual([Array.from(m.item.kind), Array.from(m.item.ref), Array.from(m.item.id)],
    [[ITEM_KIND.body, ITEM_KIND.face, ITEM_KIND.point], [0, d.item.ref[6]!, d.item.ref[7]!], [8000, 8006, 9000]]);
  // Two loose boxes, each its own body: each named by its first face's item.
  const two = [...boxFaces(), ...boxFaces().map((q) => ({ ...q, corners: q.corners.map((c) => [c[0] + 20, c[1], c[2]] as
    P) }))];
  const t = sewEdges(module, part(two, { hold: 'loose', items: true }))!.model;
  assert.deepEqual([Array.from(t.item.kind), Array.from(t.item.ref).slice(0, 2), Array.from(t.item.id)],
    [[ITEM_KIND.body, ITEM_KIND.body, ITEM_KIND.point], [0, 1], [8000, 8006, 9000]]);
  // The lid sewn into the open box's shell: its item (before the body's) dropped, the body's kept.
  const lid = sewEdges(module, openBoxAndLid(10, true))!.model;
  assert.deepEqual([Array.from(lid.item.kind), Array.from(lid.item.ref), Array.from(lid.item.id)],
    [[ITEM_KIND.body], [0], [7001]]);
  assert.deepEqual(fixErrors(lid), []);
});

test('edgeSew: a loose face sewn into a shell has its unknown bounds inner where it has an outer one (an advanced '
  + 'face\'s rule); one without an outer bound, one not sewn and one already in a shell keep theirs', () => {
  const far: Quad = { corners: [[50, 0, 0], [60, 0, 0], [60, 10, 0], [50, 10, 0]], normal: [0, 0, 1] };
  const bounds = (m: BrepData, id: number) => {
    const f = Array.from(m.face.id).indexOf(id);
    return Array.from(m.loop.bound.subarray(m.face.firstLoop[f]!, m.face.firstLoop[f]! + m.face.loopCount[f]!));
  };
  const d = part([...boxFaces(), far], { hold: 'loose', holes: [0, 1, 6], unbounded: [1] });
  assert.deepEqual([bounds(d, 100), bounds(d, 200), bounds(d, 700)],
    [[BOUND.outer, BOUND.unknown], [BOUND.unknown, BOUND.unknown], [BOUND.outer, BOUND.unknown]]);
  const m = sewEdges(module, d)!.model;
  assert.deepEqual(fixErrors(m), []);
  assert.deepEqual([bounds(m, 100), bounds(m, 200), bounds(m, 700), bounds(m, 400)],
    [[BOUND.outer, BOUND.inner], [BOUND.unknown, BOUND.unknown], [BOUND.outer, BOUND.unknown], [BOUND.outer]]);
  // Faces already held in sheet bodies' shells: theirs as given.
  const held = sewEdges(module, part(boxFaces(), { holes: [0] }))!.model;
  assert.deepEqual(bounds(held, 100), [BOUND.outer, BOUND.unknown]);
});

test('edgeSew: the copy table keeps only the rows still there (the kept body\'s, not those joined away)', () => {
  const d = part(boxFaces(), { copies: true });
  assert.deepEqual(Array.from(d.copy.id), [20000, 20001, 20002, 20003, 20004, 20005]);
  const m = sewEdges(module, d)!.model;
  assert.deepEqual(Array.from(m.copy.id), [20000]);
  assert.deepEqual(Array.from(m.copy.source), [5000]);
  assert.deepEqual(fixErrors(m), []);
});

test('edgeSew: a shell whose faces use an edge the same way stays open (rule 8: once each way), no solid', () => {
  const r = sewEdges(module, part(boxFaces(), { inside: [3] }))!;
  assert.equal(r.sewn.length, 12);
  assert.deepEqual([r.shells, r.closed, r.solids], [1, 0, 0]);
  assert.equal(r.model.shell.kind[0], SHELL_KIND.open);
  assert.equal(r.model.body.kind[0], BODY_KIND.sheet);
  assert.deepEqual(fixErrors(r.model), []);
});

test('turnFaces: the bodies of the shells whose kind it changes by their kind (rules 8 and 11)', () => {
  // The sewn solid box: its top face turned, its shell open, its body a sheet; turned back, a solid again.
  const solid = sewEdges(module, part(boxFaces()))!.model;
  const top = Array.from(solid.face.id).indexOf(200);
  const opened = turnFaces(solid, new Set([top])).model;
  assert.deepEqual([opened.shell.kind[0], opened.body.kind[0]], [SHELL_KIND.open, BODY_KIND.sheet]);
  assert.deepEqual(fixErrors(opened), []);
  const back = turnFaces(opened, new Set([top])).model;
  assert.deepEqual([back.shell.kind[0], back.body.kind[0]], [SHELL_KIND.closed, BODY_KIND.solid]);
  assert.deepEqual(fixErrors(back), []);
});

test('edgeSew: nothing sewable, undefined', () => {
  const [bottom] = boxFaces();
  assert.equal(sewEdges(module, part([bottom!])), undefined);
  assert.equal(sewEdges(module, part([bottom!, { ...bottom!, corners: bottom!.corners.map((c) => [c[0], c[1],
    c[2] + 5] as P) }])), undefined);
});

test('edgeSew in healPart: a box with a face inside out sewn and turned, its diagnostic, its switch, healing again',
  async () => {
    const d = part(boxFaces(), { inside: [3] });
    const r = await healPart(d, {}, module);
    const said = dataOf(r.diagnostics.find((x) => healFix(x) === 'edgeSew'), 'heal.edgeSew');
    assert.equal(said.sewn.length, 12);
    // Sewn, the shell uses the inside-out face's edges the same way as its neighbours: open (rule 8: once each way),
    // no solid yet; orientShells turns the face, closing the shell, and its body is a solid.
    assert.deepEqual([said.shells, said.closed, said.solids], [1, 0, 0]);
    const m = r.model;
    assert.deepEqual(fixErrors(m), []);
    assert.equal(rowCount(m, 'body'), 1);
    assert.equal(m.body.kind[0], BODY_KIND.solid);
    const u = uses(m);
    // orientShells turned the inside-out face: every edge used once each way.
    assert.ok(u.counts.every((n) => n === 2));
    assert.ok(u.opposite.every((x) => x));
    const off = await healPart(d, { fixes: { edgeSew: false } }, module);
    assert.equal(off.diagnostics.find((x) => healFix(x) === 'edgeSew'), undefined);
    assert.equal(rowCount(off.model, 'body'), 6);
    await healedAgain(module, r, {});
    // Healing the healed model sews nothing more, and never lowers the id counter.
    const again = await healPart(r.model, {}, module);
    assert.equal(again.diagnostics.find((x) => healFix(x) === 'edgeSew'), undefined);
    assert.ok(again.model.part.nextId[0]! >= r.model.part.nextId[0]!);
  });

test('edgeSew in healPart, healed again: a loose face sewn into a shell of the given model, orientShells off',
  async () => {
    // (a orients without sewing, so its analysis has the open shell's rows and the lid stays loose; b sews the lid
    // into that shell and doesn't orient, so what a said of the given shell meets a shell holding a face no given
    // shell held.)
    const d = openBoxAndLid();
    assert.deepEqual(fixErrors(d), []);
    const a = await healPart(d, { fixes: { edgeSew: false } }, module);
    assert.deepEqual([rowCount(a.model, 'shell'), a.model.shell.count[0]], [1, 5]);
    // (An open shell's facing is unknown to a: its analysis said to have found it, so carrying it would show.)
    const said = openAnalysis(a.analysis!.buffer.slice(0));
    said.shell.facing[0] = FACING.out, said.shell.facingFrom[0] = FACING_FROM.classification;
    const b = await healedAgain(module, { model: a.model, analysis: said }, { fixes: { orientShells: false } },
      'sewn');
    assert.deepEqual([rowCount(b.model, 'shell'), b.model.shell.count[0]], [1, 6]);
    assert.equal(dataOf(b.diagnostics.find((x) => healFix(x) === 'edgeSew'), 'heal.edgeSew').sewn.length, 4);
    // Nothing of a's carried to the shell holding the lid: b didn't orient it, so the lid may run against it.
    const x = await analysisFor(b.model, b.analysis!);
    assert.deepEqual([x.shell.facing[0], x.shell.facingFrom[0], x.shell.volume[0]], [FACING.unknown, 0, NaN]);
    // (The control: b not sewing, the open shell's facing carried as a's analysis says.)
    const c = await healedAgain(module, { model: a.model, analysis: said },
      { fixes: { orientShells: false, edgeSew: false } }, 'unsewn');
    const y = await analysisFor(c.model, c.analysis!);
    assert.deepEqual([y.shell.facing[0], y.shell.facingFrom[0]], [FACING.out, FACING_FROM.classification]);
  });

test('edgeSew in healPart: loose faces\' new body and shell given fresh ids above the part\'s', async () => {
  const r = await healPart(part(boxFaces(), { hold: 'loose' }), {}, module);
  const m = r.model;
  assert.equal(rowCount(m, 'body'), 1);
  assert.equal(m.body.kind[0], BODY_KIND.solid);
  assert.ok(m.body.id[0]! > 607 && m.shell.id[0]! > 607);
  assert.notEqual(m.body.id[0], m.shell.id[0]);
  assert.equal(m.coedge.orientation.every((o) => o !== ORIENTATION.internal), true);
});

test('edgeSew in healPart: pairs the fixes after it bring within reach sewn in the same healing (a tolerance grown, '
  + 'lines rebuilt through their vertices): healing again changes nothing', async () => {
  // The box's bottom (face 100, its edges 101-104) with its lines 0.015 off its vertices, past the part's 0.01: each
  // midpoint 0.015 from its neighbour's, so the first sewing leaves them. Moved outward in its plane, vertexTolerance
  // grows its vertices to the gap; moved along its normal (off the plane), lineOnVertices rebuilds them through the
  // vertices. Either way the bottom's four edges are sewn after, and the box closes.
  // With pcurveMissingOnPlane too, the sewn uses (moved bare) are given p-curves after the second sewing as well.
  const s = 10, out = (i: number): P => [[-1, 0, 0], [0, 1, 0], [1, 0, 0], [0, -1, 0]][i]!.map((x) => 0.015 * x) as P;
  // Its lines moved in its plane and the whole face lifted 0.004 off its neighbours' corners (within the tolerance):
  // the sewing moves its vertices, whose ends are measured again after.
  const shifts = [['in its plane', out, [0, 0, 0]], ['along its normal', () => [0, 0, -0.015] as P, [0, 0, 0]],
    ['in its plane, the face lifted', out, [0, 0, 0.004]]] as const;
  // The bottom a B-spline patch, pcurveMissingOnFreeForm on: its sewn uses given projected p-curves after the second
  // sewing, their ends within the tolerances it grew (nothing settled after it).
  const optss = [[{}, -1], [{ fixes: { pcurveMissingOnPlane: true } }, -1],
    [{ fixes: { pcurveMissingOnFreeForm: true } }, 0]] as const;
  for (const [how0, lineShift, corners] of shifts) for (const [opts, spline] of optss) {
    const how = `${how0}, ${JSON.stringify(opts)}`;
    const d = part(boxFaces(s), { lineShift: (f, i) => f === 0 ? lineShift(i) : [0, 0, 0],
      shift: (f) => f === 0 ? [...corners] as P : [0, 0, 0], spline });
    const bottom = (xs: { edge: number; other: number }[]) => xs.flatMap((x) => [x.edge, x.other])
      .filter((e) => e >= 101 && e <= 104).sort();
    const first = bottom(sewEdges(module, d)!.sewn);
    assert.ok(first.length < 4, how);
    const r = await healPart(d, opts, module);
    const sewn = r.diagnostics.filter((x) => x.code === 'heal.edgeSew').map((x) => dataOf(x, 'heal.edgeSew').sewn);
    assert.equal(sewn.length, 2, how);
    assert.deepEqual(bottom(sewn[0]!), first, how);
    assert.deepEqual([...first, ...bottom(sewn[1]!)].sort(), [101, 102, 103, 104], how);
    assert.deepEqual([...r.model.shell.kind], [SHELL_KIND.closed], how);
    assert.deepEqual([...r.model.body.kind], [BODY_KIND.solid], how);
    assert.deepEqual(fixErrors(r.model), [], how);
    await healedAgain(module, r, opts, how);
    const again = await healPart(r.model, opts, module);
    assert.deepEqual(freshIdsApart({ model: again.model }, { model: r.model }, d.part.nextId[0]!).problems, [],
      `${how}: healed again`);
  }
});

test('grewFrom: an edge\'s or a vertex\'s tolerance past the one the model before judges it by (the part\'s where it '
  + 'gives none)', () => {
  // The box's tolerances unset: the part's 0.01 judges each.
  const d = part(boxFaces());
  const with_ = (table: 'edge' | 'vertex', row: number, t: number) => writeBrep((c) => {
    const col = (d as unknown as Record<string, Record<string, ArrayLike<number>>>)[c.table]![c.column]!;
    if (c.table !== table || c.column !== 'tolerance') return col;
    const x = Float64Array.from(col);
    x[row] = t;
    return x;
  });
  assert.equal(grewFrom(d, d), false);
  assert.equal(grewFrom(d, with_('edge', 3, 0.02)), true);
  assert.equal(grewFrom(d, with_('vertex', 5, 0.02)), true);
  assert.equal(grewFrom(d, with_('edge', 3, 0.01)), false, 'the part\'s: none grew');
  assert.equal(grewFrom(d, with_('vertex', 5, 0.005)), false);
  // Judged by the model before's own where it gives one.
  const given = with_('edge', 3, 0.05);
  assert.equal(grewFrom(given, given), false);
  assert.equal(grewFrom(with_('edge', 3, 0.02), given), true);
});
