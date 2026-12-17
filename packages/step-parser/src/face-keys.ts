// Faces named by their place in a shape representation rather than by instance id, which another write of the file
// changes: `<shell>.<face>`, the shell's number in the order the representation's items reach shells (from 0), the
// face's in that shell's list. Our STEP export's mesh records name faces so (cad-scene's mesh-records.ts), and a
// reader names them back. Reads raw instances (no schema), simple ones only, by the attribute positions the
// AP203/214/242 entities have.

import type { Instance, Value } from './model.ts';

/** The shells' list attribute (faces, or a tessellated shell's items) by shell entity. */
const SHELL_FACES = new Map([['CLOSED_SHELL', 1], ['OPEN_SHELL', 1], ['CONNECTED_FACE_SET', 1],
  ['TESSELLATED_SOLID', 1], ['TESSELLATED_SHELL', 1]]);
/** Entities that stand for a shell they refer to, by the attribute (or list) that does. */
const SHELL_HOLDERS = new Map([['MANIFOLD_SOLID_BREP', [1]], ['FACETED_BREP', [1]], ['BREP_WITH_VOIDS', [1, 2]],
  ['SHELL_BASED_SURFACE_MODEL', [1]], ['ORIENTED_CLOSED_SHELL', [2]], ['ORIENTED_OPEN_SHELL', [2]]]);

const refsOf = (v: Value | undefined): number[] => {
  if (!v) return [];
  if (v.k === 'ref') return [v.v];
  if (v.k === 'refs') return Array.from(v.v);
  if (v.k === 'list') return v.v.flatMap(refsOf);
  return [];
};

/** A representation's items: its second attribute, a simple instance's or a complex one's REPRESENTATION part's. */
function repItems(inst: Instance): number[] {
  if (!('parts' in inst)) return refsOf(inst.attrs[1]);
  const rep = inst.parts.find((p) => p.type === 'REPRESENTATION');
  return rep ? refsOf(rep.attrs[1]) : [];
}

/**
 * Each face's key (`<shell>.<face>`) by instance id, for the representation `rep`: its items in order, each solid's,
 * surface model's or oriented shell's shells in the order it lists them, each shell numbered when first reached, each
 * face (an ORIENTED_FACE as the face it turns) keyed where first reached. B-rep shells (CLOSED_SHELL, OPEN_SHELL) and
 * tessellated ones (TESSELLATED_SOLID, TESSELLATED_SHELL) alike; items of other kinds skipped.
 */
export function faceKeys(get: (id: number) => Instance | undefined, rep: number): Map<number, string> {
  const out = new Map<number, string>(), shells = new Set<number>();
  let shellNo = 0;
  const shell = (id: number, depth: number): void => {
    const inst = get(id);
    if (!inst || 'parts' in inst || depth > 4) return;
    const at = SHELL_FACES.get(inst.type);
    if (at !== undefined) {
      if (shells.has(id)) return;
      shells.add(id);
      const s = shellNo++;
      refsOf(inst.attrs[at]).forEach((f, k) => {
        const face = get(f);
        const own = face && !('parts' in face) && face.type === 'ORIENTED_FACE' ? refsOf(face.attrs[2])[0] ?? f : f;
        if (!out.has(own)) out.set(own, `${s}.${k}`);
      });
      return;
    }
    for (const a of SHELL_HOLDERS.get(inst.type) ?? []) for (const r of refsOf(inst.attrs[a])) shell(r, depth + 1);
  };
  const r = get(rep);
  if (r) for (const item of repItems(r)) shell(item, 0);
  return out;
}
