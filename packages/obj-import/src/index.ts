// Wavefront OBJ, with its MTL materials, to the scene model (the package's README.md): one root assembly named by the
// file, each object (`o`) a part of it; within an object, each group (`g`) and material (`usemtl`) a face; polygons
// triangulated; lines (`l`) curves and points (`p`) points; faces and normals as cad-scene's buildMesh makes them.
//
//   vertices: global to the file, so each object takes the ones its elements use, numbered in their order of first
//     use; negative indices count back from the last vertex read.
//   polygons: fanned from their first vertex where convex in their own plane (Newell's normal), else ear-clipped.
//   materials: `usemtl` names one of the MTL files' (`mtllib`, given as resources, by the name the OBJ writes):
//     its `Kd` colour, and opacity from `d` or else `Tr` (1 - Tr).
//   scale: read from the bytes in one pass, without a string of the file, the arrays typed and grown by doubling.
//   units and axes: OBJ states neither; taken as metres and Y up (most modelers' OBJ), else as `unit` and `up` say.

import { boundScene, buildMesh, coded, dropSourceDegenerate, giveMeshIds, giveSceneIds, identity, KeyIndex, numberText,
  thinSourceMeshes, type Component, type Diagnostic, type DiagnosticCode, type DiagnosticData, type Mat4, type Mesh,
  type Part, type Scene, type Vec3 } from '@ncotb/cad-scene';

/** How `importObj` reads a file; every option has a default. */
export interface ObjImportOptions {
  /** The root assembly's name, and the object's where the file has no `o` statement: the file's name. */
  name?: string;
  /**
   * The MTL files the OBJ names (`mtllib`), by the name it writes. One not here is a warning, `import.filesMissing`,
   * and its materials' faces have none.
   */
  resources?: Record<string, Uint8Array>;
  /** Millimetres per the file's unit. Default 1000: metres. */
  unit?: number;
  /** The file's up axis: 'y' (turned to the scene's Z up), or 'z' (the scene's). Default 'y'. */
  up?: 'z' | 'y';
  /** Edges between triangles whose normals differ by more than this (radians) shade sharp. Default 30 degrees. */
  creaseAngle?: number;
  /**
   * Drop triangles with two corners at one position (cad-scene's dropSourceDegenerate), with an info diagnostic.
   * Default true; false keeps every triangle.
   */
  dropDegenerate?: boolean;
  /**
   * The file's meshes' normals as oct16 (cad-scene's thinSourceMeshes, which also narrows their indices to 16 bits
   * where they fit, keeping their order and positions). Default true; false keeps the normals' floats.
   */
  octNormals?: boolean;
}

/** What `importObj` read. */
export interface ObjImport {
  /** The scene, in millimetres: a root assembly of the file's objects. */
  scene: Scene;
  /** The problems found, the scene's own `diagnostics` (the same array). */
  diagnostics: Diagnostic[];
}

/** The default `unit`: OBJ's taken as metres, in millimetres. */
export const DEFAULT_UNIT = 1000;
/**
 * The MTL files an OBJ names (`mtllib`), each once, in the order named: what a host reads beside it and passes as
 * `resources`, by these names.
 */
export function objLibraries(input: Uint8Array): string[] {
  const out: string[] = [];
  const statements = new Statements(input);
  for (const { words } of statements) {
    if (statements.text(words[0]!) !== 'mtllib') continue;
    for (let k = 1; k < words.length; k++) {
      const name = statements.text(words[k]!);
      if (!out.includes(name)) out.push(name);
    }
  }
  return out;
}

/** The default `creaseAngle`: 30 degrees, in radians. */
export const DEFAULT_CREASE_ANGLE = Math.PI / 6;
/** The file's Y up turned to the scene's Z up: (x, y, z) -> (x, -z, y). */
const Y_UP: Mat4 = Float64Array.of(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1);

type Problem = 'index' | 'number' | 'face' | 'material' | 'freeForm' | 'keyword';

/** An unsigned array grown by doubling. */
class Grow {
  a = new Uint32Array(64);
  n = 0;
  push(x: number): void {
    if (this.n === this.a.length) { const b = new Uint32Array(2 * this.a.length); b.set(this.a); this.a = b; }
    this.a[this.n++] = x;
  }
  get view(): Uint32Array { return this.a.subarray(0, this.n); }
}

/** An object as read: its elements by global vertex index. */
interface ObjObject {
  name: string;
  /** Each polygon's vertices, then its size and its property (a group and material pair, numbered per object). */
  polygon: Grow;
  polygonSize: Grow;
  polygonProperty: Grow;
  /** Each property's group name and material (an index into the file's material names, -1 none). */
  properties: KeyIndex;
  /** Each line's vertices, then its size and its property; each point's vertex and its property. */
  lines: Grow;
  lineSize: Grow;
  lineProperty: Grow;
  points: Grow;
  pointProperty: Grow;
}

/** Reads an OBJ file. Problems in the file are diagnostics. */
export function importObj(input: Uint8Array, opts: ObjImportOptions = {}): ObjImport {
  const diagnostics: Diagnostic[] = [];
  const fileName = opts.name ?? 'obj';
  const scene: Scene = { unit: 'millimetre', components: [], roots: [], parts: [], materials: [], layers: [],
    overrides: [], properties: { format: 'obj' }, diagnostics };
  const say = <C extends DiagnosticCode>(severity: 'info' | 'warning', code: C, data: DiagnosticData[C]) =>
    diagnostics.push(coded(severity, code, data));

  // The file's text, statement by statement.
  const problems = new Map<string, { file?: string; problem: Problem; count: number; line: number }>();
  const problem = (k: Problem, line: number, file?: string) => {
    const key = `${file ?? ''}\n${k}`;
    const p = problems.get(key);
    if (p) p.count++;
    else problems.set(key, { ...(file !== undefined ? { file } : {}), problem: k, count: 1, line });
  };

  let vertices = new Float64Array(3 * 1024);
  let nv = 0;
  const groupNames: string[] = [];
  const groupIndex = new Map<string, number>();
  const materialNames: string[] = [];
  const materialIndex = new Map<string, number>();
  const libraries: string[] = [];
  let textures = false;
  const objects: ObjObject[] = [];
  let current: ObjObject | undefined;
  let group = 0, material = -1;
  const named = (list: string[], index: Map<string, number>, name: string) => {
    let k = index.get(name);
    if (k === undefined) { k = list.push(name) - 1; index.set(name, k); }
    return k;
  };
  named(groupNames, groupIndex, '');
  const object = (name: string): ObjObject => ({ name, polygon: new Grow(), polygonSize: new Grow(),
    polygonProperty: new Grow(), properties: new KeyIndex(2), lines: new Grow(), lineSize: new Grow(),
    lineProperty: new Grow(), points: new Grow(), pointProperty: new Grow() });
  const here = () => current ?? (objects.push(current = object(fileName)), current);

  const statements = new Statements(input);
  const vertex = (w: [number, number], line: number): number | undefined => {
    // (v, v/vt, v//vn or v/vt/vn: the vertex is the first number; a texture's index needs `vt`, warned of there.)
    let e = w[0];
    while (e < w[1] && input[e] !== 47) e++;
    const k = numberText(input, w[0], e);
    if (!Number.isInteger(k) || k === 0) { problem('number', line); return undefined; }
    const i = k > 0 ? k - 1 : nv + k;
    if (i < 0 || i >= nv) { problem('index', line); return undefined; }
    return i;
  };
  for (const s of statements) {
    const { words, line } = s;
    const key = statements.text(words[0]!);
    const rest = () => words.slice(1).map((w) => statements.text(w)).join(' ');
    if (key === 'v') {
      const num = (k: number) => (words[k] ? numberText(input, words[k][0], words[k][1]) : NaN);
      const x = num(1), y = num(2), z = num(3);
      // (A vertex that doesn't read still takes its index, so later indices keep their meaning: at the origin.)
      const ok = !Number.isNaN(x) && !Number.isNaN(y) && !Number.isNaN(z);
      if (!ok) problem('number', line);
      if (3 * nv === vertices.length) {
        const b = new Float64Array(2 * vertices.length);
        b.set(vertices);
        vertices = b;
      }
      vertices[3 * nv] = ok ? x : 0;
      vertices[3 * nv + 1] = ok ? y : 0;
      vertices[3 * nv + 2] = ok ? z : 0;
      nv++;
    } else if (key === 'f' || key === 'l' || key === 'p') {
      const vs: number[] = [];
      let bad = false;
      for (let k = 1; k < words.length; k++) {
        const v = vertex(words[k]!, line);
        if (v === undefined) bad = true;
        else vs.push(v);
      }
      if (bad) continue;
      const o = here();
      if (key === 'f') {
        if (vs.length < 3 || repeats(vs)) { problem('face', line); continue; }
        for (const v of vs) o.polygon.push(v);
        o.polygonSize.push(vs.length);
        o.polygonProperty.push(o.properties.add(group, material + 1));
      } else if (key === 'l') {
        if (vs.length < 2) { problem('face', line); continue; }
        for (const v of vs) o.lines.push(v);
        o.lineSize.push(vs.length);
        o.lineProperty.push(o.properties.add(group, material + 1));
      } else {
        const prop = o.properties.add(group, material + 1);
        for (const v of vs) { o.points.push(v); o.pointProperty.push(prop); }
      }
    } else if (key === 'o') {
      objects.push(current = object(rest() || fileName));
      group = 0;
    } else if (key === 'g') {
      group = named(groupNames, groupIndex, rest());
    } else if (key === 'usemtl') {
      material = named(materialNames, materialIndex, rest());
    } else if (key === 'mtllib') {
      for (let k = 1; k < words.length; k++) libraries.push(statements.text(words[k]!));
    } else if (key === 'vt') {
      textures = true;
    } else if (FREE_FORM.has(key)) {
      problem('freeForm', line);
    } else if (!IGNORED.has(key)) problem('keyword', line);
  }

  // The materials the MTL files define, by name: the first definition of a name kept.
  const defined = new Map<string, { color: Vec3; opacity: number; file: string }>();
  const missing: string[] = [];
  for (const file of libraries) {
    const bytes = opts.resources?.[file];
    if (!bytes) { if (!missing.includes(file)) missing.push(file); continue; }
    textures = readMtl(bytes, file, defined, (k, line) => problem(k, line, file)) || textures;
  }
  if (missing.length) say('warning', 'import.filesMissing', { files: missing });

  // Scene materials, one per material name used and defined.
  const sceneMaterial: (number | undefined)[] = materialNames.map((name, k) => {
    const d = defined.get(name);
    if (!d) return undefined;
    return scene.materials.push({ name, color: d.color, opacity: d.opacity, sources: [{ format: 'obj', id: k }] })
      - 1;
  });
  // (Each undefined material said once, at its first use's line: the statements are read again only for that.)
  const undefinedUsed = new Set<number>();
  for (const o of objects) {
    for (let p = 0; p < o.properties.size; p++) {
      const m = o.properties.word(p, 1) - 1;
      if (m >= 0 && sceneMaterial[m] === undefined) undefinedUsed.add(m);
    }
  }
  if (undefinedUsed.size) {
    for (const s of new Statements(input)) {
      if (statements.text(s.words[0]!) !== 'usemtl') continue;
      const name = s.words.slice(1).map((w) => statements.text(w)).join(' ');
      const k = materialIndex.get(name)!;
      if (undefinedUsed.delete(k)) problem('material', s.line);
    }
  }
  if (textures) say('warning', 'import.texturesIgnored', {});

  // Each object a part of the root assembly.
  const unit = opts.unit ?? DEFAULT_UNIT, up = opts.up ?? 'y';
  const root: Component = { name: fileName, sources: [], properties: {}, parts: [], children: [] };
  const local = new Int32Array(nv).fill(-1);
  for (const o of objects) {
    const part = objectPart(o, vertices, local, unit, opts.creaseAngle ?? DEFAULT_CREASE_ANGLE, sceneMaterial);
    if (!part) continue;
    root.parts.push({ part: scene.parts.push(part) - 1, transform: identity() });
  }
  scene.components.push(root);
  scene.roots.push({ component: 0, transform: up === 'y' ? Float64Array.from(Y_UP) : identity(), sources: [],
    properties: {} });
  // (The file's unit and axes as taken, given or by default: what exports in the source's unit and frame use.)
  scene.sourceUnit = unit;
  if (up === 'y') scene.fileAxes = Float64Array.from(Y_UP);
  for (const p of problems.values()) say('warning', 'import.objText', p);
  if (opts.dropDegenerate ?? true) dropSourceDegenerate(scene);
  thinSourceMeshes(scene, { octNormals: opts.octNormals ?? true });
  boundScene(scene);
  giveSceneIds(scene);
  giveMeshIds(scene);
  return { scene, diagnostics };
}

/** Whether a face's vertices repeat one (its triangles' corners must be distinct). */
function repeats(vs: number[]): boolean {
  const s = vs.slice().sort((a, b) => a - b);
  for (let k = 1; k < s.length; k++) if (s[k] === s[k - 1]) return true;
  return false;
}

/** Free-form geometry's statements (not read). */
const FREE_FORM = new Set(['vp', 'cstype', 'deg', 'bmat', 'step', 'curv', 'curv2', 'surf', 'parm', 'trim', 'hole',
  'scrv', 'sp', 'end', 'con', 'ctech', 'stech']);
/** Statements read as nothing: smoothing groups (normals come from the crease angle), normals, display attributes. */
const IGNORED = new Set(['s', 'vn', 'mg', 'bevel', 'c_interp', 'd_interp', 'lod', 'shadow_obj', 'trace_obj',
  'maplib', 'usemap']);

/**
 * An object's part: its vertices numbered in their order of first use (`local`, all -1 outside the call, as it's
 * left), its polygons triangulated, its faces' materials; undefined for an object with no elements.
 */
function objectPart(o: ObjObject, vertices: Float64Array, local: Int32Array, unit: number, crease: number,
  sceneMaterial: (number | undefined)[]): Part | undefined {
  const used = new Grow();
  const take = (v: number) => {
    if (local[v]! < 0) { local[v] = used.n; used.push(v); }
    return local[v]!;
  };
  // Triangles, each with its property.
  const triangles = new Grow(), property = new Grow();
  const poly = o.polygon.view, sizes = o.polygonSize.view, props = o.polygonProperty.view;
  for (let p = 0, at = 0; p < sizes.length; at += sizes[p]!, p++) {
    const ring = Array.from(poly.subarray(at, at + sizes[p]!), take);
    for (const [a, b, c] of triangulate(ring, (k) => vertices.subarray(3 * used.a[k]!, 3 * used.a[k]! + 3))) {
      triangles.push(a); triangles.push(b); triangles.push(c);
      property.push(props[p]!);
    }
  }
  const lineIdx = o.lines.view.map(take), pointIdx = o.points.view.map(take);
  const reset = () => { for (let k = 0; k < used.n; k++) local[used.a[k]!] = -1; };
  if (!used.n) { reset(); return undefined; }
  const v = new Float64Array(3 * used.n);
  for (let k = 0; k < used.n; k++) v.set(vertices.subarray(3 * used.a[k]!, 3 * used.a[k]! + 3), 3 * k);
  reset();

  const { mesh, faceProperties } = buildMesh({ vertices: v, triangles: triangles.view, properties: property.view },
    crease, unit);
  // A part of lines or points alone: its origin the centre of their box, as buildMesh's is of its triangles'.
  if (!triangles.n) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < v.length; k++) {
      lo[k % 3] = Math.min(lo[k % 3]!, v[k]!);
      hi[k % 3] = Math.max(hi[k % 3]!, v[k]!);
    }
    mesh.origin = [0, 1, 2].map((k) => (lo[k]! + hi[k]!) / 2 * unit) as Vec3;
  }
  const at = (k: number, out: Float32Array, i: number) => {
    for (let j = 0; j < 3; j++) out[3 * i + j] = v[3 * k + j]! * unit - mesh.origin[j]!;
  };
  // Lines and points: one id per group and material (the source's partition, as its faces'), numbered after the
  // faces (1 to n, buildMesh's), the lines' in order of first use, then the points'.
  let next = mesh.faces.length + 1;
  const ids = new Map<number, number>(), pointIds = new Map<number, number>();
  const idOf = (m: Map<number, number>, prop: number) => {
    let id = m.get(prop);
    if (id === undefined) m.set(prop, id = next++);
    return id;
  };
  if (lineIdx.length) {
    // (A polyline's points, each segment's start and end shared: curves are polylines.)
    const sizes = o.lineSize.view, props = o.lineProperty.view, pos = new Float32Array(3 * lineIdx.length);
    lineIdx.forEach((k, i) => at(k, pos, i));
    const curves: NonNullable<Mesh['curves']> = [];
    for (let l = 0, s = 0; l < sizes.length; s += sizes[l]!, l++) {
      curves.push({ source: idOf(ids, props[l]!), start: s, count: sizes[l]! });
    }
    mesh.curvePositions = pos;
    mesh.curves = curves;
  }
  if (pointIdx.length) {
    const pos = new Float32Array(3 * pointIdx.length), props = o.pointProperty.view;
    pointIdx.forEach((k, i) => at(k, pos, i));
    mesh.points = pos;
    mesh.pointSources = Array.from({ length: pointIdx.length }, (_, i) => idOf(pointIds, props[i]!));
  }
  const faceMaterials = faceProperties.flatMap((p, f) => {
    const m = o.properties.word(p, 1) - 1, s = m >= 0 ? sceneMaterial[m] : undefined;
    return s !== undefined ? [{ face: mesh.faces[f]!.source!, material: s }] : [];
  });
  return { name: o.name, sources: [], properties: {}, origin: [...mesh.origin],
    meshesFromFile: [Object.assign(mesh, { provenance: 'file' as const })],
    ...(faceMaterials.length ? { faceMaterials } : {}) };
}

/**
 * A polygon's triangles: a fan from its first vertex where it turns strictly at every vertex in its own plane
 * (Newell's normal), else by ear clipping in that plane (a vertex straight between its neighbours would leave a fan
 * a flat triangle).
 */
export function triangulate(ring: number[], at: (k: number) => Float64Array): [number, number, number][] {
  const n = ring.length;
  if (n === 3) return [[ring[0]!, ring[1]!, ring[2]!]];
  // Newell's normal, and the plane's two axes: the coordinates the normal is least along.
  const nrm = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const p = at(ring[i]!), q = at(ring[(i + 1) % n]!);
    nrm[0]! += (p[1]! - q[1]!) * (p[2]! + q[2]!);
    nrm[1]! += (p[2]! - q[2]!) * (p[0]! + q[0]!);
    nrm[2]! += (p[0]! - q[0]!) * (p[1]! + q[1]!);
  }
  const drop = Math.abs(nrm[0]!) >= Math.abs(nrm[1]!) && Math.abs(nrm[0]!) >= Math.abs(nrm[2]!) ? 0
    : Math.abs(nrm[1]!) >= Math.abs(nrm[2]!) ? 1 : 2;
  const [u, w] = [[1, 2], [2, 0], [0, 1]][drop]!;
  // (Projected so the polygon turns counter-clockwise: its normal's sign along the dropped axis.)
  const sign = nrm[drop]! < 0 ? -1 : 1;
  const xy = ring.map((k) => { const p = at(k); return [p[u!]!, sign * p[w!]!] as const; });
  const cross = (a: number, b: number, c: number) => (xy[b]![0] - xy[a]![0]) * (xy[c]![1] - xy[a]![1])
    - (xy[b]![1] - xy[a]![1]) * (xy[c]![0] - xy[a]![0]);
  let convex = true;
  for (let i = 0; i < n && convex; i++) if (cross(i, (i + 1) % n, (i + 2) % n) <= 0) convex = false;
  const out: [number, number, number][] = [];
  if (convex) {
    for (let i = 1; i + 1 < n; i++) out.push([ring[0]!, ring[i]!, ring[i + 1]!]);
    return out;
  }
  // Ear clipping on a ring of the vertices left, resuming where the last ear was cut: about n^2 steps for n
  // vertices, as each ear test looks at the reflex vertices left.
  const prev = new Int32Array(n), next = new Int32Array(n);
  for (let k = 0; k < n; k++) { prev[k] = (k + n - 1) % n; next[k] = (k + 1) % n; }
  const inside = (p: number, a: number, b: number, c: number) => cross(a, b, p) >= 0 && cross(b, c, p) >= 0
    && cross(c, a, p) >= 0;
  const ear = (a: number, b: number, c: number) => {
    if (cross(a, b, c) <= 0) return false;
    for (let p = next[c]!; p !== a; p = next[p]!) {
      if (cross(prev[p]!, p, next[p]!) <= 0 && inside(p, a, b, c)) return false;
    }
    return true;
  };
  let m = n, b = 0, misses = 0;
  while (m > 3 && misses < m) {
    const a = prev[b]!, c = next[b]!;
    if (ear(a, b, c)) {
      out.push([ring[a]!, ring[b]!, ring[c]!]);
      next[a] = c;
      prev[c] = a;
      m--;
      b = a;
      misses = 0;
    } else {
      b = c;
      misses++;
    }
  }
  // (No ear left: a polygon that crosses itself, or is flat; the rest fanned.)
  for (let k = next[b]!; next[k]! !== b; k = next[k]!) out.push([ring[b]!, ring[k]!, ring[next[k]!]!]);
  return out;
}

/**
 * Reads an MTL file's materials into `defined` (a name's first definition kept): `Kd` its colour (default grey),
 * `d` its opacity, else 1 - `Tr`. Returns whether it names a texture (`map_` statements, `bump`, `disp`, `decal`,
 * `refl`).
 */
function readMtl(bytes: Uint8Array, file: string,
  defined: Map<string, { color: Vec3; opacity: number; file: string }>,
  problem: (k: Problem, line: number) => void): boolean {
  let textures = false;
  let m: { color: Vec3; opacity: number; file: string } | undefined;
  let fromD = false;
  const statements = new Statements(bytes);
  for (const { words, line } of statements) {
    const key = statements.text(words[0]!);
    const nums = () => words.slice(1).map((w) => numberText(bytes, w[0], w[1]));
    if (key === 'newmtl') {
      const name = words.slice(1).map((w) => statements.text(w)).join(' ');
      m = { color: [0.8, 0.8, 0.8], opacity: 1, file };
      fromD = false;
      if (!defined.has(name)) defined.set(name, m);
    } else if (key === 'Kd' && m) {
      const x = nums();
      if (x.length < 3 || x.slice(0, 3).some(Number.isNaN)) problem('number', line);
      else m.color = [x[0]!, x[1]!, x[2]!];
    } else if ((key === 'd' || key === 'Tr') && m) {
      const x = nums()[0];
      if (x === undefined || Number.isNaN(x)) problem('number', line);
      else if (key === 'd') { m.opacity = x; fromD = true; } else if (!fromD) m.opacity = 1 - x;
    } else if (key.startsWith('map_') || key === 'bump' || key === 'disp' || key === 'decal' || key === 'refl') {
      textures = true;
    }
  }
  return textures;
}

const DECODER = new TextDecoder();

/**
 * A text's statements: each line's words (byte ranges), a line ending in `\` joined to the next, `#` to the line's end
 * a comment, blank lines skipped. Words are only made strings when asked (`text`), one at a time.
 */
class Statements {
  private readonly bytes: Uint8Array;
  constructor(bytes: Uint8Array) { this.bytes = bytes; }

  text(w: [number, number]): string {
    return DECODER.decode(this.bytes.subarray(w[0], w[1]));
  }

  *[Symbol.iterator](): Generator<{ words: [number, number][]; line: number }> {
    const b = this.bytes;
    let i = 0, line = 1;
    while (i < b.length) {
      const words: [number, number][] = [];
      const first = line;
      for (;;) {
        while (i < b.length && (b[i] === 32 || b[i] === 9 || b[i] === 13)) i++;
        if (i >= b.length || b[i] === 10) { i++; line++; break; }
        if (b[i] === 35) { while (i < b.length && b[i] !== 10) i++; continue; }
        // (A backslash ending the line joins the next.)
        if (b[i] === 92) {
          let j = i + 1;
          while (j < b.length && (b[j] === 32 || b[j] === 9 || b[j] === 13)) j++;
          if (j >= b.length || b[j] === 10) { i = j + 1; line++; continue; }
        }
        const s = i;
        while (i < b.length && b[i] !== 32 && b[i] !== 9 && b[i] !== 13 && b[i] !== 10) i++;
        words.push([s, i]);
      }
      if (words.length) yield { words, line: first };
    }
  }
}
