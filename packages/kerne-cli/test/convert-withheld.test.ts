// convert's summary of the faces withheld (withheldOf): their criteria as tessellateScene's triage classed them, at
// the deflection the target floors the part's to, not the one asked.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrepBuilder } from '../../cad-brep/src/builder.ts';
import { box } from '../../cad-brep/test/models.ts';
import { quads } from '../../cad-scene/test/meshes.ts';
import { CHECK, coded, oracleMeasures, type Scene, type TessellationResult, type Tessellator, tessellateScene }
  from '@ncotb/cad-scene';
import { withheldOf } from '../src/convert.ts';
import { oracleHere } from '@ncotb/kerne-workers';

// (cad-oracle as this thread's mesh judge, as each worker has it: results are recorded or tidied here too.)
await oracleHere();

test('withheldOf: a 140 m part\'s withheld face 4 mm off its surface is in error by crit-area alone under '
  + 'rendering (1.4 mm its floored deflection), by crit-distance and crit-angle too under manufacturing (0.1 mm)',
  async () => {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const shell = box(b, [40_000, 60_000, 120_000]);
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: shell, sense: true }], id: 100 }),
    id: 101 });
  const model = b.finish();
  // Its first face stated half again its area (short by a third: crit-area an error under both targets), 4 mm off its
  // surface (crit-distance: 2.9 x 1.4 mm, a warning under rendering; 40 x 0.1 mm, an error), and its normals 1.5 rad
  // off (crit-angle: 3 x the 0.5 rad asked, a warning under rendering, an error under manufacturing).
  const face = quads(model).faces[0]!.entityId!;
  const oracle = oracleMeasures(model).map((o) => (o.entityId === face ? { ...o, area: o.area * 1.5 } : o));
  const result = (): TessellationResult => ({ ...quads(model), oracle,
    measures: oracle.map((o) => ({ entityId: o.entityId, area: o.area, perimeter: o.perimeter, valid: true })),
    reported: [{ entityId: face, deflectionCheck: CHECK.measured, maxSurfaceDeflectionMillimeters: 4,
      surfaceAngleCheck: CHECK.measured, maxSurfaceAngleDeviationRadians: 1.5, expected: 2 }] });
  const backend: Tessellator = { info: { name: 'fake', version: '1', license: 'A', formats: ['cad-brep'],
    supportsFaceIds: true, supportsEdges: true, supportsCurves: true },
  init: async () => {}, tessellate: async () => result(), dispose: () => {} };
  const d = { linearDeflection: 0.1, angularDeflection: 0.5, edgeAngularDeflection: 0.2 };
  const summary = async (target: 'rendering' | 'manufacturing') => {
    const scene = { roots: [], parts: [{ name: 'box', sources: [{ id: 7 }], origin: [0, 0, 0], lods: [],
      brep: { model } }], diagnostics: [], materials: [] } as unknown as Scene;
    const { diagnostics } = await tessellateScene(scene, backend, { ...d, target, join: false, fill: false,
      forExport: true });
    return withheldOf(diagnostics);
  };
  assert.deepEqual(await summary('rendering'), { faces: 1, byCriterion: { 'crit-area': 1 } });
  assert.deepEqual(await summary('manufacturing'), { faces: 1,
    byCriterion: { 'crit-area': 1, 'crit-distance': 1, 'crit-angle': 1 } });
});

test('withheldOf: every part\'s target.summary summed, its faces withheld and in error by criterion; a part whose '
  + 'faces in error were kept (keepFailingFaces) counts none', () => {
  const words = { name: 'manufacturing' as const, minAngle: 0.17 };
  const summary = (withheld: number[], errors: { criterion: 'crit-area' | 'crit-distance'; faces: number[] }[],
    kept?: number[]) => coded('warning', 'target.summary', { target: words, withheld, ...(kept ? { kept } : {}),
    warned: [], errors, warnings: [] });
  assert.deepEqual(withheldOf([
    summary([3, 5], [{ criterion: 'crit-area', faces: [3, 5] }, { criterion: 'crit-distance', faces: [5] }]),
    coded('info', 'fallback.noBetter', { primary: 'a', fallback: 'b', problems: [], target: 'manufacturing' }),
    summary([8], [{ criterion: 'crit-distance', faces: [8] }]),
    summary([], [{ criterion: 'crit-area', faces: [9] }], [9]),
  ]), { faces: 3, byCriterion: { 'crit-area': 2, 'crit-distance': 2 } });
});
