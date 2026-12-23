import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identity, instances, partInstances, type Scene } from '../src/index.ts';
import { escapeSegment, findPath, pathOf, segmentsOf, TreePaths, type TreeNodeRef } from '../src/tree-paths.ts';

// The top (the root parts first, then the roots): an assembly placed unnamed (named by its component), one named with
// every character escaped, a root part with an empty name, one named by its part, one sharing a root occurrence's name
// (so the occurrence is its second). In top-asm: bolt-asm placed twice, nut-asm unnamed, top-asm itself again (a cycle,
// left out), then the plate, a part reference named nut and one named bolt-asm (after the occurrences of that name).
function scene(): Scene {
  const occ = (component: number, name?: string) => ({ component, transform: identity(), ...(name !== undefined
    ? { name } : {}), sources: [], properties: {} });
  const ref = (part: number, name?: string) => ({ part, transform: identity(),
    ...(name !== undefined ? { name } : {}) });
  const comp = (name: string, parts: ReturnType<typeof ref>[], children: ReturnType<typeof occ>[]) => ({ name,
    sources: [], properties: {}, parts, children });
  return {
    unit: 'millimetre',
    components: [
      comp('top-asm', [ref(0), ref(1, 'nut'), ref(1, 'bolt-asm')],
        [occ(1, 'bolt-asm'), occ(1, 'bolt-asm'), occ(2), occ(0)]),
      comp('bolt-asm', [ref(1)], []),
      comp('nut-asm', [], []),
      comp('esc', [ref(0)], []),
    ],
    roots: [occ(0), occ(3, 'a/b:c%')],
    rootParts: [ref(0, ''), ref(0), ref(1, 'top-asm')],
    parts: ['plate', 'bolt'].map((name) => ({ name, sources: [], properties: {},
      origin: [0, 0, 0] as [number, number, number] })),
    materials: [],
    layers: [],
    overrides: [],
  } as unknown as Scene;
}

test('escapeSegment: %, /, : and # as in URLs, nothing else', () => {
  assert.equal(escapeSegment('a/b:c%d e#'), 'a%2Fb%3Ac%25d e%23');
  assert.equal(escapeSegment('#12 x?&='), '%2312 x?&=');
});

test('segmentsOf: the k-th of a name with :k, counted on the escaped name', () => {
  assert.deepEqual(segmentsOf(['a', 'b', 'a', 'a', 'x/y', 'x/y']), ['a', 'b', 'a:2', 'a:3', 'x%2Fy', 'x%2Fy:2']);
});

test('pathOf and findPath: names from the top, the k-th sibling, empty names as group, a cycle left out', () => {
  const s = scene();
  const cases: [TreeNodeRef, string | undefined][] = [
    [{ path: [0] }, 'top-asm:2'],
    [{ path: [0, 0] }, 'top-asm:2/bolt-asm'],
    [{ path: [0, 1] }, 'top-asm:2/bolt-asm:2'],
    [{ path: [0, 1], ref: 0 }, 'top-asm:2/bolt-asm:2/bolt'],
    [{ path: [0, 2] }, 'top-asm:2/nut-asm'],
    [{ path: [0], ref: 0 }, 'top-asm:2/plate'],
    [{ path: [0], ref: 1 }, 'top-asm:2/nut'],
    [{ path: [0], ref: 2 }, 'top-asm:2/bolt-asm:3'],
    [{ path: [1] }, 'a%2Fb%3Ac%25'],
    [{ path: [1], ref: 0 }, 'a%2Fb%3Ac%25/plate'],
    [{ path: [], ref: 0 }, 'group'],
    [{ path: [], ref: 1 }, 'plate'],
    [{ path: [], ref: 2 }, 'top-asm'],
    // (Nothing there: the cycle's child, indices past the end, the empty path.)
    [{ path: [0, 3] }, undefined],
    [{ path: [0, 3, 0] }, undefined],
    [{ path: [2] }, undefined],
    [{ path: [0], ref: 3 }, undefined],
    [{ path: [] }, undefined],
  ];
  for (const [node, path] of cases) {
    assert.equal(pathOf(s, node), path, JSON.stringify(node));
    if (path !== undefined) assert.deepEqual(findPath(s, path), node, path);
  }
  for (const p of ['', 'top-asm:2/bolt-asm:4', 'top-asm:2/nut/faces', 'top-asm:2/nut/faces/face#1',
    'top-asm:2/nut/plate', 'top-asm/nut', 'nope', 'a/b:c%', 'top-asm:2/bolt-asm:1', 'top-asm:2/']) {
    assert.equal(findPath(s, p), undefined, p);
  }
});

test('TreePaths: every component instance and placed part named once, found again by its path', () => {
  const s = scene();
  const t = new TreePaths(s);
  const nodes: TreeNodeRef[] = [...instances(s)].map((i) => ({ path: i.path }));
  for (const pi of partInstances(s)) {
    const refs = pi.path.length ? s.components[[...instances(s)].find((i) => i.path.join('/') === pi.path.join('/'))!
      .component]!.parts : s.rootParts!;
    nodes.push({ path: pi.path, ref: refs.indexOf(pi.ref) });
  }
  const paths = nodes.map((n) => t.pathOf(n));
  assert.equal(new Set(paths).size, nodes.length);
  assert.ok(paths.every((p) => p !== undefined));
  for (const [i, n] of nodes.entries()) assert.deepEqual(t.find(paths[i]!), n);
});
