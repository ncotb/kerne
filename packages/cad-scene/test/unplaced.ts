// A scene with definitions placed nowhere, and the same scene without them: what every exporter's test of unplaced
// definitions compares (each format's output for the two the same bytes). Shared with the exporters' tests.
import { giveSceneIds, identity, type Mat4, type Mesh, type Scene } from '../src/index.ts';

const at = (x: number, y = 0, z = 0): Mat4 => {
  const m = identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
};

/** A right triangle in z = 0, legs 1 along x and y, face 1; positions relative to its origin (2, 0, 0). */
export const triangle = (): Mesh => ({ origin: [2, 0, 0], positions: Float32Array.of(-2, 0, 0, -1, 0, 0, -2, 1, 0),
  normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1), indices: Uint32Array.of(0, 1, 2),
  faces: [{ source: 1, start: 0, count: 3 }], provenance: 'file' });

/**
 * Every definition placed: two materials; parts `a` (material 0, STEP source #10) and `b`, each a triangle; `asm`
 * placing a at x 10 and b at x 20 (material 1), `top` placing asm at y 5; roots top, and asm at z 7; b again as a
 * root part at x 30; a layer of a and b's face 1; an override recolouring top's asm. Numbered.
 */
export function placedScene(): Scene {
  const part = (name: string, sources: Scene['parts'][number]['sources']) => {
    const mesh = triangle();
    return { name, sources, properties: {}, origin: [2, 0, 0] as [number, number, number], meshesFromFile: [mesh],
      meshForExport: mesh };
  };
  const s: Scene = {
    unit: 'millimetre',
    materials: [{ name: 'red', color: [1, 0, 0], opacity: 1, sources: [] },
      { name: 'green', color: [0, 1, 0], opacity: 1, sources: [] }],
    parts: [{ ...part('a', [{ format: 'step', id: 10 }]), material: 0 }, part('b', [])],
    components: [
      { name: 'asm', sources: [{ format: 'step', id: 20 }], properties: {}, children: [],
        parts: [{ part: 0, transform: at(10) }, { part: 1, transform: at(20), material: 1 }] },
      { name: 'top', sources: [], properties: {}, parts: [],
        children: [{ component: 0, transform: at(0, 5), sources: [{ format: 'step', id: 30 }], properties: {} }] }],
    roots: [{ component: 1, transform: identity(), sources: [], properties: {} },
      { component: 0, transform: at(0, 0, 7), sources: [], properties: {} }],
    rootParts: [{ part: 1, transform: at(30) }],
    layers: [{ name: 'l', visible: true, parts: [0], faces: [{ part: 1, face: 1 }], sources: [] }],
    overrides: [{ path: [0, 0], material: 1, sources: [] }],
    properties: {}, diagnostics: [],
  };
  giveSceneIds(s);
  return s;
}

/**
 * `scene` with a part and a component placed nowhere put first in their tables (every index after them moved up),
 * with STEP sources far above the placed ones (#5000, #6000, #6001: a writer counting them shifts its fresh ids): the
 * part a triangle, with a material of its own; the component placing it and the placed `asm`, itself placed by no
 * root. Their ids are above the scene's; the placed nodes keep theirs.
 */
export function withUnplaced(scene: Scene): Scene {
  const s = structuredClone(scene);
  for (const c of s.components) {
    for (const o of c.children) o.component++;
    for (const r of c.parts) r.part++;
  }
  for (const o of s.roots) o.component++;
  for (const r of s.rootParts ?? []) r.part++;
  for (const l of s.layers) {
    l.parts = l.parts.map((p) => p + 1);
    for (const f of l.faces) f.part++;
  }
  for (const o of s.overrides) for (const f of o.faceMaterials ?? []) f.part++;
  const mesh = triangle();
  s.parts.unshift({ name: 'lone', sources: [{ format: 'step', id: 5000 }], properties: {}, origin: [2, 0, 0],
    material: 1, meshesFromFile: [mesh], meshForExport: mesh });
  s.components.unshift({ name: 'spare', sources: [{ format: 'step', id: 6000 }], properties: {},
    parts: [{ part: 0, transform: at(1) }],
    children: [{ component: 1, transform: at(2), sources: [{ format: 'step', id: 6001 }], properties: {} }] });
  delete s.parts[0]!.id;
  delete s.components[0]!.id;
  delete s.components[0]!.parts[0]!.id;
  delete s.components[0]!.children[0]!.id;
  giveSceneIds(s);
  return s;
}

/**
 * placedScene and withUnplaced of it, the placed one's nextId raised to the other's: the ids withUnplaced gives are
 * the scene's to count (extras write nextId), so only that differs between them otherwise.
 */
export function unplacedPair(): { placed: Scene; unplaced: Scene } {
  const unplaced = withUnplaced(placedScene()), placed = placedScene();
  placed.nextId = unplaced.nextId;
  return { placed, unplaced };
}
