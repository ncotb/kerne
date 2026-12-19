import assert from 'node:assert/strict';
import test from 'node:test';
import { type BrepData, BrepBuilder, brepFromJson, brepToJson, LOOP_KIND, rowCount }
  from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { hasCode, healFix } from '@ncotb/cad-scene';
import { healPart } from '../src/index.ts';
import { dropFins, finWork, offBox } from '../src/fix/fin.ts';
import { topoWork } from '../src/fix/coincident.ts';
import { assertRebuilt } from './models.ts';
import { fixErrors, healedAgain } from './util.ts';

const module = await init();
const errors = (d: BrepData) => fixErrors(d).map((x) => x.code);
type V3 = [number, number, number];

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
interface Fin { th: number; mx?: number; bulge?: number; straight?: boolean; hole?: boolean; flipped?: boolean;
  name?: number; spur?: boolean; own?: boolean; bump?: number; cap?: boolean; plug?: boolean; wide?: boolean;
  sameWay?: boolean }

function finned(x: Fin): BrepData {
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

/** Each edge's uses in the model's shells, by id: those not once each way. */
function unpaired(d: BrepData): number[] {
  const w = new Map<number, [number, number]>();
  for (let f = 0; f < rowCount(d, 'face'); f++) {
    for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
      if (d.loop.kind[l] !== LOOP_KIND.edge) continue;
      for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
        const k = w.get(d.coedge.edge[c]!) ?? [0, 0];
        k[d.coedge.orientation[c] ? 1 : 0]++;
        w.set(d.coedge.edge[c]!, k);
      }
    }
  }
  return [...w].filter(([, [a, b]]) => a !== 1 || b !== 1).map(([e]) => d.edge.id[e]!);
}

test('the fixture: a closed shell, the fin\'s faces back to back', () => {
  for (const x of [{ th: 0.001 }, { th: 0.001, hole: true }, { th: 0.001, hole: true, flipped: true },
    { th: 0.001, bulge: 0.05 }, { th: 0.001, straight: true }]) {
    const d = finned(x);
    assert.deepEqual(unpaired(d), [], JSON.stringify(x));
    assert.deepEqual(errors(d), [], JSON.stringify(x));
  }
});

test('finDrop: a fin within the tolerance dropped, the shell closed along its root', () => {
  for (const th of [0, 0.001, 0.009]) {
    const r = dropFins(module, finned({ th }));
    assert.ok(r, `th ${th}`);
    assert.equal(r.left.length, 0);
    assert.equal(r.fins.length, 1);
    const f = r.fins[0]!;
    assert.deepEqual(f.faces, [51, 52]);
    assert.deepEqual(f.root.map((p) => [...p]).sort((a, b) => a[0]! - b[0]!), [[64, 66], [65, 67]]);
    assert.deepEqual(f.bands, []);
    assert.ok(Math.abs(f.width - th) < 1e-12 && Math.abs(f.moved - th) < 1e-12, `${f.width} ${f.moved}`);
    assert.equal(f.tolerance, 0.01);
    const m = r.model;
    assert.deepEqual([...m.face.id], [21, 22, 23, 24, 25, 26]);
    // The top's slot gone with the fin: its one loop left.
    assert.equal(m.face.loopCount[1], 1);
    assert.equal(rowCount(m, 'edge'), 12);
    assert.deepEqual([...m.vertex.id].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.deepEqual(unpaired(m), []);
    assert.deepEqual(errors(m), []);
    assert.deepEqual(Array.from(r.faceFrom), [0, 1, 2, 3, 4, 5]);
  }
});

test('finDrop: a fin across the top, the top\'s two faces meeting along its root, the root\'s tolerances grown', () => {
  for (const th of [0.001, 0.009]) {
    const d = finned({ th, wide: true });
    assert.deepEqual(unpaired(d), []);
    const r = dropFins(module, d);
    assert.equal(r?.fins.length, 1);
    const m = r!.model;
    assert.deepEqual([...m.face.id], [21, 22, 27, 23, 24, 25, 26]);
    assert.deepEqual(unpaired(m), []);
    assert.deepEqual(errors(m), []);
    // The kept root edges (#64, #65) now the two top faces', their tolerance grown to cover the merged ones by
    // healing's margin; M's (#35) to reach M'.
    const tolOf = (table: 'edge' | 'vertex', id: number) => m[table].tolerance[[...m[table].id].indexOf(id)]!;
    for (const e of [64, 65]) assert.ok(tolOf('edge', e) >= 1.1 * th - 1e-15, `edge ${e} ${tolOf('edge', e)}`);
    assert.ok(tolOf('vertex', 35) >= th - 1e-15, `vertex ${tolOf('vertex', 35)}`);
    assert.ok(!m.vertex.id.includes(36) && !m.edge.id.includes(66) && !m.edge.id.includes(67));
  }
});

test('finDrop: a hole through the fin, its wall removed as a band, whichever way the circles run', () => {
  for (const flipped of [false, true]) {
    const r = dropFins(module, finned({ th: 0.002, hole: true, flipped }));
    assert.ok(r);
    assert.equal(r.fins.length, 1);
    const f = r.fins[0]!;
    assert.deepEqual(f.root.map((p) => [...p]).sort((a, b) => a[0]! - b[0]!), [[64, 66], [65, 67], [71, 72]]);
    assert.deepEqual(f.bands, [53]);
    assert.deepEqual([...r.model.face.id], [21, 22, 23, 24, 25, 26]);
    assert.deepEqual(unpaired(r.model), []);
    assert.deepEqual(errors(r.model), []);
  }
});

test('finDrop: fins left, and why; faces not a fin untouched', () => {
  const left = (x: Fin) => {
    const r = dropFins(module, finned(x));
    assert.ok(r, JSON.stringify(x));
    assert.equal(r.fins.length, 0, JSON.stringify(x));
    assert.equal(rowCount(r.model, 'face'), 8 + (x.hole || x.plug ? 1 : 0), JSON.stringify(x));
    return r.left.map((l) => [l.faces, l.why]);
  };
  // M' past the tolerance from M; B's root one line where A's is two; an arc bowing past the tolerance; a face named.
  assert.deepEqual(left({ th: 0.001, mx: 0.52 }), [[[51, 52], { kind: 'rootUnpaired', edge: 66 }]]);
  assert.deepEqual(left({ th: 0.001, straight: true }), [[[51, 52], { kind: 'rootUnpaired', edge: 66 }]]);
  const arc = left({ th: 0.001, bulge: 0.05 });
  assert.equal(arc.length, 1);
  const w = arc[0]![1] as { kind: string; edges: number[]; apart: number };
  assert.equal(w.kind, 'rootApart');
  assert.deepEqual(w.edges, [64, 66]);
  assert.ok(w.apart > 0.01 && w.apart <= 0.05 + 1e-9, `${w.apart}`);
  assert.deepEqual(left({ th: 0.001, name: 52 }), [[[51, 52], { kind: 'named', face: 52 }]]);
  // M' moved 0.009 onto M, its spur 0.02 long (past a quarter of it); at 0.001, not past, and dropped.
  const far = left({ th: 0.009, spur: true });
  assert.equal(far.length, 1);
  const f = far[0]![1] as { kind: string; edge: number; length: number; moved: number };
  assert.deepEqual([f.kind, f.edge], ['edgeMovedFar', 68]);
  assert.ok(Math.abs(f.length - 0.02) < 1e-9 && Math.abs(f.moved - 0.009) < 1e-12, `${f.length} ${f.moved}`);
  assert.equal(dropFins(module, finned({ th: 0.001, spur: true }))?.fins.length, 1);
  // A's hole plugged, B without one: A's circle has no pair.
  assert.deepEqual(left({ th: 0.001, plug: true }), [[[51, 52], { kind: 'rootUnpaired', edge: 71 }]]);
  // The fin's faces a shell of their own: dropping them would empty it.
  assert.deepEqual(left({ th: 0.001, own: true }), [[[51, 52], { kind: 'shellEmptied' }]]);
  // Faces apart by more than the tolerance, or whose vertices lie on each other's surface but whose insides don't (B
  // bumped out past it), or a rim edge a third face uses: no fin, nothing said.
  assert.equal(dropFins(module, finned({ th: 0.03 })), undefined);
  assert.equal(dropFins(module, finned({ th: 0.001, bump: 0.05 })), undefined);
  assert.equal(dropFins(module, finned({ th: 0.001, cap: true })), undefined);
  assert.equal(dropFins(module, finned({ th: 0.001, sameWay: true })), undefined);
  // (Flat, the patch is a fin.)
  assert.equal(dropFins(module, finned({ th: 0.001, bump: 0 }))?.fins.length, 1);
});

test('finDrop in healPart: on by default, said by its code, its switch, healed again', async () => {
  const d = finned({ th: 0.001, hole: true });
  const h = await healPart(d, {}, module);
  assert.deepEqual([...h.model.face.id], [21, 22, 23, 24, 25, 26]);
  assert.deepEqual(errors(h.model), []);
  const said = h.diagnostics.filter((x) => hasCode(x, 'heal.finDropped'));
  assert.equal(said.length, 1);
  assert.equal(healFix(said[0]!), 'finDrop');
  assert.deepEqual(hasCode(said[0]!, 'heal.finDropped') && said[0]!.data.faces, [51, 52]);
  assert.deepEqual(hasCode(said[0]!, 'heal.finDropped') && said[0]!.data.bands, [53]);
  // (Rebuilt as healed: the curve rows the fins' faces alone used dropped, as rule 13 leaves them out.)
  assertRebuilt(h.model, 'finDrop');
  assert.ok(h.model.curve.kind.length < d.curve.kind.length);
  const off = await healPart(d, { fixes: { finDrop: false } }, module);
  assert.deepEqual([...off.model.face.id].sort((a, b) => a - b), [21, 22, 23, 24, 25, 26, 51, 52, 53]);
  assert.equal(off.diagnostics.filter((x) => hasCode(x, 'heal.finDropped') || hasCode(x, 'heal.finLeft')).length, 0);
  const again = await healPart(h.model, {}, module, undefined, h.analysis);
  assert.equal(again.changed, false);
  assert.deepEqual(new Uint8Array(again.model.buffer), new Uint8Array(h.model.buffer));
  // With the fix off: the healed model as it is, the fin still dropped (reload to start again).
  const back = await healedAgain(module, h, { fixes: { finDrop: false } });
  assert.deepEqual([...back.model.face.id], [21, 22, 23, 24, 25, 26]);
  const left = await healPart(finned({ th: 0.001, mx: 0.52 }), {}, module);
  const l = left.diagnostics.filter((x) => hasCode(x, 'heal.finLeft'));
  assert.equal(l.length, 1);
  assert.equal(healFix(l[0]!), 'finDrop');
});

/** k copies of a model as one, each its own shells and bodies (rows offset, ids as they were, no items). */
function repeated(d: BrepData, k: number): BrepData {
  const j = brepToJson(d), b = new BrepBuilder(j.uncertainty === undefined ? {} : { uncertainty: j.uncertainty });
  for (let i = 0; i < k; i++) {
    const [oc, os, ov, oe, of, osh] = [j.curves.length, j.surfaces.length, j.vertices.length, j.edges.length,
      j.faces.length, j.shells.length].map((n) => i * n) as [number, number, number, number, number, number];
    for (const c of j.curves) b.addCurve(c);
    for (const x of j.surfaces) b.addSurface(x);
    for (const v of j.vertices) b.addVertex(v);
    for (const e of j.edges) {
      const at = (v: number | undefined) => v === undefined || v < 0 ? v : v + ov;
      b.addEdge({ ...e, curve: e.curve! + oc, start: at(e.start), end: at(e.end) });
    }
    for (const f of j.faces) {
      b.addFace({ ...f, surface: f.surface + os, loops: f.loops.map((l) => {
        assert.equal(l.kind, 'edge');
        return { ...l, coedges: l.coedges!.map((c) => ({ ...c, edge: c.edge + oe })) };
      }) });
    }
    for (const x of j.shells) b.addShell({ ...x, faces: x.faces.map((f) => ({ ...f, face: f.face + of })) });
    for (const x of j.bodies) b.addBody({ ...x, members: x.members.map((m) => ({ ...m, ref: m.ref + osh })) });
  }
  return b.finish();
}

/**
 * A prism over a regular n-gon (radius 1, height 1), closed: its bottom one face of n edges with n neighbours, every
 * edge a candidate pair's, none a fin.
 */
function prism(n: number): BrepData {
  const b = new BrepBuilder({ uncertainty: 0.01 });
  const at = (k: number, z: number): V3 => [Math.cos(2 * Math.PI * k / n), Math.sin(2 * Math.PI * k / n), z];
  const bot = Array.from({ length: n }, (_, k) => b.addVertex({ point: at(k, 0), id: 1 + k }));
  const top = Array.from({ length: n }, (_, k) => b.addVertex({ point: at(k, 1), id: 1 + n + k }));
  // (One count for every table's ids, as a part's ids are: the vertices', then the edges', then the faces'.)
  let id = 1 + 2 * n;
  const line = (p: V3, q: V3, s: number, t: number) => {
    const dv: V3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], m = Math.hypot(dv[0], dv[1], dv[2]);
    return b.addEdge({ curve: b.addCurve({ kind: 'line', point: p, direction: dv.map((c) => c / m) as V3,
      magnitude: m }), start: s, end: t, sameSense: true, range: [0, 1], id: id++ });
  };
  const ring0 = bot.map((v, k) => line(at(k, 0), at(k + 1, 0), v, bot[(k + 1) % n]!));
  const ring1 = top.map((v, k) => line(at(k, 1), at(k + 1, 1), v, top[(k + 1) % n]!));
  const up = bot.map((v, k) => line(at(k, 0), at(k, 1), v, top[k]!));
  const fw = (edge: number) => ({ edge, orientation: 'forward' as const });
  const rv = (edge: number) => ({ edge, orientation: 'reversed' as const });
  const plane = (origin: V3, axis: V3, xDir: V3) => b.addSurface({ kind: 'plane', position: { origin, axis, xDir } });
  const loop = (coedges: { edge: number; orientation: 'forward' | 'reversed' }[]) =>
    [{ kind: 'edge' as const, bound: 'outer' as const, sense: true, coedges }];
  const faces = [
    b.addFace({ surface: plane([0, 0, 0], [0, 0, -1], [1, 0, 0]), sameSense: true, id: id++,
      loops: loop([...ring0].reverse().map(rv)) }),
    b.addFace({ surface: plane([0, 0, 1], [0, 0, 1], [1, 0, 0]), sameSense: true, id: id++,
      loops: loop(ring1.map(fw)) }),
    ...ring0.map((e, k) => {
      const p = at(k, 0), q = at(k + 1, 0), m = 2 * Math.PI * (k + 0.5) / n, cx = q[0] - p[0], cy = q[1] - p[1];
      return b.addFace({ surface: plane(p, [Math.cos(m), Math.sin(m), 0], [cx / Math.hypot(cx, cy),
        cy / Math.hypot(cx, cy), 0]), sameSense: true, id: id++,
      loops: loop([fw(e), fw(up[(k + 1) % n]!), rv(ring1[k]!), rv(up[k]!)]) });
    })];
  const shell = b.addShell({ kind: 'closed', faces: faces.map((face) => ({ face, sense: true })) });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }] }) });
  return b.finish();
}

const work = (d: BrepData) => {
  for (const k of Object.keys(finWork) as (keyof typeof finWork)[]) finWork[k] = 0;
  topoWork.loopVisits = 0;
  const r = dropFins(module, d);
  // (Topo's own loop walks counted with the edits'.)
  return { ...finWork, loopVisits: finWork.loopVisits + topoWork.loopVisits, fins: r?.fins.length ?? 0 };
};

test('finDrop\'s work grows with the model, not with a face\'s neighbours times its size: one face of n edges and n '
  + 'neighbours, n doubled', () => {
  const [w1, w2] = [prism(64), prism(128)].map((d) => {
    assert.deepEqual(errors(d), []);
    assert.deepEqual(unpaired(d), []);
    return work(d);
  });
  assert.equal(w1!.fins + w2!.fins, 0);
  // (Each face sampled at most once; at most three points projected for a pair (a vertex each way, then a sample)
  // where none passes; 3n pairs: the bottom's, the top's, the sides'.)
  assert.ok(w2!.sampled <= 128 + 2 && w2!.projected <= 3 * 3 * 128, JSON.stringify(w2));
  for (const k of ['setVisits', 'projected', 'sampled', 'loopVisits'] as const) {
    assert.ok(w2![k] <= 2.2 * w1![k] + 4, `${k}: ${w1![k]} at 64, ${w2![k]} at 128`);
  }
});

test('finDrop samples no face where a vertex of one face, not the other\'s, lies off the other\'s surface: an '
  + 'octagonal prism', () => {
  // (Each pair's unshared vertices are well beyond the tolerance from the other face's plane, so the cheap vertex
  // tests reject every pair before any face is sampled.)
  const w = work(prism(8));
  assert.deepEqual([w.fins, w.sampled], [0, 0], JSON.stringify(w));
  assert.ok(w.projected <= 2 * 3 * 8, JSON.stringify(w));
});

test('offBox: a point farther than the tolerance from the box along any axis, either side; within it, not', () => {
  const box = [0, 1, 10, 12, -5, -4], tol = 0.1, mid = [0.5, 11, -4.5];
  assert.equal(offBox(box, mid, 0, tol), false);
  for (let j = 0; j < 3; j++) {
    for (const [side, sign] of [[0, -1], [1, 1]] as const) {
      const edge = box[2 * j + side]!;
      const at = (d: number) => mid.map((x, i) => (i === j ? edge + sign * d : x));
      assert.equal(offBox(box, at(0.05), 0, tol), false, `axis ${j} side ${side} within`);
      assert.equal(offBox(box, at(0.15), 0, tol), true, `axis ${j} side ${side} beyond`);
    }
  }
  // (The point read from `at` in a longer array.)
  assert.equal(offBox(box, [9, 9, 9, ...mid], 3, tol), false);
  assert.equal(offBox(box, [...mid, 9, 9, 9], 3, tol), true);
});

test('finDrop rejects a vertex off a surface\'s box without projecting it; one within the tolerance of the box is '
  + 'projected (and found on the surface)', () => {
  // B a B-spline (its box x 0.25..0.75, y 0.505..0.507, z 1..1.5): the cube's faces' vertices lie far off it, so
  // their pairs with B are rejected by the box; A's root vertex M, 0.005 short of the box (within the tolerance),
  // is projected, and the fin dropped.
  const w = work(finned({ th: 0.005, bump: 0.002 }));
  assert.equal(w.fins, 1);
  assert.ok(w.boxed >= 1, JSON.stringify(w));
  // The same with B a plane (its box unbounded): nothing rejected by a box, every vertex projected.
  const plane = work(finned({ th: 0.005 }));
  assert.deepEqual([plane.fins, plane.boxed], [1, 0]);
  assert.equal(w.projected + w.boxed, plane.projected);
});

test('finDrop\'s edits visit the loops a fin touches: k fins in one model, k doubled', () => {
  const one = finned({ th: 0.005 });
  const [w1, w2] = [8, 16].map((k) => work(repeated(one, k)));
  assert.deepEqual([w1!.fins, w2!.fins], [8, 16]);
  assert.ok(w2!.loopVisits <= 2.2 * w1!.loopVisits, `loops visited: ${w1!.loopVisits} for 8, ${w2!.loopVisits} for 16`);
  assert.ok(w2!.setVisits <= 2.2 * w1!.setVisits, `edge sets: ${w1!.setVisits} for 8, ${w2!.setVisits} for 16`);
});
