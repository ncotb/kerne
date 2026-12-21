// Whether a part's mesh is a closed, oriented 2-manifold over each of its model's closed shells, from the mesh and
// the part's B-rep model alone: what mesh booleans (Manifold) and slicers need. Every backend's result, whatever it
// says: a face meshed as its complement (with its area right), or wound against its neighbours, leaves every other
// check quiet. Topology only: no self-intersection test.

import type { BrepData } from '@ncotb/cad-brep';
import { weld } from './mesh.ts';
import { KeyIndex, pointKey } from './coincident.ts';
import type { SplitOfBy } from './split.ts';
import { coded, type DiagnosticData, hasCode, messageOf } from './codes.ts';
import type { Diagnostic } from './scene.ts';

/** cad-brep's SHELL_KIND.closed. */
const CLOSED = 1;
/** cad-brep's LOOP_KIND.edge. */
const EDGE_LOOP = 1;

/** A mesh's faces as a result (`entityId`) or a scene mesh (`source`) names them. */
type FaceRange = { entityId?: number | null; source?: number | null; start: number; count: number };
/** A mesh's edge polylines (Mesh.edges and edgePositions), where it has them. */
type EdgeRange = { entityId?: number | null; source?: number | null; start: number; count: number };

/** What keeps a part's mesh from being a closed, oriented manifold over its model's closed shells. */
export interface ShellDefects {
  /** Closed shells judged: those whose faces all have triangles (a face without is open by design). */
  shells: number;
  /** Mesh edges used once, used twice the same way, used more than twice. */
  open: number;
  /** Mesh edges used twice the same way. */
  misoriented: number;
  /** Mesh edges used more than twice. */
  nonManifold: number;
  /** Vertices whose triangles in their shell aren't one fan closed around them (a vertex on such an edge too). */
  vertices: number;
  /** The faces (ids) whose triangles have those edges or vertices, by how many, most first (then by id). */
  faces: [number, number][];
  /** The same by kind: edges used once, the other edges, vertices (for `reported`). */
  facesBy: { open: [number, number][]; edges: [number, number][]; vertices: [number, number][] };
  /**
   * Each mesh edge used twice the same way or more than twice, in the order found: its kind, its ends (welded
   * positions, as `mesh.positions` holds them), the faces using it with how often (most first), and the model's edges
   * it may lie on (ids: those every face using it bounds, narrowed by the mesh's edge polylines where it has them;
   * none for an edge inside one face).
   */
  edges: DefectEdge[];
  /** Each mesh edge used once (open), as 6 numbers: its two ends' welded positions, as `mesh.positions` holds them. */
  openEnds: number[];
  /**
   * Of the open edges, those another open edge meets at the same positions the other way round: closed by position,
   * apart by the mesh's vertex classes (0 where they aren't by topology, so it was welded).
   */
  apart: number;
}

/** A mesh edge at a defect (ShellDefects.edges). */
export interface DefectEdge {
  kind: 'misoriented' | 'nonManifold';
  ends: [number, number, number, number, number, number];
  uses: [number, number][];
  on: number[];
}

/** Face counts (id to count) as `faces` lists them: most first, then by id. */
const ranked = (m: Map<number, number>): [number, number][] => [...m].sort((x, y) => y[1] - x[1] || x[0] - y[0]);
/** Face counts summed over lists of them, ranked. */
function sum(...lists: [number, number][][]): [number, number][] {
  const m = new Map<number, number>();
  for (const l of lists) for (const [f, n] of l) m.set(f, (m.get(f) ?? 0) + n);
  return ranked(m);
}

/**
 * Each judged closed shell's mesh (`positions` and `indices` as shipped, `faces` naming each range's face), its
 * vertices one per class where its classes are the model's topology (`splitOfBy` `topology`: `splitOf`, absent for
 * every vertex its own), else welded at its exact positions: every edge used exactly twice, once each way, and every
 * vertex's triangles one fan closed around it. So a mesh whose classes are the model's topology is closed only where
 * its faces share points by the model, not where they only coincide (those edges open, and counted in `apart` too);
 * shells touching at a point stay apart there. Triangles with two corners at one position aren't judged (dropDegenerate
 * drops them), so the verdict is the same before that pass and after. A face the model uses more than once is meshed
 * once a use, so its triangles' exact repeats count once. A shell is judged only if every face it uses has triangles;
 * faces without an id, and shells of no such faces, are left out.
 */
export function shellDefects(d: BrepData, mesh: { positions: Float32Array; indices: Uint32Array;
  faces: readonly FaceRange[]; edges?: readonly EdgeRange[]; edgePositions?: Float32Array; splitOf?: Uint32Array;
  splitOfBy?: SplitOfBy }): ShellDefects {
  const out: ShellDefects = { shells: 0, open: 0, misoriented: 0, nonManifold: 0, vertices: 0, faces: [],
    facesBy: { open: [], edges: [], vertices: [] }, edges: [], openEnds: [], apart: 0 };
  const uses = new Map<number, number>();
  for (let k = 0; k < d.faceUse.face.length; k++) {
    const id = d.face.id[d.faceUse.face[k]!]!;
    if (id) uses.set(id, (uses.get(id) ?? 0) + 1);
  }
  const ranges = new Map<number, FaceRange[]>();
  for (const f of mesh.faces) {
    const id = f.entityId ?? f.source ?? null;
    if (id === null || !f.count) continue;
    const rs = ranges.get(id);
    if (rs) rs.push(f);
    else ranges.set(id, [f]);
  }
  const shells: number[][] = [];
  for (let s = 0; s < d.shell.kind.length; s++) {
    if (d.shell.kind[s] !== CLOSED) continue;
    const ids: number[] = [];
    let complete = true;
    for (let i = 0; i < d.shell.count[s]! && complete; i++) {
      const id = d.face.id[d.faceUse.face[d.shell.first[s]! + i]!]!;
      if (!id) continue;
      if (!ranges.has(id)) complete = false;
      else if (!ids.includes(id)) ids.push(id);
    }
    if (complete && ids.length) shells.push(ids);
  }
  if (!shells.length) return out;
  // (Classes by position are a weld's, which the weld itself gives as well: only the model's are another answer.)
  const classed = mesh.splitOfBy === 'topology';
  const { remap, positions } = classed ? { remap: mesh.splitOf ?? identityOf(mesh.positions.length / 3),
    positions: mesh.positions } : weld(mesh.positions);
  const nv = positions.length / 3;
  // (Two corners at one position, whatever their classes: the same triangles left out as welded.)
  const p = mesh.positions;
  const same = (u: number, v: number) => p[3 * u] === p[3 * v] && p[3 * u + 1] === p[3 * v + 1]
    && p[3 * u + 2] === p[3 * v + 2];
  // Open edges by class, each as its ends (classes) in its direction, for `apart`.
  const openDirected: number[] = [];
  const blamed = { open: new Map<number, number>(), edges: new Map<number, number>(),
    vertices: new Map<number, number>() };
  const blame = (kind: keyof typeof blamed, face: number) => blamed[kind].set(face, (blamed[kind].get(face) ?? 0) + 1);
  for (const ids of shells) {
    out.shells++;
    // The shell's triangles (welded corners, degenerate ones left out) and each one's face.
    const tri: number[] = [], faceOf: number[] = [];
    for (const id of ids) {
      const own: number[] = [];
      for (const f of ranges.get(id)!)
        for (let t = f.start; t + 2 < f.start + f.count; t += 3) {
          const i = mesh.indices[t]!, j = mesh.indices[t + 1]!, k = mesh.indices[t + 2]!;
          if (same(i, j) || same(j, k) || same(i, k)) continue;
          const a = remap[i]!, b = remap[j]!, c = remap[k]!;
          own.push(a, b, c);
        }
      const repeat = (uses.get(id) ?? 1) > 1 ? repeats(own) : undefined;
      for (let k = 0; k < own.length; k += 3) {
        if (repeat?.[k / 3]) continue;
        tri.push(own[k]!, own[k + 1]!, own[k + 2]!);
        faceOf.push(id);
      }
    }
    const n = tri.length;
    // Edges: each use as (lower x nv + higher) x 2 + direction, sorted so an edge's uses are adjacent (exact in a
    // double for fewer than 6.7e7 vertices), with the use's triangle beside it.
    const keys = new Float64Array(n), order = new Uint32Array(n);
    for (let k = 0; k < n; k++) {
      const a = tri[k]!, b = tri[k - (k % 3) + ((k % 3) + 1) % 3]!;
      keys[k] = a < b ? (a * nv + b) * 2 : (b * nv + a) * 2 + 1;
      order[k] = k;
    }
    order.sort((x, y) => keys[x]! - keys[y]!);
    for (let i = 0; i < n;) {
      const edge = Math.floor(keys[order[i]!]! / 2);
      let forward = 0, back = 0, j = i;
      for (; j < n && Math.floor(keys[order[j]!]! / 2) === edge; j++) if (keys[order[j]!]! % 2) back++; else forward++;
      const bad = forward + back === 1 ? 'open' : forward + back > 2 ? 'nonManifold' : forward !== 1 ? 'misoriented'
        : '';
      if (bad) {
        out[bad]++;
        for (let k = i; k < j; k++) blame(bad === 'open' ? 'open' : 'edges', faceOf[Math.floor(order[k]! / 3)]!);
        const a0 = Math.floor(edge / nv), b0 = edge % nv;
        if (bad === 'open') {
          if (classed) openDirected.push(back ? b0 : a0, back ? a0 : b0);
          out.openEnds.push(positions[3 * a0]!, positions[3 * a0 + 1]!, positions[3 * a0 + 2]!, positions[3 * b0]!,
            positions[3 * b0 + 1]!, positions[3 * b0 + 2]!);
        } else {
          const by = new Map<number, number>();
          for (let k = i; k < j; k++) {
            const f = faceOf[Math.floor(order[k]! / 3)]!;
            by.set(f, (by.get(f) ?? 0) + 1);
          }
          const a = Math.floor(edge / nv), b = edge % nv;
          out.edges.push({ kind: bad, ends: [positions[3 * a]!, positions[3 * a + 1]!, positions[3 * a + 2]!,
            positions[3 * b]!, positions[3 * b + 1]!, positions[3 * b + 2]!], uses: ranked(by), on: [] });
        }
      }
      i = j;
    }
    // Vertices: each one's triangles' far edges (from the corner after it to the one before) chained must close one
    // cycle through them all (two triangles leaving from one corner leave the chain short of them, so it can't).
    const corner = new Uint32Array(n);
    for (let k = 0; k < n; k++) corner[k] = k;
    corner.sort((x, y) => tri[x]! - tri[y]! || x - y);
    for (let i = 0; i < n;) {
      const v = tri[corner[i]!]!;
      let j = i;
      while (j < n && tri[corner[j]!] === v) j++;
      const next = new Map<number, number>();
      for (let k = i; k < j; k++) {
        const c = corner[k]!, t = c - (c % 3);
        next.set(tri[t + ((c % 3) + 1) % 3]!, tri[t + ((c % 3) + 2) % 3]!);
      }
      const first = tri[corner[i]! - (corner[i]! % 3) + ((corner[i]! % 3) + 1) % 3]!;
      let w = first, steps = 0;
      do { w = next.get(w)!; steps++; } while (w !== undefined && w !== first && steps <= j - i);
      if (w !== first || steps !== j - i) {
        out.vertices++;
        for (let k = i; k < j; k++) blame('vertices', faceOf[Math.floor(corner[k]! / 3)]!);
      }
      i = j;
    }
  }
  out.apart = apartByPosition(positions, openDirected);
  out.facesBy = { open: ranked(blamed.open), edges: ranked(blamed.edges), vertices: ranked(blamed.vertices) };
  const byFace = out.edges.length ? faceEdges(d) : undefined;
  for (const e of out.edges) e.on = modelEdgesOf(byFace!, mesh, e);
  out.faces = sum(out.facesBy.open, out.facesBy.edges, out.facesBy.vertices);
  return out;
}

/** Every vertex its own class (`splitOf` absent with `splitOfBy`). */
function identityOf(n: number): Uint32Array {
  const out = new Uint32Array(n);
  for (let k = 0; k < n; k++) out[k] = k;
  return out;
}

/**
 * Of open edges (pairs of vertices, each from its start to its end), those another meets the other way round at
 * the same positions: each one of exactly one edge each way between two positions. A sort of the edges by their
 * positions' numbers.
 */
function apartByPosition(positions: Float32Array, directed: readonly number[]): number {
  const n = directed.length / 2;
  const index = new KeyIndex(6), at = new Uint32Array(2 * n);
  for (let k = 0; k < 2 * n; k++) {
    const v = directed[k]!;
    at[k] = pointKey(index, [positions[3 * v]!, positions[3 * v + 1]!, positions[3 * v + 2]!]);
  }
  const m = index.size, keys = new Float64Array(n), order = new Uint32Array(n);
  for (let k = 0; k < n; k++) {
    const a = at[2 * k]!, b = at[2 * k + 1]!;
    keys[k] = a < b ? (a * m + b) * 2 : (b * m + a) * 2 + 1;
    order[k] = k;
  }
  order.sort((x, y) => keys[x]! - keys[y]!);
  let apart = 0;
  for (let i = 0; i < n;) {
    const edge = Math.floor(keys[order[i]!]! / 2);
    let forward = 0, back = 0, j = i;
    for (; j < n && Math.floor(keys[order[j]!]! / 2) === edge; j++) if (keys[order[j]!]! % 2) back++; else forward++;
    if (forward === 1 && back === 1) apart += 2;
    i = j;
  }
  return apart;
}

/**
 * Which of these triangles (vertex triples) repeat an earlier one, the same corners wound the same way (from any
 * corner): 1 for each but the first of its kind.
 */
export function repeats(triangles: readonly number[]): Uint8Array {
  const n = triangles.length / 3, order = new Uint32Array(n), out = new Uint8Array(n);
  // (Each from its least corner, so a repeat is the same three numbers.)
  const tri = new Float64Array(3 * n);
  for (let k = 0; k < n; k++) {
    const a = triangles[3 * k]!, b = triangles[3 * k + 1]!, c = triangles[3 * k + 2]!;
    if (a < b && a < c) tri[3 * k] = a, tri[3 * k + 1] = b, tri[3 * k + 2] = c;
    else if (b < c) tri[3 * k] = b, tri[3 * k + 1] = c, tri[3 * k + 2] = a;
    else tri[3 * k] = c, tri[3 * k + 1] = a, tri[3 * k + 2] = b;
    order[k] = k;
  }
  const cmp = (x: number, y: number) => tri[3 * x]! - tri[3 * y]! || tri[3 * x + 1]! - tri[3 * y + 1]!
    || tri[3 * x + 2]! - tri[3 * y + 2]!;
  order.sort((x, y) => cmp(x, y) || x - y);
  for (let k = 1; k < n; k++) if (!cmp(order[k - 1]!, order[k]!)) out[order[k]!] = 1;
  return out;
}

/** The model edges (ids) every face of a model bounds, by the face's id. */
function faceEdges(d: BrepData): Map<number, Set<number>> {
  const out = new Map<number, Set<number>>();
  for (let f = 0; f < d.face.id.length; f++) {
    const set = new Set<number>();
    for (let l = d.face.firstLoop[f]!; l < d.face.firstLoop[f]! + d.face.loopCount[f]!; l++) {
      if (d.loop.kind[l] !== EDGE_LOOP) continue;
      for (let c = d.loop.first[l]!; c < d.loop.first[l]! + d.loop.count[l]!; c++) {
        const id = d.edge.id[d.coedge.edge[c]!]!;
        if (id) set.add(id);
      }
    }
    const id = d.face.id[f]!;
    if (id) out.set(id, set);
  }
  return out;
}

/**
 * The model edges a defect edge may lie on (`byFace` faceEdges'): those every face using it bounds; where several,
 * those whose polyline in the mesh (Mesh.edges, where asked for) has a segment with both its ends; none if no face
 * pair shares one.
 */
function modelEdgesOf(byFace: Map<number, Set<number>>, mesh: { edges?: readonly EdgeRange[];
  edgePositions?: Float32Array }, e: DefectEdge): number[] {
  let common: number[] | undefined;
  for (const [f] of e.uses) {
    const s = byFace.get(f) ?? new Set<number>();
    common = common ? common.filter((x) => s.has(x)) : [...s];
  }
  if (e.uses.length < 2 || !common?.length) return [];
  if (common.length === 1 || !mesh.edges || !mesh.edgePositions) return common.sort((a, b) => a - b);
  const p = mesh.edgePositions, at = (k: number, o: number) => p[3 * k] === e.ends[o] && p[3 * k + 1] === e.ends[o + 1]
    && p[3 * k + 2] === e.ends[o + 2];
  const hit = common.filter((id) => mesh.edges!.some((r) => {
    if ((r.entityId ?? r.source) !== id) return false;
    for (let k = r.start; k + 1 < r.start + r.count; k++) {
      if ((at(k, 0) && at(k + 1, 3)) || (at(k, 3) && at(k + 1, 0))) return true;
    }
    return false;
  }));
  return (hit.length ? hit : common).sort((a, b) => a - b);
}

/** Whether nothing keeps the mesh from being a closed, oriented manifold over its closed shells. */
export const shellsManifold = (x: ShellDefects) => !x.open && !x.misoriented && !x.nonManifold && !x.vertices;

/**
 * The defects to report, given whether the part's open edges are reported already (openEdgesMessage's error): edges
 * used twice the same way or more than twice always; edges used once only where the open edges aren't (the same gap
 * said once); vertices only where no edge is wrong (a vertex on a wrong edge, an open one's above all, isn't a fan
 * closed round it either: only a vertex two closed fans touch at is told by its vertices alone).
 */
export function reported(x: ShellDefects, openReported: boolean): ShellDefects {
  const open = openReported ? 0 : x.open;
  const vertices = x.open || x.misoriented || x.nonManifold ? 0 : x.vertices;
  const faces = sum(open ? x.facesBy.open : [], x.facesBy.edges, vertices ? x.facesBy.vertices : []);
  return { ...x, open, vertices, faces, apart: openReported ? 0 : x.apart };
}

/** notManifold's data from shell defects `x` (codes.ts's mesh.notManifold). */
export function notManifoldData(x: ShellDefects): DiagnosticData['mesh.notManifold'] {
  return { open: x.open, misoriented: x.misoriented, nonManifold: x.nonManifold, vertices: x.vertices,
    faces: x.faces.map(([f]) => f), edges: x.edges.map((e) => ({ kind: e.kind, uses: e.uses, on: e.on })),
    ...(x.apart ? { apart: x.apart } : {}) };
}

/** The error for a mesh that isn't a closed, oriented manifold over its closed shells (every backend's wording). */
export function notManifoldMessage(x: ShellDefects): string {
  return messageOf('mesh.notManifold', notManifoldData(x));
}

/**
 * The mesh edges and vertices a diagnostic of mesh.notManifold counts (an error, or a warning under a target that
 * only warns of them), summed (0 if none).
 */
export function notManifoldCount(diagnostics: readonly Diagnostic[]): number {
  let n = 0;
  for (const d of diagnostics) {
    if (d.severity !== 'info' && hasCode(d, 'mesh.notManifold')) {
      n += d.data.open + d.data.misoriented + d.data.nonManifold + d.data.vertices;
    }
  }
  return n;
}

/**
 * The error diagnostic for a mesh that isn't a closed, oriented manifold over its closed shells, or none: of the
 * defects `reported` keeps, `openReported` whether the part's open edges are told already.
 */
export function notManifoldDiagnostic(d: BrepData, mesh: Parameters<typeof shellDefects>[1], openReported = false):
  Diagnostic | undefined {
  const x = reported(shellDefects(d, mesh), openReported);
  return shellsManifold(x) ? undefined : coded('error', 'mesh.notManifold', notManifoldData(x));
}
