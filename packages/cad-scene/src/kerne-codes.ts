// tess-kerne's diagnostic codes (its wrapper the producer): each code's data and the builder of its message, part of
// the one union in codes.ts. Ids are the part's B-rep model's (0: none). Lists in the data are whole; the messages
// cap some of them.

/** criteria.h's refusals, by name, in the order the message gives them, each in words. */
export const KERNE_REFUSAL_WORDS = {
  deviationClosedForm: 'deviation in closed form',
  deviationSampled: 'deviation sampled',
  deviationBounded: 'deviation bounded',
  deviationNearPole: 'deviation near a pole',
  normalFacet: 'a normal against the facet',
  normalSpread: 'normals apart',
} as const;
/** A criterion's refusal of a triangle, by name (KERNE_REFUSAL_WORDS' keys). */
export type KerneRefusal = keyof typeof KERNE_REFUSAL_WORDS;

/** Each tess-kerne code's data. */
export interface KerneDiagnosticData {
  /** Faces still wanting their edges split when the rounds ran out. */
  'kerne.unsplit': { faces: number[] };
  /** Faces with a seam whose side in (u, v) their neighbours didn't settle. */
  'kerne.unsettled': { faces: number[] };
  /** Faces failed with refinement stopped at their point cap. */
  'kerne.capped': { faces: number[] };
  /**
   * Faces meshed with triangles their criteria still refuse: the faces, the triangles, of those the slivers in a
   * pole's fan, and the triangles by the criterion refusing them (those with none left out).
   */
  'kerne.refused': { faces: number[]; triangles: number; poleSlivers: number; by: Partial<Record<KerneRefusal,
    number>> };
  /**
   * Faces with triangles under the minimum angle (init's countAngles): the faces, their triangles, by degrees (under
   * 1, 1-2, 2-5, 5-8, 8-10, 10 and up), their area (mm^2), and how many had every corner on the boundary, an edge
   * frozen, were within the floor, refused beside a segment within the size, exempt (the boundary's own angle).
   */
  'kerne.thinTriangles': { faces: number[]; triangles: number; byDegrees: number[]; area: number; boundary: number;
    frozen: number; floor: number; beside: number; exempt: number };
  /** Wireframe curves left out, or a composite's segments (unbounded, or not made). */
  'kerne.curvesLeftOut': { curves: number[] };
  /** Wireframe curves sampled past the deflection where refinement ran out. */
  'kerne.curvesUnconverged': { curves: number[] };
  /** Faces with refinement blocked by a pole ring's fixed segment, with the rounds it was asked in. */
  'kerne.ringBlocked': { faces: { face: number; rounds: number }[] };
  /**
   * A free-form face freeFormStretchBudget left its own stretch: the triangles an even mesh of it would take, past the
   * budget. For the user, who chooses: defeature it, or raise the budget.
   */
  'kerne.overBudget': { face: number; expected: number; budget: number };
  /**
   * The native build was asked for (runAs 'native', or a `native` file given) and not loaded, or by default its file
   * was there and it failed to load or is of another API version, so the WebAssembly module meshes: no binary for this
   * platform, one that failed to load (`reason`, the loader's words), one of another API version, or not Node.
   */
  'kerne.nativeUnavailable': { kind: 'missing' | 'loadFailed' | 'apiVersion' | 'notNode'; file: string;
    reason: string };
  /**
   * The part's analysis (healing's: its p-curves as placed, its tolerances), of `size` bytes, wasn't an analysis
   * buffer, so the part was meshed without it.
   */
  'kerne.analysisRefused': { size: number };
  /** Faces whose point cap memoryBudget (bytes) lowered: each one's cap from and to. */
  'kerne.memoryCapped': { faces: { face: number; from: number; to: number }[]; budget: number };
  /** Elementary faces meshed at a larger stretch cap (elementaryStretchBudget): each one's stretch. */
  'kerne.graded': { faces: { face: number; stretch: number }[] };
  /**
   * Faces meshed without the thin facets' tilt bound (thinTiltBudget): each one's triangles under the bound, past the
   * budget's multiple of `unbounded`, its triangles without it; `restored` where the face, still over its patch
   * without the bound after the rounds, was given it back (thinTiltRestore) and its mesh is under it.
   */
  'kerne.thinTiltDropped': { faces: { face: number; bounded: number; unbounded: number; restored: boolean }[] };
  /** Faces with split requests no edge's, crease's or ring's segment takes, dropped: each one's count. */
  'kerne.splitsDropped': { faces: { face: number; count: number }[] };
  /** Faces meshed with their deviation from the surface sampled, not bounded. */
  'kerne.sampled': { faces: number[] };
  /**
   * Faces with triangles accepted only by the surface's distance by inversion, the deviation's sample or bound
   * refusing them (tess-kerne's Deflections::byInversion): each one's count.
   */
  'kerne.byInversion': { faces: { face: number; triangles: number }[] };
  /** Faces smaller than the part's tolerance fanned from their boundary's samples (fanUnderTolerance). */
  'kerne.fanned': { faces: number[] };
  /** Faces narrower than the part's tolerance zipped between two sides (fanUnderTolerance): each one's width (mm). */
  'kerne.stripped': { faces: { face: number; width: number }[] };
  /** Faces with a loop crossing itself in 3D past the part's tolerance, meshed as its two loops (meshCurls). */
  'kerne.curled': { faces: number[] };
  /**
   * Uses without p-curves, by how they were sampled: projected within 0.05 x the deflection, past it, by inversion.
   * Said where any isn't the first.
   */
  'kerne.projections': { within: number; past: number; byInversion: number };
  /** Faces whose boundary crossed itself in (u, v), their uses projected past 0.05 x the deflection fitted again. */
  'kerne.loosened': { faces: number[] };
  /**
   * Samples of uses traced sample by sample whose local step fell back on the global search (edge, parameter,
   * distance, the step's kind and why), and how many were traced locally.
   */
  'kerne.traceFallbacks': { samples: { edge: number; t: number; distance: number; kind: string; why: string }[];
    local: number };
  /**
   * Tangles stepped over: edges whose curve crosses itself beyond its tolerance, the span, how far the mesh reaches
   * from the curve (mm), the faces using it.
   */
  'kerne.tangles': { tangles: { edge: number; lo: number; hi: number; reach: number; faces: number[] }[] };
  /** Boundary folds repaired: how many, in which faces. */
  'kerne.folded': { folds: number; faces: number[] };
  /** Faces bounded by holes only, meshed as their surface's natural extent less them. */
  'kerne.holesOnly': { faces: number[] };
  /**
   * Faces whose two winding loops no line crosses once each, cut along an iso-line's span between two adjacent
   * crossings, one of each loop; per face (as `faces`) the pairs looked at where the two tests of the face between them
   * disagreed (none expected).
   */
  'kerne.segmentCut': { faces: number[]; disagreements: number[] };
  /** Faces with a loop against the face's sense (cad-geom's loopSense), meshed as the face's sense has it. */
  'kerne.againstSense': { faces: number[] };
}

/** "#a, #b" of every id, "no id" for 0. */
const ids = (xs: readonly number[]) => xs.map((i) => (i ? `#${i}` : 'no id')).join(', ');
/** The first 10 ids, bare, ", ..." past them. */
const first10 = (xs: readonly number[]) => `${xs.slice(0, 10).join(', ')}${xs.length > 10 ? ', ...' : ''}`;
/** A count as the user reads it: rounded, with thousands separators. */
const count = (x: number) => Math.round(x).toLocaleString('en-US');

/** Each tess-kerne code's message from its data. */
export const KERNE_MESSAGES: { readonly [C in keyof KerneDiagnosticData]: (data: KerneDiagnosticData[C]) => string }
= {
  'kerne.unsplit': ({ faces }) => `${faces.length} faces still wanting their edges split when the rounds ran out`,
  'kerne.unsettled': ({ faces }) => `${faces.length} faces with a seam whose side in (u, v) their neighbours didn't `
    + 'settle',
  'kerne.capped': ({ faces }) => `${faces.length} faces failed with refinement stopped at their point cap`,
  'kerne.refused': ({ faces, triangles, poleSlivers, by }) => {
    const reasons = (Object.keys(KERNE_REFUSAL_WORDS) as KerneRefusal[]).filter((k) => by[k])
      .map((k) => `${KERNE_REFUSAL_WORDS[k]} ${by[k]}`).join(', ');
    return `${faces.length} faces meshed with triangles their criteria still refuse: ${triangles} triangles, `
      + `${poleSlivers} of them slivers in a pole's fan${reasons ? `; by why: ${reasons}` : ''}`;
  },
  'kerne.thinTriangles': (x) => {
    const bins = ['under 1', '1-2', '2-5', '5-8', '8-10', '10 and up'].map((b, k) => `${b} ${x.byDegrees[k] ?? 0}`)
      .join(', ');
    return `${x.faces.length} faces with triangles under the minimum angle: ${x.triangles} triangles (by degrees: `
      + `${bins}), ${+x.area.toPrecision(4)} mm^2; every corner on the boundary ${x.boundary}, an edge frozen `
      + `${x.frozen}, within the floor ${x.floor}, refused beside a segment within the size ${x.beside}; exempt (the `
      + `boundary's own angle, between two of its segments) ${x.exempt}`;
  },
  'kerne.curvesLeftOut': ({ curves }) => `${curves.length} wireframe curves left out, or a composite's segments `
    + `(unbounded, or not made): ${ids(curves)}`,
  'kerne.curvesUnconverged': ({ curves }) => `${curves.length} wireframe curves sampled past the deflection where `
    + `refinement ran out: ${ids(curves)}`,
  'kerne.ringBlocked': ({ faces }) => `${faces.length} faces with refinement blocked by a fixed ring segment: `
    + faces.map((f) => `#${f.face} (${f.rounds} rounds)`).join(', '),
  'kerne.overBudget': ({ face, expected, budget }) => `face #${face}: meshed with long, thin triangles, as an even `
    + `mesh of it would take about ${count(expected)} triangles, past the free-form budget of ${count(budget)} `
    + '(freeFormStretchBudget); it will likely miss the smallest angle. A screw thread, say: defeature it, or raise '
    + 'the budget for a slow, heavy tessellation',
  'kerne.nativeUnavailable': ({ kind, file, reason }) => 'tess-kerne meshed with its WebAssembly module, not its '
    + `native build: ${kind === 'missing' ? `no ${file} for this platform` : kind === 'notNode' ? 'not in Node'
      : kind === 'apiVersion' ? `${file} is of another API version: rebuild it (build.sh native)`
        : `${file} failed to load (${reason})`}`,
  'kerne.analysisRefused': ({ size }) => `tess-kerne meshed the part without its analysis (healing's p-curves and `
    + `tolerances): its ${count(size)} bytes are not an analysis buffer`,
  'kerne.memoryCapped': ({ faces, budget }) => `${faces.length} ${faces.length === 1 ? 'face' : 'faces'} whose point `
    + `cap was lowered to fit the part's memory budget (${(budget / 2 ** 30).toFixed(2)} GiB, memoryBudget), refined `
    + `only to it: ${faces.map((f) => `#${f.face} (${count(f.to)} triangles, not ${count(f.from)})`).join(', ')}. `
    + 'Defeature them, mesh at a lower stretch cap, or raise the budget where there is the memory',
  'kerne.graded': ({ faces }) => `${faces.length} elementary faces whose size metric expected more triangles than the `
    + 'budget meshed at a larger stretch cap (elementaryStretchBudget): '
    + faces.map((f) => `#${f.face} (${f.stretch})`).join(', '),
  'kerne.thinTiltDropped': ({ faces }) => `${faces.length} ${faces.length === 1 ? 'face' : 'faces'} meshed without `
    + 'the thin facets\' tilt bound, refining under it having grown them past the budget (thinTiltBudget): '
    + faces.map((f) => `#${f.face} (${count(f.bounded)} triangles under it, ${count(f.unbounded)} without`
      + `${f.restored ? '; given it back after the rounds, over its patch without it' : ''})`).join(', '),
  'kerne.splitsDropped': ({ faces }) => `${faces.length} faces with split requests dropped (no edge's, crease's or `
    + `ring's segment): ${faces.map((f) => `#${f.face} (${f.count})`).join(', ')}`,
  'kerne.sampled': ({ faces }) => `${faces.length} faces meshed with their deviation from the surface sampled, not `
    + 'bounded (their surfaces\' derivative bounds not yet tight)',
  'kerne.byInversion': ({ faces }) => `${faces.length} ${faces.length === 1 ? 'face' : 'faces'} with triangles `
    + 'accepted by their distance from the surface by inversion, their deviation\'s sample or bound past the '
    + `deflection: ${faces.map((f) => `#${f.face} (${count(f.triangles)})`).join(', ')}`,
  'kerne.fanned': ({ faces }) => `${faces.length} faces smaller than the part's tolerance fanned from their `
    + 'boundary\'s samples, not meshed, their triangles not judged (fanUnderTolerance): '
    + faces.map((i) => `#${i}`).join(', '),
  'kerne.stripped': ({ faces }) => `${faces.length} faces narrower than the part's tolerance zipped between two sides `
    + 'of their boundary, not meshed, their triangles not judged (fanUnderTolerance): '
    + faces.map((f) => `#${f.face} (${f.width.toPrecision(2)} mm wide)`).join(', '),
  'kerne.curled': ({ faces }) => `${faces.length} faces overlapping themselves, a loop crossing itself in 3D past the `
    + 'part\'s tolerance, meshed as its two loops, the curl covered twice (meshCurls): '
    + faces.map((i) => `#${i}`).join(', '),
  'kerne.projections': ({ within, past, byInversion }) => `${within + past + byInversion} uses without p-curves: `
    + `${within} projected within 0.05 x the deflection, ${past} past it (the curve farther off its surface), `
    + `${byInversion} by inversion (no projection ok)`,
  'kerne.loosened': ({ faces }) => `${faces.length} faces whose boundary crossed itself in (u, v), their uses `
    + `projected past 0.05 x the deflection fitted again at their edges' tolerance: faces ${first10(faces)}`,
  'kerne.traceFallbacks': ({ samples, local }) => `${samples.length} samples of uses traced sample by sample fell `
    + `back on the global search (${local} traced locally): ${samples.slice(0, 5).map((s) => `edge ${s.edge} at `
    + `${s.t} (${s.distance} off): ${s.why}`).join('; ')}${samples.length > 5 ? '; ...' : ''}`,
  'kerne.tangles': ({ tangles }) => {
    const n = tangles.length;
    const shown = tangles.slice(0, 5).map((x) => `edge #${x.edge} over t ${x.lo} to ${x.hi} (faces `
      + `${x.faces.map((f) => `#${f}`).join(', ')}), the mesh up to ${x.reach} mm from the curve`).join('; ');
    return `${n} ${n === 1 ? 'tangle' : 'tangles'} of edges whose curve crosses itself beyond its tolerance stepped `
      + 'over (its samples between the crossings dropped, every face using it the same; stepOverTangles: false to '
      + `keep them): ${shown}${n > 5 ? '; ...' : ''}`;
  },
  'kerne.folded': ({ folds, faces }) => `${folds} boundary folds repaired in ${faces.length} faces (a point convex in `
    + '(u, v) turning the other way in 3D, its (u, v) moved onto its neighbours\' chord within the face\'s tolerance)',
  'kerne.holesOnly': ({ faces }) => `${faces.length} faces bounded by holes only, meshed as their surface's natural `
    + `extent less them: faces ${first10(faces)}`,
  'kerne.segmentCut': ({ faces, disagreements }) => {
    const odd = faces.filter((_, i) => (disagreements[i] ?? 0) > 0);
    return `${faces.length} faces whose winding loops no line crosses once each, cut along an iso-line's span between `
      + `two adjacent crossings: faces ${first10(faces)}`
      + (odd.length ? `; the tests of the face between them disagreed in faces ${first10(odd)}` : '');
  },
  'kerne.againstSense': ({ faces }) => `${faces.length} faces with a loop against the face's sense (a seam use's `
    + 'side, or a jump along a pole line, by the face\'s sense contradicts its loop: cad-geom\'s loopSense), meshed '
    + `as the face's sense has it: faces ${first10(faces)}`,
};
