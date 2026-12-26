// Export...: a modal with the sub-tree, the format and its options, kerne-cli convert's (export-model.ts), shown for
// the format chosen, whether to apply the viewer's hiding and opacity (export-shown.ts), and what to do with parts
// failing the meshing's target; among its buttons Meshing..., a modal of its own with a copy of B-Rep Meshing's
// settings the export's meshes meet, its target too (export-formats.ts's ExportMeshing: the viewer's, the format's
// target, unless chosen here); the choices kept for next time in this page, never across sessions.

import { GUI } from 'three/addons/libs/lil-gui.module.min.js';
import { type FailingParts, LENGTH_UNITS, TARGET_NAMES, type TargetName } from '@ncotb/cad-scene';
import { MAX_MIN_ANGLE_DEGREES } from '@ncotb/tess-kerne/options';
import { showDialog } from './dialog.ts';
import { DEFAULT_EXPORT, EXPORT_FORMATS, type ExportFormat, type ExportMeshing, type ExportRequest,
  meshingOf, stepMeshesOf, writesMeshes } from './export-formats.ts';
import { BACKEND_NAMES, fallbackFor, MAX_DEFLECTION_ANGLE_DEGREES, profileSettings, timeoutFor }
  from './tessellation.ts';

/**
 * The dialog's choices: the request's options, and the viewer's hiding and opacity applied or not; `meshing` the
 * B-rep meshing chosen in it (absent: the viewer's, the format's target: exportMeshingOf).
 */
export type ExportChoice = Omit<ExportRequest, 'name' | 'bin' | 'shown'> & { shown: boolean;
  /** The target chosen in Meshing..., for every format until changed; absent: each format's. */
  target?: TargetName };

/** The last choices made in this page (not remembered across reloads: settings-store.ts). */
let last: ExportChoice | undefined;

/** The last choices made in this page (kerne-cli convert's defaults the first time). */
export function rememberedExport(): ExportChoice {
  return last ? { ...last } : { ...DEFAULT_EXPORT, shown: false };
}

/**
 * The B-rep meshing later exports in this page meet (Meshing...'s choice, as a replay of it sets it); none: the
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
 * export of a format meets unless Meshing... chooses one (exportMeshingOf with the viewer's settings). `brep`:
 * whether the model has B-rep parts; without, STEP always writes its meshes (as kerne-cli convert from mesh input),
 * shown checked and fixed, not remembered (stepMeshesOf). `copy`: its Copy CLI command (kerne-cli's), with the
 * choices as they are.
 */
export async function askExport(start: ExportChoice, viewers: (format: ExportFormat) => ExportMeshing,
  brep = true, copy?: (c: ExportChoice) => Promise<void>): Promise<ExportChoice | undefined> {
  const c: ExportChoice = { ...start };
  const box = document.createElement('div');
  // The node exported alone (a node's Export... fills it in; File's leaves it empty, the whole model).
  const sl = document.createElement('label');
  sl.textContent = 'Sub-tree';
  const sub = Object.assign(document.createElement('input'), { type: 'text', value: c.subtree ?? '',
    placeholder: 'empty: the whole model', spellcheck: false, autocomplete: 'off' });
  sub.dataset.key = 'subtree';
  sub.addEventListener('input', () => { c.subtree = sub.value.trim(); });
  sl.append(sub);
  box.append(sl);
  // The format, unlabelled (its options name it).
  const format = document.createElement('select');
  for (const [k, f] of Object.entries(EXPORT_FORMATS)) format.add(new Option(f.label, k));
  format.value = c.format;
  format.dataset.key = 'format';
  format.setAttribute('aria-label', 'Format');
  box.append(format);
  // What the export does with the parts failing the meshing's target (cad-scene's applyFailing), only where meshes are
  // written; at the dialog's foot, above its buttons (appended after the options below).
  const failingRow = document.createElement('label');
  failingRow.textContent = 'Parts failing the meshing target';
  const failingSelect = document.createElement('select');
  failingSelect.dataset.key = 'failing';
  for (const [v, text] of [['leaveOut', 'Omit them'], ['write', 'Include them'], ['refuse', 'Abort export']] as
    [FailingParts, string][]) failingSelect.add(new Option(text, v));
  failingRow.append(failingSelect);
  failingSelect.addEventListener('change', () => {
    c.failing = failingSelect.value as FailingParts;
    show();
  });
  // Meshing... (among the buttons; disabled where the export writes no meshes: STEP without them): the meshing the
  // export's meshes meet, its target too, chosen for this page's exports. A target changed there is kept for every
  // format until changed again (`target`); The viewer's settings give the format's target.
  let meshingButton: HTMLButtonElement | undefined;
  const chooseMeshing = async () => {
    const was = meshingOf(c, viewers);
    const m = await askExportMeshing(was, () => meshingOf({ format: c.format }, viewers));
    if (m) {
      c.meshing = m;
      if (m.target !== was.target) c.target = m.target;
    }
    show();
  };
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
  bits.dataset.key = 'dracoBits';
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
  box.append(comp, bitsRow, failingRow);
  const show = () => {
    const f = EXPORT_FORMATS[c.format];
    const writes = writesMeshes(stepMeshesOf(c, brep));
    if (meshingButton) meshingButton.disabled = !writes;
    failingSelect.value = c.failing ?? 'leaveOut';
    failingSelect.disabled = !writes;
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
  // (Drawn right to left: Export..., Cancel, Meshing..., Copy CLI command.)
  const asked = showDialog({ key: 'export', title: 'Export', body: [], content: box,
    buttons: [{ label: 'Export...', value: 'export', primary: true }, { label: 'Cancel', value: 'cancel' },
      { label: 'Meshing...', value: 'meshing', action: () => void chooseMeshing() },
      ...copy ? [{ label: 'Copy CLI command', value: 'copyCommand', action: () => void copy({ ...c }) }] : []] });
  meshingButton = box.parentElement?.querySelector<HTMLButtonElement>('.buttons button[value=meshing]') ?? undefined;
  show();
  const r = await asked;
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
 * Meshing...: a copy of B-Rep Meshing's settings (Settings' folder, its names, ranges and order, the deflections
 * enabled only with the Custom profile) for an export, starting from `start`; Current viewer settings sets them back
 * to `viewers()`. Undefined if cancelled; the viewer's own settings never changed.
 */
export async function askExportMeshing(start: ExportMeshing, viewers: () => ExportMeshing):
  Promise<ExportMeshing | undefined> {
  const m: ExportMeshing = { ...start };
  // (Never folded: its title bar hidden.)
  const gui = new GUI({ title: 'B-rep meshing', autoPlace: false });
  gui.domElement.classList.add('cv-settings');
  gui.$title.hidden = true;
  // (A backend chosen moves a default fallback to the new backend's, as Settings' Backend: fallbackFor; a target
  // chosen a default timeout to the new target's: timeoutFor.)
  let was = m.backend, targetWas = m.target;
  gui.add(m, 'backend', [...BACKEND_NAMES]).name('Backend').onChange((b: ExportMeshing['backend']) => {
    m.fallback = fallbackFor(b, was, m.fallback);
    was = b;
    fallback.updateDisplay();
  });
  const fallback = gui.add(m, 'fallback', ['none', ...BACKEND_NAMES]).name('Fallback');
  gui.add(m, 'target', Object.fromEntries(TARGET_NAMES.map((t) => [t[0]!.toUpperCase() + t.slice(1), t])))
    .name('Target').onChange((t: TargetName) => {
      m.timeout = timeoutFor(t, targetWas, m.timeout);
      targetWas = t;
      refresh();
    });
  const deflections: { enable(on: boolean): unknown }[] = [], renderingOnly: typeof deflections = [];
  const refresh = () => {
    for (const c of gui.controllersRecursive()) c.updateDisplay();
    for (const c of deflections) c.enable(m.profile === 'custom');
    for (const c of renderingOnly) c.enable(m.target === 'rendering');
  };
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
  deflections.push(typedPast(gui.add(m, 'linearDeflection', 0.001, 10).name('Deflection (mm)').onChange(custom)),
    typedPast(gui.add(m, 'angularDeflection', 1, deg).name('Surface angle (degrees)').onChange(custom), deg),
    typedPast(gui.add(m, 'edgeAngularDeflection', 1, deg).name('Edge angle (degrees)').onChange(custom), deg));
  gui.add(m, 'minAngle', 0, MAX_MIN_ANGLE_DEGREES, 0.5).name('Min triangle corner (degrees)');
  gui.add(m, 'timeout', 0, 1800, 1).name('Timeout (s, 0: none)');
  gui.add(m, 'keepFailing').name('Keep faces that would fail');
  // (As Settings': positions on a grid under the rendering target alone.)
  gui.add(m, 'octNormals').name('Compact normals');
  renderingOnly.push(gui.add(m, 'quantizePositions').name('Compact positions'));
  refresh();
  // (Drawn right to left: OK, Cancel, Current viewer settings.)
  const r = await showDialog({ key: 'exportMeshing', title: 'B-rep meshing for export', body: [],
    content: gui.domElement, buttons: [{ label: 'OK', value: 'ok', primary: true },
      { label: 'Cancel', value: 'cancel' }, { label: 'Current viewer settings', value: 'viewers', action: () => {
        Object.assign(m, viewers());
        was = m.backend;
        targetWas = m.target;
        refresh();
      } }] });
  gui.destroy();
  return r.button === 'ok' ? m : undefined;
}
