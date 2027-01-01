// `@ncotb/kerne-optree/text` (text.ts): the tree's text and edits without the executor, so what imports it (the
// viewer's connection worker, through kerne-session) bundles no cad-scene.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as index from '../src/index.ts';
import * as text from '../src/text.ts';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** Every specifier a module's source imports or re-exports, statically or by `import()`, types included. */
function specifiers(source: string): string[] {
  const out: string[] = [];
  // (A statement starts its line; its specifier is its first quoted string, so words in comments never count.)
  for (const m of source.matchAll(/^(?:import|export)\s[^;']*?\sfrom\s*'([^']+)'/gm)) out.push(m[1]!);
  for (const m of source.matchAll(/^import\s*'([^']+)'/gm)) out.push(m[1]!);
  for (const m of source.matchAll(/\bimport\(\s*'([^']+)'/g)) out.push(m[1]!);
  return out;
}

/** The modules reachable from `entry` by relative imports, and the bare specifiers any of them names. */
function graph(entry: string): { files: string[]; bare: string[] } {
  const seen = new Set<string>([entry]), todo = [entry], bare = new Set<string>();
  while (todo.length) {
    const file = todo.pop()!;
    for (const s of specifiers(fs.readFileSync(file, 'utf8'))) {
      if (!s.startsWith('.')) {
        bare.add(s);
        continue;
      }
      const next = path.resolve(path.dirname(file), s);
      if (!seen.has(next)) {
        seen.add(next);
        todo.push(next);
      }
    }
  }
  return { files: [...seen].map((f) => path.relative(SRC, f)).sort(), bare: [...bare].sort() };
}

test('specifiers: static imports and re-exports, types too, side effects, import(); none from comments\' words',
  () => {
    const src = ["import { a } from './a.ts';", "import type { B } from './b.ts';", "export { c } from './c.ts';",
      "export * from './d.ts';", "import {\n  e,\n  f,\n} from 'pkg-e';", "import './side.ts';",
      "const g = await import('./g.ts');", '// an import of nothing from here',
      "/** import { h } from 'in-a-doc'; */", " * export { i } from 'in-a-doc-too';"].join('\n');
    assert.deepEqual(specifiers(src).sort(), ['./a.ts', './b.ts', './c.ts', './d.ts', './g.ts', './side.ts',
      'pkg-e']);
  });

test('text.ts reaches no package (cad-scene above all) and not run.ts', () => {
  const g = graph(path.join(SRC, 'text.ts'));
  assert.deepEqual(g.bare, []);
  assert.deepEqual(g.files, ['anchors.ts', 'codes.ts', 'edit.ts', 'names.ts', 'operations.ts', 'placement.ts',
    'refs.ts', 'syntax.ts', 'text.ts', 'tree.ts']);
  // (The check sees cad-scene where it is imported: the executor's graph.)
  assert.deepEqual(graph(path.join(SRC, 'run.ts')).bare, ['@ncotb/cad-scene']);
});

test('the package\'s entries: ./text is text.ts; the index has all of it, the same values, and the executor', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(SRC, '..', 'package.json'), 'utf8')) as {
    exports: Record<string, string> };
  assert.deepEqual(pkg.exports, { '.': './src/index.ts', './text': './src/text.ts' });
  const t = text as Record<string, unknown>, ix = index as Record<string, unknown>;
  for (const k of ['emptyOptree', 'parseOptree', 'printOptree', 'printStatement', 'OPTREE_VERSION', 'refOf', 'leaves',
    'change', 'copies', 'group', 'insert', 'move', 'moveBar', 'remove', 'renameGroup', 'suppress', 'ungroup', 'refer',
    'isKey', 'list', 'num', 'numberOf', 'str', 'word', 'Names', 'anchorsOf', 'withAnchors', 'anchorOf',
    'anchorRecord', 'anchorMaker', 'ANCHOR']) {
    assert.ok(t[k] !== undefined, k);
  }
  for (const k of Object.keys(t)) assert.equal(ix[k], t[k], k);
  for (const k of ['Executor', 'graftRunner', 'structuralRunner']) {
    assert.equal(t[k], undefined, k);
    assert.ok(ix[k] !== undefined, k);
  }
});
