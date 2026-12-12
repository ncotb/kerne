// A written part read back as the importer reads a part: its shape representation's items through step-import's
// stepBrep, with the length unit, angle unit and uncertainty of the representation's context. For checks of the
// writer (unit tests, corpus_checks/step_route.ts).

import type { BrepData } from '@ncotb/cad-brep';
import type { DiagnosticData } from '@ncotb/cad-scene';
import { type Diagnostic, openModel, parseStep, Reader, Units } from '@ncotb/step-parser';
import { stepBrep } from '../../step-import/src/brep.ts';

/** What reading the part's model said: import.brep's words, severity and data. */
export interface ReadBackWarning {
  message: string;
  severity: 'error' | 'warning' | 'info';
  data: DiagnosticData['import.brep'];
}

export async function readBack(data: Uint8Array, rootId: number):
  Promise<{ brep: BrepData; warnings: ReadBackWarning[]; diagnostics: Diagnostic[] }> {
  const model = await openModel(parseStep(data));
  const r = new Reader(model);
  const root = model.resolve(rootId);
  if (root < 0) throw new Error(`no #${rootId}`);
  const context = new Units(r).ofRepresentation(root);
  const mm = (context?.lengthUnit?.factor ?? 0.001) * 1000;
  const warnings: ReadBackWarning[] = [];
  const { brep } = stepBrep(r, r.refs(root, 'items'), { length: mm, angle: context?.planeAngleUnit?.factor ?? 1,
    ...(context?.uncertainty !== undefined ? { uncertainty: context.uncertainty * 1000 } : {}) },
  (message, severity, x) => warnings.push({ message, severity, data: x }));
  return { brep, warnings, diagnostics: [...model.diagnostics, ...r.diagnostics] };
}
