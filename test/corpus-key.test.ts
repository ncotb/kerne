// corpus_checks/corpus.ts's tally keys: diagnostics grouped by severity, code and the kind of problem their data
// says, never by their words; thrown errors by class and code.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diagnosticKey, errorKey } from '../corpus_checks/corpus.ts';

test('diagnosticKey: the code and its kind fields; ids, counts, names and words left out', () => {
  const d = (severity: string, code: string | undefined, data?: unknown) => diagnosticKey({ severity, code, data });
  // Ids and counts vary within a kind.
  assert.equal(d('warning', 'import.danglingRefs', { ids: [1, 2] }), 'warning import.danglingRefs');
  assert.equal(d('warning', 'import.danglingRefs', { ids: [7] }), d('warning', 'import.danglingRefs', { ids: [1] }));
  // Severity apart.
  assert.notEqual(d('error', 'import.brep', {}), d('warning', 'import.brep', {}));
  // A nested problem's kind, its counts and ids left out.
  assert.equal(d('warning', 'import.brep', { problem: { kind: 'missing', what: 'curve' }, count: 3, ids: [1, 2, 3] }),
    'warning import.brep problem.kind=missing problem.what=curve');
  // A problem named by a string is a kind too (what the writer left out), its part and ids not.
  assert.equal(d('info', 'export.stepWrite', { problem: 'edgeRanges', count: 3, ids: [1, 2, 3], part: 0,
    partName: 'P' }), 'info export.stepWrite problem=edgeRanges');
  assert.notEqual(d('info', 'export.stepWrite', { problem: 'edgeRanges', count: 1, ids: [1] }),
    d('info', 'export.stepWrite', { problem: 'vertexTolerances', count: 1, ids: [1] }));
  // A list of types (strings) is a kind; a boolean too.
  assert.equal(d('info', 'import.tessellationUnread', { type: 'X', curved: true }),
    'info import.tessellationUnread type=X curved=true');
  assert.equal(d('warning', 'step.unbound', { types: ['A', 'B'], unknown: ['B'] }),
    'warning step.unbound types=A,B unknown=B');
  // Every boolean is a kind; a unit's declared kind too (area and volume apart), its name not.
  assert.equal(d('warning', 'step.unit', { kind: 'convertsFrom', declared: 'area', name: 'INCH', from: 'INCH',
    read: true }),
    'warning step.unit kind=convertsFrom declared=area read=true');
  // Words and names left out.
  assert.equal(d('error', 'import.notGltf', { error: 'bad bytes' }), 'error import.notGltf');
  assert.equal(d('warning', 'import.materialsMerged', { part: 'p' }), 'warning import.materialsMerged');
  // A carried diagnostic: its own code and kind (`from`, or `code` with `data`), its words left out.
  assert.equal(d('warning', 'import.brep', { text: 'words', from: { code: 'brep.faceSegmentsApart',
    data: { id: 3 } } }),
    'warning import.brep from brep.faceSegmentsApart');
  assert.equal(d('warning', 'import.step', { text: 'w', code: 'step.noLengthUnit', data: { what: 'context' } }),
    'warning import.step step.noLengthUnit what=context');
  // A code's own key fields: an attribute's entity and name, an attribute count's numbers.
  assert.equal(d('info', 'step.attribute', { owner: 'NAMED_UNIT', name: 'dimensions',
    problem: { kind: 'unsetMandatory' } }),
    'info step.attribute owner=NAMED_UNIT name=dimensions problem.kind=unsetMandatory');
  assert.equal(d('warning', 'step.attributeCount', { type: 'T', count: 5, expected: 6 }),
    'warning step.attributeCount type=T count=5 expected=6');
  // A code's key fields at its data's top only; a number in a kind field (a growth `by`) not a kind.
  assert.equal(d('info', 'step.attribute', { owner: 'O', name: 'n', problem: { kind: 'k', name: 'inner' } }),
    'info step.attribute owner=O name=n problem.kind=k');
  assert.equal(d('info', 'heal.tolerancesGrown', { by: 0.5, kind: 'edge' }), 'info heal.tolerancesGrown kind=edge');
  // `name` is a key field only where the code says so.
  assert.equal(d('warning', 'import.shearDropped', { node: 1, name: 'g' }), 'warning import.shearDropped');
  // A thrown error carried in a diagnostic: its pool error code a kind, its words and time limit not.
  assert.equal(d('error', 'tessellation.failed', { error: 'timed out after 120000 ms', errorCode: 'cpuTimeout',
    timeoutMs: 120000 }), 'error tessellation.failed errorCode=cpuTimeout');
  assert.notEqual(d('error', 'tessellation.failed', { error: 'w', errorCode: 'trap' }),
    d('error', 'tessellation.failed', { error: 'w', errorCode: 'cpuTimeout' }));
  assert.equal(d('error', 'fallback.failedToo', { fallback: 'smlib', error: 'w', errorCode: 'trap' }),
    'error fallback.failedToo errorCode=trap');
  // A failed part's backend and kind: the kind a key, the backend and reason not (one tally is one backend's).
  assert.equal(d('error', 'mesh.partFailed', { backend: 'smlib', kind: 'outOfMemory', reason: 'out of memory' }),
    'error mesh.partFailed kind=outOfMemory');
  // No code: grouped apart, never by words.
  assert.equal(d('warning', undefined), 'warning (no code)');
});

test('errorKey: a thrown error\'s class and code', () => {
  class Coded extends Error {
    code = 'timeout';
    constructor() {
      super('words');
      this.name = 'PoolError';
    }
  }
  assert.equal(errorKey(new Coded()), 'PoolError timeout');
  assert.equal(errorKey(new RangeError('x')), 'RangeError');
  assert.equal(errorKey('a string'), 'thrown string');
});
