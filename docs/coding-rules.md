# Coding rules

The rules every package's code, tests, corpus checks and scripts follow. Each rule says what to do and, briefly, what goes wrong without it; where a test enforces a rule, it's named. A package's own rules are in its `docs/dev-notes.md`; how work is done (decisions, commits, measurements) is in `CLAUDE.md`.

## Layout and text

- **Lines and indentation:** code lines at most 120 characters in every language, enforced by `test/lines.test.ts` (TypeScript and JavaScript, C++, shell, Python, Typst; not Markdown or JSON, and lines inside template literals not counted), comments word-wrapped to fit; a long line folds at commas and brackets (or before `&&`, `||`, `?`, `+`, `.`) with a 2-space continuation, a long string splits into literals joined by `+`. Markdown is the opposite: each paragraph and list item one long line. 2-space indentation, never tabs. Data in template literals (test fixtures) as it is.
- **ASCII:** every tracked text file, enforced by `test/ascii.test.ts`; exceptions `CLAUDE.md`, the corpus checks' `.log` files and binaries. Non-ASCII test data as escapes (not inside `String.raw`). Markdown uses `->`, `x`, `-`, `...`, `+/-`, `^2`.
- **Comments:** say what someone working on the code needs to know, above all what they'd get wrong without it (an invariant, a quirk, why the obvious way fails, what depends on this); file-level comments say what a module is. Short. No provenance (who asked, when, which decision or phase) and no history ("was", "now", "no longer"), except where the code still handles the old way. Pointers name a file, never a section; no counts or measurements that drift unless they're why a constant has its value. When changing code, fix the comments it makes untrue, in other files too.
- **Markdown documents:** `#` the title, `##` top-level sections; diagrams Mermaid `flowchart TD`, written as `scripts/diagrams.ts` says (the source in `diagrams/<name>.mmd` beside the document, the Markdown showing its SVG image, `diagrams/<name>.svg`; never the source in the Markdown, GitHub showing it: `test/diagrams.test.ts`), rendered by `npm run diagrams` (`-- --watch` while editing; the pre-commit hook too); math LaTeX. They must render on GitHub and in browsers as they are: PDF-only content in `<!--raw-typst ...-->`, Markdown-only between `<!--typst-begin-exclude-->` and `<!--typst-end-exclude-->` (`scripts/md2pdf.typ`). Identifiers of 30+ characters in table cells broken by hand into code spans of at most 24 characters after underscores, joined by `<br>`.

## Language and dependencies

- TypeScript run directly by Node's type stripping: erasable syntax only (no enums, namespaces, parameter properties), `.ts` import extensions, `node:` built-ins. No build step.
- No runtime dependencies in the core packages; exact versions pinned where there are dependencies (development ones included).
- The scene: millimetres; matrices column-major `Float64Array`; mesh positions `Float32Array` minus the part's origin.
- **Worker flags:** passing `execArgv` makes Node reject process-wide flags (`--max-old-space-size`); let workers inherit, except under `--input-type` (`node -e`), which breaks a worker's file entry.
- **Buffers from files:** a `Buffer` from `readFileSync` may view a pooled `ArrayBuffer`: pass a copy to libraries that read `.buffer`.

## Messages are for people; decisions read data

- **No logic on message text.** Nothing (code, tests, corpus checks, scripts) decides anything by matching or parsing the wording of a diagnostic, an error, a status or log line, or a composed name; not even as a stopgap. A rewording or a translation must never change behaviour.
- **Diagnostics carry a code and data.** Problems in input are diagnostics (`{severity, message, source, code, data}`), never throws. Each code has one message builder (cad-scene's `codes.ts`; step-parser's and cad-brep's the same), shared by every producer; the message is made from the data and never read back. Consumers test `code` (`hasCode` narrows `data`) and read `data`. Lists in data are whole, not capped as messages cap them. A consumer that needs a fact the data lacks gets it added at the producer.
- **Errors callers tell apart carry a class and a code.** Throws are for caller bugs; where a caller must distinguish kinds (a timeout, a cancel, a lost worker, a refused buffer), the error has its own class and `code` (`PoolError`, `TessellationError`, `BrepFormatError`, ...). Native modules report kinds and ids in their diag JSON, never only prose; a native decision tests an enum, never `find` on a cause's text.
- **Tests assert codes and data,** not wording; a rejects or throws names the class or code it expects. Only a builder's own test pins its words. A negative check (that something wasn't said) looks for the code, so it can't pass because the wording changed.

## Scale

Real models reach tens of millions of triangles in one part. Code must keep working, and keep its time near linear, at that size.

- **Sub-quadratic wherever it's within reach:** a grid, a sort, a sweep, a tree or an index, not a search over all pairs or a scan of the whole part per item. A test of growth counts the work done (items visited, slots probed), never wall time, which can't tell linear from quadratic on a loaded host.
- **No spread of an input-sized array into call arguments** (`push(...a)`, `Math.max(...a)`, `String.fromCharCode(...a)`, `f(...a)`): past some tens of thousands of arguments it overflows the stack. Use a loop, `set()` into a typed array, or a reduce. Enforced by `test/spreads.test.ts`, whose allow-list names each spread whose length is fixed, with why.
- **No `Map` or `Set` that can reach 2^24 entries** (V8's limit, about 16.8 million): one keyed per triangle, mesh edge or vertex of a large part throws. One face is no bound: an imported mesh (glTF, 3MF, AP242 tessellated) can be one face. Use cad-scene's `KeyIndex` (keys of one to six 32-bit words numbered in the order they first came, so iteration matches a Map's; `pointKey` for a point's coordinates; `IdMap` a Map on it), `Coincident` or `facesByVertex`, or a sort of typed keys; not a new hash per file.
- **No `number[]` that can reach 2^27 elements** (V8's limit for an array's length, 134,217,728, small integers and doubles alike: measured on Node 26): one with nine numbers per triangle fails past 14.9 million triangles, three per triangle past 44.7 million. Use a typed array.
- **Large data:** typed arrays, output in chunks (generators) with backpressure; nothing may need one string near V8's limit (2^29 - 24 characters; real models reach it).
- **Work that grows with a part runs in the pool's workers,** under their time and CPU limits, never on the calling thread after the workers finish: a cleanup that fails or times out there fails the part (cad-scene's README, "Where results are tidied").

## Tests

- **Expectations written independently** of the code under test, never taken from it (a check that does is blind to its bugs), and each check proven with planted bugs.
- **Matching with a tolerance pairs nearest first** over all candidates, not first come.

## Determinism

- The same input gives the same bytes (uuids, zip dates, ordering).
- Iteration over containers keyed by pointers (unordered_map, or map and set ordered by address) follows the heap's layout, which depends on what ran before in the same module: never let that order reach a sum, a choice or the output (kerne-smlib's faces were once summed so, and differed in their last bits run alone and after other parts).
- Options that measure time (timings in results) are off by default, so results stay deterministic.
