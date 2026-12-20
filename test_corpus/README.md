# Test corpus

`third_party.txt` lists 517 real-world Part 21 files (421 MB, 4.9 M instances), one per line, by path relative to `third_party/`. The files themselves aren't in this repository: `third_party/` is git-ignored except for `pull.sh`.

| Files | Under `third_party/` | Source |
|---|---|---|
| 438 | `gkv311-opencascade-dataset/` | OCCT's test data set (https://github.com/gkv311/opencascade-dataset), including the `bug*` files and `step/Median_cx-fs01_bicycle.stp` |
| 60 | `nist-pmi-models/` | NIST MBE PMI validation and conformance models (CTC, FTC, D2MI; AP203 and AP242), eight zip packages from https://www.nist.gov/ctl/smart-connected-systems-division/smart-connected-manufacturing-systems-group/mbe-pmi-0 |
| 19 | `occt-import-js/` | test files of https://github.com/kovacsv/occt-import-js (`test/testfiles/`) |

## Hosted demo models

`demos/pull.sh` (runnable from any directory) fetches the models of the mcad-step dataset (https://huggingface.co/datasets/ncotb/mcad-step) into `demos/`, or brings them up to date: each `<name>.stpZ` checked against the dataset's `SHA256SUMS`, with its `ATTRIBUTION.md` (each model's title, author, source and license); `DEMOS_REV=<revision>` for another than `main`. 46 models, about 160 MB; no account needed. Each file is the source as published, gzipped, with a comment after `HEADER;` giving its title, author, source, license and how to ask for a takedown. `demos/` is git-ignored except for `pull.sh`.

`npm run content-listing` writes `content-listing.json` here (git-ignored): every file below this directory the viewer opens, which its Load Demo or URL... lists below the demo models when the dev server serves this directory as its content root. Run it again after fetching or adding files.

`demos.txt` lists them for the corpus checks (by path relative to `third_party/`, as `third_party.txt`), but for NIST's PMI parts, which `third_party.txt` already has. `scripts/mcad-step.ts` prepares the dataset from a table of the models (their sources, authors, licenses and rights checks); the table and the sources are kept outside the repository. `scripts/mcad-catalog.ts` writes its `catalog.json` (each model's files, sizes, hashes, schema, parts, faces, triangles at each profile) and `previews/` (a transparent picture of each), which the viewer's demo picker reads; a model whose row says yes in the table's optional `disabled` column stays in the dataset but isn't offered. `scripts/mcad-upload.ts` does both and uploads what changed as one commit (listing the changes without `--upload`; a write token from `hf auth login`). `scripts/mcad-sync.ts` starts from STEP files put in `demos/`: a new export of a model the table has replaces its file, a model it hasn't gets a row for you to fill in (title, author, source, license, `include`), then it runs `mcad-upload.ts`'s steps (in `workdir/mcad-step/`, seeded with the host's catalog and pictures so they're reused), and once the host has everything, puts the published `.stpZ` in `demos/` and in the table in place of the STEP files, which it leaves for you to remove.

## Local models

`local/` holds models kept only as a local copy, copied there by hand, in a folder per file type (`step/`, `glb/`, `3mf/`, `iges/`, `jt/`, ...): only its README (which lists the STEP models not hosted, with their sources) is in the repository. No test or corpus check may rely on them; they are for manual checks and on-demand use.

## Setup

`third_party/pull.sh` (runnable from any directory) makes the checkouts, or updates them if they exist: the git repositories are shallow-cloned and later fast-forwarded, and each NIST package is downloaded and extracted again only when the server's Last-Modified date changes. About 1.5 GB in all.

`planted/<check>-<plant>.txt` list files of `third_party.txt` where a corpus check's rarely landing plant lands, for quick planted runs (`../corpus_checks/README.md`).

Then run the corpus checks in `corpus_checks/`, for example `node corpus_checks/writer_corpus.ts`. Each check takes an optional list file in place of `third_party.txt`, and stops with a hint to run `pull.sh` if corpus files are missing.

The package tests (`npm test`) don't need the corpus.

## Versions

Updating the checkouts can change the corpus. The results in `../corpus_checks/*.log` used gkv311 at `ead84b5` (2026-10-06), occt-import-js at `41e4708` (2024-12-03), and the NIST packages with the Last-Modified dates `pull.sh` records in `third_party/nist-pmi-models/.<name>.last-modified`.

Before 2026-10-17, the 19 occt-import-js files came from its npm package, which ships them with CRLF line endings; the git checkout has LF. The content is otherwise identical, and 59 other corpus files use CRLF.
