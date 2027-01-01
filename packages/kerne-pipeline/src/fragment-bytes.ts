// A fragment as bytes, for a kerne file: its structure, each part's geometry replaced by its key in the part store
// (part-store.ts), whose entries are saved beside it; read back against a store holding those entries.

import { type Part, type Scene } from '@ncotb/cad-scene';
import type { LedgerReport } from '@ncotb/kerne-optree';
import { BlobError, decodeBlob, encodeBlob } from './blobs.ts';
import { type FragmentProblem, fragmentProblem } from './fragment-codes.ts';
import type { Fragment } from './fragment.ts';
import { SLOTS, type Slot } from './mesh-lending.ts';
import type { PartStore } from './part-store.ts';

/** The version fragmentBytes writes; fragmentFrom reads only it. */
export const FRAGMENT_BYTES_VERSION = 1;

/** What a part's entry in a fragment's bytes holds: its fields but its geometry, the key of that, its file slots. */
interface SavedPart {
  part: Record<string, unknown>;
  key: string;
  slots?: Partial<Record<Slot, number>>;
}

/** The part's fields that are its geometry (the store's) or in memory only. */
const NOT_SAVED: readonly string[] = ['origin', 'closed', 'brep', 'meshesFromFile', 'work', ...SLOTS];

/**
 * A fragment's bytes: one blob (blobs.ts) of its scene (diagnostics and nextId included), each part's geometry
 * (origin, closed, B-rep, file meshes) replaced by its store key, a slot holding one of its file meshes by that mesh's
 * index, other slot meshes and wall times left out; its unhealed parts where there are any, its ledger report where
 * it has one. The same fragment gives the same bytes.
 * @throws RangeError where `partKeys` isn't one key per part (the caller's bug).
 */
export function fragmentBytes(fragment: Fragment): Uint8Array {
  const { scene, partKeys } = fragment;
  if (partKeys.length !== scene.parts.length) {
    throw new RangeError(`fragmentBytes: ${partKeys.length} keys for ${scene.parts.length} parts`);
  }
  const parts: SavedPart[] = scene.parts.map((p, i) => {
    const part: Record<string, unknown> = { ...p };
    for (const k of NOT_SAVED) delete part[k];
    const slots: Partial<Record<Slot, number>> = {};
    let any = false;
    for (const s of SLOTS) {
      const m = p[s], at = m ? p.meshesFromFile?.indexOf(m) ?? -1 : -1;
      if (at >= 0) [slots[s], any] = [at, true];
    }
    return { part, key: partKeys[i]!, ...(any ? { slots } : {}) };
  });
  // (None unhealed: left out, so a healed fragment's bytes don't say it.)
  return encodeBlob({ version: FRAGMENT_BYTES_VERSION, scene: { ...scene, parts: [] }, parts,
    ...(fragment.unhealed.length ? { unhealed: fragment.unhealed } : {}),
    ...(fragment.ledger ? { ledger: fragment.ledger } : {}) });
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
  && !Array.isArray(v) && !ArrayBuffer.isView(v);

/** Whether a value read is a ledger report: its arrays Int32Arrays, its tiers named, its offsets one past `lost`. */
function isLedger(v: unknown): v is LedgerReport {
  if (!isRecord(v) || !Array.isArray(v.carried)) return false;
  const ints = (x: unknown): x is Int32Array => x instanceof Int32Array;
  if (!v.carried.every((c) => isRecord(c) && typeof c.tier === 'string' && ints(c.numbers))) return false;
  if (!ints(v.lost) || !ints(v.candidateAt) || !ints(v.candidates)) return false;
  return v.candidateAt.length === 0 || (v.candidateAt.length === v.lost.length + 1
    && v.candidateAt[v.lost.length] === v.candidates.length);
}

/**
 * The fragment of fragmentBytes' bytes, each part's geometry the store's entry under its key (its file slots that
 * entry's meshes), its unhealed parts (none where the bytes list none), its ledger report where they hold one; or the
 * problem: bytes that aren't a fragment's (`fragment.badBytes`), a part whose key the store hasn't
 * (`fragment.partMissing`, the first).
 */
export function fragmentFrom(bytes: Uint8Array, store: PartStore): Fragment | FragmentProblem {
  const bad = (fault: 'version' | 'shape' | BlobError['code']) =>
    fragmentProblem('fragment.badBytes', { what: 'fragment', fault });
  let v: unknown;
  try {
    v = decodeBlob(bytes);
  } catch (e) {
    if (e instanceof BlobError) return bad(e.code);
    throw e;
  }
  if (!isRecord(v)) return bad('shape');
  if (v.version !== FRAGMENT_BYTES_VERSION) return bad('version');
  if (!isRecord(v.scene) || !Array.isArray(v.parts)) return bad('shape');
  const n = v.parts.length, unhealed = v.unhealed ?? [];
  if (!Array.isArray(unhealed) || !unhealed.every((i, k) => Number.isInteger(i) && i >= 0 && i < n
    && (k === 0 || i > unhealed[k - 1]))) return bad('shape');
  if (v.ledger !== undefined && !isLedger(v.ledger)) return bad('shape');
  const parts: Part[] = [], partKeys: string[] = [];
  for (let i = 0; i < v.parts.length; i++) {
    const saved = v.parts[i] as unknown;
    if (!isRecord(saved) || !isRecord(saved.part) || typeof saved.key !== 'string'
      || (saved.slots !== undefined && !isRecord(saved.slots))) return bad('shape');
    const g = store.get(saved.key);
    if (!g) return fragmentProblem('fragment.partMissing', { part: i, key: saved.key });
    const part = { ...saved.part, origin: g.origin, ...(g.closed !== undefined ? { closed: g.closed } : {}),
      ...(g.brep ? { brep: g.brep } : {}), ...(g.meshesFromFile ? { meshesFromFile: g.meshesFromFile } : {}) } as Part;
    for (const [s, at] of Object.entries(saved.slots ?? {})) {
      const m = (SLOTS as readonly string[]).includes(s) && typeof at === 'number' ? g.meshesFromFile?.[at] : undefined;
      if (!m) return bad('shape');
      part[s as Slot] = m;
    }
    parts.push(part);
    partKeys.push(saved.key);
  }
  return { scene: { ...(v.scene as unknown as Scene), parts }, partKeys, unhealed: unhealed as number[],
    ...(v.ledger !== undefined ? { ledger: v.ledger as LedgerReport } : {}) };
}
