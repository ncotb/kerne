// What healPart says each fix did: its diagnostics, built from the fixes' results (the wording is cad-scene's, by
// code). Apart from healPart so each can be checked from a result made by hand.
import type { BrepData } from '@ncotb/cad-brep';
import { coded, type Diagnostic, type Row, type SourceId } from '@ncotb/cad-scene';
import type { CoincidentResult } from './fix/coincident.ts';
import type { CloseResult } from './fix/close.ts';
import type { CollapseResult } from './fix/collapse.ts';
import type { JoinResult } from './fix/join.ts';
import type { TrimResult } from './fix/overshoot.ts';
import type { CornerResult } from './fix/corner.ts';
import type { BoundsResult, SenseResult } from './fix/sense.ts';
import { type faceSenses, type HeldLoop, type loopTurns, type ShellVerdict } from './fix/shells.ts';
import type { SideResult } from './fix/side.ts';
import type { SliverResult } from './fix/sliver.ts';
import type { FlatResult } from './fix/flat.ts';
import type { FinResult } from './fix/fin.ts';
import type { RebuildResult } from './fix/rebuild.ts';
import type { SewResult } from './fix/sew.ts';
import type { SplitResult } from './fix/split.ts';
import type { SurfaceResult } from './fix/surface.ts';
import { MIN_FIT, type Tight } from './fix/tight.ts';
import type { TouchResult } from './fix/touch.ts';

/** loopsReversed's loops reversed (rows of `d`, before the reversal), by face. */
export function loopsReversedSaid(d: BrepData, lr: { faces: readonly number[]; loops: readonly number[] },
  diagnostics: Diagnostic[]): void {
  diagnostics.push(coded('warning', 'heal.loopsReversed', {
    faces: lr.faces.map((f): Row => ({ id: d.face.id[f]!, row: f })),
    loops: lr.loops.map((l): Row => ({ id: d.loop.id[l]!, row: l })) }));
}

/** loopsReversed's picks held by their winding (rows of `d`). */
export function loopsHeldSaid(d: BrepData, held: readonly HeldLoop[], diagnostics: Diagnostic[]): void {
  if (!held.length) return;
  const row = (t: 'face' | 'loop', r: number): Row => ({ id: (t === 'face' ? d.face.id : d.loop.id)[r]!, row: r });
  diagnostics.push(coded('info', 'heal.loopsHeld', { loops: held.map((x) => ({ face: row('face', x.face),
    loop: row('loop', x.loop), partner: row('loop', x.partner), area: x.area, partnerArea: x.partnerArea,
    bound: x.bound, why: x.why })) }));
}

/** orientShells' faces turned whole where a shell uses an edge twice the same way (rows of `d`, before the turn),
 * and the shells it left. */
export function loopsTurnedSaid(d: BrepData, lt: ReturnType<typeof loopTurns>, diagnostics: Diagnostic[]): void {
  const sid = (s: number): Row => ({ id: d.shell.id[s]!, row: s });
  const turned = [...lt.turn.values()].flat();
  if (turned.length) {
    diagnostics.push(coded('warning', 'heal.facesTurned', { faces: turned.length,
      shells: [...lt.turn.keys()].map(sid) }));
  }
  for (const x of lt.left) diagnostics.push(coded('info', 'heal.edgeTwiceLeft', { shell: sid(x.shell), why: x.why }));
}

/** orientShells' faces whose loops run against their sense: those flipped (a warning), or those left, by why (an
 * info each). */
export function sensesSaid(d: BrepData, fs: ReturnType<typeof faceSenses>, diagnostics: Diagnostic[],
  which: 'flipped' | 'left'): void {
  const fid = (f: number): Row => ({ id: d.face.id[f]!, row: f });
  if (which === 'flipped') {
    const flipped = [...fs.inClosed, ...fs.inSheets];
    if (flipped.length) {
      diagnostics.push(coded('warning', 'heal.sensesFlipped', { faces: flipped.map(fid), inClosed: fs.inClosed.length,
        inSheets: fs.inSheets.length }));
    }
    return;
  }
  for (const why of ['alone', 'refused', 'unconfirmed', 'disputed'] as const) {
    if (fs[why].length) diagnostics.push(coded('info', 'heal.sensesLeft', { faces: fs[why].map(fid), why }));
  }
}

/** orientShells' shells turned, each with what decided and its volume as built. */
export function shellsTurnedSaid(d: BrepData, wrong: ShellVerdict[], diagnostics: Diagnostic[]): void {
  diagnostics.push(coded('warning', 'heal.shellsTurned', { shells: wrong.map((x) => ({
    shell: { id: d.shell.id[x.shell]!, row: x.shell }, by: x.by!, volume: x.volume.volume })) }));
}

/** pcurveTight's faces said: those caught (a warning, the fits they take), those it couldn't keep (an info). */
export function tightSaid(d: BrepData, t: Tight, fit: number, diagnostics: Diagnostic[]): void {
  const name = (f: number): Row => ({ id: d.face.id[f]!, row: f });
  const caught = [...t.fit.keys()];
  if (caught.length) {
    diagnostics.push(coded('warning', 'heal.tightCaught', { faces: caught.map(name), fit,
      tightest: [...t.fit.values()].reduce((a, b) => Math.min(a, b), Infinity) }));
  }
  if (t.left.length) diagnostics.push(coded('info', 'heal.tightLeft', { faces: t.left.map(name), fit: MIN_FIT }));
}


/** trimOvershoot's diagnostic: a warning with the trims' count, the largest move and the tolerances it left. */
export function overshootSaid(r: TrimResult, diagnostics: Diagnostic[]): void {
  diagnostics.push(coded('warning', 'heal.trimOvershoot', { trimmed: r.trimmed.map((t) => ({ face: t.face,
    edges: [t.edges[0], t.edges[1]], vertex: t.vertex, moved: t.moved, tails: [t.tails[0], t.tails[1]],
    tolBefore: t.tolBefore, tolAfter: t.tolAfter })), dropped: r.dropped.length }));
}

/** cornerSplit's diagnostic: a warning with each vertex split, its faces and edges, the new edge, the tolerances. */
export function cornerSaid(r: CornerResult, diagnostics: Diagnostic[]): void {
  diagnostics.push(coded('warning', 'heal.cornerSplit', { split: r.split.map((x) => ({ vertex: x.vertex,
    faces: [...x.faces], edges: [...x.edges], moved: [...x.moved], tails: [...x.tails], length: x.length,
    offFaces: x.offFaces, tolerance: x.tolerance, tolBefore: x.tolBefore, tolAfter: [...x.tolAfter] })),
  dropped: r.pcurvesDropped }));
}

/**
 * looseSide's diagnostics: a warning with the faces whose loops were reversed by their neighbours' side, one with those
 * reversed for running against their sense, an info with those no neighbour decided (left as their loops have them).
 */
export function looseSaid(d: BrepData, r: SideResult, diagnostics: Diagnostic[]): void {
  const name = (f: number): Row => ({ id: d.face.id[f]!, row: f });
  const against = new Set(r.againstSense), byNeighbours = r.reversed.filter((f) => !against.has(f));
  if (byNeighbours.length) {
    diagnostics.push(coded('warning', 'heal.looseSide', { faces: byNeighbours.map(name), how: 'byNeighbours' }));
  }
  if (r.againstSense.length) {
    diagnostics.push(coded('warning', 'heal.looseSide', { faces: r.againstSense.map(name), how: 'againstSense' }));
  }
  if (r.undecided.length) {
    diagnostics.push(coded('info', 'heal.looseSide', { faces: r.undecided.map(name), how: 'undecided' }));
  }
}

/** vertexSplit's diagnostic: a warning with the vertices split, each with its new vertices' distance. */
export function splitSaid(r: SplitResult, diagnostics: Diagnostic[]): void {
  diagnostics.push(coded('warning', 'heal.vertexSplit', { split: r.split.map((s) => ({ vertex: s.vertex,
    added: s.added, distance: s.distance, tolerance: s.tolerance, edges: [...s.edges] })) }));
}

/**
 * edgeSew's diagnostic: a warning with the pairs sewn, the bodies joined and made, the shells re-formed, closed and the
 * bodies made solids, and the edges left (several candidates, or vertices that would spread past their tolerances).
 */
export function sewSaid(r: SewResult, diagnostics: Diagnostic[]): void {
  diagnostics.push(coded('warning', 'heal.edgeSew', { sewn: r.sewn.map((x) => ({ edge: x.edge, other: x.other,
    gap: x.gap, tolerance: x.tolerance })), unsewn: [...r.unsewn], apart: r.apart.map((x) => [x[0], x[1]]),
    joined: r.joined.map((x) => ({ body: x.body, bodies: [...x.bodies] })), made: r.made.map((x) => [...x]),
    shells: r.shells, closed: r.closed, solids: r.solids }));
}

/** surfaceFace's diagnostic: a warning with the surfaces made faces and the faces made of them (ids, paired). */
export function surfaceSaid(r: SurfaceResult, diagnostics: Diagnostic[]): void {
  diagnostics.push(coded('warning', 'heal.surfaceFace', { surfaces: [...r.surfaces], faces: [...r.faces] }));
}

/** vertexOnEdge's diagnostic: a warning with the edges split and the vertices merged, each with its gap. */
export function touchSaid(r: TouchResult, diagnostics: Diagnostic[]): void {
  diagnostics.push(coded('warning', 'heal.vertexOnEdge', { touched: r.touched.map((t) => ({ kind: t.kind,
    face: t.face, other: t.other, vertex: t.vertex, gap: t.gap })), pcurvesDropped: r.pcurvesDropped }));
}

/** poleClose's diagnostic: a warning with the faces closed through their pole. */
export function closeSaid(r: CloseResult, diagnostics: Diagnostic[]): void {
  diagnostics.push(coded('warning', 'heal.poleClose', { closed: r.closed.map((c) => ({ face: c.face, edge: c.edge,
    distances: [c.distances[0], c.distances[1]], offSurface: [...c.offSurface], tolerance: c.tolerance })) }));
}

/** poleEdgeDrop's diagnostic: a warning with the edges dropped, their lengths, the faces removed. */
export function poleEdgesSaid(r: CollapseResult, diagnostics: Diagnostic[]): void {
  diagnostics.push(coded('warning', 'heal.poleEdgeDrop', { dropped: r.collapsed.map((c) => ({ edge: c.edge,
    length: c.length })), vertices: r.vertices, removed: [...r.removed] }));
}

/** shortEdgeCollapse's diagnostic: a warning with the edges collapsed, their lengths, the faces removed. */
export function collapseSaid(r: CollapseResult, diagnostics: Diagnostic[]): void {
  diagnostics.push(coded('warning', 'heal.shortEdgeCollapse', { collapsed: r.collapsed.map((c) => ({ edge: c.edge,
    length: c.length })), vertices: r.vertices, removed: [...r.removed] }));
}

/**
 * loopSense's face bounds: a warning naming the faces turned and those whose loops were reversed, an info the faces
 * left (ids, rows of `d`, the model they were settled on).
 */
export function boundsSaid(d: BrepData, r: BoundsResult, diagnostics: Diagnostic[]): void {
  const fid = (f: number): Row => ({ id: d.face.id[f]!, row: f });
  if (r.turned.length + r.reversed.length) {
    diagnostics.push(coded('warning', 'heal.loopsSettled', { turned: r.turned.map(fid), reversed: r.reversed.map(fid),
      alone: r.alone.map(fid) }));
  }
  if (r.left.length) diagnostics.push(coded('info', 'heal.loopsLeft', { faces: r.left.map(fid) }));
}

/**
 * loopSense's face bounds stopped at their passes' cap while still acting: a warning naming the faces the next pass
 * would have read (marked per row of `d`), which healing the result may settle.
 */
export function boundsCappedSaid(d: BrepData, next: Uint8Array, passes: number, diagnostics: Diagnostic[]): void {
  const faces: Row[] = [];
  for (let f = 0; f < next.length; f++) if (next[f]) faces.push({ id: d.face.id[f]!, row: f });
  diagnostics.push(coded('warning', 'heal.boundsCapped', { passes, faces }));
}

/** loopSense's diagnostics: a warning per face whose loop wound, and an info per face left, with why. */
export function senseSaid(r: SenseResult, diagnostics: Diagnostic[]): void {
  for (const s of r.sensed) {
    diagnostics.push(coded('warning', 'heal.loopWound', { face: s.face, winding: s.winding, edge: s.edge }));
  }
  for (const x of r.refused) {
    diagnostics.push(coded('info', 'heal.faceLeft', { fix: 'loopSense', face: x.face, why: x.why }));
  }
}

export function joinSaid(r: JoinResult, diagnostics: Diagnostic[]): void {
  for (const j of r.joined) {
    diagnostics.push(coded('warning', 'heal.segmentJoin', { face: j.face, loops: j.loops, turned: j.turned,
      moved: j.moved, gap: j.gap, tolerance: j.tolerance }));
  }
}

/** flatPieceDrop's diagnostics: a warning per piece dropped, with its faces. */
export function flatSaid(r: FlatResult, diagnostics: Diagnostic[]): void {
  for (const p of r.pieces) {
    diagnostics.push(coded('warning', 'heal.flatPieceDropped', { faces: [...p.faces], area: p.area, volume: p.volume,
      tolerance: p.tolerance }));
  }
}

/** sliverCollapse's diagnostics: a warning per face removed, and an info per sliver left, with why. */
export function sliversSaid(r: SliverResult, diagnostics: Diagnostic[]): void {
  for (const s of r.slivers) {
    diagnostics.push(coded('warning', 'heal.sliverRemoved', { face: s.face, length: s.length, width: s.width,
      tolerance: s.tolerance, sides: [s.sides[0], s.sides[1]], ends: [...s.ends], moved: s.moved,
      grown: Number.isFinite(s.grown) ? s.grown : null }));
  }
  for (const x of r.refused) {
    diagnostics.push(coded('info', 'heal.faceLeft', { fix: 'sliverCollapse', face: x.face, why: x.why }));
  }
}

/** finDrop's diagnostics: a warning per fin dropped, an info per fin left with why. */
export function finsSaid(r: FinResult, diagnostics: Diagnostic[]): void {
  for (const x of r.fins) {
    diagnostics.push(coded('warning', 'heal.finDropped', { faces: [x.faces[0], x.faces[1]],
      root: x.root.map(([a, b]) => [a, b] as [number, number]), bands: [...x.bands], width: x.width, moved: x.moved,
      tolerance: x.tolerance }));
  }
  for (const x of r.left) {
    diagnostics.push(coded('info', 'heal.finLeft', { faces: [x.faces[0], x.faces[1]], why: x.why }));
  }
}

/** coincidentEdges' diagnostic: a warning with the merges' count, the longest stretch and largest growth, the faces
 * removed. */
export function coincidentSaid(r: CoincidentResult, part: number, diagnostics: Diagnostic[]): void {
  diagnostics.push(coded('warning', 'heal.coincidentEdges', { merged: r.merged.map((m) => ({ face: m.face,
    edges: [m.edges[0], m.edges[1]], length: m.length, distance: m.distance, tolerance: m.tolerance,
    grown: Number.isFinite(m.grown) ? m.grown : null, onImages: !!m.onImages })), removed: [...r.removed],
    pcurvesDropped: r.pcurvesDropped, part }));
}

/**
 * lineOnVertices' and curveFromFaces' diagnostics: a warning per fix that gave edges new curves, each edge with its
 * new curve's kind, how far its old curve was off its faces and the tolerance that was past.
 */
export function rebuildSaid(r: RebuildResult, diagnostics: Diagnostic[]): void {
  for (const fix of ['lineOnVertices', 'curveFromFaces'] as const) {
    const edges = r.rebuilt.filter((x) => x.fix === fix).map((x) => ({ edge: { id: x.edge, row: x.row }, kind: x.kind,
      off: x.off, tolerance: x.tolerance }));
    if (edges.length) diagnostics.push(coded('warning', `heal.${fix}`, { edges }));
  }
}
