// Every kerne importer behind one format table (the package's README.md), for the hosts that open any model file
// (kerne-cli, the viewer): a file's format by its extension, the files it names beside it, and its scene in
// millimetres, Z up, by that format's importer, its problems the scene's diagnostics.

import type { Scene } from '@ncotb/cad-scene';
import { import3mf, type ThreeMfImportOptions } from '@ncotb/3mf-import';
import { type GltfImportOptions, importGltf } from '@ncotb/gltf-import';
import { importObj, objLibraries, type ObjImportOptions } from '@ncotb/obj-import';
import { type ImportOptions, importStep } from '@ncotb/step-import';
import { importStl, type StlImportOptions } from '@ncotb/stl-import';

/** A model file's format. */
export type InputFormat = 'step' | 'gltf' | 'glb' | '3mf' | 'stl' | 'obj';

/** What a host needs to know of a format before reading a file of it. */
export interface InputFormatInfo {
  /** Its file name extensions, lower case with the dot: the first the usual one. */
  extensions: readonly string[];
  /** In a few words, for a list of formats. */
  description: string;
  /** Whether its parts hold B-rep models (STEP): healing and meshing apply only to those; the others' meshes pass. */
  brep: boolean;
  /** Whether a file of it may name other files beside it (`resourcesNamed`): a .gltf's buffers, an OBJ's MTL. */
  resources: boolean;
  /**
   * Whether its importer makes the meshes' normals by a crease angle (`ImportChoices.creaseAngle`): its files give
   * none to shade by.
   */
  creases: boolean;
}

/** Every format, in the order a list shows them. */
export const INPUT_FORMATS: Readonly<Record<InputFormat, InputFormatInfo>> = {
  step: { extensions: ['.stp', '.step', '.p21', '.stpz'],
    description: 'STEP AP203, AP214 or AP242 (.stpZ gzipped)',
    brep: true, resources: false, creases: false },
  glb: { extensions: ['.glb'], description: 'glTF 2.0, binary', brep: false, resources: false, creases: false },
  gltf: { extensions: ['.gltf'], description: 'glTF 2.0, JSON (its buffers embedded or beside it)', brep: false,
    resources: true, creases: false },
  '3mf': { extensions: ['.3mf'], description: '3MF', brep: false, resources: false, creases: true },
  stl: { extensions: ['.stl'], description: 'STL, binary or ASCII (millimetres, Z up)', brep: false,
    resources: false, creases: true },
  obj: { extensions: ['.obj'], description: 'Wavefront OBJ, its materials in MTL files beside it (metres, Y up)',
    brep: false, resources: true, creases: true },
};

/** The formats' names. */
export const INPUT_FORMAT_NAMES = Object.keys(INPUT_FORMATS) as InputFormat[];

/** The format a file name's extension says (any case), or undefined. */
export function formatOf(name: string): InputFormat | undefined {
  const dot = name.lastIndexOf('.');
  if (dot < 0) return undefined;
  const ext = name.slice(dot).toLowerCase();
  return INPUT_FORMAT_NAMES.find((f) => INPUT_FORMATS[f].extensions.includes(ext));
}

/**
 * The files a model file names beside it, by the names it writes, each once: a .gltf's buffers by URI (not data
 * URIs, which it holds; images aren't read), an OBJ's MTL files. None for the other formats, or where the file
 * doesn't read (its importer then says so). A host reads each (beside the file, or from the files given with it)
 * and passes them as `ModelInput.resources`.
 */
export function resourcesNamed(format: InputFormat, bytes: Uint8Array): string[] {
  if (format === 'obj') return objLibraries(bytes);
  if (format !== 'gltf') return [];
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return [];
  }
  const buffers = (json as { buffers?: unknown } | null)?.buffers;
  const out: string[] = [];
  if (!Array.isArray(buffers)) return out;
  for (const b of buffers) {
    const uri = (b as { uri?: unknown } | null)?.uri;
    if (typeof uri === 'string' && !uri.startsWith('data:') && !out.includes(uri)) out.push(uri);
  }
  return out;
}

/** A model's file: its format, its bytes, and the files it names (`resourcesNamed`), by those names. */
export interface ModelInput {
  /** Its format (formatOf its name, or as the host is told: kerne-cli's --input-format). */
  format: InputFormat;
  /** Its bytes. */
  bytes: Uint8Array;
  /** The files it names beside it (resourcesNamed), by the names it writes; a missing one its importer's to say. */
  resources?: Record<string, Uint8Array>;
  /** The file's name, for the formats that name their root by it (STL, OBJ); default the format's own. */
  name?: string;
}

/** Each importer's options, by format; each has its defaults. */
export interface ImportModelOptions {
  /** step-import's: healing, progress, the text encoding, ... */
  step?: ImportOptions;
  /** gltf-import's: Draco's decoder, dropDegenerate, octNormals. */
  gltf?: GltfImportOptions;
  /** 3mf-import's: the crease angle, dropDegenerate, octNormals. */
  '3mf'?: ThreeMfImportOptions;
  /** stl-import's: unit, up axis, crease angle, dropDegenerate, octNormals (its name is ModelInput's). */
  stl?: Omit<StlImportOptions, 'name'>;
  /**
   * obj-import's: unit, up axis, crease angle, dropDegenerate, octNormals (its name and resources ModelInput's).
   */
  obj?: Omit<ObjImportOptions, 'name' | 'resources'>;
}

/**
 * The importers' options a host offers its user, one name each whatever the format (kerne-cli convert's flags, the
 * viewer's Import settings), each applying to the formats it says.
 */
export interface ImportChoices {
  /** Every format: triangles with two corners at one position dropped from the file's meshes, an info each part. */
  dropDegenerate: boolean;
  /**
   * Every format: the file's meshes' normals as oct16, their indices 16 bits where they fit, their order and
   * positions as read (cad-scene's thinSourceMeshes).
   */
  octNormals: boolean;
  /** STEP: an ORIENTED_EDGE nested in another, its loop not chaining there, read as the edge that joins the gap. */
  repairNestedEdges: boolean;
  /**
   * The formats that make their normals (INPUT_FORMATS' `creases`: 3MF, STL, OBJ): edges between triangles whose
   * normals differ by more than this shade sharp, in degrees, 0 to 180.
   */
  creaseAngle: number;
}

/**
 * The importers' version: raised whenever any importer reads the same bytes into a different scene, so what was kept
 * of an earlier import (an optree import's fragment, keyed by it) is made again.
 */
export const IMPORT_VERSION = 1;

/** The importers' own defaults, as ImportChoices. */
export const DEFAULT_IMPORT_CHOICES: Readonly<ImportChoices> = Object.freeze({ dropDegenerate: true,
  octNormals: true, repairNestedEdges: true, creaseAngle: 30 });

/**
 * `opts` with the choices made (those given; the rest each importer's default) set in each format's options.
 * @throws RangeError where the crease angle isn't within 0 to 180 degrees.
 */
export function withImportChoices(choices: Partial<ImportChoices>, opts: ImportModelOptions = {}):
  ImportModelOptions {
  const { dropDegenerate, octNormals, repairNestedEdges, creaseAngle } = choices;
  if (creaseAngle !== undefined && !(creaseAngle >= 0 && creaseAngle <= 180)) {
    throw new RangeError(`crease angle ${creaseAngle}: not within 0 to 180 degrees`);
  }
  const meshes = { ...(dropDegenerate !== undefined ? { dropDegenerate } : {}),
    ...(octNormals !== undefined ? { octNormals } : {}) };
  const crease = creaseAngle !== undefined ? { creaseAngle: creaseAngle * Math.PI / 180 } : {};
  return { ...opts,
    step: { ...opts.step, ...meshes, ...(repairNestedEdges !== undefined ? { repairNestedEdges } : {}) },
    gltf: { ...opts.gltf, ...meshes },
    '3mf': { ...opts['3mf'], ...meshes, ...crease },
    stl: { ...opts.stl, ...meshes, ...crease },
    obj: { ...opts.obj, ...meshes, ...crease } };
}

/**
 * The scene a model file holds, by its format's importer: in millimetres, Z up, its problems the scene's
 * diagnostics. A STEP file's parts healed as its options say (step-import's defaults).
 */
export async function importModel(input: ModelInput, opts: ImportModelOptions = {}): Promise<Scene> {
  const named = input.name !== undefined ? { name: input.name } : {};
  const resources = input.resources ? { resources: input.resources } : {};
  switch (input.format) {
    case 'step': return (await importStep(input.bytes, opts.step)).scene;
    case 'glb': return (await importGltf(input.bytes, opts.gltf)).scene;
    case 'gltf': return (await importGltf({ json: new TextDecoder().decode(input.bytes), ...resources },
      opts.gltf)).scene;
    case '3mf': return import3mf(input.bytes, opts['3mf']).scene;
    case 'stl': return importStl(input.bytes, { ...opts.stl, ...named }).scene;
    case 'obj': return importObj(input.bytes, { ...opts.obj, ...named, ...resources }).scene;
  }
}
