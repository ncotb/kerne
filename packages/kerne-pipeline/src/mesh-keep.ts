// What meshing gave each part, kept between a pipeline's runs so a run meshes only what it lacks: a part's slot mesh,
// measures, file meshes' facts and found edges, by the part's geometry key in the part store (its content) under one
// set of meshing parameters. Another set in use drops everything (meshing under it again is the user's asking); undo
// and redo of tree edits mesh nothing, as every part of every fragment held stays kept.

import type { Measures, Mesh } from '@ncotb/cad-scene';
import { DEFAULT_IMPORT_CHOICES } from '@ncotb/importers';
import { MESH_ARRAYS } from './mesh-lending.ts';
import type { FileMeshFacts } from './model-load.ts';
import type { TessellationSettings } from './settings.ts';

/** What a part has from meshing, kept. */
export interface KeptPart {
  /** Its slot's mesh where meshing made one (a B-rep part's). */
  mesh?: Mesh;
  /** The index of the file mesh its slot draws, where one was chosen. */
  drawn?: number;
  /** Its measures. */
  measures?: Measures;
  /** What judging gave its file meshes, in their order. */
  facts?: FileMeshFacts[];
  /** The edges found on its slot's mesh, where the mesh has none of its own. */
  foundEdges?: Float32Array;
}

/**
 * The parameters meshing's results depend on, as one string: the settings without healing's (an optree's import says
 * how its parts are healed, and healing changes a part's content, so its key: a part healed otherwise is another
 * entry), the importers' choices but
 * `octNormals` (an import's line says them; `octNormals` is the meshing's too), whether the cache is used, and the
 * workers (how fast, not what).
 */
export function keepParams(settings: TessellationSettings): string {
  const skip = new Set<string>(['heal', 'healFixes', 'healFit', 'cache', 'workers',
    ...Object.keys(DEFAULT_IMPORT_CHOICES).filter((k) => k !== 'octNormals')]);
  const kept = Object.keys(settings).filter((k) => !skip.has(k)).sort()
    .map((k) => [k, (settings as unknown as Record<string, unknown>)[k]]);
  return JSON.stringify(kept);
}

/** The bytes a kept part's arrays hold. */
function bytesOf(k: KeptPart): number {
  let n = k.foundEdges?.byteLength ?? 0;
  if (k.mesh) {
    for (const a of MESH_ARRAYS) {
      const v = (k.mesh as unknown as Record<string, { byteLength?: number } | undefined>)[a];
      if (v && typeof v.byteLength === 'number') n += v.byteLength;
    }
  }
  return n;
}

/** Each part's meshing results by its geometry key, under one set of parameters (keepParams') at a time. */
export class MeshKeep {
  private params: string | undefined;
  private byKey = new Map<string, { kept: KeptPart; bytes: number }>();
  private total = 0;

  /** What the part of this geometry key has under these parameters; undefined where nothing, or another set's. */
  get(partKey: string, params: string): KeptPart | undefined {
    return params === this.params ? this.byKey.get(partKey)?.kept : undefined;
  }

  /** Keeps what a part has under these parameters, in place of what it had; another set's entries all go first. */
  set(partKey: string, params: string, kept: KeptPart): void {
    if (params !== this.params) this.clear(params);
    const was = this.byKey.get(partKey);
    if (was) this.total -= was.bytes;
    const bytes = bytesOf(kept);
    this.byKey.set(partKey, { kept, bytes });
    this.total += bytes;
  }

  /** Drops what is kept for every key but these (the parts of the fragments held, and the last run's copies). */
  retain(partKeys: Iterable<string>): void {
    const keep = new Set(partKeys);
    for (const [k, v] of this.byKey) {
      if (keep.has(k)) continue;
      this.byKey.delete(k);
      this.total -= v.bytes;
    }
  }

  /** Drops everything; `params`, the set in use after. */
  clear(params?: string): void {
    this.params = params;
    this.byKey.clear();
    this.total = 0;
  }

  /** How many parts have something kept. */
  get size(): number {
    return this.byKey.size;
  }

  /** The bytes the kept arrays hold (meshes' and found edges'). */
  get bytes(): number {
    return this.total;
  }
}
