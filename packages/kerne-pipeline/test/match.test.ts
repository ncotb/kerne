// The node matcher's tiers beyond the source and names (match.ts, through carryIds): the ids a file keeps, content
// (unchanged subtrees, what they place, containers upward), a placement's file id under its parent, ties and the
// candidates they leave, and its work's growth. Expectations by hand; placedScene's ids are: materials red 1,
// green 2; layer 3; parts a 4 (STEP #10), b 5; component asm 6 (#20) with its placements of a 7 (at x 10) and b 8
// (at x 20); component top 9 with its occurrence of asm 10 (#30, at y 5); the roots top 11 and asm 12; the root
// part b 13; nextId 14.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identity, type Part, type Scene, sceneNodes } from '@ncotb/cad-scene';
import { placedScene } from '../../cad-scene/test/unplaced.ts';
import { carryIds, type Fragment, UPWARD_WORK_PER_NODE } from '../src/index.ts';

const ids = (s: Scene) => [...sceneNodes(s)].map((n) => n.node.id);
const counts = (r: ReturnType<typeof carryIds>) => ({ source: r.source, persistent: r.persistent, content: r.content,
  path: r.path, placement: r.placement, fresh: r.fresh, lost: r.lost });
/** Every node numbered in sceneNodes' order from 1, as giveSceneIds numbers a scene built whole. */
const numbered = (s: Scene): Scene => {
  let k = 1;
  for (const { node } of sceneNodes(s)) node.id = k++;
  s.nextId = k;
  return s;
};
/** `scene` with every node renumbered from 1000, as an import numbers a fragment afresh. */
const renumbered = (s: Scene): Scene => {
  for (const { node } of sceneNodes(s)) node.id = 1000 + (node.id ?? 0);
  return s;
};
/** Every part and component renamed (placements named for them follow). */
const renamed = (s: Scene): Scene => {
  for (const p of s.parts) p.name += '2';
  for (const c of s.components) c.name += '2';
  return s;
};
const at = (x: number, y = 0, z = 0) => {
  const m = identity();
  m[12] = x;
  m[13] = y;
  m[14] = z;
  return m;
};
const part = (name: string): Part => ({ name, sources: [], properties: {}, origin: [0, 0, 0] });
const fragment = (scene: Scene, partKeys: string[]): Fragment => ({ scene, partKeys, unhealed: [] });
const empty = (): Scene => ({ unit: 'millimetre', materials: [], parts: [], components: [], roots: [], layers: [],
  overrides: [], properties: {}, diagnostics: [] });

/** placedScene with an id its file keeps on every part, component and placement. */
const withIds = (s: Scene): Scene => {
  s.parts[0]!.persistentId = 'P-a';
  s.parts[1]!.persistentId = 'P-b';
  s.components[0]!.persistentId = 'C-asm';
  s.components[1]!.persistentId = 'C-top';
  s.components[0]!.parts[0]!.persistentId = 'R-a';
  s.components[0]!.parts[1]!.persistentId = 'R-b';
  s.components[1]!.children[0]!.persistentId = 'O-asm';
  s.roots[0]!.persistentId = 'O-top';
  s.roots[1]!.persistentId = 'O-asm-root';
  s.rootParts![0]!.persistentId = 'R-root';
  return s;
};

test('tier 2: the ids the file keeps match whatever the names; by kind, and only where unique on both sides', () => {
  const next = renumbered(renamed(withIds(placedScene())));
  const r = carryIds(next, withIds(placedScene()), false);
  assert.deepEqual(ids(next), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  assert.deepEqual(counts(r), { source: 0, persistent: 10, content: 0, path: 3, placement: 0, fresh: 0, lost: [] });
  assert.deepEqual(r.ledger.carried.map((c) => c.tier), ['persistent', 'path']);
  // A component's id never taken for a part's: a kept X now on asm, a renamed and without one. asm by its name; a2
  // fresh (14), and asm's placement of it (named for it, its target unmatched: 15), their 4 and 7 lost.
  const earlier = placedScene();
  earlier.parts[0]!.persistentId = 'X';
  const kinds = renumbered(placedScene());
  kinds.components[0]!.persistentId = 'X';
  kinds.parts[0]!.name = 'a2';
  const r2 = carryIds(kinds, earlier, false);
  assert.deepEqual([kinds.parts[0]!.id, kinds.components[0]!.id], [14, 6]);
  assert.deepEqual([r2.persistent, r2.lost], [0, [4, 7]]);
  // One id on two parts now: neither by it; both by their names.
  const twice = renumbered(withIds(placedScene()));
  twice.parts[1]!.persistentId = 'P-a';
  const r3 = carryIds(twice, withIds(placedScene()), false);
  assert.deepEqual(twice.parts.map((p) => p.id), [4, 5]);
  assert.equal(r3.persistent, 8);
  // A and b sharing an id before, a alone now and b renamed without one: a by its name; b lost, and no candidates
  // (the one node it tied with matched since), with what is placed by it (asm's placement, the root part).
  const shared = placedScene();
  shared.parts[0]!.persistentId = shared.parts[1]!.persistentId = 'P';
  const alone = renumbered(placedScene());
  alone.parts[0]!.persistentId = 'P';
  alone.parts[1]!.name = 'bz';
  const r4 = carryIds(alone, shared, false);
  assert.deepEqual([alone.parts[0]!.id, r4.lost], [4, [5, 8, 13]]);
  assert.deepEqual([r4.ledger.candidateAt, r4.ledger.candidates], [new Int32Array(0), new Int32Array(0)]);
});

test('tier 3: unchanged subtrees by content, renamed and from other bytes; what they place with them', () => {
  const keys = ['ka', 'kb'];
  const next = renumbered(renamed(placedScene()));
  const r = carryIds(next, fragment(placedScene(), keys), false, keys);
  // The parts and components by content (top heaviest: its occurrence of asm and asm's placements as it places them);
  // the materials and the layer by name; the roots and the root part by place.
  assert.deepEqual(ids(next), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  assert.deepEqual(counts(r), { source: 0, persistent: 0, content: 7, path: 3, placement: 3, fresh: 0, lost: [] });
  // Without the part keys (a scene, not a fragment, or none now): no content tier; renamed, nearly all fresh.
  const bare = renumbered(renamed(placedScene()));
  const r2 = carryIds(bare, placedScene(), false, keys);
  assert.equal(r2.content, 0);
  assert.deepEqual(r2.lost, [4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  const none = renumbered(renamed(placedScene()));
  assert.equal(carryIds(none, fragment(placedScene(), keys), false).content, 0);
  // A placement moved changes its container's content, and its container's: a and b by content, asm upward by them,
  // top by asm; asm's placement of a by its place, the moved one fresh.
  const moved = renumbered(renamed(placedScene()));
  moved.components[0]!.parts[1]!.transform = at(25);
  const r3 = carryIds(moved, fragment(placedScene(), keys), false, keys);
  assert.deepEqual(ids(moved), [1, 2, 3, 4, 5, 6, 7, 14, 9, 10, 11, 12, 13]);
  assert.deepEqual(counts(r3), { source: 0, persistent: 0, content: 4, path: 3, placement: 5, fresh: 1, lost: [8] });
  // Asm placing a twice where it is, both sides: the two placements alike in everything, so a tie in the descent (and
  // by name and by place after it), both fresh; the rest as before.
  const doubled = (s: Scene): Scene => {
    const refs = s.components[0]!.parts;
    refs.push({ ...refs[0]!, transform: Float64Array.from(refs[0]!.transform) });
    return numbered(s);
  };
  const two = renumbered(renamed(doubled(placedScene())));
  const r4 = carryIds(two, fragment(doubled(placedScene()), keys), false, keys);
  assert.deepEqual(ids(two), [1, 2, 3, 4, 5, 6, 15, 8, 16, 10, 11, 12, 13, 14]);
  assert.deepEqual(counts(r4), { source: 0, persistent: 0, content: 6, path: 3, placement: 3, fresh: 2, lost: [7, 9] });
});

/**
 * placedScene with a part c (key kc) asm places at x 40, renamed `suffix`, b's geometry `kb` (its key), numbered:
 * red 1, green 2, l 3, a 4, b 5, c 6, asm 7, its placements of a 8, b 9, c 10, top 11, its occurrence 12, roots 13 and
 * 14, the root part 15; nextId 16.
 */
function withC(suffix: string, kb: string): { scene: Scene; keys: string[] } {
  const s = placedScene();
  s.parts.push(part('c'));
  s.components[0]!.parts.push({ part: 2, transform: at(40) });
  for (const p of s.parts) p.name += suffix;
  for (const c of s.components) c.name += suffix;
  return { scene: numbered(s), keys: ['ka', kb, 'kc'] };
}

test('tier 3 upward: a container most of whose children are matched, then its own container; the rest by place', () => {
  const was = withC('', 'kb'), now = withC('2', 'kb2');
  renumbered(now.scene);
  const r = carryIds(now.scene, fragment(was.scene, was.keys), false, now.keys);
  // b changed: asm's and top's content with it. a and c by content; asm by them (two of three), top by asm; the
  // placements of a and c, top's occurrence and the roots by place; b, its placement and the root part fresh.
  assert.deepEqual(ids(now.scene), [1, 2, 3, 4, 16, 6, 7, 8, 17, 10, 11, 12, 13, 14, 18]);
  assert.deepEqual(counts(r), { source: 0, persistent: 0, content: 4, path: 3, placement: 5, fresh: 3,
    lost: [5, 9, 15] });
  assert.deepEqual([r.ledger.candidateAt, r.ledger.candidates], [new Int32Array(0), new Int32Array(0)]);
  // Half is not most: asm without c (a of a and b matched), so neither it nor top.
  const half = (suffix: string, kb: string) => {
    const s = placedScene();
    for (const p of s.parts) p.name += suffix;
    for (const c of s.components) c.name += suffix;
    return s;
  };
  const r2 = carryIds(renumbered(half('2', 'kb2')), fragment(half('', 'kb'), ['ka', 'kb']), false, ['ka', 'kb2']);
  assert.deepEqual([r2.content, r2.lost], [1, [5, 6, 7, 8, 9, 10, 11, 12, 13]]);
  // Most both ways: asm placing two parts more before (d, e, gone since), so a and c are two of its five: neither asm
  // nor top; a and c alone by content.
  const more = withC('', 'kb');
  more.scene.parts.push(part('d'), part('e'));
  more.scene.components[0]!.parts.push({ part: 3, transform: at(50) }, { part: 4, transform: at(60) });
  numbered(more.scene);
  const now3 = withC('2', 'kb2');
  const r3 = carryIds(renumbered(now3.scene), fragment(more.scene, [...more.keys, 'kd', 'ke']), false, now3.keys);
  assert.equal(r3.content, 2);
  assert.ok(now3.scene.components[0]!.id! > 16);
});

/**
 * Twins: components A and B each placing part p as it is (content alike), renamed `suffix`; with `top`, a component T
 * placing A at x 1 and B at x 2, the root; else roots placing A at x 1 and B at x 2. Numbered: p 1, A 2, its placement
 * 3, B 4, its placement 5; then T 6 with its occurrences 7 and 8 and its root 9, else the roots 6 and 7.
 */
function twins(suffix: string, top: boolean): Scene {
  const s = empty();
  s.parts.push(part(`p${suffix}`));
  for (const n of ['A', 'B']) s.components.push({ name: n + suffix, sources: [], properties: {}, children: [],
    parts: [{ part: 0, transform: identity() }] });
  const occ = (component: number, x: number) => ({ component, transform: at(x), sources: [], properties: {} });
  if (top) {
    s.components.push({ name: `T${suffix}`, sources: [], properties: {}, parts: [], children: [occ(0, 1), occ(1, 2)] });
    s.roots.push(occ(2, 0));
  } else s.roots.push(occ(0, 1), occ(1, 2));
  return numbered(s);
}

test('tier 3: twins by content are a tie, each lost with the other side\'s twins as candidates; a parent tells them '
  + 'apart', () => {
  const now = renumbered(twins('2', false));
  const r = carryIds(now, fragment(twins('', false), ['kp']), false, ['kp']);
  // p by content; A and B tie (by content, and upward by p), their placements' parents unmatched, the roots' targets.
  assert.deepEqual(ids(now), [1, 8, 9, 10, 11, 12, 13]);
  assert.deepEqual([r.content, r.lost], [1, [2, 3, 4, 5, 6, 7]]);
  assert.deepEqual(r.ledger.candidateAt, Int32Array.of(0, 2, 2, 4, 4, 4, 4));
  assert.deepEqual(r.ledger.candidates, Int32Array.of(8, 10, 8, 10));
  // One twin now: it would do for either, so for neither; each earlier twin lost with it as candidate.
  const one = twins('2', false);
  one.components.pop();
  one.roots.pop();
  const r3 = carryIds(renumbered(numbered(one)), fragment(twins('', false), ['kp']), false, ['kp']);
  assert.deepEqual(ids(one), [1, 8, 9, 10]);
  assert.deepEqual([r3.ledger.candidateAt, r3.ledger.candidates], [Int32Array.of(0, 1, 1, 2, 2, 2, 2),
    Int32Array.of(8, 8)]);
  // Under T, which is unique: T, then its occurrences by their transforms, A and B with them.
  const under = renumbered(twins('2', true));
  const r2 = carryIds(under, fragment(twins('', true), ['kp']), false, ['kp']);
  assert.deepEqual(ids(under), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(counts(r2), { source: 0, persistent: 0, content: 8, path: 0, placement: 1, fresh: 0, lost: [] });
});

test('tier 4: a placement\'s file id under its parent before its name, whatever the order and the transforms', () => {
  // top places asm twice (named asm both), the file's ids O1 at y 5 and O2 at y 9; now the other way round, both moved.
  const two = (o1: number, o2: number, swap: boolean) => {
    const s = placedScene();
    const kids = s.components[1]!.children;
    kids[0]!.occurrenceId = 'O1';
    kids[0]!.transform = at(0, o1);
    kids.push({ component: 0, transform: at(0, o2), sources: [], properties: {}, occurrenceId: 'O2' });
    if (swap) kids.reverse();
    return numbered(s);
  };
  // Ids: ... top 9, its occurrences O1 10, O2 11; roots 12, 13; the root part 14; nextId 15.
  const now = renumbered(two(6, 10, true));
  const r = carryIds(now, two(5, 9, false), false);
  assert.deepEqual(now.components[1]!.children.map((o) => [o.occurrenceId, o.id]), [['O2', 11], ['O1', 10]]);
  assert.deepEqual(counts(r), { source: 0, persistent: 0, content: 0, path: 14, placement: 0, fresh: 0, lost: [] });
  // Without their file ids: alike by name, moved, so neither; each lost with both as candidates (the name's tie).
  const bare = (s: Scene) => {
    for (const o of s.components[1]!.children) delete o.occurrenceId;
    return s;
  };
  const r2 = carryIds(renumbered(bare(two(6, 10, true))), bare(two(5, 9, false)), false);
  assert.deepEqual(r2.lost, [10, 11]);
  assert.deepEqual([r2.ledger.candidateAt, r2.ledger.candidates], [Int32Array.of(0, 2, 4), Int32Array.of(15, 16,
    15, 16)]);
});

/**
 * A chain of `n` components, each placing two parts of its own (L, M), a part changed in `changed` (D; the last, X)
 * and the next component; the whole renamed where `changed`. Parts' keys: L and M their names, D and X theirs with
 * `x` where changed.
 */
function chain(n: number, changed: boolean): { scene: Scene; keys: string[] } {
  const s = empty(), keys: string[] = [], sfx = changed ? "'" : '';
  const addPart = (name: string, key: string) => {
    s.parts.push(part(name + sfx));
    keys.push(key);
    return s.parts.length - 1;
  };
  for (let i = 0; i < n; i++) s.components.push({ name: `C${i}${sfx}`, sources: [], properties: {}, parts: [],
    children: [] });
  for (let i = 0; i < n; i++) {
    const c = s.components[i]!;
    c.parts.push({ part: addPart(`L${i}`, `L${i}`), transform: at(1) }, { part: addPart(`M${i}`, `M${i}`),
      transform: at(2) });
    if (i < n - 1) {
      c.parts.push({ part: addPart(`D${i}`, `D${i}${changed ? 'x' : ''}`), transform: at(3) });
      c.children.push({ component: i + 1, transform: at(4), sources: [], properties: {} });
    } else c.parts.push({ part: addPart('X', changed ? 'Xx' : 'X'), transform: at(3) });
  }
  s.roots.push({ component: 0, transform: identity(), sources: [], properties: {} });
  return { scene: numbered(s), keys };
}

test('tier 3 upward: a deep chain matched from its foot up, round by round, in work linear in its length', () => {
  const work = (n: number) => {
    const was = chain(n, false), now = chain(n, true);
    const r = carryIds(renumbered(now.scene), fragment(was.scene, was.keys), false, now.keys);
    // Every L, M and component by content (each container once the one it places is); the changed parts fresh.
    assert.equal(r.content, 3 * n, `n ${n}`);
    assert.equal(r.lost.length, 2 * n, `n ${n}`);
    return r.work;
  };
  const [w1, w2] = [work(100), work(400)];
  assert.ok(w2 < 4.6 * w1, `${w1} ${w2}`);
});

/**
 * A part S (key ks) placed `r` times by each of `n` containers, each placing a part of its own too (U, changed in
 * `changed`, so no container matches by content), under one top component.
 */
function fasteners(n: number, r: number, changed: boolean): { scene: Scene; keys: string[] } {
  const s = empty(), keys = ['ks'];
  s.parts.push(part('S'));
  for (let i = 0; i < n; i++) {
    s.parts.push(part(`U${i}`));
    keys.push(`ku${i}${changed ? 'x' : ''}`);
    const parts = [{ part: i + 1, transform: at(0) }];
    for (let k = 1; k <= r; k++) parts.push({ part: 0, transform: at(k) });
    s.components.push({ name: `C${i}`, sources: [], properties: {}, parts, children: [] });
  }
  s.components.push({ name: 'T', sources: [], properties: {}, parts: [], children: Array.from({ length: n },
    (_, i) => ({ component: i, transform: at(10 * i), sources: [], properties: {} })) });
  s.roots.push({ component: n, transform: identity(), sources: [], properties: {} });
  return { scene: numbered(s), keys };
}

test('tier 3 upward: a part placed many times under many changed containers: their distinct pairs, in a budget', () => {
  const run = (n: number, r: number) => {
    const was = fasteners(n, r, false), now = fasteners(n, r, true);
    const nodes = ids(was.scene).length + ids(now.scene).length;
    return { r: carryIds(renumbered(now.scene), fragment(was.scene, was.keys), false, now.keys), nodes };
  };
  // Ten containers placing S eight times each: their hundred pairs judged (not one per two uses, 6400, past the
  // budget), each container alike with every other, so none matched upward; the budget not reached.
  const small = run(10, 8);
  assert.equal(small.r.upwardEnded, false);
  // Twenty placing it 400 times: their 400 pairs fit, but comparing their children (802 each) passes the budget.
  assert.equal(run(20, 400).r.upwardEnded, true);
  // Hundreds: their pairs past the budget, so the pass ends before making them; the whole match's work (every tier's)
  // a small multiple of the nodes whatever their number, where the pairs alone would grow sixteen times.
  const a = run(300, 4), b = run(1200, 4);
  assert.deepEqual([a.r.upwardEnded, b.r.upwardEnded], [true, true]);
  assert.ok(b.r.work < 3 * UPWARD_WORK_PER_NODE * b.nodes);
  assert.ok(b.r.work / b.nodes < 1.15 * (a.r.work / a.nodes));
});
