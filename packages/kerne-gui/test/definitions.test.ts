// The definitions placed nowhere: expectations read off scenes written out by hand here.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Scene } from '@ncotb/cad-scene';
import { unplacedDefinitions } from '../src/definitions.ts';

const occ = (component: number) => ({ component, transform: [], sources: [], properties: {} });
const ref = (part: number) => ({ part, transform: [] });
const comp = (name: string, id: number | undefined, children: number[], parts: number[]) => ({ name, sources: [],
  properties: {}, children: children.map(occ), parts: parts.map(ref), ...(id !== undefined ? { id } : {}) });
const part = (name: string, id?: number) => ({ name, ...(id !== undefined ? { id } : {}) });
const scene = (s: object) => ({ unit: 'millimetre', materials: [], layers: [], overrides: [], ...s }) as unknown as
  Scene;
const key = (s: Scene) => unplacedDefinitions(s).map((d) => `${d.kind}${d.index}:${d.name}:${d.id ?? '-'}`);

test('what no placement names, anywhere', () => {
  // Root places c0; c0 places c1 and part 0. c2 is placed nowhere and places c3 and part 1: c2 alone is listed of
  // those. c4 is empty and unplaced. Part 2 is placed by the root directly, part 3 by nothing.
  const s = scene({ roots: [occ(0)], rootParts: [ref(2)],
    components: [comp('top', 10, [1], [0]), comp('sub', 11, [], []), comp('loose', 12, [3], [1]),
      comp('inner', 13, [], []), comp('empty', undefined, [], [])],
    parts: [part('p0', 20), part('p1', 21), part('p2', 22), part('p3', 23)] });
  assert.deepEqual(key(s), ['component2:loose:12', 'component4:empty:-', 'part3:p3:23']);
  assert.deepEqual(unplacedDefinitions(s)[1], { kind: 'component', index: 4, name: 'empty' });
});

test('nothing unplaced, nothing at all, and no root parts', () => {
  assert.deepEqual(key(scene({ roots: [occ(0)], components: [comp('a', 1, [], [0])], parts: [part('p', 2)] })), []);
  assert.deepEqual(key(scene({ roots: [], components: [], parts: [] })), []);
  assert.deepEqual(key(scene({ roots: [], components: [comp('a', 1, [], [])], parts: [part('p')] })),
    ['component0:a:1', 'part0:p:-']);
});
