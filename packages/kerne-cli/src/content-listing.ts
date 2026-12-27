// A content root's listing, content-listing.json in the root itself: every file below it a model's importer opens
// (@ncotb/importers' formatOf), so the viewer's Load Demo or URL... lists them below the demo models (kerne-gui's
// demo.ts) wherever the root is served beside the page, and `kerne-cli serve` lists its roots (GET /roots). Names
// starting with '.' left out, symbolic links followed only within the root and each directory once; the listing
// itself never listed. Sorted by path, so the same files give the same bytes.

import fs from 'node:fs';
import path from 'node:path';
import { formatOf } from '@ncotb/importers';

/** The listing's file name, in the root it lists. */
export const CONTENT_LISTING = 'content-listing.json';

/** Whether a real path lies below a real directory (which may be the filesystem's root, ending in the separator). */
export const inside = (top: string, real: string): boolean =>
  real !== top && real.startsWith(top.endsWith(path.sep) ? top : top + path.sep);

type Listing = { files: { path: string; size: number }[] };
const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** The files below `root` the viewer opens: their paths within it ('/' between names) and sizes, sorted by path. */
export function contentListing(root: string): Listing {
  const files: { path: string; size: number }[] = [];
  const top = fs.realpathSync(root);
  const seen = new Set<string>([top]);
  const walk = (dir: string, rel: string[]) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || (!rel.length && e.name === CONTENT_LISTING)) continue;
      let real: string, stat: fs.Stats;
      try {
        real = fs.realpathSync(path.join(dir, e.name));
        stat = fs.statSync(real);
      } catch { continue; }
      if (!inside(top, real)) continue;
      if (stat.isDirectory()) {
        if (seen.has(real)) continue;
        seen.add(real);
        walk(real, [...rel, e.name]);
        continue;
      }
      const format = stat.isFile() ? formatOf(e.name) : undefined;
      if (format) {
        files.push({ path: [...rel, e.name].join('/'), size: stat.size });
      }
    }
  };
  walk(top, []);
  files.sort(byPath);
  return { files };
}

/**
 * contentListing without blocking: each directory read and each file looked at a step of its own, so a server
 * answering other requests meanwhile isn't held up by a large root. The same files in the same order.
 */
export async function contentListingAsync(root: string): Promise<Listing> {
  const files: { path: string; size: number }[] = [];
  const top = await fs.promises.realpath(root);
  const seen = new Set<string>([top]);
  const walk = async (dir: string, rel: string[]): Promise<void> => {
    let entries: fs.Dirent[];
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || (!rel.length && e.name === CONTENT_LISTING)) continue;
      let real: string, stat: fs.Stats;
      try {
        real = await fs.promises.realpath(path.join(dir, e.name));
        stat = await fs.promises.stat(real);
      } catch { continue; }
      if (!inside(top, real)) continue;
      if (stat.isDirectory()) {
        if (seen.has(real)) continue;
        seen.add(real);
        await walk(real, [...rel, e.name]);
        continue;
      }
      if (stat.isFile() && formatOf(e.name)) files.push({ path: [...rel, e.name].join('/'), size: stat.size });
    }
  };
  await walk(top, []);
  files.sort(byPath);
  return { files };
}

/** Writes `root`'s listing into it; returns the file written and how many files it lists. */
export function writeContentListing(root: string): { file: string; count: number } {
  const listing = contentListing(root);
  const file = path.join(root, CONTENT_LISTING);
  fs.writeFileSync(file, `${JSON.stringify(listing, null, 1)}\n`);
  return { file, count: listing.files.length };
}
