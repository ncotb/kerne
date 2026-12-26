// The export formats and options the viewer offers (File's Export...), as kerne-cli convert's (packages/kerne-cli, its
// FORMATS): no exporter imported here, so the page can use it (the exporters run in the model worker:
// export-model.ts).

import type { FailingParts, InstanceOverride, LengthUnitName, Material, TargetName } from '@ncotb/cad-scene';
import { type TessellationSettings, timeoutFor } from './tessellation.ts';

/** glTF's geometry compression (gltf-export's Compression). */
export type Compression = 'draco' | 'meshopt' | 'none';

export type ExportFormat = 'glb' | 'gltf' | '3mf' | 'step' | 'stl' | 'obj';

/** What the export dialog asks for (export-dialog.ts), as kerne-cli convert's options. */
export interface ExportRequest {
  format: ExportFormat;
  /** The scene's name. */
  name: string;
  /** B-rep edges, and curves and points (glTF and OBJ: the formats with lines). */
  edges: boolean;
  curves: boolean;
  doubleSided: boolean;
  unlitLines: boolean;
  /**
   * Hidden instances written hidden (glTF's KHR_node_visibility), or kept as ordinary parts (3MF, STL, OBJ), else left
   * out.
   */
  keepHidden: boolean;
  extras: boolean;
  /**
   * Each mesh's records (how it was made and judged: cad-scene's mesh-records.ts), so reading the file back needn't
   * judge it again: glTF's and 3MF's in our extras (so only with them), STEP's beside its meshes (so only with them).
   */
  meshRecords: boolean;
  keepEmpty: boolean;
  compression: Compression;
  dracoBits: number;
  instancing: boolean;
  /** .gltf: the buffer in the JSON (a data URI), else a .bin beside it named `bin`. */
  embed: boolean;
  bin?: string;
  colorgroup: boolean;
  assembly: boolean;
  surfaces: boolean;
  /** STL: binary or ASCII. */
  stlEncoding: 'binary' | 'ascii';
  /** OBJ: its up axis (Y, the usual, or the scene's Z), and its MTL's name beside it (default the model's). */
  objUp: 'y' | 'z';
  mtl?: string;
  /** STEP: the schema; B-rep parts' meshes beside them (AP242). */
  stepSchema: 'ap242' | 'ap214';
  stepMeshes: boolean;
  /** The length unit written (cad-scene's LENGTH_UNITS); 'default': the format's (exporters' `unit` absent). */
  unit: 'default' | LengthUnitName;
  /** The viewer's hiding and opacity (export-shown.ts): materials added, and the overrides in place of the scene's. */
  shown?: { materials: Material[]; overrides: InstanceOverride[] };
  /**
   * A node of the model as loaded (its tree path, as the viewer's tree names it) exported alone, with what's beneath
   * it, in its own frame (cad-scene's subScene); empty or absent: the whole model.
   */
  subtree?: string;
  /**
   * The B-rep meshing its meshes meet (exportMeshingOf, or the dialog's Meshing...): each part's mesh one it
   * has that does, else one made so (the model worker's chooseExportMeshes). Absent: no meshes written (STEP without
   * them).
   */
  meshing?: ExportMeshing;
  /**
   * The parts failing the meshing's target (cad-scene's applyFailing): their meshes left out (default), the export
   * refused (nothing written), or written as they are.
   */
  failing?: FailingParts;
}

/**
 * The B-rep meshing an export's meshes meet: B-Rep Meshing's settings that make a mesh (not the cache, healing, or
 * what the device sets).
 */
export type ExportMeshing = Pick<TessellationSettings, typeof EXPORT_MESHING[number]>;

/** ExportMeshing's settings, in B-Rep Meshing's order. */
export const EXPORT_MESHING = ['backend', 'fallback', 'profile', 'linearDeflection', 'angularDeflection',
  'edgeAngularDeflection', 'target', 'timeout', 'minAngle', 'keepFailing', 'octNormals', 'quantizePositions'] as const;

/**
 * The choice as exported from a model with or without B-rep parts: without, STEP's meshes always written (its parts'
 * only shape), as kerne-cli convert's from input without B-reps.
 */
export const stepMeshesOf = <T extends Pick<ExportRequest, 'stepMeshes'>>(r: T, brep: boolean): T =>
  brep || r.stepMeshes ? r : { ...r, stepMeshes: true };

/** Whether an export writes meshes: every format but STEP without them (AP214, or AP242 not asked). */
export const writesMeshes = (r: Pick<ExportRequest, 'format' | 'stepMeshes' | 'stepSchema'>): boolean =>
  !EXPORT_FORMATS[r.format].step || (r.stepMeshes && r.stepSchema === 'ap242');

/**
 * An export's meshing where nothing's chosen for it: the viewer's settings, the target the format's (as the CLI's).
 */
export function exportMeshingOf(s: TessellationSettings, format: ExportFormat): ExportMeshing {
  const out = Object.fromEntries(EXPORT_MESHING.map((k) => [k, s[k]])) as ExportMeshing;
  return { ...out, target: EXPORT_FORMATS[format].target };
}

/**
 * The meshing an export's meshes meet: Meshing...'s choice (`meshing`), else the viewer's (`viewers`), with
 * the target chosen in Meshing... (`target`), else the format's; a timeout that was the last target's
 * default moved to this one's (timeoutFor).
 */
export function meshingOf(c: Pick<ExportRequest, 'format' | 'meshing'> & { target?: TargetName },
  viewers: (format: ExportFormat) => ExportMeshing): ExportMeshing {
  const base = c.meshing ?? viewers(c.format), target = c.target ?? EXPORT_FORMATS[c.format].target;
  return { ...base, target, timeout: timeoutFor(target, base.target, base.timeout) };
}

/** A format's file beside the main one: a .gltf's buffer (not embedded), an OBJ's MTL. */
export interface SecondFile { ext: string; mime: string; label: string }

/**
 * Each format's file extension, MIME type and words, which options it takes, its default unit's words (`unit`: the
 * source's, else millimetres; metres; millimetres), the file it writes beside it (`second`), and the target its
 * meshes meet unless the export's Meshing... says otherwise (kerne-cli convert's FORMATS' default target).
 * (Every format holds the model's placements: they're rigid, a mirror, scale or shear baked into its parts by the
 * importer: cad-scene's rigid.ts.)
 */
export const EXPORT_FORMATS: Record<ExportFormat, { ext: string; mime: string; label: string; lines: boolean;
  gltf: boolean; threemf: boolean; step: boolean; stl: boolean; obj: boolean; unit: 'source' | 'metre' | 'millimetre';
  second?: SecondFile; target: TargetName }> = {
  glb: { ext: '.glb', mime: 'model/gltf-binary', label: 'glTF 2.0, binary (GLB)', lines: true, gltf: true,
    threemf: false, step: false, stl: false, obj: false, unit: 'metre', target: 'rendering' },
  gltf: { ext: '.gltf', mime: 'model/gltf+json', label: 'glTF 2.0, JSON (.gltf)', lines: true, gltf: true,
    threemf: false, step: false, stl: false, obj: false, unit: 'metre',
    second: { ext: '.bin', mime: 'application/octet-stream', label: 'glTF buffer' }, target: 'rendering' },
  '3mf': { ext: '.3mf', mime: 'model/3mf', label: '3MF', lines: false, gltf: false, threemf: true, step: false,
    stl: false, obj: false, unit: 'source', target: 'manufacturing' },
  step: { ext: '.stp', mime: 'model/step', label: 'STEP (exact geometry)', lines: false, gltf: false, threemf: false,
    step: true, stl: false, obj: false, unit: 'source', target: 'manufacturing' },
  stl: { ext: '.stl', mime: 'model/stl', label: 'STL (one triangle soup)', lines: false, gltf: false,
    threemf: false, step: false, stl: true, obj: false, unit: 'millimetre', target: 'manufacturing' },
  obj: { ext: '.obj', mime: 'model/obj', label: 'Wavefront OBJ (and its MTL)', lines: true, gltf: false,
    threemf: false, step: false, stl: false, obj: true, unit: 'metre',
    second: { ext: '.mtl', mime: 'model/mtl', label: 'OBJ materials' }, target: 'rendering' },
};

/** kerne-cli convert's defaults (its options all off; Draco at 14 bits; .gltf embedded here, as the dialog offers). */
export const DEFAULT_EXPORT: Omit<ExportRequest, 'name'> = {
  format: 'glb', edges: false, curves: false, doubleSided: false, unlitLines: false, keepHidden: false,
  extras: false, meshRecords: false, keepEmpty: false, compression: 'draco', dracoBits: 14, instancing: false,
  embed: true,
  colorgroup: false, assembly: false, surfaces: false, stlEncoding: 'binary', objUp: 'y', stepSchema: 'ap242',
  stepMeshes: false, unit: 'default', failing: 'leaveOut',
};
