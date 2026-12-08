// No tracked code line over 120 characters (CLAUDE.md, "Lines and indentation"): TypeScript and
// JavaScript, C++, shell, Python and Typst. Not checked: Markdown (a paragraph is one line), JSON (generated or data,
// and a JSON string can't be folded), and the paths in SKIP, each with why. Data in template literals (test fixtures)
// is exempt by the rule: a line inside one is skipped.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { parse } from 'acorn';

const root = path.resolve(import.meta.dirname, '..');
const MAX = 120;
const CODE = /\.(ts|mts|cts|mjs|cjs|js|cpp|cc|c|h|hpp|sh|py|typ)$/;
const TEMPLATES = /\.(ts|mts|cts|mjs|cjs|js)$/;
/** Paths (prefixes) not checked, each with why. */
const SKIP: [string, string][] = [
  ['packages/kerne-gui/', 'the viewer\'s lines, until its agent folds them'],
  ['packages/cad-heal/', 'cad-heal\'s lines, folded with its codes'],
];

let files: string[] | undefined;
try {
  // (Tracked files and new ones not ignored: a file is checked before its first commit.)
  files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd: root, encoding: 'utf8' }).split('\0').filter((f) => f);
} catch {
  files = undefined;
}

/**
 * The lines (0-based) inside a template literal: after the line it opens on, through the line it closes on. The source
 * parsed by acorn, TypeScript's types stripped first (positions kept).
 */
function inTemplate(text: string, typescript: boolean): Set<number> {
  const ast = parse(typescript ? stripTypeScriptTypes(text) : text,
    { ecmaVersion: 'latest', sourceType: 'module', locations: true, allowHashBang: true });
  const out = new Set<number>();
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return;
    const x = n as { type?: string; loc?: { start: { line: number }; end: { line: number } } };
    if (x.type === 'TemplateLiteral' && x.loc) for (let l = x.loc.start.line; l < x.loc.end.line; l++) out.add(l);
    for (const v of Object.values(n)) if (Array.isArray(v)) v.forEach(walk); else walk(v);
  };
  walk(ast);
  return out;
}

test('inTemplate: the lines inside template literals, not those of strings, comments or code', () => {
  const src = [
    'const a: string = `x', // 0: opens
    'long data', // 1: inside
    '${f(`y', // 2: inside the outer
    'z`)} more', // 3: inside the inner, then the outer
    '`;', // 4: closes
    'const b = "`"; // `', // 5: a backquote in a string and a comment
    'const c = /`/;', // 6: and in a regular expression
    '/* ` */ const d = `', // 7
    'e`;', // 8
    'const s = `a${', // 9
    '  f(1)', // 10: a substitution's lines too
    '}b`;', // 11
  ].join('\n');
  assert.deepEqual([...inTemplate(src, true)].sort((x, y) => x - y), [1, 2, 3, 4, 8, 10, 11]);
});

/** The lines of a file's text over MAX characters, as "file:line: length characters", template literals' left out. */
function longLines(f: string, text: string): string[] {
  const lines = text.split('\n');
  if (!lines.some((l) => l.length > MAX)) return [];
  const data = TEMPLATES.test(f) ? inTemplate(text, /\.[mc]?ts$/.test(f)) : new Set<number>();
  const out: string[] = [];
  for (const [i, l] of lines.entries()) {
    if (l.length > MAX && !data.has(i)) out.push(`${f}:${i + 1}: ${l.length} characters`);
  }
  return out;
}

test('longLines: over 120 characters, not at 120; inside a template literal not counted, in other files counted',
  () => {
  const at = 'x'.repeat(MAX), over = 'x'.repeat(MAX + 1);
  assert.deepEqual(longLines('a.ts', [at, over, 'const s = `', over, '`;'].join('\n')),
    [`a.ts:2: ${MAX + 1} characters`]);
  assert.deepEqual(longLines('a.cpp', [at, '`', over, '`'].join('\n')), [`a.cpp:3: ${MAX + 1} characters`]);
});

test(`tracked code lines are at most ${MAX} characters`, { skip: files ? false : 'not a git checkout' }, () => {
  const problems: string[] = [];
  for (const f of files!) {
    if (!CODE.test(f) || SKIP.some(([p]) => f.startsWith(p)) || !fs.existsSync(path.join(root, f))) continue;
    for (const p of longLines(f, fs.readFileSync(path.join(root, f), 'utf8'))) problems.push(p);
  }
  assert.deepEqual(problems, []);
});
