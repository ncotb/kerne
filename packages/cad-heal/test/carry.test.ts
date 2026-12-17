// What an earlier healing established of the model and a later one leaves standing, carried forward in the later
// one's analysis (index.ts's carried): a loose face's side looseSide settled, and where orientShells doesn't run, the
// shells' facing and volume. The readers: cad-oracle's loose flag (by the turned bits) and cad-scene's shellsOriented.
import assert from 'node:assert/strict';
import test from 'node:test';
import { analysisFor, BrepBuilder, type BrepData, FACING, openAnalysis } from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { FLAGS, init as initOracle, Oracle, shellVolumes } from '@ncotb/cad-oracle';
import { shellsOriented } from '@ncotb/cad-scene';
import { box } from '../../cad-brep/test/models.ts';
import { healPart } from '../src/index.ts';
import { ballWithFlat } from './models.ts';
import { healedAgain } from './util.ts';

const module = await init(), oracle = await initOracle();

/**
 * The ball with its flat (models.ts: the sphere's loop the cap's way round, against what its neighbour says, so
 * looseSide reverses it) beside a 4 mm box given inside out (its solid's member used against its faces).
 */
function fixture(): BrepData {
  const b: BrepBuilder = ballWithFlat({ cap: true });
  const shell = box(b, [4, 4, 4], [20, 20, 20], 3000);
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: shell, sense: false }] }) });
  return b.finish();
}
const sphere = (d: BrepData) => [...d.face.id].indexOf(1);
const measured = (d: BrepData, analysis?: ArrayBuffer) => {
  using o = new Oracle(oracle, d.buffer, analysis ? { analysis } : {});
  const m = o.face(sphere(d));
  return { flags: m.flags, area: m.area.value };
};
// (edgeSew off throughout: it would sew the ball's sphere and flat into a solid, leaving no loose face.)
const A = { fixes: { edgeSew: false } }, B = { fixes: { edgeSew: false, orientShells: false, looseSide: false } };

test('a turns, b doesn\'t: the shell\'s facing and volume, and the loose face settled, carried into b\'s analysis',
  async () => {
  const m = fixture(), a = await healPart(m, A, module);
  const aa = await analysisFor(a.model, a.analysis!);
  assert.deepEqual([aa.shell.turned[0], aa.face.turned[sphere(a.model)]], [1, 4], 'a turned the shell and the face');
  assert.ok(shellsOriented(a.analysis));
  const ab = await healedAgain(module, a, B), x = await analysisFor(ab.model, ab.analysis!);
  // The shell: oriented by a, facing out now, a's volume (no face of it changed), b turning nothing.
  assert.ok(shellsOriented(ab.analysis), 'oriented, by a');
  assert.deepEqual([x.shell.facing[0], x.shell.facingFrom[0], x.shell.turned[0]],
    [FACING.out, aa.shell.facingFrom[0], 0]);
  assert.ok(aa.shell.facingFrom[0]! > 0);
  const v = shellVolumes(oracle, ab.model)[0]!.volume;
  assert.ok(Math.abs(x.shell.volume[0]! - 64) < 1e-9 && Math.abs(v - 64) < 1e-9, `${x.shell.volume[0]} ${v}`);
  // The loose face: settled (bit 8: it runs the settled way in b's input), so the oracle measures it as under a.
  assert.equal(x.face.turned[sphere(ab.model)], 8);
  assert.equal(x.face.flags[sphere(ab.model)]! & FLAGS.loose, 0, 'b\'s own measure takes it as settled');
  assert.deepEqual(measured(ab.model, ab.analysis!.buffer), measured(a.model, a.analysis!.buffer));
  assert.ok(!measured(ab.model, ab.analysis!.buffer).flags.includes('loose'));
  // (The control: without an analysis to carry from, b alone knows neither.)
  const plain = await healPart(a.model, B, module), p = await analysisFor(plain.model, plain.analysis!);
  assert.ok(!shellsOriented(plain.analysis));
  assert.equal(p.face.turned[sphere(plain.model)], 0);
  assert.ok(measured(plain.model, plain.analysis!.buffer).flags.includes('loose'));
});

test('b\'s own looseSide decides the face: its decision, not a\'s, in b\'s analysis', async () => {
  // a without looseSide (the face as given), its analysis said to have settled the face; b with looseSide reverses it.
  const m = fixture(), a = await healPart(m, { fixes: { edgeSew: false, looseSide: false } }, module);
  const said = openAnalysis(a.analysis!.buffer.slice(0));
  said.face.turned[sphere(a.model)] = 8;
  const ab = await healedAgain(module, { model: a.model, analysis: said }, A);
  const x = await analysisFor(ab.model, ab.analysis!);
  assert.equal(x.face.turned[sphere(ab.model)], 4, 'reversed by b, and only that');
  // b ran orientShells: its own shell rows, nothing turned.
  assert.deepEqual([x.shell.turned[0], x.shell.facing[0]], [0, FACING.out]);
});
