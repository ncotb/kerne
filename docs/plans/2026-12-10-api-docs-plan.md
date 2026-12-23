# Plan: generated API documentation for every library package

Written 2026-12-10 on viewer-refinement (after 079dbbab); started in the roadmap's wave 1. Done: decision 1 and step 2 (`scripts/api-docs.ts`, `npm run api-docs`: TypeDoc 0.28.20 on TypeScript 6.0.3, pinned in `scripts/api-docs/`; the root's TypeScript pinned exactly, 7.0.2). Measured 2026-12-13: the 29 entry points of 22 packages in 16 s, 1,064 HTML files (15 MB), no validation warnings, the same bytes run to run, every one of its 3,227 source links a line of a file here. Decision 2 done (hosted HTML, a local copy on the dev server); each package's page links its README as a PDF, and each README its page (the user, 2026-12-13: the documents' PDFs deployed too, `scripts/docs-pdf.ts`). Decision 3 decided 2026-12-14 (an overview under the link); done in every library package's README but cad-geom's (its API paragraph holds facts the reference lacks: they move into its doc comments first, with its lane), cad-heal's and tess-kerne's (the Lead's). Decision 4 decided 2026-12-14 (Doxygen over tiers 1 and 2). Decision 5 decided 2026-12-14 (prose, tags where needed). Step 5 done 2026-12-14: cad-brep's headers published (`npm-stage.ts`); Doxygen 1.18.0 (`scripts/fetch-doxygen.sh`, `scripts/api-docs/Doxyfile`) run by `scripts/api-docs.ts` into the reference's `c/`, 361 pages, no warnings, the same bytes run to run, linked from cad-brep's, cad-geom's and cad-oracle's module pages. Left of it: filling cad-geom's and cad-oracle's headers' gaps, with their lanes. Step 6 done 2026-12-16 but for cad-scene and cad-brep: every other package's exported names and members documented (the lanes' four by their lanes); cad-scene and cad-brep after the lanes' pending work and the mesh slots. Step 7 done 2026-12-16 (the user: allow-list them for now): `undocumented` in `scripts/api-docs.ts` over TypeDoc's model (its own `notDocumented` reports nothing here), `DOCS_PENDING` naming cad-scene and cad-brep with why; `npm run api-docs` refuses gaps elsewhere and `test/api-docs.test.ts` fails on them, and on a package in `DOCS_PENDING` with none left; proved with planted bugs (a comment removed, an undocumented export, a filled package still listed, and the walker's own cases). cad-scene's comments done (it left `DOCS_PENDING` first), then cad-brep's 2026-12-23 and `DOCS_PENDING` emptied: steps 6 and 7 done, every package's exported names and members documented and checked.

<!--typst-begin-exclude-->
Contents:

* [The problem](#the-problem)
* [What exists (measured 2026-12-10)](#what-exists-measured-2026-12-10)
* [The toolchain question: TypeScript 7](#the-toolchain-question-typescript-7)
* [C and C++ surfaces (measured 2026-12-10)](#c-and-c-surfaces-measured-2026-12-10)
* [Decisions to make (each to the user, one at a time)](#decisions-to-make-each-to-the-user-one-at-a-time)
* [Steps](#steps)
* [Checks](#checks)
<!--typst-end-exclude-->

## The problem

The READMEs' API sections (cad-scene's "The API"; the `## API` sections of cad-geom, cad-heal, cad-oracle and tess-kerne; the name lists in several `## Usage` sections) list exported names with no parameters, no description per name, and no links to the code or to a full description. They aren't usable as reference documentation.

## What exists (measured 2026-12-10)

- **Doc comments on exports:** about 70% of the names exported from the packages' `src/` (896 of 1262; kerne-gui left out, an app) already have a `/** ... */` comment: cad-scene 82%, cad-heal 85%, cad-oracle 79%, tess-kerne 80%, cad-brep 55%, step-parser 54%, cad-geom 52%, 3mf-import 48%, step-schemas 42%, threejs-import 33%. They're prose, not tagged TSDoc (`@param`, `@returns`); generators render them as they are.
- **The gaps** are mostly per parameter and per field: TypeDoc's `notDocumented` validation flags about 1,400 items in cad-scene alone, counting every parameter and interface member.
- **A trial (not kept):** TypeDoc 0.28.20 with TypeScript 5.9.3 and typedoc-plugin-markdown 4.14.1, installed in an isolated folder outside the repository, generated cad-scene's whole reference from `src/index.ts` in 1.3 s with no errors and 12 warnings (internal types referenced but not exported: `MissingWires`, `EdgeRange`, `FaceRange`). A page per function, class, interface, type alias and constant: the signature, parameter and return types linked to their pages, the comment, and a link to the source line on GitHub (to be pointed at `main` rather than a commit, with `sourceLinkTemplate`).

## The toolchain question: TypeScript 7

The repository uses TypeScript 7 (the native Go port; `npm run typecheck`). Its 7.0 release (July 2026) ships no JavaScript compiler API, which every TypeScript documentation generator has been built on, so TypeDoc 0.28 (peer range `5.0.x` to `6.0.x`) can't run on it. TypeDoc isn't outdated: it's the ecosystem's standard generator, and the gap is TypeScript 7.0's. The state as of 2026-12-10, from secondary sources (to check against the official release notes when the work starts):

- TypeScript 7.1 restores a programmatic API (a new one, not the 5.x API). 7.1 RC on 2026-12-04; stable expected around mid-December 2026.
- TypeDoc's TypeScript 7 support is in progress for 7.1 (TypeStrong/typedoc#3098); a 0.29 that accepts `~7.1.0` is reported by one project (unverified).
- Common practice meanwhile: TypeDoc on a TypeScript 6 installed beside 7 for it alone (`@typescript/typescript6`, or an isolated install as in the trial).

The options, in the order to try them:

1. **TypeDoc on TypeScript 7.1**, if a TypeDoc release supports it by then: one TypeScript for typechecking and documentation. The proper long-term route.
2. **TypeDoc on a TypeScript 6 of its own** (an isolated, pinned install, as `scripts/fetch-typst.sh` and `fetch-emsdk.sh` keep their tools; or a package alias): works today. Risk: TypeScript 6 may read some of our sources differently from 7 (none seen in the trial).
3. **API Extractor with API Documenter** (Microsoft's): bundles its own TypeScript; also writes an API report per package (`.api.md`, the public surface as text), useful later for API stability reviews. Works from declaration files (`lib/`, from the npm staging), so it documents what's published. More machinery than TypeDoc.
4. **`deno doc`:** parses TypeScript with its own Rust parser (no TypeScript compiler at all) and writes HTML; it reads `.ts` imports as ours are written. Resolving our `@ncotb/*` imports needs its Node compatibility (`package.json`, `node_modules`). Untried.

## C and C++ surfaces (measured 2026-12-10)

Three tiers, by who calls them:

1. **A public C API for others' code:** cad-brep's `include/cad_brep.h` and `include/cad_analysis.h` (`cbr_open`, the `cbr_` enums and pool layouts): how a native reader (a backend, another kernel) maps the B-rep and analysis buffers. Generated from `src/layout.ts` and `src/analysis-layout.ts` by `gen/header.ts`, with a test that they're current and compile as C and C++. Our own users: kerne-occt, kerne-smlib, tess-kerne, cad-geom and cad-oracle. Two gaps:
   - their comments are brief, one per enum value or field (the README and `layout.ts` hold the full documentation);
   - **they aren't published:** `scripts/npm-stage.ts` keeps `src`, `bin`, `server`, `dict`, `public` and the README, not `include/`, so an npm user of `@ncotb/cad-brep` doesn't get the headers the README advertises. To fix with the rest (a one-line change to `KEEP`, or a `files` entry), and to decide whether they're documented through the generator (their comments carrying `layout.ts`'s per column) or by pointing at the README.
2. **C++ contracts our own kernels share** (inside the repository, compiled into each module, never published):
   - cad-geom's `native/include/cad_geom/` (15 headers: curves, surfaces, projection, predicates, tolerances, intervals, folds, creases, ...), included by cad-geom, cad-oracle and tess-kerne;
   - cad-oracle's `native/include/cad_oracle/oracle.h`.

   cad-geom is the interrogation core future kernel operations build on, so these are a contributor-facing API. Their comments are already `/** ... */` (cad-geom's headers: 182 such blocks, 63 `//` lines; cad-oracle's 51 and 17), which Doxygen reads as they are: no comment churn needed to start.
3. **Internal to one package:** tess-kerne's `native/include/tess_kerne/` (`part.h`, `edges.h`, `mesh2d.h`, ...; 227 `/** */` blocks), and every module's C API to WebAssembly (`cad_geom_api.cpp`, cad-oracle's, `tess_kerne_api.cpp`, kerne-occt's `occt_tess.cpp`, kerne-smlib's `smlib_tess.cpp`): the bridge each package's TypeScript wraps. The TypeScript wrapper is the public API and is documented as such (above); these need no reference of their own beyond their comments and the dev notes.

**The generator for tiers 1 and 2:** Doxygen, the standard (pinned and fetched as `scripts/fetch-typst.sh` and `fetch-emsdk.sh` keep their tools; HTML, or XML turned into Markdown if the TypeScript reference is Markdown). clang-doc (LLVM's, from the toolchain emsdk already pins) is the alternative: fewer options, less mature output.

## Decisions to make (each to the user, one at a time)

1. **The generator:** decided (the user, 2026-12-12): option 2, TypeDoc on a pinned TypeScript 6 of its own, since no TypeDoc release supports TypeScript 7 yet (TypeDoc 0.28.20 accepts 5.0 to 6.0; TypeScript 7.1 still a release candidate); option 1 by changing the pin once a TypeDoc release supports 7.1. With it, the root `package.json`'s `typescript` pinned exactly (now `^7.0.2`). Started when the roadmap's wave 1 begins ([`2026-12-12-roadmap-plan.md`](2026-12-12-roadmap-plan.md)).
2. **The output:** decided (the user, 2026-12-13): **hosted HTML**, deployed with the viewer at `api/` (`https://ncotb.github.io/kerne/api/`; `scripts/deploy-viewer.sh` runs `scripts/api-docs.ts` into the site after the viewer's build, so the service worker doesn't precache it), and a local copy from the current tree (`npm run api-docs`, into `workdir/api-docs/`), which the viewer's dev and preview servers serve at `/api/` (`packages/kerne-gui/server/api-docs.ts`). The alternative was Markdown committed in each package (`packages/<p>/docs/api/`: readable on GitHub, npm and in the PDFs; hundreds of generated files and a staleness test).
3. **The READMEs' API sections:** decided (the user, 2026-12-14): each keeps a short overview under the link to the whole reference, which comes first: where to start (the main entry points, each a link into the reference), then what the package exports by kind, a sentence per kind with a few of its names linked, pointing at the README's sections on each. Not a list of every name (that drifted: cad-scene's missed the mesh judge's names). The alternative was the link alone.
4. **C and C++:** decided (the user, 2026-12-14): tiers 1 and 2 (cad-brep's C headers; cad-geom's and cad-oracle's C++ contracts, a reference for contributors), by Doxygen, pinned and fetched as Typst is, beside the TypeScript reference in the site; tier 3 none. clang-doc, the alternative, isn't in the pinned emsdk (it would need an LLVM of its own) and its output is less mature. The other choices were tier 1 alone, or none yet (the headers published, the README the C API's documentation).
5. **Comment style:** decided (the user, 2026-12-14): prose, with tags (`@param`, `@returns`, `@throws`; Doxygen reads the same in the C and C++ headers) only where a parameter or result needs more than its name and type say. The other choices were prose alone (no parameter tables in the reference) or tags on every parameter and result (complete tables, many repeating the name and type).

## Steps

1. **After the 0.5.0 merge,** check the toolchain's state (TypeScript 7.1, TypeDoc's support) and take decision 1.
2. **The generator script** (`scripts/api-docs.ts` or a `npm run api-docs`): every library package's entry points (`package.json`'s `exports`), not kerne-gui; the tool pinned exactly (CLAUDE.md: exact versions; an isolated install if it needs its own TypeScript); deterministic output (same sources, same bytes).
3. **The output and its hosting** (decision 2): the deploy script (`scripts/deploy-viewer.sh`) builds and publishes it, or the generator writes into each package with a staleness test.
4. **The READMEs** (decision 3), package by package: cad-scene's "The API" first. The API sections of cad-heal's and tess-kerne's READMEs (and own-tessellator.md, healing.md, triage.md) are the Lead's: their changes go through the Lead.
5. **C and C++** (decision 4): cad-brep's headers published (`npm-stage.ts`); the generator over the tiers chosen, its output beside the TypeScript reference; cad-geom's and cad-oracle's headers' gaps filled with the Lead (the lanes' code).
6. **Filling the gaps,** package by package, most-used first (cad-scene, cad-brep, step-parser, step-import, the format packages, kerne-workers, tess-cache), coordinated with the Lead for the packages the lanes work in (cad-heal, cad-geom, cad-oracle, tess-kerne, cad-scene's tessellation): a doc comment on every exported name, and what each parameter and field is.
7. **A coverage test:** every name exported from a package's entry points has a doc comment (the generator's validation, or our own check), so coverage can't slip back; its allow-list, if any, saying why per name.
8. **Docs:** CLAUDE.md's repository table and Code conventions (the doc comment rule, how to regenerate), each package's README pointing at its reference.

## Checks

Typecheck and `npm test`; the generator run twice giving the same bytes; every link in the output resolving (to its pages and to the source on GitHub); the coverage test proved with planted bugs (a comment removed, a new export without one).
