// Definitions placed nowhere are skipped: the file for a scene with a part and a component placed nowhere is the
// file for the scene without them, byte for byte, and nothing is said of them (cad-scene's test/unplaced.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportView, type Diagnostic, type Scene } from '@ncotb/cad-scene';
import { glb } from '../src/index.ts';
import { unplacedPair } from '../../cad-scene/test/unplaced.ts';

const bytes = (chunks: Iterable<Uint8Array>) => {
  const list = [...chunks], out = new Uint8Array(list.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of list) { out.set(c, at); at += c.length; }
  return out;
};
const codes = (ds: Diagnostic[]) => ds.map((d) => d.code);

// (Bare: part b without a mesh, written as a node without one.)
for (const [extras, bare] of [[false, false], [true, false], [true, true]] as const) {
  test(`glTF (extras ${extras}, bare ${bare}): placed nowhere, written nowhere and no number moved`, async () => {
    const write = async (s: Scene) => {
      if (bare) delete s.parts.find((p) => p.name === 'b')!.meshForExport;
      const r = await glb(s, exportView(s, { bare }), { extras, compression: 'none' });
      return { b: r.bytes, codes: codes(r.diagnostics) };
    };
    const { placed, unplaced } = unplacedPair();
    const p = await write(placed), u = await write(unplaced);
    assert.ok(p.b.length > 0);
    assert.deepEqual(u.codes, p.codes);
    assert.equal(Buffer.from(u.b).equals(Buffer.from(p.b)), true);
  });
}
