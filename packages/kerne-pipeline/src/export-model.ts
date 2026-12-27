// Exporting the model (File's Export...), in the model worker, which holds the scene as it was imported and meshed
// (model-load.ts), B-rep models included (STEP writes them): its export view of each part's export mesh
// (Part.meshForExport, the model worker's to set), through the library's exporters, as kerne-cli convert writes them
// (packages/kerne-cli, its FORMATS), the same options and defaults. With `shown`, the viewer's hiding and opacity
// applied first (export-shown.ts, on the page). The files come back as their pieces, for the page to save (a Blob of
// them).

import { drain, exportView, LENGTH_UNITS, type Mesh, paced, type Diagnostic, type Scene } from '@ncotb/cad-scene';
import { threemf, threemfAsync } from '@ncotb/3mf-export';
import { glb, gltfJson } from '@ncotb/gltf-export';
import { obj, objAsync } from '@ncotb/obj-export';
import { exportStep } from '@ncotb/step-export';
import { stl, stlAsync } from '@ncotb/stl-export';
import { EXPORT_FORMATS, type ExportRequest } from './export-formats.ts';
import { subtreeOf } from './subtree.ts';

/** An export's file as written: its pieces in order, the file beside it, what was said. */
export interface Exported {
  /** The file's pieces, and the file beside it (EXPORT_FORMATS' `second`): a .gltf's buffer, an OBJ's MTL. */
  chunks: (string | Uint8Array)[];
  /** The file beside the main one, where the format writes one. */
  bin?: Uint8Array;
  /** What the export said: what it couldn't write, the parts it left out. */
  diagnostics: Diagnostic[];
  /**
   * Parts failing the meshing target, the export aborted (ExportRequest's `failing`): nothing written, `chunks` empty.
   */
  refused?: boolean;
}

/**
 * A scene written as asked (`draco`: the Draco encoder's module settings, as a bundled worker needs); with `pause`,
 * awaited now and then as it's made (the model worker's heartbeat goes out then: Viewer.exportModel), the exporters'
 * own work between pauses a part or a piece of the file at a time (Draco's and meshopt's encoding not paused).
 */
export async function exportModel(scene: Scene, r: ExportRequest,
  draco: Record<string, unknown> = {}, pause?: () => Promise<void>): Promise<Exported> {
  const shown: Scene = r.shown ? { ...scene, materials: [...scene.materials, ...r.shown.materials],
    overrides: r.shown.overrides } : scene;
  // (After the viewer's hiding, whose overrides' paths are the whole model's.)
  const s = r.subtree ? subtreeOf(shown, r.subtree) : shown;
  if (!s) throw new Error(`no node ${r.subtree} in the model`);
  // (Absent: each format's default.)
  const unit = r.unit === 'default' || r.unit === undefined ? {} : { unit: LENGTH_UNITS[r.unit] };
  if (r.format === 'step') {
    // The exact geometry (and, by option, the meshes made, at the deflections the scene was meshed with).
    const meshes = r.stepMeshes && r.stepSchema === 'ap242';
    const x = exportStep(s, { name: r.name, schema: r.stepSchema, meshes: meshes && r.meshing
      ? { target: r.meshing.target } : meshes, meshRecords: meshes && r.meshRecords, ...unit });
    const steps = collect(x.chunks);
    return { chunks: pause ? await paced(steps, pause) : drain(steps), diagnostics: x.diagnostics };
  }
  const lines = EXPORT_FORMATS[r.format].lines;
  // (glTF writes a part with nothing to draw, its meshes left out, as a node without a mesh: kerne-cli's `bare`.)
  const view = exportView(s, { edges: lines && r.edges, curves: lines && r.curves,
    bare: EXPORT_FORMATS[r.format].gltf });
  const gltf = { name: r.name, doubleSided: r.doubleSided, hidden: r.keepHidden ? 'extension' as const
    : 'omit' as const, unlitLines: r.unlitLines, extras: r.extras, meshRecords: r.extras && r.meshRecords,
  compression: r.compression,
  dracoPositionBits: r.dracoBits, instancing: r.instancing, keepEmpty: r.keepEmpty, draco,
  ...(pause ? { pause } : {}), ...unit };
  switch (r.format) {
    case 'glb': {
      const o = await glb(s, view, gltf);
      return { chunks: [o.bytes], diagnostics: o.diagnostics };
    }
    case 'gltf': {
      const o = await gltfJson(s, view, r.embed ? undefined : r.bin ?? `${r.name}.bin`, gltf);
      return { chunks: [o.json], ...(r.embed ? {} : { bin: o.bin }), diagnostics: o.diagnostics };
    }
    case '3mf': {
      const opts = { name: r.name, colors: r.colorgroup ? 'colorgroup' as const : 'basematerials' as const,
        build: r.assembly ? 'assembly' as const : 'parts' as const, nonManifold: r.surfaces ? 'surface' as const
          : 'omit' as const, hidden: r.keepHidden ? 'keep' as const : 'omit' as const, extras: r.extras,
        meshRecords: r.extras && r.meshRecords, ...unit };
      const o = pause ? await threemfAsync(s, view, pause, opts) : threemf(s, view, opts);
      return { chunks: [...o.chunks], diagnostics: o.diagnostics };
    }
    case 'stl': {
      const opts = { name: r.name, encoding: r.stlEncoding, hidden: r.keepHidden ? 'keep' as const
        : 'omit' as const, ...unit };
      const o = pause ? await stlAsync(s, view, pause, opts) : stl(s, view, opts);
      return { chunks: [...o.chunks], diagnostics: o.diagnostics };
    }
    case 'obj': {
      const opts = { up: r.objUp, mtl: r.mtl ?? `${r.name}.mtl`, hidden: r.keepHidden ? 'keep' as const
        : 'omit' as const, ...unit };
      const o = pause ? await objAsync(s, view, pause, opts) : obj(s, view, opts);
      return { chunks: [...o.chunks], ...(o.mtl ? { bin: o.mtl } : {}), diagnostics: o.diagnostics };
    }
  }
}

/**
 * `write` with each part's export mesh (Part.meshForExport) the one `meshes` gives it (the model worker's
 * chooseExportMeshes), none where it gives none (each exporter then says the part wasn't written), every one cleared
 * once `write` ends, however it ends: an export mesh lives only as long as its export.
 */
export async function withExportMeshes<T>(scene: Scene, meshes: ReadonlyMap<number, Mesh>, write: () => Promise<T>):
  Promise<T> {
  try {
    scene.parts.forEach((p, i) => {
      const m = meshes.get(i);
      if (m) p.meshForExport = m;
      else delete p.meshForExport;
    });
    return await write();
  } finally {
    for (const p of scene.parts) delete p.meshForExport;
  }
}

/** A generator's items gathered, a step each (for `paced`). */
function* collect<T>(items: Iterable<T>): Generator<void, T[]> {
  const out: T[] = [];
  for (const x of items) {
    out.push(x);
    yield;
  }
  return out;
}
