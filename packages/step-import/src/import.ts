// The STEP importer: a parsed file, through Layer 2 and Layer 3 (step-parser), to the scene model (cad-scene). See
// the package's README.md and docs/dev-notes.md, for the conventions files follow.
//
//   products        -> components (index for index); their documents -> external references
//   occurrences     -> each component's children, with transforms converted to millimetres
//   representations -> parts, one per shape representation holding geometry, with its B-rep model (brep.ts); those
//                      only tessellated with their triangles as a file mesh instead (tessellated.ts)
//   styles          -> materials: per part, per face, per component, and per instance (context-dependent styles)
//   layers          -> layers of parts and faces

import {
  closure, danglingRefs, extractSemantics, math, openModel, productRepresentations, readStep, Reader,
  type Diagnostic as StepDiagnostic, type Mat4, type OpenOptions, type Semantics, type StepFile, type StepModel,
  type StepSource, type Style, type TextEncoding,
} from '@ncotb/step-parser';
import { authorOf, boundScene, classesByPosition, coded, dropEmptyAssemblies, dropSourceDegenerate, giveMeshIds,
  giveSceneIds, leafParts, rigidPlacements, thinSourceMeshes, type Component, type Diagnostic, type DiagnosticCode,
  type DiagnosticData, type Layer, type Material, type Mesh, type Part, type Properties, type Scene,
  type StatedAccuracy, type Vec3 } from '@ncotb/cad-scene';
import { largestIdOf, stepBrep } from './brep.ts';
import { readMeshRecords } from './records.ts';
import type { GeomModule } from '@ncotb/cad-geom';
import { HEAL_BY_DEFAULT, healScene, type HealSceneOptions, type HealSceneProgress, healSceneProgressWords }
  from '@ncotb/cad-heal';
import { moveMesh, readTessellated, tessellatedItems } from './tessellated.ts';

/** How `importStep` and `sceneFromStep` read a file; step-parser's OpenOptions bind it to its schema. */
export interface ImportOptions extends OpenOptions {
  /**
   * Drop triangles with two corners at one position from the file's meshes (cad-scene's dropSourceDegenerate), with
   * an info diagnostic per part. Default true; false keeps every triangle the file gives.
   */
  dropDegenerate?: boolean;
  /**
   * The file's meshes' normals as oct16 (cad-scene's thinSourceMeshes, which also narrows their indices to 16 bits
   * where they fit, keeping their order and positions). Default true; false keeps the normals' floats.
   */
  octNormals?: boolean;
  /**
   * Where an ORIENTED_EDGE's edge_element is another ORIENTED_EDGE (Part 42 forbids it) and its loop doesn't chain
   * there, read the one EDGE_CURVE no oriented edge uses that joins the gap instead, with a warning each. Default true;
   * false reads the file as it is.
   */
  repairNestedEdges?: boolean;
  /**
   * Healing the parts' B-rep models (cad-heal's healScene) at the end of importStep, so every consumer, exports
   * included, gets the healed scene: on by `heal.heal`, else HEAL_BY_DEFAULT; under it each fix on or off by name
   * (`fixes`), `progress` told where it is; `healer` and `concurrency` heal parts elsewhere, several at once (a
   * pool's workers: kerne-workers' `run` with cad-heal's healJob). Its diagnostics are the scene's. sceneFromStep
   * doesn't heal.
   */
  heal?: HealSceneOptions;
  /** cad-geom's module, for healing here (default: cad-geom's init()). */
  geomModule?: GeomModule;
  /**
   * Told what the import is doing (a viewer's status line through a large file): each phase as it begins, and through
   * `parts` the shape representations looked at so far, of all of them.
   */
  onProgress?: (p: ImportProgress) => void;
  /**
   * The text encoding raw non-ASCII bytes in the file's strings are read in (Part 21 asks for ASCII with escapes, but
   * writers put names in their system's encoding): `auto` (the default) guesses it per file (step-parser's
   * detectTextEncoding), said in a step.textEncoding warning. Only where the input is bytes, not a parsed StepFile.
   */
  encoding?: TextEncoding | 'auto';
}

/**
 * A phase of the import: `reading` the file (the lexical scan and index), `structure` (binding to the schema and
 * the products, representations and styles), `parts` (each representation made a part, with its model; most of a
 * large file's time), `assembly` (components, occurrences, overrides, layers), `healing` (the parts' models healed:
 * `done` of `total` parts with models, where healing is on; `healing` where healing is within a part, healScene's
 * `progress` (what a consumer reads), told at least every second or so through a slow part, and `detail` its words
 * ("part i of n: <step>", cad-heal's healSceneProgressWords)).
 */
export interface ImportProgress {
  /** The phase begun or under way. */
  phase: 'reading' | 'structure' | 'parts' | 'assembly' | 'healing';
  /** In `parts`, the shape representations looked at so far; in `healing`, the parts healed so far. */
  done?: number;
  /** In `parts`, every shape representation in the file; in `healing`, the parts to heal. */
  total?: number;
  /** In `healing`, within a part: `healing` in words, for a status line. */
  detail?: string;
  /** In `healing`, within a part: healScene's progress, what code should read rather than `detail`. */
  healing?: HealSceneProgress;
}

/** What an import gives: the scene, and the bound file and its semantics it was made from. */
export interface ImportResult {
  /** The imported scene, in millimetres; healed when `importStep` healed it. */
  scene: Scene;
  /** The file bound to its schema (step-parser's Layer 2). */
  model: StepModel;
  /** The file's products, representations, styles and layers (step-parser's Layer 3), the scene's source. */
  semantics: Semantics;
  /** Part index by shape representation id. */
  partOf: Map<number, number>;
}

/** Read, bind, extract and import a STEP file, then heal its models (`heal`). */
export async function importStep(input: StepSource | StepFile, opts: ImportOptions = {}): Promise<ImportResult> {
  if (!('index' in input)) opts.onProgress?.({ phase: 'reading' });
  const file = 'index' in input ? input
    : await readStep(input as StepSource, opts.encoding ? { encoding: opts.encoding } : {});
  opts.onProgress?.({ phase: 'structure' });
  const model = await openModel(file, opts);
  const result = sceneFromStep(model, extractSemantics(model), opts);
  await healImported(result.scene, opts);
  return result;
}

/**
 * The import's healing (ImportOptions.heal), its progress as the import's `healing` phase; `heal.onReady` and
 * `heal.signal` as healScene's, to mesh each part as it's healed (cad-scene's partFeed, ended when this returns). With
 * healing off nothing is told ready: the feed's end gives every part.
 */
export async function healImported(scene: Scene, opts: Pick<ImportOptions, 'heal' | 'geomModule' | 'onProgress'>):
  Promise<void> {
  const heal = opts.heal ?? {};
  if (!(heal.heal ?? HEAL_BY_DEFAULT)) return;
  const total = (heal.parts ?? scene.parts.map((_, i) => i)).filter((i) => scene.parts[i]?.brep).length;
  if (!total) return;
  let healed = 0;
  opts.onProgress?.({ phase: 'healing', done: 0, total });
  await healScene(scene, { ...heal, heal: true, onPart: (done, all) => {
    healed = done;
    opts.onProgress?.({ phase: 'healing', done, total: all });
    heal.onPart?.(done, all);
  }, progress: (p) => {
    opts.onProgress?.({ phase: 'healing', done: healed, total, detail: healSceneProgressWords(p), healing: p });
    heal.progress?.(p);
  } }, opts.geomModule);
}

const PLACEMENT_ONLY = ['AXIS2_PLACEMENT_3D', 'AXIS2_PLACEMENT_2D', 'MAPPED_ITEM', 'CARTESIAN_TRANSFORMATION_OPERATOR'];
/** Presentation (text, callouts, annotation occurrences): not shape, so a representation of only these isn't a part. */
const ANNOTATION = ['TEXT_LITERAL', 'COMPOSITE_TEXT', 'DRAUGHTING_CALLOUT', 'ANNOTATION_OCCURRENCE'];
/** Two-dimensional drawings: not parts until drawings are supported (docs/dev-notes.md). */
const DRAWING = 'GEOMETRICALLY_BOUNDED_2D_WIREFRAME_REPRESENTATION';

/** Build the scene from a bound model and its Layer 3 semantics. */
export function sceneFromStep(model: StepModel, sem: Semantics, opts: ImportOptions = {}): ImportResult {
  const file = model.file;
  const r = new Reader(model);
  const s = sem.structure;
  const diagnostics: Diagnostic[] = [];
  /** A coded diagnostic (cad-scene's codes.ts) of instance `id`. */
  const say = <C extends DiagnosticCode>(severity: Diagnostic['severity'], code: C, data: DiagnosticData[C],
    id?: number) => diagnostics.push(id === undefined ? coded(severity, code, data)
    : { ...coded(severity, code, data), source: { format: 'step', id } });
  const src = (id: number) => ({ format: 'step', id });

  // Millimetres per unit of a representation; files without a length unit are read as millimetres.
  const mmOf = (repId: number | undefined): number => {
    const f = repId === undefined ? undefined : s.representations.get(repId)?.context?.lengthUnit?.factor;
    return f === undefined ? 1 : f * 1000;
  };
  // A transform from one representation's unit to another's as one from millimetres to millimetres: the scalings at
  // either end folded in as one ratio, so a transform between representations of one unit keeps its every bit.
  const rescaled = (t: Mat4, outMm: number, inMm: number): Mat4 => {
    const k = outMm / inMm, m = Float64Array.from(t);
    for (const j of [0, 1, 2, 4, 5, 6, 8, 9, 10]) m[j]! *= k;
    for (const j of [12, 13, 14]) m[j]! *= outMm;
    return m;
  };

  // A tessellation's stated accuracy (AP242 edition 2's ..._WITH_ACCURACY_PARAMETERS), in millimetres and degrees.
  const accuracy = (repId: number, root: number): StatedAccuracy => {
    const out: StatedAccuracy = {};
    const radians = s.representations.get(repId)?.context?.planeAngleUnit?.factor ?? 1;
    const v = r.attr(root, 'tessellation_accuracy_parameters');
    for (const x of v && v.k === 'list' ? v.v : []) {
      if (x.k !== 'typed' || (x.v.k !== 'real' && x.v.k !== 'int')) continue;
      const n = Number(x.v.v);
      if (x.type === 'CHORDAL_DEVIATION') out.chordal = n * mmOf(repId);
      else if (x.type === 'ANGULAR_DEVIATION') out.angular = n * radians * 180 / Math.PI;
    }
    return out;
  };
  // Each file mesh's tessellated representation and the one its faces are keyed in (its B-rep's, once merged into a
  // B-rep part; else its own), by id: where its records are read from (readMeshRecords), once the parts are merged.
  const recordsAt = new Map<Mesh, { mesh: number; keyed: number }>();
  // A part's fields for a mesh read from representation `repId`: the mesh from the file, with the accuracy it states.
  const fileMesh = (mesh: Mesh, repId: number, said: StatedAccuracy): Pick<Part, 'meshesFromFile'> => {
    mesh.provenance = 'file';
    if (said.chordal !== undefined || said.angular !== undefined) mesh.statedAccuracy = said;
    recordsAt.set(mesh, { mesh: repId, keyed: repId });
    return { meshesFromFile: [mesh] };
  };

  // Faces as parts' meshes have them: B-rep faces, and tessellated faces and surface sets.
  const isFace = (q: number) => model.isInstanceOf(q, 'FACE') || model.isInstanceOf(q, 'TESSELLATED_FACE')
    || model.isInstanceOf(q, 'TESSELLATED_SURFACE_SET');

  // Materials, deduplicated by colour and opacity.
  const materials: Material[] = [];
  const materialIndex = new Map<string, number>();
  // Faces take surface colours, or failing that a surface style's boundary colour (writers such as Unigraphics colour
  // solids only through SURFACE_STYLE_BOUNDARY, and mean the faces); wireframe and point parts their curve or point
  // colour.
  const materialOf = (style: Style | undefined, sourceId?: number, surfaceOnly = false): number | undefined => {
    const c = surfaceOnly ? style?.surface ?? style?.boundary : style?.surface ?? style?.curve ?? style?.point;
    if (!c) return undefined;
    const opacity = 1 - (style?.transparency ?? 0);
    const key = `${c.join(',')},${opacity}`;
    let i = materialIndex.get(key);
    if (i === undefined) {
      i = materials.length;
      materials.push({ color: [...c], opacity, sources: [] });
      materialIndex.set(key, i);
    }
    if (sourceId !== undefined && !materials[i]!.sources.some((x) => x.id === sourceId)) materials[i]!.sources.push(
      src(sourceId));
    return i;
  };

  // Styles by styled item position, without the context-dependent ones (resolved per instance below).
  const styles = sem.styles;
  const ownStyle = (p: number): Style | undefined => {
    // Context-dependent (per instance, below) and per-view styles (PRESENTATION_STYLE_BY_CONTEXT) aren't the default.
    const list = styles.byItem.get(r.id(p))?.filter((x) => !x.context && !x.presentationContext);
    if (!list?.length) return undefined;
    // Overrides first, then plain styles, later ones before earlier (two overrides of one style: the later wins, as in
    // OCCT); each property from the first that has it.
    const out: Style = {};
    for (const x of [...list.filter((y) => y.overrides !== undefined).reverse(),
      ...list.filter((y) => y.overrides === undefined).reverse()]) {
      for (const k of Object.keys(x.style) as (keyof Style)[]) if (out[k] === undefined) (
        out as Record<string, unknown>)[k] = x.style[k];
    }
    return out;
  };

  // Parts: shape representations with geometry (anything but placements, mapped items and annotations), other than
  // drawings.
  const parts: Part[] = [];
  const partOf = new Map<number, number>();
  const partOfPosition = new Map<number, number>(); // top-level items, faces and roots -> part
  // Per part: its representation, and for those read from tessellated geometry, their faces (entities, in mesh order).
  const partRep: number[] = [];
  const partGeometry: number[][] = [];
  const faceCount: number[] = [];
  const onlyTessellated: boolean[] = []; // read or not
  const tessellatedFaces = new Map<number, number[]>();
  const progress = opts.onProgress;
  let looked = 0;
  // Annotation items (graphical PMI) left out, said once for the file: their representations' ids and their count.
  const annotated: number[] = [];
  let annotations = 0;
  for (const rep of s.representations.values()) {
    progress?.({ phase: 'parts', done: looked++, total: s.representations.size });
    const items = rep.items.map((id) => model.resolve(id));
    const notes = items.filter((q) => q >= 0 && ANNOTATION.some((e) => model.isInstanceOf(q, e))).length;
    if (notes) annotations += notes, annotated.push(rep.id);
    if (!items.some((q) => q >= 0 && ![...PLACEMENT_ONLY, ...ANNOTATION].some(
      (e) => model.isInstanceOf(q, e)))) continue;
    if (rep.types.includes(DRAWING)) {
      say('info', 'import.drawing', {}, rep.id);
      continue;
    }
    const root = model.resolve(rep.id);
    // Only tessellated geometry: read here; with curved triangles, which this reader doesn't take, left out (the
    // warning names the item's type, for a malformed file's too).
    const geometry = items.filter((q) => q >= 0 && ![...PLACEMENT_ONLY, ...ANNOTATION].some((e) =>
      model.isInstanceOf(q, e)));
    const tessellated = tessellatedItems(r, geometry);
    if (tessellated && !tessellated.readable) {
      say('warning', 'import.tessellationUnread', { type: tessellated.type,
        curved: tessellated.type.includes('CUBIC_BEZIER_TRIANGULATED_FACE') }, rep.id);
    }
    const mm = mmOf(rep.id);
    const read = tessellated?.readable
      ? readTessellated(r, geometry, (x, p) => say('warning', 'import.tessellated', x, r.id(p)), undefined, mm)
      : undefined;
    const exclude = new Set(items.filter((q) => q >= 0 && model.isInstanceOf(q, 'MAPPED_ITEM')));
    const positions = closure(file, [root], exclude);
    const dangling = danglingRefs(file, positions);
    if (dangling.length) {
      say('warning', 'import.danglingRefs', { ids: [...dangling] }, rep.id);
    }
    const index = parts.length;
    partRep.push(rep.id);
    partGeometry.push(geometry);
    onlyTessellated.push(tessellated !== undefined || geometry.every((q) => model.isInstanceOf(q, 'TESSELLATED_ITEM')));
    if (read) tessellatedFaces.set(index, read.faces);
    partOf.set(rep.id, index);
    partOfPosition.set(root, index);
    for (const q of items) if (!partOfPosition.has(q)) partOfPosition.set(q, index);

    // The origin: the centre of the bounding box of the part's vertices, which lie on its shape; else (no vertices: a
    // geometric set's curves and points, tessellated faces) of all its points. Not of all points whatever: a B-spline's
    // control points can lie far off (bug24383_224013.stp has some 30 km away from a 32 mm part), and positions are
    // float32 minus the origin, so its faces lost their triangles to rounding. Only points of the context's dimension:
    // a p-curve's points are (u, v) in its own two-dimensional context, not positions (trj4_k1_geo-pe-203.stp's
    // geometric set has some 9 m off a 123 mm part); without a stated dimension, every point of two or three.
    const dimension = s.representations.get(rep.id)?.context?.dimension;
    const box = () => ({ lo: [Infinity, Infinity, Infinity] as Vec3, hi: [-Infinity, -Infinity, -Infinity] as Vec3 });
    const all = box(), vertices = box();
    const extend = (b: ReturnType<typeof box>, p: number) => {
      const c = r.attr(p, 'coordinates');
      const xs = c && (c.k === 'reals' || c.k === 'ints') ? Array.from(c.v as ArrayLike<number>) : undefined;
      if (xs && xs.length >= 2 && (dimension === undefined || xs.length === dimension)) for (let k = 0; k < 3; k++) {
        const x = (xs[k] ?? 0) * mm;
        if (x < b.lo[k]!) b.lo[k] = x;
        if (x > b.hi[k]!) b.hi[k] = x;
      }
    };
    const faces: number[] = read ? [...read.faces] : [];
    if (read) for (const q of read.faces) if (!partOfPosition.has(q)) partOfPosition.set(q, index);
    if (!read) for (const q of positions) {
      const type = file.index.typeName(q);
      if (type === 'CARTESIAN_POINT') extend(all, q);
      else if (type === 'VERTEX_POINT') {
        const g = r.ref(q, 'vertex_geometry');
        if (g >= 0 && file.index.typeName(g) === 'CARTESIAN_POINT') extend(vertices, g);
      } else if (model.isInstanceOf(q, 'FACE') || model.isInstanceOf(q, 'TESSELLATED_FACE')) {
        faces.push(q);
        if (!partOfPosition.has(q)) partOfPosition.set(q, index);
      }
    }
    // A geometric set's surfaces are faces too (a backend makes one face of each, with the surface's id).
    const isFace = new Set(faces);
    if (!read) for (const q of positions) {
      if (!model.isInstanceOf(q, 'GEOMETRIC_SET')) continue;
      for (const e of r.refs(q, 'elements')) {
        if (!model.isInstanceOf(e, 'SURFACE') || isFace.has(e)) continue;
        isFace.add(e);
        faces.push(e);
        if (!partOfPosition.has(e)) partOfPosition.set(e, index);
      }
    }
    const { lo, hi } = vertices.lo[0] === Infinity ? all : vertices;
    const origin: Vec3 = read ? read.mesh.origin
      : lo[0] === Infinity ? [0, 0, 0] : [0, 1, 2].map((k) => (lo[k]! + hi[k]!) / 2) as Vec3;
    // Closed: every face in a closed shell of the part (solids' shells and voids, closed shells of surface models);
    // open if one is in another shell of the part (an open shell, a face set), which the file then says; otherwise the
    // file doesn't say: faces in no shell (a geometric set's surfaces, as bug28366_fuselage.stp's, which close up all
    // the same), tessellated faces (in tessellated shells, not face sets) (caps on what the file says is solid).
    const inPart = new Set(positions);
    let closed: boolean | undefined = read ? read.closed : faces.length ? true : undefined;
    if (!read) for (const f of faces) {
      const shells = model.referrers(f).filter((q) => inPart.has(q) && model.isInstanceOf(q, 'CONNECTED_FACE_SET'));
      if (shells.some((q) => !model.isInstanceOf(q, 'CLOSED_SHELL'))) {
        closed = false;
        break;
      }
      if (!shells.length) closed = undefined;
    }
    faceCount.push(faces.length);
    const context = s.representations.get(rep.id)?.context;
    // A reader of its own per part: its cache of bound instances (most of the geometry's) goes with the part.
    let brepModel;
    if (!read) {
      const own = new Reader(model);
      brepModel = stepBrep(own, geometry, { length: mm, angle: context?.planeAngleUnit?.factor ?? 1,
        ...(opts.repairNestedEdges === false ? { repairNestedEdges: false } : {}),
        ...(context?.uncertainty !== undefined ? { uncertainty: context.uncertainty * 1000 } : {}) },
      (_message, severity, data) => say(severity, 'import.brep', data, rep.id)).brep;
      for (const x of own.diagnostics) say(x.severity, 'import.brep', { text: x.message,
        from: { code: x.code, data: x.data } }, x.id ?? rep.id);
    }
    const part: Part = {
      ...(read ? {} : { brep: {
        model: brepModel!,
        // Where it is before it's meshed (no bound: the model's first sphere, sceneBounds).
        ...(lo[0] === Infinity ? {} : { vertexBox: { min: [...lo] as Vec3, max: [...hi] as Vec3 } }),
      } }),
      ...(read ? fileMesh(read.mesh, rep.id, accuracy(rep.id, root)) : {}),
      name: rep.name, sources: [src(rep.id)], properties: { representation: rep.types.join('+') },
      origin, ...(closed === undefined ? {} : { closed }),
    };
    if (s.representations.get(rep.id)?.context?.lengthUnit === undefined) say('warning', 'import.noLengthUnit', {},
      rep.id);

    // Face materials: each face's style resolved up through its shell, solid and the representation, within the part.
    const resolved = new Map<number, Style | null>();
    const resolve = (p: number, depth = 0): Style | null => {
      let st = resolved.get(p);
      if (st !== undefined) return st;
      const own = ownStyle(p);
      let up: Style | null = null;
      if (depth < 8) {
        for (const q of model.referrers(p)) {
          if (!inPart.has(q) || model.isInstanceOf(q, 'STYLED_ITEM')) continue;
          up = resolve(q, depth + 1);
          if (up) break;
        }
      }
      st = own || up ? { ...(up ?? {}), ...(own ?? {}) } : null;
      resolved.set(p, st);
      return st;
    };
    const faceMaterial = new Map<number, number>();
    const counts = new Map<number, number>();
    for (const f of faces) {
      const m = materialOf(resolve(f) ?? undefined, undefined, true);
      if (m === undefined) continue;
      faceMaterial.set(f, m);
      counts.set(m, (counts.get(m) ?? 0) + 1);
    }
    if (counts.size && faceMaterial.size === faces.length) {
      // Every face has a colour: the most common is the part's, the others per face.
      const main = [...counts].sort((a, b) => b[1] - a[1])[0]![0];
      part.material = main;
      const others = [...faceMaterial].filter(([, m]) => m !== main).map(([f, m]) => ({ face: r.id(f), material: m }));
      if (others.length) part.faceMaterials = others;
    } else if (counts.size) {
      // Some faces have none: those stay unstyled (the viewer's default), so the colours go per face.
      part.faceMaterials = [...faceMaterial].map(([f, m]) => ({ face: r.id(f), material: m }));
    } else {
      // No faces (wireframe, points) or no styled faces: the style of the representation or its items.
      const m = materialOf(resolve(root) ?? items.map((q) => resolve(q)).find((x) => x) ?? undefined);
      if (m !== undefined) part.material = m;
    }
    // Hidden when every drawn item is (a placement among the items, as an assembly's placements refer to, isn't).
    const topStyles = geometry.map((q) => resolve(q));
    if (topStyles.length && topStyles.every((x) => x?.invisible)) part.properties.invisible = true;
    parts.push(part);
  }
  if (annotations) {
    say('info', 'import.annotations', { count: annotations, representations: annotated });
  }

  progress?.({ phase: 'assembly' });
  mergeTessellations();

  // A product's tessellation of its B-rep (both its representations) becomes a file mesh of the B-rep's part, and its
  // own part goes: paired by the tessellation's links to the B-rep (a solid's to its
  // MANIFOLD_SOLID_BREP, faces' to their faces) where it has them, else with the product's one B-rep part with faces;
  // with several and no links, or claimed by two products, it stays a part of its own (a warning). Linked faces take
  // their B-rep face's id, so a face is one face in either.
  function mergeTessellations(): void {
    const target = new Map<number, number | null>(); // tessellated part -> B-rep part (null: conflicting)
    const moves = new Map<number, Mat4>();
    s.products.forEach((_, i) => {
      const reps = productRepresentations(s, i).filter((x) => partOf.has(x.representation));
      const breps = reps.filter((x) => { const p = partOf.get(x.representation)!;
        return parts[p]!.brep !== undefined && !onlyTessellated[p] && faceCount[p]! > 0; });
      for (const t of reps) {
        const tp = partOf.get(t.representation)!;
        const faces = tessellatedFaces.get(tp);
        if (!faces?.length) continue;
        const links = new Set<number>();
        for (const q of [...partGeometry[tp]!, ...faces]) {
          const l = r.ref(q, 'geometric_link');
          const part = l >= 0 ? partOfPosition.get(l) : undefined;
          if (part !== undefined && breps.some((x) => partOf.get(x.representation) === part)) links.add(part);
        }
        const b = links.size === 1 ? breps.find((x) => partOf.get(x.representation) === [...links][0])
          : links.size === 0 && breps.length === 1 ? breps[0] : undefined;
        if (!b) {
          if (breps.length) say('warning', 'import.tessellationBeside', { breps: breps.length }, t.representation);
          continue;
        }
        const bp = partOf.get(b.representation)!;
        if (target.has(tp) && target.get(tp) !== bp) { target.set(tp, null); continue; }
        const inv = math.invertAffine(b.transform);
        if (!inv) continue;
        target.set(tp, bp);
        moves.set(tp, rescaled(math.multiply(inv, t.transform), mmOf(b.representation), mmOf(t.representation)));
      }
    });
    const merged = [...target].filter(([, b]) => b !== null) as [number, number][];
    for (const [tp] of target) {
      if (target.get(tp) === null) say('warning', 'import.tessellationClaimed', {}, partRep[tp]);
    }
    if (!merged.length) return;
    for (const [tp, bp] of merged) {
      const t = parts[tp]!, b = parts[bp]!;
      const file = t.meshesFromFile![0]!;
      const mesh = moveMesh(file, moves.get(tp)!);
      // Linked faces as their B-rep face; others keep their own id and colour.
      const faces = tessellatedFaces.get(tp)!;
      mesh.faces = mesh.faces.map((f, k) => {
        const l = r.ref(faces[k]!, 'geometric_link');
        return l >= 0 && partOfPosition.get(l) === bp && model.isInstanceOf(l, 'FACE') ? { ...f, source: r.id(l) } : f;
      });
      const own = new Set(mesh.faces.map((f) => f.source));
      const colours = new Map((t.faceMaterials ?? []).map((x) => [x.face, x.material]));
      for (const f of faces) {
        const id = r.id(f), m = colours.get(id) ?? t.material;
        if (own.has(id) && m !== undefined && m !== b.material) {
          (b.faceMaterials ??= []).push({ face: id, material: m });
        }
      }
      (b.meshesFromFile ??= []).push(mesh);
      recordsAt.set(mesh, { mesh: partRep[tp]!, keyed: partRep[bp]! });
      for (const x of t.sources) b.sources.push(x);
      for (const [q, p] of partOfPosition) if (p === tp) partOfPosition.set(q, bp);
      partOf.delete(partRep[tp]!);
    }
    // Renumber the parts left.
    const gone = new Set(merged.map(([tp]) => tp));
    const renumber = new Map<number, number>();
    let n = 0;
    parts.forEach((_, i) => { if (!gone.has(i)) renumber.set(i, n++); });
    const kept = parts.filter((_, i) => !gone.has(i));
    parts.length = 0;
    for (const x of kept) parts.push(x);
    for (const [k, p] of partOf) partOf.set(k, renumber.get(p)!);
    for (const [k, p] of partOfPosition) partOfPosition.set(k, renumber.get(p)!);
  }

  // The records our export wrote on each file mesh (what it was made with, its faces' records, those the fallback
  // made and those withheld), where they read whole; else a warning, the mesh judged again. Its stated accuracy is the
  // file's accuracy parameters, never the records'.
  for (const part of parts) for (const mesh of part.meshesFromFile ?? []) {
    // (Which vertices are one point: a tessellated face says only by position.)
    classesByPosition(mesh);
    const at = recordsAt.get(mesh);
    if (!at) continue;
    const read = readMeshRecords(r, model.resolve(at.mesh), model.resolve(at.keyed));
    if (!read.found) continue;
    if (!read.ok) {
      say('warning', 'import.meshRecordsRefused', { why: read.why }, at.mesh);
      continue;
    }
    const { tessParams, faceTriageRecords, facesFromFallback, withheldFaces } = read.records;
    if (tessParams) mesh.tessParams = tessParams;
    if (faceTriageRecords) mesh.faceTriageRecords = faceTriageRecords;
    if (facesFromFallback) mesh.facesFromFallback = facesFromFallback;
    if (withheldFaces?.length) mesh.withheldFaces = withheldFaces;
  }

  // Parts with a generic name (blank, NONE, #123) take the name of the first product that uses them, if it has one.
  s.products.forEach((p, i) => {
    for (const { representation } of productRepresentations(s, i)) {
      const part = partOf.get(representation);
      const name = productName(p);
      if (part !== undefined && genericName(parts[part]!.name) && !genericName(name)) parts[part]!.name = name;
    }
  });

  // Components, one per product definition.
  const components: Component[] = s.products.map((p, i) => {
    const c: Component = {
      name: productName(p), sources: [src(p.id), ...(p.productId >= 0 ? [src(p.productId)] : [])],
      properties: Object.fromEntries(Object.entries({
        partNumber: p.partNumber, version: p.version, description: p.description, definitionId: p.definitionId,
        lifeCycleStage: p.lifeCycleStage,
      }).filter(([, v]) => v !== undefined)) as Record<string, string>,
      parts: [], children: [],
    };
    const mainMm = mmOf(p.shapes[0]);
    for (const { representation, transform } of productRepresentations(s, i)) {
      const part = partOf.get(representation);
      if (part === undefined) continue;
      const ref: Component['parts'][number] = { part, transform: rescaled(transform, mainMm, mmOf(representation)) };
      if (parts[part]!.properties.invisible) ref.visible = false;
      c.parts.push(ref);
    }
    const ext = p.documents.find((d) => d.external);
    if (ext) c.external = { uri: ext.name, format: 'step' };
    // A style on the product's own (assembly) representation applies to everything in it.
    const main = p.shapes[0];
    if (main !== undefined && !partOf.has(main)) {
      const m = materialOf(ownStyle(model.resolve(main)));
      if (m !== undefined) c.material = m;
    }
    return c;
  });

  // Occurrences: child millimetres -> parent millimetres.
  const childIndex = new Map<number, number>(); // occurrence index -> index in its parent's children
  s.occurrences.forEach((o, i) => {
    const parentMm = mmOf(s.products[o.parent]!.shapes[0]), childMm = mmOf(s.products[o.child]!.shapes[0]);
    const t = rescaled(o.transform ?? math.identity(), parentMm, childMm);
    const props: Record<string, string> = { kind: o.kind };
    if (o.occurrenceId) props.occurrenceId = o.occurrenceId;
    if (o.referenceDesignator) props.referenceDesignator = o.referenceDesignator;
    const occ: Component['children'][number] = { component: o.child, transform: t, sources: [src(o.id)],
      properties: props };
    if (o.name) occ.name = o.name;
    if (o.occurrenceId) occ.occurrenceId = o.occurrenceId;
    childIndex.set(i, components[o.parent]!.children.length);
    components[o.parent]!.children.push(occ);
  });
  const roots = s.roots.map((i) => ({ component: i, transform: math.identity(), sources: [], properties: {} }));

  // Instance overrides: context-dependent overriding styles, whose context is the representation relationships from
  // the root down to the instance.
  const occurrenceByRelationship = new Map<number, number>();
  s.occurrences.forEach((o, i) => {
    if (o.source.relationship !== undefined) occurrenceByRelationship.set(o.source.relationship, i); });
  const overrides: Scene['overrides'] = [];
  for (const st of styles.styled) {
    if (!st.context) continue;
    const occs = st.context.map((id) => occurrenceByRelationship.get(id));
    if (!occs.length || occs.some((o) => o === undefined)) {
      say('warning', 'import.styleContext', {}, st.id); continue; }
    const first = s.occurrences[occs[0]!]!;
    const rootIndex = roots.findIndex((x) => x.component === first.parent);
    const chainOk = occs.every((o, k) => k === 0 || s.occurrences[o!]!.parent === s.occurrences[occs[k - 1]!]!.child);
    if (rootIndex < 0 || !chainOk) {
      say('warning', 'import.styleByContext', { kind: 'notChain' }, st.id); continue; }
    const path = [rootIndex, ...occs.map((o) => childIndex.get(o!)!)];
    const target = model.resolve(st.item);
    const material = materialOf(st.style, st.id);
    const ov: Scene['overrides'][number] = { path, sources: [src(st.id)] };
    if (st.style.invisible) ov.visible = false;
    const face = isFace(target) ? partOfPosition.get(target) : undefined;
    if (face !== undefined) {
      if (material !== undefined) ov.faceMaterials = [{ part: face, face: st.item, material }];
    } else if (material !== undefined) {
      ov.material = material;
    }
    overrides.push(ov);
  }

  // OCCT's writer gives an instance its own style by an overriding styled item whose PRESENTATION_STYLE_BY_CONTEXT's
  // context is a shape representation defining the occurrence's placement shape (SDR -> PDS -> NAUO), and its reader
  // reads them so. Part 46 makes such a style a presentation context's (a view's), and the styling practice doesn't use
  // it, so it's read so only in files OCCT wrote (FILE_NAME's preprocessor or originating system); elsewhere, and
  // where the context isn't an occurrence's, the style isn't the default look (ownStyle) and is ignored.
  const fileName = file.headerEntity('FILE_NAME')?.attrs;
  const byOcct = [4, 5].some((i) => { const v = fileName?.[i]; return v?.k === 'str' && /open cascade/i.test(v.v); });
  if (byOcct && styles.styled.some((st) => st.presentationContext && !st.context)) {
    const occurrenceByNauo = new Map<number, number>();
    s.occurrences.forEach((o, i) => { if (o.kind === 'nauo') occurrenceByNauo.set(o.id, i); });
    // Shape representation id -> the occurrence whose placement shape it defines.
    const occurrenceByRep = new Map<number, number>();
    for (const p of model.instancesOf('SHAPE_DEFINITION_REPRESENTATION')) {
      const o = occurrenceByNauo.get(r.id(r.ref(r.ref(p, 'definition'), 'definition')));
      const rep = r.ref(p, 'used_representation');
      if (o !== undefined && rep >= 0) occurrenceByRep.set(r.id(rep), o);
    }
    // Every path from a root to a component: an occurrence of a component placed several times styles each placement.
    const pathsTo = (c: number, seen: Set<number> = new Set()): number[][] => {
      if (seen.has(c)) return [];
      const next = new Set(seen).add(c);
      const out = roots.flatMap((x, k) => (x.component === c ? [[k]] : []));
      s.occurrences.forEach((o, i) => { if (o.child === c && childIndex.has(i)) for (const p of pathsTo(o.parent, next))
        out.push([...p, childIndex.get(i)!]); });
      return out;
    };
    for (const st of styles.styled) {
      if (!st.presentationContext || st.context) continue;
      const occs = [...new Set(st.presentationContext.flatMap((id) => {
        const o = occurrenceByRep.get(id); return o === undefined ? [] : [o]; }))];
      if (occs.length !== 1) {
        say('warning', 'import.styleByContext', { kind: 'notOccurrence' }, st.id); continue; }
      const o = occs[0]!;
      const target = model.resolve(st.item);
      const material = materialOf(st.style, st.id);
      const face = isFace(target) ? partOfPosition.get(target) : undefined;
      for (const path of pathsTo(s.occurrences[o]!.parent)) {
        const ov: Scene['overrides'][number] = { path: [...path, childIndex.get(o)!], sources: [src(st.id)] };
        if (st.style.invisible) ov.visible = false;
        if (material !== undefined) {
          if (face !== undefined) ov.faceMaterials = [{ part: face, face: st.item, material }];
          else ov.material = material;
        }
        overrides.push(ov);
      }
      say('info', 'import.styleByContext', { kind: 'asOcct' }, st.id);
    }
  }

  // Layers.
  const layers: Layer[] = styles.layers.map((l) => {
    const layer: Layer = { name: l.name, visible: !l.invisible, parts: [], faces: [], sources: [src(l.id)] };
    if (l.description) layer.description = l.description;
    for (const id of l.items) {
      const q = model.resolve(id);
      const part = partOfPosition.get(q);
      if (part === undefined) continue;
      if (isFace(q)) layer.faces.push({ part, face: id });
      else if (!layer.parts.includes(part)) layer.parts.push(part);
    }
    return layer;
  });

  // (A parser's coded diagnostic carried as import.step, its code and data kept.)
  const convert = (d: StepDiagnostic): Diagnostic => ({
    ...coded(d.severity, 'import.step', { text: d.message, code: d.code, data: d.data }),
    ...(d.id === undefined ? {} : { source: src(d.id) }) });
  // The header as written (FILE_DESCRIPTION, FILE_NAME), lists as arrays of their strings; `author` the names that
  // aren't placeholders (authorOf).
  const header = (type: string, i: number) => { const v = file.headerEntity(type)?.attrs[i];
    return v?.k === 'str' ? v.v : undefined; };
  const strings = (type: string, i: number) => { const v = file.headerEntity(type)?.attrs[i];
    return v?.k === 'list' ? v.v.flatMap((x) => (x.k === 'str' ? [x.v] : [])) : undefined; };
  const authors = strings('FILE_NAME', 2);
  const scene: Scene = {
    unit: 'millimetre', components, roots, parts, materials, layers, overrides,
    properties: Object.fromEntries(Object.entries({
      format: 'step', name: header('FILE_NAME', 0), timeStamp: header('FILE_NAME', 1),
      author: authors && authorOf(authors), authors, organizations: strings('FILE_NAME', 3),
      originatingSystem: header('FILE_NAME', 5), preprocessorVersion: header('FILE_NAME', 4),
      authorization: header('FILE_NAME', 6), description: strings('FILE_DESCRIPTION', 0),
      implementationLevel: header('FILE_DESCRIPTION', 1), schemas: file.schemaNames.join(', ') || undefined,
    }).filter(([, v]) => v !== undefined)) as Properties,
    diagnostics: [...file.diagnostics.map(convert), ...model.diagnostics.map(convert), ...sem.diagnostics.map(convert),
      ...diagnostics],
  };
  // The file's length unit, for exports that can name theirs (3MF): its first root product's main shape
  // representation's, else its first part's.
  const top = s.roots[0] !== undefined ? s.products[s.roots[0]]?.shapes[0] : undefined;
  scene.sourceUnit = mmOf(top !== undefined && s.representations.get(top)?.context?.lengthUnit ? top : partRep[0]);
  // Rows made after import (healing's) take ids above the file's, as the builder's copies do.
  scene.firstFreshId = largestIdOf(r) + 1;
  // (A product with one shape and nothing else a part reference where it's placed: cad-scene's leafParts.)
  leafParts(scene);
  // Placements a rotation and a translation, their stretches baked into copies (cad-scene's rigid.ts).
  rigidPlacements(scene);
  dropEmptyAssemblies(scene);
  if (opts.dropDegenerate ?? true) dropSourceDegenerate(scene);
  thinSourceMeshes(scene, { octNormals: opts.octNormals ?? true });
  boundScene(scene);
  giveSceneIds(scene);
  giveMeshIds(scene);
  return { scene, model, semantics: sem, partOf };
}

/** A product's name, else (blank) its part number. */
function productName(p: { name: string; partNumber: string }): string {
  return p.name.trim() || !p.partNumber.trim() ? p.name : p.partNumber;
}

/**
 * Names that say nothing of the part: blank, NONE, or an instance id such as #830 (as some writers name
 * representations).
 */
function genericName(name: string): boolean {
  return /^\s*(none|#\d+)?\s*$/i.test(name);
}
