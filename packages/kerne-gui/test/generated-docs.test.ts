import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { folderFile, folderMiddleware } from '../server/generated-docs.ts';

test('the dev server\'s generated docs (/api/): files below the folder, a folder\'s index.html, nothing outside it',
  () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'api-'));
  try {
    const root = path.join(tmp, 'api');
    fs.mkdirSync(path.join(root, 'functions'), { recursive: true });
    fs.writeFileSync(path.join(root, 'index.html'), 'i');
    fs.writeFileSync(path.join(root, 'functions', 'a b.html'), 'a');
    fs.writeFileSync(path.join(tmp, 'secret.txt'), 's');
    fs.symlinkSync(path.join(tmp, 'secret.txt'), path.join(root, 'link.txt'));
    const real = fs.realpathSync(root);
    assert.equal(folderFile('/api/', root, '/api/'), path.join(real, 'index.html'));
    assert.equal(folderFile('/api/', root, '/api/functions/a%20b.html'), path.join(real, 'functions', 'a b.html'));
    for (const p of ['/api/../secret.txt', '/api/%2E%2E/secret.txt', '/api/link.txt', '/api/nope.html',
      '/api/%E0%A4%A', '/content/index.html', '/api/functions']) {
      assert.equal(folderFile('/api/', root, p), undefined, p);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the dev server\'s generated docs (/api/): not generated, said; other paths passed on; /api redirected', () => {
  const answer = (root: string, url: string) => {
    const got: { status?: number; headers?: Record<string, unknown>; body?: string; next?: boolean } = {};
    const res = {
      writeHead(s: number, h?: Record<string, unknown>) { got.status = s; got.headers = h; return this; },
      end(b?: string) { got.body = b; return this; },
    } as unknown as ServerResponse;
    folderMiddleware('/api/', root, 'npm run api-docs')({ url, method: 'GET' } as IncomingMessage, res, () => {
      got.next = true;
    });
    return got;
  };
  const none = path.join(os.tmpdir(), 'no-such-api-docs');
  assert.equal(answer(none, '/api/').status, 404);
  assert.deepEqual(answer(none, '/api/').headers, { 'content-type': 'text/plain; charset=utf-8' });
  assert.deepEqual(answer(none, '/content/x.stp'), { next: true });
  assert.deepEqual([answer(none, '/api').status, answer(none, '/api').headers], [301, { location: '/api/' }]);
});
