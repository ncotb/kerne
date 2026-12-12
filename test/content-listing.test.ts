import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { CONTENT_LISTING, contentListing, writeContentListing } from '../scripts/content-listing.ts';

test('content listing: the files the viewer opens below the root, sorted, links within it once, none outside', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'content-listing-')));
  const root = path.join(tmp, 'root');
  for (const d of ['b dir/deep', 'a', '.hidden']) fs.mkdirSync(path.join(root, d), { recursive: true });
  const put = (p: string, text = 'x') => fs.writeFileSync(path.join(root, p), text);
  put('z.STP', 'five!');
  put('b dir/deep/m.glb', 'glb');
  put('a/model.gltf');
  put('a/model.bin');
  put('a/tex.png');
  // A three.js scene (its `object`) listed; other JSON (a catalog, malformed) not.
  put('a/scene.json', '{"object":{"type":"Scene"}}');
  put('a/catalog.json', '{"models":[]}');
  put('a/broken.json', '{"object":');
  put('a/p.3mf');
  put('a/q.stpZ');
  put('notes.txt');
  put('.hidden/h.stp');
  put('a/.h.stp');
  fs.mkdirSync(path.join(tmp, 'outside'));
  fs.writeFileSync(path.join(tmp, 'outside', 'o.stp'), 'x');
  fs.symlinkSync(path.join(tmp, 'outside'), path.join(root, 'out'));
  fs.symlinkSync(path.join(tmp, 'outside', 'o.stp'), path.join(root, 'o.stp'));
  // (A loop: a's link back to the root, walked once.)
  fs.symlinkSync(root, path.join(root, 'a', 'up'));
  fs.symlinkSync(path.join(root, 'z.STP'), path.join(root, 'a', 'z-link.step'));
  const expected = [
    { path: 'a/model.gltf', size: 1 }, { path: 'a/p.3mf', size: 1 }, { path: 'a/q.stpZ', size: 1 },
    { path: 'a/scene.json', size: 27 }, { path: 'a/z-link.step', size: 5 }, { path: 'b dir/deep/m.glb', size: 3 },
    { path: 'z.STP', size: 5 }];
  try {
    assert.deepEqual(contentListing(root).files, expected);
    // Written into the root; written again, it doesn't list itself, and the bytes are the same.
    const w = writeContentListing(root);
    assert.deepEqual(w, { file: path.join(root, CONTENT_LISTING), count: expected.length });
    const bytes = fs.readFileSync(w.file);
    assert.deepEqual(JSON.parse(bytes.toString()), { files: expected });
    writeContentListing(root);
    assert.deepEqual(fs.readFileSync(w.file), bytes);
    assert.throws(() => contentListing(path.join(tmp, 'missing')), { code: 'ENOENT' });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
