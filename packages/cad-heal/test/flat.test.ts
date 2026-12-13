import assert from 'node:assert/strict';
import test from 'node:test';
import { type BrepData, BrepBuilder, rowCount, validateBrep, writeBrep }
  from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { init as initOracle } from '@ncotb/cad-oracle';
import { hasCode, healFix } from '@ncotb/cad-scene';
import { healPart } from '../src/index.ts';
import { dropFlatPieces, shellPieces } from '../src/fix/flat.ts';
import { box } from '../../cad-brep/test/models.ts';
import { assertRebuiltBut } from './models.ts';

const module = await init(), om = await initOracle();
const errors = (d: BrepData) => validateBrep(d).filter((x) => x.severity === 'error').map((x) => x.code);

/**
 * A lens: two faces at z = 0.5 sharing their edges, from x = `at`: the first a plane facing up, the second `lens`
 * above facing down (a slit's walls once their edges are merged), a unit square, or with `l` an L (the square less its
 * corner from (0.4, 0.4)). With `bump`, the second a degree-1 B-spline surface facing up, its face's sense false, its
 * middle pole raised by `bump` (a pyramid 0.16 wide at its foot, between the points a 6 x 6 grid takes; 0: flat).
 * With `open`, the second face's first edge its own, of the same line (the lens not closed); with `same`, the second
 * face's loop runs the edges the first's way (each edge used twice one way). Faces' ids from `id`, edges' from id - 10.
 */
interface Lens { lens: number; at?: number; id?: number; l?: boolean; bump?: number; open?: boolean; same?: boolean }
type Piece = Lens | { box: [number, number, number]; at?: number };

function lens(b: BrepBuilder, x: Lens): number {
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
function shellOf(pieces: Piece[], cube = true): BrepData {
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
function inOneShell(d: BrepData): BrepData {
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

const dropped = (d: BrepData) => dropFlatPieces(module, om, d)?.pieces.map((p) => p.faces);

test('shellPieces: a shell\'s faces grouped by the edges they share', () => {
  const d = shellOf([{ lens: 0.001 }]);
  const ids = shellPieces(d).map((s) => s.map((p) => p.map((f) => d.face.id[f]!)));
  assert.deepEqual(ids, [[[21, 22, 23, 24, 25, 26], [51, 52]]]);
  assert.ok(errors(d).includes('brep.shellPieces'));
});

test('flatPieceDrop: a detached lens within the tolerance dropped, the shell whole, every row mapped', () => {
  for (const gap of [0, 0.001, 0.009]) {
    const d = shellOf([{ lens: gap }]);
    const r = dropFlatPieces(module, om, d);
    assert.ok(r, `dropped (gap ${gap})`);
    assert.deepEqual(r.pieces.map((p) => p.faces), [[51, 52]]);
    const p = r.pieces[0]!;
    assert.ok(Math.abs(p.area - 2) < 1e-9, `area ${p.area}`);
    // (At most the slab between the squares, the gap times the square: the faces don't close it where the edges
    // bridge the gap, so the flux's volume is a part of that.)
    assert.ok(Math.abs(p.volume) <= gap + 1e-12 && (gap > 0 || p.volume === 0), `volume ${p.volume}`);
    assert.equal(p.tolerance, 0.01);
    const m = r.model;
    assert.deepEqual(errors(m), []);
    assert.deepEqual([...m.face.id], [21, 22, 23, 24, 25, 26]);
    assert.equal(rowCount(m, 'edge'), 12);
    assert.equal(rowCount(m, 'vertex'), 8);
    assert.deepEqual(Array.from(r.faceFrom), [0, 1, 2, 3, 4, 5]);
    assert.deepEqual(Array.from(r.edgeFrom), Array.from({ length: 12 }, (_, k) => k));
  }
  // An L (a face's grid points outside it not taken), and a free-form face whose sense is false, flat: dropped too.
  assert.deepEqual(dropped(shellOf([{ lens: 0.005, l: true }])), [[51, 52]]);
  assert.deepEqual(dropped(shellOf([{ lens: 0.001, bump: 0 }])), [[51, 52]]);
});

test('flatPieceDrop: a piece with volume kept, or one not closed', () => {
  // Boxes; lenses wider than the tolerance; a pyramid the points miss, its volume past the tolerance (the volume
  // decides; a thinner spike's volume, about a sixth of its width times its area, wouldn't be); a lens open along
  // one edge; one whose second face runs the edges the first's way.
  const pieces: Piece[] = [{ box: [1, 1, 1] }, { box: [1, 1, 0.02] }, { lens: 0.03 }, { lens: 0.5 },
    { lens: 0.001, bump: 3 }, { lens: 0, open: true }, { lens: 0, same: true }];
  for (const p of pieces) assert.equal(dropped(shellOf([p])), undefined, JSON.stringify(p));
});

test('flatPieceDrop: a shell in one piece left; of several flat pieces, the largest kept, the first of equals', () => {
  const b = new BrepBuilder({ uncertainty: 0.01 });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: box(b, [1, 1, 1]), sense: true }] }) });
  assert.equal(dropFlatPieces(module, om, b.finish()), undefined);
  assert.equal(dropped(shellOf([{ lens: 0 }], false)), undefined, 'a lens that is its shell\'s only piece');
  assert.deepEqual(dropped(shellOf([{ lens: 0 }, { lens: 0, at: 4, id: 61 }], false)), [[61, 62]]);
  assert.deepEqual(dropped(shellOf([{ lens: 0 }, { lens: 0.002, at: 4, id: 61 }])), [[51, 52], [61, 62]]);
});

test('flatPieceDrop in healPart: on by default, said by its code with the faces, its switch, healed again',
  async () => {
  const d = shellOf([{ lens: 0.001 }]);
  const h = await healPart(d, {}, module);
  assert.deepEqual([...h.model.face.id], [21, 22, 23, 24, 25, 26]);
  assert.deepEqual(errors(h.model), []);
  const said = h.diagnostics.filter((x) => hasCode(x, 'heal.flatPieceDropped'));
  assert.equal(said.length, 1);
  assert.equal(healFix(said[0]!), 'flatPieceDrop');
  assert.deepEqual(hasCode(said[0]!, 'heal.flatPieceDropped') && said[0]!.data.faces, [51, 52]);
  // The round trip through JSON (the builder's canonical form) gives the healed rows back but the source's curves
  // that only the dropped faces used, which the healed model keeps for its analysis.
  assert.ok(assertRebuiltBut(h.model, h.analysis!.healing.sourceCurves[0]!, 'flat').length > 0);
  const off = await healPart(d, { fixes: { flatPieceDrop: false } }, module);
  assert.deepEqual([...off.model.face.id].sort((a, b) => a - b), [21, 22, 23, 24, 25, 26, 51, 52]);
  assert.equal(off.diagnostics.filter((x) => hasCode(x, 'heal.flatPieceDropped')).length, 0);
  // Healed again (the model and its analysis): the same model; with the fix off, the lens back from the source the
  // analysis keeps.
  const again = await healPart(h.model, {}, module, undefined, h.analysis);
  assert.equal(again.changed, false);
  assert.deepEqual(new Uint8Array(again.model.buffer), new Uint8Array(h.model.buffer));
  const back = await healPart(h.model, { fixes: { flatPieceDrop: false } }, module, undefined, h.analysis);
  assert.deepEqual([...back.model.face.id].sort((a, b) => a - b), [21, 22, 23, 24, 25, 26, 51, 52]);
});
