// Export's "Copy CLI command": the kerne-cli convert command that makes the same file as the export the
// dialog asks for (the parity plan: exports are deterministic, so the same input, settings and appearance give the
// same bytes on either side; the browser check's parity checks run it). Each option is given only where it differs
// from kerne-cli's default, and only where kerne-cli takes it for the input's and the output's formats (it refuses
// the rest: B-rep options with mesh input, a format's options with another's output).

import { DEFAULT_MESH_PROFILE, type TargetName } from '@ncotb/cad-scene';
import { HEAL_BY_DEFAULT, HEAL_FIXES, PCURVE_FIT_TOLERANCE } from '@ncotb/cad-heal/options';
import { DEFAULT_IMPORT_CHOICES, formatOf, INPUT_FORMATS } from '@ncotb/importers';
import { DEFAULT_MIN_ANGLE_DEGREES } from '@ncotb/tess-kerne/options';
import { DEFAULT_EXPORT, EXPORT_FORMATS, type ExportMeshing, type ExportRequest, writesMeshes }
  from './export-formats.ts';
import { defaultFallback, defaultFixes, defaultTimeout, type TessellationSettings } from './tessellation.ts';

/** What the command is made from. */
export interface CommandInput {
  /** The model's file name (the page doesn't know its path). */
  file: string;
  /** The export's file name. */
  output: string;
  /** The export's options (STEP's meshes as written: stepMeshesOf). */
  request: Omit<ExportRequest, 'name' | 'bin' | 'mtl' | 'shown' | 'meshing'>;
  /** The meshing its meshes meet (meshingOf); absent where it writes none. */
  meshing?: ExportMeshing;
  /** How the model was read and healed: its settings as loaded. */
  read: Pick<TessellationSettings, 'heal' | 'healFixes' | 'healFit' | 'dropDegenerate' | 'repairNestedEdges'
    | 'creaseAngle' | 'octNormals'>;
  /** A STEP file's text encoding as chosen; absent or `auto`: guessed, kerne-cli's default. */
  encoding?: string;
  /** tess-kerne's most triangles a face, where the page asks one (TessellationSettings.capCeiling). */
  capCeiling?: number;
  /** The appearance file saved beside it, where the export applies the viewer's hiding and opacity. */
  appearance?: string;
}

/** The command's words (`kerne-cli`, `convert`, the input, `-o`, the output, then the options). */
export function cliCommand(x: CommandInput): string[] {
  const r = x.request, f = EXPORT_FORMATS[r.format];
  const input = INPUT_FORMATS[formatOf(x.file) ?? 'step'];
  const out = ['kerne-cli', 'convert', x.file, '-o', x.output];
  const flag = (on: boolean, ...words: string[]) => { if (on) for (const w of words) out.push(w); };
  // The format's options, as the dialog shows them.
  flag(f.lines && r.edges && input.brep, '--with-edges');
  flag(f.lines && r.curves, '--with-curves');
  flag(f.gltf && r.doubleSided, '--double-sided');
  flag(f.gltf && r.unlitLines, '--unlit-lines');
  flag(f.gltf && r.instancing, '--gltf-instancing');
  flag(f.gltf && r.keepEmpty, '--keep-empty');
  flag(f.gltf && r.compression !== DEFAULT_EXPORT.compression, '--gltf-compression', r.compression);
  flag(f.gltf && r.compression === 'draco' && r.dracoBits !== DEFAULT_EXPORT.dracoBits, '--gltf-draco-bits',
    String(r.dracoBits));
  flag(r.format === 'gltf' && !r.embed, '--gltf-separate-bin');
  flag(f.threemf && r.colorgroup, '--3mf-colorgroup');
  flag(f.threemf && r.assembly, '--3mf-assembly');
  flag(f.threemf && r.surfaces, '--3mf-surfaces');
  flag(!f.step && r.keepHidden, '--keep-hidden');
  flag((f.gltf || f.threemf) && r.extras, '--extras');
  flag(f.step && r.stepSchema !== DEFAULT_EXPORT.stepSchema, '--step-schema', r.stepSchema);
  // (From mesh input, STEP's meshes are always written: kerne-cli's default there.)
  flag(f.step && r.stepMeshes && input.brep, '--step-meshes');
  flag(((f.gltf || f.threemf) && r.extras || f.step && r.stepMeshes) && r.meshRecords, '--mesh-records');
  flag(f.stl && r.stlEncoding === 'ascii', '--stl-ascii');
  flag(f.obj && r.objUp !== DEFAULT_EXPORT.objUp, '--obj-up', r.objUp);
  flag(r.unit !== 'default', '--unit', r.unit);
  flag(!!r.subtree, '--subtree', r.subtree ?? '');
  // The meshing, where meshes are written: its target and failing parts; the B-rep options with B-rep input.
  const m = writesMeshes(r) ? x.meshing : undefined;
  if (m) {
    flag(m.target !== f.target, '--target', m.target);
    flag((r.failing ?? 'leaveOut') !== 'leaveOut', '--failing-parts', r.failing === 'refuse' ? 'refuse' : 'write');
  }
  if (m && input.brep) {
    flag(m.backend !== 'kerne', '--backend', m.backend);
    flag(m.fallback !== defaultFallback(m.backend), '--fallback', m.fallback);
    if (m.profile === 'custom') {
      out.push('--deflection', String(m.linearDeflection), '--angular-deflection', String(m.angularDeflection),
        '--edge-angular-deflection', String(m.edgeAngularDeflection));
    } else flag(m.profile !== DEFAULT_MESH_PROFILE, '--profile', m.profile);
    flag(m.timeout !== defaultTimeout(m.target as TargetName), '--timeout', String(m.timeout));
    const kerne = m.backend === 'kerne' || m.fallback === 'kerne';
    flag(kerne && m.minAngle !== DEFAULT_MIN_ANGLE_DEGREES, '--min-angle', String(m.minAngle));
    flag(kerne && m.keepFailing, '--keep-failing');
    flag(kerne && x.capCeiling !== undefined, '--cap-ceiling', String(x.capCeiling));
    // (Thin meshes are kerne-cli's default too; its grid only under the rendering target.)
    flag(m.quantizePositions === false && m.target === 'rendering', '--no-quantize-positions');
  }
  // How the file was read and healed.
  if (input.brep) {
    const h = x.read;
    flag(h.heal !== HEAL_BY_DEFAULT, h.heal ? '--heal' : '--no-heal');
    if (h.heal) {
      const d = defaultFixes(), on = HEAL_FIXES.filter((k) => h.healFixes[k] && !d[k]);
      const off = HEAL_FIXES.filter((k) => !h.healFixes[k] && d[k]);
      flag(on.length > 0, '--heal-on', on.join(','));
      flag(off.length > 0, '--heal-off', off.join(','));
      flag(h.healFit !== PCURVE_FIT_TOLERANCE, '--heal-fit', String(h.healFit));
    }
    flag(!h.repairNestedEdges, '--no-repair-nested-edges');
    flag(x.encoding !== undefined && x.encoding !== 'auto', '--encoding', x.encoding ?? '');
  }
  // (One flag for the file's meshes as read and the B-rep's as meshed, as kerne-cli has it: off for either.)
  flag(x.read.octNormals === false || !!m && input.brep && m.octNormals === false, '--no-oct-normals');
  flag(!x.read.dropDegenerate, '--no-drop-degenerate');
  flag(input.creases && x.read.creaseAngle !== DEFAULT_IMPORT_CHOICES.creaseAngle, '--crease-angle',
    String(x.read.creaseAngle));
  flag(x.appearance !== undefined, '--appearance', x.appearance ?? '');
  return out;
}

/** The words as one line a POSIX shell reads back as them: each with more than safe characters single-quoted. */
export function shellLine(words: readonly string[]): string {
  return words.map((w) => /^[\w./:=,@%+-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`).join(' ');
}
