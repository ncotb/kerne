// The dev server's API reference: the library packages' reference as `npm run api-docs` last generated it from this
// tree (scripts/api-docs.ts, into workdir/api-docs/), served at /api/, as a deploy publishes it beside the viewer.
// Where it hasn't been generated, a page saying how. Nothing outside its folder is served, symbolic links included.

import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const API_PREFIX = '/api/';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml',
  '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

/** The file a request path names below the reference's folder (a folder's index.html), or undefined if none. */
export function apiFile(root: string, urlPath: string): string | undefined {
  if (!urlPath.startsWith(API_PREFIX)) return undefined;
  let rel: string;
  try { rel = decodeURIComponent(urlPath.slice(API_PREFIX.length)); } catch { return undefined; }
  let top: string, real: string;
  try {
    top = fs.realpathSync(root);
    real = fs.realpathSync(path.resolve(top, rel));
    if (fs.statSync(real).isDirectory()) real = fs.realpathSync(path.join(real, 'index.html'));
  } catch { return undefined; }
  if ((real !== top && !real.startsWith(top + path.sep)) || !fs.statSync(real).isFile()) return undefined;
  return real;
}

export function apiMiddleware(root: string) {
  return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const urlPath = new URL(req.url ?? '/', 'http://x').pathname;
    if (urlPath === API_PREFIX.slice(0, -1)) return void res.writeHead(301, { location: API_PREFIX }).end();
    if (!urlPath.startsWith(API_PREFIX)) return next();
    if (!fs.existsSync(path.join(root, 'index.html'))) {
      return void res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        .end('No API reference generated: run npm run api-docs (scripts/api-docs.ts), then reload.\n');
    }
    const file = req.method === 'GET' || req.method === 'HEAD' ? apiFile(root, urlPath) : undefined;
    if (!file) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': fs.statSync(file).size, 'cache-control': 'no-cache' });
    if (req.method === 'HEAD') return void res.end();
    fs.createReadStream(file).pipe(res);
  };
}
