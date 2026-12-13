// The Markdown documents' math written so GitHub renders it (CLAUDE.md, Markdown documents): GitHub's Markdown takes a
// backslash before ASCII punctuation as an escape even inside $...$ and $$...$$ (`\,` becomes a comma, `\\` one
// backslash: a matrix's rows run together), finds no $$ block inside a list item, takes two `_` in one paragraph
// that can open and close emphasis as italics before it finds the math between them (emphasisPairs), takes no inline
// formula with an environment (`\begin{bmatrix}`) as math, and its math renderer refuses some macros (REFUSED: says
// so in place of the formula). md2pdf.typ reads the forms used
// instead (`\thinspace`, `\negthinspace`, `\cr`).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const repo = path.resolve(import.meta.dirname, '..');

/** A document's math spans ($$...$$ and $...$ outside code), each with its line. */
export function mathSpans(text: string): { tex: string; line: number }[] {
  // (Code blocks and spans first blanked, keeping the lines: a $ in code isn't math.)
  const plain = text.replace(/```[\s\S]*?```/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/`[^`\n]*`/g, (m) => ' '.repeat(m.length));
  return [...plain.matchAll(/\$\$[\s\S]*?\$\$|\$[^$\n]+?\$/g)].map((m) => ({ tex: m[0],
    line: plain.slice(0, m.index).split('\n').length }));
}

/** Macros GitHub's math renderer refuses ("The following macros are not allowed"): `\mathrm` in their place. */
const REFUSED = ['operatorname'];

const PUNCT = /[!-/:-@[-`{-~]/;
/**
 * The lines where a paragraph has, inside its inline math, a `_` that can open emphasis and a later one that can close
 * it (code, display math and links' URLs blanked: GitHub takes those whole), by CommonMark's rules for `_`:
 * left-flanking (not followed by whitespace, and not followed by punctuation unless after whitespace or punctuation) to
 * open, unless also right-flanking and not after punctuation; and the mirror to close.
 */
export function emphasisPairs(text: string): number[] {
  const blank = (m: string) => m.replace(/[^\n]/g, ' ');
  const plain = text.replace(/```[\s\S]*?```/g, blank).replace(/`[^`\n]*`/g, blank)
    .replace(/\$\$[\s\S]*?\$\$/g, blank).replace(/\]\([^)\s]*\)/g, blank)
    // (Underscores outside inline math blanked too: only the math's are ours to keep apart.)
    .replace(/\$[^$\n]+?\$|_/g, (m) => (m === '_' ? ' ' : m));
  const out: number[] = [];
  let at = 0;
  for (const para of plain.split(/\n\s*\n/)) {
    const ws = (c: string | undefined) => c === undefined || /\s/.test(c);
    const pu = (c: string | undefined) => c !== undefined && PUNCT.test(c);
    let open = false;
    for (let i = 0; i < para.length; i++) {
      if (para[i] !== '_') continue;
      const [b, a] = [para[i - 1], para[i + 1]];
      const left = !ws(a) && (!pu(a) || ws(b) || pu(b)), right = !ws(b) && (!pu(b) || ws(a) || pu(a));
      if (open && right && (!left || pu(a))) {
        out.push(plain.slice(0, at + i).split('\n').length);
        break;
      }
      if (left && (!right || pu(b))) open = true;
    }
    at += para.length + (plain.slice(at + para.length).match(/^\n\s*\n/)?.[0].length ?? 0);
  }
  return out;
}

/** What GitHub would mangle in a document: each problem's line and kind. */
export function mathProblems(text: string): { line: number; kind: 'escape' | 'listBlock' | 'refused' |
  'emphasis' | 'inlineEnvironment' }[] {
  const out: { line: number; kind: 'escape' | 'listBlock' | 'refused' | 'emphasis' | 'inlineEnvironment' }[] = [];
  for (const line of emphasisPairs(text)) out.push({ line, kind: 'emphasis' });
  for (const s of mathSpans(text)) {
    if (/\\[!-/:-@[-`{-~]/.test(s.tex)) out.push({ line: s.line, kind: 'escape' });
    const refused = REFUSED.some((m) => new RegExp(`\\\\${m}(?![A-Za-z])`).test(s.tex));
    if (refused) out.push({ line: s.line, kind: 'refused' });
    if (!s.tex.startsWith('$$') && /\\begin\{/.test(s.tex)) out.push({ line: s.line, kind: 'inlineEnvironment' });
  }
  text.split('\n').forEach((l, k) => { if (/^\s+\$\$/.test(l)) out.push({ line: k + 1, kind: 'listBlock' }); });
  return out;
}

test('markdown math: the kinds GitHub mangles found, code left out', () => {
  const doc = 'a $b\\,c$ and `$x\\,y$`\n\n- item\n\n  $$\n  x\n  $$\n\n$$\n'
    + '\\begin{bmatrix} a \\\\ b \\end{bmatrix}\n$$\n';
  assert.deepEqual(mathProblems(doc),
    [{ line: 1, kind: 'escape' }, { line: 9, kind: 'escape' }, { line: 5, kind: 'listBlock' },
      { line: 7, kind: 'listBlock' }]);
  assert.deepEqual(mathProblems('$\\operatorname{tr} R$ and $\\operatornamex$'), [{ line: 1, kind: 'refused' }]);
  assert.deepEqual(mathProblems('$T = \\begin{bmatrix} R & p \\end{bmatrix}$\n\n$$\n'
    + '\\begin{bmatrix} a \\end{bmatrix}\n$$'), [{ line: 1, kind: 'inlineEnvironment' }]);
  // (A subscript after a bracket can open; one after a letter only close: italics between, the math lost.)
  assert.deepEqual(mathProblems('a\n\nSince $[\\omega]_\\times x$ and\nthen $K_{32}$.\n\n$K_{1}$ and $M_{2}$ alone.'),
    [{ line: 4, kind: 'emphasis' }]);
  assert.deepEqual(mathProblems('$a\\thinspace b$, $\\lVert x\\rVert$\n\n$$\n'
    + '\\begin{bmatrix} a \\cr b \\end{bmatrix}\n$$'), []);
});

test('markdown math: every document\'s math as GitHub renders it', () => {
  const docs = execFileSync('git', ['ls-files', '*.md'], { cwd: repo, encoding: 'utf8' }).split('\n')
    .filter((f) => f && f !== 'CLAUDE.md');
  const found = docs.flatMap((d) => mathProblems(fs.readFileSync(path.join(repo, d), 'utf8'))
    .map((p) => `${d}:${p.line} ${p.kind}`));
  assert.deepEqual(found, []);
});
