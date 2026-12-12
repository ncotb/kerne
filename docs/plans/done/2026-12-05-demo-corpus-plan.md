# Demo corpus: plan

Branch `demo-corpus` (from main ee3ba792). Goal: the models under `test_corpus/models/` and `test_corpus/demo/` move to a public storage host, as `.stpZ` with their provenance and license embedded, fetched into sandboxes by `test_corpus/demos/pull.sh` and offered by the viewer from a much richer catalog. The same corpus is meant to grow into the general inputs for kerne-gui and kerne-cli (tessellation now, booleans, fillets and the rest later).

Legend: **[U]** needs the user (an account, Onshape, a judgement call); **[C]** Claude alone.

<!--typst-begin-exclude-->
Contents:

* [Where things stand (2026-12-05)](#where-things-stand-2026-12-05)
* [Step 1. The storage host \[U decides, U makes the account\]](#step-1-the-storage-host-u-decides-u-makes-the-account)
* [Step 2. Rights: the screening, per model \[U for Onshape and judgement, C for the records\]](#step-2-rights-the-screening-per-model-u-for-onshape-and-judgement-c-for-the-records)
* [Step 3. Third-party candidates \[C researches, U decides\]](#step-3-third-party-candidates-c-researches-u-decides)
* [Step 4. Preparing the files \[C, after steps 1 to 3 settle what goes in\]](#step-4-preparing-the-files-c-after-steps-1-to-3-settle-what-goes-in)
* [Step 5. The catalog \[C\]](#step-5-the-catalog-c)
* [Step 6. Upload and pull \[C, U's token\]](#step-6-upload-and-pull-c-us-token)
* [Step 7. Switching the repository over \[C, U approves deletions\]](#step-7-switching-the-repository-over-c-u-approves-deletions)
* [Step 8. The viewer's demo picker \[C, U reviews the design\]](#step-8-the-viewers-demo-picker-c-u-reviews-the-design)
* [Step 9. Optional: Model Mania remakes \[U and C, later\]](#step-9-optional-model-mania-remakes-u-and-c-later)
* [Order and checkpoints](#order-and-checkpoints)
* [Progress (2026-12-05, evening)](#progress-2026-12-05-evening)
<!--typst-end-exclude-->

## Where things stand (2026-12-05)

- `test_corpus/models/` (ignored, 1.9 GB, copied or symlinked into each sandbox): 30 STEP files (281 MB; about 100 MB gzipped), plus 19 glb, 8 iges, 8 3mf, 7 jt and pictures.
  - The user's own Onshape models, each as AP203, AP214 and AP242: arm, cnc-box, lightarm, ohmm, projector-lift, rpbp, shady-v3, sit-stand (24 files, 3 to 18 MB each, 0.05 to 2.8 MB gzipped).
  - Public Onshape models by others (`onshape/`): FireSpokeViralSphere, Iron, Kuka, LaPavoni, VW (59 MB; 11.7 MB gzipped), LMP1 (`.stpZ`, 63 MB). `onshape/LICENSE.txt` cites Onshape's Terms of Use section 7.2.2.
  - No file records its Onshape document's URL: `FILE_NAME`'s name is an id per export (it differs between the AP203, AP214 and AP242 exports of one document), not the document's id.
- `test_corpus/demo/` (committed): ohmm-ap242 and rpbp-ap242 (CC BY-SA 4.0, the license in each header and `LICENSE.txt`, whose "Apache-2.0 of the rest of kerne" is stale: kerne is AGPL-3.0-only), their pictures, and `catalog.json` (path and size). Deployed to GitHub Pages under `content/demo/` by `scripts/deploy-viewer.sh` and `scripts/deploy-demo.sh`; the viewer's Load demo model... (About) is `packages/kerne-gui/src/demo.ts`.
- What reads `test_corpus/models/` (each must move to `test_corpus/demos/` or skip without it):
  - `test_corpus/models.txt` (`kerne_models.ts`, and `coverage_corpus.ts` and `manifold_corpus.ts` by default);
  - `packages/kerne-cli/test/stepconv-verdicts.test.ts` (lightarm-ap242);
  - `packages/kerne-gui/test/browser-check.ts` (arm-ap242, and `onshape/VW-medium-uncompressed.glb.glb`: a glb, which this plan drops);
  - docs: CLAUDE.md (a third opinion for OCCT checks), `docs/file_format_research.md` (the iges files), cad-brep's dev notes, `test_corpus/README.md`; the demo's in the viewer's README and dev notes, `docs/licensing.md`, `CHANGELOG.md`, `package.json`, `test/demo-catalog.test.ts`.

## Step 1. The storage host [U decides, U makes the account]

Requirements: free, generous storage (> 10 GB) and bandwidth; scriptable uploads and downloads; CORS for the viewer on GitHub Pages now and maybe Cloudflare Pages later.

| | Hugging Face dataset | Cloudflare R2 |
|---|---|---|
| Storage | public repos: "best effort", no fixed cap (the docs say usually up to 5 TB for impactful work); 100 GB private | 10 GB-month free, then paid |
| Bandwidth | no egress charge; a CDN in front; anonymous downloads rate-limited per IP (3000 file resolutions per 5 min, measured in the `RateLimit-Policy` header) | free egress; but the `r2.dev` public URL is rate-limited and "not for production": production wants a custom domain on Cloudflare (a domain to own) |
| CORS | verified 2026-12-05: `resolve/` URLs answer with the request's origin in `Access-Control-Allow-Origin`, through the redirect to the CDN (`*` there), Range allowed | configurable per bucket (any policy we like) |
| Scripting | `hf` CLI or the HTTP API with a token to upload; downloads are plain `curl` of `https://huggingface.co/datasets/<org>/<name>/resolve/<rev>/<path>`, no account | S3 API (`aws`, `rclone`) with keys to upload; downloads plain HTTP |
| Versions | a git repository: every change a commit; a URL can pin a commit, so a viewer build or a corpus log can name exactly the bytes it used | none by default (object versioning not on R2) |
| Account | free, no card | needs a payment method on file even for the free tier |
| Fit | made for public datasets with a dataset card (README with license metadata, which suits our per-model licenses) | a general bucket; more control, more setup |

Others considered:

- **Backblaze B2**: 10 GB free, egress free up to 3x storage, per-bucket CORS rules, S3 API; about R2's terms with a smaller ceiling.
- **Zenodo**: 50 GB per record, a DOI per version, long-term archival; but every change is a new immutable version and it isn't a CDN for a viewer: a good place for a frozen release of the corpus, not for serving it.
- **GitHub Releases assets**: unlimited total, 2 GB per file, but the download redirect gives no CORS headers, so the viewer couldn't fetch them.
- **Third-party originals by URL**: a catalog entry could point at a file where it already lives (`raw.githubusercontent.com` serves CORS `*`), redistributing nothing; useful for files we may link but not rehost.

Recommendation: **Hugging Face**, as the user leaned: no card, no storage cap in practice, CORS already right, commits as versions, and anonymous `curl` for `pull.sh`. R2 is the fallback if HF's terms or limits change; the catalog's URLs come from one base, so a move is a re-upload and a new base.

To do: the user makes the account and an organization (`ncotb`?), the dataset repository (`ncotb/mcad-step` (the user, 2026-12-05; org type Community, license "other", name `per-file-licenses`)), and a write token kept out of the repository (`~/.cache/huggingface/token` via `hf auth login`); Claude writes the upload script.

## Step 2. Rights: the screening, per model [U for Onshape and judgement, C for the records]

For every Onshape model (the user's and others'), the user's procedure:

1. LICENSE tab: none means Onshape's public terms (section 7.2.2: use, copy, modify, publish, distribute, sublicense, sell); a tab must allow public redistribution, else exclude.
2. Replicas and trademarks: skip models replicating commercial products.
3. Imported vendor hardware: standard parts are fine; complex proprietary vendor subassemblies are not.
4. Creation date: before 2018-08-07, check the description and tabs for legacy license notes.

And record: the file name; the Onshape document URL; the author's Onshape username and/or name; the license status with the date and time checked (for example "Onshape Public Document Terms; no LICENSE tab at time of export; checked 2026-12-06T10:00Z").

Flags from the names alone (rule 2): **Kuka** (KUKA robots), **LaPavoni** (La Pavoni espresso machines), **VW** (Volkswagen) and probably **LMP1** (a Le Mans prototype) look like replicas of commercial products. **The user's decision (2026-12-05): include them anyway, for research, as fair use**, an exception to rule 2. How they're handled:

- Still screened by rules 1, 3 and 4, and above all for whether the uploader modelled it or uploaded the maker's own CAD (KUKA, for one, publishes its robots' CAD for download under its own terms): an upload of the maker's file is the maker's copyright, which the uploader couldn't license, and Onshape's terms then grant nothing. The user checks the Onshape document (imported part studios, the description) and records it.
- Marked in the catalog and the attribution (`replica: true`, the trademark's owner named, "included for research; no affiliation or endorsement"), neutral titles (the user, 2026-12-05: "6-axis industrial robot", not the brand), and kept so one change of the catalog and one deletion on the host takes them all down if asked (the host's takedown process is the likely consequence, not a claim).
- The trademark holders' names stay in the files as the authors wrote them.

FireSpokeViralSphere and Iron need a look. The user's own models need rule 3 (vendor parts: motors, bearings, McMaster parts in rpbp, ohmm, sit-stand?).

Open questions for the user:

- **The user's own models' license**: the demo pair is CC BY-SA 4.0; the same for all eight? (CC BY 4.0 or CC0 are the alternatives: BY-SA's share-alike binds anyone adapting them, CC BY asks only credit, CC0 nothing.)
- **The Onshape document URLs**: not in the files, so the user collects them (and the authors' names) in Onshape; Claude makes the table to fill in (`workdir/demo-corpus/models.tsv`).
- **APs** (the user, 2026-12-05): AP242 only for the user's models, except sit-stand with all three (AP203, AP214, AP242). Measured: the three exports of a model hold the same geometry (lightarm: the same 5439 faces in each; AP214 and AP242 differ only in the schema), so more APs add little the 517-file corpus (62 AP203, 345 AP214) doesn't already exercise; rpbp-ap203 is an older state of the model (2404 faces against 2561).

## Step 3. Third-party candidates [C researches, U decides]

The research report (2026-12-05): `workdir/demo-corpus/candidates.md` (ranked; top: ODRI biped BSD-3, SO-100/101 arms Apache-2.0, Creality Ender-3/CR-10 GPL-3.0, NIST PMI and task-board models, FreeCAD-library picks CC-BY 3.0; mitcad and solidcraft identified, neither ships STEP demos; the bicycle traced to GrabCAD, not rehostable). The user picks; Claude then fetches, checks each loads, and records each in `models.tsv`.

- **The bicycle** (`gkv311-opencascade-dataset/step/Median_cx-fs01_bicycle.stp`): gkv311's dataset has no license, and the file came from an OCCT bug report (its header: a user's desktop path, PSStep 14.0, author "Unknown"). Its rights are unknown: not rehostable as it stands. It could be listed by URL from its GitHub original (raw.githubusercontent.com) without redistributing, if the user accepts linking; else left out.
- **NIST's PMI models** (CTC, FTC, STC, D2MI, MTC assembly, HTC): US government works, generally public domain in the US; interesting as demos of PMI and precision parts. Check NIST's statement for them, then a few as demos (they're also in `files.txt`).
- **occt-import-js's test files**: MIT-licensed repository, but mostly small test shapes (cubes): not demos.
- **The CAx-IF rally models** (`trj*` in gkv311): from the CAx-IF test rounds, rights unclear (the CAx-IF's members' files): not rehostable without a statement.
- **Web search** (a research agent): what FreeCAD, CadQuery/build123d, Open CASCADE, Onshape, three.js and other viewers use as samples, and other STEP collections with explicit open licenses (Wikimedia Commons has some, GrabCAD and Thingiverse files carry per-model licenses but often replicas). The user named "mitcad" and "solidcraft"; to identify (they may be newer than Claude's knowledge). Each candidate with its license, source URL, size and why it's interesting.
- **More Onshape public models** the user downloads, screened as in step 2.

## Step 4. Preparing the files [C, after steps 1 to 3 settle what goes in]

- `scripts/demos/` (or `test_corpus/demos-src/`?) a script that, from a source list (`models.tsv`: file, title, author, URL, license, status, checked), writes each model as `<name>.stpZ`: a comment block at the top of `HEADER` (title, author, source URL, license with its URL, the license status and when it was checked, "redistributed in the kerne demo corpus"), the `FILE_NAME` author filled where it's empty, gzip deterministic (no name, no time: `gzip -n`), and checks the result still parses and imports the same (part and face counts unchanged).
- `ATTRIBUTION.md` (all models: file, title, author, source, license) with the Onshape section as the user asked (`onshape_model_attribution.md`, its table of the models that had a LICENSE tab of their own), `LICENSE` texts (CC BY-SA 4.0, Onshape's terms excerpt), and the dataset card `README.md` (HF's YAML metadata: `license: other`, with the per-file licenses spelled out). The card says how to ask for a takedown (the user, 2026-12-05): open an issue on the GitHub repository (https://github.com/ncotb/kerne/issues), naming the file and the grounds; removal is a catalog change and a deletion on the host, and the git history of the dataset is purged of it too if asked (HF can squash or delete history).
- Layout on the host (proposal): `models/<name>.stpZ`, `previews/<name>.png`, `catalog.json`, `ATTRIBUTION.md`, `onshape_model_attribution.md`, `README.md`, `LICENSES/`.

## Step 5. The catalog [C]

A new `scripts/demo-catalog.ts` (or in `kerne-cli`, as a command, since the same statistics serve the CLI): from the prepared `.stpZ` files and `models.tsv`, writes `catalog.json` entries with:

- identity: file name, title, size (compressed and not), SHA-256, the dataset path;
- provenance: author, source URL, license (SPDX id where there is one), license status and check time;
- the model: schema (AP), units as written, parts (distinct and placed), faces, edges, solids, surface kinds; the bounding box (mm) and its diagonal; total surface area (the oracle's) and volume where closed;
- meshing: triangles at coarse, medium and fine for the rendering target (and the other targets?), with time on a named host, failed faces, the backend that meshed each share;
- a preview: `previews/<name>.png` with a transparent background (`kerne-gui shot` with a transparent background: to check it can, else add it), trimmed, a fixed height (400 px as now?), and a small thumbnail for the list.

Incremental: an entry is recomputed only when the file's hash or the catalog script's version changes. The catalog is in the dataset (uploaded with the models), and also committed? (Proposal: not committed; the dataset is its home.)

## Step 6. Upload and pull [C, U's token]

- `scripts/demos-upload.ts`: prepares (step 4), updates the catalog (step 5), uploads what changed (HF's commit API through `hf upload`, one commit per run with a message listing the changes).
- `test_corpus/demos/pull.sh` (committed; the directory otherwise ignored): reads the catalog at the host's `main` (or a pinned revision: `DEMOS_REV`), downloads what's missing or changed by SHA-256 with `curl`, checks each hash, removes local files no longer listed (only ours: those the previous catalog listed). No account needed. Idempotent, runnable from any directory, as `third_party/pull.sh`.
- `test_corpus/models.txt` becomes a list in `test_corpus/demos/` (or `files.txt`-style list generated from the catalog), the corpus checks reading `.stpZ` (they already gunzip).

## Step 7. Switching the repository over [C, U approves deletions]

1. Every sandbox: `test_corpus/models/` removed (the user keeps the other formats privately; ask before deleting, per sandbox; this machine's moved to the scratchpad or deleted on the user's word).
2. `test_corpus/.gitignore`: `/models` dropped; `/demos/*` and `!/demos/pull.sh` added.
3. `test_corpus/demo/` removed from git; the viewer's demo source becomes the host.
4. The readers above moved to `test_corpus/demos/`:
   - `stepconv-verdicts.test.ts`, `browser-check.ts` (arm-ap242 as `.stpZ`: the viewer reads it; the VW glb check needs a glb: made on the fly by `stepconv` from VW, or a small glb fixture, or a glb hosted with the demos: **[U]**), `models.txt`;
   - docs: test_corpus/README, CLAUDE.md, docs/testing.md, corpus_checks/README, the viewer's README and dev notes, docs/licensing.md, docs/file_format_research.md (its iges samples go with the user's private copy: say so).
5. `scripts/deploy-demo.sh` retired; `deploy-viewer.sh` no longer copies demos; `test/demo-catalog.test.ts` rewritten for the new catalog.

## Step 8. The viewer's demo picker [C, U reviews the design]

- One row per model, a format chooser in the row where a model comes in several (the user, 2026-12-05: sit-stand's three APs; perhaps NIST FTC 08's AP242 and tessellated editions).
- Moved from About to the Load URL dialog: a scrollable list beside or below the URL field, each row the preview (transparent, so it suits light and dark), title, author, license, size, parts, faces, triangles at the current profile, bounding size; choosing a row fills the URL (the dataset's `resolve/` URL) and loads.
- The catalog's URL a build setting (the dataset's `main` by default; a pinned revision for reproducible deployments?) and a link parameter (`?demos=<url>`) so other catalogs can be offered.
- `?model=demo/<file>` links keep working: mapped to the dataset's file (old links in the wild, the README's).
- The license and attribution shown for the loaded model (the status line or the About box), since CC BY-SA needs credit.
- The browser check: the list shows, a choice loads a model from a local stand-in for the host (the check must not need the network).

## Step 9. Optional: Model Mania remakes [U and C, later]

SolidWorks Model Mania (https://blogs.solidworks.com/products/solidworks/26-years-of-model-mania) drawings and videos, remade in an open CAD system Claude can drive (FreeCAD by Python, CadQuery or build123d in code; the user named mitcad and solidcraft), two versions each: without fillets (inputs for kerne's future filleting) and with. Rights: the drawings are Dassault's; our remakes from dimensions are our own models, but the name "Model Mania" and their images aren't ours to use: title them by their part, credit the challenge as the inspiration. A decision for the user when we get there.

## Order and checkpoints

1. Plan (this file) -> the user reads it. 
2. Step 1 decision -> the user makes the account. Meanwhile, step 2's table (Claude drafts, the user fills in from Onshape) and step 3's research (a research agent).
3. Step 4 and 5 scripts against a local directory (no host needed), with tests and planted bugs.
4. Step 6 upload once the user has a token; pull.sh tried in a fresh sandbox.
5. Step 7 and 8 on the branch; the gate (npm test, typecheck, browser checks, Safari) before merging and deploying.

## Progress (2026-12-05, evening)

- Uploaded: 46 models (24 at be6a37a0, 22 more at 0657550d) with README, LICENSE, ATTRIBUTION.md, onshape_model_attribution.md, LICENSES/ (CC BY-SA 4.0, Onshape, CERN OHL 1.2, BSD-3 ODRI, Apache-2.0 SO-ARM, GPL-3.0, NIST) and SHA256SUMS (prepare writes it; pull.sh fetches by it). Every hosted hash checked against it.
- The user's table is `workdir/models.tsv` (CRLF, spreadsheet quoting: parseTable unquotes). Its `files` now point at `test_corpus/demos/*.stpZ` for hosted rows (prepare replaces its own comment, and reproduces the dataset byte for byte from them), `test_corpus/local/step/` for local ones, `workdir/demo-corpus/downloads/` and `test_corpus/third_party/` for the rest.
- Renamed on the host: LaPavoni -> espresso-machine, VW -> automotive-engine, LMP1 -> race-car, red-sea-525xl -> aquarium, arm -> 6dof-arm-concept. AXIOM-Beta is Alexander Karpenko's newer document, CERN OHL v1.2 (its Changes line dated, 3.4 b).
- Step 6 done: `test_corpus/demos/pull.sh`. Step 7 on this machine: `test_corpus/models/` gone (hosted sources moved to the scratchpad's `test_corpus-models-hosted/`; the rest to `test_corpus/local/<type>/`), `.gitignore` `/demos/*` `!/demos/pull.sh`, `models.txt` -> `demos.txt` (the 29 hosted models but NIST's PMI parts), kerne_cases, stepconv-verdicts, browser-check (arm as `.stpZ`; edges-off-the-page's GLB made from petc-controller in the check: the user's choice, a smaller model) and docs moved over.
- Viewer: Model Details shows the file name and the mcad-step provenance (61cd6001).
- Left: test_corpus/demo removal and deploy scripts with step 8's picker; step 5's catalog; other machines' sandboxes.

2026-12-06: steps 5 and 8 committed (96ca92cb). catalog.json (44 models, 46 files; `disabled` per entry from the table's optional `disabled` column) and previews/ uploaded to ncotb/mcad-step (commit 0f36286d), with the card's Catalog section. `kerne-gui shot --timeout` added (aquarium heals ~11 min; the catalog waits up to 3600 s). Aquarium's heal time and face failures, and so100-arm-follower's tolerance error, handed to the lead; aquarium ships as a demo. Next: the pre-deploy gate.
Gate passed on c6586c89 (Safari skipped: screen locked). The user (2026-12-06): step 5's other statistics to the backlog (docs/backlog.md); steps 6 (scripts/mcad-upload.ts) and 8 (DEMOS_REV pins the viewer's catalog at build time) done; then merge and deploy; 7.1 (other sandboxes) handed to the lead.
Merged to main 6d6327bc, deployed; 7.1 handed to the lead (2026-12-06).
