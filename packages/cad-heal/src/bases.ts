// trimsAsBases: cad-brep's rule 4 (trimAsBasis) on a healed model. Healing's fixes edit the model's columns in place,
// not through the builder's rules, so where one gives an edge the range its use's trimmed p-curve is trimmed to, the
// use keeps the trim; the builder, rebuilding the model (from JSON), would take its basis. Applied last, it makes
// healing's output a fixed point of the builder's rules: a rebuild gives the same model.

import { type BrepData, CURVE_KIND, curveEvaluator, type CurveEvaluator, rowCount, trimAsBasis } from '@ncotb/cad-brep';
import { ModelEdit } from './edit.ts';

/** The model with rule 4 applied to every use (itself where no use changes), and how many uses took their basis. */
export function trimsAsBases(m: BrepData): { model: BrepData; based: number } {
  const I = m.pool.curveInt, evaluators = new Map<number, CurveEvaluator | undefined>();
  // (A trimmed row's ints: its basis, then its sense.)
  const trimOf = (k: number) => m.curve.kind[k] === CURVE_KIND.trimmed
    ? { basis: I[m.curve.int[k]!]!, sense: I[m.curve.int[k]! + 1]! === 1 } : undefined;
  const trims = (k: number) => curveEvaluator(m, k, evaluators)?.range;
  let edit: ModelEdit | undefined, based = 0;
  for (let c = 0; c < rowCount(m, 'coedge'); c++) {
    const pc = m.coedge.pcurve[c]!, e = m.coedge.edge[c]!;
    if (pc < 0 || !trimOf(pc) || m.edge.start[e]! < 0 || m.edge.end[e]! < 0) continue;
    // (An edge without a range, NaN, matches no trim.)
    const range: [number, number] = [m.edge.range[2 * e]!, m.edge.range[2 * e + 1]!];
    const b = trimAsBasis(pc, range, m.edge.sameSense[e] === 1, trimOf, trims);
    if (!b) continue;
    edit ??= new ModelEdit(m);
    edit.set('coedge', 'pcurve', c, b.pcurve);
    if (Number.isNaN(m.coedge.range[2 * c]!) && Number.isNaN(m.coedge.range[2 * c + 1]!)) {
      edit.set('coedge', 'range', 2 * c, b.range[0]), edit.set('coedge', 'range', 2 * c + 1, b.range[1]);
    }
    based++;
  }
  return { model: edit ? edit.finish() : m, based };
}
