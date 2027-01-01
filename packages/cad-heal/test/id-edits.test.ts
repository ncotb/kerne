// Healing keeps ids (cad-brep's README, "Editing a part in a scene"): every fixture healed with each fix alone and all
// together, cad-brep's idEdits finding nothing and validateBrep none of its id rules broken; and each fix shown to act
// on some fixture (a warning it says, or a tolerance it grew), so a fix the fixtures stop exercising fails here rather
// than passing unchecked.
import assert from 'node:assert/strict';
import test from 'node:test';
import { type BrepBuilder, type BrepData, idEdits, validateBrep } from '@ncotb/cad-brep';
import { init } from '@ncotb/cad-geom';
import { type Diagnostic, hasCode, healFix } from '@ncotb/cad-scene';
import { HEAL_FIXES, type HealFix, healPart } from '../src/index.ts';
import { ballWithFlat, bsplineCylinder, cylinderSide, looseTorusPatch, planeArc, planeHalves, sphereOverPole,
  strayPole, UP, wireLine } from './models.ts';
import { healParts } from './scene.ts';
import { apart, bareSurfaces, boxFaces, can, corners, finned, halfCaps, joinFace, overshoot, poleEdges, rebuildBox,
  planted, seamTrimmed, sewPart, shellOf, spindle, strip, touching } from './fixtures.ts';
import { box } from '../../cad-brep/test/models.ts';

const module = await init();

/** validateBrep's codes for its id rules (some fixtures heal under one fix to models its other rules refuse). */
const ID_CODES: string[] = ['brep.noId', 'brep.idPastCounter', 'brep.duplicateId', 'brep.copyWithoutRow',
  'brep.copyIds', 'brep.copyIdTwice', 'brep.copyPathId'];

/** A box 1e-8 thick, a solid of its own, before the rest of a model (sliverCollapse removes its sides). */
const thinBox = (b: BrepBuilder) => {
  const s = box(b, [1, 1, 1e-8], [100, 0, 0], 100);
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'solid', members: [{ ref: s, sense: true }] }) });
};

/**
 * The fixtures, by name: models.ts' and scene.ts', and fixtures.ts' as the tests of the fixes they're named for build
 * them.
 */
function fixtures(): { name: string; model: BrepData }[] {
  return [...healParts(),
    { name: 'cylinder up a period', model: cylinderSide(UP).finish() },
    { name: 'arc lifted, end off', model: planeArc(undefined, undefined, 0.01, 0.01).finish() },
    { name: 'sphere over its pole', model: sphereOverPole().finish() },
    { name: 'B-spline cylinder', model: bsplineCylinder({ kind: 'line', point: [1, 0], direction: [0, 1],
      magnitude: 1 }).finish() },
    { name: 'wire end off', model: wireLine(0.01).finish() },
    { name: 'stray pole', model: strayPole().finish() },
    { name: 'ball with a flat', model: ballWithFlat({ cap: true }).finish() },
    { name: 'loose torus patch, clockwise', model: looseTorusPatch(false).finish() },
    { name: 'plane halves', model: planeHalves().finish() },
    { name: 'seam trim short of the range', model: seamTrimmed(5 * (1 - 1e-8)) },
    { name: 'seam trim past the range', model: seamTrimmed(5 * (1 + 1e-8)) },
    { name: 'can, its side\'s and dome\'s loops reversed', model: can({ side: 'loops', dome: 'loops' }) },
    { name: 'strip', model: strip([5, 0.0004 - 0.0006, 0.002]) },
    { name: 'overshoot', model: overshoot(0.2) },
    { name: 'corners', model: corners() },
    { name: 'touching, a neighbour', model: touching({ neighbour: true }) },
    { name: 'vertex apart', model: apart({ h: 1.2 }) },
    { name: 'half caps', model: halfCaps() },
    { name: 'pole edges', model: poleEdges() },
    { name: 'ball with a cap, a thin box before', model: ballWithFlat({ cap: true, before: thinBox }).finish() },
    { name: 'hole chained the outer loop\'s way', model: joinFace({ turn: [2], hole: true, holeAll: true }) },
    { name: 'fin with a hole', model: finned({ th: 0.001, hole: true }) },
    { name: 'flat lens', model: shellOf([{ lens: 0.001 }]) },
    { name: 'box\'s bottom lines off along its normal', model: sewPart(boxFaces(10),
      { lineShift: (f, i) => (f === 0 && i >= 0 ? [0, 0, -0.015] : [0, 0, 0]) }) },
    { name: 'loose box faces, their items holding their ids', model: sewPart(boxFaces(10),
      { hold: 'loose', items: true, itemRowIds: true }) },
    { name: 'box\'s edge moved off', model: rebuildBox({ shift: [0, -0.3, -0.4], pcurves: true }).d },
    { name: 'bare surfaces, a spindle facing in', model: bareSurfaces(spindle(true)) },
    { name: 'a plate\'s top outline run with its hole', model: planted() }];
}

/** The fixes a heal says acted: those its warnings and errors name, and those its tolerances' growth names. */
function acted(diagnostics: Diagnostic[]): Set<string> {
  const out = new Set<string>();
  for (const d of diagnostics) {
    if (d.severity === 'info') continue;
    const f = healFix(d);
    if (f) out.add(f);
    if (hasCode(d, 'heal.tolerancesGrown')) for (const g of d.data.growers) out.add(g);
  }
  return out;
}

const only = (on: readonly HealFix[]) => Object.fromEntries(HEAL_FIXES.map((f) => [f, on.includes(f)]));

/** The fixes a fix runs inside, on with it when it's tried alone: loopsReversed runs in orientShells' block. */
const WITHIN: Partial<Record<HealFix, HealFix[]>> = { loopsReversed: ['orientShells'] };

test('healing keeps ids: every fixture, each fix alone and all together; every fix acting on some fixture',
  async () => {
    const acting = new Set<string>(), problems: string[] = [];
    for (const { name, model } of fixtures()) {
      for (const on of [...HEAL_FIXES.map((f) => [f, ...WITHIN[f] ?? []]), HEAL_FIXES]) {
        const h = await healPart(model, { fixes: only(on) }, module);
        const p = idEdits(model, h.model);
        const e = validateBrep(h.model).filter((x) => ID_CODES.includes(x.code)).map((x) => ({ code: x.code,
          data: x.data }));
        if (p.length || e.length) {
          problems.push(`${name}, ${on === HEAL_FIXES ? 'all' : on[0]}: ${JSON.stringify(p)} ${JSON.stringify(e)}`);
        }
        if (on !== HEAL_FIXES && acted(h.diagnostics).has(on[0]!)) acting.add(on[0]!);
      }
    }
    assert.deepEqual(problems, []);
    assert.deepEqual(HEAL_FIXES.filter((f) => !acting.has(f)), []);
  });

test('a fix acts by a warning or error it says, or a tolerance it grew; not by an info', () => {
  const said = (severity: Diagnostic['severity'], code: string, data: object) =>
    ({ severity, message: '', code, data }) as Diagnostic;
  assert.deepEqual([...acted([said('info', 'heal.flatPieceDropped', { faces: [1] })])], []);
  assert.deepEqual([...acted([said('warning', 'heal.flatPieceDropped', { faces: [1] })])], ['flatPieceDrop']);
});
