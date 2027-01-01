// Edges found from a mesh's triangles, for meshes with no edges of their own (a file's meshes without B-rep edges, a
// backend's without them): three.js's EdgesGeometry (0.186; MIT license, Copyright 2010-2026 three.js authors, which
// applies to this file's algorithm, as in the build's licenses.md), ported, with its welding precision a grid in the
// world (from their cadrender prototype's MyEdgesGeometry, 5 decimal places rather than three.js's fixed 4, which gave
// spurious edges; then a fixed distance whatever the file's unit, as fine as quality asks, off the page's thread).
// Vertices are one where their positions round to the same grid point; an edge is kept where its two triangles' normals
// differ by more than the threshold angle, or where it has only one triangle. Each vertex is rounded once and edges are
// keyed by numbers (three.js rounds every triangle's corners into strings): the same edges, in the same order, several
// times faster. Run in the model worker (model-load.ts), part by part.

import { KeyIndex, pointKey } from '@ncotb/cad-scene';

/** Positions closer than this, in world millimetres, are one vertex (1 um: 6 decimal places of a file in metres). */
export const EDGE_GRID_MM = 0.001;

/** Edges kept where the faces meet at more than this, in degrees. */
export const EDGE_ANGLE = 30;

/**
 * Which parts Mesh edge detection's Detect works on: those with edges detected already, those with no edges from the
 * file (their mesh's own: those with edges detected among them, as a load detects them there), or every part.
 */
export type DetectOn = 'detected' | 'bare' | 'all';

/**
 * How edges are found (Mesh edge detection..., kept for the page; every load's own finding too): the angle
 * the faces meet at past which an edge is kept (degrees), and the weld tolerance (world millimetres: positions on the
 * same grid point of that step are one vertex).
 */
export interface EdgeDetection {
  /** Degrees between two triangles' normals past which their shared edge is drawn. */
  angle: number;
  /** Millimetres: the tolerance vertices are welded at before edges are paired. */
  grid: number;
}

/** The defaults: EDGE_ANGLE, EDGE_GRID_MM. */
export const DEFAULT_DETECTION: EdgeDetection = { angle: EDGE_ANGLE, grid: EDGE_GRID_MM };

/** Why a detection's values can't be used ('' if they can): an angle in [0, 180], a positive, finite tolerance. */
export function detectionProblem(d: EdgeDetection): string {
  if (!Number.isFinite(d.angle) || d.angle < 0 || d.angle > 180) return 'the angle must be between 0 and 180 degrees';
  if (!Number.isFinite(d.grid) || d.grid <= 0) return 'the weld tolerance must be more than 0 mm';
  return '';
}

/**
 * The edges of a triangle mesh (indexed, or every three positions a triangle) as line segments, pairs of positions
 * in the mesh's coordinates: `scale` grid steps a mesh unit (1 / the grid in the mesh's units; three.js's 10^4).
 */
export function findEdges(positions: ArrayLike<number>, indices: ArrayLike<number> | undefined,
  thresholdAngle: number, scale: number): Float32Array {
  return findEdgeSegments(positions, indices, thresholdAngle, scale).positions;
}

/** findEdges' segments, told apart: the sharp ones first, then the boundaries. */
export interface EdgeSegments {
  /** The segments' points, as findEdges gives them: the sharp ones', then the boundaries'. */
  positions: Float32Array;
  /** How many of the segments are sharp (shared by two triangles): those first. */
  sharp: number;
  /** Each sharp segment's cosine of the angle between its two triangles' normals. */
  cosines: Float32Array;
}

/** findEdges, saying which segments are sharp and how sharp. */
export function findEdgeSegments(positions: ArrayLike<number>, indices: ArrayLike<number> | undefined,
  thresholdAngle: number, scale: number): EdgeSegments {
  const n = Math.floor(positions.length / 3);
  // Each vertex's grid point, numbered (KeyIndex, not a Map: a large mesh has more than a Map's 2^24 entries).
  const canon = new Int32Array(n);
  const grid3 = new KeyIndex(6);
  for (let i = 0; i < n; i++) {
    canon[i] = pointKey(grid3, [Math.round(positions[3 * i]! * scale), Math.round(positions[3 * i + 1]! * scale),
      Math.round(positions[3 * i + 2]! * scale)]);
  }
  const thresholdDot = Math.cos(thresholdAngle * Math.PI / 180);
  const count = indices ? indices.length : n;
  // The edges met, by their grid points in their first triangle's order, numbered as met: that triangle's corners and
  // normal, and whether it's been met from the other side since (then it's no boundary).
  const edges = new KeyIndex(2);
  let corners = new Int32Array(64), normals = new Float32Array(96), met = new Uint8Array(32);
  let out = new Float32Array(48), m = 0, cosines = new Float32Array(8), sharp = 0;
  const push = (i: number) => {
    if (m + 3 > out.length) {
      const o = new Float32Array(2 * out.length); o.set(out); out = o;
    }
    out[m++] = positions[3 * i]!; out[m++] = positions[3 * i + 1]!; out[m++] = positions[3 * i + 2]!;
  };
  const corner = [0, 0, 0], grid = [0, 0, 0];
  for (let t = 0; t + 2 < count; t += 3) {
    for (let k = 0; k < 3; k++) {
      corner[k] = indices ? indices[t + k]! : t + k;
      grid[k] = canon[corner[k]!]!;
    }
    if (grid[0] === grid[1] || grid[1] === grid[2] || grid[2] === grid[0]) continue;
    // The normal as three.js's Triangle.getNormal makes it: (c - b) x (a - b), normalized.
    const [a, b, c] = corner as [number, number, number];
    const ux = positions[3 * c]! - positions[3 * b]!, uy = positions[3 * c + 1]! - positions[3 * b + 1]!,
      uz = positions[3 * c + 2]! - positions[3 * b + 2]!;
    const vx = positions[3 * a]! - positions[3 * b]!, vy = positions[3 * a + 1]! - positions[3 * b + 1]!,
      vz = positions[3 * a + 2]! - positions[3 * b + 2]!;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len2 = nx * nx + ny * ny + nz * nz;
    if (len2 > 0) {
      const f = 1 / Math.sqrt(len2);
      nx *= f; ny *= f; nz *= f;
    } else nx = ny = nz = 0;
    for (let j = 0; j < 3; j++) {
      const next = (j + 1) % 3;
      const sibling = edges.get(grid[next]!, grid[j]!);
      if (sibling >= 0 && !met[sibling]) {
        const dot = nx * normals[3 * sibling]! + ny * normals[3 * sibling + 1]! + nz * normals[3 * sibling + 2]!;
        if (dot <= thresholdDot) {
          push(corner[j]!);
          push(corner[next]!);
          if (sharp >= cosines.length) {
            const c2 = new Float32Array(2 * cosines.length); c2.set(cosines); cosines = c2;
          }
          cosines[sharp++] = dot;
        }
        met[sibling] = 1;
      } else if (edges.get(grid[j]!, grid[next]!) < 0) {
        const e = edges.add(grid[j]!, grid[next]!);
        if (e >= met.length) {
          const c2 = new Int32Array(4 * e); c2.set(corners); corners = c2;
          const n2 = new Float32Array(6 * e); n2.set(normals); normals = n2;
          const m2 = new Uint8Array(2 * e); m2.set(met); met = m2;
        }
        corners[2 * e] = corner[j]!; corners[2 * e + 1] = corner[next]!;
        normals[3 * e] = nx; normals[3 * e + 1] = ny; normals[3 * e + 2] = nz;
      }
    }
  }
  // Edges met only once: boundaries.
  for (let e = 0; e < edges.size; e++) {
    if (met[e]) continue;
    push(corners[2 * e]!);
    push(corners[2 * e + 1]!);
  }
  return { positions: out.slice(0, m), sharp, cosines: cosines.slice(0, sharp) };
}
