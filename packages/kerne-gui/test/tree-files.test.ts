import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BINARY_EXTENSION, PACKED_EXTENSION, TEXT_EXTENSION } from '@ncotb/kerne-file';
import { baseName, BINARY, fileOf, PACKED, pageTitle, savedNames, TEXT, treeFiles } from '../src/tree-files.ts';

const f = (name: string) => ({ name });

test('tree files: the extensions are kerne-file\'s', () => {
  assert.deepEqual([PACKED, TEXT, BINARY], [PACKED_EXTENSION, TEXT_EXTENSION, BINARY_EXTENSION]);
});

test('tree files: a Load reads one packed file alone, or one text with its binary; anything else is nothing', () => {
  assert.deepEqual(treeFiles([f('a.kzip')]), { packed: f('a.kzip') });
  assert.deepEqual(treeFiles([f('a.kops')]), { text: f('a.kops') });
  assert.deepEqual(treeFiles([f('a.kscn'), f('a.kops')]), { text: f('a.kops'), binary: f('a.kscn') });
  // Other files picked with them are not ours to read.
  assert.deepEqual(treeFiles([f('notes.txt'), f('a.kzip')]), { packed: f('a.kzip') });
  assert.deepEqual(treeFiles([f('a.kops'), f('part.stp')]), { text: f('a.kops') });
  for (const bad of [[], ['part.stp'], ['a.kscn'], ['a.kzip', 'b.kzip'], ['a.kops', 'b.kops'],
    ['a.kops', 'a.kscn', 'b.kscn'], ['a.kzip', 'a.kops'], ['a.kzip', 'a.kscn'], ['a.kzip.bak'], ['kzip'],
    ['a.KZIP']]) {
    assert.equal(treeFiles(bad.map(f)), undefined, bad.join(' '));
  }
});

test('tree files: a Save\'s names by form; a name without our extension', () => {
  assert.deepEqual(savedNames('arm', 'packed'), ['arm.kzip']);
  assert.deepEqual(savedNames('arm', 'pair'), ['arm.kops', 'arm.kscn']);
  assert.deepEqual(['arm.kzip', 'arm.kops', 'arm.kscn', 'arm.v2.kzip', 'arm.stp', 'arm', '.kzip'].map(baseName),
    ['arm', 'arm', 'arm', 'arm.v2', 'arm.stp', 'arm', '']);
});

test('tree files: a session\'s file as a Save names it again, and the page\'s title', () => {
  assert.deepEqual(fileOf({ name: 'arm', form: 'pair' }), { name: 'arm', form: 'pair' });
  assert.deepEqual(fileOf({ name: 'arm', form: 'packed' }), { name: 'arm', form: 'packed' });
  assert.deepEqual(fileOf({ name: 'arm.kzip', key: 'file:1' }), { name: 'arm', form: 'packed' });
  assert.deepEqual(fileOf({ text: { name: 'arm.kops', key: 'file:2' }, binary: { name: 'b.kscn', key: 'file:3' } }),
    { name: 'arm', form: 'pair' });
  for (const none of [undefined, null, {}, { name: 7 }, { text: null }, { text: {} }, 'arm.kzip']) {
    assert.equal(fileOf(none), undefined);
  }
  assert.equal(pageTitle('kerne-gui', undefined, false), 'untitled - kerne-gui');
  assert.equal(pageTitle('kerne-gui', undefined, true), '* untitled - kerne-gui');
  assert.equal(pageTitle('kerne-gui', { name: 'arm.kzip', key: 'file:1' }, false), 'arm - kerne-gui');
  assert.equal(pageTitle('kerne-gui', { text: { name: 'arm.kops' } }, true), '* arm - kerne-gui');
  // (A file named by our extension alone has no name to show.)
  assert.equal(pageTitle('kerne-gui', { name: '.kzip' }, false), 'untitled - kerne-gui');
});
