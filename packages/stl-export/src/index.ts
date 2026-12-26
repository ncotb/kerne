// Scene model -> STL, binary (the default) or ASCII (the package's README.md): the export view's placed parts as one
// triangle soup in world coordinates, in the export unit (default millimetres).
//
//   facets: each look's triangles (the view's order) at its placement's world transform, computed in double
//     precision and written as float32 (ASCII: each number's shortest text that reads back as that float32); each
//     facet's normal from its own corners (the mesh's normals are per vertex, STL's per facet), zero where they're
//     at one position or on one line.
//   binary: an 80-byte header (STL_HEADER, then zeros), the facet count, then 50 bytes a facet, its attribute bytes
//     zero (no colour).
//   ASCII: one `solid` named by the `name` option.
//
// Hidden part instances are left out (STL has no visibility), or with `hidden: 'keep'` written as ordinary parts.
// Edges, curves and points aren't written (STL has none). Written in pieces, so its size isn't bound by the longest
// string or buffer one piece may be.

import { assertRigid, coded, type Diagnostic, drain, type ExportNode, type ExportPart, type ExportView, float32Text,
  floatPositions, identity, type Mat4, multiply, paced, type Scene } from '@ncotb/cad-scene';

/** How `stl` writes a scene; every option has a default. */
export interface StlOptions {
  /** Binary (default) or ASCII. */
  encoding?: 'binary' | 'ascii';
  /** The file's unit, in millimetres per unit (STL doesn't say it). Default 1, millimetres. */
  unit?: number;
  /** Hidden part instances: left out (default), or written as ordinary parts. */
  hidden?: 'omit' | 'keep';
  /** The ASCII file's solid name (its line breaks made spaces). Default none. */
  name?: string;
}

/** An STL file, and what writing it left out. */
export interface StlResult {
  /** The file, in pieces. */
  chunks: Uint8Array[];
  /** Notes on the scene as written: hidden instances left out. */
  diagnostics: Diagnostic[];
}

/** The binary header's text, the rest of its 80 bytes zero. */
export const STL_HEADER = 'kerne stl-export';
/** Facets a piece. */
const PIECE_FACETS = 1 << 15;

/** The scene's export view as an STL file. Throws unless the scene's placements are rigid. */
export function stl(scene: Scene, view: ExportView, opts: StlOptions = {}): StlResult {
  assertRigid(scene);
  return drain(write(view, opts));
}

/**
 * The same, pausing (`pause`, awaited) now and then between pieces, so the thread can do other things meanwhile (the
 * viewer's model worker sends its heartbeat then); the same bytes.
 */
export async function stlAsync(scene: Scene, view: ExportView, pause: () => Promise<void>,
  opts: StlOptions = {}): Promise<StlResult> {
  assertRigid(scene);
  return paced(write(view, opts), pause);
}

/** A placed part: its look, and from the look's mesh coordinates to the scene's. */
interface Placed {
  look: number;
  world: Mat4;
}

function* write(view: ExportView, opts: StlOptions): Generator<void, StlResult> {
  const unit = opts.unit ?? 1;
  if (!(unit > 0 && Number.isFinite(unit))) throw new RangeError(`unit ${unit}: not a positive length`);
  const diagnostics: Diagnostic[] = [];
  const placed: Placed[] = [];
  let hiddenLeftOut = 0;
  const place = (p: ExportPart, t: Mat4) => {
    if (!p.visible && opts.hidden !== 'keep') { hiddenLeftOut++; return; }
    if (view.looks[p.look]!.indices.length) placed.push({ look: p.look, world: multiply(t, p.transform) });
  };
  const walk = (n: ExportNode, parent: Mat4) => {
    const t = multiply(parent, n.transform);
    for (const p of n.parts) place(p, t);
    for (const c of n.children) walk(c, t);
  };
  for (const p of view.parts) place(p, identity());
  for (const r of view.roots) walk(r, identity());
  if (hiddenLeftOut) {
    diagnostics.push(coded('warning', 'export.hiddenLeftOut', { count: hiddenLeftOut, format: 'STL' }));
  }

  const chunks: Uint8Array[] = [];
  const ascii = opts.encoding === 'ascii';
  const name = (opts.name ?? '').replace(/[\r\n]+/g, ' ');
  const encoder = new TextEncoder();
  if (ascii) chunks.push(encoder.encode(`solid ${name}\n`));
  else {
    let count = 0;
    for (const p of placed) count += view.looks[p.look]!.indices.length / 3;
    if (count > 0xffffffff) throw new RangeError(`${count} facets: more than a binary STL can count`);
    const header = new Uint8Array(84);
    header.set(encoder.encode(STL_HEADER));
    new DataView(header.buffer).setUint32(80, count, true);
    chunks.push(header);
  }

  // A facet's corners in the file's unit (doubles), and its normal.
  const c = new Float64Array(9), n = new Float64Array(3);
  for (const p of placed) {
    const look = view.looks[p.look]!, pos = floatPositions(look.mesh), idx = look.indices, m = p.world;
    const facets = idx.length / 3;
    for (let from = 0; from < facets; from += PIECE_FACETS) {
      const to = Math.min(facets, from + PIECE_FACETS);
      const bytes = ascii ? undefined : new Uint8Array(50 * (to - from));
      const dv = bytes && new DataView(bytes.buffer);
      let text = '';
      for (let f = from; f < to; f++) {
        for (let k = 0; k < 3; k++) {
          const v = 3 * idx[3 * f + k]!, x = pos[v]!, y = pos[v + 1]!, z = pos[v + 2]!;
          for (let j = 0; j < 3; j++) c[3 * k + j] = (m[j]! * x + m[4 + j]! * y + m[8 + j]! * z + m[12 + j]!) / unit;
        }
        normal(c, n);
        if (dv) {
          const at = 50 * (f - from);
          for (let j = 0; j < 3; j++) dv.setFloat32(at + 4 * j, n[j]!, true);
          for (let j = 0; j < 9; j++) dv.setFloat32(at + 12 + 4 * j, c[j]!, true);
        } else {
          const t = (x: number) => float32Text(Math.fround(x));
          text += `facet normal ${t(n[0]!)} ${t(n[1]!)} ${t(n[2]!)}\nouter loop\n`;
          for (let k = 0; k < 3; k++) text += `vertex ${t(c[3 * k]!)} ${t(c[3 * k + 1]!)} ${t(c[3 * k + 2]!)}\n`;
          text += 'endloop\nendfacet\n';
        }
      }
      chunks.push(bytes ?? encoder.encode(text));
      yield;
    }
  }
  if (ascii) chunks.push(encoder.encode(`endsolid ${name}\n`));
  return { chunks, diagnostics };
}

/** The unit normal of the triangle at `c` (three corners), zero where it has no area; never -0. */
function normal(c: Float64Array, n: Float64Array): void {
  const ax = c[3]! - c[0]!, ay = c[4]! - c[1]!, az = c[5]! - c[2]!;
  const bx = c[6]! - c[0]!, by = c[7]! - c[1]!, bz = c[8]! - c[2]!;
  const x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx;
  const len = Math.hypot(x, y, z);
  n[0] = len > 0 ? x / len + 0 : 0;
  n[1] = len > 0 ? y / len + 0 : 0;
  n[2] = len > 0 ? z / len + 0 : 0;
}
