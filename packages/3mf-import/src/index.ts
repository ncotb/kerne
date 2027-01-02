// 3MF (core specification, the Materials extension's colours, the Production extension's model parts) to the scene
// model (the package's README.md), read by our own zip and XML readers in pieces. The scene is built directly, as
// 3MF already separates definitions from uses: mesh objects are parts (their meshes file meshes), components objects
// components, and the build's items the roots: a components object's a root occurrence, a mesh object's a root part (no
// made-up node holding them; the item's part number, UUID and metadata its properties). Vertices stay in their model
// part's unit (the part's `unit`), and transforms carry the conversion to millimetres; a transform is in the unit of
// the model part it's written in, and an object in another model part (the Production extension) is converted from
// that part's unit first (the extension doesn't say; each part's `unit` is honoured).
//
//   faces and normals: cad-scene's buildMesh (a face per colour; normals by a crease angle).
//   closed: `type="model"` true (3MF requires a closed manifold), `surface` false, other types unknown.
//   colours: basematerials (with alpha) and colorgroup, sRGB; other property groups (textures, composites,
//     multiproperties) are noted, and what uses them has no colour of its own.
//   properties: an object's or item's type, part number, Production UUID and metadata (by name as written).
//   persistentId: an object's, component's or item's Production UUID, the id the file keeps across revisions.
//   our files with extras: the scene they were written from, as far as 3MF holds it (ours.ts).

import { authorOf, boundScene, coded, dropEmptyAssemblies, dropSourceDegenerate, giveMeshIds, giveSceneIds, leafParts,
  multiply, propertiesFrom, rigidPlacements, thinSourceMeshes, type Component, type Diagnostic, type DiagnosticCode,
  type DiagnosticData, type Mat4, type Material, type Occurrence, type Part, type Properties, type Scene,
  type SourceId } from '@ncotb/cad-scene';
import { readModel, type ItemDef, type ModelFile, type ObjectDef } from './model.ts';
import { oursFromTree } from './ours.ts';
import { XmlTokenizer } from './xml.ts';
import { entryText, inflateEntry, partKey, readZip, type ZipEntry } from './zip.ts';

/** How `import3mf` reads a package; every option has a default. */
export interface ThreeMfImportOptions {
  /** Edges between triangles whose normals differ by more than this (radians) shade sharp. Default 30 degrees. */
  creaseAngle?: number;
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
}

/** What `import3mf` read. */
export interface ThreeMfImport {
  /** The scene, in millimetres, with rigid placements; empty where the package can't be read. */
  scene: Scene;
  /** The problems found, the scene's own `diagnostics` (the same array). */
  diagnostics: Diagnostic[];
}

/** The default `creaseAngle`: 30 degrees, in radians. */
export const DEFAULT_CREASE_ANGLE = Math.PI / 6;
const MODEL_RELATIONSHIP = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';
const DEFAULT_ROOT = '3D/3dmodel.model';

/** A warning with its code and data, placed in the file where `source` is given. */
export type Warn = <C extends DiagnosticCode>(code: C, data: DiagnosticData[C], source?: SourceId) => void;

/** Reads a 3MF package. Problems in the file are diagnostics. */
export function import3mf(input: Uint8Array, opts: ThreeMfImportOptions = {}): ThreeMfImport {
  const r = read(input, opts);
  // (A components object of one mesh object and nothing else a part placed: cad-scene's leafParts.)
  leafParts(r.scene);
  // Placements a rotation and a translation, their stretches baked into copies (cad-scene's rigid.ts).
  rigidPlacements(r.scene, { keepMeasures: true });
  dropEmptyAssemblies(r.scene);
  if (opts.dropDegenerate ?? true) dropSourceDegenerate(r.scene);
  thinSourceMeshes(r.scene, { octNormals: opts.octNormals ?? true });
  boundScene(r.scene);
  giveSceneIds(r.scene);
  giveMeshIds(r.scene);
  return r;
}

function read(input: Uint8Array, opts: ThreeMfImportOptions): ThreeMfImport {
  const diagnostics: Diagnostic[] = [];
  const scene: Scene = { unit: 'millimetre', components: [], roots: [], parts: [], materials: [], layers: [],
    overrides: [], properties: { format: '3mf' }, diagnostics };
  const warn: Warn = (code, data, source) => diagnostics.push({ ...coded('warning', code, data),
    ...(source ? { source } : {}) });
  const fail = <C extends DiagnosticCode>(code: C, data: DiagnosticData[C]) => {
    diagnostics.push(coded('error', code, data));
    return { scene, diagnostics };
  };

  let zip: Map<string, ZipEntry>;
  try {
    zip = readZip(input);
  } catch (e) {
    return fail('import.not3mf', { error: (e as Error).message });
  }
  const rootPath = rootModel(input, zip, warn);
  const crease = opts.creaseAngle ?? DEFAULT_CREASE_ANGLE;
  const files = new Map<string, ModelFile | undefined>();
  const load = (path: string): ModelFile | undefined => {
    const key = partKey(path);
    if (files.has(key)) return files.get(key);
    const e = zip.get(key);
    let file: ModelFile | undefined;
    if (!e) warn('import.modelPartMissing', { path });
    else {
      try {
        const decoder = new TextDecoder();
        file = readModel(e.name, (piece) => {
          inflateEntry(input, e, (bytes) => piece(decoder.decode(bytes, { stream: true })));
          piece(decoder.decode());
        }, crease, diagnostics);
      } catch (err) {
        warn('import.modelPartUnread', { path, error: (err as Error).message });
      }
    }
    files.set(key, file);
    return file;
  };
  const root = load(rootPath);
  if (!root) return fail('import.noModel', { path: rootPath });

  const sourceOf = (f: ModelFile, id: number): SourceId => ({ format: f === root ? '3mf' : `3mf:/${f.path}`, id });
  // A production UUID as the id the file keeps across revisions (beside the properties' `uuid`, which people see).
  const pid = (uuid: string | undefined) => (uuid ? { persistentId: uuid } : {});
  const propertiesOf = (o: { type?: string; partnumber?: string; uuid?: string; metadata: Record<string, string> }):
    Properties => ({ ...(o.type !== undefined ? { type: o.type } : {}),
      ...(o.partnumber !== undefined ? { partNumber: o.partnumber } : {}), ...(o.uuid ? { uuid: o.uuid } : {}),
      ...(Object.keys(o.metadata).length ? { metadata: o.metadata } : {}) });

  // Scene materials, one per property group entry used.
  const materials = new Map<string, number | undefined>();
  // Our files with extras: the colour slots that were the exporter's default colour (no scene material).
  let slots: unknown;
  try { slots = JSON.parse(root.metadata['kerne:materials'] ?? 'null'); } catch { slots = null; }
  const material = (f: ModelFile, pid: number, at: number, by: SourceId): number | undefined => {
    const key = `${f.path}#${pid}:${at}`;
    if (materials.has(key)) return materials.get(key);
    if (f === root && pid === 1 && Array.isArray(slots) && slots[at] === null) {
      materials.set(key, undefined);
      return undefined;
    }
    const g = f.groups.get(pid);
    let m: number | undefined;
    if (!g) warn('import.noColour', { path: f.path, group: pid, why: 'undefined' }, by);
    else if (g.kind !== 'basematerials' && g.kind !== 'colorgroup') {
      if (![...materials.keys()].some((k) => k.startsWith(`${f.path}#${pid}:`))) {
        warn('import.noColour', { path: f.path, group: pid, why: 'unread', kind: g.kind }, by);
      }
    } else if (!g.entries[at]) warn('import.noColour', { path: f.path, group: pid, why: 'noEntry', entry: at }, by);
    else {
      const e = g.entries[at];
      const made: Material = { color: e.color, opacity: e.opacity, sources: [sourceOf(f, pid)],
        ...(e.name ? { name: e.name } : {}) };
      m = scene.materials.push(made) - 1;
    }
    materials.set(key, m);
    return m;
  };

  const parts = new Map<ObjectDef, number>();
  const part = (f: ModelFile, o: ObjectDef): number => {
    let k = parts.get(o);
    if (k !== undefined) return k;
    const src = sourceOf(f, o.id);
    if (!o.mesh) warn('import.objectEmpty', { path: f.path, object: o.id }, src);
    const own = o.pid !== undefined ? material(f, o.pid, o.pindex ?? 0, src) : undefined;
    const faceMaterials = (o.mesh?.faceProperties ?? []).flatMap((p, k) => {
      const m = p ? material(f, p[0], p[1], src) : undefined;
      const face = o.mesh!.mesh.faces[k]!.source;
      return m !== undefined && m !== own && face !== null ? [{ face, material: m }] : [];
    });
    const p: Part = { name: o.name ?? `object ${o.id}`, sources: [src], properties: propertiesOf(o), ...pid(o.uuid),
      origin: o.mesh ? [...o.mesh.mesh.origin] : [0, 0, 0],
      ...(o.mesh ? { meshesFromFile: [Object.assign(o.mesh.mesh, { provenance: 'file' as const })] } : {}),
      ...(own !== undefined ? { material: own } : {}), ...(faceMaterials.length ? { faceMaterials } : {}),
      ...(o.type === 'model' ? { closed: true } : o.type === 'surface' ? { closed: false } : {}) };
    parts.set(o, (k = scene.parts.push(p) - 1));
    return k;
  };

  /** What a component or item refers to: its model part and object, or undefined (said). */
  const target = (f: ModelFile, c: { objectid: number; path?: string }, element: 'component' | 'build item',
    src?: SourceId) => {
    let tf: ModelFile | undefined = f;
    if (c.path !== undefined) {
      if (f !== root) {
        warn('import.referenceSkipped', { path: f.path, element, why: 'notRoot', to: c.path }, src);
        return undefined;
      }
      tf = load(c.path);
      if (!tf) return undefined;
    }
    const o = tf.objects.get(c.objectid);
    if (!o) {
      warn('import.referenceSkipped', { path: tf.path, element, why: 'undefined', object: c.objectid }, src);
      return undefined;
    }
    return { file: tf, object: o };
  };
  /**
   * A placement in a model part's unit (`u` millimetres per it) as one in millimetres: its translation scaled (as
   * scaling(u) M scaling(1 / u), with every bit of the rest kept). Meshes are millimetres whatever their file's unit.
   */
  const inMm = (m: Mat4, u: number): Mat4 => {
    const out = Float64Array.from(m);
    for (const j of [12, 13, 14]) out[j]! *= u;
    return out;
  };

  const components = new Map<ObjectDef, number>();
  const building = new Set<ObjectDef>();
  const component = (f: ModelFile, o: ObjectDef): number | undefined => {
    const src = sourceOf(f, o.id);
    if (building.has(o)) { warn('import.objectCycle', { path: f.path, object: o.id }, src); return; }
    const done = components.get(o);
    if (done !== undefined) return done;
    building.add(o);
    const comp: Component = { name: o.name ?? `object ${o.id}`, sources: [src], properties: propertiesOf(o),
      ...pid(o.uuid), parts: [], children: [] };
    const index = scene.components.push(comp) - 1;
    components.set(o, index);
    for (const c of o.components!) {
      const t = target(f, c, 'component', src);
      if (!t) continue;
      if (t.object.components) {
        const child = component(t.file, t.object);
        if (child !== undefined) comp.children.push(occurrence(child, t, c.transform, f.unit, c.uuid));
      } else comp.parts.push({ part: part(t.file, t.object), transform: inMm(c.transform, f.unit), ...pid(c.uuid) });
    }
    building.delete(o);
    return index;
  };
  const occurrence = (child: number, t: { file: ModelFile; object: ObjectDef }, m: Mat4, ur: number,
    uuid: string | undefined, item?: ItemDef): Occurrence => ({ component: child,
    transform: inMm(m, ur), ...(t.object.name ? { name: t.object.name } : {}),
    sources: [sourceOf(t.file, t.object.id)], properties: item ? propertiesOf(item) : uuid ? { uuid } : {},
    ...pid(uuid) });

  // The file's metadata (its root model's, by name as written; not our kerne: entries, read below); `author` the
  // Designer's, if not a placeholder (authorOf).
  const author = root.metadata.Designer !== undefined ? authorOf([root.metadata.Designer]) : undefined;
  const metadata = Object.fromEntries(Object.entries(root.metadata).filter(([k]) => !k.startsWith('kerne:')));
  const own: Properties = { format: '3mf', unit: root.unitName, ...(author ? { author } : {}),
    ...(Object.keys(metadata).length ? { metadata } : {}),
    ...(root.buildUuid ? { uuid: root.buildUuid } : {}) };
  // Our files with extras: the tree they were written from (ours.ts).
  if (root.metadata['kerne:tree'] !== undefined) {
    const ours = oursFromTree(root, (k) => {
      const item = root.build[k];
      const t = item ? target(root, item, 'build item') : undefined;
      return t && !t.object.components ? { object: t.object, matrix: inMm(item!.transform, root.unit) } : undefined;
    }, warn, own);
    if (ours) {
      for (const d of ours.diagnostics) diagnostics.push(d);
      ours.scene.diagnostics = diagnostics;
      return { scene: ours.scene, diagnostics };
    }
  }

  // The build: one components item is the root; anything else, a root component holding the items.
  const items = root.build.flatMap((item) => {
    const t = target(root, item, 'build item');
    return t ? [{ item, ...t }] : [];
  });
  // (Our exporter's assembly build wraps several roots in one object without a name: with our extras, they're the
  // roots; without, the file is read as anyone's.)
  const ours = /^kerne 3mf-export/.test(root.metadata.Application ?? '') && Array.isArray(slots);
  const wrapper = items.length === 1 && ours && items[0]!.object.components && items[0]!.object.name === undefined
    ? items[0]! : undefined;
  if (wrapper) {
    const { item, file, object } = wrapper;
    for (const c of object.components!) {
      const t = target(file, c, 'component');
      if (!t) continue;
      const m = multiply(item.transform, c.transform);
      if (t.object.components) {
        const k = component(t.file, t.object);
        if (k !== undefined) scene.roots.push(occurrence(k, t, m, root.unit, c.uuid));
      } else (scene.rootParts ??= []).push({ part: part(t.file, t.object), transform: inMm(m, root.unit),
        ...(c.uuid ? { properties: { uuid: c.uuid } } : {}), ...pid(c.uuid) });
    }
  } else if (items.length) {
    for (const { item, file, object } of items) {
      if (object.components) {
        const c = component(file, object);
        if (c !== undefined) scene.roots.push(occurrence(c, { file, object }, item.transform, root.unit, item.uuid,
          item));
      } else {
        const properties = propertiesOf(item);
        (scene.rootParts ??= []).push({ part: part(file, object), transform: inMm(item.transform, root.unit),
          ...(Object.keys(properties).length ? { properties } : {}), ...pid(item.uuid) });
      }
    }
  } else warn('import.buildEmpty', {});

  scene.sourceUnit = root.unit;
  // (Our assembly with extras: the scene's properties apart, as there's no tree.)
  let source: unknown;
  try { source = JSON.parse(root.metadata['kerne:properties'] ?? 'null'); } catch { source = undefined; }
  const ok = source && typeof source === 'object' && !Array.isArray(source);
  if (!ok && source !== null) warn('import.ourProperties', {});
  scene.properties = propertiesFrom(ok ? source as Properties : {}, own);
  return { scene, diagnostics };
}

/** The root model part's path, by the package's relationships (else the usual path, said). */
function rootModel(input: Uint8Array, zip: Map<string, ZipEntry>, warn: Warn): string {
  const rels = zip.get(partKey('_rels/.rels'));
  let found: string | undefined;
  if (rels) {
    try {
      new XmlTokenizer({
        start: (name, attrs) => {
          if (found || name.replace(/^.*:/, '') !== 'Relationship') return;
          let type: string | undefined, targetPath: string | undefined;
          for (let i = 0; i < attrs.length; i += 2) {
            if (attrs[i] === 'Type') type = attrs[i + 1];
            if (attrs[i] === 'Target') targetPath = attrs[i + 1];
          }
          if (type === MODEL_RELATIONSHIP && targetPath) found = targetPath;
        },
        end: () => {}, problem: () => {},
      }).feed(entryText(input, rels));
    } catch (e) {
      warn('import.relationshipsUnread', { error: (e as Error).message });
    }
  }
  if (!found) warn('import.relationshipsNoModel', { path: DEFAULT_ROOT });
  return found ?? DEFAULT_ROOT;
}
