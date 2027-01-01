// A fragment as bytes and back (fragment-bytes.ts), the part store's entries as bytes and back (part-store.ts), and
// the problems either reads (fragment-codes.ts). Built from cad-scene's placedScene: parts a and b, each with a file
// mesh, b's export slot its file mesh; here b given a second file mesh in its rendering slot, a a mesh of its own
// (not a file's) in its analysis slot, and a third part with cad-brep's box as its B-rep.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coded, type Mesh, type Part, type Scene } from '@ncotb/cad-scene';
import { BrepBuilder } from '../../cad-brep/src/index.ts';
import { box } from '../../cad-brep/test/models.ts';
import { placedScene } from '../../cad-scene/test/unplaced.ts';
import { decodeBlob, decodeEntry, encodeBlob, entryBytes, type Fragment, fragmentBytes, fragmentFrom, fragmentProblem,
  FRAGMENT_PROBLEM_MESSAGES, isFragmentProblem, PartStore } from '../src/index.ts';

const boxModel = () => {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: box(b), sense: true }] }) });
  return b.finish();
};

/** The fragment described above, its parts put in `store`; and a's mesh of its own, which bytes leave out. */
async function built(store: PartStore): Promise<{ fragment: Fragment; own: Mesh }> {
  const s = placedScene();
  const b = s.parts[1]!, first = b.meshesFromFile![0]!;
  const moved = structuredClone(first);
  moved.origin = [5, 0, 0];
  b.meshesFromFile!.push(moved);
  b.meshForRendering = moved;
  const own = structuredClone(s.parts[0]!.meshesFromFile![0]!);
  s.parts[0]!.meshForAnalysis = own;
  const boxed: Part = { name: 'box', sources: [{ format: 'step', id: 40 }], properties: {}, origin: [1, 2, 3],
    closed: true, brep: { model: boxModel(), healMs: 5 } };
  s.parts.push(boxed);
  s.diagnostics.push(coded('warning', 'import.noLengthUnit', {}));
  s.nextId = 99;
  const partKeys: string[] = [];
  for (let i = 0; i < s.parts.length; i++) {
    const { part, key } = await store.put(s.parts[i]!);
    s.parts[i] = part;
    partKeys.push(key);
  }
  return { fragment: { scene: s, partKeys, unhealed: [] }, own };
}

/** The scene with a's own mesh left out, as bytes keep it. */
const kept = (s: Scene): Scene => {
  const { meshForAnalysis: _, ...a } = s.parts[0]!;
  return { ...s, parts: [a as Part, ...s.parts.slice(1)] };
};

test('a fragment as bytes and back: whole, its file slots the stored meshes, other slot meshes left out', async () => {
  const store = new PartStore();
  const { fragment } = await built(store);
  const bytes = fragmentBytes(fragment);
  // The same fragment, the same bytes; built again, the same bytes.
  assert.deepEqual(fragmentBytes(fragment), bytes);
  assert.deepEqual(fragmentBytes((await built(new PartStore())).fragment), bytes);
  const back = fragmentFrom(bytes, store);
  assert.ok(!isFragmentProblem(back));
  assert.deepEqual(back.partKeys, fragment.partKeys);
  assert.deepEqual(back.scene, kept(fragment.scene));
  // b's rendering slot its second stored file mesh, its export slot its first; a's analysis slot gone.
  const stored = store.get(fragment.partKeys[1]!)!;
  assert.equal(back.scene.parts[1]!.meshForRendering, stored.meshesFromFile![1]);
  assert.equal(back.scene.parts[1]!.meshForExport, stored.meshesFromFile![0]);
  assert.equal(back.scene.parts[0]!.meshForAnalysis, undefined);
  // The box's B-rep the store's, its wall time not kept; the diagnostics and nextId kept.
  assert.equal(back.scene.parts[2]!.brep, store.get(fragment.partKeys[2]!)!.brep);
  assert.equal(back.scene.parts[2]!.brep!.healMs, undefined);
  assert.deepEqual([back.scene.nextId, back.scene.diagnostics.map((d) => d.code)], [99, ['import.noLengthUnit']]);
  // Unhealed parts kept; none, left out of the bytes.
  assert.equal('unhealed' in (decodeBlob(bytes) as object), false);
  const some = fragmentFrom(fragmentBytes({ ...fragment, unhealed: [0, 2] }), store);
  assert.ok(!isFragmentProblem(some));
  assert.deepEqual(some.unhealed, [0, 2]);
  assert.deepEqual(back.unhealed, []);
  // Keys for every part, or a caller's bug.
  assert.throws(() => fragmentBytes({ ...fragment, partKeys: fragment.partKeys.slice(1) }), RangeError);
});

test('the store\'s entries as bytes and back: into another store (verified or not), the fragment read from it',
  async () => {
  const store = new PartStore();
  const { fragment } = await built(store);
  const other = new PartStore();
  for (const key of store.keys()) {
    const bytes = store.entry(key)!;
    assert.deepEqual(bytes, entryBytes(store.get(key)!));
    const g = await other.load(key, bytes, { verify: true });
    assert.ok(!isFragmentProblem(g));
    // Read back, the same bytes.
    assert.deepEqual(other.entry(key), bytes);
  }
  assert.deepEqual([other.size, other.bytes, [...other.keys()]], [store.size, store.bytes, [...store.keys()]]);
  const back = fragmentFrom(fragmentBytes(fragment), other);
  assert.ok(!isFragmentProblem(back));
  assert.deepEqual(back.scene, kept(fragment.scene));
  // The box's model opened from its bytes: its buffer the same bytes.
  assert.deepEqual(new Uint8Array(back.scene.parts[2]!.brep!.model.buffer),
    new Uint8Array(fragment.scene.parts[2]!.brep!.model.buffer));
  // A key held already keeps what it holds.
  const key = fragment.partKeys[0]!, had = other.get(key), sized = [other.size, other.bytes];
  assert.equal(await other.load(key, store.entry(fragment.partKeys[1]!)!), had);
  assert.deepEqual([other.get(key), other.size, other.bytes], [had, ...sized]);
  assert.equal(store.entry('nothing'), undefined);
});

test('problems: bytes not a fragment\'s or an entry\'s, a part not in the store, a key its bytes don\'t hash to',
  async () => {
  const store = new PartStore();
  const { fragment } = await built(store);
  const bytes = fragmentBytes(fragment);
  const data = (r: unknown) => (isFragmentProblem(r) ? [r.code, r.data] : r);
  assert.deepEqual(data(fragmentFrom(bytes, new PartStore())), ['fragment.partMissing',
    { part: 0, key: fragment.partKeys[0] }]);
  assert.deepEqual(data(fragmentFrom(new Uint8Array(16), store)), ['fragment.badBytes',
    { what: 'fragment', fault: 'magic' }]);
  assert.deepEqual(data(fragmentFrom(bytes.subarray(0, bytes.length - 8), store)), ['fragment.badBytes',
    { what: 'fragment', fault: 'truncated' }]);
  assert.deepEqual(data(fragmentFrom(encodeBlob({ version: 2, scene: {}, parts: [] }), store)),
    ['fragment.badBytes', { what: 'fragment', fault: 'version' }]);
  for (const v of [{ version: 1 }, { version: 1, scene: {}, parts: [{ key: 'k' }] },
    { version: 1, scene: {}, parts: [{ part: {}, key: fragment.partKeys[1], slots: { meshForRendering: 5 } }] },
    { version: 1, scene: {}, parts: [{ part: {}, key: fragment.partKeys[1], slots: { nowhere: 0 } }] },
    { version: 1, scene: {}, parts: [], unhealed: [0] },
    { version: 1, scene: {}, parts: [{ part: {}, key: fragment.partKeys[1] }, { part: {}, key: fragment.partKeys[1] }],
      unhealed: [1, 0] },
    ...ledgers().map((ledger) => ({ version: 1, scene: {}, parts: [], ledger }))]) {
    assert.deepEqual(data(fragmentFrom(encodeBlob(v), store)), ['fragment.badBytes',
      { what: 'fragment', fault: 'shape' }], JSON.stringify(v));
  }
  // Entries.
  const entry = store.entry(fragment.partKeys[2]!)!;
  assert.deepEqual(data(decodeEntry(new Uint8Array(16))), ['fragment.badBytes', { what: 'entry', fault: 'magic' }]);
  assert.deepEqual(data(decodeEntry(encodeBlob({ origin: [0, 0] }))), ['fragment.badBytes',
    { what: 'entry', fault: 'shape' }]);
  assert.deepEqual(data(decodeEntry(encodeBlob({ origin: [0, 0, 0], brep: { model: 'x' } }))),
    ['fragment.badBytes', { what: 'entry', fault: 'shape' }]);
  assert.deepEqual(data(decodeEntry(encodeBlob({ origin: [0, 0, 0], brep: { model: new Uint8Array(64) } }))),
    ['fragment.badBytes', { what: 'entry', fault: 'model' }]);
  const model = new Uint8Array(fragment.scene.parts[2]!.brep!.model.buffer);
  assert.deepEqual(data(decodeEntry(encodeBlob({ origin: [0, 0, 0], brep: { model,
    analysis: new Uint8Array(64) } }))), ['fragment.badBytes', { what: 'entry', fault: 'analysis' }]);
  assert.deepEqual(data(decodeEntry(encodeBlob({ origin: [0, 0, 0], brep: { model, analysis: 'x' } }))),
    ['fragment.badBytes', { what: 'entry', fault: 'shape' }]);
  const other = new PartStore();
  const r = await other.load('ab'.repeat(32), entry, { verify: true });
  assert.ok(isFragmentProblem(r, 'fragment.keyMismatch'));
  assert.deepEqual([r.data.key, r.data.actual], ['ab'.repeat(32), fragment.partKeys[2]]);
  assert.equal(other.size, 0);
  // Unverified, taken under the key given.
  assert.ok(!isFragmentProblem(await other.load('ab'.repeat(32), entry)));
  assert.equal(other.size, 1);
  assert.deepEqual(data(await other.load('cd'.repeat(32), new Uint8Array(16))), ['fragment.badBytes',
    { what: 'entry', fault: 'magic' }]);
  assert.equal(other.size, 1);
});

test('fragment problems: the guard tests the code against the table; each message from its data', () => {
  const p = fragmentProblem('fragment.partMissing', { part: 3, key: 'k' });
  assert.ok(isFragmentProblem(p) && isFragmentProblem(p, 'fragment.partMissing'));
  assert.ok(!isFragmentProblem(p, 'fragment.badBytes'));
  for (const x of [undefined, null, {}, { code: 'file.entry' }, { code: 3 }, { code: 'toString' }]) {
    assert.ok(!isFragmentProblem(x), JSON.stringify(x));
  }
  // (The builders' own words.)
  assert.equal(p.message, 'part 3\'s geometry k isn\'t in the store');
  assert.equal(FRAGMENT_PROBLEM_MESSAGES['fragment.badBytes']({ what: 'entry', fault: 'model' }),
    'a part entry that can\'t be read: a B-rep model that doesn\'t open');
  assert.equal(fragmentProblem('fragment.keyMismatch', { key: 'a', actual: 'b' }).message,
    'a part entry given as a hashes to b');
});

/** A ledger report, and the ones fragmentFrom refuses: each a part of it not what it must be. */
const LEDGER = { carried: [{ tier: 'path', numbers: Int32Array.of(2, 5) }], lost: Int32Array.of(3, 4),
  candidateAt: Int32Array.of(0, 1, 1), candidates: Int32Array.of(7) };
function ledgers(): unknown[] {
  return [[], { ...LEDGER, carried: {} }, { ...LEDGER, carried: [{ tier: 1, numbers: Int32Array.of(2) }] },
    { ...LEDGER, carried: [{ tier: 'path', numbers: [2] }] }, { ...LEDGER, lost: [3, 4] },
    { ...LEDGER, candidateAt: Int32Array.of(0, 1) }, { ...LEDGER, candidateAt: Int32Array.of(0, 1, 2) },
    { ...LEDGER, candidates: Float64Array.of(7) }];
}

test('a fragment\'s ledger report as bytes and back; none where it has none', async () => {
  const store = new PartStore();
  const { fragment } = await built(store);
  assert.equal('ledger' in (fragmentFrom(fragmentBytes(fragment), store) as Fragment), false);
  const back = fragmentFrom(fragmentBytes({ ...fragment, ledger: LEDGER }), store) as Fragment;
  assert.deepEqual(back.ledger, LEDGER);
  // With no candidates at all: offsets empty.
  const bare = { ...LEDGER, candidateAt: new Int32Array(0), candidates: new Int32Array(0) };
  assert.deepEqual((fragmentFrom(fragmentBytes({ ...fragment, ledger: bare }), store) as Fragment).ledger, bare);
});
