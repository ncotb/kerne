// Import...: a modal with where the model comes from (an address typed or chosen among the demo models, or files
// picked once it's answered) and the import's choices (import-choice.ts): what to take, where it goes, healing's and
// the importers' options, mesh edge detection's values, whether the source is kept in the file, and whether these
// become later imports' defaults in this page (never across sessions).

import { GUI } from 'three/addons/libs/lil-gui.module.min.js';
import { HEAL_FIXES } from '@ncotb/cad-heal/options';
import { TEXT_ENCODINGS } from '@ncotb/step-import';
import { showDialog } from './dialog.ts';
import { typedPast } from './export-dialog.ts';
import type { ImportChoice } from './import-choice.ts';

/** What the dialog is answered with: the choices, and an address typed (`url`) or files to be picked (`files`). */
export type ImportAsked = { choice: ImportChoice; asDefaults: boolean } & ({ url: string } | { files: true });

/** The line's keys a choice can be at fault at (import-choice.ts's importLine), as the dialog names its controls. */
const FAULTS: Readonly<Record<string, string>> = { subtree: 'Sub-tree', under: 'Under', t: 'the position',
  r: 'the turn (an axis of no length?)', 'heal-fit': 'the fit tolerance', crease: 'the crease angle',
  edges: 'mesh edge detection\'s values' };

/**
 * Asks what to import and how, starting from `start` and the address `url`; undefined if cancelled. `check` says
 * where a choice is no import's (a key of its line), asked before the dialog is left: one at fault is said and the
 * dialog shown again as it was. `defaults`: what Defaults sets the choices back to. `picker`: demo.ts's, under the
 * choices, which fills the address.
 */
export async function askImport(o: { start: ImportChoice; url: string; picker?: () => HTMLElement;
  check(c: ImportChoice): string | undefined; defaults(): ImportChoice; asDefaults: boolean;
  /**
   * An import being edited, as its title names it (`a2: bracket.step`): its source stays what it is, so no address,
   * demo models or files are asked, and the answer is `{ files: true }` with the choices.
   */
  editing?: string }): Promise<ImportAsked | undefined> {
  const c: ImportChoice = { ...o.start, fixes: { ...o.start.fixes } };
  const more = { asDefaults: o.asDefaults };
  let url = o.url, fault: string | undefined;
  // (Made once: shown again after a fault, its folders are as they were left.)
  const gui = new GUI({ title: 'Import', autoPlace: false });
  gui.domElement.classList.add('cv-settings');
  gui.$title.hidden = true;
  const refresh = () => {
    for (const k of gui.controllersRecursive()) k.updateDisplay();
    subtree.enable(c.take === 'subtree');
    for (const k of healing) k.enable(c.heal);
    for (const k of detection) k.enable(c.edges);
  };
  const take = gui.addFolder('What to take').close();
  take.add(c, 'take', { Everything: 'all', 'One node and what\'s beneath it': 'subtree', 'The parts alone': 'parts',
    'The definitions, placed nowhere': 'definitions' }).name('Take').onChange(refresh);
  const subtree = take.add(c, 'subtree').name('Sub-tree');
  subtree.domElement.title = 'The node taken alone: its tree path in the file';
  const where = gui.addFolder('Where it goes').close();
  where.add(c, 'under').name('Under').domElement.title = 'The name of the component it goes under (as a1.3); '
    + 'empty: the root';
  for (const k of ['x', 'y', 'z'] as const) where.add(c, k).name(`${k.toUpperCase()} (mm)`);
  for (const k of ['axisX', 'axisY', 'axisZ'] as const) where.add(c, k).name(`Turn axis ${k.slice(4)}`);
  where.add(c, 'angle').name('Turn angle (degrees)');
  const heal = gui.addFolder('Healing').close();
  heal.add(c, 'heal').name('Heal B-reps').onChange(refresh);
  const healing: { enable(on: boolean): unknown }[] = [
    typedPast(heal.add(c, 'healFit', 0.0001, 0.1).name('P-curve fit tolerance (mm)'))];
  const fixes = heal.addFolder('Fixes').close();
  for (const f of HEAL_FIXES) healing.push(fixes.add(c.fixes, f).name(f));
  const reading = gui.addFolder('Reading').close();
  reading.add(c, 'dropDegenerate').name('Drop degenerate triangles');
  reading.add(c, 'repairNestedEdges').name('Repair nested edges (STEP)');
  reading.add(c, 'creaseAngle', 0, 180, 1).name('Crease angle (3MF, STL, OBJ)');
  reading.add(c, 'encoding', ['auto', ...TEXT_ENCODINGS]).name('Text encoding (STEP)');
  const edges = gui.addFolder('Mesh edge detection').close();
  edges.add(c, 'edges').name('Detect on meshes without edges').onChange(refresh);
  const detection = [edges.add(c, 'edgeAngle', 0, 180, 1).name('Angle (degrees)'),
    typedPast(edges.add(c, 'edgeGrid', 0.0001, 1).name('Weld tolerance (mm)'))];
  gui.add(c, 'keep').name('Keep the original in the file');
  if (o.editing === undefined) gui.add(more, 'asDefaults').name('Use these as the defaults for later imports');
  refresh();
  for (;;) {
    const box = document.createElement('div');
    box.className = 'cv-import-options';
    box.append(gui.domElement);
    const picker = o.editing === undefined ? o.picker?.() : undefined;
    if (picker) box.append(picker);
    // (Drawn right to left: Import, Choose files..., Cancel, Defaults; an import edited: OK, Cancel, Defaults.)
    const r = await showDialog({ key: 'import', content: box,
      title: o.editing === undefined ? 'Import' : `Edit ${o.editing}`,
      body: fault ? [`Not an import as it is: ${FAULTS[fault] ?? fault}.`] : [],
      ...(o.editing === undefined ? { input: { label: 'URL', value: url,
        placeholder: 'https://..., or a path within the content root', top: true, noFocus: true } } : {}),
      buttons: [...(o.editing === undefined ? [{ label: 'Import', value: 'url', primary: true },
        { label: 'Choose files...', value: 'files' }] : [{ label: 'OK', value: 'files', primary: true }]),
      { label: 'Cancel', value: 'cancel' }, { label: 'Defaults', value: 'defaults', action: () => {
        const d = o.defaults();
        Object.assign(c.fixes, d.fixes);
        Object.assign(c, { ...d, fixes: c.fixes });
        refresh();
      } }] });
    url = r.input?.trim() ?? '';
    fault = r.button === 'url' || r.button === 'files' ? o.check(c) : undefined;
    if (fault) continue;
    gui.destroy();
    if (r.button !== 'url' && r.button !== 'files') return undefined;
    if (r.button === 'files') return { choice: c, asDefaults: more.asDefaults, files: true };
    // (Import with no address: files are what's left to take it from.)
    return { choice: c, asDefaults: more.asDefaults, ...(url ? { url } : { files: true as const }) };
  }
}
