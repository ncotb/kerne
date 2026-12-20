import assert from 'node:assert/strict';
import test from 'node:test';
import { BrepBuilder, type BrepData, curveEvaluator, decode, openAnalysis, PROVENANCE, type Surface, validateBrep }
  from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { type Diagnostic, healFix } from '@ncotb/cad-scene';
import { type HealOptions, healPart } from '../src/index.ts';
import { facesMeet } from '../src/fix/rebuild.ts';
import { dataOf, healedAgain, sameParameterGap } from './util.ts';

const module = await init();
type V3 = [number, number, number];

interface BoxOpts {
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
function box(opts: BoxOpts = {}): { d: BrepData; e: number } {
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

/**
 * Half a cylinder of radius 2 about z (y >= 0, or y <= 0 where `pole` is negative; z from 0 to 3) and the half disk
 * z = 3 over it, sharing the top edge from (2, 0, 3) to (-2, 0, 3): a quadratic B-spline with its middle pole at
 * (0, `pole`, 3) (on the plane; through (0, pole / 2, 3) halfway, so on the circle there where pole is 4, off it
 * between), with `exact` the circle itself, or with `along` the line along the chord at y = along. `against` builds
 * the edge from (-2, 0, 3) to (2, 0, 3), against its curve. Returns the model and that edge's row.
 */
function halfCylinder(pole = 4, exact = false, against = false, along?: number): { d: BrepData; e: number } {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const axis = { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] };
  const A0 = b.addVertex({ point: [2, 0, 0], id: 1 }), B0 = b.addVertex({ point: [-2, 0, 0], id: 2 });
  const A1 = b.addVertex({ point: [2, 0, 3], id: 3 }), B1 = b.addVertex({ point: [-2, 0, 3], id: 4 });
  // (The bottom arc on the side the top bulges to: y <= 0 where pole is negative, from 2 pi back to pi.)
  const bottom = b.addEdge({ curve: b.addCurve({ kind: 'circle', position: axis, radius: 2 }), start: A0, end: B0,
    sameSense: pole > 0, range: pole > 0 ? [0, Math.PI] : [2 * Math.PI, Math.PI], id: 11 });
  const top = along !== undefined ? b.addCurve({ kind: 'line', point: [2, along, 3], direction: [-1, 0, 0],
    magnitude: 1 })
    : exact ? b.addCurve({ kind: 'circle', position: { ...axis, origin: [0, 0, 3] }, radius: 2 })
    : b.addCurve({ kind: 'bspline', degree: 2, knots: [0, 1], multiplicities: [3, 3],
      poles: [[2, 0, 3], [0, pole, 3], [-2, 0, 3]], closed: false, selfIntersect: false, form: 'unspecified' });
  const range: [number, number] = along !== undefined ? [0, 4] : exact ? [0, Math.PI] : [0, 1];
  const eTop = b.addEdge({ curve: top, start: against ? B1 : A1, end: against ? A1 : B1, sameSense: !against,
    range: against ? [range[1], range[0]] : range, id: 12 });
  const line = (p: V3, q: V3, id: number, s: number, t: number) => b.addEdge({ curve: b.addCurve({ kind: 'line',
    point: p, direction: [(q[0] - p[0]) / Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]),
      (q[1] - p[1]) / Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]),
      (q[2] - p[2]) / Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2])], magnitude: 1 }), start: s, end: t,
  sameSense: true, id });
  const sideA = line([2, 0, 0], [2, 0, 3], 13, A0, A1), sideB = line([-2, 0, 0], [-2, 0, 3], 14, B0, B1);
  const diameter = line([-2, 0, 3], [2, 0, 3], 15, B1, A1);
  const fwd = (on: boolean) => (on ? 'forward' as const : 'reversed' as const);
  const side = b.addFace({ surface: b.addSurface({ kind: 'cylinder', position: axis, radius: 2 }), sameSense: true,
    loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: [{ edge: bottom, orientation: 'forward' },
      { edge: sideB, orientation: 'forward' }, { edge: eTop, orientation: fwd(against) },
      { edge: sideA, orientation: 'reversed' }] }], id: 21 });
  const cap = b.addFace({ surface: b.addSurface({ kind: 'plane', position: { ...axis, origin: [0, 0, 3] } }),
    sameSense: true, loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges: [
      { edge: eTop, orientation: fwd(!against) }, { edge: diameter, orientation: 'forward' }] }], id: 22 });
  const shell = b.addShell({ kind: 'open', faces: [{ face: side, sense: true }, { face: cap, sense: true }] });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
  return { d: b.finish(), e: eTop };
}

const near = (a: ArrayLike<number>, b: ArrayLike<number>, tol: number) =>
  Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!) <= tol;

/** Edge e's curve's points at the ends of its range and halfway, the curve's kind. */
function ends(d: BrepData, e: number) {
  const c = curveEvaluator(d, d.edge.curve[e]!)!, [t0, t1] = [d.edge.range[2 * e]!, d.edge.range[2 * e + 1]!];
  return { kind: decode.curve(d, d.edge.curve[e]!).kind, start: c.point(t0), mid: c.point((t0 + t1) / 2),
    end: c.point(t1), t0, t1 };
}

const said = (r: { diagnostics: Diagnostic[] }, fix: string) => r.diagnostics.filter((x) => healFix(x) === fix);

/** Healed with `opts`: valid, its analysis's range of the edge healing's where `rebuilt`, healing again leaving it. */
async function healed(d: BrepData, opts: HealOptions = {}) {
  const r = await healPart(d, opts, module);
  assert.deepEqual(validateBrep(r.model).filter((x) => x.severity === 'error').map((x) => x.code), []);
  const again = await healPart(r.model, opts, module, undefined, r.analysis);
  assert.equal(again.changed, false);
  const fresh = await healedAgain(module, r, opts, 'again');
  assert.deepEqual(fresh.diagnostics.filter((x) => ['lineOnVertices', 'curveFromFaces'].includes(healFix(x) ?? ''))
    .map((x) => x.code), []);
  return r;
}

test('lineOnVertices: a line moved off its chord across both faces becomes the line through its vertices', async () => {
  const { d, e } = box({ shift: [0, -0.3, -0.4] });
  const r = await healed(d);
  const x = ends(r.model, e);
  assert.equal(x.kind, 'line');
  assert.ok(near(x.start, [0, 0, 0], 1e-12) && near(x.end, [4, 0, 0], 1e-12), JSON.stringify(x));
  assert.ok(near(x.mid, [2, 0, 0], 1e-12));
  // Nothing grown: the edge's tolerance as given, none said.
  assert.ok(Number.isNaN(r.model.edge.tolerance[e]!));
  assert.equal(r.diagnostics.find((y) => y.code === 'heal.tolerancesGrown'), undefined);
  const s = said(r, 'lineOnVertices');
  assert.equal(s.length, 1);
  assert.equal(s[0]!.severity, 'warning');
  const data = dataOf(s[0], 'heal.lineOnVertices').edges;
  assert.equal(data.length, 1);
  assert.deepEqual(data[0]!.edge, { id: d.edge.id[e]!, row: e });
  assert.equal(data[0]!.kind, 'line');
  // 0.4 mm off the bottom, 0.3 off the front; the part's 1e-6 the tolerance.
  assert.ok(Math.abs(data[0]!.off - 0.4) < 1e-9, `${data[0]!.off}`);
  assert.equal(data[0]!.tolerance, 1e-6);
  assert.equal(said(r, 'curveFromFaces').length, 0);
  // The edge's range healing's in the analysis; another edge's not.
  const a = openAnalysis(new Uint8Array(r.analysis!.buffer));
  assert.equal(a.edge.rangeFrom[e], PROVENANCE.healed);
  assert.notEqual(a.edge.rangeFrom[e === 0 ? 1 : 0], PROVENANCE.healed);
});

test('lineOnVertices: the line run against its edge keeps its sense, the edge against it', async () => {
  const { d, e } = box({ shift: [0, -0.3, -0.4], against: true });
  const r = await healed(d);
  const x = ends(r.model, e);
  assert.equal(r.model.edge.sameSense[e], 0);
  assert.ok(near(x.start, [0, 0, 0], 1e-12) && near(x.end, [4, 0, 0], 1e-12), JSON.stringify(x));
  // The parameter runs from the end vertex to the start, as the old line's did.
  assert.ok(x.t0 > x.t1, `${x.t0} ${x.t1}`);
});

test('the uses\' p-curves at the true edge measured against the new line: within the tolerance, none grown',
  async () => {
    for (const against of [false, true]) {
      const { d, e } = box({ shift: [0, -0.3, -0.4], pcurves: true, against });
      const r = await healed(d);
      const m = r.model;
      for (let c = 0; c < m.coedge.edge.length; c++) {
        if (m.coedge.edge[c] !== e) continue;
        const gap = sameParameterGap(module, m, c, [m.edge.range[2 * e]!, m.edge.range[2 * e + 1]!]);
        assert.ok(gap < 1e-9, `against ${against}: coedge ${c}'s p-curve ${gap} off`);
      }
      assert.ok(Number.isNaN(m.edge.tolerance[e]!), `against ${against}: ${m.edge.tolerance[e]}`);
    }
  });

test('the gate: a line off by more than the edge\'s tolerance rebuilt, however small; within it, left', async () => {
  for (const [shift, rebuilt] of [[0.004, false], [0.02, true], [0.0102, true]] as const) {
    const { d, e } = box({ shift: [0, 0, -shift], tolerance: 0.01 });
    const r = await healed(d);
    assert.equal(said(r, 'lineOnVertices').length, rebuilt ? 1 : 0, `shifted ${shift}`);
    assert.ok(near(ends(r.model, e).mid, [2, 0, rebuilt ? 0 : -shift], 1e-12), `shifted ${shift}`);
    if (rebuilt) assert.equal(dataOf(said(r, 'lineOnVertices')[0], 'heal.lineOnVertices').edges[0]!.tolerance, 0.01);
  }
});

test('lineOnVertices left: a line not along its chord (its end off it past the vertex tolerance), a vertex off a '
  + 'face', async () => {
  // Turned: curveFromFaces (two planes) gives the chord instead, where it's on.
  const turned = box({ tilt: 0.01 });
  const r = await healed(turned.d, { fixes: { curveFromFaces: false } });
  assert.equal(said(r, 'lineOnVertices').length, 0);
  assert.equal(ends(r.model, turned.e).kind, 'line');
  assert.ok(!near(ends(r.model, turned.e).end, [4, 0, 0], 1e-3));
  const both = await healed(turned.d);
  assert.equal(said(both, 'lineOnVertices').length, 0);
  assert.equal(said(both, 'curveFromFaces').length, 1);
  assert.ok(near(ends(both.model, turned.e).end, [4, 0, 0], 1e-12));
  // Corner 1 lifted off the bottom: no edge at it rebuilt, by either fix.
  const lifted = box({ shift: [0, -0.3, -0.4], corner1: [0, 0, 0.3] });
  const l = await healed(lifted.d);
  assert.equal(said(l, 'lineOnVertices').length + said(l, 'curveFromFaces').length, 0);
});

test('the switches: an edge both fit is lineOnVertices\' where on, curveFromFaces\' where only it is, neither\'s '
  + 'where both are off (its tolerance grown)', async () => {
  const { d, e } = box({ shift: [0, -0.3, -0.4] });
  const faces = await healed(d, { fixes: { lineOnVertices: false } });
  assert.equal(said(faces, 'lineOnVertices').length, 0);
  assert.equal(dataOf(said(faces, 'curveFromFaces')[0], 'heal.curveFromFaces').edges[0]!.kind, 'line');
  assert.ok(near(ends(faces.model, e).mid, [2, 0, 0], 1e-12));
  const off = await healed(d, { fixes: { lineOnVertices: false, curveFromFaces: false } });
  assert.equal(said(off, 'lineOnVertices').length + said(off, 'curveFromFaces').length, 0);
  assert.ok(near(ends(off.model, e).mid, [2, -0.3, -0.4], 1e-12));
  assert.ok(off.model.edge.tolerance[e]! >= 0.4, `${off.model.edge.tolerance[e]}`);
  // The healed model healed with them on: rebuilt then, its grown tolerance covering the gap.
  const on = await healPart(off.model, {}, module, undefined, off.analysis);
  assert.equal(said(on, 'lineOnVertices').length, 0);
});

test('curveFromFaces: a B-spline between two planes becomes the line they meet in through its vertices', async () => {
  const { d, e } = box({ bow: [0, -0.5, -0.5] });
  const r = await healed(d);
  const x = ends(r.model, e);
  assert.equal(x.kind, 'line');
  assert.ok(near(x.start, [0, 0, 0], 1e-12) && near(x.mid, [2, 0, 0], 1e-12) && near(x.end, [4, 0, 0], 1e-12));
  const s = dataOf(said(r, 'curveFromFaces')[0], 'heal.curveFromFaces').edges;
  assert.equal(s.length, 1);
  // The quadratic's middle pole half a unit off each plane: halfway, a quarter.
  assert.ok(Math.abs(s[0]!.off - 0.25) < 1e-9, `${s[0]!.off}`);
  assert.equal(said(r, 'lineOnVertices').length, 0);
});

test('curveFromFaces: a B-spline between a plane across a cylinder\'s axis and the cylinder becomes its circle\'s arc '
  + 'through its vertices, on the side the old curve runs, in its sense', async () => {
  for (const [pole, against] of [[4, false], [-4, false], [4, true], [3, false]] as const) {
    const { d, e } = halfCylinder(pole, false, against);
    const r = await healed(d);
    const x = ends(r.model, e), what = `pole ${pole} against ${against}`;
    assert.equal(x.kind, 'circle', what);
    const c = decode.curve(r.model, r.model.edge.curve[e]!) as { radius: number; position: { origin: number[] } };
    assert.ok(Math.abs(c.radius - 2) < 1e-12 && near(c.position.origin, [0, 0, 3], 1e-12), what);
    const [from, to]: [V3, V3] = against ? [[-2, 0, 3], [2, 0, 3]] : [[2, 0, 3], [-2, 0, 3]];
    assert.ok(near(x.start, from, 1e-12) && near(x.end, to, 1e-12), `${what}: ${JSON.stringify(x)}`);
    assert.ok(near(x.mid, [0, Math.sign(pole) * 2, 3], 1e-12), `${what}: ${JSON.stringify(x.mid)}`);
    assert.equal(Math.abs(x.t1 - x.t0), Math.PI, what);
    // The parameter runs as the old curve's: from (2, 0, 3).
    assert.equal(x.t0 < x.t1, !against, what);
    assert.equal(said(r, 'curveFromFaces').length, 1, what);
  }
});

test('a line along its chord across a cylinder\'s end: its chord off the cylinder, the circle\'s arc instead '
  + '(curveFromFaces), on the line\'s side', async () => {
  const { d, e } = halfCylinder(4, false, false, 0.5);
  const r = await healed(d);
  assert.equal(said(r, 'lineOnVertices').length, 0);
  assert.equal(dataOf(said(r, 'curveFromFaces')[0], 'heal.curveFromFaces').edges[0]!.kind, 'circle');
  const x = ends(r.model, e);
  assert.equal(x.kind, 'circle');
  assert.ok(near(x.mid, [0, 2, 3], 1e-12), JSON.stringify(x.mid));
  // With curveFromFaces off, nothing: the chord isn't on the cylinder.
  const off = await healed(d, { fixes: { curveFromFaces: false } });
  assert.equal(said(off, 'lineOnVertices').length + said(off, 'curveFromFaces').length, 0);
  assert.equal(ends(off.model, e).kind, 'line');
});

test('a vertex off a face by less than the edge\'s tolerance but more than its own: left', async () => {
  // Corner 1 0.003 mm above the bottom, its tolerance the part's 1e-6; the edge's 0.01, its line 0.05 off. The chord
  // would lie on both planes within the edge's tolerance, yet the vertex isn't on the bottom.
  const { d, e } = box({ shift: [0, 0, -0.05], corner1: [0, 0, 0.003], tolerance: 0.01 });
  const r = await healed(d);
  assert.equal(said(r, 'lineOnVertices').length + said(r, 'curveFromFaces').length, 0);
  assert.ok(near(ends(r.model, e).mid, [2, 0, -0.05], 1e-12));
});

test('curveFromFaces left: the circle itself (on both faces), and its switch off', async () => {
  const exact = halfCylinder(4, true);
  const r = await healed(exact.d);
  assert.equal(said(r, 'curveFromFaces').length, 0);
  const off = await healed(halfCylinder().d, { fixes: { curveFromFaces: false } });
  assert.equal(said(off, 'curveFromFaces').length, 0);
  assert.equal(ends(off.model, halfCylinder().e).kind, 'bspline');
});

const P = (origin: number[], axis: number[]): Surface => ({ kind: 'plane', position: { origin, axis,
  xDir: Math.abs(axis[0]!) < 0.9 ? [1, 0, 0] : [0, 1, 0] } }) as Surface;
const R = (kind: 'cylinder' | 'sphere', origin: number[], radius: number, axis = [0, 0, 1]): Surface => ({ kind,
  position: { origin, axis, xDir: Math.abs(axis[0]!) < 0.9 ? [1, 0, 0] : [0, 1, 0] }, radius }) as Surface;
const cone = (origin: number[], radius: number, semiAngle: number): Surface => ({ kind: 'cone', position: { origin,
  axis: [0, 0, 1], xDir: [1, 0, 0] }, radius, semiAngle }) as Surface;
const torus = (origin: number[], major: number, minor: number): Surface => ({ kind: 'torus', position: { origin,
  axis: [0, 0, 1], xDir: [1, 0, 0] }, majorRadius: major, minorRadius: minor }) as Surface;

test('facesMeet: the pairs in closed form, each through both vertices; the rest none', () => {
  const p: V3 = [3, 0, 1], q: V3 = [0, 3, 1], tol = 1e-6;
  const circle = (s1: Surface, s2: Surface, a: V3 = p, b: V3 = q) => {
    const x = facesMeet(s1, s2, a, b, 2 * tol, tol);
    return x?.kind === 'circle' ? { centre: x.centre.map((c) => +c.toFixed(9)), r: +x.radius.toFixed(9),
      axis: x.axis.map((c) => Math.abs(+c.toFixed(9))) } : x;
  };
  const ring = { centre: [0, 0, 1], r: 3, axis: [0, 0, 1] };
  assert.deepEqual(facesMeet(P([0, 0, 0], [0, 0, 1]), P([0, 0, 0], [1, 0, 0]), p, q, 2 * tol, tol), { kind: 'line' });
  assert.equal(facesMeet(P([0, 0, 0], [0, 0, 1]), P([0, 0, 5], [0, 0, -1]), p, q, 2 * tol, tol), undefined);
  assert.deepEqual(circle(P([0, 0, 1], [0, 0, 1]), R('cylinder', [0, 0, 0], 3)), ring);
  assert.deepEqual(circle(R('cylinder', [0, 0, -7], 3), P([0, 0, 1], [0, 0, -1])), ring);
  // A tilted plane meets a cylinder in an ellipse.
  assert.equal(circle(P([0, 0, 1], [0, 0.1, 1]), R('cylinder', [0, 0, 0], 3)), undefined);
  // A sphere and any plane: the plane's normal the axis, through the sphere's centre.
  const r = Math.hypot(3, 3);
  assert.deepEqual(circle(P([0, 0, 1], [1, 1, 0]), R('sphere', [0, 0, 1], r), [3, -3, 1], [0, 0, 1 + r]),
    { centre: [0, 0, 1], r: +r.toFixed(9), axis: [Math.SQRT1_2, Math.SQRT1_2, 0].map((c) => +c.toFixed(9)) });
  // A cone across the plane, a cylinder and a coaxial sphere or torus, the circle where they meet.
  assert.deepEqual(circle(P([0, 0, 1], [0, 0, 1]), cone([0, 0, 0], 2, Math.atan(1))), ring);
  assert.deepEqual(circle(R('cylinder', [0, 0, 0], 3), R('sphere', [0, 0, 1], 3)), ring);
  assert.deepEqual(circle(R('sphere', [0, 0, 1], 3), R('cylinder', [0, 0, 5], 3)), ring);
  assert.deepEqual(circle(torus([0, 0, 0], 3, 1), R('cylinder', [0, 0, 0], 3)), ring);
  // A sphere off the cylinder's axis, two cylinders apart: none.
  assert.equal(circle(R('cylinder', [0, 0, 0], 3), R('sphere', [0.1, 0, 1], 3)), undefined);
  assert.equal(circle(R('cylinder', [0, 0, 0], 3), R('cylinder', [0.1, 0, 0], 3)), undefined);
  // The vertices on two circles a torus and a cylinder of its major radius meet in (z = 1 and z = -1).
  assert.equal(circle(torus([0, 0, 0], 3, 1), R('cylinder', [0, 0, 0], 3), [3, 0, 1], [0, 3, -1]), undefined);
  // Two spheres: the axis through their centres; concentric, none.
  assert.deepEqual(circle(R('sphere', [0, 0, 0], Math.hypot(3, 1)), R('sphere', [0, 0, 2], Math.hypot(3, 1))),
    ring);
  assert.equal(circle(R('sphere', [0, 0, 0], 3), R('sphere', [0, 0, 0], 4)), undefined);
  // A plane across a torus meets it in two circles at one height: vertices on the inner and the outer, none.
  const h = Math.sqrt(0.75);
  assert.equal(circle(P([0, 0, 0.5], [0, 0, 1]), torus([0, 0, 0], 3, 1), [3 + h, 0, 0.5], [0, 3 - h, 0.5]), undefined);
  assert.deepEqual(circle(P([0, 0, 0.5], [0, 0, 1]), torus([0, 0, 0], 3, 1), [3 + h, 0, 0.5], [0, 3 + h, 0.5]),
    { centre: [0, 0, 0.5], r: +(3 + h).toFixed(9), axis: [0, 0, 1] });
  // A free-form surface: no rule.
  assert.equal(circle({ kind: 'bspline' } as Surface, R('cylinder', [0, 0, 0], 3)), undefined);
});
