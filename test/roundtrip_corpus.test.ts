// roundtrip_corpus's 3MF expectation on hand-made scenes: dropRefs drops the part references a form doesn't hold and
// renumbers the overrides that name references by index with them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identity, type InstanceOverride, type PartRef, type Scene } from '../packages/cad-scene/src/index.ts';
import { dropRefs } from '../corpus_checks/roundtrip_corpus.ts';

const ref = (part: number): PartRef => ({ part, transform: identity() });
const ov = (path: number[], ref: number | undefined, material: number): InstanceOverride =>
  ({ path, ...(ref !== undefined ? { ref } : {}), material, sources: [] });

/**
 * Root 0 places component 0 (parts 0 to 3), which places component 1 (parts 4, 5) as its child 0 and component 2
 * (parts 8, 9) as its child 1; root parts 6, 7. Parts 1, 4, 6 and 8 are the ones dropped.
 */
function scene(overrides: InstanceOverride[]): Scene {
  return { unit: 'millimetre', parts: [], materials: [], layers: [], properties: {}, diagnostics: [],
    components: [{ name: 'a', sources: [], parts: [ref(0), ref(1), ref(2), ref(3)],
      children: [{ component: 1, transform: identity(), sources: [] }, { component: 2, transform: identity(),
        sources: [] }] },
    { name: 'b', sources: [], parts: [ref(4), ref(5)], children: [] },
    { name: 'c', sources: [], parts: [ref(8), ref(9)], children: [] }],
    roots: [{ component: 0, transform: identity(), sources: [] }], rootParts: [ref(6), ref(7)],
    overrides } as unknown as Scene;
}
const keep = (r: PartRef) => ![1, 4, 6, 8].includes(r.part);

test('dropRefs: the references kept in order; an override\'s ref renumbered in the component its path ends at (the '
  + 'root parts for an empty path), dropped with its reference; one without a ref kept as it is', () => {
  const s = scene([ov([0], 3, 1), ov([0], 1, 2), ov([0], 0, 3), ov([0, 0], 1, 4), ov([0, 0], 0, 5), ov([], 1, 6),
    ov([], 0, 7), ov([0], undefined, 8), ov([0, 0], undefined, 9), ov([0, 1], 1, 10), ov([0, 1], 0, 11)]);
  dropRefs(s, keep);
  assert.deepEqual(s.components.map((c) => c.parts.map((r) => r.part)), [[0, 2, 3], [5], [9]]);
  assert.deepEqual(s.rootParts!.map((r) => r.part), [7]);
  assert.deepEqual(s.overrides.map((o) => [o.path, o.ref, o.material]), [[[0], 2, 1], [[0], 0, 3], [[0, 0], 0, 4],
    [[], 0, 6], [[0], undefined, 8], [[0, 0], undefined, 9], [[0, 1], 0, 10]]);
});

test('dropRefs: an override whose path or ref names nothing is dropped; nothing dropped, nothing changes', () => {
  // (Root 1 and component 0's child 3 aren't there; a ref of 1 would name a kept root part.)
  const s = scene([ov([1], 1, 1), ov([0, 3], 1, 2), ov([1, 0], 1, 3), ov([0], 9, 4)]);
  dropRefs(s, keep);
  assert.deepEqual(s.overrides, []);
  const t = scene([ov([0], 3, 1), ov([], 1, 2)]);
  dropRefs(t, () => true);
  assert.deepEqual(t.overrides.map((o) => [o.path, o.ref]), [[[0], 3], [[], 1]]);
  assert.deepEqual(t.components.map((c) => c.parts.length), [4, 2, 2]);
});
