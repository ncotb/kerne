// Our Markdown's diagrams as SVG images, so GitHub, npmjs.com, browser Markdown viewers and the PDFs (md2pdf.sh) all
// show the same drawing. A diagram's Mermaid source is a file of its own, `<name>.mmd`, beside its image,
// `<name>.svg`, which the Markdown shows (nothing in the Markdown can hold the source unseen: GitHub shows the text of
// every element it drops, a <script>'s included, and Mermaid's `-->` ends an HTML comment):
//
//   docs/diagrams/flow.mmd    flowchart TD
//                               a --> b
//   docs/notes.md             ![What it shows](diagrams/flow.svg)
//
// Each image is rendered from its source by Typst and merman (scripts/diagram.typ: the pinned Typst of
// fetch-typst.sh, no browser), and starts with a comment holding the SHA-256 of what it was made from (the source,
// the template, the Typst pin), so only a diagram whose source changed is rendered again. A package README's
// relative image becomes its raw GitHub URL at the release's tag when it's staged for npm (npm-stage.ts).
//
//   node scripts/diagrams.ts            render what's out of date, remove our images with no source any more;
//                                       prints each path written or removed (the pre-commit hook stages them)
//   node scripts/diagrams.ts --watch    that, then again whenever a source changes: to preview a diagram being
//                                       edited (a browser Markdown viewer showing the image), uncommitted
//   node scripts/diagrams.ts --convert  moves each source still written in the Markdown, in a
//                                       <script type="text/x-mermaid"> block before its image (as diagrams were
//                                       once), to its .mmd file, then renders; prints the paths changed (a plain
//                                       run refuses such a block)
//
// The sources and Markdown files are the repository's, tracked or not (git's ignores honoured). test/diagrams.test.ts
// checks every image is current and shown by some Markdown.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.join(import.meta.dirname, '..');
const TEMPLATE = path.join(ROOT, 'scripts/diagram.typ');
const PIN = path.join(ROOT, 'scripts/fetch-typst.sh');
const TYPST = path.join(ROOT, 'third_party/typst');
/** The comment our images start with: what made them. */
const MARK = /^<!-- kerne diagram sha256:([0-9a-f]{64}) -->\n/;

export interface Diagram {
  /** The source and the image, from the repository's root. */
  file: string;
  image: string;
  /** The source's text. */
  source: string;
}

/** The repository's files of a kind (`*.md`, `*.mmd`), tracked or not, git's ignores honoured. */
function filesOf(glob: string, root: string): string[] {
  return execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', glob], { cwd: root, encoding: 'utf8' })
    .split('\n').filter((f) => f && fs.existsSync(path.join(root, f)));
}

/** The repository's Markdown files. */
export function markdownFiles(root = ROOT): string[] {
  return filesOf('*.md', root);
}

/** Every diagram: each source with its image beside it. */
export function allDiagrams(root = ROOT): Diagram[] {
  return filesOf('*.mmd', root).map((file) => ({ file, image: file.replace(/\.mmd$/, '.svg'),
    source: fs.readFileSync(path.join(root, file), 'utf8').replace(/\n+$/, '') }));
}

/** The relative images a Markdown file shows, from the root (`![...](x.svg)`). */
export function imagesIn(text: string, markdown: string): string[] {
  return [...text.matchAll(/!\[[^\]]*\]\(([^)\s]+\.svg)\)/g)].map((m) => m[1]!).filter((r) => !/^[a-z]+:|^\//.test(r))
    .map((r) => path.posix.normalize(path.posix.join(path.posix.dirname(markdown), r)));
}

/** A source still written in the Markdown: its script block (`start` to `end`), its text and its image. */
export interface Inline {
  start: number;
  end: number;
  image: string;
  source: string;
}

/**
 * A diagram's source block malformed in a Markdown file (`file`, `line` of the block where it has one): `noImage` (not
 * followed by its image), `imageNotRelativeSvg` (its image not a relative .svg path: `image`), `unclosed` (a block
 * not closed by </script> on a line of its own).
 */
export class DiagramError extends Error {
  readonly code: 'noImage' | 'imageNotRelativeSvg' | 'unclosed';
  readonly file: string;
  readonly line: number | undefined;
  readonly image: string | undefined;
  constructor(code: DiagramError['code'], file: string, line?: number, image?: string) {
    super(code === 'noImage' ? `${file}:${line}: a diagram's source must be followed by its image, ![...](x.svg)`
      : code === 'imageNotRelativeSvg' ? `${file}:${line}: a diagram's image must be a relative .svg path: ${image}`
        : `${file}: a diagram's script block isn't closed by </script> on a line of its own`);
    this.name = 'DiagramError';
    this.code = code;
    this.file = file;
    this.line = line;
    this.image = image;
  }
}

/** A Markdown file's sources still written in it, each before its image. Throws a DiagramError on one malformed. */
export function inlineIn(text: string, markdown: string): Inline[] {
  const out: Inline[] = [];
  // (Blocks on lines of their own: a document may name the tag in its text.)
  const re = /^<script type="text\/x-mermaid">\n([\s\S]*?)\n<\/script>\n\n?(.*)/gm;
  for (const m of text.matchAll(re)) {
    const img = /^!\[[^\]]*\]\(([^)\s]+)\)$/.exec(m[2]!);
    const line = text.slice(0, m.index).split('\n').length;
    if (!img) throw new DiagramError('noImage', markdown, line);
    const rel = img[1]!;
    if (!rel.endsWith('.svg') || /^[a-z]+:|^\//.test(rel)) {
      throw new DiagramError('imageNotRelativeSvg', markdown, line, rel);
    }
    out.push({ start: m.index, end: m.index + m[0].length - m[2]!.length,
      image: path.posix.normalize(path.posix.join(path.posix.dirname(markdown), rel)), source: m[1]! });
  }
  if (out.length !== (text.match(/^<script type="text\/x-mermaid">$/gm) ?? []).length) {
    throw new DiagramError('unclosed', markdown);
  }
  return out;
}

/** A Markdown file without its sources (`--convert`), and each source's file and text. */
export function withoutInline(text: string, markdown: string): { text: string; moved: { file: string;
  source: string }[] } {
  const blocks = inlineIn(text, markdown);
  let out = text;
  for (const b of [...blocks].reverse()) out = out.slice(0, b.start) + out.slice(b.end);
  return { text: out, moved: blocks.map((b) => ({ file: b.image.replace(/\.svg$/, '.mmd'), source: b.source })) };
}

/** What an image is made from: its source, the template and the Typst pin (merman's version is the template's). */
export function hashOf(source: string): string {
  return createHash('sha256').update(fs.readFileSync(TEMPLATE)).update('\0').update(fs.readFileSync(PIN))
    .update('\0').update(source).digest('hex');
}

/** The hash an image on disk was made from, or undefined (missing, or not ours). */
export function madeFrom(file: string): string | undefined {
  try {
    return MARK.exec(fs.readFileSync(file, 'utf8').slice(0, 200))?.[1];
  } catch {
    return undefined;
  }
}

/** Our images (marked) in the repository, tracked or not. */
export function ourImages(root = ROOT): string[] {
  return execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', '*.svg'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter((f) => f && madeFrom(path.join(root, f)) !== undefined);
}

/**
 * A diagram's source drawn as an SVG file's text, marked with what it was made from: merman's SVG (diagram.typ, read
 * by `typst eval`), sized as its viewBox (merman's is 100% wide, which gives an image no size of its own).
 */
export function render(source: string): string {
  if (!fs.existsSync(path.join(TYPST, 'bin/typst'))) execFileSync(path.join(ROOT, 'scripts/fetch-typst.sh'));
  const json = execFileSync(path.join(TYPST, 'bin/typst'), ['eval', 'query(<svg>).first().value', '--in', TEMPLATE,
    '--root', ROOT, '--package-cache-path', path.join(TYPST, 'packages'), '--ignore-system-fonts', '--input',
    `src=${source}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
  const svg = JSON.parse(json) as string;
  const box = /<svg [^>]*viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/.exec(svg);
  if (!box) throw new Error('merman gave no viewBox');
  const sized = svg.replace(/^<svg ([^>]*?)width="100%"/, `<svg $1width="${Math.ceil(Number(box[1]))}" height="${
    Math.ceil(Number(box[2]))}"`).replace(/max-width:[\d.]+px;?/, '');
  return `<!-- kerne diagram sha256:${hashOf(source)} -->\n${sized.trimEnd()}\n`;
}

/** Moves the sources still written in the Markdown to their files; the paths changed (from the root). */
export function convert(root = ROOT): string[] {
  const changed: string[] = [];
  for (const f of markdownFiles(root)) {
    const { text, moved } = withoutInline(fs.readFileSync(path.join(root, f), 'utf8'), f);
    if (!moved.length) continue;
    for (const m of moved) {
      const at = path.join(root, m.file);
      if (fs.existsSync(at) && fs.readFileSync(at, 'utf8') !== `${m.source}\n`) {
        throw new Error(`${m.file}: exists, other than ${f}'s source`);
      }
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, `${m.source}\n`);
      changed.push(m.file);
    }
    fs.writeFileSync(path.join(root, f), text);
    changed.push(f);
  }
  return changed;
}

/**
 * Renders what's out of date and removes our images with no source; the paths changed (from the root). Refuses a
 * source still written in the Markdown (`--convert` moves it).
 */
export function update(root = ROOT): string[] {
  const inline = markdownFiles(root).filter((f) => inlineIn(fs.readFileSync(path.join(root, f), 'utf8'), f).length);
  if (inline.length) {
    throw new Error(`diagram sources in the Markdown (${inline.join(', ')}): \`node scripts/diagrams.ts --convert\` ` +
      'moves them to their .mmd files');
  }
  const all = allDiagrams(root), changed: string[] = [];
  for (const d of all) {
    const file = path.join(root, d.image);
    if (madeFrom(file) === hashOf(d.source)) continue;
    let svg: string;
    try {
      svg = render(d.source);
    } catch (e) {
      const err = (e as { stderr?: Buffer }).stderr?.toString().trim();
      throw new Error(`${d.file}: ${err || (e as Error).message}`);
    }
    fs.writeFileSync(file, svg);
    changed.push(d.image);
  }
  const made = new Set(all.map((d) => d.image));
  for (const f of ourImages(root)) {
    if (made.has(f)) continue;
    fs.rmSync(path.join(root, f));
    changed.push(f);
  }
  return changed;
}

if (import.meta.main) {
  const run = () => {
    try {
      if (process.argv.includes('--convert')) for (const f of convert()) console.log(f);
      for (const f of update()) console.log(f);
      return true;
    } catch (e) {
      console.error((e as Error).message);
      return false;
    }
  };
  const ok = run();
  if (!process.argv.includes('--watch')) process.exit(ok ? 0 : 1);
  console.error('watching the diagrams\' sources (ctrl-C to stop)');
  let timer: ReturnType<typeof setTimeout> | undefined;
  fs.watch(ROOT, { recursive: true }, (_event, name) => {
    if (!name?.endsWith('.mmd') || /(^|\/)(node_modules|third_party|\.git|\.npm)\//.test(name)) return;
    clearTimeout(timer);
    timer = setTimeout(run, 150);
  });
}
