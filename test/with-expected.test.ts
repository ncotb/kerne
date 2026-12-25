import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TARGETS, type TessellationRequest, type TriageCounts, type TriageRequest }
  from '../packages/cad-scene/src/index.ts';
import { withExpected } from '../corpus_checks/corpus.ts';

// corpus.ts's withExpected: SMLib's request given tess-kerne's expected counts, or left as it was.

const req: TessellationRequest = { target: TARGETS.rendering, format: 'cad-brep', data: new Uint8Array([1, 2, 3]),
  origin: [4, 5, 6], linearDeflection: 0.1, angularDeflection: 0.5, edges: true, measures: true };

test('withExpected: the counter\'s counts as expectedTriangles (partSize unknown), asked with the mesh\'s parameters '
  + 'only; a count that fails leaves the request as it was', async () => {
  const asked: TriageRequest[] = [];
  const counts: TriageCounts = { entityId: Float64Array.of(7, 9), count: Float64Array.of(120, 0) };
  const got = await withExpected({ countExpected: async (r) => { asked.push(r); return counts; } }, req);
  assert.deepEqual(asked, [{ data: req.data, linearDeflection: 0.1, angularDeflection: 0.5 }]);
  const { expectedTriangles, ...rest } = got;
  assert.deepEqual(rest, req);
  assert.deepEqual(expectedTriangles, { entityId: Float64Array.of(7, 9), expected: Float64Array.of(120, 0),
    partSize: NaN });
  assert.equal(req.expectedTriangles, undefined);
  const failed = await withExpected({ countExpected: async () => { throw new Error('no count'); } }, req);
  assert.equal(failed, req);
});
