// Rigid placements (docs/dev-notes.md): every occurrence's and part reference's transform a rotation and a
// translation. Each placement's stretch (a mirror, a scale, a shear: the polar decomposition's) is baked into what it
// places: a component copied per distinct stretch reaching it (its own placements then take the stretch in turn), a
// part per distinct stretch at its references, its meshes exactly and its B-rep where the stretch is a similarity (a
// mirror, an even scale; cad-brep's README.md, "Transforms"). Placements that are rotations to the precision of the
// data (TRANSFORM_TOLERANCE) are left as they are: no copies for rounding.

import { coded } from './codes.ts';
import { giveSceneIds } from './scene-ids.ts';
import type { Diagnostic, Mat4, Occurrence, Part, PartRef, Scene } from './scene.ts';
import { apply3, det3, I3, inverse3, lin, type M3, mat4, mul3, similarityScale, stretchPart, transpose }
  from './stretch.ts';
import { TRANSFORM_TOLERANCE } from './transforms.ts';

/**
 * A linear map as a rotation times a stretch, A = R K: R the polar decomposition's orthogonal factor, made a rotation
 * where it's a mirror (times a mirror in z, which K then holds). Undefined for a singular map.
 */
export function rigidPart(a: M3): { rotation: M3; stretch: M3 } | undefined {
  let x = a.slice();
  for (let k = 0; k < 100; k++) {
    const inv = inverse3(x);
    if (!inv) return undefined;
    const y = transpose(inv), next = x.map((v, i) => (v + y[i]!) / 2);
    const change = Math.max(...next.map((v, i) => Math.abs(v - x[i]!)));
    x = next;
    if (change <= 1e-15) break;
  }
  const rotation = det3(x) < 0 ? mul3(x, [1, 0, 0, 0, 1, 0, 0, 0, -1]) : x;
  return { rotation, stretch: mul3(transpose(rotation), a) };
}

/** Whether a stretch is the identity to the data's precision. */
const isNone = (k: M3) => k.every((v, i) => Math.abs(v - I3[i]!) <= TRANSFORM_TOLERANCE);

/**
 * Makes every placement in the scene rigid, baking stretches into copies of what they place. Parts and
 * components keep their indices; copies are added after them. `keepMeasures`: parts' measures are of the parts as
 * placed already, the stretches the file's artifacts (our extras: written from a rigid scene, the stretch a format's
 * dequantization or frame), so copies keep them as they are rather than scaled.
 */
export function rigidPlacements(scene: Scene, opts: { keepMeasures?: boolean } = {}): void {
  const keyOf = (k: M3) => k.map((v) => v.toPrecision(12)).join();
  // The tree as it was: copies are made from the originals, never from what this pass already changed.
  const original = scene.components.map((c) => ({ parts: c.parts.map((r) => ({ ...r })),
    children: c.children.map((o) => ({ ...o })) }));
  const parts = new Map<string, number>(), components = new Map<string, number>();
  const originalParts = scene.parts.length;
  let baked = 0;
  const say = (d: Diagnostic, part: Part) =>
    scene.diagnostics.push({ ...d, ...(part.sources[0] ? { source: part.sources[0] } : {}) });

  /** A placement under an incoming stretch: its rigid transform, and the stretch it passes on. */
  const place = (m: Mat4, k: M3): { transform: Mat4; stretch: M3 } => {
    const l = mul3(k, lin(m)), t = apply3(k, [m[12]!, m[13]!, m[14]!]);
    const split = rigidPart(l);
    if (!split || isNone(split.stretch)) return { transform: isNone(k) ? m : mat4(l, t), stretch: I3 };
    baked++;
    return { transform: mat4(split.rotation, t), stretch: split.stretch };
  };
  const partFor = (p: number, k: M3): number => {
    if (isNone(k)) return p;
    const key = `${p}|${keyOf(k)}`;
    const known = parts.get(key);
    if (known !== undefined) return known;
    const { part, diagnostics: notes } = stretchPart(scene.parts[p]!, mat4(k, [0, 0, 0]),
      { of: p, keepMeasures: opts.keepMeasures ?? false });
    delete part.id;
    for (const n of notes) say(n, part);
    scene.parts.push(part);
    parts.set(key, scene.parts.length - 1);
    return scene.parts.length - 1;
  };
  // (A copy's placements are new nodes, their ids fresh.)
  const fresh = <T extends { id?: number }>(x: T, copy: boolean): T => {
    if (copy) delete x.id;
    return x;
  };
  const refs = (c: number, k: M3, copy: boolean): { parts: PartRef[]; children: Occurrence[] } => ({
    parts: original[c]!.parts.map((r) => {
      const { transform, stretch } = place(r.transform, k);
      return fresh({ ...r, transform, part: partFor(r.part, stretch) }, copy);
    }),
    children: original[c]!.children.map((o) => {
      const { transform, stretch } = place(o.transform, k);
      return fresh({ ...o, transform, component: componentFor(o.component, stretch) }, copy);
    }),
  });
  // A component's first stretch is made in place, later ones in copies (no original left behind unused). (Indices
  // taken before recursing, so a component that contains itself ends the walk there.)
  const used = new Set<number>();
  const componentFor = (c: number, k: M3): number => {
    const key = `${c}|${isNone(k) ? '' : keyOf(k)}`;
    const known = components.get(key);
    if (known !== undefined) return known;
    let index = c;
    if (used.has(c)) {
      const { id: _, ...copy } = scene.components[c]!;
      scene.components.push({ ...copy, parts: [], children: [] });
      index = scene.components.length - 1;
    }
    used.add(c);
    components.set(key, index);
    Object.assign(scene.components[index]!, refs(c, k, index !== c));
    return index;
  };
  scene.roots = scene.roots.map((o) => {
    const { transform, stretch } = place(o.transform, I3);
    return { ...o, transform, component: componentFor(o.component, stretch) };
  });
  if (scene.rootParts) {
    scene.rootParts = scene.rootParts.map((r) => {
      const { transform, stretch } = place(r.transform, I3);
      return { ...r, transform, part: partFor(r.part, stretch) };
    });
  }
  // Components no root reaches: their own placements made rigid too.
  for (let c = 0; c < original.length; c++) if (!used.has(c)) componentFor(c, I3);
  foldBack(scene, originalParts);
  // (Copies made in a numbered scene numbered from its counter.)
  if (scene.nextId !== undefined) giveSceneIds(scene);
  // (Said where copies were needed: a stretch every reference shares, a file's unit say, is only a conversion.)
  if (baked && (scene.parts.length > originalParts || scene.components.length > original.length)) {
    scene.diagnostics.push(coded('info', 'import.stretchesBaked', { placements: baked,
      parts: scene.parts.length - originalParts, components: scene.components.length - original.length }));
  }
}

/**
 * A part placed at one stretch only: its copy takes its place (no original left unplaced), stretched but no copy (an
 * even scale, a conversion, not even that). Parts after it renumbered, every reference with them.
 */
function foldBack(scene: Scene, originals: number): void {
  const placed = new Set<number>();
  for (const c of scene.components) for (const r of c.parts) placed.add(r.part);
  for (const r of scene.rootParts ?? []) placed.add(r.part);
  const copies = new Map<number, number[]>();
  for (let k = originals; k < scene.parts.length; k++) {
    const of = scene.parts[k]!.stretched!.of!;
    copies.set(of, [...(copies.get(of) ?? []), k]);
  }
  const into = new Map<number, number>();
  for (const [of, list] of copies) {
    if (placed.has(of) || list.length !== 1) continue;
    const part = scene.parts[list[0]!]!;
    const k = lin(part.stretched!.stretch), s = similarityScale(k);
    if (s !== undefined && det3(k) > 0) delete part.stretched;
    else part.stretched = { stretch: part.stretched!.stretch };
    // (The copy takes the original's place, so its id.)
    if (scene.parts[of]!.id !== undefined) part.id = scene.parts[of]!.id;
    scene.parts[of] = part;
    into.set(list[0]!, of);
  }
  if (!into.size) return;
  const index = new Map<number, number>();
  const kept: Part[] = [];
  scene.parts.forEach((p, k) => {
    if (into.has(k)) return;
    index.set(k, kept.length);
    kept.push(p);
  });
  const to = (k: number) => into.get(k) ?? index.get(k)!;
  for (const p of kept) if (p.stretched?.of !== undefined) p.stretched = { ...p.stretched, of: to(p.stretched.of) };
  scene.parts = kept;
  for (const c of scene.components) for (const r of c.parts) r.part = to(r.part);
  for (const r of scene.rootParts ?? []) r.part = to(r.part);
}
