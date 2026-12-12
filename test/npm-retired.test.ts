import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { retiredPackages, retiredProblems, retiredSteps } from '../scripts/npm-retired.ts';

const repo = path.resolve(import.meta.dirname, '..');

test('a package on npm neither published nor retired stops the release; one renamed and retired does not', () => {
  const p = retiredProblems(['@s/b', '@s/old', '@s/gone', '@s/a', '@s/lost'], ['@s/a', '@s/b', '@s/new'],
    { '@s/old': 'renamed @s/new', '@s/gone': 'removed' });
  assert.deepEqual(p, { stray: ['@s/lost'], both: [], empty: [] });
});

test('strays are listed sorted, each once', () => {
  assert.deepEqual(retiredProblems(['@s/z', '@s/a', '@s/m'], [], {}).stray, ['@s/a', '@s/m', '@s/z']);
});

test('nothing on npm, or only what the workspace publishes: no problems', () => {
  const none = { stray: [], both: [], empty: [] };
  assert.deepEqual(retiredProblems([], ['@s/a'], {}), none);
  assert.deepEqual(retiredProblems(['@s/a'], ['@s/a'], {}), none);
  // Retired but never published: not a problem.
  assert.deepEqual(retiredProblems(['@s/a'], ['@s/a'], { '@s/never': 'removed' }), none);
});

test('a package both published and retired, and a retired one without a message, stop the release', () => {
  const p = retiredProblems([], ['@s/b', '@s/a'], { '@s/b': 'renamed @s/c', '@s/a': 'x', '@s/e': '', '@s/d': '  ' });
  assert.deepEqual(p.both, ['@s/a', '@s/b']);
  assert.deepEqual(p.empty, ['@s/d', '@s/e']);
});

test('each retired package: deprecated, deprecated already, or never on npm; sorted by name', () => {
  const steps = retiredSteps(['@s/c', '@s/a', '@s/b'], { '@s/c': 'gone', '@s/b': 'renamed @s/x', '@s/a': 'removed',
    '@s/d': 'merged into @s/y' }, { '@s/a': 'removed', '@s/b': 'an older message' });
  assert.deepEqual(steps, [
    { name: '@s/a', message: 'removed', action: 'done' },
    { name: '@s/b', message: 'renamed @s/x', action: 'deprecate' },
    { name: '@s/c', message: 'gone', action: 'deprecate' },
    { name: '@s/d', message: 'merged into @s/y', action: 'notOnNpm' },
  ]);
});

test('a message is used as committed, as npm compares it', () => {
  assert.deepEqual(retiredSteps(['@s/a'], { '@s/a': 'removed ' }, { '@s/a': 'removed ' }),
    [{ name: '@s/a', message: 'removed ', action: 'done' }]);
});

test('the committed list: scoped names, messages given, none still in the workspace', () => {
  const retired = retiredPackages();
  assert.equal(typeof retired, 'object');
  for (const [name, message] of Object.entries(retired)) {
    assert.match(name, /^@ncotb\/[a-z0-9-]+$/);
    assert.equal(typeof message, 'string');
  }
  const workspace = fs.readdirSync(path.join(repo, 'packages')).map((d) => path.join(repo, 'packages', d,
    'package.json')).filter((f) => fs.existsSync(f)).map((f) => (JSON.parse(fs.readFileSync(f, 'utf8')) as
    { name: string }).name);
  assert.ok(workspace.includes('@ncotb/cad-scene'));
  const p = retiredProblems([], workspace, retired);
  assert.deepEqual([p.both, p.empty], [[], []]);
});
