// No spread into call arguments in the packages' sources except where its length is fixed: each spread element is
// an argument on the stack, and one that grows with the input (an edge's samples, a scene's diagnostics, a part's
// faces) passes the engine's limit on a large model (RangeError: Maximum call stack size exceeded). Use a loop, a
// reduce (Math.max over none is -Infinity, as the spread's), or set() into a typed array; spreads into array literals
// are fine. A spread whose length can't grow goes in ALLOWED with why.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { parse } from 'acorn';

const root = new URL('..', import.meta.url).pathname;

/** Allowed spreads: file, the callee and the spread's expression as written (whitespace folded), and why. */
const ALLOWED: [string, string, string, string][] = [
  ['packages/cad-brep/src/columns.ts', 'String.fromCharCode', 'new Uint8Array(buffer, 0, 4)', 'four bytes'],
  ['packages/cad-brep/src/geometry.ts', 'Math.max', '[0.25, 0.5, 0.75].map((f) => norm(sub(at(f), a)))', 'three'],
  ['packages/cad-brep/src/geometry.ts', 'Math.max', 'given.filter(Number.isFinite)',
    'the uncertainty and two vertices\' tolerances'],
  ['packages/cad-geom/src/core.ts', 'f', 'ptrs', 'a C function\'s arguments'],
  ['packages/cad-geom/src/index.ts', 'core.call', 'args', 'a C function\'s arguments'],
  ['packages/cad-geom/src/index.ts', 'this.fn(name)', 'vals', 'a C function\'s arguments'],
  ['packages/cad-oracle/src/core.ts', 'f', 'ptrs', 'a C function\'s arguments'],
  ['packages/cad-oracle/src/core.ts', 'fn(name)', 'args', 'a C function\'s arguments'],
  ['packages/cad-oracle/src/index.ts', 'this.c.call', 'args', 'a C function\'s arguments'],
  ['packages/cad-heal/src/curves.ts', 'Math.min', 'range', 'a range\'s two ends'],
  ['packages/cad-heal/src/curves.ts', 'Math.max', 'range', 'a range\'s two ends'],
  ['packages/cad-heal/src/curves.ts', 'diagnostics.push', 'growth.diagnostics()', 'at most two'],
  ['packages/cad-heal/src/fix/coincident.ts', 'loop.coedges.splice', 'rev ? [c2, c] : [c, c2]', 'two'],
  ['packages/cad-heal/src/fix/coincident.ts', 'Math.max',
    'qs.map((q) => Math.hypot(q[0] - pt[0], q[1] - pt[1], q[2] - pt[2]))', 'a handful of points named by the caller'],
  ['packages/cad-heal/src/fix/coincident.ts', 'Math.min', 'B', 'a range\'s two ends'],
  ['packages/cad-heal/src/fix/coincident.ts', 'Math.max', 'B', 'a range\'s two ends'],
  ['packages/cad-heal/src/fix/plane.ts', 'reals.push', 'point(at + nk + 3 * j)', 'a point'],
  ['packages/cad-heal/src/fix/plane.ts', 'reals.push', 'point(at + 3 * j)', 'a point'],
  ['packages/cad-heal/src/fix/side.ts', 'pts.push', 'p', 'a point'],
  ['packages/cad-heal/src/fix/side.ts', 'pts.push', 'x.p', 'a fixed count of samples'],
  ['packages/cad-heal/src/fix/side.ts', 'tans.push', 'x.t', 'a fixed count of samples'],
  ['packages/cad-heal/src/fix/sliver.ts', 'Math.min', 'endLines.map((x) => toPolyline(P, 3 * k, x!, x!.length / 3).d)',
    'a sliver\'s two ends'],
  ['packages/cad-heal/src/fix/tolerance.ts', 'Math.min', 'range', 'a range\'s two ends'],
  ['packages/cad-heal/src/fix/tolerance.ts', 'Math.max', 'range', 'a range\'s two ends'],
  ['packages/cad-heal/src/measure.ts', 'near', 'si.u', 'a range\'s two ends'],
  ['packages/cad-heal/src/measure.ts', 'near', 'si.v', 'a range\'s two ends'],
  ['packages/cad-scene/src/compare.ts', 'Math.min', 'rotations(d).map((r) => distance(r, e.pts))',
    'a triangle\'s three rotations'],
  ['packages/cad-scene/src/heal-codes.ts', 'Math.max', 'c.offSurface', 'two'],
  ['packages/cad-scene/src/nearest.ts', 'Math.max', 'lo.map(Math.abs)', 'a point'],
  ['packages/cad-scene/src/nearest.ts', 'Math.max', 'hi.map(Math.abs)', 'a point'],
  ['packages/cad-scene/src/rigid.ts', 'Math.max', 'next.map((v, i) => Math.abs(v - x[i]!))', 'a 3 x 3 matrix'],
  ['packages/cad-scene/src/transforms.ts', 'Math.max', 'len', 'three axes'],
  ['packages/cad-scene/src/transforms.ts', 'Math.min', 'len', 'three axes'],
  ['packages/cad-scene/src/tree-import.ts', 'Math.max', 'Array.from(a, Math.abs)', 'a 4 x 4 matrix'],
  ['packages/cad-scene/src/tree-import.ts', 'Math.max', 'Array.from(b, Math.abs)', 'a 4 x 4 matrix'],
  ['packages/gltf-export/src/index.ts', 'String.fromCharCode', 'bytes.subarray(i, i + 3 * 8192)',
    'chunks of 24 576 bytes'],
  ['packages/kerne-cli/src/convert.ts', 'this.inner.tessellate', 'a', 'a method\'s arguments passed on'],
  ['packages/kerne-gui/src/appearance-dialog.ts', 's.replaceChildren',
    'list.map(([v, t]) => new Option(t, v))', 'a select\'s own few options'],
  ['packages/kerne-gui/src/camera.ts', 'THREE.Vector3', 'v.dir', 'a vector'],
  ['packages/kerne-gui/src/camera.ts', 'THREE.Vector3', 'v.up', 'a vector'],
  ['packages/kerne-gui/src/camera.ts', 'THREE.Vector3', 'signs', 'a vector'],
  ['packages/kerne-gui/src/camera.ts', 'THREE.Vector3', 'look.dir', 'a vector'],
  ['packages/kerne-gui/src/camera.ts', 'THREE.Vector3', 'look.up', 'a vector'],
  ['packages/kerne-gui/src/camera.ts', '_z.set', 'VIEWS.iso.dir', 'a vector'],
  ['packages/kerne-gui/src/camera.ts', 'z.set', 'VIEWS.iso.dir', 'a vector'],
  ['packages/kerne-gui/src/gnomon.ts', 'Math.max', 'a', 'a vector\'s three components'],
  ['packages/kerne-gui/src/gnomon.ts', 'THREE.Vector3', 'VIEWS[view].dir', 'a vector'],
  ['packages/kerne-gui/src/gnomon.ts', 'THREE.Vector3', 'VIEWS[view].up', 'a vector'],
  ['packages/kerne-gui/src/gnomon.ts', 'Math.min',
    'others.map((p) => Math.hypot(p.x - (origin.x + s * size), p.y - origin.y))', 'the gnomon\'s other labels'],
  ['packages/kerne-gui/src/gnomon.ts', 'THREE.Vector3', 'VIEWS[v].dir', 'a vector'],
  ['packages/kerne-gui/src/load-fit.ts', 'THREE.Vector3', 'bounds.center', 'a point'],
  ['packages/kerne-gui/src/scene-graph.ts', 'obj.position.set', 'mesh.origin', 'a point'],
  ['packages/kerne-gui/src/selection.ts', 'THREE.Vector3', 's.center', 'a point'],
  ['packages/kerne-gui/src/ui.ts', '(folder.controllers as unknown[]).splice',
    'order.filter((c) => !(c instanceof GUI))', 'a folder\'s own controls'],
  ['packages/kerne-gui/src/ui.ts', 'folder.folders.splice', 'folders', 'a folder\'s own folders'],
  ['packages/kerne-gui/src/ui.ts', 'all.splice', 'order', 'a folder\'s own controls and folders'],
  ['packages/kerne-gui/src/ui.ts', 'interaction.add', 'TAP_MARK_RANGE', 'a slider\'s range and step'],
  ['packages/kerne-gui/src/ui.ts', 'interaction.add', 'DOUBLE_TAP_RANGE', 'a slider\'s range and step'],
  ['packages/kerne-gui/src/viewer.ts', 'this.camera.up.set', 'VIEWS.iso.up', 'a vector'],
  ['packages/kerne-gui/src/viewer.ts', 'this.camera.position.set', 'VIEWS.iso.dir', 'a vector'],
  ['packages/kerne-gui/src/viewer.ts', 'THREE.Vector3', 'own.center', 'a point'],
  ['packages/step-export/src/export.ts', 'out.push', 'stepContext(ids, assemblyCtx, unit, undefined, schemaName === '
    + '\'ap214\')', 'a context\'s few lines'],
  ['packages/step-export/src/geometry.ts', 'Math.min', 'r', 'a range\'s two ends'],
  ['packages/step-export/src/geometry.ts', 'Math.max', 'r', 'a range\'s two ends'],
  ['packages/step-export/src/geometry.ts', 'out.push', 'stepContext(ids, contextId, U, info.uncertainty === '
    + 'undefined ? undefined : len(info.uncertainty), opts.derivedDimensions)', 'a context\'s few lines'],
  ['packages/step-import/src/tessellated.ts', 'f.positions.push', 'at', 'a point'],
  ['packages/step-import/src/tessellated.ts', 'out.push', 'at', 'a point'],
  ['packages/step-import/src/tessellated.ts', 'pts.push', 'at', 'a point'],
  ['packages/step-import/src/tessellated.ts', 'line.push', 'point', 'a point'],
  ['packages/step-parser/src/extract/styles.ts', 'Math.max', 'c', 'a colour\'s three components'],
  ['packages/step-parser/src/subset.ts', 'items.push', 'wrapper(file, ix.ids[roots[0]!]!)', 'a wrapper\'s few lines'],
  ['packages/tess-kerne/src/index.ts', 'm._tc_set_fan_rules', 'this.fanRules', 'a C function\'s arguments'],
  ['packages/tess-kerne/src/index.ts', 'm._tc_set_cap', 'this.cap', 'a C function\'s arguments'],
];
/** Callees whose spread is always a fixed-size vector. */
const FIXED = new Set(['Math.hypot']);

type Node = { type: string; start: number; end: number; [k: string]: unknown };

/** Every spread into call or new arguments in a TypeScript source: [callee, spread expression, line]. */
export function spreadsIn(text: string): [string, string, number][] {
  const ast = parse(stripTypeScriptTypes(text), { ecmaVersion: 'latest', sourceType: 'module' }) as unknown as Node;
  const fold = (n: Node) => text.slice(n.start, n.end).replace(/\s+/g, ' ');
  const out: [string, string, number][] = [];
  const walk = (n: unknown) => {
    if (!n || typeof (n as Node).type !== 'string') return;
    const x = n as Node;
    if (x.type === 'CallExpression' || x.type === 'NewExpression') {
      for (const a of x.arguments as Node[]) if (a.type === 'SpreadElement') {
        out.push([fold(x.callee as Node), fold(a.argument as Node), text.slice(0, a.start).split('\n').length]);
      }
    }
    for (const v of Object.values(x)) if (Array.isArray(v)) v.forEach(walk); else walk(v);
  };
  walk(ast);
  return out;
}

test('spreads: none into call arguments in the packages\' sources but those allowed (fixed lengths)', () => {
  const files = execFileSync('git', ['ls-files', 'packages/*/src/*.ts', 'packages/*/src/**/*.ts'], { cwd: root,
    encoding: 'utf8' }).split('\n').filter((f) => f && !f.endsWith('.d.ts'));
  const allowed = new Set(ALLOWED.map(([f, c, a]) => `${f}\t${c}\t${a}`));
  const seen = new Set<string>(), found: string[] = [];
  for (const f of files) {
    for (const [callee, arg, line] of spreadsIn(fs.readFileSync(root + f, 'utf8'))) {
      const k = `${f}\t${callee}\t${arg}`;
      if (FIXED.has(callee)) continue;
      if (allowed.has(k)) seen.add(k);
      else found.push(`${f}:${line}: ${callee}(...${arg})`);
    }
  }
  assert.deepEqual(found, [], 'spreads into call arguments: a loop, a reduce or set() instead, or ALLOWED with why');
  // (An entry nothing matches any more is stale: removed.)
  assert.deepEqual([...allowed].filter((k) => !seen.has(k)), []);
});

test('spreads: found in calls and new, not in array literals; each by its callee and expression', () => {
  const src = 'const a: number[] = [];\nconst n = [...a];\na.push(...a.map((x) => x + 1));\n'
    + 'Math.max(1, ...a);\nnew Set<number>(...[a]);\nf({ ...o });\n';
  assert.deepEqual(spreadsIn(src), [['a.push', 'a.map((x) => x + 1)', 3], ['Math.max', 'a', 4], ['Set', '[a]', 5]]);
});
