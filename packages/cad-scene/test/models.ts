// B-rep models for the scene's tests, where only telling parts apart matters: one point item, its x the tag a fake
// backend reads back from a request (tagOf); and, where a test needs faces (outlines), unit squares.

import { BrepBuilder, type BrepData, openBrep } from '@ncotb/cad-brep';

/**
 * A model tagged `tag`, with a face for each id in `faces`: face f the unit square from (2f, 0, 0) to (2f + 1, 1, 0),
 * four line edges, all in one open shell.
 */
export function tagged(tag = 0, faces: readonly number[] = []): BrepData {
  const b = new BrepBuilder();
  b.addItem({ kind: 'point', point: [tag, 0, 0] });
  if (!faces.length) return untagged(b.finish());
  const plane = b.addSurface({ kind: 'plane', position: { origin: [0, 0, 0], axis: [0, 0, 1], xDir: [1, 0, 0] } });
  const uses = faces.map((id) => {
    const corners = [[2 * id, 0, 0], [2 * id + 1, 0, 0], [2 * id + 1, 1, 0], [2 * id, 1, 0]];
    const vs = corners.map((point) => b.addVertex({ point }));
    const coedges = corners.map((p, k) => {
      const direction = corners[(k + 1) % 4]!.map((x, j) => x - p[j]!);
      const line = b.addCurve({ kind: 'line', point: p, direction, magnitude: 1 });
      const edge = b.addEdge({ curve: line, start: vs[k]!, end: vs[(k + 1) % 4]!, sameSense: true });
      return { edge, orientation: 'forward' as const };
    });
    const face = b.addFace({ surface: plane, sameSense: true, id,
      loops: [{ kind: 'edge', bound: 'outer', sense: true, coedges }] });
    return { face, sense: true };
  });
  const shell = b.addShell({ kind: 'open', faces: uses });
  b.addItem({ kind: 'body', ref: b.addBody({ kind: 'sheet', members: [{ ref: shell, sense: true }] }) });
  return untagged(b.finish());
}

/**
 * The model with its tag's point item without an id, as the builder never leaves one: no backend is asked for an item
 * without an id (cad-scene's missingWires), so the fakes needn't mesh the tag.
 */
function untagged(d: BrepData): BrepData {
  const out = openBrep(d.buffer.slice(0));
  out.item.id[0] = 0;
  return out;
}

/** The tag of the model a `cad-brep` request carries. */
export const tagOf = (data: Uint8Array): number => openBrep(data).pool.itemReal[0]!;
