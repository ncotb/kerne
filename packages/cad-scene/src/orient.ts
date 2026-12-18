// Solids' shells oriented by their meshes: a source can give a solid's shell facing the wrong way (a void's closed
// shell already facing into the void and then used reversed, a closed sheet facing in made a solid), and the model
// takes it as given, so a backend that follows the model's normals meshes it inside out (OCCT's healing turns such
// shells, SMLib doesn't). A solid's outer shell encloses positive volume and its voids negative (normals out of the
// material); the sign of a closed mesh's volume is sure where the exact one isn't to be had (B-splines, the healing a
// measure would need), so the meshes are turned, not the model: the B-rep and its exports keep the source's
// orientation. (mesh.ts's orientShells turns closed pieces by the mesh alone: it can't tell a void facing into the
// material, which encloses positive volume inside another piece.)

import { analysisRowCount, BODY_KIND, type BrepAnalysis, type BrepData, openAnalysis } from '@ncotb/cad-brep';
import { coded, messageOf } from './codes.ts';
import { weld } from './mesh.ts';
import { requiredMeshJudge } from './mesh-judge.ts';
import { CHECK, recordOriented } from './records.ts';
import { splitAfterCopies, withSplit } from './split.ts';
import type { Diagnostic } from './scene.ts';
import type { FaceRecords, TessellationResult } from './tessellator.ts';

/** A shell whose mesh was turned over: its row, its id (null without one), the signed volume found. */
export interface Turned { shell: number; id: number | null; volume: number }

/**
 * The shells of `d`'s solids whose meshes in `r` enclose volume of the wrong sign: the first member of each solid
 * positive, the rest (voids) negative. Judged only where the shell's mesh is closed and consistently wound (every mesh
 * edge, vertices one where their positions are the same numbers, used as often each way: then the volume doesn't
 * depend on the origin), its faces all have triangles, none is used by another shell, and the volume is larger than
 * the shell's mesh area times `deflection` (a mesh within the deflection of its surface can move the volume by about
 * that much, so a smaller one's sign isn't sure); a void only where its mesh's box is inside the first shell's (a
 * source can put shells side by side in one solid: those aren't voids, and their sign says nothing).
 */
export function wrongShells(d: BrepData, r: Pick<TessellationResult, 'positions' | 'indices' | 'faces'>,
  deflection: number): Turned[] {
  const tris = new Map<number, { start: number; count: number }[]>();
  for (const f of r.faces) {
    if (f.entityId === null || f.count === 0) continue;
    const t = tris.get(f.entityId);
    if (t) t.push(f);
    else tris.set(f.entityId, [f]);
  }
  // Faces by shell, and how many shells use each face.
  const shellFaces = (s: number) => {
    const out: number[] = [];
    for (let j = d.shell.first[s]!, end = j + d.shell.count[s]!; j < end; j++) out.push(d.faceUse.face[j]!);
    return out;
  };
  const shellsOf = new Map<number, number>();
  for (let s = 0; s < d.shell.kind.length; s++) for (const row of new Set(shellFaces(s))) {
    const id = d.face.id[row]!;
    if (id) shellsOf.set(id, (shellsOf.get(id) ?? 0) + 1);
  }
  const { remap, positions: one } = weld(r.positions);
  const vertices = one.length / 3;
  // The box of the triangles of a shell's faces (those with triangles).
  const boxOf = (s: number) => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const row of shellFaces(s)) for (const f of tris.get(d.face.id[row]!) ?? [])
      for (let k = f.start; k < f.start + f.count; k++) for (let c = 0; c < 3; c++) {
        const x = r.positions[3 * r.indices[k]! + c]!;
        if (x < lo[c]!) lo[c] = x;
        if (x > hi[c]!) hi[c] = x;
      }
    return { lo, hi };
  };
  const out: Turned[] = [];
  for (let b = 0; b < d.body.kind.length; b++) {
    if (d.body.kind[b] !== BODY_KIND.solid) continue;
    const first = boxOf(d.member.ref[d.body.first[b]!]!);
    for (let j = d.body.first[b]!, end = j + d.body.count[b]!; j < end; j++) {
      const s = d.member.ref[j]!, outer = j === d.body.first[b];
      const ids = [...new Set(shellFaces(s).map((row) => d.face.id[row]!))];
      if (!ids.length || ids.some((id) => !id || shellsOf.get(id) !== 1 || !tris.has(id))) continue;
      if (!outer) {
        const { lo, hi } = boxOf(s);
        if ([0, 1, 2].some((c) => lo[c]! < first.lo[c]! || hi[c]! > first.hi[c]!)) continue;
      }
      let volume = 0, area = 0, count = 0;
      for (const id of ids) for (const f of tris.get(id)!) count += f.count;
      const welded = new Uint32Array(count);
      count = 0;
      // (About the first point, for precision.)
      const o = 3 * r.indices[tris.get(ids[0]!)![0]!.start]!;
      const p = (v: number, c: number) => r.positions[3 * v + c]! - r.positions[o + c]!;
      for (const id of ids) for (const f of tris.get(id)!) for (let k = f.start; k < f.start + f.count; k += 3) {
        const [i0, i1, i2] = [r.indices[k]!, r.indices[k + 1]!, r.indices[k + 2]!];
        welded[count++] = remap[i0]!, welded[count++] = remap[i1]!, welded[count++] = remap[i2]!;
        const ax = p(i0, 0), ay = p(i0, 1), az = p(i0, 2), bx = p(i1, 0), by = p(i1, 1), bz = p(i1, 2);
        const cx = p(i2, 0), cy = p(i2, 1), cz = p(i2, 2);
        volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
        const ux = bx - ax, uy = by - ay, uz = bz - az, wx = cx - ax, wy = cy - ay, wz = cz - az;
        area += Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 2;
      }
      if (!woundClosed(welded, vertices)) continue;
      if (Math.abs(volume) <= area * deflection) continue;
      if ((volume > 0) !== outer) out.push({ shell: s, id: d.shell.id[s] || null, volume });
    }
  }
  return out;
}

/**
 * Whether each edge of `triangles` (vertex triples of `vertices` vertices; an edge from a vertex to itself ignored) is
 * used as often one way as the other: a mesh closed and consistently wound.
 */
export function woundClosed(triangles: Uint32Array, vertices: number): boolean {
  // Each use as (lower x vertices + higher) x 2 + direction, sorted so an edge's uses are adjacent: exact in a double
  // below 2^53, so for fewer than 6.7e7 vertices (a Map holds at most 2^24 entries, a shell of a few million
  // triangles).
  const keys = new Float64Array(triangles.length);
  let n = 0;
  for (let t = 0; t + 2 < triangles.length; t += 3) for (let j = 0; j < 3; j++) {
    const a = triangles[t + j]!, c = triangles[t + (j + 1) % 3]!;
    if (a !== c) keys[n++] = a < c ? (a * vertices + c) * 2 : (c * vertices + a) * 2 + 1;
  }
  const used = keys.subarray(0, n).sort();
  for (let i = 0; i < n;) {
    const edge = Math.floor(used[i]! / 2);
    let balance = 0;
    for (; i < n && Math.floor(used[i]! / 2) === edge; i++) balance += used[i]! % 2 ? -1 : 1;
    if (balance) return false;
  }
  return true;
}

/** The warning for shells turned over (`turned` not empty). */
export const turnedMessage = (turned: readonly Turned[]): string =>
  messageOf('mesh.turned', { shells: turned.map((t) => t.id) });

/**
 * Whether healing oriented the model's shells (its analysis's shell rows say how each faced: cad-heal's orientShells),
 * so a mesh facing otherwise is the backend's doing.
 */
export function shellsOriented(analysis: BrepAnalysis | Uint8Array | undefined): boolean {
  if (!analysis) return false;
  const a = analysis instanceof Uint8Array ? openAnalysis(analysis) : analysis;
  for (let s = 0; s < analysisRowCount(a, 'shell'); s++) if (a.shell.facingFrom[s]) return true;
  return false;
}

/** The warning for shells a backend meshed facing into the material where healing oriented the model's. */
export const againstHealedMessage = (turned: readonly Turned[], backend: string): string =>
  messageOf('mesh.turned', { shells: turned.map((t) => t.id), healed: backend });

/**
 * `r` with the meshes of the shells wrongShells finds turned over (triangles wound the other way, normals negated;
 * a vertex they share with faces not turned copied), and a warning naming them; `r` itself where there are none.
 * `healed`, where healing oriented the model's shells (shellsOriented): the backend's name, for a warning that its
 * mesh went against the healed model. Its triage records, where it has them, say which faces were turned (j:
 * recordOriented), and their crit-angle is the turned mesh's (judgeTurned).
 */
export function orientResult(d: BrepData, r: TessellationResult, deflection: number, healed?: { backend: string }):
  TessellationResult {
  const turned = wrongShells(d, r, deflection);
  const ids = new Set<number>();
  for (const { shell: s } of turned) for (let j = d.shell.first[s]!, end = j + d.shell.count[s]!; j < end; j++)
    ids.add(d.face.id[d.faceUse.face[j]!]!);
  const records = r.records ? { records: recordOriented(r.records, ids) } : {};
  if (!turned.length) return r.records ? { ...r, ...records } : r;
  const flip = (f: TessellationResult['faces'][number]) => f.entityId !== null && ids.has(f.entityId);
  // Vertices used by faces turned and by others: copied for the turned ones.
  const n = r.positions.length / 3, by = new Uint8Array(n);
  for (const f of r.faces) for (let k = f.start; k < f.start + f.count; k++) by[r.indices[k]!]! |= flip(f) ? 1 : 2;
  // (Each vertex's copy, 0 for none: copies come after the n vertices.)
  const copy = new Uint32Array(n);
  let m = n;
  for (let v = 0; v < n; v++) if (by[v] === 3) copy[v] = m++;
  // (Each copy's vertex, in the copies' order.)
  const copied = new Uint32Array(m - n);
  for (let v = 0; v < n; v++) if (copy[v]) copied[copy[v]! - n] = v;
  const positions = new Float32Array(3 * m);
  positions.set(r.positions);
  const normals = r.normals ? new Float32Array(positions.length) : undefined;
  if (normals) normals.set(r.normals!);
  for (let v = 0; v < n; v++) if (copy[v]) for (let c = 0, w = copy[v]!; c < 3; c++) {
    positions[3 * w + c] = r.positions[3 * v + c]!;
    if (normals) normals[3 * w + c] = r.normals![3 * v + c]!;
  }
  if (normals) for (let v = 0; v < m; v++) {
    if (v < n ? by[v] !== 1 : false) continue;
    for (let c = 0; c < 3; c++) normals[3 * v + c] = -normals[3 * v + c]!;
  }
  const indices = Uint32Array.from(r.indices);
  for (const f of r.faces) {
    if (!flip(f)) continue;
    for (let k = f.start; k < f.start + f.count; k += 3) {
      const i1 = indices[k + 1]!;
      indices[k + 1] = indices[k + 2]!;
      indices[k + 2] = i1;
      for (let j = 0; j < 3; j++) indices[k + j] = copy[indices[k + j]!] || indices[k + j]!;
    }
  }
  const note = coded('warning', 'mesh.turned', { shells: turned.map((t) => t.id),
    ...(healed ? { healed: healed.backend } : {}) });
  // (Each copy a split of its vertex's class.)
  const out = withSplit({ ...r, positions, indices, ...(normals ? { normals } : {}), diagnostics: [...r.diagnostics,
    note], ...records }, splitAfterCopies(r, n, copied));
  return records.records ? { ...out, records: judgeTurned(d, out, records.records, ids, deflection, !!healed) } : out;
}

/**
 * The records with the turned faces' (`ids`) crit-angle measured on the turned mesh `r`, which the shipped mesh's
 * value doesn't give (the worst of pi less each angle isn't pi less the worst): where healing oriented the model's
 * shells (`healed`), its faces' senses are right, so the turned faces are judged against them by the thread's mesh
 * judge (unmeasured with NO_MESH_JUDGE, unmeasurable where it gives none; none set throws MeshJudgeError); elsewhere
 * the source's senses may be what was wrong, and a judge set or not, their crit-angle is unmeasured (a check not run).
 * crit-distance doesn't depend on the winding: kept.
 */
function judgeTurned(d: BrepData, r: TessellationResult, rec: FaceRecords, ids: ReadonlySet<number>,
  deflection: number, healed: boolean): FaceRecords {
  const check = rec.surfaceAngleCheck.slice(), angle = rec.maxSurfaceAngleDeviationDegrees.slice();
  const thinCheck = rec.thinAngleCheck.slice(), thin = rec.maxThinAngleDeviationDegrees.slice();
  const excluded = rec.angleExcludedTriangles.slice();
  const rowOf = new Map<number, number>();
  rec.entityId.forEach((id, k) => {
    // (A face without triangles stays not applicable. The judge doesn't class triangles: its angle covers them all.)
    if (ids.has(id) && check[k] !== CHECK.notApplicable) {
      rowOf.set(id, k), check[k] = CHECK.unmeasured, angle[k] = NaN;
      thinCheck[k] = CHECK.unmeasured, thin[k] = NaN, excluded[k] = 0;
    }
  });
  const faces = r.faces.filter((f) => f.entityId !== null && f.count > 0 && ids.has(f.entityId));
  const judge = healed && faces.length ? requiredMeshJudge() : undefined;
  if (judge) {
    const j = judge.judge(d, { origin: r.origin, positions: r.positions, indices: r.indices, faces }, deflection);
    for (let i = 0; i < faces.length; i++) {
      const k = rowOf.get(faces[i]!.entityId!), a = j.normalAngle[i]! * 180 / Math.PI;
      if (k === undefined) continue;
      if (Number.isNaN(a)) {
        if (check[k] !== CHECK.sampled) check[k] = CHECK.unmeasurable;
        continue;
      }
      angle[k] = check[k] === CHECK.sampled ? Math.max(angle[k]!, a) : a;
      check[k] = CHECK.sampled;
    }
  }
  return { ...rec, surfaceAngleCheck: check, maxSurfaceAngleDeviationDegrees: angle, thinAngleCheck: thinCheck,
    maxThinAngleDeviationDegrees: thin, angleExcludedTriangles: excluded };
}
