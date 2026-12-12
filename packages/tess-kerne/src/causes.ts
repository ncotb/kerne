// The faces tess-kerne failed or kept with defects, read from a result's data (cad-scene's mesh.causes diagnostic
// and its `defects`), for what shows or classifies them (the viewer's Details and problems dialog, the corpus checks),
// without the module. Never from the messages' words, which are for people.
import { CAUSES_HEAD, type Diagnostic, type FaceDefect, hasCode, KEPT_HEAD } from '@ncotb/cad-scene';

/** mesh.causes' message's opening words (cad-scene's codes.ts), for its current users. */
export { CAUSES_HEAD };

/**
 * Each failed face's id to its "<status>: <cause>", from these diagnostics' mesh.causes data (empty if none has it;
 * a face given no cause, "cause not given").
 */
export function failedCauses(r: { readonly diagnostics: readonly Diagnostic[] }):
  Map<number, string> {
  const out = new Map<number, string>();
  for (const x of r.diagnostics)
    if (hasCode(x, 'mesh.causes'))
      for (const c of x.data.causes) out.set(c.face, `${c.status}: ${c.cause ?? 'cause not given'}`);
  return out;
}

/**
 * Each failed face's id to its cause's kind (tess-kerne's FaceCause by name: `boundaryCrossing`, `edgeOffSurface`,
 * ...), from these diagnostics' mesh.causes data: what to classify the faces by. Faces given no kind left out.
 */
export function failedKinds(r: { readonly diagnostics: readonly Diagnostic[] }): Map<number, string> {
  const out = new Map<number, string>();
  for (const x of r.diagnostics)
    if (hasCode(x, 'mesh.causes'))
      for (const c of x.data.causes) if (c.kind !== undefined) out.set(c.face, c.kind);
  return out;
}

/** mesh.keptDefects' message's opening words (cad-scene's codes.ts), for its current users. */
export { KEPT_HEAD };

/**
 * Each face kept with a defect (part.h's PartOptions::keepDefects): its id to its defects in words, from the result's
 * `defects`, else these diagnostics' mesh.keptDefects data.
 */
export function keptDefects(r: { readonly diagnostics: readonly Diagnostic[];
  readonly defects?: readonly FaceDefect[] }): Map<number, string> {
  const out = new Map<number, string>();
  const defects = r.defects ?? r.diagnostics.flatMap((x) => (hasCode(x, 'mesh.keptDefects') ? x.data.defects : []));
  for (const d of defects) out.set(d.entityId, d.what);
  return out;
}
