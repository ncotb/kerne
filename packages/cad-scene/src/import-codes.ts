// The importers' diagnostic codes (step-import's producers): each code's data and the builder of its message, part
// of the one union in codes.ts. Ids are the file's instance ids; types are entity types as the file gives them.

import type { MeshRecordsRefusal } from './mesh-records.ts';
import { namedIds } from './named-ids.ts';

/** Why a mesh's records weren't read, in words. */
const RECORDS_REFUSAL_WORDS: Record<MeshRecordsRefusal, string> = {
  format: 'not a form of records this version reads',
  recordsVersion: 'measured by another version of the records',
  digest: 'the mesh or its model changed since they were written',
  key: 'a face the file doesn\'t have, or one given twice',
  line: 'a line that doesn\'t read',
  truncated: 'cut short',
};

/** Each ASCII STL problem, in words (plural: they're counted). */
const STL_TEXT_WORDS = {
  facet: 'facets without three vertices, left out',
  number: 'numbers that don\'t read, their facets left out',
  token: 'words that aren\'t STL\'s, skipped',
  end: 'times the file ended inside a solid',
} as const;

/** Each OBJ problem, in words (plural: they're counted). */
const OBJ_TEXT_WORDS = {
  index: 'vertex indices out of range, their elements left out',
  number: 'numbers that don\'t read, their lines left out',
  face: 'faces of fewer than three vertices or repeating one, left out',
  material: 'materials not defined, their faces without one',
  freeForm: 'free-form statements, not read',
  keyword: 'statements OBJ doesn\'t have, skipped',
} as const;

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
  loopNotChained: 'an edge loop whose edges don\'t meet at a shared vertex (read as the file gives it)',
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
  /** The oriented edge's id (a coedge's in the model). */
  edge: number;
  /** Its edge_element's id: the oriented edge nested in it. */
  element: number;
  /** The id of the edge curve used in its place. */
  curve: number;
  /** The ids of the gap's two vertices. */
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

/** A 3MF element that carries an id (`objectid` for components and build items, else `id`). */
export type ThreeMfElement = 'component' | 'build item' | 'object' | 'basematerials' | 'colorgroup';

/** A problem in a 3MF model part's XML; `at` a character offset, `text` up to 60 characters from there. */
export type XmlProblem =
  /** The document ends inside markup. */
  | { kind: 'endsInMarkup'; at: number }
  /** A document type declaration (3MF forbids them), ignored. */
  | { kind: 'doctype' }
  /** A `<` with nothing after it, markup that never ends, or a tag that isn't well formed: skipped. */
  | { kind: 'loneLt' | 'neverEnds' | 'malformed'; at: number; text: string };

/**
 * A namespace of a 3MF model part: `namespace` its URI (none: no namespace), `name` the extension's where it's one we
 * know by name.
 */
export interface ThreeMfNamespace {
  /** The namespace's URI; absent for no namespace. */
  namespace?: string;
  /** The extension's name, where the namespace is one we know by name. */
  name?: string;
}

/** Each importer code's data. */
export interface ImportDiagnosticData {
  /** References in a part's representation to instances the file doesn't define: their ids, all of them. */
  'import.danglingRefs': { ids: number[] };
  /** A part's representation without a length unit, read as millimetres. */
  'import.noLengthUnit': Record<string, never>;
  /** A context-dependent style whose context isn't a chain of occurrence placements (left out). */
  'import.styleContext': Record<string, never>;
  /**
   * What reading a part's B-rep model said: a problem met `count` times, the `ids` of those met at an instance (all
   * of them; the words name the first few); an oriented edge nested in another repaired (repairNestedEdges); or a
   * diagnostic it carries (cad-brep's builder's, step-parser's), `text` its words and `from` its code and data.
   */
  'import.brep': { problem: BrepProblem; count: number; ids: number[] } | { nestedRepaired: NestedRepaired }
    | { text: string; from: { code: string; data: unknown } };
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
  /**
   * A mesh's records (our export's: STEP's text form, glTF's and 3MF's extras) not read, by `why`: the mesh kept
   * without them, to be judged again.
   */
  'import.meshRecordsRefused': { why: MeshRecordsRefusal };
  /** A style by context, by `kind`. */
  'import.styleByContext': { kind: StyleByContext };
  /**
   * Components with nothing drawn beneath them, `count` of them, left out (empty.ts); `ids` their source ids (a STEP
   * product definition's, say), all of them.
   */
  'import.emptyAssemblies': { count: number; ids: number[] };
  /** An import taking named definitions (kerne-pipeline's `only`): the names no part or component has, in order. */
  'import.namesUnmatched': { names: string[] };
  /**
   * An optree's import whose fragment couldn't be made (kerne-pipeline's prepareImports): `error` the error's words,
   * `code` its class's code where it has one (FragmentError's `noPool`, `healingFailed`; OpenError's `noSubtree`).
   */
  'import.failed': { operation: string; error: string; code?: string };
  /**
   * An optree's anchor of a detail below a part (kerne-pipeline's detail anchors) whose value `key` is missing or not
   * of its kind: the detail found as one no anchor keeps (unanchored). `part` the part's stable name, `detail` the
   * anchor's `at`.
   */
  'import.badAnchor': { operation: string; part: string; detail: string; key: string };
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
  /** Textures in a mesh file (glTF), not supported: ignored. */
  'import.texturesIgnored': Record<string, never>;
  /**
   * A glTF node's matrix with a shear, which glTF doesn't allow: read without it (as glTF-Transform decomposes it).
   * `node` its index, `name` its name where it has one.
   */
  'import.shearDropped': { node: number; name?: string };
  /** A .gltf's buffers whose files weren't given (`files`, their URIs, all of them): nothing read. */
  'import.filesMissing': { files: string[] };
  /** Input glTF-Transform couldn't read: `error`, its words, for people only. */
  'import.notGltf': { error: string };
  /** What glTF-Transform's reader logged: `text`, its words, for people only. */
  'import.gltfLog': { text: string };
  /**
   * A glTF mesh's EXT_mesh_manifold set aside, the mesh welded by position as without it (`mesh`, its index): its
   * primitives not TRIANGLES with indices on the manifold primitive's POSITION accessor, or its merge lists unpaired
   * (`layout`); a merge naming a corner or vertex that isn't there (`range`); a merge joining two positions
   * (`positions`).
   */
  'import.manifoldIgnored': { mesh: number; why: 'layout' | 'range' | 'positions' };
  /** glTF colours read as sRGB, as the file's writer (`generator`) writes them so (glTF's are linear). */
  'import.srgbColours': { generator: string };
  /** Our own glTF's root nodes and its tree of placements disagree: instances not restored. */
  'import.instancesNotRestored': Record<string, never>;
  /**
   * Input that is neither a binary STL (84 + 50 n bytes, n the count in its header, or at least 84 bytes) nor an
   * ASCII one (starting with `solid`): `size` its bytes. Nothing read.
   */
  'import.notStl': { size: number };
  /**
   * A binary STL whose header's facet count (`count`) isn't what its size holds: the whole facets there (`facets`)
   * read, `extraBytes` after them left.
   */
  'import.stlSize': { count: number; facets: number; extraBytes: number };
  /**
   * A binary STL whose facets' two attribute bytes aren't zero, on `facets` of them, the first facet `first` (from 0):
   * some writers keep a colour there, in conventions that disagree; not read.
   */
  'import.stlAttributes': { facets: number; first: number };
  /**
   * An ASCII STL's text not read as STL, `count` times, the first at line `line`: a facet without three vertices
   * (`facet`, left out), a number that doesn't read (`number`, its facet left out), a word that isn't STL's
   * (`token`, skipped), or the file ending inside a solid (`end`).
   */
  'import.stlText': { problem: 'facet' | 'number' | 'token' | 'end'; count: number; line: number };
  /**
   * An OBJ file's text (or its MTL file's, `file` as the OBJ names it) not read, `count` times, the first at line
   * `line`: a vertex index out of range (`index`, its element left out), a number that doesn't read (`number`, its
   * line left out), a face of fewer than three vertices or repeating one, or a line of fewer than two (`face`, left
   * out), a material not defined (`material`, its
   * faces without one), free-form geometry (`freeForm`: `curv`, `surf` and their statements, not read), or a
   * statement OBJ doesn't have (`keyword`, skipped).
   */
  'import.objText': { file?: string; problem: 'index' | 'number' | 'face' | 'material' | 'freeForm' | 'keyword';
    count: number; line: number };
  /** Input that isn't a zip archive 3MF can be read from: `error`, the zip reader's words, for people only. */
  'import.not3mf': { error: string };
  /** The 3MF package's root model part (`path`) couldn't be read: nothing read. */
  'import.noModel': { path: string };
  /** The package's relationships couldn't be read: `error`, the reader's words, for people only. */
  'import.relationshipsUnread': { error: string };
  /** The package's relationships name no 3D model: the usual root model part (`path`) read. */
  'import.relationshipsNoModel': { path: string };
  /** A 3MF model part (`path`) referred to that isn't in the package. */
  'import.modelPartMissing': { path: string };
  /** A 3MF model part (`path`) that couldn't be read: `error`, the reader's words, for people only. */
  'import.modelPartUnread': { path: string; error: string };
  /** A model part (`path`) whose root element isn't a core 3MF `<model>`. */
  'import.noModelElement': { path: string };
  /** A problem in a model part's (`path`) XML. */
  'import.xml': { path: string } & XmlProblem;
  /** More problems in a model part's (`path`) XML than are said one by one: `count` of them. */
  'import.xmlMore': { path: string; count: number };
  /** A model part's (`path`) unit that 3MF doesn't define (`unit`, as written): read as millimetres. */
  'import.unitUnknown': { path: string; unit: string };
  /**
   * An extension a model part (`path`) requires that isn't read (its `prefix` as written, the namespace it names):
   * read without it.
   */
  'import.extensionRequired': { path: string; prefix: string } & ThreeMfNamespace;
  /** Elements or attributes of a model part (`path`) not read, `count` of them. */
  'import.notRead': { path: string; count: number } & ({ kind: 'textures'; element: string }
    | ({ kind: 'element' | 'attribute'; local: string } & ThreeMfNamespace));
  /** An element in a model part (`path`) without a valid id (`objectid` for components and build items): skipped. */
  'import.idInvalid': { path: string; element: ThreeMfElement };
  /** An object id defined twice in a model part (`path`): the first kept. */
  'import.objectTwice': { path: string; object: number };
  /** A colour (`text`, the attribute as written, none if missing) that isn't #RRGGBB or #RRGGBBAA: grey. */
  'import.colourBad': { path: string; element: 'base' | 'color'; text?: string };
  /** A component's or build item's transform (`text`, as written) that isn't 12 numbers: the identity. */
  'import.transformBad': { path: string; element: 'component' | 'build item'; object: number; text: string };
  /**
   * An object's mesh with `count` vertices without three numbers (put at 0), triangles without three distinct
   * vertices of the mesh (left out), or triangles with a property per corner (each given its first corner's).
   */
  'import.meshBad': { path: string; object: number; problem: 'vertices' | 'triangles' | 'gradients'; count: number };
  /** An object without triangles. */
  'import.objectEmpty': { path: string; object: number };
  /** An object that contains itself: the inner use skipped. */
  'import.objectCycle': { path: string; object: number };
  /**
   * A component or build item skipped: one in a model part (`path`) other than the root referring to another model
   * part (`to`), which only the root may do; or one referring to an object that isn't defined.
   */
  'import.referenceSkipped': { path: string; element: 'component' | 'build item' }
    & ({ why: 'notRoot'; to: string } | { why: 'undefined'; object: number });
  /**
   * A colour not read (no colour): its property group (`group`) isn't defined, is of a kind not read (`kind`, as
   * written), or has no entry `entry`.
   */
  'import.noColour': { path: string; group: number } & ({ why: 'undefined' } | { why: 'unread'; kind: string }
    | { why: 'noEntry'; entry: number });
  /** An object's faces from our extras (kerne:faces) that don't match its triangles: faces by colour. */
  'import.ourFaces': { path: string; object: number };
  /**
   * Our tree metadata (kerne:tree) not read (the file read as written): not JSON (`error`, the parser's words, for
   * people only) or without roots; or `count` of its nodes or placed parts unreadable or naming no build item, left
   * out.
   */
  'import.ourTree': { problem: 'notJson'; error: string } | { problem: 'noRoots' }
    | { problem: 'unread'; count: number };
  /** Our properties metadata (kerne:properties) unreadable: left out. */
  'import.ourProperties': Record<string, never>;
  /** A 3MF build without items: nothing to show. */
  'import.buildEmpty': Record<string, never>;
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

/** How many of import.brep's ids its words name (its data has them all). */
const BREP_IDS_SHOWN = 5;

/** import.brep's words after "B-rep model: ". */
export function brepWords(x: ImportDiagnosticData['import.brep']): string {
  if ('text' in x) return x.text;
  if ('nestedRepaired' in x) return nestedWords(x.nestedRepaired);
  const shown = x.ids.slice(0, BREP_IDS_SHOWN);
  const ids = shown.length ? ` (#${shown.join(', #')}${x.count > shown.length ? ', ...' : ''})` : '';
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

const xmlWords: { readonly [K in XmlProblem['kind']]: string } = {
  endsInMarkup: 'the document ends inside markup', doctype: 'a document type declaration, ignored',
  loneLt: 'a lone <', neverEnds: 'markup that never ends', malformed: 'malformed markup',
};
/** A namespace in words: an extension we know by name, else its URI, else none. */
const namespaceWords = (x: ThreeMfNamespace) => (x.name !== undefined ? `the ${x.name}`
  : x.namespace === undefined ? 'no namespace' : `namespace ${x.namespace}`);
const notReadWords = (x: ImportDiagnosticData['import.notRead']) => {
  const n = x.count;
  if (x.kind === 'textures') return `textures are not supported: ignored (${n} ${x.element} ${n === 1 ? 'element'
    : 'elements'})`;
  return x.kind === 'attribute' ? `${n} ${n === 1 ? 'object' : 'objects'} with ${namespaceWords(x)}'s ${x.local} `
    + 'attribute: only its mesh read' : `${n} <${x.local}> ${n === 1 ? 'element' : 'elements'} of ${namespaceWords(x)} `
    + 'not read';
};
const MESH_BAD_WORDS = { vertices: 'vertices without three numbers, put at 0',
  triangles: 'triangles without three distinct vertices of the mesh: left out',
  gradients: 'triangles with a property per corner: each given its first corner\'s' } as const;
const article = (w: string) => (/^[aeiou]/.test(w) ? 'an' : 'a');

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
    'import.meshRecordsRefused': ({ why }) => `a mesh's records not read (${RECORDS_REFUSAL_WORDS[why]}); the mesh `
      + 'kept without them',
    'import.styleByContext': ({ kind }) => STYLE_BY_CONTEXT_WORDS[kind],
    'import.emptyAssemblies': ({ count: n, ids }) => `${n === 1 ? 'an empty assembly' : `${n} empty assemblies`} `
      + `(nothing drawn beneath) left out${ids.length ? ` (${namedIds(ids)})` : ''}`,
    'import.namesUnmatched': ({ names }) => `no part or component named ${names.map((n) => JSON.stringify(n))
      .join(', ')} to take`,
    'import.failed': ({ operation, error }) => `import ${operation} couldn't be made: ${error}`,
    'import.badAnchor': ({ operation, part, detail, key }) => `import ${operation}: the anchor of ${part} ${detail} `
      + `has a bad ${key}; the detail is taken as unanchored`,
    'import.stretchesBaked': ({ placements, parts, components }) => `${placements} placements mirrored, scaled or `
      + `sheared: their stretches baked into ${parts} copies of parts and ${components} of components`,
    'import.brepNotStretched': () => 'placed sheared or scaled unevenly, which its B-rep can\'t hold exactly: its '
      + 'exact geometry left out',
    'import.brepStretched': ({ text }) => text,
    'import.materialsMerged': ({ part }) => `part '${part}': several materials and no face ids; drawn in one`,
    'import.texturesIgnored': () => 'textures are not supported: ignored',
    'import.shearDropped': ({ node, name }) => `node ${name ? `'${name}'` : node}: its matrix has a shear, which `
      + 'glTF doesn\'t allow (a node\'s matrix must be a translation, rotation and scale): read without it',
    'import.filesMissing': ({ files }) => `files not given: ${files.join(', ')}`,
    'import.notGltf': ({ error }) => `not glTF, or not readable: ${error}`,
    'import.gltfLog': ({ text }) => `glTF reader: ${text}`,
    'import.manifoldIgnored': ({ mesh, why }) => `mesh ${mesh}'s EXT_mesh_manifold set aside (${why === 'layout'
      ? 'its primitives or merge lists aren\'t as the extension asks' : why === 'range'
      ? 'a merge names a corner or vertex that isn\'t there' : 'a merge joins two positions'}): welded by position`,
    'import.srgbColours': ({ generator }) => `colours read as sRGB: ${generator} writes them so (glTF's are linear)`,
    'import.instancesNotRestored': () => 'the root\'s nodes and the tree disagree: instances not restored',
    'import.notStl': ({ size }) => `not STL: ${size} bytes, neither binary STL nor text starting with "solid"`,
    'import.stlSize': ({ count, facets, extraBytes }) => `the binary STL's header says ${count} facets, its size `
      + `holds ${facets}${extraBytes ? ` and ${extraBytes} bytes more` : ''}: ${facets} read`,
    'import.stlAttributes': ({ facets, first }) => `${facets} facets have attribute bytes (the first facet ${first
      }), which some writers use for colours: not read`,
    'import.stlText': ({ problem, count, line }) => `${count} ${STL_TEXT_WORDS[problem]} (the first at line ${line})`,
    'import.objText': ({ file, problem, count, line }) => `${file ? `${file}: ` : ''}${count} ${
      OBJ_TEXT_WORDS[problem]} (the first at line ${line})`,
    'import.not3mf': ({ error }) => `not a 3MF package: ${error}`,
    'import.noModel': ({ path }) => `no model: the package's model part ${path} could not be read`,
    'import.relationshipsUnread': ({ error }) => `the package's relationships could not be read: ${error}`,
    'import.relationshipsNoModel': ({ path }) => `the package's relationships name no 3D model: ${path} read`,
    'import.modelPartMissing': ({ path }) => `model part ${path} is not in the package`,
    'import.modelPartUnread': ({ path, error }) => `model part ${path} could not be read: ${error}`,
    'import.noModelElement': ({ path }) => `${path}: no 3MF model in it (its root element isn't a core <model>)`,
    'import.xml': (x) => `${x.path}: ${xmlWords[x.kind]}${'at' in x ? ` at character ${x.at}` : ''}${'text' in x
      ? `: ${JSON.stringify(x.text)}` : ''}`,
    'import.xmlMore': ({ path }) => `${path}: ...`,
    'import.unitUnknown': ({ path, unit }) => `${path}: unknown unit '${unit}': read as millimetres`,
    'import.extensionRequired': (x) => `${x.path}: the file requires the ${x.name ?? `extension ${x.namespace
      ?? `'${x.prefix}' (an undeclared prefix)`}`}, which isn't read: read without it`,
    'import.notRead': (x) => `${x.path}: ${notReadWords(x)}`,
    'import.idInvalid': ({ path, element }) => `${path}: ${article(element)} ${element} without a valid `
      + `${element === 'component' || element === 'build item' ? 'objectid' : 'id'}: skipped`,
    'import.objectTwice': ({ path, object }) => `${path}: object ${object} defined twice: the first kept`,
    'import.colourBad': ({ path, element, text }) => `${path}: a ${element} whose colour isn't #RRGGBB or #RRGGBBAA `
      + `(${JSON.stringify(text)}): grey`,
    'import.transformBad': ({ path, element, object, text }) => `${path}: the ${element} of object ${object}'s `
      + `transform isn't 12 numbers (${JSON.stringify(text.slice(0, 80))}): the identity`,
    'import.meshBad': ({ path, object, problem, count }) => `${path}: object ${object}: ${count} `
      + MESH_BAD_WORDS[problem],
    'import.objectEmpty': ({ path, object }) => `${path}: object ${object} has no triangles`,
    'import.objectCycle': ({ path, object }) => `${path}: object ${object} contains itself: the inner use skipped`,
    'import.referenceSkipped': (x) => `${x.path}: a ${x.element} ${x.why === 'notRoot' ? `referring to another `
      + `model part (${x.to}), which only the root model may do` : `refers to object ${x.object}, which isn't `
      + 'defined'}: skipped`,
    'import.noColour': (x) => `${x.path}: ${x.why === 'unread' ? `colours from ${x.kind} ${x.group} aren't read`
      : `property group ${x.group} ${x.why === 'undefined' ? 'isn\'t defined' : `has no entry ${x.entry}`}`}: no `
      + 'colour',
    'import.ourFaces': ({ path, object }) => `${path}: object ${object}: our faces (kerne:faces) don't match its `
      + 'triangles: faces by colour',
    'import.ourTree': (x) => `our tree metadata (kerne:tree)${x.problem === 'notJson' ? ` isn't JSON (${x.error}): `
      + 'read as written' : x.problem === 'noRoots' ? ' has no roots: read as written' : `: ${x.count} nodes or `
      + 'placed parts unreadable or naming no build item, left out'}`,
    'import.ourProperties': () => 'our properties metadata (kerne:properties) unreadable: left out',
    'import.buildEmpty': () => 'the build has no items: nothing to show',
  };
