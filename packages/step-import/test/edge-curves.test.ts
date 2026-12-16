// lineOnVertices and curveFromFaces on the corpus parts they were made for: bug25415 #418's six lines off their
// planes, which healing otherwise covers with tolerances grown past the error limit, and bug28444 #7107's B-spline off
// its sphere and cylinder. Reads test_corpus/third_party (pull.sh); skipped without it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openAnalysis } from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { type Diagnostic, hasCode } from '@ncotb/cad-scene';
import { healPart } from '../../cad-heal/src/index.ts';
import { importStep } from '../src/index.ts';

const dir = path.resolve(import.meta.dirname, '../../../test_corpus/third_party/gkv311-opencascade-dataset/step');
const module = await init();

async function healed(file: string, id: number) {
  const { scene } = await importStep(new Uint8Array(fs.readFileSync(path.join(dir, file))), { heal: { heal: false } });
  const d = scene.parts.find((p) => p.sources[0]!.id === id)!.brep!.model;
  const on = await healPart(d, {}, module);
  const off = await healPart(d, { fixes: { lineOnVertices: false, curveFromFaces: false } }, module);
  return { on, off };
}

/** Each rebuilt edge's id and kind, and how far its old curve was off (to 2 digits), by the fix's code. */
const rebuilt = (ds: Diagnostic[], code: 'heal.lineOnVertices' | 'heal.curveFromFaces') => ds.flatMap((x) =>
  hasCode(x, code) ? x.data.edges.map((e) => [e.edge.id, e.kind, +e.off.toPrecision(2)]) : []);

/** The edges (by id) whose tolerance healing grew, and those past the error limit. */
function grown(r: Awaited<ReturnType<typeof healPart>>) {
  const a = openAnalysis(new Uint8Array(r.analysis!.buffer)), m = r.model, out = { grown: [] as number[],
    error: [] as number[] };
  for (let e = 0; e < m.edge.id.length; e++) {
    if (!Object.is(a.edge.givenTolerance[e], m.edge.tolerance[e])) out.grown.push(m.edge.id[e]!);
    if (a.edge.toleranceError[e]) out.error.push(m.edge.id[e]!);
  }
  return out;
}

const b25415 = 'bug25415_part_of_hdrv8w64p254_4x2_1016x502h838p.stp';
test(`${b25415} #418: its six lines given their chords, nothing grown; without the fixes, five past the limit`,
  { skip: !fs.existsSync(path.join(dir, b25415)) && 'corpus not fetched' }, async () => {
    const { on, off } = await healed(b25415, 418);
    const lines = rebuilt(on.diagnostics, 'heal.lineOnVertices');
    assert.deepEqual(lines.map((x) => [x[0], x[1]]), [23, 39, 79, 110, 134, 194].map((id) => [id, 'line']));
    // #79's line 2.39 mm off its planes.
    assert.equal(lines.find((x) => x[0] === 79)![2], 2.4);
    assert.deepEqual(rebuilt(on.diagnostics, 'heal.curveFromFaces'), []);
    assert.deepEqual(grown(on), { grown: [], error: [] });
    assert.deepEqual(grown(off).error.toSorted((a, b) => a - b), [23, 39, 79, 110, 134]);
  });

const b28444 = 'nist/bug28444_nist_ftc_06_asme1_ct5240_rd.stp';
test(`${b28444} #7107: the B-spline between a sphere and a cylinder given their circle, its tolerance kept`,
  { skip: !fs.existsSync(path.join(dir, b28444)) && 'corpus not fetched' }, async () => {
    const { on, off } = await healed(b28444, 7107);
    assert.deepEqual(rebuilt(on.diagnostics, 'heal.curveFromFaces'), [[5288, 'circle', 0.93]]);
    assert.deepEqual(rebuilt(on.diagnostics, 'heal.lineOnVertices'), []);
    assert.deepEqual(grown(on).grown.includes(5288), false);
    // Without: grown to about 1 mm to cover it.
    const m = off.model, e = m.edge.id.indexOf(5288);
    assert.ok(m.edge.tolerance[e]! > 0.9, `${m.edge.tolerance[e]}`);
  });
