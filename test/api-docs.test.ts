import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { apiPage, docGaps, DOCS_PENDING, entryPoints, NATIVE, packageOf, sourceLinks, undocumented }
  from '../scripts/api-docs.ts';

const repo = path.resolve(import.meta.dirname, '..');

test('api-docs: every library package\'s entry points, named as imported; not the viewer, not a pattern', () => {
  const e = entryPoints();
  const names = e.map((x) => x.name);
  for (const n of ['@ncotb/cad-scene', '@ncotb/cad-heal/options', '@ncotb/kerne-workers/web-worker',
    '@ncotb/tess-cache/browser', '@ncotb/step-schemas']) assert.ok(names.includes(n), n);
  assert.ok(!names.some((n) => n === '@ncotb/kerne-gui' || n.startsWith('@ncotb/kerne-gui/') ||
    n.includes('*')));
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

// (TypeDoc over every entry point: about 15 s.)
test('api-docs: every exported name and member has a doc comment, but in the packages DOCS_PENDING names, each '
  + 'with gaps left', { timeout: 300_000 }, async () => {
  const gaps = await docGaps();
  const outside = gaps.filter((g) => !(packageOf(g.file) in DOCS_PENDING)).map((g) => `${g.file} ${g.name}`);
  assert.deepEqual(outside, [], 'document them (CLAUDE.md, Comments)');
  // (A package filled leaves the list, so its gaps can't come back unnoticed.)
  for (const p of Object.keys(DOCS_PENDING)) {
    assert.ok(gaps.some((g) => packageOf(g.file) === p), `${p} has no gaps left: take it out of DOCS_PENDING`);
  }
});

test('api-docs: undocumented finds names, members and object types\' members without comments, each once, not '
  + 'inherited ones or constructors', () => {
  const c = { summary: [{ text: 'Says.' }] };
  const at = (line: number) => [{ fileName: 'packages/p/src/a.ts', line }];
  const project = { children: [{ name: 'm', kind: 2, children: [
    { name: 'f', kind: 64, sources: at(1), signatures: [{ name: 'f', kind: 4096, comment: c }] },
    { name: 'g', kind: 64, sources: at(2), signatures: [{ name: 'g', kind: 4096 }] },
    { name: 'I', kind: 256, sources: at(3), comment: c, children: [
      { name: 'a', kind: 1024, sources: at(4), comment: c }, { name: 'b', kind: 1024, sources: at(5) },
      { name: 'c', kind: 1024, sources: at(6), inheritedFrom: {} }] },
    { name: 'K', kind: 128, sources: at(7), comment: c, children: [{ name: 'constructor', kind: 512, sources: at(8) },
      { name: 'get', kind: 262144, sources: at(9), getSignature: { name: 'get', kind: 524288, comment: c } },
      { name: 'run', kind: 2048, sources: at(10), signatures: [{ name: 'run', kind: 4096 }] }] },
    { name: 'T', kind: 2097152, sources: at(11), type: { type: 'reflection', declaration: { children: [
      { name: 'x', kind: 1024, sources: at(12) }] } } },
    { name: 'V', kind: 32, sources: at(13), comment: { summary: [{ text: ' ' }] } },
  ] }, { name: 'm2', kind: 2, children: [{ name: 'g', kind: 64, sources: at(2), signatures: [] },
    { name: 'f', kind: 4194304, sources: at(14) }] }] };
  assert.deepEqual(undocumented(project).map((g) => g.name), ['g', 'I.b', 'K.run', 'T', 'T.x', 'V']);
  assert.equal(packageOf('packages/p/src/a.ts'), 'p');
});
