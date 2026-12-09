// The importers' diagnostic codes (step-import's producers): each code's data and the builder of its message, part
// of the one union in codes.ts. Ids are the file's instance ids; types are entity types as the file gives them.

import { namedIds } from './named-ids.ts';

/** Each B-rep problem without data, in words. */
const BREP_WORDS = {
  idZero: 'an instance #0 in the model (its row without a source id: the model\'s ids start at 1)',
  lineIncomplete: 'a line without its point or direction',
  conicNoPlacement: 'a conic without its placement',
  bsplineNoDegree: 'a B-spline without its degree or poles',
  bsplineWeights: 'a rational B-spline with weights not one per pole',
  polylineNoPoints: 'a polyline without its points',
  trimmedNoBasis: 'a trimmed curve whose basis can\'t be read',
  compositeSegment: 'a composite curve with a segment that can\'t be read',
  compositeEmpty: 'a composite curve without segments',
  compositeMixed: 'a composite curve of 2D and 3D segments',
  offsetCurveIncomplete: 'an offset curve without its basis or distance',
  offsetCurveNoReference: 'a 3D offset curve without its reference direction',
  knotsMultiplicities: 'a B-spline whose knots and multiplicities differ',
  knotsFolded: 'a B-spline with repeated knot values (folded into one, multiplicities summed)',
  noKnots: 'a B-spline without knots',
  surfaceNoPlacement: 'a surface without its placement',
  negativeRadius: 'a negative radius (read as its absolute value)',
  torusNegativeMajor: 'a torus with a negative major radius (read with its absolute value, its faces turned over)',
  bsplineSurfaceGrid: 'a B-spline surface without its degrees or a grid of poles',
  bsplineSurfaceWeights: 'a rational B-spline surface with weights not one per pole',
  extrusionIncomplete: 'an extrusion without its curve or axis',
  revolutionIncomplete: 'a surface of revolution without its curve or axis',
  offsetSurfaceNoBasis: 'an offset surface without its basis',
  trimmedSurfaceNoBasis: 'a trimmed surface without its basis',
  sweptIncomplete: 'a swept surface missing a part',
  pcurveOnTurnedTorus: 'a p-curve on a torus with a negative major radius (not read)',
  pcurveNoCurve: 'a p-curve without its curve',
  pcurveNot2d: 'a p-curve whose curve isn\'t 2D',
  vertexNoPoint: 'a vertex without a 3D point',
  edgeNot3d: 'an edge whose curve isn\'t 3D (left out)',
  edgeIncomplete: 'an edge with neither a curve nor both its vertices (left out)',
  nestedUnjoined: 'an oriented edge whose edge_element is an oriented edge (Part 42\'s wr1), its loop not chaining '
    + 'there and no single unused edge curve joining the gap (read as the file gives it)',
  loopEdgeUnread: 'a loop with an edge that can\'t be read (the loop left out)',
  edgePcurves: 'an edge with more than two p-curves on one surface (none used)',
  loopEmpty: 'an empty edge loop (left out)',
  vertexLoopNoVertex: 'a vertex loop without its vertex (left out)',
  polyLoopNoPoints: 'a poly loop without its points',
  faceNoSurface: 'a face whose surface can\'t be read (left out)',
  faceOuters: 'a face with more than one outer bound (kept: Part 42 allows one)',
  boundedNoSurface: 'a curve-bounded surface whose surface can\'t be read (left out)',
  boundedBoundary: 'a curve-bounded surface with a boundary that can\'t be read (left out)',
  bodyEmpty: 'a body with no member that can be read (left out)',
  pointNot3d: 'a point that isn\'t 3D',
  pcurveItem: 'a p-curve among a representation\'s items (not in the B-rep model)',
  curve2dItem: 'a 2D curve among a 3D representation\'s items',
  tessellatedItem: 'tessellated geometry (not in the B-rep model)',
} as const;

/** What reading a part's B-rep model met, by kind. */
export type BrepProblem =
  | { kind: keyof typeof BREP_WORDS }
  /** An entity the model needs missing from the file (`what`: a curve, surface, edge...). */
  | { kind: 'missing'; what: string }
  /** An entity of a type the reader doesn't take. */
  | { kind: 'unsupported'; what: string; types: string[] }
  /** A conic or offset p-curve on a surface whose parameters scale unequally (no exact form). */
  | { kind: 'unequalScale'; what: 'conic' | 'offset' }
  /** A uniform, quasi-uniform or Bezier B-spline whose poles don't fit its degree. */
  | { kind: 'implicitKnots'; form: 'uniform' | 'quasi' | 'bezier' }
  /** An item of the representation not in the B-rep model. */
  | { kind: 'itemNotInModel'; types: string[] }
  /** Seams whose two p-curves on one face couldn't be told apart (neither use has one). */
  | { kind: 'seams'; count: number };

/**
 * An oriented edge whose edge_element is an oriented edge (Part 42's wr1), its loop not chaining there: `curve`, the
 * one edge curve no oriented edge uses joining the gap's `vertices`, used in its place.
 */
export interface NestedRepaired {
  edge: number;
  element: number;
  curve: number;
  vertices: [number, number];
}

/** A problem in a tessellated item, the part skipped. */
export type TessellatedProblem =
  /** A 1-based index `index` outside a coordinates list of `points`, or outside pnindex of `of`. */
  | { kind: 'indexOutside'; index: number; points: number }
  | { kind: 'indexOutsidePn'; index: number; of: number }
  | { kind: 'faceNoCoordinates' }
  | { kind: 'repeatedCorner'; triangles: number }
  | { kind: 'edgeNoCoordinates' };

/** A context-dependent style the importer can't place, or reads as OCCT writes it. */
export type StyleByContext =
  /** Its context doesn't start at a root or isn't a chain. */
  | 'notChain'
  /** A presentation style by context whose context isn't one occurrence's placement shape. */
  | 'notOccurrence'
  /** A presentation style by context read as its occurrence's style, as OCCT writes them. */
  | 'asOcct';

/** Each importer code's data. */
export interface ImportDiagnosticData {
  /** References in a part's representation to instances the file doesn't define: their ids, all of them. */
  'import.danglingRefs': { ids: number[] };
  /** A part's representation without a length unit, read as millimetres. */
  'import.noLengthUnit': Record<string, never>;
  /** A context-dependent style whose context isn't a chain of occurrence placements (left out). */
  'import.styleContext': Record<string, never>;
  /**
   * What reading a part's B-rep model said: a problem met `count` times, its first `ids`; an oriented edge nested in
   * another repaired (repairNestedEdges); or a diagnostic it carries (cad-brep's builder's, step-parser's), `text` its
   * words and `from` its code and data where it has one.
   */
  'import.brep': { problem: BrepProblem; count: number; ids: number[] } | { nestedRepaired: NestedRepaired }
    | { text: string; from?: { code: string; data?: unknown } };
  /** A STEP parser's diagnostic with a code (step-parser's StepDiagnosticCode), carried: its words, code and data. */
  'import.step': { text: string; code: string; data?: unknown };
  /** A representation that is a two-dimensional drawing, not imported. */
  'import.drawing': Record<string, never>;
  /** Tessellated geometry of a kind the reader doesn't take (`type`; `curved`: curved triangles), left out. */
  'import.tessellationUnread': { type: string; curved: boolean };
  /** A problem in a tessellated item. */
  'import.tessellated': TessellatedProblem;
  /** Annotation items (graphical PMI), `count` of them in the representations `representations`, not imported. */
  'import.annotations': { count: number; representations: number[] };
  /** A tessellation beside `breps` B-rep parts, none of which it links to, kept as a part of its own. */
  'import.tessellationBeside': { breps: number };
  /** A tessellation claimed by B-rep parts of two products, kept as a part of its own. */
  'import.tessellationClaimed': Record<string, never>;
  /** A style by context, by `kind`. */
  'import.styleByContext': { kind: StyleByContext };
  /** Components with nothing drawn beneath them, `count` of them, left out (empty.ts). */
  'import.emptyAssemblies': { count: number };
  /**
   * Placements mirrored, scaled or sheared, `placements` of them, their stretches baked into `parts` copies of parts
   * and `components` of components (rigid.ts).
   */
  'import.stretchesBaked': { placements: number; parts: number; components: number };
  /** A B-rep part placed sheared or scaled unevenly, which its model can't hold: its exact geometry left out. */
  'import.brepNotStretched': Record<string, never>;
  /**
   * What scaling or mirroring a part's B-rep model said (cad-brep's transformBrep): its words, code and data, at its
   * severity.
   */
  'import.brepStretched': { text: string; code: string; data?: unknown };
  /** A part of `part`'s name with several materials and no face ids, drawn in one (sceneFromTree). */
  'import.materialsMerged': { part: string };
  /** Textures in a mesh file (three.js JSON, glTF), not supported: ignored. */
  'import.texturesIgnored': Record<string, never>;
  /** three.js geometries of a type not read (`type`, as the file gives it), said once per type. */
  'import.geometryUnread': { type: string };
  /**
   * A three.js object's matrix with a shear, which three.js's own loader drops (its matrixAutoUpdate isn't false):
   * read with it. `name` the object's, '' for none.
   */
  'import.shearKept': { name: string };
  /**
   * A glTF node's matrix with a shear, which glTF doesn't allow: read without it (as glTF-Transform decomposes it).
   * `node` its index, `name` its name where it has one.
   */
  'import.shearDropped': { node: number; name?: string };
  /** A three.js instanced mesh (`name`) without instance matrices: read once. */
  'import.instancesMissing': { name: string };
  /** A .gltf's buffers whose files weren't given (`files`, their URIs, all of them): nothing read. */
  'import.filesMissing': { files: string[] };
  /** Input that isn't JSON: `error`, the JSON parser's words, for people only. */
  'import.notJson': { error: string };
  /** JSON without an object: not three.js JSON. */
  'import.notThreejs': Record<string, never>;
  /** Input glTF-Transform couldn't read: `error`, its words, for people only. */
  'import.notGltf': { error: string };
  /** What glTF-Transform's reader logged: `text`, its words, for people only. */
  'import.gltfLog': { text: string };
  /** glTF colours read as sRGB, as the file's writer (`generator`) writes them so (glTF's are linear). */
  'import.srgbColours': { generator: string };
  /** Our own glTF's root nodes and its tree of placements disagree: instances not restored. */
  'import.instancesNotRestored': Record<string, never>;
}

/** A B-rep problem in words. */
export function brepProblemWords(x: BrepProblem): string {
  switch (x.kind) {
    case 'missing': return `${/^[aeiou]/.test(x.what) ? 'an' : 'a'} ${x.what} missing from the file`;
    case 'unsupported': return `an unsupported ${x.what} (${x.types.join('+')})`;
    case 'unequalScale': return `${x.what === 'conic' ? 'a conic' : 'an offset'} p-curve on a surface whose parameters `
      + 'scale unequally to radians and millimetres (no exact form; left out)';
    case 'implicitKnots': return `a ${x.form === 'quasi' ? 'quasi-uniform' : x.form} B-spline whose poles don't fit `
      + 'its degree';
    case 'itemNotInModel': return `an item not in the B-rep model (${x.types.join('+')})`;
    case 'seams': return `${x.count === 1 ? 'a seam' : `${x.count} seams`} whose two p-curves on one face couldn't be `
      + 'told apart (neither use has one)';
    default: return BREP_WORDS[x.kind];
  }
}

const nestedWords = (x: NestedRepaired) => `oriented edge #${x.edge}'s edge_element is an oriented edge `
  + `(#${x.element}; Part 42's wr1) and its loop doesn't chain there: edge curve #${x.curve}, the one no oriented edge `
  + `uses joining the gap's vertices #${x.vertices[0]} and #${x.vertices[1]}, used in its place (repairNestedEdges)`;

/** import.brep's words after "B-rep model: ". */
export function brepWords(x: ImportDiagnosticData['import.brep']): string {
  if ('text' in x) return x.text;
  if ('nestedRepaired' in x) return nestedWords(x.nestedRepaired);
  const ids = x.ids.length ? ` (#${x.ids.join(', #')}${x.count > x.ids.length ? ', ...' : ''})` : '';
  return `${x.count === 1 ? '' : `${x.count} x `}${brepProblemWords(x.problem)}${ids}`;
}

function tessellatedWords(x: TessellatedProblem): string {
  switch (x.kind) {
    case 'indexOutside': return `index ${x.index} outside its coordinates list (${x.points} points); skipped`;
    case 'indexOutsidePn': return `index ${x.index} outside pnindex (${x.of}); skipped`;
    case 'faceNoCoordinates': return 'tessellated face without coordinates; skipped';
    case 'repeatedCorner': return `${x.triangles} triangle${x.triangles === 1 ? '' : 's'} with a repeated corner; `
      + 'skipped';
    case 'edgeNoCoordinates': return 'tessellated edge without coordinates; skipped';
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const STYLE_BY_CONTEXT_WORDS: Record<StyleByContext, string> = {
  notChain: 'context-dependent style whose context does not start at a root or is not a chain',
  notOccurrence: 'presentation style by context whose context is not one occurrence\'s placement shape',
  asOcct: 'presentation style by context read as its occurrence\'s style, as OCCT writes them',
};

/** Each importer code's message from its data. */
export const IMPORT_MESSAGES: { readonly [C in keyof ImportDiagnosticData]: (data: ImportDiagnosticData[C]) => string }
  = {
    'import.danglingRefs': ({ ids }) => `${ids.length === 1 ? '1 reference to an instance'
      : `${ids.length} references to instances`} the file doesn't define: ${namedIds(ids)}`,
    'import.noLengthUnit': () => 'representation without a length unit; read as millimetres',
    'import.styleContext': () => 'context-dependent style whose context is not a chain of occurrence placements',
    'import.brep': (x) => `B-rep model: ${brepWords(x)}`,
    'import.step': ({ text }) => text,
    'import.drawing': () => 'a two-dimensional drawing; not imported',
    'import.tessellationUnread': ({ type, curved }) => `tessellated geometry with ${type}${curved
      ? ' (curved triangles)' : ''}, which isn't read; left out`,
    'import.tessellated': tessellatedWords,
    'import.annotations': ({ count, representations: reps }) => `${plural(count, 'annotation item',
      'annotation items')} (graphical PMI: text, callouts, annotation occurrences) in ${plural(reps.length,
      'representation', 'representations')} not imported: ${namedIds(reps)}`,
    'import.tessellationBeside': ({ breps }) => `a tessellation beside ${breps} B-rep parts, none of which it links `
      + 'to; kept as a part of its own',
    'import.tessellationClaimed': () => 'a tessellation claimed by B-rep parts of two products; kept as a part of its '
      + 'own',
    'import.styleByContext': ({ kind }) => STYLE_BY_CONTEXT_WORDS[kind],
    'import.emptyAssemblies': ({ count: n }) => `${n === 1 ? 'an empty assembly' : `${n} empty assemblies`} `
      + '(nothing drawn beneath) left out',
    'import.stretchesBaked': ({ placements, parts, components }) => `${placements} placements mirrored, scaled or `
      + `sheared: their stretches baked into ${parts} copies of parts and ${components} of components`,
    'import.brepNotStretched': () => 'placed sheared or scaled unevenly, which its B-rep can\'t hold exactly: its '
      + 'exact geometry left out',
    'import.brepStretched': ({ text }) => text,
    'import.materialsMerged': ({ part }) => `part '${part}': several materials and no face ids; drawn in one`,
    'import.texturesIgnored': () => 'textures are not supported: ignored',
    'import.geometryUnread': ({ type }) => `geometries of type ${type}: not read`,
    'import.shearKept': ({ name }) => `${name ? `'${name}'` : 'an object'}: its matrix has a shear, which three.js's `
      + 'own loader drops (its matrixAutoUpdate isn\'t false): read with it',
    'import.shearDropped': ({ node, name }) => `node ${name ? `'${name}'` : node}: its matrix has a shear, which `
      + 'glTF doesn\'t allow (a node\'s matrix must be a translation, rotation and scale): read without it',
    'import.instancesMissing': ({ name }) => `'${name}': instanced mesh without instance matrices: read once`,
    'import.filesMissing': ({ files }) => `files not given: ${files.join(', ')}`,
    'import.notJson': ({ error }) => `not JSON: ${error}`,
    'import.notThreejs': () => 'no object: not three.js JSON (Object Scene format)',
    'import.notGltf': ({ error }) => `not glTF, or not readable: ${error}`,
    'import.gltfLog': ({ text }) => `glTF reader: ${text}`,
    'import.srgbColours': ({ generator }) => `colours read as sRGB: ${generator} writes them so (glTF's are linear)`,
    'import.instancesNotRestored': () => 'the root\'s nodes and the tree disagree: instances not restored',
  };
