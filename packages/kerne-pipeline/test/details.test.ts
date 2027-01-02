// The details below an import's parts matched when it's made again (details.ts): which parts get a job and what
// each job is given, a part lost, a job that fails; the evidence a save writes, and the details found from it. The
// jobs themselves are cad-scene's (its detail-match.test.ts, detail-anchors.test.ts); here a pool stands in for them.
// The fragments are cad-scene's placedScene (parts a 4 and b 5, as optree-run.test.ts says).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DetailMatchInput, DetailMatchOutput, Mesh, Scene } from '@ncotb/cad-scene';
import { cube } from '../../cad-brep/test/models.ts';
import { placedScene } from '../../cad-scene/test/unplaced.ts';
import { anchoredDetails, type DetailDeps, fragmentDetails, fragmentEvidence, type HeldDetail }
  from '../src/details.ts';
import type { Fragment } from '../src/fragment.ts';

/** placedScene with part a a B-rep, under the keys given. */
function fragment(keys: [string, string], edit: (s: Scene) => void = () => {}): Fragment {
  const s = placedScene();
  s.parts[0] = { ...s.parts[0]!, brep: { model: cube().finish() } };
  edit(s);
  return { scene: s, partKeys: keys, unhealed: [] };
}

/** A pool that answers each job as `answer` says, recording what it was asked. */
function pool(answer: (input: DetailMatchInput) => DetailMatchOutput) {
  const asked: { job: unknown; input: DetailMatchInput; opts: unknown }[] = [];
  return { asked, run: async <T>(job: unknown, input: unknown, opts: unknown) => {
    asked.push({ job, input: input as DetailMatchInput, opts });
    return answer(input as DetailMatchInput) as T;
  } };
}

const out = (o: Partial<DetailMatchOutput>): DetailMatchOutput => ({ moved: [], same: [], lost: [], byTier: [],
  overlapSkipped: 0, ended: false, work: 0, ...o });
const held = (part: string, number: number, ...details: string[]): HeldDetail[] =>
  details.map((detail) => ({ part, number, detail }));
const MESH = { faces: [] } as unknown as Mesh;

test('a job per part whose key changed, given its held details once; moved as triples, lost with candidates',
  async () => {
    const was = fragment(['ka', 'kb']), now = fragment(['ka2', 'kb']);
    const p = pool(() => out({ moved: [['faces/face#21', 'faces/face#31']], lost: [{ detail: 'faces/face#22',
      candidates: ['faces/face#32', 'faces/face#33'] }, { detail: 'edges/edge#9', candidates: [] }],
      overlapSkipped: 2 }));
    // Every key has a mesh kept: only the earlier side's may be sent.
    const deps: DetailDeps = { store: { get: () => undefined }, meshOf: () => MESH,
      pool: p, limits: { timeoutMs: 5, cpuTimeoutMs: 7 }, module: 'm' };
    const r = await fragmentDetails(was, now, [...held('a1.4', 4, 'faces/face#21', 'faces/face#22', 'faces/face#21',
      'edges/edge#9'), ...held('a1.5', 5, 'faces/face#1')], deps);
    // Part b's key is the same: no job, nothing reported.
    assert.equal(p.asked.length, 1);
    const a = p.asked[0]!;
    assert.deepEqual(a.job, { module: 'm', export: 'detailMatchJob' });
    assert.deepEqual(a.opts, { timeoutMs: 5, cpuTimeoutMs: 7 });
    assert.deepEqual(a.input.held, ['faces/face#21', 'faces/face#22', 'edges/edge#9']);
    // The earlier side's model and the keep's mesh; the now side's model, no mesh.
    assert.equal(a.input.was.model, was.scene.parts[0]!.brep!.model.buffer);
    assert.equal(a.input.was.mesh, MESH);
    assert.equal(a.input.now.model, now.scene.parts[0]!.brep!.model.buffer);
    assert.equal('mesh' in a.input.now, false);
    assert.deepEqual(r.moved, [['a1.4', 'faces/face#21', 'faces/face#31']]);
    assert.deepEqual(r.report, [{ part: 'a1.4', lost: ['faces/face#22', 'edges/edge#9'],
      candidateAt: Int32Array.of(0, 2, 2), candidates: ['faces/face#32', 'faces/face#33'], overlapSkipped: 2,
      ended: false }]);
  });

test('a mesh-only part: its file meshes and whether its ids are kept; the store\'s geometry first', async () => {
  const meshes = [{ faces: [{ source: 3, start: 0, count: 3 }] }] as unknown as Mesh[];
  const mark = (s: Scene) => {
    s.parts[1] = { ...s.parts[1]!, meshesFromFile: [], detailIdsKept: true };
  };
  const p = pool(() => out({ same: ['faces/face#3'] }));
  const r = await fragmentDetails(fragment(['ka', 'kb'], mark), fragment(['ka', 'kb2']), held('a1.5', 5,
    'faces/face#3'), { store: { get: (k) => (k === 'kb' ? { origin: [0, 0, 0], meshesFromFile: meshes } : undefined) },
  meshOf: () => undefined, pool: p, limits: { timeoutMs: 0, cpuTimeoutMs: 0 }, module: 'm' });
  assert.deepEqual(r, { moved: [], report: [] });
  assert.equal(p.asked[0]!.input.was.fileMeshes, meshes);
  assert.equal(p.asked[0]!.input.was.idsKept, true);
  assert.equal('idsKept' in p.asked[0]!.input.now, false);
});

test('a part gone, or a job failing: every held detail of it lost, no candidates; the failure\'s code said',
  async () => {
    const failing = { run: async () => { throw Object.assign(new Error('x'), { code: 'cpuTimeout' }); } };
    // (No part of either fragment is numbered 99.)
    const r = await fragmentDetails(fragment(['ka', 'kb']), fragment(['ka2', 'kb']), [...held('a1.4', 4,
      'faces/face#1'), ...held('a1.99', 99, 'faces/face#2', 'faces/face#3')], { store: { get: () => undefined },
      meshOf: () => undefined, pool: failing, limits: { timeoutMs: 0, cpuTimeoutMs: 0 }, module: 'm' });
    assert.deepEqual(r.moved, []);
    assert.deepEqual(r.report.map((x) => [x.part, x.lost, x.failed, x.candidates]), [
      ['a1.4', ['faces/face#1'], 'cpuTimeout', []], ['a1.99', ['faces/face#2', 'faces/face#3'], undefined, []]]);
  });

test('evidence at a save: a job per part the fragment has, its held details once, its model; a part gone none',
  async () => {
    const f = fragment(['ka', 'kb']);
    const asked: { job: unknown; input: unknown }[] = [];
    const answer = { evidence: [{ detail: 'faces/face#21', tol: 1 }], missing: ['faces/face#22'], work: 3 };
    const p = { run: async <T>(job: unknown, input: unknown) => (asked.push({ job, input }), answer as T) };
    const deps = { store: { get: () => undefined }, pool: p, limits: { timeoutMs: 5, cpuTimeoutMs: 7 }, module: 'm' };
    const r = await fragmentEvidence(f, [...held('a1.5', 5, 'faces/face#1'), ...held('a1.4', 4, 'faces/face#21',
      'faces/face#22', 'faces/face#21'), ...held('a1.7', 7, 'faces/face#1')], deps);
    assert.deepEqual([...r], [['a1.4', answer], ['a1.5', answer], ['a1.7', undefined]]);
    assert.deepEqual(asked.map((a) => a.job), [{ module: 'm', export: 'detailEvidenceJob' },
      { module: 'm', export: 'detailEvidenceJob' }]);
    const first = asked[0]!.input as { side: { model?: ArrayBuffer }; held: string[] };
    assert.deepEqual(first.held, ['faces/face#21', 'faces/face#22']);
    assert.equal(first.side.model, f.scene.parts[0]!.brep!.model.buffer);
    // A job that fails: its part's code.
    const failing = { run: async () => { throw Object.assign(new Error('x'), { code: 'timeout' }); } };
    const f2 = await fragmentEvidence(f, held('a1.4', 4, 'faces/face#21'), { ...deps, pool: failing });
    assert.deepEqual([...f2], [['a1.4', { failed: 'timeout' }]]);
  });

test('from anchors: a job per part with its evidence; unanchored reported; a part gone lost', async () => {
  const now = fragment(['ka2', 'kb']);
  const p = pool(() => out({ moved: [['faces/face#21', 'faces/face#31']], lost: [{ detail: 'faces/face#22',
    candidates: [] }], unanchored: 1 }));
  const evidence = new Map([['a1.4', [{ detail: 'faces/face#21', tol: 1 }]]]);
  const r = await anchoredDetails(now, [...held('a1.4', 4, 'faces/face#21', 'faces/face#22'),
    ...held('a1.5', 5, 'faces/face#1'), ...held('a1.7', 7, 'faces/face#2')], evidence,
    { store: { get: () => undefined }, pool: p, limits: { timeoutMs: 5, cpuTimeoutMs: 7 }, module: 'm' });
  assert.deepEqual(p.asked.map((a) => a.job), [{ module: 'm', export: 'anchoredMatchJob' },
    { module: 'm', export: 'anchoredMatchJob' }]);
  const a = p.asked[0]!.input as unknown as { now: { model?: ArrayBuffer }; evidence: unknown; held: string[] };
  assert.deepEqual(a.evidence, evidence.get('a1.4'));
  assert.deepEqual(a.held, ['faces/face#21', 'faces/face#22']);
  assert.equal(a.now.model, now.scene.parts[0]!.brep!.model.buffer);
  assert.deepEqual((p.asked[1]!.input as unknown as { evidence: unknown }).evidence, []);
  assert.deepEqual(r.moved, [['a1.4', 'faces/face#21', 'faces/face#31'], ['a1.5', 'faces/face#21', 'faces/face#31']]);
  const lost = { lost: ['faces/face#22'], candidateAt: new Int32Array(0), candidates: [], overlapSkipped: 0,
    ended: false, unanchored: 1 };
  assert.deepEqual(r.report, [{ part: 'a1.4', ...lost }, { part: 'a1.5', ...lost },
    { part: 'a1.7', lost: ['faces/face#2'], candidateAt: new Int32Array(0), candidates: [], overlapSkipped: 0,
      ended: false }]);
  // Nothing lost but the unanchored counted: still reported.
  const q = pool(() => out({ unanchored: 2 }));
  const r2 = await anchoredDetails(now, held('a1.4', 4, 'faces/face#21'), evidence,
    { store: { get: () => undefined }, pool: q, limits: { timeoutMs: 5, cpuTimeoutMs: 7 }, module: 'm' });
  assert.deepEqual(r2.report.map((x) => x.unanchored), [2]);
});
