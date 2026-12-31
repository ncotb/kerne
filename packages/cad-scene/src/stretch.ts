// Stretching a part: a copy with a linear map (a mirror, a scale, a shear) baked into its meshes and, where the map is
// a similarity, its B-rep model (cad-brep's README.md, "Transforms"); rigid.ts bakes placements' stretches with it,
// the scene editor's stretch makes a copy with it. Also the 3 x 3 arithmetic both use.

import { rowCount, transformBrep } from '@ncotb/cad-brep';
import { meshBox } from './bounds.ts';
import { coded } from './codes.ts';
import { partMeshesMapped } from './mesh.ts';
import type { Box, Diagnostic, Mat4, Mesh, Part, Vec3 } from './scene.ts';
import { fatMesh } from './thin-mesh.ts';

/** A 3 x 3 matrix, column-major. */
export type M3 = number[];

/** The 3 x 3 identity. */
export const I3: M3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
/** A 4 x 4 matrix's linear part. */
export const lin = (m: Mat4): M3 => [m[0]!, m[1]!, m[2]!, m[4]!, m[5]!, m[6]!, m[8]!, m[9]!, m[10]!];
/** a b. */
export const mul3 = (a: M3, b: M3): M3 => Array.from({ length: 9 }, (_, k) => {
  const i = k % 3, j = (k - i) / 3;
  return a[i]! * b[3 * j]! + a[3 + i]! * b[3 * j + 1]! + a[6 + i]! * b[3 * j + 2]!;
});
/** a p. */
export const apply3 = (a: M3, p: ArrayLike<number>): Vec3 => [0, 1, 2].map((i) => a[i]! * p[0]! + a[3 + i]! * p[1]!
  + a[6 + i]! * p[2]!) as Vec3;
/** a's transpose. */
export const transpose = (a: M3): M3 => [a[0]!, a[3]!, a[6]!, a[1]!, a[4]!, a[7]!, a[2]!, a[5]!, a[8]!];
/** a's determinant. */
export const det3 = (a: M3) => a[0]! * (a[4]! * a[8]! - a[5]! * a[7]!) - a[3]! * (a[1]! * a[8]! - a[2]! * a[7]!)
  + a[6]! * (a[1]! * a[5]! - a[2]! * a[4]!);
/** a's inverse; undefined where it's singular or not finite. */
export function inverse3(a: M3): M3 | undefined {
  const d = det3(a);
  if (!(Math.abs(d) > 0) || !Number.isFinite(d)) return undefined;
  const [a0, a1, a2, a3, a4, a5, a6, a7, a8] = a as [number, number, number, number, number, number, number, number,
    number];
  return [(a4 * a8 - a5 * a7) / d, (a2 * a7 - a1 * a8) / d, (a1 * a5 - a2 * a4) / d,
    (a5 * a6 - a3 * a8) / d, (a0 * a8 - a2 * a6) / d, (a2 * a3 - a0 * a5) / d,
    (a3 * a7 - a4 * a6) / d, (a1 * a6 - a0 * a7) / d, (a0 * a4 - a1 * a3) / d];
}

/** Whether a stretch is a similarity (a mirror, an even scale): what a B-rep can hold. */
export function similarityScale(k: M3): number | undefined {
  const c = [0, 1, 2].map((j) => k.slice(3 * j, 3 * j + 3));
  const s2 = c[0]![0]! ** 2 + c[0]![1]! ** 2 + c[0]![2]! ** 2;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const dot = c[i]![0]! * c[j]![0]! + c[i]![1]! * c[j]![1]! + c[i]![2]! * c[j]![2]!;
      if (Math.abs(dot - (i === j ? s2 : 0)) > 1e-9 * s2) return undefined;
    }
  }
  return Math.sqrt(s2);
}

/** A 4 x 4 matrix of a linear part `l` and a translation `t`. */
export const mat4 = (l: M3, t: ArrayLike<number>): Mat4 => Float64Array.of(l[0]!, l[1]!, l[2]!, 0, l[3]!, l[4]!,
  l[5]!, 0, l[6]!, l[7]!, l[8]!, 0, t[0]!, t[1]!, t[2]!, 1);

/**
 * Whether `m` is an invertible linear map as a 4 x 4 matrix: 16 finite numbers, no translation, the last row (0, 0, 0,
 * 1), the 3 x 3 part's determinant not 0.
 */
export function isLinearStretch(m: Mat4): boolean {
  if (m.length !== 16 || !Array.from(m).every(Number.isFinite)) return false;
  if (m[3] !== 0 || m[7] !== 0 || m[11] !== 0 || m[12] !== 0 || m[13] !== 0 || m[14] !== 0 || m[15] !== 1) return false;
  return det3(lin(m)) !== 0;
}

/** A mesh with a linear map applied (about the part's origin, which the caller maps): exact; plain arrays (fatMesh). */
export function stretchMesh(thin: Mesh, k: M3): Mesh {
  const mesh = fatMesh(thin);
  const map = (a: Float32Array) => {
    const out = new Float32Array(a.length);
    for (let i = 0; i < a.length; i += 3) out.set(apply3(k, a.subarray(i, i + 3)), i);
    return out;
  };
  const out: Mesh = { ...mesh, origin: apply3(k, mesh.origin), positions: map(mesh.positions!) };
  delete out.box;
  if (mesh.normals) {
    // (Normals by the inverse transpose, made unit again.)
    const nt = transpose(inverse3(k)!), n = new Float32Array(mesh.normals.length);
    for (let i = 0; i < n.length; i += 3) {
      const v = apply3(nt, mesh.normals.subarray(i, i + 3)), len = Math.hypot(...v) || 1;
      n[i] = v[0] / len; n[i + 1] = v[1] / len; n[i + 2] = v[2] / len;
    }
    out.normals = n;
  }
  if (det3(k) < 0) {
    // A mirror turns every triangle over: their order reversed to face out again.
    const ix = (mesh.indices as Uint32Array).slice();
    for (let t = 0; t + 2 < ix.length; t += 3) { const b = ix[t + 1]!; ix[t + 1] = ix[t + 2]!; ix[t + 2] = b; }
    out.indices = ix;
  }
  if (mesh.edgePositions) out.edgePositions = map(mesh.edgePositions);
  if (mesh.curvePositions) out.curvePositions = map(mesh.curvePositions);
  if (mesh.points) out.points = map(mesh.points);
  if (mesh.faceOutlinePositions) out.faceOutlinePositions = map(mesh.faceOutlinePositions);
  const box = meshBox(out);
  if (box) out.box = box;
  return out;
}

/**
 * A copy of `part` stretched by `stretch` (a linear map, column-major, no translation: a mirror, a scale, a shear)
 * about its coordinates' origin: its meshes mapped exactly, its B-rep kept only under a similarity (a mirror, an even
 * scale; else dropped, import.brepNotStretched said) and then without its analysis (another model's), its measures
 * scaled under a similarity and dropped otherwise, or kept as they are with `keepMeasures`. `stretched` records the
 * stretch, and `of` where given (the index of the part it's a copy of). The copy keeps the part's id: a caller
 * adding it to a scene gives it its own. What it said comes back, not pushed anywhere.
 *
 * @throws RangeError where `stretch` isn't an invertible linear map (isLinearStretch).
 */
export function stretchPart(part: Part, stretch: Mat4, opts: { of?: number; keepMeasures?: boolean } = {}):
  { part: Part; diagnostics: Diagnostic[] } {
  if (!isLinearStretch(stretch)) {
    throw new RangeError('stretchPart: not an invertible linear map (16 finite numbers, no translation)');
  }
  const k = lin(stretch), of = opts.of, keepMeasures = opts.keepMeasures ?? false;
  const notes: Diagnostic[] = [];
  const origin = apply3(k, part.origin);
  const out: Part = { ...part, origin, ...partMeshesMapped(part, (m) => stretchMesh(m, k)),
    properties: { ...part.properties },
    stretched: { stretch: mat4(k, [0, 0, 0]), ...(of !== undefined ? { of } : {}) } };
  delete out.brep;
  if (!keepMeasures) delete out.measures;
  const s = similarityScale(k);
  if (part.brep) {
    if (s === undefined) {
      notes.push(coded('error', 'import.brepNotStretched', {}));
    } else {
      const { data, diagnostics } = transformBrep(part.brep.model, [...k, 0, 0, 0]);
      for (const d of diagnostics) {
        notes.push(coded(d.severity, 'import.brepStretched', { text: d.message, code: d.code,
          ...(d.data !== undefined ? { data: d.data } : {}) }));
      }
      let vertexBox: Box | undefined;
      if (rowCount(data, 'vertex')) {
        const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < data.vertex.point.length; i += 3) {
          for (let c = 0; c < 3; c++) {
            min[c] = Math.min(min[c]!, data.vertex.point[i + c]!);
            max[c] = Math.max(max[c]!, data.vertex.point[i + c]!);
          }
        }
        vertexBox = { min, max };
      }
      out.brep = { ...part.brep, model: data, ...(vertexBox ? { vertexBox } : {}) };
      if (!vertexBox) delete out.brep.vertexBox;
      // An analysis is tied to its model's bytes; this copy is another model (healing analyses it again), not a healed
      // one, so without a healing time either.
      delete out.brep.analysis;
      delete out.brep.healMs;
    }
  }
  if (part.measures && s !== undefined && !keepMeasures) {
    out.measures = { ...part.measures, faces: new Map([...part.measures.faces].map(([f, x]) =>
      [f, { ...x, area: x.area * s * s, perimeter: x.perimeter * s,
        ...(x.oracle ? { oracle: { area: x.oracle.area * s * s, error: x.oracle.error * s * s } } : {}) }])) };
  }
  return { part: out, diagnostics: notes };
}
