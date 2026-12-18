// Faces keyed by their place in a representation (face-keys.ts): shells numbered in the order the items reach them,
// through solids, voids and surface models, B-rep and tessellated alike; an oriented face keyed as the face it turns.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { faceKeys, parseStep } from '../src/index.ts';

const enc = new TextEncoder();
const keysOf = (data: string, rep: number) => {
  const f = parseStep(enc.encode(`ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n`
    + `FILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('X'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\n`
    + 'END-ISO-10303-21;\n'));
  return Object.fromEntries(faceKeys((id) => f.instance(id), rep));
};

test('faceKeys: shells in the order reached, faces by place, each keyed once', () => {
  const data = [
    // A solid with a void, a surface model of the void again and an open shell, a placement skipped.
    "#1=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#9,#2,#3),#99);",
    "#2=BREP_WITH_VOIDS('',#10,(#5));",
    "#3=SHELL_BASED_SURFACE_MODEL('',(#11,#12));",
    "#5=ORIENTED_CLOSED_SHELL('',*,#11,.F.);",
    "#9=AXIS2_PLACEMENT_3D('',#99,$,$);",
    "#10=CLOSED_SHELL('',(#20,#21,#22));",
    "#11=CLOSED_SHELL('',(#23,#30));",
    "#12=OPEN_SHELL('',(#24,#20));",
    "#30=ORIENTED_FACE('',*,#25,.F.);",
  ].join('\n');
  assert.deepEqual(keysOf(data, 1), { 20: '0.0', 21: '0.1', 22: '0.2', 23: '1.0', 25: '1.1', 24: '2.0' });
});

test('faceKeys: tessellated shells and solids; a complex representation; a representation not there', () => {
  const data = [
    "#1=TESSELLATED_SHAPE_REPRESENTATION('',(#3,#2),#99);",
    "#2=TESSELLATED_SOLID('',(#20,#21),$);",
    "#3=TESSELLATED_SHELL('',(#22),$);",
    "#4=(REPRESENTATION('',(#2),#99)SHAPE_REPRESENTATION()TESSELLATED_SHAPE_REPRESENTATION());",
  ].join('\n');
  assert.deepEqual(keysOf(data, 1), { 22: '0.0', 20: '1.0', 21: '1.1' });
  assert.deepEqual(keysOf(data, 4), { 20: '0.0', 21: '0.1' });
  assert.deepEqual(keysOf(data, 7), {});
});
