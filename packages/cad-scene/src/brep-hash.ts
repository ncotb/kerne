// The name of a part's model and analysis that meshes and measures carry (Mesh.sourceBrepHash,
// Measures.sourceBrepHash, TessellationResult.sourceBrepHash), so a consumer can tell one made from the current
// model from one made before it was healed or replaced.

import { sha256 } from './sha256.ts';

/**
 * A part's model and analysis as `sourceBrepHash` names them (Mesh's and Measures'): SHA-256 in hex over the model's
 * buffer's digest then, where it has one, the analysis buffer's (digests of fixed length, so neither can be read as
 * the other's).
 */
export async function sourceBrepHash(model: Uint8Array, analysis?: Uint8Array): Promise<string> {
  const m = await sha256(model as BufferSource), a = analysis?.length ? await sha256(analysis as BufferSource)
    : undefined;
  const all = new Uint8Array(m.length + (a?.length ?? 0));
  all.set(m);
  if (a) all.set(a, m.length);
  let hex = '';
  for (const b of await sha256(all)) hex += b.toString(16).padStart(2, '0');
  return hex;
}
