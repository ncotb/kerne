// measureHere and measureScene: parts' face measures without meshing, named by their model and analysis.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { cube, reversedUses } from '../../cad-brep/test/models.ts';
import { type BrepAnalysis, type BrepData, BrepBuilder } from '@ncotb/cad-brep';
import { hasCode, measureHere, measureJob, measureScene, ORACLE_MEASURED, type Part, type Scene,
  sourceBrepHash } from '../src/index.ts';
import './host-modules.ts';

const sha = (...parts: Uint8Array[]) => {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest();
};
const bytes = (d: BrepData) => new Uint8Array(d.buffer);

test('sourceBrepHash: the digest of the model\'s digest, then the analysis\'s where given', async () => {
  const m = bytes(cube().finish()), a = Uint8Array.of(1, 2, 3);
  assert.equal(await sourceBrepHash(m), sha(sha(m)).toString('hex'));
  assert.equal(await sourceBrepHash(m, a), sha(sha(m), sha(a)).toString('hex'));
  // (An empty analysis is none.)
  assert.equal(await sourceBrepHash(m, new Uint8Array(0)), sha(sha(m)).toString('hex'));
});

test('measureHere: every face of a unit cube, its area and perimeter, by the oracle; a face two shells use counted',
  async () => {
    const d = cube().finish();
    const m = await measureHere(d, { model: bytes(d) });
    assert.equal(m.by, ORACLE_MEASURED);
    assert.equal(m.sourceBrepHash, sha(sha(bytes(d))).toString('hex'));
    assert.deepEqual([...m.faces.keys()].sort((x, y) => x - y), [21, 22, 23, 24, 25, 26]);
    for (const f of m.faces.values()) {
      assert.ok(Math.abs(f.area - 1) < 1e-12 && Math.abs(f.perimeter - 4) < 1e-12 && f.valid && f.uses === undefined);
      // (The oracle's error, shown beside the area: a small positive bound on a plane's.)
      assert.ok(f.oracle && f.oracle.area === f.area && f.oracle.error > 0 && f.oracle.error < 1e-3);
    }
    assert.deepEqual(await measureJob({ model: bytes(d) }), m);
    // Two cubes, faces each used once: none counted twice.
    const two = reversedUses().finish();
    const t = await measureHere(two, { model: bytes(two) });
    assert.equal(t.faces.size, 12);
    assert.ok([...t.faces.values()].every((f) => f.uses === undefined));
    // A unit square (face 10) two sheets use, as AP209's solids share faces: counted twice.
    const sq = sharedSquare();
    assert.deepEqual((await measureHere(sq, { model: bytes(sq) })).faces.get(10)?.uses, 2);
  });

/** A unit square, face 10, used the same way round by two sheets. */
function sharedSquare(): BrepData {
  const b = new BrepBuilder();
  const corners = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];
  const vs = corners.map((point) => b.addVertex({ point }));
  const coedges = corners.map((p, k) => {
    const q = corners[(k + 1) % 4]!, direction = q.map((x, j) => x - p[j]!);
    const line = b.addCurve({ kind: 'line', point: p, direction, magnitude: 1 });
    return { edge: b.addEdge({ curve: line, start: vs[k]!, end: vs[(k + 1) % 4]!, sameSense: true }),
      orientation: 'forward' as const };
  });
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const face = b.addFace({ surface: plane, sameSense: true, id: 10,
    loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges }] });
  for (let k = 0; k < 2; k++) {
    const shell = b.addShell({ kind: 'open', faces: [{ face, sense: true }] });
    b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
  }
  return b.finish();
}

/** A scene of `n` parts: a cube with a B-rep at each even index, a part without one at each odd. */
function scene(n: number): Scene {
  const part = (i: number): Part => ({ name: `p${i}`, sources: [{ format: 'step', id: 100 + i }], properties: {},
    origin: [0, 0, 0], lods: [], ...(i % 2 === 0 ? { brep: { model: cube().finish() } } : {}) });
  return { unit: 'millimetre', components: [], roots: [], materials: [], layers: [], overrides: [], properties: {},
    diagnostics: [], parts: Array.from({ length: n }, (_, i) => part(i)) };
}

test('measureScene: the named B-rep parts measured, one measured already left, a failure a warning with the '
  + 'error\'s code and the part\'s measures kept', async () => {
  const s = scene(5);
  assert.equal(await measureScene(s, { parts: [0, 1, 2] }), 2);
  assert.ok(s.parts[0]!.measures && s.parts[2]!.measures);
  assert.equal(s.parts[1]!.measures, undefined);
  assert.equal(s.parts[4]!.measures, undefined);
  // Measured already, of its current model: left as it is, unless again.
  const first = s.parts[0]!.measures;
  assert.equal(await measureScene(s, { parts: [0, 4], concurrency: 2 }), 1);
  assert.equal(s.parts[0]!.measures, first);
  assert.equal(await measureScene(s, { parts: [0], again: true }), 1);
  assert.notEqual(s.parts[0]!.measures, first);
  // Measures of another model (healed since): measured again.
  s.parts[2]!.measures = { ...s.parts[2]!.measures!, sourceBrepHash: '00' };
  // Measures naming no model: measured again too, its analysis's bytes sent with its model's.
  s.parts[4]!.measures = { by: 'x', faces: new Map() };
  s.parts[4]!.brep!.analysis = { buffer: Uint8Array.of(7, 8).buffer } as BrepAnalysis;
  const asked: (number[] | undefined)[] = [];
  assert.equal(await measureScene(s, { measurer: async (req) => {
    asked.push(req.analysis && [...req.analysis]);
    return measureJob({ model: req.model });
  } }), 2);
  assert.deepEqual(asked, [undefined, [7, 8]]);
  assert.equal(s.parts[4]!.measures.by, ORACLE_MEASURED);
  // A failure: the warning names the part and the error's code; what the part had kept.
  const kept = s.parts[2]!.measures;
  assert.equal(await measureScene(s, { parts: [2], again: true, measurer: () =>
    Promise.reject(Object.assign(new Error('late'), { code: 'timeout' })) }), 0);
  assert.equal(s.parts[2]!.measures, kept);
  const w = s.diagnostics.filter((d) => hasCode(d, 'pool.measureFailed'));
  assert.equal(w.length, 1);
  assert.ok(hasCode(w[0]!, 'pool.measureFailed'));
  assert.deepEqual(w[0]!.data, { error: 'late', code: 'timeout' });
  assert.deepEqual(w[0]!.source, { format: 'step', id: 102 });
  assert.equal(w[0]!.severity, 'warning');
});
