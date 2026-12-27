// A content root's listing, content-listing.json in the root itself (kerne-cli's content-listing.ts makes it): the
// servers only serve it as a file; run this again after the files change.
//
//   node scripts/content-listing.ts [<dir>]   (default test_corpus/; npm run content-listing)

import path from 'node:path';
import { writeContentListing } from '../packages/kerne-cli/src/content-listing.ts';

export { CONTENT_LISTING, contentListing, writeContentListing } from '../packages/kerne-cli/src/content-listing.ts';

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length > 1 || args.some((a) => a.startsWith('-'))) {
    console.error('usage: node scripts/content-listing.ts [<dir>]   (default test_corpus/)');
    process.exit(2);
  }
  const root = path.resolve(args[0] ?? path.join(import.meta.dirname, '..', 'test_corpus'));
  const { file, count } = writeContentListing(root);
  console.log(`${file}: ${count} files`);
}
