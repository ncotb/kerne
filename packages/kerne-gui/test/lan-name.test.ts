import assert from 'node:assert/strict';
import test from 'node:test';
import { mdnsName } from '../server/lan-name.ts';

test('lan-name: a host name as its .local name: macOS\'s as it is, another\'s first label', () => {
  assert.equal(mdnsName('mvmba.local'), 'mvmba.local');
  assert.equal(mdnsName('studio'), 'studio.local');
  assert.equal(mdnsName('box.example.org'), 'box.local');
});
