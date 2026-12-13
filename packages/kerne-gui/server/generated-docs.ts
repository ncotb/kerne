// The dev server's generated documentation, as the scripts last made it from this tree into workdir/ and a deploy
// publishes it beside the viewer: the libraries' API reference at /api/ (`npm run api-docs`, scripts/api-docs.ts) and
// the Markdown documents as PDFs at /pdf/ (`npm run docs-pdf`, scripts/docs-pdf.ts). Where one hasn't been made, a
// page saying how. Nothing outside its folder is served, symbolic links included.

import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml',
  '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
};

/** The file a request path names below `prefix`'s folder (a folder's index.html), or undefined if none. */
export function folderFile(prefix: string, root: string, urlPath: string): string | undefined {
  if (!urlPath.startsWith(prefix)) return undefined;
  let rel: string;
  try { rel = decodeURIComponent(urlPath.slice(prefix.length)); } catch { return undefined; }
  let top: string, real: string;
  try {
    top = fs.realpathSync(root);
    real = fs.realpathSync(path.resolve(top, rel));
    if (fs.statSync(real).isDirectory()) real = fs.realpathSync(path.join(real, 'index.html'));
  } catch { return undefined; }
  if ((real !== top && !real.startsWith(top + path.sep)) || !fs.statSync(real).isFile()) return undefined;
  return real;
}

/** `root` served at `prefix` (`/api/`), `make` the command that makes it, said where it hasn't been made. */
export function folderMiddleware(prefix: string, root: string, make: string) {
  return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const urlPath = new URL(req.url ?? '/', 'http://x').pathname;
    if (urlPath === prefix.slice(0, -1)) return void res.writeHead(301, { location: prefix }).end();
    if (!urlPath.startsWith(prefix)) return next();
    if (!fs.existsSync(path.join(root, 'index.html'))) {
      return void res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        .end(`Not generated: run ${make}, then reload.\n`);
    }
    const file = req.method === 'GET' || req.method === 'HEAD' ? folderFile(prefix, root, urlPath) : undefined;
    if (!file) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': fs.statSync(file).size, 'cache-control': 'no-cache' });
    if (req.method === 'HEAD') return void res.end();
    fs.createReadStream(file).pipe(res);
  };
}

/** Both, from the repository's workdir/. */
export function generatedDocs(repo: string) {
  const api = folderMiddleware('/api/', path.join(repo, 'workdir/api-docs'), 'npm run api-docs');
  const pdf = folderMiddleware('/pdf/', path.join(repo, 'workdir/docs-pdf'), 'npm run docs-pdf');
  return (req: IncomingMessage, res: ServerResponse, next: () => void) => api(req, res, () => pdf(req, res, next));
}
