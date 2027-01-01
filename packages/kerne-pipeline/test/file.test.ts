// kerne's own file saved and loaded (file.ts): what a save writes for a tree's imports, a load giving it back in
// both forms, what a damaged file leaves out, and how an import's source is opened. Fragments are cad-scene's
// placedScene, their parts in a store; the container is kerne-file's.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256, type Scene } from '@ncotb/cad-scene';
import { isFileProblem, readContainer, writeContainer } from '@ncotb/kerne-file';
import { Executor, list, num, type Operation, type Optree, type Ref, word } from '@ncotb/kerne-optree';
import { placedScene } from '../../cad-scene/test/unplaced.ts';
import { encodeImport, type FileNote, type Fragment, fragmentKey, Fragments, IMPORT_DEFAULTS, importKeys,
  importRunner, importSources, type ImportParams, isFileNote, isFragmentProblem, loadFile, PartStore,
  saveFile } from '../src/index.ts';

const hexOf = async (b: Uint8Array) => Buffer.from(await sha256(b as BufferSource)).toString('hex');
const whole = (pieces: Iterable<Uint8Array> | object): Uint8Array => {
  assert.ok(Symbol.iterator in pieces);
  return new Uint8Array(Buffer.concat([...pieces as Iterable<Uint8Array>]));
};

const H1 = 'a'.repeat(64), H2 = 'b'.repeat(64);
const params = (name: string, hash: string, more: Partial<ImportParams> = {}): ImportParams => ({
  ...structuredClone(IMPORT_DEFAULTS[1]!), source: { name, size: 10, sha256: hash }, under: 'root',
  placement: { t: [0, 0, 0] }, ...more });

/** A fragment of placedScene (its first part renamed and moved, so two fragments differ), its parts in the store. */
async function fragment(store: PartStore, name: string): Promise<Fragment> {
  const s: Scene = placedScene();
  s.parts[0]!.name = name;
  s.parts[0]!.origin = [name.length, 0, 0];
  const partKeys: string[] = [];
  for (let i = 0; i < s.parts.length; i++) {
    const { part, key } = await store.put(s.parts[i]!);
    s.parts[i] = part;
    partKeys.push(key);
  }
  return { scene: s, partKeys, unhealed: [] };
}

/**
 * A tree of four imports: a1 and a2 of one source under the same options, both keeping it (one fragment and one
 * source, a2 placed elsewhere), a3 of another source, suppressed, and a4 of a source never imported, keeping it.
 */
async function model() {
  const store = new PartStore(), fragments = new Fragments();
  const p1 = params('one.stl', H1, { keep: true });
  const p2 = params('one.stl', H1, { placement: { t: [5, 0, 0] }, keep: true });
  const p3 = params('two.stl', H2), p4 = params('three.stl', 'c'.repeat(64), { keep: true });
  const k1 = await fragmentKey(p1), k3 = await fragmentKey(p3), k4 = await fragmentKey(p4);
  assert.equal(await fragmentKey(p2), k1);
  const f1 = await fragment(store, 'first'), f3 = await fragment(store, 'second');
  fragments.set(k1, f1, 'a1');
  fragments.set(k3, f3, 'a3');
  const tree: Optree = { version: 1, nextId: 5, records: [], nodes: [encodeImport('a1', p1, 1),
    encodeImport('a2', p2, 1), encodeImport('a3', p3, 1, true), encodeImport('a4', p4, 1)] };
  return { store, fragments, tree, k1, k3, k4, f1, f3 };
}

const TEXT = `kerne 1 next=5
import a1 "one.stl" size=10 sha256=${H1} keep=yes
import a2 "one.stl" size=10 sha256=${H1} t=(5 0 0) keep=yes
-import a3 "two.stl" size=10 sha256=${H2}
import a4 "three.stl" size=10 sha256=${'c'.repeat(64)} keep=yes
`;
const SOURCE = new TextEncoder().encode('solid one\nendsolid one\n');
const names = (notes: FileNote[]) => notes.map((n) => [n.code, n.data]);
const keyOf = (n: FileNote) => (n.data as { key?: string }).key;

test('saveFile: the text, and each import\'s fragment, parts and kept source once; what is missing noted', async () => {
  const m = await model();
  const saved = await saveFile(m.tree, m.fragments, m.store, { source: (h) => (h === H1 ? SOURCE : undefined) });
  assert.equal(new TextDecoder().decode(saved.text), TEXT);
  // f1 and f3 differ in their first part alone, so the others' geometry is one entry each.
  const partKeys = [...new Set([...m.f1.partKeys, ...m.f3.partKeys])];
  assert.equal(partKeys.length, m.f1.partKeys.length + 1);
  assert.deepEqual(saved.blobs.map((b) => `${b.kind}/${b.key}`),
    [`fragment/${m.k1}`, `fragment/${m.k3}`, ...partKeys.map((k) => `part/${k}`), `source/${H1}`]);
  assert.equal(saved.blobs.at(-1)!.bytes, SOURCE);
  assert.deepEqual(names(saved.notes), [['save.noFragment', { operation: 'a4' }],
    ['save.noSource', { operation: 'a4', sha256: 'c'.repeat(64) }]]);
  // No sources at hand: both keepers noted, in the tree's order.
  const bare = await saveFile(m.tree, m.fragments, m.store);
  assert.deepEqual(bare.blobs.map((b) => b.kind), saved.blobs.slice(0, -1).map((b) => b.kind));
  assert.deepEqual(names(bare.notes), [['save.noSource', { operation: 'a1', sha256: H1 }],
    ['save.noSource', { operation: 'a2', sha256: H1 }],
    ['save.noFragment', { operation: 'a4' }], ['save.noSource', { operation: 'a4', sha256: 'c'.repeat(64) }]]);
  // The comment reaches the text.
  const said = await saveFile(m.tree, m.fragments, m.store, { comment: (op) => (op.id === 'a1' ? 'here' : undefined) });
  assert.equal(new TextDecoder().decode(said.text), TEXT.replace('keep=yes\nimport a2', 'keep=yes  # here\nimport a2'));
  // Keys are written in each type's order, however the tree holds them.
  const a1 = m.tree.nodes[0] as Operation;
  const shuffled: Optree = { version: 1, nextId: 7, records: [], nodes: [{ ...a1, named: [...a1.named].reverse() },
    { kind: 'operation', id: 'a6', type: 'move', suppressed: false, args: [word('a1.5')],
      named: [['r', list([0, 0, 1, 90].map(num))], ['t', list([1, 2, 3].map(num))]] }] };
  assert.equal(new TextDecoder().decode((await saveFile(shuffled, m.fragments, m.store)).text),
    `kerne 1 next=7\nimport a1 "one.stl" size=10 sha256=${H1} keep=yes\nmove a6 a1.5 t=(1 2 3) r=(0 0 1 90)\n`);
  // A fragment whose parts are in another store: a caller's bug.
  await assert.rejects(saveFile(m.tree, m.fragments, new PartStore()), RangeError);
});

test('loadFile: packed, a pair and a text alone give the tree back, and the fragments the file held', async () => {
  const m = await model();
  const saved = await saveFile(m.tree, m.fragments, m.store, { source: (h) => (h === H1 ? SOURCE : undefined) });
  const packed = whole(writeContainer(saved.text, saved.blobs));
  const binary = whole(writeContainer(undefined, saved.blobs));
  for (const bytes of [{ packed }, { text: saved.text, binary }]) {
    const l = await loadFile(bytes);
    assert.ok(!isFileProblem(l));
    assert.deepEqual([l.tree, l.problems, l.notes], [m.tree, [], []]);
    assert.deepEqual([...l.fragments.keys()].sort(), [m.k1, m.k3].sort());
    assert.deepEqual(l.fragments.get(m.k1), m.f1);
    assert.deepEqual(l.fragments.get(m.k3), m.f3);
    // Each import's latest is its fragment (what carrying ids reads), a2's the one it shares; a4 has none.
    assert.equal(l.fragments.latest('a1'), l.fragments.get(m.k1));
    assert.equal(l.fragments.latest('a2'), l.fragments.get(m.k1));
    assert.equal(l.fragments.latest('a3'), l.fragments.get(m.k3));
    assert.equal(l.fragments.latest('a4'), undefined);
    // And the source each was made from, by its line's hash: a fragment made again from it carries ids by source.
    assert.deepEqual(['a1', 'a2', 'a3', 'a4'].map((a) => l.fragments.latestSource(a)), [H1, H1, H2, undefined]);
    // Parts' geometry is the loaded store's, shared between the fragments.
    assert.deepEqual([...l.store.keys()].sort(), [...m.store.keys()].sort());
    assert.equal(l.fragments.get(m.k1)!.scene.parts[1]!.meshesFromFile,
      l.store.get(m.f1.partKeys[1]!)!.meshesFromFile);
    assert.deepEqual(l.source(H1), SOURCE);
    assert.equal(l.source(H2), undefined);
    assert.equal(l.source('../optree.txt'), undefined);
    assert.ok(l.container);
    // Saved again, the same file.
    const again = await saveFile(l.tree, l.fragments, l.store, { source: l.source });
    assert.deepEqual(whole(writeContainer(again.text, again.blobs)), packed);
  }
  const alone = await loadFile({ text: saved.text });
  assert.ok(!isFileProblem(alone));
  assert.deepEqual([alone.tree, [...alone.fragments.keys()], alone.store.size, alone.notes, alone.container,
    alone.source(H1)], [m.tree, [], 0, [], undefined, undefined]);
  // Into a store and a table given.
  const store = new PartStore(), fragments = new Fragments();
  const into = await loadFile({ packed }, { store, fragments });
  assert.ok(!isFileProblem(into));
  assert.ok(into.store === store && into.fragments === fragments && store.size > 0 && fragments.get(m.k1));
  // Under other versions the keys are others: nothing of the file serves, and nothing is said.
  const later = await loadFile({ packed }, { versions: { importer: 9999, heal: 9999 } });
  assert.ok(!isFileProblem(later));
  assert.deepEqual([[...later.fragments.keys()], later.notes], [[], []]);
});

test('loadFile: the loaded fragments run as the ones saved do', async () => {
  const m = await model();
  const saved = await saveFile(m.tree, m.fragments, m.store);
  const l = await loadFile({ packed: whole(writeContainer(saved.text, saved.blobs)) });
  assert.ok(!isFileProblem(l));
  const run = async (tree: Optree, fragments: Fragments) => {
    const r = new Executor({ runners: { import: importRunner(fragments, await importKeys(tree)) } }).run(tree);
    return { scene: r.scene, outcomes: r.outcomes.map((o) => [o.operation, o.status, o.problem?.code]),
      first: r.names.sceneId({ operation: 'a2', number: m.f1.scene.parts[0]!.id! } as Ref) };
  };
  const before = await run(m.tree, m.fragments), after = await run(l.tree, l.fragments);
  assert.deepEqual(before.outcomes, [['a1', 'ran', undefined], ['a2', 'ran', undefined],
    ['a3', 'suppressed', undefined], ['a4', 'failed', 'optree.notReady']]);
  assert.deepEqual(after, before);
  assert.equal(after.scene.parts.length, 2 * m.f1.scene.parts.length);
  assert.ok(after.first !== undefined);
});

test('loadFile: what can\'t be read is left out and noted; the rest loads', async () => {
  const m = await model();
  const saved = await saveFile(m.tree, m.fragments, m.store);
  const damaged = (change: (blobs: typeof saved.blobs) => typeof saved.blobs) =>
    loadFile({ packed: whole(writeContainer(saved.text, change(saved.blobs.map((b) => ({ ...b }))))) });
  const junk = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);

  // A fragment that is no fragment: its imports have none; the other's is there.
  const f = await damaged((blobs) => { blobs[0]!.bytes = junk; return blobs; });
  assert.ok(!isFileProblem(f));
  assert.deepEqual([...f.fragments.keys()], [m.k3]);
  assert.deepEqual([f.fragments.latest('a1'), f.fragments.latest('a2')], [undefined, undefined]);
  assert.deepEqual(f.notes.map((n) => [n.code, keyOf(n)]), [['load.fragment', m.k1]]);
  assert.ok(isFileNote(f.notes[0], 'load.fragment') && isFragmentProblem(f.notes[0].data.problem, 'fragment.badBytes'));

  // A part that is no part: noted, and so is each fragment that names it (both do: it is b's, which they share).
  const shared = m.f1.partKeys[1]!;
  assert.equal(m.f3.partKeys[1], shared);
  const p = await damaged((blobs) => { blobs.find((b) => b.key === shared)!.bytes = junk; return blobs; });
  assert.ok(!isFileProblem(p));
  assert.deepEqual([[...p.fragments.keys()], p.store.get(shared)], [[], undefined]);
  assert.deepEqual(p.notes.map((n) => [n.code, keyOf(n)]), [['load.part', shared], ['load.fragment', m.k1],
    ['load.fragment', m.k3]]);
  assert.ok(isFileNote(p.notes[1], 'load.fragment')
    && isFragmentProblem(p.notes[1].data.problem, 'fragment.partMissing'));
  assert.equal(p.notes[1].data.problem.data.key, shared);

  // A part only a1's fragment names, gone from the file: a3's still loads.
  const own = m.f1.partKeys[0]!;
  assert.notEqual(m.f3.partKeys[0], own);
  const g = await damaged((blobs) => blobs.filter((b) => b.key !== own));
  assert.ok(!isFileProblem(g));
  assert.deepEqual([[...g.fragments.keys()], g.notes.map((n) => [n.code, keyOf(n)])],
    [[m.k3], [['load.fragment', m.k1]]]);

  // An entry whose bytes the archive's checksum refuses: said as the archive's, then what follows from it.
  const stored = whole(writeContainer(saved.text, saved.blobs, { level: 0 }));
  const bytes = saved.blobs.find((b) => b.key === own)!.bytes;
  const at = Buffer.from(stored).indexOf(Buffer.from(bytes));
  assert.ok(at > 0);
  stored[at + 20] = stored[at + 20]! ^ 0xff;
  const c = await loadFile({ packed: stored });
  assert.ok(!isFileProblem(c));
  assert.deepEqual(c.notes.map((n) => [n.code, keyOf(n)]), [['load.blob', own], ['load.fragment', m.k1]]);
  assert.ok(isFileNote(c.notes[0], 'load.blob') && isFileProblem(c.notes[0].data.problem, 'file.entry'));
  assert.deepEqual([c.notes[0].data.kind, c.notes[0].data.problem.data.fault], ['part', 'crc']);
  assert.deepEqual([...c.fragments.keys()], [m.k3]);
});

test('loadFile: verify checks each part against its key', async () => {
  const m = await model();
  const saved = await saveFile(m.tree, m.fragments, m.store);
  // a's entry of the first fragment under the second's key: an entry that reads, under a key that isn't its own.
  const a1 = m.f1.partKeys[0]!, a3 = m.f3.partKeys[0]!;
  const blobs = saved.blobs.map((b) => (b.key === a3 ? { ...b, bytes: saved.blobs.find((x) => x.key === a1)!.bytes }
    : b));
  const packed = whole(writeContainer(saved.text, blobs));
  const trusting = await loadFile({ packed });
  assert.ok(!isFileProblem(trusting));
  assert.deepEqual([trusting.notes, [...trusting.fragments.keys()].sort()], [[], [m.k1, m.k3].sort()]);
  const checked = await loadFile({ packed }, { verify: true });
  assert.ok(!isFileProblem(checked));
  assert.deepEqual(checked.notes.map((n) => [n.code, keyOf(n)]), [['load.part', a3], ['load.fragment', m.k3]]);
  assert.ok(isFileNote(checked.notes[0], 'load.part')
    && isFragmentProblem(checked.notes[0].data.problem, 'fragment.keyMismatch'));
  assert.equal(checked.notes[0].data.problem.data.actual, a1);
  assert.deepEqual([...checked.fragments.keys()], [m.k1]);
});

test('loadFile: an archive that doesn\'t open, or a packed file with no text, is the problem', async () => {
  const m = await model();
  const saved = await saveFile(m.tree, m.fragments, m.store);
  const binary = whole(writeContainer(undefined, saved.blobs));
  const junk = new Uint8Array(100).fill(9);
  assert.ok(isFileProblem(await loadFile({ packed: junk }), 'file.archive'));
  assert.ok(isFileProblem(await loadFile({ text: saved.text, binary: junk }), 'file.archive'));
  assert.ok(isFileProblem(await loadFile({ packed: binary }), 'file.noText'));
  // A text that doesn't read is the tree's problems, not the file's.
  const odd = await loadFile({ text: new TextEncoder().encode('kerne 1 next=2\nimport a1\n???\n'), binary });
  assert.ok(!isFileProblem(odd));
  assert.ok(odd.problems.length > 0);
  assert.ok(!isFileProblem(readContainer(binary)));
});

test('importSources: the kept source first, else one found elsewhere with the recorded hash', async () => {
  const bytes = new TextEncoder().encode('solid x\nendsolid x\n'), hash = await hexOf(bytes);
  const other = new TextEncoder().encode('solid y\nendsolid y\n');
  const p = params('Part.STL', hash), notes: FileNote[] = [];
  let asked = 0;
  const elsewhere = (found: Uint8Array | undefined) => async (q: ImportParams) => {
    asked++;
    assert.equal(q, p);
    return found && { bytes: found, resources: { 'a.mtl': other } };
  };
  // Kept: used as it is, and nothing else asked.
  assert.deepEqual(await importSources((h) => (h === hash ? bytes : undefined), elsewhere(other), notes)(p),
    { format: 'stl', bytes, name: 'Part.STL' });
  assert.equal(asked, 0);
  // Not kept: what is found, with what came with it, where its hash is the import's.
  assert.deepEqual(await importSources(() => undefined, elsewhere(bytes), notes)(p),
    { format: 'stl', bytes, name: 'Part.STL', resources: { 'a.mtl': other } });
  assert.deepEqual(await importSources(undefined, elsewhere(bytes), notes)(p),
    { format: 'stl', bytes, name: 'Part.STL', resources: { 'a.mtl': other } });
  assert.deepEqual(notes, []);
  // Changed since: not used, and said with both hashes.
  assert.equal(await importSources(undefined, elsewhere(other), notes)(p), undefined);
  assert.deepEqual(names(notes), [['load.sourceChanged', { name: 'Part.STL', sha256: hash,
    actual: await hexOf(other) }]]);
  // Nowhere; and a name whose format nothing reads, which is not looked for.
  assert.equal(await importSources(undefined, elsewhere(undefined), notes)(p), undefined);
  assert.equal(await importSources(undefined, undefined, notes)(p), undefined);
  asked = 0;
  assert.equal(await importSources(() => bytes, elsewhere(bytes), notes)(params('part.xyz', hash)), undefined);
  assert.deepEqual([asked, notes.length], [0, 1]);
});

test('resources: each opened kept, else given beside the source, else found, by name and hash; one missing or '
  + 'changed leaves the import without a source; a save keeps each by its hash', async () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  const main = enc('{"asset":{"version":"2.0"}}'), bin = enc('bin'), png = enc('png'), junk = enc('junk');
  const [hm, hb, hp] = [await hexOf(main), await hexOf(bin), await hexOf(png)];
  const p = params('m.gltf', hm, { keep: true });
  p.source.resources = [{ name: 'a.png', sha256: hp }, { name: 'z.bin', sha256: hb }];
  const want = { format: 'gltf', bytes: main, name: 'm.gltf', resources: { 'a.png': png, 'z.bin': bin } };
  // (importSources' `kept` is synchronous: the hashes worked out first.)
  const table = new Map<string, Uint8Array>([[hm, main], [hb, bin], [hp, png]]);
  const kept = (...have: Uint8Array[]) => (h: string) => (have.includes(table.get(h)!) ? table.get(h) : undefined);
  let notes: FileNote[] = [];
  const asked: string[] = [];
  const found = (b: Uint8Array | undefined) => async (r: { name: string }) => (asked.push(r.name), b);
  // All kept: nothing asked.
  assert.deepEqual(await importSources(kept(main, bin, png), undefined, notes, found(junk))(p), want);
  assert.deepEqual([asked, notes], [[], []]);
  // The source kept, a resource found by the fetcher; another given beside the source elsewhere wins over it.
  assert.deepEqual(await importSources(kept(main, bin), undefined, notes, async (r) => (asked.push(r.name),
    r.name === 'a.png' ? png : undefined))(p), want);
  assert.deepEqual(asked.splice(0), ['a.png']);
  const elsewhere = async () => ({ bytes: main, resources: { 'a.png': png, 'z.bin': bin } });
  assert.deepEqual(await importSources(undefined, elsewhere, notes, found(junk))(p), want);
  assert.deepEqual([asked, notes], [[], []]);
  // One missing: no source, nothing said; one changed: no source, said with both hashes.
  assert.equal(await importSources(kept(main, bin), undefined, notes, found(undefined))(p), undefined);
  assert.deepEqual(notes, []);
  assert.equal(await importSources(kept(main, bin), undefined, notes, found(junk))(p), undefined);
  assert.deepEqual(names(notes), [['load.sourceChanged', { name: 'a.png', sha256: hp, actual: await hexOf(junk) }]]);
  notes = [];
  // A save keeps the source and each resource by its own hash; one not at hand is noted by its name.
  const store = new PartStore(), fragments = new Fragments();
  fragments.set(await fragmentKey(p), await fragment(store, 'g'), 'a1');
  const tree: Optree = { version: 1, nextId: 2, records: [], nodes: [encodeImport('a1', p, 1)] };
  const saved = await saveFile(tree, fragments, store, { source: kept(main, bin, png) });
  assert.deepEqual(saved.blobs.filter((b) => b.kind === 'source').map((b) => [b.key, b.bytes]),
    [[hm, main], [hp, png], [hb, bin]]);
  assert.deepEqual(saved.notes, []);
  const short = await saveFile(tree, fragments, store, { source: kept(main, png) });
  assert.deepEqual(names(short.notes), [['save.noSource', { operation: 'a1', sha256: hb, resource: 'z.bin' }]]);
});
