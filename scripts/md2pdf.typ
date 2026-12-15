// The PDF style for our Markdown documents, compiled by scripts/md2pdf.sh with Typst. The Markdown is rendered by
// cmarker (CommonMark, GitHub-style heading anchors), its LaTeX math by mitex; its diagrams are the SVG images
// scripts/diagrams.ts makes from the Mermaid sources beside them (`.mmd` files): no pandoc, LaTeX or browser
// (CLAUDE.md). The document's `#` heading is its title and `##` headings its
// numbered sections. The PDF-only and Markdown-only parts are cmarker's comments:
//   <!--raw-typst ...-->  Typst code, run only here (the title page's #outline() and #pagebreak());
//   <!--typst-begin-exclude--> ... <!--typst-end-exclude-->  left out here (the Markdown's short contents list).
// Images from an `icons/` directory are drawn inline, a line high, and from a `diagrams/` directory as diagrams
// (below).
// Input: `md`, the document's path from the repository root, starting with '/'.

#import "@preview/cmarker:0.1.10"
#import "@preview/mitex:0.2.7": mitex-convert, mitex-scope

#let md = sys.inputs.at("md")
#let dir = md.split("/").slice(0, -1).join("/") + "/"

// Paragraphs 4.5 in wide, about 75 characters of the body font (45-75 is the usual range for reading, 66 its
// middle); code blocks, diagrams and tables `wide`, out into the margins to 7 in.
#let wide-by = 1.25in
#let wide(body) = pad(x: -wide-by, body)
#set page(paper: "us-letter", margin: (x: 0.75in + wide-by, y: 0.75in), numbering: "1")
#set text(font: "Libertinus Serif", size: 10.5pt)
#set par(justify: true)
#set heading(numbering: "1.1")
#show title: set align(center)
#show outline.entry.where(level: 1): set block(above: 1em)
// Code lines up to 120 characters fit a wide block less its insets (DejaVu Sans Mono's advance is 0.602 em).
#show raw: set text(font: "DejaVu Sans Mono")
#show raw.where(block: true): set text(size: 6.8pt)
// Long identifiers (SNAKE_CASE entity names) may break after an underscore. (GitHub never breaks inside code, so
// tables break the longest ones themselves, as code spans joined by <br>.)
#show raw.where(block: false): it => { show "_": "_" + sym.zws; it }
#show table: set text(size: 9.5pt)
#show table: set par(justify: false)
#show table: it => wide(it)
// Images in a table one height, so a row of pictures lines up: left to the columns, Typst shrinks each to its
// column's width, and pictures of different widths come out at different heights. 3.4 in keeps the README's row of
// three demo pictures within a wide block, and its one-column screenshot near the block's width.
#show table: set image(height: 3.4in)
// Links coloured: nothing else marks them, a code span linked or a bold phrase looking as unlinked ones do.
#show link: set text(fill: rgb("#1a5fb4"))
// Code blocks shaded.
#show raw.where(block: true): it => wide(block(fill: luma(245), inset: 6pt, radius: 2pt, width: 100%, it))

// Images from an `icons/` directory are glyphs in the text (the geometry icons in packages/cad-brep/icons/), a line
// high on the baseline; from a `diagrams/` directory (scripts/diagrams.ts) diagrams, at their natural size scaled
// down to a wide block's width and at most 14 cm tall, centred; others blocks, as cmarker places them. Typst reads no
// URLs: an image at this repository's GitHub URL (raw or blob, any branch; package READMEs link so for npm) is read
// from the working tree.
#let repo-url = regex("^https://(raw\\.githubusercontent\\.com/ncotb/kerne|github\\.com/ncotb/kerne/(blob|raw))/[^/]+/")
#let picture(path, ..args) = {
  let local = path.replace(repo-url, "/")
  let file = if local.starts-with("/") { local } else { dir + local }
  if path.contains("icons/") { box(baseline: 15%, image(file, height: 1.1em, ..args)) } else if path.contains(
    "diagrams/") {
    wide(layout(size => {
      let natural = measure(image(file))
      let k = calc.min(1, size.width / natural.width, 14cm / natural.height)
      align(center, image(file, width: natural.width * k))
    }))
  } else { image(file, ..args) }
}
// LaTeX math by mitex, with three of its renderings mended: \lVert, \rVert and \Vert as the norm's double bar (mitex
// draws two ASCII bars); a pair |x| as \lvert x\rvert (mitex's bare bars are spaced as relations); a prime before a
// subscript kept on its letter, so B'_2 stacks the 2 under the prime (mitex writes `B '_(2)`, hanging it on the prime).
#let norm-bars = (
  Vert: sym.bar.v.double,
  lVert: math.class("opening", sym.bar.v.double),
  rVert: math.class("closing", sym.bar.v.double),
)
#let latex-math(src, block: false) = {
  let s = if src.contains("\\|") { src } else {
    src.replace(regex("\\|([^|]+)\\|"), m => "\\lvert " + m.captures.at(0) + "\\rvert ")
  }
  // (\cr, the documents' row break, which GitHub's Markdown leaves as it is where it eats one of \\'s backslashes:
  // mitex knows only \\.)
  let t = mitex-convert(s.replace(regex("\\\\cr\\b"), "\\\\")).replace(regex("(\\w) '"), m => m.captures.at(0) + "'")
  math.equation(block: block, eval("$" + t + "$", scope: mitex-scope + norm-bars))
}
// Apostrophes Typst's smart quotes take for opening quotes given as closing ones: before a letter right after a code
// span or a word ending in punctuation (`x`'s, x...'s, libc++'s), and a run of them between letters (S''s, S'''s).
#let text-of(md) = read(md).replace(regex("(\\w)('{2,})(\\w)"), m => m.captures.at(0) + "\u{2019}" * m.captures.at(1)
  .len() + m.captures.at(2)).replace(regex("([`.+*])'(\\w)"), m => m.captures.at(0) + "\u{2019}" + m.captures.at(1))
// Links, in the PDFs of every document together (`site`, the site's URL: scripts/docs-pdf.ts, its tree the
// repository's, below pdf/ in the site beside the API reference, api/): to another document, relative or at this
// repository's GitHub URL, its PDF (a `#` fragment dropped: GitHub's heading anchors aren't the PDF's); to the deployed
// site (https://ncotb.github.io/kerne/), the same page in the site the PDF is in. Absolute: PDF viewers (Chrome's,
// Firefox's) ignore a relative link. A single PDF keeps its links as written.
#let site = sys.inputs.at("site", default: "")
#let site-url = "https://ncotb.github.io/kerne/"
// A path from the repository's root, `.` and `..` resolved.
#let rooted(p) = p.split("/").fold((), (out, s) => if s == ".." { out.slice(0, calc.max(0, out.len() - 1)) } else if (
  s != "." and s != "") { out + (s,) } else { out }).join("/")
#let doc-link(dest, ..args) = {
  if site != "" and type(dest) == str {
    let to = dest
    if to.starts-with(site-url) { to = site + to.slice(site-url.len()) } else {
      let local = to.replace(repo-url, "/")
      let path = local.split("#").at(0)
      if not local.contains("://") and not local.starts-with("#") and not local.starts-with("mailto:") and (
        path.ends-with(".md")) {
        to = site + "pdf/" + rooted(if path.starts-with("/") { path } else { dir + path }).slice(0, -3) + ".pdf"
      }
    }
    link(to, ..args)
  } else { link(dest, ..args) }
}
#cmarker.render(text-of(md), math: latex-math, h1-level: 0, scope: (image: picture, link: doc-link))
