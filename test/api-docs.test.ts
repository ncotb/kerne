import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { apiPage, entryPoints, NATIVE, sourceLinks } from '../scripts/api-docs.ts';

const repo = path.resolve(import.meta.dirname, '..');

test('api-docs: every library package\'s entry points, named as imported; not the viewer, not a pattern', () => {
  const e = entryPoints();
  const names = e.map((x) => x.name);
  for (const n of ['@ncotb/cad-scene', '@ncotb/cad-heal/options', '@ncotb/kerne-workers/web-worker',
    '@ncotb/tess-cache/browser', '@ncotb/step-schemas']) assert.ok(names.includes(n), n);
  assert.ok(!names.some((n) => n.startsWith('@ncotb/kerne-gui') || n.includes('*')));
  // (A condition map's Node entry.)
  assert.equal(e.find((x) => x.name === '@ncotb/kerne-workers')!.file, path.join(repo,
    'packages/kerne-workers/src/node.ts'));
  assert.ok(e.every((x) => fs.existsSync(x.file)));
  assert.equal(new Set(names).size, names.length);
});

test('api-docs: a source link resolves only to a line of a file in the checkout', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-docs-'));
  try {
    const at = (p: string) => `<a href="https://github.com/ncotb/kerne/blob/main/${p}">x</a>`;
    fs.mkdirSync(path.join(dir, 'functions'));
    fs.writeFileSync(path.join(dir, 'functions/a.html'), at('packages/cad-scene/src/sub-scene.ts#L1')
      + at('cad-scene/src/sub-scene.ts#L1') + at('packages/cad-scene/src/sub-scene.ts#L100000'));
    assert.deepEqual(sourceLinks(dir).map((l) => l.ok), [true, false, false]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('api-docs: each library package\'s README links its page in the deployed reference', () => {
  for (const e of entryPoints().filter((x) => !x.name.slice('@ncotb/'.length).includes('/'))) {
    const readme = fs.readFileSync(path.join(path.dirname(path.dirname(e.file)), 'README.md'), 'utf8');
    assert.ok(readme.includes(`](https://ncotb.github.io/kerne/${apiPage(e.name)})`), e.name);
  }
  assert.equal(apiPage('@ncotb/cad-heal/options'), 'api/modules/_ncotb_cad-heal_options.html');
});

test('api-docs: the C and C++ reference reads the headers of exactly the packages whose pages link it, '
  + 'each with headers',
  () => {
    const doxyfile = fs.readFileSync(path.join(repo, 'scripts/api-docs/Doxyfile'), 'utf8');
    const input = doxyfile.match(/^INPUT\s*=((?:.*\\\n)*.*)$/m)![1]!.split(/[\s\\]+/).filter(Boolean);
    const packages = input.map((i) => i.match(/^\$\(KERNE_ROOT\)\/packages\/([^/]+)\//)?.[1]).filter(Boolean);
    assert.deepEqual(packages.sort(), Object.keys(NATIVE).sort());
    for (const i of input) {
      const dir = i.replace('$(KERNE_ROOT)', repo);
      assert.ok(fs.existsSync(dir), dir);
      if (!dir.endsWith('.dox')) assert.ok(fs.readdirSync(dir).some((f) => f.endsWith('.h')), `${dir}: no headers`);
    }
  });
