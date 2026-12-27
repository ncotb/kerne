// serve's roots: the directories clients open files from (--root), listed as a content root is (content-listing.ts),
// and paths in them checked segment by segment, so no path a client sends reaches outside its root.

import fs from 'node:fs';
import path from 'node:path';
import { inside } from '../content-listing.ts';

/**
 * Whether a path a client names is a content path: segments between '/', none empty, '.' or '..', none starting
 * with '.', none holding a backslash or a NUL.
 */
export function contentPath(p: string): boolean {
  if (!p) return false;
  for (const seg of p.split('/')) {
    if (!seg || seg.startsWith('.') || seg.includes('\\') || seg.includes('\u0000')) return false;
  }
  return true;
}

/**
 * The file a root and a content path name, on disk: undefined where the path isn't a content path, or the file
 * (its links followed) isn't a file inside the root.
 */
export function resolveInRoot(root: string, p: string): string | undefined {
  if (!contentPath(p)) return undefined;
  let top: string, real: string;
  try {
    top = fs.realpathSync(root);
    real = fs.realpathSync(path.join(top, p.split('/').join(path.sep)));
  } catch {
    return undefined;
  }
  if (!inside(top, real)) return undefined;
  try {
    return fs.statSync(real).isFile() ? real : undefined;
  } catch {
    return undefined;
  }
}
