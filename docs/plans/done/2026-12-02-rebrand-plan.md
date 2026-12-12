# Rebranding cad-io-js as kerne

The repository is now `ncotb/kerne` (git remote already `git@github.com:ncotb/kerne.git`; the working directory `~/src/mine/kerne`). GitHub redirects git and web URLs of the old repository, but not GitHub Pages: `https://martyvona.github.io/cad-io-js/` is a 404 and `https://ncotb.github.io/kerne/` serves the last deploy (c3ebe232).

<!--typst-begin-exclude-->
Contents:

* [What carries the old name (survey, 2026-12-02)](#what-carries-the-old-name-survey-2026-12-02)
* [Decided (the user, 2026-12-02)](#decided-the-user-2026-12-02)
* [Decisions for the user (one at a time, in this order)](#decisions-for-the-user-one-at-a-time-in-this-order)
* [The work, once those are decided](#the-work-once-those-are-decided)
* [Order and size](#order-and-size)
<!--typst-end-exclude-->

## What carries the old name (survey, 2026-12-02)

- `cad-io-js` in 51 tracked files (outside the corpus and its logs): README (16), CLAUDE.md, CONTRIBUTING.md, CLA.md, LICENSE.txt, packages/tess-occt/LICENSE.txt, env.sh, the root package.json and package-lock.json (name, homepage, bugs, repository), every package.json description, docs/backends.md, brep-model.md, viewer.md, .github/workflows/cla.yml (the CLA's URL), two images at the root (`cad-io-js-lightarm.jpg`, `cad-io-js-vw.jpg`).
- **Names in what we write** (files other programs and our own readers see): the raw and semantic JSON formats (`"format": "cad-io-js raw"`, `"cad-io-js semantic"`), the 3MF metadata namespace `urn:cad-io-js:3mf` (prefix `cadio`) and Application `cad-io-js export-3mf` (3mf-import recognises our extras by it), glTF's and three.js's `generator`, STEP's header (`preprocessorVersion`, `originatingSystem`).
- **Build reproducibility:** `-ffile-prefix-map=...=cad-io-js/` in the build scripts of cad-geom, cad-oracle, tess-cadio and tess-smlib (and OCCT's mapping, docs/backends.md): changing it changes every module's bytes, so every module is rebuilt, the pinned hashes in docs and tests move, and every cache key with them (caches refill once).
- **The viewer:** the controls' title `cad-io-js <version>`, About's title, text and repository link, licenses.md's text (vite.config.ts), `__CAD_IO_VERSION__`, the browser checks that expect these.
- **`cad-viewer`** (31 files): the viewer package's name and CLI (`cad-viewer start|shot|replay`), its localStorage keys (`cad-viewer.*`), IndexedDB names (`cad-viewer`, tess-cache's default `cad-io-js-tess-cache`), the recording format `cad-viewer-recording`, temporary directories in the checks.
- **`cadio`** (811 lines in 130 files): our tessellator, `tess-cadio` (`CadioTessellator`, `tess_cadio.wasm`, the backend id `cadio` in settings, links (`backend=cadio`), recordings, cache keys, docs). Its name comes from cad-io.
- **`cad-io-cli`**: the CLI package's name (its binaries are `stepconv` and `step2json`).
- **Package names** (`cad-scene`, `step-import`, `tess-cache`, ...): unscoped, no prefix; none published to npm yet.
- **Outside the code:** the CLA bot's allowlist and document URL, the GitHub repository's description and topics, the README's demo links (to martyvona.github.io), the other lanes' sandboxes on two machines (their remotes redirect, but their docs and memory say cad-io-js), Claude's memory (now under the kerne project path; its notes name cad-io-js), the README and tutorial PDFs (built, not tracked).

Kept as they are: git history, tags `V0.1.0`-`V0.3.0`, the CHANGELOG's past entries, the corpus checks' committed logs, `workdir/` records: they're history.

## Decided (the user, 2026-12-02)

- Packages under the `@ncotb/` scope, their names kept (`@ncotb/cad-scene`, `@ncotb/step-import`, ...), except: `cad-io-cli` -> `@ncotb/kerne-cli` (its two entry points kept for now: `stepconv` and `step2json`, to be dealt with later); `cad-viewer` -> `@ncotb/kerne-gui` (the GUI's branding just "kerne", the controls' title included); `export-3mf` -> `@ncotb/3mf-export`, `export-gltf` -> `@ncotb/gltf-export`, `export-threejs` -> `@ncotb/threejs-export`; `tess-cadio` -> `@ncotb/tess-kerne`, with no alias for the old name: all code and scripts use the new one (no links, recordings or caches in the wild worth keeping); `tess-occt` -> `@ncotb/kerne-occt`, `tess-smlib` -> `@ncotb/kerne-smlib`, their modules `kerne_occt`, `kerne_smlib` (one module per kernel as the wrappers grow).
- Names inside written files: `kerne` everywhere (`"kerne raw"`, `"kerne semantic"`, `urn:kerne:3mf`, `kerne 3mf-export`, `kerne gltf-export`, `kerne threejs-export`, STEP's preprocessor and originating system), the old tags no longer recognised by our readers.
- The old URL (martyvona.github.io/cad-io-js) left dead: no redirect.
- Released as 0.4.0 "kerne": every package bumped to 0.4.0, tagged V0.4.0, a CHANGELOG entry saying cad-io-js is now kerne and what changed (package names, written tags, URLs).

## Decisions for the user (one at a time, in this order)

1. **Decided (the user, 2026-12-02): `@ncotb/` scope** (e.g. `@ncotb/scene`? or `@ncotb/cad-scene`: the names under it still to settle). **The npm package names.** (a) Keep them unscoped as today; (b) a scope, `@ncotb/scene`, `@ncotb/step-import`, ... (the family's umbrella, shared with later codebases); (c) `@kerne/...` (this codebase's own). Matters once anything is published; renaming is cheapest before. Every import in every package and test changes with (b) or (c).
2. **tess-cadio's name.** (a) Keep `tess-cadio`/`cadio` (a name in its own right now; nothing breaks); (b) rename (say `tess-kerne`, backend id `kerne`): links, recordings and caches carrying `cadio` then need an alias kept for old links and recordings, and its modules and docs (811 lines) change.
3. **The viewer's and CLI's names.** `cad-viewer` -> `kerne-viewer` or `kerne view`; `cad-io-cli` -> `kerne-cli`; and whether to start the one `kerne` command (the "Swiss army knife": `kerne convert`, `kerne json`, `kerne view`, ...) now, with `stepconv` and `step2json` kept as aliases, or later.
4. **Names in written files.** Write `kerne` from now (`"kerne raw"`, `urn:kerne:3mf`, `kerne export-gltf`, STEP's originating system) and keep reading the old ones (raw JSON's reader, 3mf-import's own-extras test), or keep the old strings for compatibility.
5. **The old URL.** (a) Leave `martyvona.github.io/cad-io-js` dead; (b) a small `martyvona/cad-io-js.github.io`-style redirect page (a repository under the old account with Pages serving a redirect to ncotb.github.io/kerne, keeping `?model=` and the hash). Creating any repository named `martyvona/cad-io-js` would break GitHub's redirect of the old git URL, so the redirect must live elsewhere (the user's `martyvona.github.io` site, for instance).
6. **A release for it.** Rename within 0.3.x, or release it as 0.4.0 "kerne" with a CHANGELOG entry saying so.

## The work, once those are decided

One lane does the whole rename on a branch made at a quiet point (after the lead's batch is on main, nothing else in flight), in a few commits, merged and deployed at once: it touches every package, so done piecemeal it conflicts with everyone.

1. **Text:** README (title, intro: kerne's aim as the user puts it, a CAD Swiss army knife, CLI and in-browser GUI, and foundational libraries for the ncotb family), CLAUDE.md (the scope decision "the project is cad-io-js"), CONTRIBUTING, CLA (the project's name; ask the user whether existing signatures carry over: the CLA names the project), LICENSE.txt files, docs, env.sh, package descriptions, comments.
2. **Metadata:** package.json files (names per decision 1, repository/homepage/bugs URLs to ncotb/kerne), package-lock regenerated by `npm install`, .github/workflows/cla.yml (document URL; allowlist).
3. **Code:** the written-file names per decision 4 with old ones still read (tests for both), the viewer's title, About, REPOSITORY, licenses.md text, `__KERNE_VERSION__`, storage keys and IndexedDB names (the new origin starts empty anyway: no migration needed), the recording format (old recordings still replayed), tess-cadio per decision 2, CLI names per decision 3.
4. **Builds:** the prefix maps to `kerne/`, then rebuild every module (OCCT 12 min, SMLib, cad-geom, cad-oracle, tess-cadio), update the pinned hashes where docs or tests hold them, confirm builds are still reproducible (two builds, same bytes).
5. **Files:** rename the two root images; rebuild the PDFs (README, tutorial) for the deploy.
6. **Checks:** `git grep -i "cad-io\|cad_io\|cadio\|cad-viewer\|martyvona.github"` finds only what was kept on purpose (history, compatibility readers, the decisions' kept names); `npm test`, typecheck, the browser check on the dev server and a build, the Safari check, the corpus checks' smoke run (raw and semantic JSON formats in their outputs); mutation runs on the compatibility readers.
7. **Deploy:** merge to main, `scripts/deploy-viewer.sh` (it derives the Pages URL from the remote: ncotb.github.io/kerne), the demo models' links; then the old-URL redirect per decision 5.
8. **Outside the repository (the user, or with the user):** the repository's description, topics and website field; the ncotb organisation's Pages settings (already serving); the CLA bot's app access in the new organisation; the other lanes told (their sandboxes' remotes, their notes); Claude's memory notes updated to kerne.

## Order and size

Decisions first (an hour of the user's time). The rename itself: about a day for one lane including the rebuilds and the full gate; more if tess-cadio is renamed or the `kerne` command is started now.
