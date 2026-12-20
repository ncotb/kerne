// A mesh's records as our STEP export writes them (step-export's records.ts): the user defined attribute named
// MESH_RECORDS_ATTRIBUTE on a tessellated representation's solid or shell, its text joined from its items and read by
// cad-scene's meshRecordsFromText, faces by their places in the keyed representation, the digest computed here over
// the file's instances. An edit by another system to either representation's instances leaves a different digest,
// and the records unread.

import { MESH_RECORDS_ATTRIBUTE, type MeshRecords, type MeshRecordsRefusal, meshRecordsFromText }
  from '@ncotb/cad-scene';
import { faceKeys, graphDigest, type Reader } from '@ncotb/step-parser';

/** What reading a mesh's records found: none written, the records, or records refused and why. */
export type FileMeshRecords = { found: false } | { found: true; ok: true; records: MeshRecords }
  | { found: true; ok: false; why: MeshRecordsRefusal };

/** The text of the attribute on representation `meshRep`'s items (positions), its chunks in order; else undefined. */
function attributeText(r: Reader, meshRep: number): string[] | undefined {
  for (const item of r.refs(meshRep, 'items')) {
    if (!r.is(item, 'TESSELLATED_SOLID') && !r.is(item, 'TESSELLATED_SHELL')) continue;
    for (const usage of r.referrers(item, 'GEOMETRIC_ITEM_SPECIFIC_USAGE', 'identified_item')) {
      const aspect = r.ref(usage, 'definition');
      if (aspect < 0) continue;
      for (const definition of r.referrers(aspect, 'PROPERTY_DEFINITION', 'definition')) {
        const named = r.referrers(definition, 'GENERAL_PROPERTY_ASSOCIATION', 'derived_definition')
          .some((a) => r.str(r.ref(a, 'base_definition'), 'name') === MESH_RECORDS_ATTRIBUTE);
        if (!named) continue;
        for (const pdr of r.referrers(definition, 'PROPERTY_DEFINITION_REPRESENTATION', 'definition')) {
          const value = r.ref(pdr, 'used_representation');
          if (value < 0) continue;
          return r.refs(value, 'items').map((x) => r.str(x, 'description') ?? '');
        }
      }
    }
  }
  return undefined;
}

/**
 * The records written on the tessellated representation at position `meshRep`, its faces keyed by their places in
 * `keyedRep` (the B-rep's shape representation the mesh is of, else the mesh's own), each face given as its
 * instance's `#` id. Whole or nothing: a refusal says why (another digest: the file was edited since).
 */
export function readMeshRecords(r: Reader, meshRep: number, keyedRep: number = meshRep): FileMeshRecords {
  const text = attributeText(r, meshRep);
  if (!text) return { found: false };
  const file = r.model.file, get = (id: number) => file.instance(id);
  const meshId = r.id(meshRep), keyedId = r.id(keyedRep);
  const digest = graphDigest(get, keyedId === meshId ? [meshId] : [meshId, keyedId]);
  const keys = faceKeys(get, keyedId);
  // Each key's face: keys are distinct (faceKeys gives each face one), so a sorted list of them answers by search.
  const byKey = Array.from(keys, ([id, key]) => [key, id] as const).sort((a, b) => (a[0] < b[0] ? -1 : +(a[0] > b[0])));
  const faceOf = (key: string) => {
    let lo = 0, hi = byKey.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (byKey[mid]![0] < key) lo = mid + 1;
      else hi = mid;
    }
    return byKey[lo]?.[0] === key ? byKey[lo]![1] : undefined;
  };
  const read = meshRecordsFromText(text, { digest, faceOf });
  return read.ok ? { found: true, ok: true, records: read.records } : { found: true, ok: false, why: read.why };
}
