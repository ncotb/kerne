// The Markdown documents' math written so GitHub renders it (CLAUDE.md, Markdown documents): GitHub's Markdown takes a
// backslash before ASCII punctuation as an escape even inside $...$ and $$...$$ (`\,` becomes a comma, `\\` one
// backslash: a matrix's rows run together), finds no $$ block inside a list item, and its math renderer refuses some
// macros (REFUSED: says so in place of the formula). md2pdf.typ reads the forms used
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

/** What GitHub would mangle in a document: each problem's line and kind. */
export function mathProblems(text: string): { line: number; kind: 'escape' | 'listBlock' | 'refused' }[] {
  const out: { line: number; kind: 'escape' | 'listBlock' | 'refused' }[] = [];
  for (const s of mathSpans(text)) {
    if (/\\[!-/:-@[-`{-~]/.test(s.tex)) out.push({ line: s.line, kind: 'escape' });
    const refused = REFUSED.some((m) => new RegExp(`\\\\${m}(?![A-Za-z])`).test(s.tex));
    if (refused) out.push({ line: s.line, kind: 'refused' });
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
  assert.deepEqual(mathProblems('$a\\thinspace b$, $\\lVert x\\rVert$, $\\begin{bmatrix} a \\cr b \\end{bmatrix}$'),
    []);
});

test('markdown math: every document\'s math as GitHub renders it', () => {
  const docs = execFileSync('git', ['ls-files', '*.md'], { cwd: repo, encoding: 'utf8' }).split('\n')
    .filter((f) => f && f !== 'CLAUDE.md');
  const found = docs.flatMap((d) => mathProblems(fs.readFileSync(path.join(repo, d), 'utf8'))
    .map((p) => `${d}:${p.line} ${p.kind}`));
  assert.deepEqual(found, []);
});
