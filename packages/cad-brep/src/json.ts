// A B-rep as JSON: every row decoded (types.ts), for tests, debugging and dumps. brepFromJson(brepToJson(d)) gives
// d's bytes again; through JSON text, the same values but for the sign of zero (JSON writes -0 as 0). Not an exchange
// format: brepFromJson throws on what the builder refuses.

import { BrepBuilder } from './builder.ts';
import { type BrepData, rowCount } from './data.ts';
import * as decode from './decode.ts';
import type { Body, Copy, Curve, Edge, Face, Item, PartInfo, Shell, Surface, Vertex } from './types.ts';

/** A model as JSON: its part's values and every table's rows, decoded, in row order (references are row indices). */
export interface BrepJson extends PartInfo {
  /** Always 'cad-brep'. */
  format: 'cad-brep';
  /** The curve rows. */
  curves: Curve[];
  /** The surface rows. */
  surfaces: Surface[];
  /** The vertex rows. */
  vertices: Vertex[];
  /** The edge rows. */
  edges: Edge[];
  /** The face rows, each with its loops and their coedges. */
  faces: Face[];
  /** The shell rows. */
  shells: Shell[];
  /** The body rows. */
  bodies: Body[];
  /** The item rows: the part's roots. */
  items: Item[];
  /** Baked copies' fresh ids; absent where there are none. */
  copies?: Copy[];
}

/** A model's rows as JSON, in its canonical forms. */
export function brepToJson(d: BrepData): BrepJson {
  const all = <T>(table: Parameters<typeof rowCount>[1], f: (d: BrepData, k: number) => T) =>
    Array.from({ length: rowCount(d, table) }, (_, k) => f(d, k));
  return { format: 'cad-brep', ...decode.part(d), curves: all('curve', decode.curve),
    surfaces: all('surface', decode.surface), vertices: all('vertex', decode.vertex), edges: all('edge', decode.edge),
    faces: all('face', decode.face), shells: all('shell', decode.shell), bodies: all('body', decode.body),
    items: all('item', decode.item), ...(rowCount(d, 'copy') ? { copies: all('copy', decode.copy) } : {}) };
}

/**
 * The model a BrepJson describes, built again (BrepBuilder): `brepFromJson(brepToJson(d))` has d's bytes.
 * @throws TypeError where `format` isn't 'cad-brep', and whatever the builder throws on rows it refuses.
 */
export function brepFromJson(j: BrepJson): BrepData {
  if (j.format !== 'cad-brep') throw new TypeError(`format ${JSON.stringify(j.format)}, not cad-brep`);
  const b = new BrepBuilder({ ...j.uncertainty === undefined ? {} : { uncertainty: j.uncertainty },
    ...j.nextId === undefined ? {} : { nextId: j.nextId } });
  for (const c of j.curves) b.addCurve(c);
  for (const s of j.surfaces) b.addSurface(s);
  for (const v of j.vertices) b.addVertex(v);
  for (const e of j.edges) b.addEdge(e);
  for (const f of j.faces) b.addFace(f);
  for (const s of j.shells) b.addShell(s);
  for (const x of j.bodies) b.addBody(x);
  for (const i of j.items) b.addItem(i);
  for (const c of j.copies ?? []) b.addCopy(c);
  return b.finish();
}
