// Scene model -> Wavefront OBJ and its MTL (the package's README.md): the export view's placed parts in world
// coordinates, in the export unit (default metres) and axes (default Y up), as most readers of OBJ take it.
//
//   objects: one `o` a placed part, named by its own placed name (OBJ has no hierarchy, transforms or instancing:
//     each placement's vertices written again, transformed).
//   vertices: the look's mesh positions (and edges', curves' and points'), each placed at its world transform in
//     double precision and written as the shortest text that reads back as that float32; `vn` the mesh's normals
//     turned with it, where the mesh has them.
//   faces: one `g` a face range (`face_<source id>`, `face` without one, and for a mesh without face ranges, as one
//     read from a file has), its material by `usemtl` (named by the scene's material, `default` for faces without
//     one), each triangle an `f`.
//   lines and points: the view's edges (of `edgeKinds`) and curves as `l` polylines, isolated points as `p`, under
//     `g edges`, `g curves` and `g points`; only where the view keeps them.
//   MTL: each material used, in order of first use: `Kd` its colour, `d` its opacity.
//
// Hidden part instances are left out (OBJ has no visibility), or with `hidden: 'keep'` written as ordinary parts.
// Written in pieces, so its size isn't bound by the longest string one piece may be.

import { assertRigid, coded, type Diagnostic, drain, type ExportNode, type ExportPart, type ExportView, float32Text,
  floatNormals, floatPositions, identity, type Look, type Mat4, multiply, paced, placedName, type Scene }
  from '@ncotb/cad-scene';

/** How `obj` writes a scene; every option has a default. */
export interface ObjOptions {
  /** The file's unit, in millimetres per unit (OBJ doesn't say it). Default 1000: metres (DEFAULT_UNIT). */
  unit?: number;
  /** The file's up axis: 'y' (the scene's Z up turned to Y up, the default) or 'z' (the scene's axes). */
  up?: 'y' | 'z';
  /** Hidden part instances: left out (default), or written as ordinary parts. */
  hidden?: 'omit' | 'keep';
  /** The MTL file's name, as `mtllib` names it (beside the OBJ). Default `model.mtl`. */
  mtl?: string;
  /** The kinds of B-rep edges written, where the view keeps edges. Default shared and free (gltf-export's). */
  edgeKinds?: readonly ('shared' | 'seam' | 'free' | 'degenerate')[];
}

/** An OBJ file and its MTL, and what writing them left out. */
export interface ObjResult {
  /** The OBJ file, in pieces. */
  chunks: Uint8Array[];
  /** The MTL file `mtllib` names; none where there are no faces (nor `mtllib`). */
  mtl?: Uint8Array;
  /** Notes on the scene as written: hidden instances left out. */
  diagnostics: Diagnostic[];
}

/** The default `unit`: metres, as obj-import reads OBJ by default. */
export const DEFAULT_UNIT = 1000;
/** The OBJ's first line. */
export const OBJ_HEADER = '# kerne obj-export';
/** The material of faces without one. */
export const DEFAULT_MATERIAL = 'default';
/** Elements (vertices, triangles, polyline points) a piece. */
const PIECE = 1 << 15;
/** Points an `l` line at most: a longer polyline goes on in another, from its last point. */
const LINE_POINTS = 4096;

/** The scene's export view as OBJ and MTL. Throws unless the scene's placements are rigid. */
export function obj(scene: Scene, view: ExportView, opts: ObjOptions = {}): ObjResult {
  assertRigid(scene);
  return drain(write(scene, view, opts));
}

/**
 * The same, pausing (`pause`, awaited) now and then between pieces, so the thread can do other things meanwhile (the
 * viewer's model worker sends its heartbeat then); the same bytes.
 */
export async function objAsync(scene: Scene, view: ExportView, pause: () => Promise<void>,
  opts: ObjOptions = {}): Promise<ObjResult> {
  assertRigid(scene);
  return paced(write(scene, view, opts), pause);
}

/** A placed part: its look, its name, and from the look's mesh coordinates to the scene's. */
interface Placed {
  look: number;
  name: string;
  world: Mat4;
}

/** A material's name in the MTL: its own, made one token, and its index, so names stay apart. */
function materialName(scene: Scene, m: number | undefined): string {
  if (m === undefined) return DEFAULT_MATERIAL;
  const own = scene.materials[m]?.name?.replace(/[^A-Za-z0-9_.-]+/g, '_');
  return own ? `${own}_${m}` : `material_${m}`;
}

/** The group of `look`'s indices holding index `at`: groups partition the indices, in order of their starts. */
function groupAt(look: Look, at: number): Look['groups'][number] | undefined {
  const g = look.groups;
  let lo = 0, hi = g.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, x = g[mid]!;
    if (at < x.start) hi = mid - 1;
    else if (at >= x.start + x.count) lo = mid + 1;
    else return x;
  }
  return undefined;
}

function* write(scene: Scene, view: ExportView, opts: ObjOptions): Generator<void, ObjResult> {
  const unit = opts.unit ?? DEFAULT_UNIT;
  if (!(unit > 0 && Number.isFinite(unit))) throw new RangeError(`unit ${unit}: not a positive length`);
  const yUp = (opts.up ?? 'y') === 'y';
  const edgeKinds = new Set<string>(opts.edgeKinds ?? ['shared', 'free']);
  const diagnostics: Diagnostic[] = [];
  const placed: Placed[] = [];
  let hiddenLeftOut = 0;
  const place = (p: ExportPart, t: Mat4) => {
    if (!p.visible && opts.hidden !== 'keep') { hiddenLeftOut++; return; }
    placed.push({ look: p.look, name: placedName(scene, p.ref), world: multiply(t, p.transform) });
  };
  const walk = (n: ExportNode, parent: Mat4) => {
    const t = multiply(parent, n.transform);
    for (const p of n.parts) place(p, t);
    for (const c of n.children) walk(c, t);
  };
  for (const p of view.parts) place(p, identity());
  for (const r of view.roots) walk(r, identity());
  if (hiddenLeftOut) {
    diagnostics.push(coded('warning', 'export.hiddenLeftOut', { count: hiddenLeftOut, format: 'OBJ' }));
  }

  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const faces = placed.some((p) => view.looks[p.look]!.indices.length > 0);
  const mtlName = (opts.mtl ?? 'model.mtl').replace(/[\r\n]+/g, ' ');
  chunks.push(encoder.encode(`${OBJ_HEADER}\n${faces ? `mtllib ${mtlName}\n` : ''}`));
  // Materials used, by name, in order of first use; the material `usemtl` last set (OBJ's state runs on).
  const used = new Map<string, number | undefined>();
  let current: string | undefined;
  // The vertices and normals written so far (OBJ numbers them from 1 across the file).
  let vertices = 0, normals = 0;
  let text = '', items = 0;
  const flush = function* (force = false) {
    if (!force && items < PIECE) return;
    if (text) chunks.push(encoder.encode(text));
    text = '';
    items = 0;
    yield;
  };
  const t = (x: number) => float32Text(Math.fround(x));
  // A point of `pos` at `at` in the file's coordinates, as a `v` line (`m` the world transform).
  const vertex = (pos: Float32Array, at: number, m: Mat4) => {
    const x = pos[at]!, y = pos[at + 1]!, z = pos[at + 2]!;
    const wx = (m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / unit;
    const wy = (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / unit;
    const wz = (m[2]! * x + m[6]! * y + m[10]! * z + m[14]!) / unit;
    return yUp ? `v ${t(wx)} ${t(wz)} ${t(-wy)}\n` : `v ${t(wx)} ${t(wy)} ${t(wz)}\n`;
  };

  for (const p of placed) {
    const look: Look = view.looks[p.look]!, mesh = look.mesh, m = p.world;
    text += `o ${p.name.replace(/[\r\n]+/g, ' ')}\n`;
    // Faces: the mesh's vertices and normals, then each face range's triangles.
    if (look.indices.length) {
      const pos = floatPositions(mesh), base = vertices, nv = pos.length / 3;
      for (let v = 0; v < nv; v++) {
        text += vertex(pos, 3 * v, m);
        items++;
        yield* flush();
      }
      vertices += nv;
      const nrm = floatNormals(mesh);
      const nbase = normals;
      if (nrm) {
        for (let v = 0; v < nv; v++) {
          const x = nrm[3 * v]!, y = nrm[3 * v + 1]!, z = nrm[3 * v + 2]!;
          const nx = m[0]! * x + m[4]! * y + m[8]! * z, ny = m[1]! * x + m[5]! * y + m[9]! * z;
          const nz = m[2]! * x + m[6]! * y + m[10]! * z;
          text += yUp ? `vn ${t(nx)} ${t(nz)} ${t(-ny)}\n` : `vn ${t(nx)} ${t(ny)} ${t(nz)}\n`;
          items++;
          yield* flush();
        }
        normals += nv;
      }
      const idx = look.indices;
      // (A mesh without face ranges, as one read from a file has: its triangles one range. Each range is within one
      // material group: the view's groups are made of face ranges.)
      const ranges = look.faces.length ? look.faces : [{ source: null, start: 0, count: look.indices.length }];
      for (const f of ranges) {
        if (!f.count) continue;
        const material = groupAt(look, f.start)?.material;
        const name = materialName(scene, material);
        if (!used.has(name)) used.set(name, material);
        text += `g ${f.source === null ? 'face' : `face_${f.source}`}\n`;
        if (name !== current) { text += `usemtl ${name}\n`; current = name; }
        for (let k = f.start; k < f.start + f.count; k += 3) {
          const a = base + idx[k]! + 1, b = base + idx[k + 1]! + 1, c = base + idx[k + 2]! + 1;
          text += nrm ? `f ${a}//${nbase + idx[k]! + 1} ${b}//${nbase + idx[k + 1]! + 1} ${c}//${
            nbase + idx[k + 2]! + 1}\n` : `f ${a} ${b} ${c}\n`;
          items++;
          yield* flush();
        }
      }
    }
    // Edges and curves as polylines, points as points: their own vertices.
    const lines = function* (group: string, pos: Float32Array | undefined,
      list: readonly { start: number; count: number }[]) {
      const kept = list.filter((l) => l.count >= 2);
      if (!pos || !kept.length) return;
      text += `g ${group}\n`;
      const base = vertices, n = pos.length / 3;
      for (let v = 0; v < n; v++) {
        text += vertex(pos, 3 * v, m);
        items++;
        yield* flush();
      }
      vertices += n;
      for (const l of kept) {
        for (let from = 0; from + 1 < l.count; from += LINE_POINTS - 1) {
          const to = Math.min(l.count, from + LINE_POINTS);
          let line = 'l';
          for (let k = from; k < to; k++) line += ` ${base + l.start + k + 1}`;
          text += `${line}\n`;
          items += to - from;
          yield* flush();
        }
      }
    };
    if (look.edges && mesh.edges) {
      yield* lines('edges', mesh.edgePositions, mesh.edges.filter((e) => edgeKinds.has(e.kind)));
    }
    if (look.curves && mesh.curves) yield* lines('curves', mesh.curvePositions, mesh.curves);
    const pts = mesh.points;
    if (look.curves && pts && pts.length) {
      text += 'g points\n';
      const n = pts.length / 3;
      for (let v = 0; v < n; v++) {
        text += vertex(pts, 3 * v, m);
        items++;
        yield* flush();
      }
      for (let v = 0; v < n; v++) {
        text += `p ${vertices + v + 1}\n`;
        items++;
        yield* flush();
      }
      vertices += n;
    }
  }
  yield* flush(true);

  let mtl: Uint8Array | undefined;
  if (faces) {
    let s = '# kerne obj-export\n';
    for (const [name, m] of used) {
      const mat = m === undefined ? undefined : scene.materials[m];
      const [r, g, b] = mat ? mat.color : [0.8, 0.8, 0.8];
      s += `newmtl ${name}\nKd ${t(r!)} ${t(g!)} ${t(b!)}\nd ${t(mat ? mat.opacity : 1)}\n`;
    }
    mtl = encoder.encode(s);
  }
  return { chunks, ...(mtl ? { mtl } : {}), diagnostics };
}
