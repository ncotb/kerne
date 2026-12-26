// What tests of importing and converting share: a small placed mesh scene, and any scene's placed triangles in a form
// every format reads back alike.
import { identity, type Mat4, type Mesh, type Scene } from '@ncotb/cad-scene';

const translation = (x: number, y: number, z: number): Mat4 => {
  const m = identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
};

/**
 * A closed tetrahedron (one face of four triangles, the part's corners (0..1) along each axis), red, placed at
 * (10, 0, 0) in an assembly 'asm'.
 */
export function scene(): Scene {
  const mesh: Mesh = { origin: [0, 0, 0], positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1),
    indices: Uint32Array.of(0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3), faces: [{ source: 5, start: 0, count: 12 }] };
  return {
    unit: 'millimetre',
    components: [{ name: 'asm', sources: [], properties: {}, children: [], parts: [
      { part: 0, transform: translation(10, 0, 0) }] }],
    roots: [{ component: 0, transform: identity(), sources: [], properties: {} }],
    parts: [{ name: 'tet', sources: [], properties: {}, origin: [0, 0, 0], meshForExport: mesh, material: 0 }],
    materials: [{ name: 'red', color: [1, 0, 0], opacity: 1, sources: [] }],
    layers: [], overrides: [], properties: {}, diagnostics: [],
  };
}

/** The scene's placed triangles: their world corners, rounded to 1e-4 and sorted, so formats compare alike. */
export function placedTriangles(s: Scene): string[] {
  const out: string[] = [];
  const walk = (parts: { part: number; transform: Mat4 }[], t: Mat4) => {
    for (const r of parts) {
      const p = s.parts[r.part]!, m = p.meshForExport ?? p.meshesFromFile?.[0];
      if (!m) continue;
      const w = mul(t, r.transform);
      for (let k = 0; k < m.indices.length; k += 3) {
        const c = [0, 1, 2].map((j) => {
          const v = 3 * m.indices[k + j]!;
          const x = m.positions![v]! + m.origin[0], y = m.positions![v + 1]! + m.origin[1];
          const z = m.positions![v + 2]! + m.origin[2];
          return [0, 1, 2].map((i) => (Math.round(1e4 * (w[i]! * x + w[4 + i]! * y + w[8 + i]! * z + w[12 + i]!))
            / 1e4) + 0).join(',');
        }).sort();
        out.push(c.join(' '));
      }
    }
  };
  const node = (c: number, t: Mat4) => {
    const comp = s.components[c]!;
    walk(comp.parts, t);
    for (const ch of comp.children) node(ch.component, mul(t, ch.transform));
  };
  walk(s.rootParts ?? [], identity());
  for (const r of s.roots) node(r.component, r.transform);
  return out.sort();
}
function mul(a: Mat4, b: Mat4): Mat4 {
  const o = new Float64Array(16);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    let x = 0;
    for (let k = 0; k < 4; k++) x += a[4 * k + i]! * b[4 * j + k]!;
    o[4 * j + i] = x;
  }
  return o;
}

