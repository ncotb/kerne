// Export...: a modal with the format and its options, kerne-cli convert's (export-model.ts), shown for the format
// chosen, and whether to apply the viewer's hiding and opacity (export-shown.ts); below the format, B-rep meshing...,
// a modal of its own with a copy of B-Rep Meshing's settings the export's meshes meet (export-formats.ts's
// ExportMeshing: the viewer's, the format's target, unless chosen here); the choices kept for next time in this page,
// never across sessions.

import { GUI } from 'three/addons/libs/lil-gui.module.min.js';
import { type FailingParts, LENGTH_UNITS, TARGET_NAMES, type TargetName } from '@ncotb/cad-scene';
import { MAX_MIN_ANGLE_DEGREES } from '@ncotb/tess-kerne/options';
import { showDialog } from './dialog.ts';
import { DEFAULT_EXPORT, EXPORT_FORMATS, type ExportFormat, type ExportMeshing, type ExportRequest,
  meshingOf, stepMeshesOf, writesMeshes } from './export-formats.ts';
import { BACKEND_NAMES, fallbackFor, MAX_DEFLECTION_ANGLE_DEGREES, profileSettings }
  from './tessellation.ts';

/**
 * The dialog's choices: the request's options, and the viewer's hiding and opacity applied or not; `meshing` the
 * B-rep meshing chosen in it (absent: the viewer's, the format's target: exportMeshingOf).
 */
export type ExportChoice = Omit<ExportRequest, 'name' | 'bin' | 'shown'> & { shown: boolean;
  /** The target chosen at the dialog's top level, for every format until changed; absent: each format's. */
  target?: TargetName };

/** The last choices made in this page (not remembered across reloads: settings-store.ts). */
let last: ExportChoice | undefined;

/** The last choices made in this page (kerne-cli convert's defaults the first time). */
export function rememberedExport(): ExportChoice {
  return last ? { ...last } : { ...DEFAULT_EXPORT, shown: false };
}

/**
 * The B-rep meshing later exports in this page meet (B-rep meshing...'s choice, as a replay of it sets it); none: the
 * viewer's, the format's target.
 */
export function setExportMeshing(m: ExportMeshing | undefined): void {
  const { meshing: _, ...rest } = rememberedExport();
  last = { ...rest, ...(m ? { meshing: { ...m } } : {}) };
}

/**
 * The options the dialog shows, each with the formats it applies to (`lines`: those with lines, glTF and OBJ; gltf;
 * 3mf; `meshes`: the mesh formats, not STEP; `extras`: those with our extras, glTF and 3MF; `stepMeshes`: STEP in
 * AP242; `records`: extras' or STEP's in AP242, enabled only where it applies: with our extras, or STEP's meshes).
 */
const BOXES: [keyof ExportChoice, string, 'all' | 'lines' | 'gltf' | 'gltfFile' | 'threemf' | 'meshes' | 'extras'
  | 'stepMeshes' | 'records'][] = [
  ['edges', 'B-rep edges', 'lines'],
  ['curves', 'Curves and points', 'lines'],
  ['doubleSided', 'Double-sided faces', 'gltf'],
  ['unlitLines', 'Unlit lines', 'gltf'],
  ['instancing', 'GPU instancing (EXT_mesh_gpu_instancing)', 'gltf'],
  ['embed', 'Embed the buffer (else a .bin saved beside it)', 'gltfFile'],
  ['colorgroup', 'Colours as colorgroup (else basematerials)', 'threemf'],
  ['assembly', 'The assembly as components (else an item per placed part)', 'threemf'],
  ['surfaces', 'Open meshes as surfaces (else left out)', 'threemf'],
  ['stepMeshes', "B-rep parts' meshes beside them", 'stepMeshes'],
  ['keepHidden', 'Keep hidden instances (glTF: written hidden)', 'meshes'],
  ['keepEmpty', 'Keep empty nodes', 'gltf'],
  ['extras', "Our extras (kerne's metadata)", 'extras'],
  ['meshRecords', "Mesh records (how each mesh was made and judged)", 'records'],
  ['shown', "Apply the viewer's hiding and opacity", 'all'],
];

/**
 * Asks for a format and its options, starting from `start`; undefined if cancelled. `viewers` is the meshing an
 * export of a format meets unless B-rep meshing... chooses one (exportMeshingOf with the viewer's settings). `brep`:
 * whether the model has B-rep parts; without, STEP always writes its meshes (as kerne-cli convert from mesh input),
 * shown checked and fixed, not remembered (stepMeshesOf). `copy`: its Copy as kerne-cli command, with the choices as
 * they are.
 */
export async function askExport(start: ExportChoice, viewers: (format: ExportFormat) => ExportMeshing,
  brep = true, copy?: (c: ExportChoice) => Promise<void>): Promise<ExportChoice | undefined> {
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
  // B-rep meshing...: the meshing the export's meshes meet, chosen for this page's exports (disabled where the export
  // writes no meshes: STEP without them); what it is said beside it.
  const meshingRow = document.createElement('div');
  meshingRow.className = 'meshing';
  const meshingButton = Object.assign(document.createElement('button'), { type: 'button',
    textContent: 'B-rep meshing...' });
  meshingButton.dataset.key = 'meshing';
  const meshingNote = document.createElement('span');
  meshingNote.dataset.key = 'meshingNote';
  meshingRow.append(meshingButton, ' ', meshingNote);
  box.append(meshingRow);
  meshingButton.addEventListener('click', async () => {
    const m = await askExportMeshing(meshingOf(c, viewers), () => meshingOf({ format: c.format, target: c.target },
      viewers));
    if (m) c.meshing = m;
    show();
  });
  // The meshes' target (each format's by default: 3MF, STL and STEP manufacturing, glTF and OBJ rendering), and what
  // the export does with the parts failing it (cad-scene's applyFailing); both only where meshes are written.
  const targetRow = document.createElement('label');
  targetRow.textContent = 'Target';
  const targetSelect = document.createElement('select');
  targetSelect.dataset.key = 'target';
  for (const t of TARGET_NAMES) targetSelect.add(new Option(t[0]!.toUpperCase() + t.slice(1), t));
  targetRow.append(targetSelect);
  targetSelect.addEventListener('change', () => {
    c.target = targetSelect.value as TargetName;
    show();
  });
  const failingRow = document.createElement('label');
  failingRow.textContent = 'Parts failing the target';
  const failingSelect = document.createElement('select');
  failingSelect.dataset.key = 'failing';
  for (const [v, text] of [['leaveOut', 'Leave out their meshes (reported)'], ['refuse', 'Refuse the export'],
    ['write', 'Write them anyway']] as [FailingParts, string][]) failingSelect.add(new Option(text, v));
  failingRow.append(failingSelect);
  failingSelect.addEventListener('change', () => {
    c.failing = failingSelect.value as FailingParts;
    show();
  });
  fl.after(targetRow, failingRow);
  // Copy as kerne-cli command: the command that makes the same file (`copy`: cli-command.ts's, copied).
  if (copy) {
    const button = Object.assign(document.createElement('button'), { type: 'button',
      textContent: 'Copy as kerne-cli command' });
    button.dataset.key = 'copyCommand';
    button.addEventListener('click', () => void copy({ ...c }));
    box.append(button);
  }
  // The node exported alone (a node's Export... fills it in; File's leaves it empty, the whole model).
  const sl = document.createElement('label');
  sl.textContent = 'Sub-tree';
  const sub = Object.assign(document.createElement('input'), { type: 'text', value: c.subtree ?? '',
    placeholder: 'empty: the whole model', spellcheck: false, autocomplete: 'off' });
  sub.dataset.key = 'subtree';
  sub.addEventListener('input', () => { c.subtree = sub.value.trim(); });
  sl.append(sub);
  box.append(sl);
  const rows: { row: HTMLElement; input: HTMLInputElement; when: (typeof BOXES)[number][2] }[] = [];
  for (const [key, text, when] of BOXES) {
    const row = document.createElement('label');
    row.className = 'check';
    const input = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !!c[key] });
    input.dataset.key = key;
    input.addEventListener('change', () => {
      (c as Record<string, unknown>)[key] = input.checked;
      show();
    });
    row.append(input, text);
    box.append(row);
    rows.push({ row, input, when });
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
  // STL's encoding, OBJ's up axis.
  const pick = (key: 'stlEncoding' | 'objUp', label: string, options: [string, string][]) => {
    const row = document.createElement('label');
    row.textContent = label;
    const s = document.createElement('select');
    for (const [v, t] of options) s.add(new Option(t, v));
    s.value = c[key];
    s.dataset.key = key;
    s.addEventListener('change', () => { (c as Record<string, unknown>)[key] = s.value; });
    row.append(s);
    box.append(row);
    return row;
  };
  const stlRow = pick('stlEncoding', 'Encoding', [['binary', 'Binary'], ['ascii', 'ASCII (larger)']]);
  const objRow = pick('objUp', 'Up axis', [['y', 'Y (as most OBJ readers take it)'], ['z', 'Z (the model\'s)']]);
  // The length unit: the format's default (STEP's and 3MF's the source's, glTF's and OBJ's metres, STL's millimetres),
  // or one chosen.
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
    const writes = writesMeshes(stepMeshesOf(c, brep));
    meshingButton.disabled = !writes;
    const m = meshingOf(c, viewers);
    targetSelect.value = m.target;
    failingSelect.value = c.failing ?? 'leaveOut';
    targetSelect.disabled = failingSelect.disabled = !writes;
    meshingNote.textContent = !writes ? 'no meshes written' : `meshes for ${m.target}, ${m.profile === 'custom'
      ? `${m.linearDeflection} mm, ${m.angularDeflection} deg` : m.profile}${c.meshing ? ' (chosen here)'
      : ' (the viewer\'s)'}`;
    const ap242 = f.step && c.stepSchema === 'ap242';
    for (const { row, input, when } of rows) {
      row.hidden = !(when === 'all' || (when === 'lines' && f.lines) || (when === 'gltf' && f.gltf) ||
        (when === 'gltfFile' && c.format === 'gltf') || (when === 'threemf' && f.threemf) ||
        (when === 'meshes' && !f.step) || ((when === 'extras' || when === 'records') && (f.gltf || f.threemf)) ||
        ((when === 'stepMeshes' || when === 'records') && ap242));
      if (when === 'records') input.disabled = f.step ? !c.stepMeshes && brep : !c.extras;
      if (when === 'stepMeshes') Object.assign(input, { disabled: !brep, checked: c.stepMeshes || !brep });
    }
    schemaRow.hidden = !f.step;
    stlRow.hidden = !f.stl;
    objRow.hidden = !f.obj;
    unit.options[0]!.text = f.unit === 'source' ? 'Default: the source\'s, else millimetre'
      : `Default: ${f.unit} (the format's)`;
    unitNote.textContent = f.gltf && c.unit !== 'default' && c.unit !== 'm' ? 'glTF '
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

/** A number control with its typed values' range where it's wider than its slider's (`typed`), else the slider's. */
export type TypedRange = { _typed?: { min: number; max: number } };

/**
 * A number control whose box takes any value above 0 and at most `max` (kerne-cli's ranges), its slider as it was;
 * a value typed outside left as it was. (lil-gui clamps a typed value to the slider's range: its `_clamp`, replaced.)
 */
export function typedPast<C extends object>(c: C, max = Infinity): C {
  const n = c as unknown as { _clamp(v: number): number; getValue(): number } & TypedRange;
  n._clamp = (v) => v > 0 && v <= max ? v : n.getValue();
  n._typed = { min: Number.MIN_VALUE, max };
  return c;
}

/**
 * B-rep meshing...: a copy of B-Rep Meshing's settings (Settings' folder, its names and ranges) for an export,
 * starting from `start`; The viewer's sets them back to `viewers()`. Undefined if cancelled; the viewer's own settings
 * never changed.
 */
export async function askExportMeshing(start: ExportMeshing, viewers: () => ExportMeshing):
  Promise<ExportMeshing | undefined> {
  const m: ExportMeshing = { ...start };
  const gui = new GUI({ title: 'B-rep meshing', autoPlace: false });
  gui.domElement.classList.add('cv-settings');
  // (A backend chosen moves a default fallback to the new backend's, as Settings' Backend: fallbackFor.)
  let was = m.backend;
  gui.add(m, 'backend', [...BACKEND_NAMES]).name('Backend').onChange((b: ExportMeshing['backend']) => {
    m.fallback = fallbackFor(b, was, m.fallback);
    was = b;
    fallback.updateDisplay();
  });
  const fallback = gui.add(m, 'fallback', ['none', ...BACKEND_NAMES]).name('Fallback');
  const refresh = () => { for (const c of gui.controllersRecursive()) c.updateDisplay(); };
  gui.add(m, 'profile', { Coarse: 'coarse', Medium: 'medium', Fine: 'fine', Custom: 'custom' }).name('Profile')
    .onChange((p: ExportMeshing['profile']) => {
      if (p !== 'custom') Object.assign(m, profileSettings(p));
      refresh();
    });
  // (Any deflection moved: custom, as in Settings.)
  const custom = () => {
    m.profile = 'custom';
    refresh();
  };
  // (Typed values past the sliders, as Settings': typedPast.)
  const deg = MAX_DEFLECTION_ANGLE_DEGREES;
  typedPast(gui.add(m, 'linearDeflection', 0.001, 10).name('Deflection (mm)').onChange(custom));
  typedPast(gui.add(m, 'angularDeflection', 1, deg).name('Surface angle (degrees)').onChange(custom), deg);
  typedPast(gui.add(m, 'edgeAngularDeflection', 1, deg).name('Edge angle (degrees)').onChange(custom), deg);
  gui.add(m, 'minAngle', 0, MAX_MIN_ANGLE_DEGREES, 0.5).name('Min triangle corner (degrees)');
  gui.add(m, 'timeout', 0, 1800, 1).name('Timeout (s, 0: none)');
  gui.add(m, 'keepFailing').name('Keep faces that would fail');
  gui.add({ viewers: () => {
    Object.assign(m, viewers());
    was = m.backend;
    refresh();
  } }, 'viewers').name('The viewer\'s');
  const r = await showDialog({ key: 'exportMeshing', title: 'B-rep meshing for the export', body: ['The meshes '
    + 'written meet these: each part\'s own where one does, else one made so. The viewer\'s settings stay as they '
    + 'are.'], content: gui.domElement,
  buttons: [{ label: 'OK', value: 'ok', primary: true }, { label: 'Cancel', value: 'cancel' }] });
  gui.destroy();
  return r.button === 'ok' ? m : undefined;
}
