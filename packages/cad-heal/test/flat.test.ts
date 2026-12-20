import assert from 'node:assert/strict';
import test from 'node:test';
import { analysisFor, type BrepData, BrepBuilder, FACING, rowCount } from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { init as initOracle } from '@ncotb/cad-oracle';
import { hasCode, healFix, shellsOriented } from '@ncotb/cad-scene';
import { healPart } from '../src/index.ts';
import { dropFlatPieces, shellPieces } from '../src/fix/flat.ts';
import { turnShells } from '../src/fix/shells.ts';
import { box } from '../../cad-brep/test/models.ts';
import { assertRebuilt } from './models.ts';
import { fixErrors, healedAgain } from './util.ts';
import { type Piece, shellOf } from './fixtures.ts';

const module = await init(), om = await initOracle();
const errors = (d: BrepData) => fixErrors(d).map((x) => x.code);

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
  // The round trip through JSON (the builder's canonical form) gives the healed model's bytes: the curves only the
  // dropped faces used dropped with them.
  assertRebuilt(h.model, 'flat');
  assert.ok(h.model.curve.kind.length < d.curve.kind.length);
  const off = await healPart(d, { fixes: { flatPieceDrop: false } }, module);
  assert.deepEqual([...off.model.face.id].sort((a, b) => a - b), [21, 22, 23, 24, 25, 26, 51, 52]);
  assert.equal(off.diagnostics.filter((x) => hasCode(x, 'heal.flatPieceDropped')).length, 0);
  // Healed again (the model and its analysis): the same model; with the fix off, the healed model as it is.
  const again = await healPart(h.model, {}, module, undefined, h.analysis);
  assert.equal(again.changed, false);
  assert.deepEqual(new Uint8Array(again.model.buffer), new Uint8Array(h.model.buffer));
  const back = await healedAgain(module, h, { fixes: { flatPieceDrop: false } });
  assert.deepEqual([...back.model.face.id], [21, 22, 23, 24, 25, 26]);
});

test('a turns the shell, b drops faces of it and doesn\'t orient: the facing carried, the volume not (NaN)',
  async () => {
  // The box with a flat lens in its shell, turned inside out; a without flatPieceDrop (orientShells turns it, its
  // volume known), b without orientShells (flatPieceDrop drops the lens's faces from the shell).
  const d = turnShells(shellOf([{ lens: 0 }]), [0]).model;
  const a = await healPart(d, { fixes: { flatPieceDrop: false } }, module);
  const aa = await analysisFor(a.model, a.analysis!);
  assert.deepEqual([aa.shell.turned[0], a.model.face.id.length], [1, 8], 'a turned it, the lens kept');
  assert.ok(Math.abs(aa.shell.volume[0]! + 1) < 1e-6, 'its volume as given');
  const ab = await healedAgain(module, a, { fixes: { orientShells: false } });
  assert.deepEqual([...ab.model.face.id], [21, 22, 23, 24, 25, 26], 'b dropped the lens');
  const x = await analysisFor(ab.model, ab.analysis!);
  assert.ok(shellsOriented(ab.analysis));
  assert.deepEqual([x.shell.facing[0], x.shell.facingFrom[0], x.shell.turned[0]],
    [FACING.out, aa.shell.facingFrom[0], 0]);
  assert.ok(Number.isNaN(x.shell.volume[0]!) && Number.isNaN(x.shell.volume[1]!), 'a face changed: no volume');
  // (The control: b without dropping a face, the volume a's, the other way now.)
  const kept = await healedAgain(module, a, { fixes: { orientShells: false, flatPieceDrop: false } });
  const k = await analysisFor(kept.model, kept.analysis!);
  assert.ok(Math.abs(k.shell.volume[0]! - 1) < 1e-6, `${k.shell.volume[0]}`);
});
