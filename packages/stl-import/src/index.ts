// STL, binary or ASCII, to the scene model (the package's README.md): one root part, its triangles from the file's
// facets, welded where corners are at one position, faces and normals as cad-scene's buildMesh makes them (each ASCII
// `solid` a face; a binary file one face).
//
//   which encoding: binary when the size is 84 + 50 n bytes for the count n in its header (some binary files start
//     with `solid` too, so the size decides first), else ASCII when it starts with `solid`, else binary for the
//     facets its size holds, said.
//   scale: read from the bytes in one pass, without a string of the file (an ASCII STL of a large part is past V8's
//     longest string), the weld through cad-scene's KeyIndex, the arrays typed and grown by doubling.
//   units and axes: STL states neither; `unit` and `up` say them.

import { boundScene, buildMesh, coded, dropSourceDegenerate, giveMeshIds, giveSceneIds, identity, KeyIndex, numberText,
  thinSourceMeshes, type Diagnostic, type DiagnosticCode, type DiagnosticData, type Mat4, type Part,
  type Scene } from '@ncotb/cad-scene';

/** How `importStl` reads a file; every option has a default. */
export interface StlImportOptions {
  /** The part's name where the file has none (a binary file, or ASCII `solid` without one): the file's name. */
  name?: string;
  /** Millimetres per the file's unit. Default 1. */
  unit?: number;
  /** The file's up axis: 'z' (the scene's), or 'y' (turned to the scene's Z up). Default 'z'. */
  up?: 'z' | 'y';
  /** Edges between triangles whose normals differ by more than this (radians) shade sharp. Default 30 degrees. */
  creaseAngle?: number;
  /**
   * Drop triangles with two corners at one position (cad-scene's dropSourceDegenerate), with an info diagnostic.
   * Default true; false keeps every facet the file gives.
   */
  dropDegenerate?: boolean;
  /**
   * The file's meshes' normals as oct16 (cad-scene's thinSourceMeshes, which also narrows their indices to 16 bits
   * where they fit, keeping their order and positions). Default true; false keeps the normals' floats.
   */
  octNormals?: boolean;
}

/** What `importStl` read. */
export interface StlImport {
  /** The scene, in millimetres: one root part, or none where the file can't be read. */
  scene: Scene;
  /** The problems found, the scene's own `diagnostics` (the same array). */
  diagnostics: Diagnostic[];
}

/** The default `creaseAngle`: 30 degrees, in radians. */
export const DEFAULT_CREASE_ANGLE = Math.PI / 6;
/** The file's Y up turned to the scene's Z up: (x, y, z) -> (x, -z, y). */
const Y_UP: Mat4 = Float64Array.of(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1);

/** Reads an STL file. Problems in the file are diagnostics. */
export function importStl(input: Uint8Array, opts: StlImportOptions = {}): StlImport {
  const diagnostics: Diagnostic[] = [];
  const scene: Scene = { unit: 'millimetre', components: [], roots: [], parts: [], materials: [], layers: [],
    overrides: [], properties: { format: 'stl' }, diagnostics };
  const say = <C extends DiagnosticCode>(severity: 'error' | 'warning', code: C, data: DiagnosticData[C]) =>
    diagnostics.push(coded(severity, code, data));

  const soup = new Soup();
  let name: string | undefined;
  const binary = binaryFacets(input);
  if (binary !== undefined && binary.facets * 50 + 84 === input.length) readBinary(input, binary.facets, soup, say);
  else if (startsWithSolid(input)) name = readAscii(input, soup, say);
  else if (binary !== undefined) {
    const facets = Math.floor((input.length - 84) / 50);
    say('warning', 'import.stlSize', { count: binary.facets, facets, extraBytes: input.length - 84 - 50 * facets });
    readBinary(input, facets, soup, say);
  } else {
    say('error', 'import.notStl', { size: input.length });
    return { scene, diagnostics };
  }

  const unit = opts.unit ?? 1;
  const { mesh } = buildMesh(soup.raw(), opts.creaseAngle ?? DEFAULT_CREASE_ANGLE, unit);
  const part: Part = { name: name || opts.name || 'stl', sources: [{ format: 'stl', id: 0 }], properties: {},
    origin: [...mesh.origin], meshesFromFile: [Object.assign(mesh, { provenance: 'file' as const })] };
  scene.parts.push(part);
  scene.rootParts = [{ part: 0, transform: opts.up === 'y' ? Float64Array.from(Y_UP) : identity() }];
  if (opts.unit !== undefined) scene.sourceUnit = unit;
  if (opts.up === 'y') scene.fileAxes = Float64Array.from(Y_UP);
  if (opts.dropDegenerate ?? true) dropSourceDegenerate(scene);
  thinSourceMeshes(scene, { octNormals: opts.octNormals ?? true });
  boundScene(scene);
  giveSceneIds(scene);
  giveMeshIds(scene);
  return { scene, diagnostics };
}

/** A binary header's facet count, where the input is long enough to have one. */
function binaryFacets(input: Uint8Array): { facets: number } | undefined {
  if (input.length < 84) return undefined;
  return { facets: new DataView(input.buffer, input.byteOffset, input.byteLength).getUint32(80, true) };
}

const SOLID = [115, 111, 108, 105, 100];

/** Whether the input starts with `solid`, after any whitespace. */
function startsWithSolid(input: Uint8Array): boolean {
  let i = 0;
  while (i < input.length && isSpace(input[i]!)) i++;
  return SOLID.every((c, k) => input[i + k] === c);
}

const isSpace = (c: number) => c === 32 || (c >= 9 && c <= 13);

/** Facets' corners welded by their exact position, each facet's triangles with its property. */
class Soup {
  vertices = new Float64Array(3 * 1024);
  triangles = new Uint32Array(3 * 1024);
  properties = new Uint32Array(1024);
  nv = 0;
  nt = 0;
  private index = new KeyIndex(6);
  private bits = new Float64Array(1);
  private words = new Uint32Array(this.bits.buffer);
  private key = new Uint32Array(6);

  /** The vertex at (x, y, z): the one already there at that position, else a new one. */
  vertex(x: number, y: number, z: number): number {
    const p = [x, y, z];
    for (let k = 0; k < 3; k++) {
      // (-0 and 0 are one position.)
      this.bits[0] = p[k]! === 0 ? 0 : p[k]!;
      this.key[2 * k] = this.words[0]!;
      this.key[2 * k + 1] = this.words[1]!;
    }
    const q = this.key;
    const v = this.index.add(q[0]!, q[1]!, q[2]!, q[3]!, q[4]!, q[5]!);
    if (v === this.nv) {
      if (3 * v === this.vertices.length) this.vertices = grow(this.vertices);
      this.vertices[3 * v] = x;
      this.vertices[3 * v + 1] = y;
      this.vertices[3 * v + 2] = z;
      this.nv++;
    }
    return v;
  }

  triangle(a: number, b: number, c: number, property: number): void {
    if (3 * this.nt === this.triangles.length) {
      this.triangles = grow(this.triangles);
      this.properties = grow(this.properties);
    }
    this.triangles.set([a, b, c], 3 * this.nt);
    this.properties[this.nt++] = property;
  }

  raw() {
    return { vertices: this.vertices.subarray(0, 3 * this.nv), triangles: this.triangles.subarray(0, 3 * this.nt),
      properties: this.properties.subarray(0, this.nt) };
  }
}

function grow<T extends Float64Array | Uint32Array>(a: T): T {
  const b = new (a.constructor as new (n: number) => T)(2 * a.length);
  b.set(a);
  return b;
}

function readBinary(input: Uint8Array, facets: number, soup: Soup, say: Say): void {
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const corner = [0, 0, 0];
  let attributed = 0, first = -1;
  for (let f = 0; f < facets; f++) {
    // (Each facet: its normal, 12 bytes, unused: normals are made from the triangles; three corners; 2 attribute
    // bytes, not read.)
    const at = 84 + 50 * f + 12;
    if (view.getUint16(at + 36, true) !== 0) {
      if (attributed++ === 0) first = f;
    }
    for (let k = 0; k < 3; k++) {
      const o = at + 12 * k;
      corner[k] = soup.vertex(view.getFloat32(o, true), view.getFloat32(o + 4, true), view.getFloat32(o + 8, true));
    }
    soup.triangle(corner[0]!, corner[1]!, corner[2]!, 0);
  }
  if (attributed) say('warning', 'import.stlAttributes', { facets: attributed, first });
}

type Say = <C extends DiagnosticCode>(severity: 'error' | 'warning', code: C, data: DiagnosticData[C]) => void;

/**
 * Reads ASCII STL into the soup, each `solid` a property (a face), a facet of more than three vertices fanned from
 * its first. Returns the first solid's name. Words are compared as bytes and only numbers made strings, one at a time.
 */
function readAscii(input: Uint8Array, soup: Soup, say: Say): string | undefined {
  const problems = new Map<'facet' | 'number' | 'token' | 'end', { count: number; line: number }>();
  let line = 1, i = 0;
  const problem = (k: 'facet' | 'number' | 'token' | 'end') => {
    const p = problems.get(k);
    if (p) p.count++;
    else problems.set(k, { count: 1, line });
  };
  /** The next word: its start and end, or undefined at the end. */
  const word = (): [number, number] | undefined => {
    while (i < input.length && isSpace(input[i]!)) { if (input[i] === 10) line++; i++; }
    if (i >= input.length) return undefined;
    const s = i;
    while (i < input.length && !isSpace(input[i]!)) i++;
    return [s, i];
  };
  /** The rest of the line, trimmed, as text (a solid's name). */
  const rest = (): string => {
    const s = i;
    while (i < input.length && input[i] !== 10 && input[i] !== 13) i++;
    return new TextDecoder().decode(input.subarray(s, i)).trim();
  };
  const is = (w: [number, number], text: string) => w[1] - w[0] === text.length
    && [...text].every((c, k) => input[w[0] + k] === c.charCodeAt(0));
  const number = (w: [number, number]): number => numberText(input, w[0], w[1]);

  let first: string | undefined;
  let solid = -1, inSolid = false;
  let corners: number[] = [], bad = false, inFacet = false;
  const endFacet = () => {
    if (!bad && corners.length >= 3) {
      for (let k = 1; k + 1 < corners.length; k++) soup.triangle(corners[0]!, corners[k]!, corners[k + 1]!, solid);
    } else if (!bad) problem('facet');
    corners = [];
    bad = false;
    inFacet = false;
  };
  for (let w = word(); w; w = word()) {
    if (is(w, 'solid')) {
      if (inSolid) problem('end');
      solid++;
      inSolid = true;
      const n = rest();
      if (first === undefined) first = n;
    } else if (is(w, 'endsolid')) {
      if (inFacet) endFacet();
      inSolid = false;
      rest();
    } else if (is(w, 'facet')) {
      if (inFacet) endFacet();
      inFacet = true;
      // (Its normal, unused, is the rest of the line.)
      rest();
    } else if (is(w, 'vertex')) {
      const x = number(word() ?? [i, i]), y = number(word() ?? [i, i]), z = number(word() ?? [i, i]);
      if (Number.isNaN(x) || Number.isNaN(y) || Number.isNaN(z)) {
        if (!bad) problem('number');
        bad = true;
      } else corners.push(soup.vertex(x, y, z));
    } else if (is(w, 'endfacet')) {
      endFacet();
    } else if (!(is(w, 'outer') || is(w, 'loop') || is(w, 'endloop'))) problem('token');
  }
  if (inFacet) endFacet();
  if (inSolid) problem('end');
  for (const [k, p] of problems) say('warning', 'import.stlText', { problem: k, count: p.count, line: p.line });
  return first;
}
