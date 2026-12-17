// The per-face fallback's composite: one backend's result for a part with some faces' triangles taken from
// another's result for it. The two meshes meet along those faces' edges with each backend's own points, so the
// composite is to be joined (joinResult) before it's used.

import type { BrepData } from '@ncotb/cad-brep';
import { hasCode } from './codes.ts';
import { failedError, isFailedError } from './fill.ts';
import { edgeUsers, openEdges, openEdgesCount, openEdgesError } from './open-edges.ts';
import { composeRecords } from './records.ts';
import { splitAfterRenumber, splitByPosition, splitConcat, withSplit } from './split.ts';
import type { Diagnostic } from './scene.ts';
import type { TessellationResult } from './tessellator.ts';

/**
 * `a` with the faces `faces` (by id) meshed as in `b`: their triangles, measures, defects, own reports, triage records
 * (where both have them, else none) and edges' polylines `b`'s (an edge only these faces use `b`'s, else `a`'s where
 * it has one), the rest `a`'s; both results for the same request (one origin). Only the vertices its triangles use,
 * `a`'s then `b`'s, each in its order. Normals where both have them. Its diagnostics: `a`'s but its errors for faces
 * that failed and open edges, which are made again for the composite (open edges by openEdges, not yet joined); and
 * where faces are taken, `b`'s smlib.memoryCoarsened (b's whole part meshed coarser than asked, so those faces too).
 */
export function composeResults(d: BrepData, a: TessellationResult, b: TessellationResult,
  faces: ReadonlySet<number>): TessellationResult {
  const na = a.positions.length / 3, nb = b.positions.length / 3;
  const keptA = a.faces.filter((f) => f.entityId === null || !faces.has(f.entityId));
  const keptB = b.faces.filter((f) => f.entityId !== null && faces.has(f.entityId));
  let n = 0;
  for (const f of keptA) n += f.count;
  for (const f of keptB) n += f.count;
  // The kept faces' triangles, b's vertices numbered after a's.
  const indices = new Uint32Array(n), outFaces: TessellationResult['faces'] = [];
  let at = 0;
  for (const f of keptA) {
    outFaces.push({ ...f, start: at });
    indices.set(a.indices.subarray(f.start, f.start + f.count), at), at += f.count;
  }
  for (const f of keptB) {
    outFaces.push({ ...f, start: at });
    for (let k = f.start; k < f.start + f.count; k++) indices[at++] = b.indices[k]! + na;
  }
  // Only the vertices a kept triangle uses, in their order (a's, then b's): the faces replaced in a and those not
  // taken from b leave theirs, which would otherwise ride along through the tidy and into the part's mesh.
  const renum = new Int32Array(na + nb).fill(-1);
  for (let k = 0; k < n; k++) renum[indices[k]!] = 0;
  let used = 0;
  for (let v = 0; v < na + nb; v++) if (renum[v] === 0) renum[v] = used++;
  for (let k = 0; k < n; k++) indices[k] = renum[indices[k]!]!;
  const positions = new Float32Array(3 * used);
  const normals = a.normals && b.normals ? new Float32Array(3 * used) : undefined;
  for (let v = 0; v < na + nb; v++) {
    const w = renum[v]!;
    if (w < 0) continue;
    const [src, i] = v < na ? [a, v] : [b, v - na];
    positions.set(src.positions.subarray(3 * i, 3 * i + 3), 3 * w);
    if (normals) normals.set(src.normals!.subarray(3 * i, 3 * i + 3), 3 * w);
  }
  // Edges: by who uses them.
  const users = edgeUsers(d);
  const fromB = (id: number | null) => {
    if (id === null) return false;
    const us = users.get(id);
    if (us && us.length && us.every((f) => faces.has(f))) return true;
    return !(a.edges ?? []).some((e) => e.entityId === id) && !!us?.some((f) => faces.has(f));
  };
  const ep: number[] = [];
  const edges: NonNullable<TessellationResult['edges']> = [];
  const take = (r: TessellationResult, keep: (id: number | null) => boolean) => {
    for (const e of r.edges ?? []) {
      if (!keep(e.entityId)) continue;
      edges.push({ ...e, start: ep.length / 3 });
      for (let k = 3 * e.start; k < 3 * (e.start + e.count); k++) ep.push(r.edgePositions![k]!);
    }
  };
  take(a, (id) => !fromB(id));
  take(b, fromB);
  const measures = [...(a.measures ?? []).filter((m) => !faces.has(m.entityId)),
    ...(b.measures ?? []).filter((m) => faces.has(m.entityId))];
  // Classes: each side's kept where both are by topology (the points the two share are the join's and zip's to
  // pair), else made again by position over the whole (splitByPosition: a point's fans apart).
  const classes = a.splitOfBy === 'topology' && b.splitOfBy === 'topology'
    ? splitAfterRenumber(splitConcat([{ ...a, vertices: na }, { ...b, vertices: nb }], positions, indices), renum,
      used)
    : splitByPosition(positions, indices);
  const { normals: _, ...rest } = withSplit(a, classes);
  const out: TessellationResult = { ...rest, positions, indices, faces: outFaces,
    ...(normals ? { normals } : {}),
    ...(a.edges || b.edges ? { edges, edgePositions: Float32Array.from(ep) } : {}),
    ...(a.measures || b.measures ? { measures } : {}), diagnostics: [] };
  if (a.outlines) out.outlines = a.outlines.filter((o) => o.entityId === null || !faces.has(o.entityId));
  // (The defects a backend kept faces with: a's on its faces, b's on the faces taken from it.)
  const defects = [...(a.defects ?? []).filter((x) => !faces.has(x.entityId)),
    ...(b.defects ?? []).filter((x) => faces.has(x.entityId))];
  if (defects.length) out.defects = defects;
  else delete out.defects;
  const reported = [...(a.reported ?? []).filter((x) => !faces.has(x.entityId)),
    ...(b.reported ?? []).filter((x) => faces.has(x.entityId))];
  if (reported.length) out.reported = reported;
  else delete out.reported;
  if (a.records && b.records) out.records = composeRecords(a.records, b.records, faces);
  else delete out.records;
  // The diagnostics: a's, but its failed faces and open edges told again; b's coarsening where its faces are taken.
  const kept: Diagnostic[] = a.diagnostics.filter((x) => !(x.severity === 'error'
    && (isFailedError(x) || openEdgesCount([x]))));
  if (keptB.length) for (const x of b.diagnostics) if (hasCode(x, 'smlib.memoryCoarsened')) kept.push(x);
  const meshed = new Set(outFaces.filter((f) => f.count > 0).map((f) => f.entityId));
  const failed = [...new Set(d.face.id)].filter((id) => id && !meshed.has(id)).sort((x, y) => x - y);
  if (failed.length) kept.push(failedError(failed));
  const open = openEdges(d, out).open;
  if (open.length) kept.push(openEdgesError(open));
  out.diagnostics = kept;
  return out;
}
