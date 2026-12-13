// Export...: a modal with the format and its options, kerne-cli convert's (export-model.ts), shown for the format
// chosen, and whether to apply the viewer's hiding and opacity (export-shown.ts); the choices kept for next time in
// this page.

import { showDialog } from './dialog.ts';
import { LENGTH_UNITS } from '@ncotb/cad-scene';
import { DEFAULT_EXPORT, EXPORT_FORMATS, type ExportFormat, type ExportRequest }
  from './export-formats.ts';

/** The dialog's choices: the request's options, and the viewer's hiding and opacity applied or not. */
export type ExportChoice = Omit<ExportRequest, 'name' | 'bin' | 'shown'> & { shown: boolean };

/** The last choices made in this page (not remembered across reloads: settings-store.ts). */
let last: ExportChoice | undefined;

/** The last choices made in this page (kerne-cli convert's defaults the first time). */
export function rememberedExport(): ExportChoice {
  return last ? { ...last } : { ...DEFAULT_EXPORT, shown: false };
}

/**
 * The options the dialog shows, each with the formats it applies to (`lines`: those with lines; gltf; 3mf; `meshes`:
 * the mesh formats, not STEP; `stepMeshes`: STEP in AP242).
 */
const BOXES: [keyof ExportChoice, string, 'all' | 'lines' | 'gltf' | 'gltfFile' | 'threemf' | 'meshes'
  | 'stepMeshes'][] = [
  ['edges', 'B-rep edges', 'lines'],
  ['curves', 'Curves and points', 'lines'],
  ['doubleSided', 'Double-sided faces', 'lines'],
  ['unlitLines', 'Unlit lines', 'gltf'],
  ['instancing', 'GPU instancing (EXT_mesh_gpu_instancing)', 'gltf'],
  ['embed', 'Embed the buffer (else a .bin saved beside it)', 'gltfFile'],
  ['colorgroup', 'Colours as colorgroup (else basematerials)', 'threemf'],
  ['assembly', 'The assembly as components (else an item per placed part)', 'threemf'],
  ['surfaces', 'Open meshes as surfaces (else left out)', 'threemf'],
  ['stepMeshes', "B-rep parts' meshes beside them", 'stepMeshes'],
  ['keepHidden', 'Keep hidden instances (written hidden)', 'meshes'],
  ['keepEmpty', 'Keep empty nodes', 'lines'],
  ['extras', "Our extras (kerne's metadata)", 'meshes'],
  ['shown', "Apply the viewer's hiding and opacity", 'all'],
];

/** Asks for a format and its options, starting from `start`; undefined if cancelled. */
export async function askExport(start: ExportChoice): Promise<ExportChoice | undefined> {
  const c: ExportChoice = { ...start };
  const box = document.createElement('div');
  const format = document.createElement('select');
  for (const [k, f] of Object.entries(EXPORT_FORMATS)) format.add(new Option(f.label, k));
  format.value = c.format;
  format.dataset.key = 'format';
  const fl = document.createElement('label');
  fl.textContent = 'Format';
  fl.append(format);
  box.append(fl);
  // The node exported alone (a node's Export... fills it in; File's leaves it empty, the whole model).
  const sl = document.createElement('label');
  sl.textContent = 'Sub-tree';
  const sub = Object.assign(document.createElement('input'), { type: 'text', value: c.subtree ?? '',
    placeholder: 'empty: the whole model', spellcheck: false, autocomplete: 'off' });
  sub.dataset.key = 'subtree';
  sub.addEventListener('input', () => { c.subtree = sub.value.trim(); });
  sl.append(sub);
  box.append(sl);
  const rows: { row: HTMLElement; when: (typeof BOXES)[number][2] }[] = [];
  for (const [key, text, when] of BOXES) {
    const row = document.createElement('label');
    row.className = 'check';
    const input = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !!c[key] });
    input.dataset.key = key;
    input.addEventListener('change', () => { (c as Record<string, unknown>)[key] = input.checked; });
    row.append(input, text);
    box.append(row);
    rows.push({ row, when });
  }
  // glTF's compression and Draco's bits.
  const comp = document.createElement('label');
  comp.textContent = 'Compression';
  const compression = document.createElement('select');
  for (const [v, t] of [['draco', 'Draco (KHR_draco_mesh_compression)'],
    ['meshopt', 'meshopt (EXT_meshopt_compression)'], ['none', 'None']]) compression.add(new Option(t, v));
  compression.value = c.compression;
  compression.dataset.key = 'compression';
  comp.append(compression);
  const bitsRow = document.createElement('label');
  bitsRow.textContent = "Draco's position bits (1 to 30)";
  const bits = Object.assign(document.createElement('input'), { type: 'number', min: '1', max: '30', step: '1',
    value: String(c.dracoBits) });
  bitsRow.append(bits);
  // STEP's schema.
  const schemaRow = document.createElement('label');
  schemaRow.textContent = 'Schema';
  const schema = document.createElement('select');
  for (const [v, t] of [['ap242', 'AP242'], ['ap214', 'AP214 (older readers; no tessellated geometry)']]) {
    schema.add(new Option(t, v));
  }
  schema.value = c.stepSchema;
  schema.dataset.key = 'stepSchema';
  schemaRow.append(schema);
  box.append(schemaRow);
  // The length unit: the format's default (STEP's and 3MF's the source's, glTF's metres), or one chosen.
  const unitRow = document.createElement('label');
  unitRow.textContent = 'Unit';
  const unit = document.createElement('select');
  unit.add(new Option('Default', 'default'));
  const unitNames: Record<string, string> = { mm: 'millimetre', cm: 'centimetre', m: 'metre', in: 'inch',
    ft: 'foot' };
  for (const k of Object.keys(LENGTH_UNITS)) unit.add(new Option(`${unitNames[k] ?? k} (${k})`, k));
  unit.value = c.unit;
  unit.dataset.key = 'unit';
  unitRow.append(unit);
  const unitNote = document.createElement('p');
  unitNote.className = 'warning';
  unitNote.dataset.key = 'unitNote';
  box.append(unitRow, unitNote);
  box.append(comp, bitsRow);
  const show = () => {
    const f = EXPORT_FORMATS[c.format];
    for (const { row, when } of rows) row.hidden = !(when === 'all' || (when === 'lines' && f.lines) ||
      (when === 'gltf' && f.gltf) || (when === 'gltfFile' && c.format === 'gltf') || (when === 'threemf' && f.threemf)
      || (when === 'meshes' && !f.step) || (when === 'stepMeshes' && f.step && c.stepSchema === 'ap242'));
    schemaRow.hidden = !f.step;
    const metres = f.gltf;
    unit.options[0]!.text = metres ? 'Default: metre (the format\'s)' : 'Default: the source\'s, else millimetre';
    unitNote.textContent = metres && c.unit !== 'default' && c.unit !== 'm' ? 'glTF '
      + 'readers take lengths for metres whatever is written: other applications will show the model at the wrong '
      + 'size.' : '';
    unitNote.hidden = !unitNote.textContent;
    comp.hidden = !f.gltf;
    bitsRow.hidden = !f.gltf || c.compression !== 'draco';
  };
  format.addEventListener('change', () => {
    c.format = format.value as ExportFormat;
    show();
  });
  schema.addEventListener('change', () => {
    c.stepSchema = schema.value as ExportChoice['stepSchema'];
    show();
  });
  unit.addEventListener('change', () => {
    c.unit = unit.value as ExportChoice['unit'];
    show();
  });
  compression.addEventListener('change', () => {
    c.compression = compression.value as ExportChoice['compression'];
    show();
  });
  bits.addEventListener('change', () => {
    const v = Math.round(Number(bits.value));
    c.dracoBits = Number.isFinite(v) ? Math.min(30, Math.max(1, v)) : DEFAULT_EXPORT.dracoBits;
    bits.value = String(c.dracoBits);
  });
  show();
  const r = await showDialog({ key: 'export', title: 'Export', body: [], content: box,
    buttons: [{ label: 'Export...', value: 'export', primary: true }, { label: 'Cancel', value: 'cancel' }] });
  if (r.button !== 'export') return undefined;
  // (The sub-tree not kept: the next File's Export... is the whole model's.)
  const { subtree: _, ...kept } = c;
  last = kept;
  return c;
}
