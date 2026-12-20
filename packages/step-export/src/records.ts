// A mesh's records (cad-scene's mesh-records.ts) in a STEP file, as a user defined attribute on the mesh's tessellated
// solid or shell (the CAx-IF's User Defined Attributes): a SHAPE_ASPECT tied to the item by a
// GEOMETRIC_ITEM_SPECIFIC_USAGE, a PROPERTY_DEFINITION of it that a GENERAL_PROPERTY named MESH_RECORDS_ATTRIBUTE
// names, and as its value a REPRESENTATION of DESCRIPTIVE_REPRESENTATION_ITEMs whose descriptions, joined in the
// items' order, are the records' text: so no one string is large. step-import's records.ts reads it back.

import { MESH_RECORDS_ATTRIBUTE, type MeshRecords, meshRecordsText } from '@ncotb/cad-scene';
import { faceKeys, graphDigest, type Instance, makeList, type Value } from '@ncotb/step-parser';
import type { StepIds } from './geometry.ts';

const str = (v = ''): Value => ({ k: 'str', v });
const ref = (v: number): Value => ({ k: 'ref', v });

/** The most characters of text one DESCRIPTIVE_REPRESENTATION_ITEM holds (a line longer than it is one item). */
export const RECORDS_CHUNK = 1 << 15;

/**
 * Instances by id over lists of them, by a binary search on their ids sorted: no hash keyed per instance, which a
 * large part's B-rep could take past a Map's limit.
 */
export function instanceLookup(lists: readonly (readonly Instance[])[]): (id: number) => Instance | undefined {
  let n = 0;
  for (const l of lists) n += l.length;
  const all: Instance[] = new Array(n);
  let k = 0;
  for (const l of lists) for (const x of l) all[k++] = x;
  const order = Uint32Array.from({ length: n }, (_, i) => i).sort((a, b) => all[a]!.id - all[b]!.id);
  const ids = Float64Array.from(order, (i) => all[i]!.id);
  return (id) => {
    let lo = 0, hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (ids[mid]! < id) lo = mid + 1;
      else hi = mid;
    }
    return lo < n && ids[lo] === id ? all[order[lo]!] : undefined;
  };
}

/** What the attribute is made of: the text in chunks, and what it hangs on. */
export interface RecordsAttribute {
  /** The tessellated representation and its solid or shell the attribute is on. */
  rep: number;
  item: number;
  /** The records' text, in chunks of at most RECORDS_CHUNK characters each (save a longer line). */
  chunks: string[];
}

/**
 * The records' text for a mesh written as `meshRep`, keyed by its faces' places in `keyedRep` (the B-rep's
 * representation for a part with one, else the mesh's), with the digest of both graphs. `get` must hold every
 * instance either reaches; `written` gives each record's face (a source id) its written id. Undefined when a face has
 * no place (not written, or in no shell), so the records would be partial. `chunk` the most characters per chunk.
 */
export function recordsChunks(records: MeshRecords, get: (id: number) => Instance | undefined, meshRep: number,
  keyedRep: number, written: ReadonlyMap<number, number>, chunk = RECORDS_CHUNK): string[] | undefined {
  const keys = faceKeys(get, keyedRep);
  const digest = graphDigest(get, keyedRep === meshRep ? [meshRep] : [meshRep, keyedRep]);
  const keyOf = (face: number) => { const w = written.get(face); return w === undefined ? undefined : keys.get(w); };
  for (const faces of [records.faceTriageRecords?.entityId ?? [], records.withheldFaces ?? [],
    Array.isArray(records.facesFromFallback) ? records.facesFromFallback : []]) {
    for (const f of faces) if (keyOf(f) === undefined) return undefined;
  }
  const chunks: string[] = [];
  let at: string[] = [], size = 0;
  for (const line of meshRecordsText(records, { digest, keyOf })) {
    if (size + line.length > chunk && at.length) { chunks.push(at.join('')); at = []; size = 0; }
    at.push(line), size += line.length;
  }
  if (at.length) chunks.push(at.join(''));
  return chunks;
}

/** The attribute's instances, `pds` the product definition shape the shape aspect is of, `context` its value's. */
export function recordsInstances(ids: StepIds, a: RecordsAttribute, pds: number, context: number): Instance[] {
  const out: Instance[] = [];
  const emit = (type: string, attrs: Value[]) => { const id = ids.fresh(); out.push({ id, type, attrs }); return id; };
  const aspect = emit('SHAPE_ASPECT', [str(), str(), ref(pds), { k: 'enum', v: 'F' }]);
  emit('GEOMETRIC_ITEM_SPECIFIC_USAGE', [str(), str(), ref(aspect), ref(a.rep), ref(a.item)]);
  const definition = emit('PROPERTY_DEFINITION', [str('user defined attribute'), str(), ref(aspect)]);
  const general = emit('GENERAL_PROPERTY', [str(), str(MESH_RECORDS_ATTRIBUTE), { k: 'unset' }]);
  emit('GENERAL_PROPERTY_ASSOCIATION', [str(), str(), ref(general), ref(definition)]);
  const items = a.chunks.map((c, k) => emit('DESCRIPTIVE_REPRESENTATION_ITEM', [str(String(k + 1)), str(c)]));
  const value = emit('REPRESENTATION', [str(MESH_RECORDS_ATTRIBUTE), makeList(items.map(ref)), ref(context)]);
  emit('PROPERTY_DEFINITION_REPRESENTATION', [ref(definition), ref(value)]);
  return out;
}
