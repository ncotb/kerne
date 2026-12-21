import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import {
  BrepBuilder, type BrepData, type BrepDiagnostic, type BrepDiagnosticCode, type BrepDiagnosticData, BrepFormatError,
  type BrepFormatCode, type BrepFormatData,
  brepFromJson, brepToJson, COLUMNS, decode, type GeometryProblem, ID_TABLES, largestId, MAX_DIAGNOSTICS, NotAddedError,
  openBrep,
  rowCount,
  ITEM_KIND, SHELL_KIND, validateBrep,
} from '../src/index.ts';
import { box, cone, cube, everyKind, keepCurves, MODELS, seamCylinder } from './models.ts';

const bytes = (d: BrepData) => new Uint8Array(d.buffer);
/** A writable copy (validation cases plant defects in it). */
const copy = (d: BrepData) => openBrep(d.buffer.slice(0));

test('every model validates clean', () => {
  for (const [name, make] of Object.entries(MODELS)) assert.deepEqual(validateBrep(make().finish()), [], name);
});

test('JSON round trip: the same bytes, and decoding gives what was built', () => {
  for (const [name, make] of Object.entries(MODELS)) {
    const d = make().finish();
    const j = brepToJson(d);
    assert.deepEqual(bytes(brepFromJson(JSON.parse(JSON.stringify(j)))), bytes(d), name);
  }
  // Decoded rows equal the builder's input (optional fields left out stay out), the rows given without an id a
  // fresh one, above every id given (everyKind's run to 2026, its copies' included; the cone has none, so from 1).
  const d = everyKind().finish();
  assert.deepEqual(decode.curve(d, 0), { kind: 'line', point: [0, 0, 0], direction: [0, 0.6, 0.8], magnitude: 2.5,
    id: 501 });
  assert.deepEqual(decode.curve(d, 8), { kind: 'trimmed', basis: 1, trim1: { parameter: 0, point: [3, 2, 3] },
    trim2: { parameter: 1.5 }, sense: true, preference: 'parameter', id: 2034 });
  assert.deepEqual(decode.curve(d, 19).kind === 'trimmed' && decode.curve(d, 19), { kind: 'trimmed', basis: 12,
    trim1: { point: [2, 2] }, trim2: { point: [1, 3] }, sense: false, preference: 'cartesian', id: 2045 });
  assert.deepEqual(decode.surface(d, 5), { kind: 'torus', position: { origin: [1, 2, 3], axis: [0, 0, 1],
    xDir: [1, 0, 0] }, majorRadius: 1, minorRadius: 2, selectOuter: true, id: 2065 });
  assert.equal('selectOuter' in decode.surface(d, 4), false);
  const s7 = decode.surface(d, 7);
  assert.ok(s7.kind === 'bspline');
  assert.deepEqual(s7.weights, [[1, 2], [0.5, 1]]);
  assert.deepEqual(s7.poles[1]![0], [1, 0, 0]);
  const c6 = decode.curve(d, 6);
  assert.ok(c6.kind === 'bspline');
  assert.deepEqual([c6.weights, c6.closed, c6.selfIntersect], [[1, 0.5, 2, 1], false, null]);
  assert.equal('weights' in decode.curve(d, 5), false);
  // (The counter one above the model's largest id.)
  assert.deepEqual(decode.part(d), { uncertainty: 1e-5, nextId: largestId(d) + 1 });
  assert.deepEqual(decode.curve(d, 10), { kind: 'offset', basis: 5, distance: 0.25, selfIntersect: null,
    refDirection: [0, 1, 0], id: 2036 });

  const k = cone().finish();
  // (The degenerate edge out of the loop: the builder's canonical form, its row kept.)
  assert.deepEqual(decode.edge(k, 2), { start: 1, end: 1, sameSense: true, tolerance: 1e-7, id: 9 });
  const kl = decode.face(k, 0).loops[0]!;
  assert.ok(kl.kind === 'edge');
  assert.deepEqual(kl.coedges.map((c) => [c.edge, c.orientation]), [[1, 'forward'], [0, 'reversed'], [1, 'reversed']]);
  assert.deepEqual(decode.surface(k, 1), { kind: 'torus', position: { origin: [0, 0, 0], axis: [0, 0, 1],
    xDir: [1, 0, 0] }, majorRadius: 1, minorRadius: 3, selectOuter: false, id: 4 });

  const s = seamCylinder().finish();
  const f = decode.face(s, 0);
  assert.equal(f.id, 9);
  const loop = f.loops[0]!;
  assert.ok(loop.kind === 'edge');
  assert.deepEqual(loop.coedges.map((c) => [c.edge, c.orientation, c.pcurve]), [[0, 'forward', 3], [2, 'forward', 6],
    [1, 'reversed', 4], [2, 'reversed', 5]]);
  assert.deepEqual(loop.coedges[3], { edge: 2, orientation: 'reversed', pcurve: 5, range: [0, 5], id: 77 });
  assert.equal('range' in loop.coedges[2]!, false);
  assert.deepEqual(decode.edge(s, 2), { curve: 2, start: 0, end: 1, sameSense: true, tolerance: 1e-7, id: 90 });
  assert.deepEqual(decode.vertex(s, 0), { point: [2, 0, 0], tolerance: 1e-7, id: 86 });
});

test('the bytes depend on each table\'s rows, not on how tables are interleaved', () => {
  const a = new BrepBuilder(), b = new BrepBuilder();
  const circle = { kind: 'circle' as const, position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: 1 };
  const plane = { kind: 'plane' as const, position: circle.position };
  a.addCurve(circle); a.addSurface(plane); a.addItem({ kind: 'point', point: [1, 2, 3] }); a.addCurve(circle);
  b.addItem({ kind: 'point', point: [1, 2, 3] }); b.addCurve(circle); b.addCurve(circle); b.addSurface(plane);
  assert.deepEqual(bytes(a.finish()), bytes(b.finish()));
  // And twice the same: the same bytes, padding included.
  assert.deepEqual(bytes(cube().finish()), bytes(cube().finish()));
});

test('layout: every column 8-byte aligned, in order, counts as built', () => {
  const d = everyKind().finish();
  const view = new DataView(d.buffer);
  assert.equal(String.fromCharCode(...new Uint8Array(d.buffer, 0, 4)), 'CBR7');
  assert.equal(view.getUint32(4, true), COLUMNS.length);
  let last = 0;
  COLUMNS.forEach((c, k) => {
    const offset = view.getUint32(8 + 8 * k, true), count = view.getUint32(12 + 8 * k, true);
    assert.equal(offset % 8, 0);
    assert.ok(offset >= last);
    last = offset;
    assert.equal(count, (d[c.table] as Record<string, ArrayLike<number>>)[c.column]!.length);
  });
  // Its 22 curves, the box's 12 lines and keepCurves' circle; its 14 surfaces, the box's 6 planes and keepCurves'.
  assert.deepEqual([rowCount(d, 'curve'), rowCount(d, 'surface'), rowCount(d, 'part')], [22 + 12 + 1, 14 + 6 + 1, 1]);
  assert.equal(d.vertex.point.length, 3 * rowCount(d, 'vertex'));
  // Each column's bytes by its type's size (ids 4, as u32), padded to 8: the buffer's whole length.
  const size = { u8: 1, i32: 4, u32: 4, f64: 8 } as const, pad = (n: number) => Math.ceil(n / 8) * 8;
  assert.equal(d.buffer.byteLength, COLUMNS.reduce((n, c) => n + pad((d[c.table] as Record<string,
    ArrayLike<number>>)[c.column]!.length * size[c.type]), pad(8 + 8 * COLUMNS.length)));
  assert.ok(d.face.id instanceof Uint32Array && d.item.id instanceof Uint32Array);
});

test('openBrep: header checks, and a Uint8Array view copied or used', () => {
  const d = cube().finish();
  assert.throws(() => openBrep(new ArrayBuffer(8)), BrepFormatError);
  const bad = d.buffer.slice(0);
  // (The previous format's buffers among them.)
  new Uint8Array(bad)[3] = 0x32;
  assert.throws(() => openBrep(bad), (e) => e instanceof BrepFormatError && e.code === 'magic'
    && e.data.magic === 'CBR2');
  // (A format error by its code and data.)
  const format = <C extends BrepFormatCode>(code: C, data: BrepFormatData[C]) => (e: unknown) =>
    e instanceof BrepFormatError && e.code === code && isDeepStrictEqual(e.data, data);
  const fewer = d.buffer.slice(0);
  new DataView(fewer).setUint32(4, COLUMNS.length - 1, true);
  assert.throws(() => openBrep(fewer), format('columns', { count: COLUMNS.length - 1, want: COLUMNS.length }));
  // The first column (the part's uncertainty) given a million rows, then its data 4 bytes on: past the buffer.
  const past = d.buffer.slice(0), at = new DataView(d.buffer).getUint32(8, true);
  new DataView(past).setUint32(12, 1e6, true);
  assert.throws(() => openBrep(past), format('columnFit', { table: 'part', column: 'uncertainty', count: 1e6,
    offset: at }));
  const odd = d.buffer.slice(0);
  new DataView(odd).setUint32(8, at + 4, true);
  assert.throws(() => openBrep(odd), format('columnFit', { table: 'part', column: 'uncertainty', count: 1,
    offset: at + 4 }));
  // Rows of a table disagreeing: one more vertex tolerance than points.
  const k = COLUMNS.findIndex((c) => c.table === 'vertex' && c.column === 'tolerance');
  const rows = d.buffer.slice(0);
  new DataView(rows).setUint32(12 + 8 * k, 7, true);
  assert.throws(() => openBrep(rows), format('tableRows', { table: 'vertex', rows: [8, 7, 8] }));
  const parts = d.buffer.slice(0);
  for (const c of ['uncertainty', 'nextId']) {
    new DataView(parts).setUint32(12 + 8 * COLUMNS.findIndex((x) => x.table === 'part' && x.column === c), 0, true);
  }
  assert.throws(() => openBrep(parts), format('single', { table: 'part' }));
  const width = d.buffer.slice(0);
  new DataView(width).setUint32(12 + 8 * COLUMNS.findIndex((c) => c.table === 'vertex' && c.column === 'point'), 23,
    true);
  assert.throws(() => openBrep(width), format('columnWidth', { table: 'vertex', column: 'point', count: 23,
    width: 3 }));

  const inside = new Uint8Array(d.buffer.byteLength + 8);
  inside.set(bytes(d), 8);
  const view = openBrep(inside.subarray(8));
  assert.notEqual(view.buffer, inside.buffer);
  assert.deepEqual(bytes(view), bytes(d));
  // A Node Buffer inside a larger one (as readFileSync's from its pool): its own bytes, not the pool's.
  const pooled = openBrep(Buffer.from(inside.buffer, 8, d.buffer.byteLength));
  assert.deepEqual(bytes(pooled), bytes(d));
  assert.equal(pooled.buffer.byteLength, d.buffer.byteLength);
  assert.equal(openBrep(new Uint8Array(d.buffer)).buffer, d.buffer);
});

test('the builder refuses what would make the buffer unreadable', () => {
  const b = new BrepBuilder();
  const P = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const line2 = b.addCurve({ kind: 'line', point: [0, 0], direction: [1, 0], magnitude: 1 });
  const line3 = b.addCurve({ kind: 'line', point: [0, 0, 0], direction: [1, 0, 0], magnitude: 1 });
  /** A NotAddedError for `index` of `table`, `count` rows added. */
  const added = (table: string, index: number, count = 0) => (e: unknown) => e instanceof NotAddedError
    && e.table === table && e.index === index && e.count === count;
  // (A caller's bug: the class it throws; NotAddedError's with the reference refused.)
  const cases: [string, () => unknown, ErrorConstructor | ((e: unknown) => boolean)][] = [
    ['a forward curve', () => b.addCurve({ kind: 'trimmed', basis: 5, trim1: {}, trim2: {}, sense: true,
      preference: 'unspecified' }), added('curve', 5, 2)],
    ['a 2D edge curve', () => b.addEdge({ curve: line2, sameSense: true }), RangeError],
    ['a 3D p-curve', () => b.addFace({ surface: 0, sameSense: true, loops: [] }), added('surface', 0)],
    ['a 3D placement without an axis', () => b.addCurve({ kind: 'circle', position: { origin: [0, 0, 0],
      xDir: [1, 0, 0] }, radius: 1 }), RangeError],
    ['a 2D placement with one', () => b.addCurve({ kind: 'circle', position: { origin: [0, 0], axis: [0, 1],
      xDir: [1, 0] }, radius: 1 }), RangeError],
    ['a 3D offset without a reference', () => b.addCurve({ kind: 'offset', basis: line3, distance: 1,
      selfIntersect: false }), RangeError],
    ['a 2D offset with one', () => b.addCurve({ kind: 'offset', basis: line2, distance: 1, selfIntersect: false,
      refDirection: [0, 0, 1] }), RangeError],
    ['mixed dimensions', () => b.addCurve({ kind: 'line', point: [0, 0, 0], direction: [1, 0], magnitude: 1 }),
      RangeError],
    ['no poles', () => b.addCurve({ kind: 'bspline', degree: 1, knots: [0, 1], multiplicities: [2, 2], poles: [],
      closed: false, selfIntersect: false, form: 'unspecified' }), RangeError],
    ['weights not one per pole', () => b.addCurve({ kind: 'bspline', degree: 1, knots: [0, 1],
      multiplicities: [2, 2], poles: [[0, 0, 0], [1, 0, 0]], weights: [1], closed: false, selfIntersect: false,
      form: 'unspecified' }), RangeError],
    ['knots without multiplicities', () => b.addCurve({ kind: 'bspline', degree: 1, knots: [0, 1],
      multiplicities: [2], poles: [[0, 0, 0], [1, 0, 0]], closed: false, selfIntersect: false, form: 'unspecified' }),
    RangeError],
    ['ragged surface poles', () => b.addSurface({ kind: 'bspline', uDegree: 1, vDegree: 1, uKnots: [0, 1],
      vKnots: [0, 1], uMultiplicities: [2, 2], vMultiplicities: [2, 2], poles: [[[0, 0, 0], [0, 1, 0]],
      [[1, 0, 0]]], uClosed: false, vClosed: false, selfIntersect: false, form: 'unspecified' }), RangeError],
    ['a composite of segments of two dimensions', () => b.addCurve({ kind: 'composite', segments: [
      { curve: line2, sameSense: true, transition: 'continuous' }, { curve: line3, sameSense: true,
        transition: 'continuous' }], selfIntersect: false }), RangeError],
    ['an empty composite', () => b.addCurve({ kind: 'composite', segments: [], selfIntersect: false }), RangeError],
    ['a 2D surface placement', () => b.addSurface({ kind: 'plane', position: { origin: [0, 0], xDir: [1, 0] } }),
      RangeError],
    ['a vertex in 2D', () => b.addVertex({ point: [0, 0] }), RangeError],
    ['an edge to a missing vertex', () => b.addEdge({ curve: line3, start: 0, end: 0, sameSense: true }),
      added('vertex', 0)],
    ['a shell of a missing face', () => b.addShell({ kind: 'open', faces: [{ face: 0, sense: true }] }),
      added('face', 0)],
    ['a wire of a missing edge', () => b.addBody({ kind: 'wire', members: [{ ref: 3, sense: true }] }),
      added('edge', 3)],
    ['an instance of a later item', () => b.addItem({ kind: 'instance', ref: 0, transform: [] }),
      added('item', 0)],
    ['a copy without its source', () => b.addCopy({ id: 5, source: 0, path: [] }), RangeError],
    ['a short transform', () => b.addItem({ kind: 'point', point: [0, 0, 0], transform: [1, 0, 0] }),
      RangeError],
    ['a 2D curve item', () => b.addItem({ kind: 'curve', ref: line2 }), RangeError],
    ['a fractional reference', () => b.addCurve({ kind: 'trimmed', basis: 0.5, trim1: {}, trim2: {}, sense: true,
      preference: 'unspecified' }), added('curve', 0.5, 2)],
    ['a surface placement made of a curve', () => b.addSurface({ kind: 'extrusion', curve: line2,
      direction: [0, 0, 1], magnitude: 1 }), RangeError],
    // Ids a u32 can't hold, and 0 (none): the caller's to leave out.
    ...[0, -1, 1.5, 2 ** 32, NaN].map((id): [string, () => unknown, ErrorConstructor] => [`id ${id}`,
      () => {
        const f = new BrepBuilder();
        try {
          f.addCurve({ kind: 'line', point: [0, 0, 0], direction: [1, 0, 0], magnitude: 1, id });
        } finally {
          // (Refused before its pool's values are written.)
          const d = f.finish();
          assert.deepEqual([rowCount(d, 'curve'), d.pool.curveReal.length], [0, 0]);
        }
      },
      RangeError]),
    ['a loop\'s id', () => {
      const f = new BrepBuilder();
      const surface = f.addSurface({ kind: 'plane', position: P }), vertex = f.addVertex({ point: [0, 0, 0] });
      const edge = f.addEdge({ curve: f.addCurve({ kind: 'circle', position: P, radius: 1 }), start: vertex,
        end: vertex, sameSense: true });
      try {
        f.addFace({ surface, sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true, id: 0,
          coedges: [{ edge, orientation: 'forward' }] }] });
      } finally {
        // (No loop or coedge row added.)
        const d = f.finish();
        assert.deepEqual([rowCount(d, 'loop'), rowCount(d, 'coedge')], [0, 0]);
      }
    }, RangeError],
  ];
  for (const [what, f, re] of cases) assert.throws(f, re, what);
  // The largest id is kept.
  const top = b.addCurve({ kind: 'line', point: [0, 0, 0], direction: [1, 0, 0], magnitude: 1, id: 2 ** 32 - 1 });
  // Nothing refused was added (the three curves, each given a use, and keepCurves' circle), and what's left is a
  // valid buffer.
  keepCurves(b, [{ row: line2, dim: 2 }, { row: line3, dim: 3 }, { row: top, dim: 3 }]);
  const d = b.finish();
  assert.equal(rowCount(d, 'curve'), 4);
  assert.equal(decode.curve(d, b.curveRows![top]!).id, 2 ** 32 - 1);
  void P;
});

/** What validateBrep must say of a defect: its code, the data's fields given, and the problem among a curve's or
 * surface's (each compared whole). */
interface Want { code: BrepDiagnosticCode; data: Record<string, unknown>; problem?: GeometryProblem }
const want = <C extends BrepDiagnosticCode>(code: C, data: Partial<BrepDiagnosticData[C]>, problem?: GeometryProblem):
  Want => ({ code, data, ...(problem ? { problem } : {}) });
/** Whether a diagnostic says what's wanted. */
const says = (x: BrepDiagnostic, w: Want) => {
  if (x.code !== w.code) return false;
  const data = x.data as Record<string, unknown>;
  if (!Object.entries(w.data).every(([k, v]) => isDeepStrictEqual(data[k], v))) return false;
  return !w.problem || (data.problems as GeometryProblem[]).some((p) => isDeepStrictEqual(p, w.problem));
};
/** A defect planted in a copy of a valid buffer, and what validateBrep must say of it. */
type Case = [string, () => BrepBuilder, (d: BrepData) => void, Want];

const poolAt = (d: BrepData, table: 'curve' | 'surface', k: number) =>
  table === 'curve' ? { real: d.pool.curveReal, r: d.curve.real[k]!, int: d.pool.curveInt, i: d.curve.int[k]! }
    : { real: d.pool.surfaceReal, r: d.surface.real[k]!, int: d.pool.surfaceInt, i: d.surface.int[k]! };

test('validateBrep finds each kind of defect', () => {
  // Plant a value at an offset into a curve's or surface's reals or ints.
  const at = (table: 'curve' | 'surface', ints: boolean) => (k: number, off: number, x: number) => (d: BrepData) => {
    const p = poolAt(d, table, k);
    if (ints) p.int[p.i + off] = x;
    else p.real[p.r + off] = x;
  };
  const C = at('curve', false), CI = at('curve', true), S = at('surface', false), SI = at('surface', true);
  const E = everyKind;
  // A box drawn twice (an instance): its rows' copies in the copies table.
  const INST = () => {
    const b = new BrepBuilder();
    const it = b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: box(b, [1, 1, 1], [0, 0, 0],
      10), sense: true }] }) });
    b.addItem({ kind: 'instance', ref: it, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 2, 0, 0], id: 77 });
    return b;
  };
  const cases: Case[] = [
    ['uncertainty', E, (d) => { d.part.uncertainty[0] = -1; }, want('brep.uncertainty', { value: -1 })],
    ['line direction', E, C(0, 3, 1),
      want('brep.geometry', { table: 'curve', row: 0, id: 501, kind: 'line' }, { kind: 'notUnit', what: 'direction' })],
    ['line point', E, C(0, 0, NaN),
      want('brep.geometry', { table: 'curve', row: 0 }, { kind: 'notFinite', what: 'point' })],
    ['line magnitude', E, C(0, 6, 0),
      want('brep.geometry', { table: 'curve', row: 0 }, { kind: 'value', field: 'magnitude', value: 0 })],
    ['circle radius', E, C(1, 9, -2),
      want('brep.geometry', { table: 'curve', row: 1, kind: 'circle' }, { kind: 'value', field: 'radius', value: -2 })],
    ['placement axis length', E, C(1, 3, 0.5),
      want('brep.geometry', { table: 'curve', row: 1, kind: 'circle' }, { kind: 'placementDirection' })],
    ['placement origin', E, C(1, 0, Infinity),
      want('brep.geometry', { table: 'curve', row: 1 }, { kind: 'placementOrigin' })],
    ['placement orthogonality', E, (d) => { const p = poolAt(d, 'curve', 1); p.real.set([0.6, 0, 0.8], p.r + 3); },
      want('brep.geometry', { table: 'curve', row: 1 }, { kind: 'placementAxes' })],
    ['2D placement direction', E, C(12, 2, 2),
      want('brep.geometry', { table: 'curve', row: 12, kind: 'circle' }, { kind: 'placementDirection' })],
    ['ellipse axis', E, C(2, 10, 0),
      want('brep.geometry', { table: 'curve', row: 2 }, { kind: 'value', field: 'second semi-axis', value: 0 })],
    ['hyperbola axis', E, C(3, 9, -1),
      want('brep.geometry', { table: 'curve', row: 3 }, { kind: 'value', field: 'first semi-axis', value: -1 })],
    ['parabola focus', E, C(4, 9, 0),
      want('brep.geometry', { table: 'curve', row: 4 }, { kind: 'value', field: 'focal distance', value: 0 })],
    ['bspline degree', E, CI(5, 0, 0),
      want('brep.geometry', { table: 'curve', row: 5 }, { kind: 'value', field: 'degree', value: 0 })],
    ['bspline knots order', E, C(5, 1, 2), want('brep.geometry', { table: 'curve', row: 5 }, { kind: 'knotsOrder' })],
    ['bspline knots equal', E, C(5, 1, 0), want('brep.geometry', { table: 'curve', row: 5 }, { kind: 'knotsOrder' })],
    ['bspline knot NaN', E, C(5, 0, NaN), want('brep.geometry', { table: 'curve', row: 5 }, { kind: 'knotsOrder' })],
    ['bspline multiplicity', E, CI(5, 7, 4),
      want('brep.geometry', { table: 'curve', row: 5 }, { kind: 'multiplicities' })],
    ['bspline interior multiplicity', E, CI(5, 8, 3),
      want('brep.geometry', { table: 'curve', row: 5 }, { kind: 'multiplicities' })],
    ['bspline sum', E, (d) => { const p = poolAt(d, 'curve', 5); p.int[p.i + 8] = 2; },
      want('brep.geometry', { table: 'curve', row: 5 }, { kind: 'multiplicitySum', sum: 8, want: 7 })],
    ['bspline poles', E, CI(5, 1, 1),
      want('brep.geometry', { table: 'curve', row: 5 }, { kind: 'poles', poles: 1, degree: 2 })],
    ['bspline pole NaN', E, C(5, 4, NaN),
      want('brep.geometry', { table: 'curve', row: 5 }, { kind: 'notFinite', what: 'poles' })],
    ['bspline weight', E, C(6, 3 + 12 + 1, 0), want('brep.geometry', { table: 'curve', row: 6 }, { kind: 'weights' })],
    ['bspline rational flag', E, CI(5, 3, 2),
      want('brep.geometry', { table: 'curve', row: 5 }, { kind: 'value', field: 'rational', value: 2 })],
    ['bspline closed', E, CI(5, 4, 3),
      want('brep.geometry', { table: 'curve', row: 5 }, { kind: 'value', field: 'closed', value: 3 })],
    ['bspline self_intersect', E, CI(5, 5, 7),
      want('brep.geometry', { table: 'curve', row: 5 }, { kind: 'value', field: 'self_intersect', value: 7 })],
    ['bspline form', E, CI(5, 6, 99),
      want('brep.geometry', { table: 'curve', row: 5 }, { kind: 'value', field: 'form', value: 99 })],
    ['bspline overrun', E, CI(5, 2, 1000),
      want('brep.geometry', { table: 'curve', row: 5 }, { kind: 'intsBeyondPool' })],
    ['bspline negative counts', E, CI(5, 2, -1),
      want('brep.geometry', { table: 'curve', row: 5 }, { kind: 'counts', knots: -1, poles: 4 })],
    ['polyline points', E, CI(7, 0, 1),
      want('brep.geometry', { table: 'curve', row: 7 }, { kind: 'count', what: 'points', value: 1 })],
    ['polyline NaN', E, C(7, 0, NaN),
      want('brep.geometry', { table: 'curve', row: 7 }, { kind: 'notFinite', what: 'points' })],
    ['trimmed basis', E, CI(8, 0, 8),
      want('brep.geometry', { table: 'curve', row: 8 }, { kind: 'curveRef', what: 'basis', ref: 8 })],
    ['trimmed basis dimension', E, CI(8, 0, 11),
      want('brep.geometry', { table: 'curve', row: 8 }, { kind: 'curveRef', what: 'basis', ref: 11 })],
    ['trimmed without either', E, C(8, 1, NaN),
      want('brep.geometry', { table: 'curve', row: 8 }, { kind: 'trimNeither', trim: 2 })],
    ['trimmed partial point', E, C(8, 2, NaN),
      want('brep.geometry', { table: 'curve', row: 8 }, { kind: 'trimPartial', trim: 1 })],
    ['trimmed sense', E, CI(8, 1, 2),
      want('brep.geometry', { table: 'curve', row: 8 }, { kind: 'value', field: 'sense', value: 2 })],
    ['trimmed preference', E, CI(8, 2, 3),
      want('brep.geometry', { table: 'curve', row: 8 }, { kind: 'value', field: 'master representation', value: 3 })],
    ['composite segments', E, CI(9, 0, 0),
      want('brep.geometry', { table: 'curve', row: 9 }, { kind: 'count', what: 'segments', value: 0 })],
    ['composite segment', E, CI(9, 2, 9),
      want('brep.geometry', { table: 'curve', row: 9 }, { kind: 'curveRef', what: 'segment curve', ref: 9 })],
    ['composite transition', E, CI(9, 4, 4),
      want('brep.geometry', { table: 'curve', row: 9 }, { kind: 'value', field: 'transition', value: 4 })],
    ['composite same sense', E, CI(9, 3, 5),
      want('brep.geometry', { table: 'curve', row: 9 }, { kind: 'value', field: 'same_sense', value: 5 })],
    ['composite self_intersect', E, CI(9, 1, 3),
      want('brep.geometry', { table: 'curve', row: 9 }, { kind: 'value', field: 'self_intersect', value: 3 })],
    ['offset distance', E, C(10, 0, NaN),
      want('brep.geometry', { table: 'curve', row: 10 }, { kind: 'value', field: 'distance', value: NaN })],
    ['offset reference', E, C(10, 1, 1),
      want('brep.geometry', { table: 'curve', row: 10 }, { kind: 'notUnit', what: 'reference direction' })],
    ['offset basis dimension', E, CI(10, 0, 16),
      want('brep.geometry', { table: 'curve', row: 10 }, { kind: 'curveRef', what: 'basis', ref: 16 })],
    ['offset self_intersect', E, CI(10, 1, 9),
      want('brep.geometry', { table: 'curve', row: 10 }, { kind: 'value', field: 'self_intersect', value: 9 })],
    ['curve kind', E, (d) => { d.curve.kind[3] = 99; },
      want('brep.geometry', { table: 'curve', row: 3 }, { kind: 'value', field: 'kind', value: 99 })],
    ['curve dimension', E, (d) => { d.curve.dim[3] = 4; },
      want('brep.curveDimension', { row: 3, kind: 'hyperbola', dim: 4 })],
    ['curve pool offset', E, (d) => { d.curve.real[1] = -5; },
      want('brep.geometry', { table: 'curve', row: 1, kind: 'circle' }, { kind: 'realsBeyondPool' })],
    ['surface radius', E, S(1, 9, 0),
      want('brep.geometry', { table: 'surface', row: 1, kind: 'cylinder' },
        { kind: 'value', field: 'radius', value: 0 })],
    ['cone radius', E, S(2, 9, -1),
      want('brep.geometry', { table: 'surface', row: 2 }, { kind: 'value', field: 'radius', value: -1 })],
    ['cone angle', E, S(2, 10, Math.PI / 2),
      want('brep.geometry', { table: 'surface', row: 2 }, { kind: 'semiAngle', value: 1.5707963267948966 })],
    ['cone zero angle', E, S(2, 10, 0),
      want('brep.geometry', { table: 'surface', row: 2 }, { kind: 'semiAngle', value: 0 })],
    ['sphere radius', E, S(3, 9, NaN),
      want('brep.geometry', { table: 'surface', row: 3, kind: 'sphere' },
        { kind: 'value', field: 'radius', value: NaN })],
    ['torus radius', E, S(4, 10, 0),
      want('brep.geometry', { table: 'surface', row: 4 }, { kind: 'value', field: 'minor radius', value: 0 })],
    ['torus major', E, S(4, 9, -3),
      want('brep.geometry', { table: 'surface', row: 4 }, { kind: 'value', field: 'major radius', value: -3 })],
    ['degenerate torus radii', E, S(5, 9, 3),
      want('brep.geometry', { table: 'surface', row: 5 }, { kind: 'torusRadii' })],
    ['degenerate torus radii equal', E, S(5, 9, 2),
      want('brep.geometry', { table: 'surface', row: 5 }, { kind: 'torusRadii' })],
    ['select_outer alone', E, SI(4, 1, 1),
      want('brep.geometry', { table: 'surface', row: 4 }, { kind: 'selectOuter' })],
    ['torus flags', E, SI(4, 0, 2),
      want('brep.geometry', { table: 'surface', row: 4 }, { kind: 'value', field: 'degenerate', value: 2 })],
    ['torus select flag', E, SI(5, 1, 2),
      want('brep.geometry', { table: 'surface', row: 5 }, { kind: 'value', field: 'select_outer', value: 2 })],
    ['surface placement', E, S(0, 6, 0.9),
      want('brep.geometry', { table: 'surface', row: 0, id: 601, kind: 'plane' }, { kind: 'placementDirection' })],
    ['bspline surface u knots', E, SI(6, 11, 1),
      want('brep.geometry', { table: 'surface', row: 6 }, { kind: 'multiplicitySum', sum: 3, want: 4, dir: 'u' })],
    ['bspline surface v degree', E, SI(6, 1, 5),
      want('brep.geometry', { table: 'surface', row: 6 }, { kind: 'poles', poles: 3, degree: 5, dir: 'v' })],
    ['bspline surface weights', E, S(7, 4 + 12, -1),
      want('brep.geometry', { table: 'surface', row: 7 }, { kind: 'weights' })],
    ['bspline surface poles', E, S(6, 4, Infinity),
      want('brep.geometry', { table: 'surface', row: 6 }, { kind: 'notFinite', what: 'poles' })],
    ['bspline surface overrun', E, SI(6, 2, 1e6),
      want('brep.geometry', { table: 'surface', row: 6 }, { kind: 'realsBeyondPool' })],
    ['bspline surface negative', E, SI(6, 4, -2),
      want('brep.geometry', { table: 'surface', row: 6 }, { kind: 'negativeCounts' })],
    ['bspline surface flags', E, SI(6, 6, 2),
      want('brep.geometry', { table: 'surface', row: 6 }, { kind: 'value', field: 'rational', value: 2 })],
    ['bspline surface closed', E, SI(6, 7, 3),
      want('brep.geometry', { table: 'surface', row: 6 }, { kind: 'value', field: 'u_closed', value: 3 })],
    ['bspline surface v closed', E, SI(6, 8, 3),
      want('brep.geometry', { table: 'surface', row: 6 }, { kind: 'value', field: 'v_closed', value: 3 })],
    ['bspline surface self', E, SI(6, 9, 3),
      want('brep.geometry', { table: 'surface', row: 6 }, { kind: 'value', field: 'self_intersect', value: 3 })],
    ['bspline surface form', E, SI(6, 10, 11),
      want('brep.geometry', { table: 'surface', row: 6 }, { kind: 'value', field: 'form', value: 11 })],
    ['extrusion direction', E, S(8, 0, 2),
      want('brep.geometry', { table: 'surface', row: 8 }, { kind: 'notUnit', what: 'direction' })],
    ['extrusion magnitude', E, S(8, 3, 0),
      want('brep.geometry', { table: 'surface', row: 8 }, { kind: 'value', field: 'magnitude', value: 0 })],
    ['extrusion curve', E, SI(8, 0, 11),
      want('brep.geometry', { table: 'surface', row: 8 },
        { kind: 'curveRef', what: 'swept curve', ref: 11, dim: 2, want: 3 })],
    ['revolution axis', E, S(9, 3, 0),
      want('brep.geometry', { table: 'surface', row: 9 }, { kind: 'notUnit', what: 'axis direction' })],
    ['revolution location', E, S(9, 0, NaN),
      want('brep.geometry', { table: 'surface', row: 9 }, { kind: 'notFinite', what: 'axis location' })],
    ['revolution curve', E, SI(9, 0, 99),
      want('brep.geometry', { table: 'surface', row: 9 }, { kind: 'curveRef', what: 'swept curve', ref: 99 })],
    ['offset surface basis', E, SI(10, 0, 10),
      want('brep.geometry', { table: 'surface', row: 10 }, { kind: 'surfaceRef', what: 'basis', ref: 10 })],
    ['offset surface distance', E, S(10, 0, Infinity),
      want('brep.geometry', { table: 'surface', row: 10 }, { kind: 'value', field: 'distance', value: Infinity })],
    ['offset surface self', E, SI(10, 1, 3),
      want('brep.geometry', { table: 'surface', row: 10 }, { kind: 'value', field: 'self_intersect', value: 3 })],
    ['trimmed surface bounds', E, S(11, 1, 0),
      want('brep.geometry', { table: 'surface', row: 11 }, { kind: 'bounds', values: [0, 0, -1, 2] })],
    ['trimmed surface basis', E, SI(11, 0, -1),
      want('brep.geometry', { table: 'surface', row: 11 }, { kind: 'surfaceRef', what: 'basis', ref: -1 })],
    ['trimmed surface senses', E, SI(11, 1, 2),
      want('brep.geometry', { table: 'surface', row: 11 }, { kind: 'value', field: 'usense', value: 2 })],
    ['trimmed surface v sense', E, SI(11, 2, 2),
      want('brep.geometry', { table: 'surface', row: 11 }, { kind: 'value', field: 'vsense', value: 2 })],
    ['swept reference', E, SI(12, 2, 12),
      want('brep.geometry', { table: 'surface', row: 12 }, { kind: 'surfaceRef', what: 'reference surface', ref: 12 })],
    ['swept curve', E, SI(12, 0, 16),
      want('brep.geometry', { table: 'surface', row: 12 },
        { kind: 'curveRef', what: 'swept curve', ref: 16, dim: 2, want: 3 })],
    ['swept directrix', E, SI(12, 1, 400),
      want('brep.geometry', { table: 'surface', row: 12 }, { kind: 'curveRef', what: 'directrix', ref: 400 })],
    ['fixed reference', E, S(13, 1, 0),
      want('brep.geometry', { table: 'surface', row: 13 }, { kind: 'notUnit', what: 'fixed reference' })],
    ['fixed reference directrix', E, SI(13, 1, 12),
      want('brep.geometry', { table: 'surface', row: 13 },
        { kind: 'curveRef', what: 'directrix', ref: 12, dim: 2, want: 3 })],
    ['surface kind', E, (d) => { d.surface.kind[2] = 0; },
      want('brep.geometry', { table: 'surface', row: 2 }, { kind: 'value', field: 'kind', value: 0 })],
    ['vertex point', cube, (d) => { d.vertex.point[4] = NaN; }, want('brep.vertexPoint', { row: 1, id: 2 })],
    ['vertex tolerance', cube, (d) => { d.vertex.tolerance[0] = -1; },
      want('brep.tolerance', { table: 'vertex', row: 0, id: 1, value: -1 })],
    ['edge curve', cube, (d) => { d.edge.curve[0] = 99; }, want('brep.edgeCurve', { row: 0, id: 9, curve: 99 })],
    ['edge vertex', cube, (d) => { d.edge.start[0] = 8; },
      want('brep.refOutOfRange', { table: 'edge', row: 0, ref: 'vertex', index: 8 })],
    ['edge one vertex', cube, (d) => { d.edge.end[1] = -1; }, want('brep.edgeOneVertex', { row: 1, id: 10 })],
    ['edge nothing', cube, (d) => { d.edge.curve[0] = -1; d.edge.start[0] = d.edge.end[0] = -1; },
      want('brep.edgeUndefined', { row: 0, id: 9, used: true })],
    ['edge nothing, unused', E, (d) => { d.edge.curve[0] = -1; d.edge.start[0] = d.edge.end[0] = -1;
      d.coedge.edge[0] = 1; },
      want('brep.edgeUndefined', { row: 0, used: false })],
    ['edge sense', cube, (d) => { d.edge.sameSense[0] = 2; },
      want('brep.field', { table: 'edge', row: 0, field: 'same_sense', value: 2 })],
    ['edge range', cube, (d) => { d.edge.range[1] = NaN; },
      want('brep.range', { table: 'edge', row: 0, range: [0, NaN] })],
    ['edge tolerance', cube, (d) => { d.edge.tolerance[2] = Infinity; },
      want('brep.tolerance', { table: 'edge', row: 2, value: Infinity })],
    ['coedge edge', cube, (d) => { d.coedge.edge[0] = 12; },
      want('brep.refOutOfRange', { table: 'coedge', row: 0, ref: 'edge', index: 12 })],
    ['coedge orientation', cube, (d) => { d.coedge.orientation[0] = 4; },
      want('brep.field', { table: 'coedge', row: 0, field: 'orientation', value: 4 })],
    ['coedge p-curve', seamCylinder, (d) => { d.coedge.pcurve[0] = 0; }, want('brep.pcurve', { row: 0, curve: 0 })],
    ['coedge range', seamCylinder, (d) => { d.coedge.range[0] = Infinity; },
      want('brep.range', { table: 'coedge', row: 0, range: [Infinity, 2 * Math.PI] })],
    ['loop not joined', cube, (d) => { d.coedge.orientation[1] = 1 - d.coedge.orientation[1]!; },
      want('brep.loopOpen', { row: 0, coedge: 0, end: 2, start: 3 })],
    ['loop range', cube, (d) => { d.loop.count[0] = 30; },
      want('brep.childrenOutOfRange', { table: 'loop', row: 0, child: 'coedge', first: 0, count: 30 })],
    ['coedge in two loops', cube, (d) => { d.loop.first[1] = 2; },
      want('brep.childOwned', { table: 'loop', row: 1, child: 'coedge', index: 2 })],
    ['coedge in none', cube, (d) => { d.loop.count[5] = 3; }, want('brep.orphan', { table: 'coedge', row: 23 })],
    ['first coedge in none', cube, (d) => { d.loop.first[0] = 1; d.loop.count[0] = 3; },
      want('brep.orphan', { table: 'coedge', row: 0 })],
    ['empty edge loop', cube, (d) => { d.loop.count[5] = 0; }, want('brep.loopEmpty', { row: 5, count: 0 })],
    ['loop bound', cube, (d) => { d.loop.bound[0] = 3; },
      want('brep.field', { table: 'loop', row: 0, field: 'bound', value: 3 })],
    ['loop kind', cube, (d) => { d.loop.kind[0] = 7; },
      want('brep.field', { table: 'loop', row: 0, field: 'kind', value: 7 })],
    ['vertex loop', MODELS.spheres, (d) => { d.loop.first[1] = 9; },
      want('brep.vertexLoop', { row: 1, vertex: 9, count: 1 })],
    ['face surface', cube, (d) => { d.face.surface[0] = 6; },
      want('brep.refOutOfRange', { table: 'face', row: 0, id: 21, ref: 'surface', index: 6 })],
    ['face sense', cube, (d) => { d.face.sameSense[0] = 2; },
      want('brep.field', { table: 'face', row: 0, field: 'same_sense', value: 2 })],
    ['face loops', cube, (d) => { d.face.loopCount[5] = 2; },
      want('brep.childrenOutOfRange', { table: 'face', row: 5, child: 'loop', first: 5, count: 2 })],
    ['loop in two faces', cube, (d) => { d.face.firstLoop[1] = 0; },
      want('brep.childOwned', { table: 'face', row: 1, child: 'loop', index: 0 })],
    // (Loop 1 face 0's, then face 1 claiming loops 0 and 1: taken past its first.)
    ['loop in two faces, past the first', cube, (d) => { d.face.firstLoop[0] = 1; d.face.firstLoop[1] = 0;
      d.face.loopCount[1] = 2; }, want('brep.childOwned', { table: 'face', row: 1, child: 'loop', index: 1 })],
    ['loop in none', cube, (d) => { d.face.loopCount[5] = 0; }, want('brep.orphan', { table: 'loop', row: 5 })],
    ['face tolerance', cube, (d) => { d.face.tolerance[0] = -0.1; },
      want('brep.tolerance', { table: 'face', row: 0, value: -0.1 })],
    ['shell kind', cube, (d) => { d.shell.kind[0] = 0; },
      want('brep.field', { table: 'shell', row: 0, field: 'kind', value: 0 })],
    ['shell face', cube, (d) => { d.faceUse.face[2] = 40; },
      want('brep.refOutOfRange', { table: 'shell', row: 0, ref: 'face', index: 40 })],
    ['shell range', cube, (d) => { d.shell.count[0] = 9; },
      want('brep.childrenOutOfRange', { table: 'shell', row: 0, child: 'faceUse', first: 0, count: 9 })],
    ['face use in none', cube, (d) => { d.shell.count[0] = 5; }, want('brep.orphan', { table: 'faceUse', row: 5 })],
    ['face use in two shells', MODELS.spheres, (d) => { d.shell.first[1] = 0; },
      want('brep.childOwned', { table: 'shell', row: 1, child: 'faceUse', index: 0 })],
    ['body kind', cube, (d) => { d.body.kind[0] = 9; },
      want('brep.field', { table: 'body', row: 0, id: 100, field: 'kind', value: 9 })],
    ['body members', cube, (d) => { d.body.count[0] = 0; }, want('brep.bodyEmpty', { row: 0 })],
    ['body shell', cube, (d) => { d.member.ref[0] = 1; },
      want('brep.refOutOfRange', { table: 'body', row: 0, ref: 'shell', index: 1 })],
    ['solid of an open shell', cube, (d) => { d.shell.kind[0] = 2; },
      want('brep.solidOpenShell', { row: 0, shell: 0 })],
    ['shell open by kind, closed by its edges', cube, (d) => { d.shell.kind[0] = 2; },
      want('brep.shellClosed', { row: 0, declared: 'open' })],
    ['shell closed by kind, open by its edges', cube, (d) => { d.coedge.orientation[0] = 2; },
      want('brep.shellClosed', { row: 0, declared: 'closed' })],
    ['shell declared', cube, (d) => { d.shell.declared[0] = 9; },
      want('brep.field', { table: 'shell', row: 0, field: 'declared', value: 9 })],
    ['shell in pieces', MODELS.spheres, (d) => { d.shell.count[0] = 2; d.shell.count[1] = 0; },
      want('brep.shellPieces', { row: 0, id: 12, pieces: 2 })],
    ['body declared', cube, (d) => { d.body.declared[0] = 9; },
      want('brep.field', { table: 'body', row: 0, id: 100, field: 'declared', value: 9 })],
    ['a sheet of one closed shell', cube, (d) => { d.body.kind[0] = 2; },
      want('brep.sheetClosed', { row: 0, id: 100 })],
    ['outer loop not first', MODELS.spheres, (d) => {
      const f = d.face.firstLoop[1]!;
      d.loop.bound[f] = 2;
      d.loop.bound[f + 1] = 1;
    }, want('brep.outerNotFirst', { row: 1, id: 11 })],
    ['member in two bodies', MODELS.spheres, (d) => { d.body.first[1] = 0; },
      want('brep.childOwned', { table: 'body', row: 1, child: 'member', index: 0 })],
    ['member in none', MODELS.spheres, (d) => { d.body.count[1] = 0; },
      want('brep.orphan', { table: 'member', row: 1 })],
    ['member range', cube, (d) => { d.body.first[0] = 3; },
      want('brep.childrenOutOfRange', { table: 'body', row: 0, child: 'member', first: 3, count: 1 })],
    ['wire edge', MODELS.facetedAndWire, (d) => { d.member.ref[1] = 99; },
      want('brep.refOutOfRange', { table: 'body', row: 1, ref: 'edge', index: 99 })],
    ['item kind', cube, (d) => { d.item.kind[0] = 0; },
      want('brep.field', { table: 'item', row: 0, id: 101, field: 'kind', value: 0 })],
    ['item body', cube, (d) => { d.item.ref[0] = 1; },
      want('brep.refOutOfRange', { table: 'item', row: 0, ref: 'body', index: 1 })],
    ['item point', E, (d) => { d.item.ref[26] = d.pool.itemReal.length; }, want('brep.itemPoint', { row: 26, at: 3 })],
    ['copy without id', INST, (d) => { d.copy.id[0] = 0; }, want('brep.copyIds', { row: 0 })],
    ['copy without source', INST, (d) => { d.copy.source[1] = 0; }, want('brep.copyIds', { row: 1 })],
    ['copy id twice', INST, (d) => { d.copy.id[1] = d.copy.id[0]!; }, want('brep.copyIdTwice', { row: 1, id: 78 })],
    ['copy path range', INST, (d) => { d.copy.count[0] = 99; }, want('brep.copyPath', { row: 0, first: 0, count: 99 })],
    ['copy path id', INST, (d) => { d.pool.copyPath[0] = 0; }, want('brep.copyPathId', { row: 26 })],
    ['duplicate face ids', cube, (d) => { d.face.id[3] = 21; },
      want('brep.duplicateId', { table: 'face', row: 3, id: 21, firstTable: 'face', first: 0 })],
    ['duplicate edge ids', cube, (d) => { d.edge.id[3] = 9; },
      want('brep.duplicateId', { table: 'edge', row: 3, id: 9, firstTable: 'edge', first: 0 })],
    ['duplicate vertex ids', cube, (d) => { d.vertex.id[7] = 1; },
      want('brep.duplicateId', { table: 'vertex', row: 7, id: 1, firstTable: 'vertex', first: 0 })],
    // The cube's ids (models.ts' box): vertices 1-8, edges 9-20, faces 21-26, the solid 100, its item 101.
    ['an edge with a vertex\'s id', cube, (d) => { d.edge.id[0] = 1; },
      want('brep.duplicateId', { table: 'edge', row: 0, id: 1, firstTable: 'vertex', first: 0 })],
    ['an item with a face\'s id, not its body\'s', cube, (d) => { d.item.id[0] = 21; },
      want('brep.duplicateId', { table: 'item', row: 0, id: 21, firstTable: 'face', first: 0 })],
    ['curve without id', cube, (d) => { d.curve.id[2] = 0; }, want('brep.noId', { table: 'curve', row: 2 })],
    ['coedge without id', cube, (d) => { d.coedge.id[5] = 0; }, want('brep.noId', { table: 'coedge', row: 5 })],
    ['item without id', cube, (d) => { d.item.id[0] = 0; }, want('brep.noId', { table: 'item', row: 0 })],
    ['id at the counter', cube, (d) => { d.part.nextId[0] = 150; },
      want('brep.idPastCounter', { table: 'shell', row: 0, id: 150, next: 150 })],
    ['copy id past the counter', INST, (d) => { d.copy.id[0] = 4000000; },
      want('brep.idPastCounter', { table: 'copy', row: 0, id: 4000000, next: INST().finish().part.nextId[0]! })],
    // The row of copy 1's id given another id (below the counter, no row's): copy 1 left without its row.
    ['copy without its row', INST, (d) => {
      const at = ID_TABLES.find((t) => d[t].id.includes(d.copy.id[1]!))!;
      d[at].id[d[at].id.indexOf(d.copy.id[1]!)] = 3;
    }, want('brep.copyWithoutRow', { row: 1, id: 79 })],
  ];
  const seen = new Set<string>(), missed: string[] = [];
  for (const [what, make, plant, w] of cases) {
    assert.ok(!seen.has(what), `case named twice: ${what}`);
    seen.add(what);
    const d = copy(make().finish());
    plant(d);
    const ds = validateBrep(d);
    if (!ds.some((x) => says(x, w))) missed.push(`${what}: ${JSON.stringify(ds.slice(0, 4))}`);
  }
  assert.deepEqual(missed, []);
});

test('validateBrep: no two rows share an id, whatever their tables, but an item its row\'s', () => {
  // The cube's ids (models.ts' box): vertices 1-8, edges 9-20, faces 21-26, the solid 100, its item 101.
  const d = copy(cube().finish());
  const dup = (x: BrepData) => validateBrep(x).filter((y) => y.code === 'brep.duplicateId').map((y) => y.data);
  // The item given its body's id: as importers give it, no duplicate.
  d.item.id[0] = 100;
  assert.deepEqual(dup(d), []);
  // One id on three rows of three tables: the later two said, each against the first, in table then row order.
  d.face.id[2] = 3;
  d.edge.id[5] = 3;
  assert.deepEqual(dup(d), [{ table: 'edge', row: 5, id: 3, firstTable: 'vertex', first: 2 },
    { table: 'face', row: 2, id: 3, firstTable: 'vertex', first: 2 }]);
  // An item of a face carrying the face's id is no duplicate; one carrying another face's is.
  const e = copy(cube().finish());
  e.item.kind[0] = ITEM_KIND.face;
  e.item.ref[0] = 4;
  e.item.id[0] = 25;
  assert.deepEqual(dup(e), []);
  e.item.id[0] = 24;
  assert.deepEqual(dup(e), [{ table: 'item', row: 0, id: 24, firstTable: 'face', first: 3 }]);
});

test('validateBrep: warnings are warnings, and the count is capped', () => {
  const d = copy(cube().finish());
  // (Two rows with one id are an error: ids must tell rows apart.)
  d.face.id[3] = 21;
  assert.deepEqual(validateBrep(d).map((x) => [x.severity, x.code]), [['error', 'brep.duplicateId']]);
  // Two outer bounds on a face: kept from files that have them, so a warning.
  const two = copy(MODELS.spheres().finish());
  two.loop.bound[1] = 1;
  assert.deepEqual(validateBrep(two).map((x) => [x.severity, x.code, x.data]),
    [['warning', 'brep.outerBounds', { row: 1, id: 11, count: 2 }]]);
  const b = new BrepBuilder();
  for (let k = 0; k < MAX_DIAGNOSTICS + 5; k++) b.addVertex({ point: [0, 0, 0], tolerance: -1 });
  const ds = validateBrep(b.finish());
  assert.equal(ds.length, MAX_DIAGNOSTICS + 1);
  assert.deepEqual([ds.at(-1)!.severity, ds.at(-1)!.code, ds.at(-1)!.data], ['warning', 'brep.more', { count: 5 }]);
});

test('internal and external coedges needn\'t join', () => {
  const b = new BrepBuilder();
  const shell = box(b, [1, 1, 1]);
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }] }) });
  const d = copy(b.finish());
  // The third face's first and third coedges are reversed: as internal and external they would join only if read
  // as reversed.
  assert.deepEqual([d.coedge.orientation[8], d.coedge.orientation[10]], [1, 1]);
  d.coedge.orientation[8] = 2;
  d.coedge.orientation[10] = 3;
  // (The shell then open by its edges: those uses bound nothing.)
  d.shell.kind[0] = SHELL_KIND.open;
  assert.deepEqual(validateBrep(d).filter((x) => x.severity === 'error'), []);
});

test('joining is checked only where both vertices are known', () => {
  const b = new BrepBuilder();
  const circle = b.addCurve({ kind: 'circle', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] },
    radius: 1 });
  const v = [b.addVertex({ point: [1, 0, 0] }), b.addVertex({ point: [-1, 0, 0] })];
  const half = b.addEdge({ curve: circle, start: v[0], end: v[1], sameSense: true });
  const rest = b.addEdge({ curve: circle, sameSense: true });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  b.addItem({ kind: 'face', ref: b.addFace({ surface: plane, sameSense: true, loops: [{ kind: 'edge', bound: 'outer',
    sense: true, coedges: [{ edge: half, orientation: 'forward' }, { edge: rest, orientation: 'forward' }] }] }) });
  assert.deepEqual(validateBrep(b.finish()), []);
});

test('unit directions: just over the tolerance is an error, within it not', () => {
  const plant = (eps: number) => {
    const d = copy(everyKind().finish());
    d.pool.curveReal[d.curve.real[0]! + 5] = 0.8 + eps;
    return validateBrep(d).filter((x) => says(x, want('brep.geometry', { table: 'curve', row: 0 },
      { kind: 'notUnit', what: 'direction' }))).length;
  };
  assert.equal(plant(1e-12), 0);
  assert.equal(plant(1e-8), 1);
});
