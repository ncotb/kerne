// The operations the scene tree's actions make (ui.ts): each as the line an insert takes, from what its dialog
// holds, by kerne-optree's own encoder and checked by its reader. No DOM here.

import { decode, encode, isProblem, KEY_ORDER, placementOf, printStatement, refOf, word, type OperationParams,
  type OperationType, type Placement, type Ref, type Stretch, type Under } from '@ncotb/kerne-optree/text';

/** A placement as a dialog's numbers hold it: where the origin goes (mm) and a turn, an axis and degrees (0: none). */
export interface PlacementChoice {
  x: number;
  y: number;
  z: number;
  axisX: number;
  axisY: number;
  axisZ: number;
  angle: number;
}

/** No move at all, its axis z. */
export const NO_PLACEMENT: Readonly<PlacementChoice> = { x: 0, y: 0, z: 0, axisX: 0, axisY: 0, axisZ: 1, angle: 0 };

/** A rigid matrix (16 numbers, column-major) as a dialog's numbers: a matrix with no turn keeps the z axis. */
export function placementChoice(m: ArrayLike<number>): PlacementChoice {
  const p = placementOf(m);
  return { x: p.t[0], y: p.t[1], z: p.t[2], axisX: p.r ? p.r[0] : 0, axisY: p.r ? p.r[1] : 0,
    axisZ: p.r ? p.r[2] : 1, angle: p.r ? p.r[3] : 0 };
}

/**
 * Where a node stays as it is in the world once it is under another: its place in `under`'s frame, both given as
 * rigid matrices to one frame (16 numbers, column-major).
 */
export function keptPlace(under: ArrayLike<number>, node: ArrayLike<number>): PlacementChoice {
  // (A rigid matrix's inverse: its turn transposed, its move turned back.)
  const u = under, out = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    const v = [node[4 * c]! - (c === 3 ? u[12]! : 0), node[4 * c + 1]! - (c === 3 ? u[13]! : 0),
      node[4 * c + 2]! - (c === 3 ? u[14]! : 0)];
    for (let r = 0; r < 3; r++) out[4 * c + r] = u[4 * r]! * v[0]! + u[4 * r + 1]! * v[1]! + u[4 * r + 2]! * v[2]!;
  }
  out[15] = 1;
  return placementChoice(out);
}

/**
 * Ids for the operations of a text to insert, none of them `taken` (the tree's operations' ids): an insert numbers
 * a text's operations anew and points the text's references to them along, so a text's id that is also an
 * operation of the tree the text refers to would have that reference pointed at the new operation.
 */
export function unusedIds(taken: ReadonlySet<string>, count: number): string[] {
  const out: string[] = [];
  for (let n = 0; out.length < count; n++) if (!taken.has(`n${n}`)) out.push(`n${n}`);
  return out;
}

/** An action of the scene tree, with names as text (`a1.3`; `under` empty: the root). */
export type SceneOp =
  | { type: 'rename'; node: string; name: string }
  | { type: 'remove'; node: string }
  | { type: 'instantiate'; of: string; under: string; at: PlacementChoice; name: string }
  | { type: 'move'; node: string; at: PlacementChoice }
  | { type: 'reparent'; node: string; under: string; at: PlacementChoice }
  /** A placement pointed at another definition (`to`). */
  | { type: 'retarget'; node: string; to: string }
  /** An empty component, placed nowhere. */
  | { type: 'component'; name: string }
  /** A part's copy mirrored in the plane across an axis, or scaled along each; `to`: the part references switched. */
  | { type: 'stretch'; part: string; mirror?: 'x' | 'y' | 'z'; scale?: [number, number, number]; to: string[] };

/**
 * The line an action makes (its operation's id `id`: an insert numbers it), or where it is no operation (`at`: the
 * value at fault, as the reader names it: `node`, `of`, `under`, `t`, `r`, `name`, `scale`, `to`).
 */
export function opLine(op: SceneOp, id = 'a'): { line: string } | { at: string } {
  const fault = { at: '' };
  const ref = (text: string, at: string): Ref => {
    const r = refOf(text.trim());
    if (!r) fault.at ||= at;
    return r ?? { operation: '', number: 0 };
  };
  const under = (text: string): Under => (text.trim() ? ref(text, 'under') : 'root');
  const placed = (c: PlacementChoice): Placement => {
    if (![c.x, c.y, c.z].every(Number.isFinite)) fault.at ||= 't';
    if (![c.axisX, c.axisY, c.axisZ, c.angle].every(Number.isFinite)) fault.at ||= 'r';
    return { t: [c.x, c.y, c.z], ...(c.angle !== 0 ? { r: [c.axisX, c.axisY, c.axisZ, c.angle] as [number, number,
      number, number] } : {}) };
  };
  let params: OperationParams[OperationType];
  if (op.type === 'rename') {
    if (!op.name.trim()) fault.at ||= 'name';
    params = { node: ref(op.node, 'node'), name: op.name.trim() };
  } else if (op.type === 'remove') params = { node: ref(op.node, 'node') };
  else if (op.type === 'instantiate') {
    params = { of: ref(op.of, 'of'), under: under(op.under), placement: placed(op.at),
      ...(op.name.trim() ? { name: op.name.trim() } : {}) };
  } else if (op.type === 'move') params = { node: ref(op.node, 'node'), placement: placed(op.at) };
  else if (op.type === 'reparent') {
    params = { node: ref(op.node, 'node'), under: under(op.under), placement: placed(op.at) };
  } else if (op.type === 'retarget') params = { node: ref(op.node, 'node'), to: ref(op.to, 'to') };
  else if (op.type === 'component') {
    if (!op.name.trim()) fault.at ||= 'name';
    params = { name: op.name.trim() };
  } else {
    const s = op.scale;
    if (!op.mirror && !(s && s.every((x) => Number.isFinite(x) && x !== 0))) fault.at ||= 'scale';
    const stretch: Stretch = op.mirror ? { kind: 'mirror', axis: op.mirror }
      : s && s[0] === s[1] && s[1] === s[2] ? { kind: 'scale', factor: s[0] }
        : { kind: 'scales', factors: s ?? [1, 1, 1] };
    params = { part: ref(op.part, 'part'), stretch, to: op.to.map((t) => ref(t, 'to')) };
  }
  if (fault.at) return fault;
  const made = encode(id, op.type, params as never);
  // (Read back as a loaded file's line is: what the reader refuses is refused here, by its own rules.)
  const read = decode(made);
  if (isProblem(read, 'optree.badOperation')) return { at: read.data.at };
  if (!read || isProblem(read)) return { at: 'values' };
  return { line: printStatement({ suppressed: false, type: op.type, args: [word(id), ...made.args],
    named: made.named }, KEY_ORDER[op.type]) };
}

/**
 * The text a new sub-assembly's insert takes: a group named as it is, holding an empty component and its placement
 * under `under` (empty: the root). The ids are the text's own, the second line naming the first's component: an
 * insert numbers them, keeping that (`ids`: the two operations', unusedIds's). Or where it is none, as opLine says.
 */
export function subAssemblyText(name: string, under: string, at: PlacementChoice, ids: readonly string[] = ['a', 'b']):
  { text: string } | { at: string } {
  const made = opLine({ type: 'component', name }, ids[0]);
  if ('at' in made) return made;
  const placed = opLine({ type: 'instantiate', of: `${ids[0]}.1`, under, at, name: '' }, ids[1]);
  if ('at' in placed) return placed;
  const group = printStatement({ suppressed: false, type: 'group', args: [word('g'), { kind: 'string',
    text: name.trim() }], named: [] }, []);
  return { text: `${group}\n  ${made.line}\n  ${placed.line}\nend` };
}
