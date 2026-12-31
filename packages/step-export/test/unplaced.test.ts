// Definitions placed nowhere are skipped: the file for a scene with a part and a component placed nowhere is the
// file for the scene without them, byte for byte, and nothing is said of them (cad-scene's test/unplaced.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Diagnostic, Scene } from '@ncotb/cad-scene';
import { exportStep } from '../src/index.ts';
import { unplacedPair } from '../../cad-scene/test/unplaced.ts';

const bytes = (chunks: Iterable<Uint8Array>) => {
  const list = [...chunks], out = new Uint8Array(list.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of list) { out.set(c, at); at += c.length; }
  return out;
};
const codes = (ds: Diagnostic[]) => ds.map((d) => d.code);

for (const schema of ['ap242', 'ap214'] as const) {
  test(`STEP (${schema}): placed nowhere, written nowhere and no id moved`, () => {
    const write = (s: Scene) => {
      const r = exportStep(s, { schema, meshes: true });
      const b = bytes(r.chunks);
      return { b, codes: codes(r.diagnostics) };
    };
    const { placed, unplaced } = unplacedPair();
    const p = write(placed), u = write(unplaced);
    assert.ok(p.b.length > 0);
    assert.deepEqual(u.codes, p.codes);
    assert.equal(Buffer.from(u.b).equals(Buffer.from(p.b)), true);
  });
}
