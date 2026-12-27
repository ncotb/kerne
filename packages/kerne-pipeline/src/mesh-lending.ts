// Who holds a part's meshes' arrays: the page, at rest (the model worker hands each mesh's buffers over as it sends
// it, transferred, never copied), the worker borrowing them back for what needs the triangles (an export). The worker
// keeps each mesh's metadata (provenance, tessParams, sourceBrepHash, records, facesFromFallback, withheldFaces), which
// choosing a part's mesh and Mesh again's keep rule read, with stand-ins for its arrays: each tells its length (a
// file mesh's choice compares triangle counts) and throws on any other use, so nothing reads what isn't here. A
// mesh's identity between the threads is its key on its part (meshKeys): the file's meshes by their index, the
// tessellated ones by the slot holding them; both sides keep the part's slots alike, so the keys agree.

import type { Mesh, Part } from '@ncotb/cad-scene';

/** A mesh's typed arrays: what moves between the threads (the rest, metadata, stays on each side). */
export const MESH_ARRAYS = ['positions', 'quantizedPositions', 'normals', 'octNormals', 'indices', 'splitOf',
  'edgePositions', 'curvePositions', 'points', 'faceOutlinePositions', 'defectEdgePositions'] as const;

/** A mesh's arrays, by name, as they move between the threads. */
export type MeshArrays = Partial<Pick<Mesh, typeof MESH_ARRAYS[number]>>;

/** Meshes' arrays moving between the threads, each by its part and key (meshKeys'). */
export type LentMeshes = [part: number, key: string, arrays: MeshArrays][];

/** A part's slots, in the order meshKeys names a tessellated mesh by the first holding it. */
export const SLOTS = ['meshForRendering', 'meshForManufacturing', 'meshForAnalysis', 'meshForExport'] as const;
/** A part's mesh slot. */
export type Slot = typeof SLOTS[number];

/**
 * A mesh's arrays read where they're lent (`key` the property read), or lent twice, or taken back onto a mesh that
 * isn't lent.
 */
export class LentMeshError extends Error {
  /** Which misuse: a lent mesh read, one lent twice, one taken back that wasn't lent. */
  readonly code: 'lent' | 'alreadyLent' | 'notLent';
  /** The property read, where a lent mesh was read. */
  readonly key: string | undefined;
  constructor(code: LentMeshError['code'], message: string, key?: string) {
    super(message);
    this.name = 'LentMeshError';
    this.code = code;
    this.key = key;
  }
}

/** The stand-ins of arrays the page holds. */
const standIns = new WeakSet<object>();

/** A stand-in for an array of `length` elements of `bytes` each: its length and byteLength, anything else throws. */
function standIn(length: number, bytes: number): never {
  const s = new Proxy({}, { get(_t, key) {
    if (key === 'length') return length;
    if (key === 'byteLength') return length * bytes;
    throw new LentMeshError('lent', `a mesh's array is with the page (reading ${String(key)}): borrow it back first`,
      String(key));
  } });
  standIns.add(s);
  return s as never;
}

/** Whether a mesh's arrays are lent (its positions, float or on its grid, a stand-in). */
export const isLentMesh = (mesh: Mesh) => {
  const p = mesh.positions ?? mesh.quantizedPositions;
  return p !== undefined && standIns.has(p);
};

/** The distinct buffers of arrays, to transfer. */
export function arrayBuffers(arrays: readonly MeshArrays[]): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>();
  for (const a of arrays) {
    for (const k of MESH_ARRAYS) {
      const v = a[k];
      if (v && v.buffer instanceof ArrayBuffer && v.buffer.byteLength) out.add(v.buffer);
    }
  }
  return [...out];
}

/**
 * A mesh's arrays taken out to hand over (their buffers to transfer: arrayBuffers), the mesh left with stand-ins that
 * keep their lengths.
 */
export function lendMesh(mesh: Mesh): MeshArrays {
  if (isLentMesh(mesh)) throw new LentMeshError('alreadyLent', 'a mesh\'s arrays are with the page already');
  const out: MeshArrays = {};
  const m = mesh as unknown as Record<string, ArrayLike<number> & { BYTES_PER_ELEMENT: number } | undefined>;
  for (const k of MESH_ARRAYS) {
    const a = m[k];
    if (!a) continue;
    (out as Record<string, unknown>)[k] = a;
    m[k] = standIn(a.length, a.BYTES_PER_ELEMENT) as never;
  }
  return out;
}

/** A lent mesh's arrays back (as lendMesh took them, or new ones on the buffers transferred back). */
export function restoreMesh(mesh: Mesh, arrays: MeshArrays): void {
  if (!isLentMesh(mesh)) throw new LentMeshError('notLent', 'a mesh\'s arrays weren\'t lent');
  const m = mesh as unknown as Record<string, unknown>;
  for (const k of MESH_ARRAYS) {
    if (arrays[k]) m[k] = arrays[k];
    else if (standIns.has(m[k] as object)) delete m[k];
  }
}

/**
 * A part's meshes by key, each once: the file's (`f<index>`), then each tessellated mesh by the first slot holding
 * it (SLOTS' order).
 */
export function meshKeys(part: Pick<Part, 'meshesFromFile' | Slot>): [string, Mesh][] {
  const out: [string, Mesh][] = (part.meshesFromFile ?? []).map((m, k) => [`f${k}`, m]);
  const seen = new Set<Mesh>(part.meshesFromFile);
  for (const s of SLOTS) {
    const m = part[s];
    if (m && !seen.has(m)) {
      seen.add(m);
      out.push([s, m]);
    }
  }
  return out;
}

/** A part's mesh by its key (meshKeys'), if it has it. */
export function meshByKey(part: Pick<Part, 'meshesFromFile' | Slot>, key: string): Mesh | undefined {
  return key.startsWith('f') ? part.meshesFromFile?.[Number(key.slice(1))] : part[key as Slot];
}
