// Mesh records through a STEP file (records.ts, and step-import's records.ts reading them): written only with
// meshRecords, beside the B-rep, on a part with a product and on one without; read back as written whatever the file's
// ids; refused once either representation is edited; not written where a face has no place. And the standard
// containers every mesh gets: the alternative-shape marker and the tessellated validation properties.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrepBuilder, type BrepData } from '@ncotb/cad-brep';
import { CHECK, hasCode, identity, MESH_RECORDS_ATTRIBUTE, type Mesh, type MeshRecords, type Part,
  type Scene, sceneProblems, type TessellationParameters } from '@ncotb/cad-scene';
import { openModel, parseStep, Reader, type Value } from '@ncotb/step-parser';
import { box } from '../../cad-brep/test/models.ts';
import { emptyRecords } from '../../cad-scene/src/records.ts';
import { importStep, readMeshRecords } from '../../step-import/src/index.ts';
import { exportStep, type StepExportOptions } from '../src/index.ts';
import { instanceLookup, recordsChunks } from '../src/records.ts';

function cube(idBase: number): BrepData {
  const b = new BrepBuilder({ uncertainty: 1e-6 });
  const solid = b.addBody({ kind: 'solid', members: [{ ref: box(b, [1, 1, 1], [0, 0, 0], idBase), sense: true }],
    id: idBase + 100 });
  b.addItem({ kind: 'body', ref: solid, id: idBase + 101 });
  return b.finish();
}

const params: TessellationParameters = { primaryBackend: 'kerne', primaryBackendVersion: '1', target: 'rendering',
  deflectionLimitMillimeters: 0.05, surfaceAngleLimitDegrees: 20, edgeAngleLimitDegrees: 10,
  minTriCornerLimitDegrees: 0, keepFailingFaces: false };

/** The cube's mesh: a triangle on each of its first two faces; records of three, the third withheld. */
function slot(idBase: number): Mesh & MeshRecords {
  const f = [idBase + 21, idBase + 22, idBase + 23];
  const r = emptyRecords(f, 1.75);
  r.triangles.set([1, 1, 0]), r.area.set([0.5, 0.5, NaN]), r.maxSurfaceDeflectionMillimeters.set([1e-3, 2e-3, NaN]);
  r.deflectionCheck.set([CHECK.measured, CHECK.sampled, CHECK.unmeasured]), r.holeEdges.set([0, 0, 4]);
  return { origin: [0, 0, 0], provenance: 'tessellated', tessParams: params, faceTriageRecords: r,
    facesFromFallback: [f[1]!], withheldFaces: [f[2]!],
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), indices: new Uint32Array([0, 1, 2, 0, 1, 3]),
    faces: [{ source: f[0]!, start: 0, count: 3 }, { source: f[1]!, start: 3, count: 3 }] };
}
const records = (m: MeshRecords): MeshRecords => ({ tessParams: m.tessParams, faceTriageRecords: m.faceTriageRecords,
  facesFromFallback: m.facesFromFallback, withheldFaces: m.withheldFaces });

/** Part 0 placed as its own product; part 1 a component's own part, without one. */
function scene(): Scene {
  const part = (name: string, idBase: number, id: number): Part => ({ name, sources: [{ format: 'step', id }],
    properties: {}, origin: [0, 0, 0], brep: { model: cube(idBase) }, meshForExport: slot(idBase) });
  return { unit: 'millimetre', parts: [part('a', 0, 300), part('b', 1000, 301)], materials: [], layers: [],
    overrides: [], properties: {}, diagnostics: [],
    components: [{ name: 'top', sources: [], properties: {}, parts: [{ part: 1, transform: identity() }],
      children: [] }],
    roots: [{ component: 0, transform: identity(), sources: [], properties: {} }],
    rootParts: [{ part: 0, transform: identity() }] };
}

const write = (s: Scene, opts: StepExportOptions) => {
  const x = exportStep(s, opts);
  return { text: Buffer.concat([...x.chunks]).toString('latin1'), diagnostics: x.diagnostics };
};

/** Each tessellated representation's records, by its B-rep's name, read from the file's text. */
async function readBack(text: string) {
  const model = await openModel(parseStep(Buffer.from(text, 'latin1')));
  const r = new Reader(model), out = new Map<string, ReturnType<typeof readMeshRecords>>();
  for (let p = 0; p < model.file.count; p++) {
    if (!r.is(p, 'SHAPE_REPRESENTATION_RELATIONSHIP') || r.is(p, 'REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION')) {
      continue;
    }
    const mesh = r.ref(p, 'rep_1'), brep = r.ref(p, 'rep_2');
    if (!r.is(mesh, 'TESSELLATED_SHAPE_REPRESENTATION')) continue;
    out.set(r.str(brep, 'name')!, readMeshRecords(r, mesh, brep));
  }
  return out;
}

test('records with meshRecords: read back as written, on a part with a product and one without', async () => {
  const s = scene();
  const { text, diagnostics } = write(s, { meshes: true, meshRecords: true });
  assert.deepEqual(diagnostics.filter((d) => d.severity !== 'info'), []);
  // (The faces keep their ids, so the records' faces read back as they were.)
  for (const id of [21, 22, 23, 1021, 1022, 1023]) assert.match(text, new RegExp(`\n#${id}=ADVANCED_FACE\\(`));
  assert.equal(text.split(`'${MESH_RECORDS_ATTRIBUTE}'`).length - 1, 4);
  const back = await readBack(text);
  assert.deepEqual([...back.keys()].sort(), ['a', 'b']);
  assert.deepEqual(back.get('a'), { found: true, ok: true, records: records(slot(0)) });
  assert.deepEqual(back.get('b'), { found: true, ok: true, records: records(slot(1000)) });
  // Without meshRecords, none; the meshes as before.
  const plain = write(s, { meshes: true }).text;
  assert.ok(!plain.includes(MESH_RECORDS_ATTRIBUTE));
  for (const v of (await readBack(plain)).values()) assert.deepEqual(v, { found: false });
});

test('records read by their faces\' places, whatever ids the file gives; refused once either graph is edited',
  async () => {
  const { text } = write(scene(), { meshes: true, meshRecords: true });
  // Every id moved by 5000: the faces read back under their new ids.
  const moved = text.replace(/#(\d+)/g, (_, n) => `#${Number(n) + 5000}`);
  const a = (await readBack(moved)).get('a')!;
  assert.ok(a.found && a.ok);
  assert.deepEqual(Array.from(a.records.faceTriageRecords!.entityId), [5021, 5022, 5023]);
  assert.deepEqual([a.records.facesFromFallback, a.records.withheldFaces], [[5022], [5023]]);
  // A point of the B-rep moved, a triangle of the mesh turned: refused by the digest. The header changed: read.
  const point = text.match(/\n(#\d+)=CARTESIAN_POINT\('',\(1\.,0\.,0\.\)\);/)!;
  const edits = [text.replace(point[0], point[0].replace('(1.,0.,0.)', '(1.,0.,0.5)')),
    text.replace(/\(\(1,2,3\)\)/, '((1,3,2))')];
  for (const e of edits) {
    assert.notEqual(e, text);
    const back = await readBack(e);
    assert.ok([...back.values()].some((v) => v.found && !v.ok && v.why === 'digest'));
  }
  const header = text.replace("FILE_NAME('',", "FILE_NAME('other',");
  assert.notEqual(header, text);
  for (const v of (await readBack(header)).values()) assert.ok(v.found && v.ok);
});

test('the text in several items, joined in their order', async () => {
  const { text } = write(scene(), { meshes: true, meshRecords: true });
  // (The writer's newline.)
  const NL = '\\X2\\000A\\X0\\';
  // Part a's attribute's one item split in two at a line's end, the second item listed after the first.
  const item = text.match(/\n#(\d+)=DESCRIPTIVE_REPRESENTATION_ITEM\('1','([^']*)'\);/)!;
  const lines = item[2]!.split(NL);
  const half = Math.floor(lines.length / 2);
  const first = lines.slice(0, half).join(NL) + NL, second = lines.slice(half).join(NL);
  const split = text.replace(item[0], `\n#${item[1]}=DESCRIPTIVE_REPRESENTATION_ITEM('1','${first}');`
    + `\n#99999=DESCRIPTIVE_REPRESENTATION_ITEM('2','${second}');`)
    .replace(new RegExp(`'${MESH_RECORDS_ATTRIBUTE}',\\(#${item[1]}\\)`),
      `'${MESH_RECORDS_ATTRIBUTE}',(#${item[1]},#99999)`);
  assert.equal(split.split('#99999').length - 1, 2);
  const back = await readBack(split);
  assert.deepEqual([...back.values()].map((v) => v.found && v.ok), [true, true]);
  // In the other order: no longer the records.
  const swapped = split.replace(`(#${item[1]},#99999)`, `(#99999,#${item[1]})`);
  assert.ok([...(await readBack(swapped)).values()].some((v) => v.found && !v.ok));
});

test('recordsChunks: lines whole, chunks at most the size asked; undefined when a face has no place', () => {
  const m = slot(0);
  const insts = parseStep(Buffer.from(write(scene(), { meshes: true }).text, 'latin1'));
  // (Here only the chunking and keys matter: the mesh's representation stands for both.)
  let rep = 0;
  for (let p = 0; p < insts.count; p++) {
    const x = insts.instance(insts.index.ids[p]!);
    if (x && !('parts' in x) && x.type.startsWith('TESSELLATED_SHAPE_REPRESENTATION')) { rep = x.id; break; }
  }
  const get = (id: number) => insts.instance(id);
  const faces = new Map<number, number>();
  const solid = get(rep)!;
  assert.ok(!('parts' in solid));
  const refsOf = (v: Value): number[] => v.k === 'refs' ? Array.from(v.v) : v.k === 'list'
    ? v.v.flatMap(refsOf) : v.k === 'ref' ? [v.v] : [];
  const set = get(refsOf(solid.attrs[1]!)[0]!)!;
  assert.ok(!('parts' in set) && set.type === 'TESSELLATED_SHELL');
  // (The mesh's faces as written, in its order; the records' faces mapped onto them, the third onto the first.)
  const written = refsOf(set.attrs[1]!);
  faces.set(21, written[0]!), faces.set(22, written[1]!), faces.set(23, written[0]!);
  const whole = recordsChunks(m, get, rep, rep, faces)!;
  assert.equal(whole.length, 1);
  for (const size of [1, 40, 200]) {
    const cs = recordsChunks(m, get, rep, rep, faces, size)!;
    assert.equal(cs.join(''), whole[0]);
    assert.ok(cs.every((c) => c.endsWith('\n') && (c.length <= size || c.indexOf('\n') === c.length - 1)), `${size}`);
    // (Lines gathered, not one a chunk.)
    if (size === 200) assert.ok(cs.length > 1 && cs.some((c) => c.indexOf('\n') < c.length - 1));
  }
  faces.delete(23);
  assert.equal(recordsChunks(m, get, rep, rep, faces), undefined);
});

test('a record of a face the B-rep lacks: no records, a diagnostic', async () => {
  const s = scene();
  s.parts[0]!.meshForExport!.withheldFaces = [999];
  const { text, diagnostics } = write(s, { meshes: true, meshRecords: true });
  assert.ok(diagnostics.some((d) => hasCode(d, 'export.recordsUnkeyed') && d.data.part === 0 && d.data.name === 'a'));
  assert.equal(text.split(`'${MESH_RECORDS_ATTRIBUTE}'`).length - 1, 2);
  const back = await readBack(text);
  assert.deepEqual(back.get('a'), { found: false });
  assert.ok(back.get('b')!.found);
});

test('instanceLookup: each id\'s instance over several lists, none for an id not there', () => {
  const at = (id: number) => ({ id, type: 'X', attrs: [] });
  const get = instanceLookup([[at(50), at(3)], [], [at(900), at(7)]]);
  for (const id of [3, 7, 50, 900]) assert.equal(get(id)?.id, id);
  for (const id of [0, 4, 51, 1000]) assert.equal(get(id), undefined);
});

test('records only of the mesh written: none where the export slot draws nothing, though another mesh would',
  async () => {
  const s = scene();
  const empty = s.parts[0]!.meshForExport!;
  empty.indices = new Uint32Array(0), empty.faces = [];
  s.parts[0]!.meshesFromFile = [slot(0)];
  const back = await readBack(write(s, { meshes: true, meshRecords: true }).text);
  // (No mesh beside a's B-rep at all: the file's isn't the export slot.)
  assert.equal(back.get('a'), undefined);
  assert.ok(back.get('b')!.found);
});

test('an attribute under another name: not the records', async () => {
  const { text } = write(scene(), { meshes: true, meshRecords: true });
  const other = text.replace(/GENERAL_PROPERTY\('','kerne mesh records'/g, "GENERAL_PROPERTY('','other'");
  assert.notEqual(other, text);
  for (const v of (await readBack(other)).values()) assert.deepEqual(v, { found: false });
});

/** A value as plain data: a number, a list of them, a typed value's own. */
const plain = (v: Value | undefined): unknown => !v || !('v' in v) ? undefined : v.k === 'typed' ? plain(v.v)
  : v.k === 'list' ? v.v.map(plain) : typeof v.v === 'object' ? Array.from(v.v as ArrayLike<number>) : v.v;

/** Each tessellated validation property on a product's shape, by its description: its items' values. */
async function validationOf(text: string) {
  const model = await openModel(parseStep(Buffer.from(text, 'latin1')));
  const r = new Reader(model);
  const out = new Map<number, Record<string, unknown[]>>();
  for (let p = 0; p < model.file.count; p++) {
    if (!r.is(p, 'PROPERTY_DEFINITION') || r.str(p, 'name') !== 'tessellated validation property') continue;
    const shape = r.id(r.ref(p, 'definition'));
    const values = r.referrers(p, 'PROPERTY_DEFINITION_REPRESENTATION').flatMap((q) => r.refs(r.ref(q,
      'used_representation'), 'items')).map((x) => {
      return plain(r.attr(x, 'coordinates') ?? r.attr(x, 'value_component') ?? r.attr(x, 'the_value'));
    });
    (out.get(shape) ?? out.set(shape, {}).get(shape)!)[r.str(p, 'description')!] = values;
  }
  return out;
}
const near = (a: unknown, b: number[], eps = 1e-12) => Array.isArray(a) && a.length === b.length
  && a.every((x, k) => Math.abs(Number(x) - b[k]!) <= eps * Math.max(1, Math.abs(b[k]!)));

test('the mesh beside a B-rep: in its context, marked an alternative shape of its product, with validation '
  + 'properties; none on a part without a product of its own', async () => {
  for (const unit of [1, 25.4]) {
    const { text } = write(scene(), { meshes: true, unit });
    const tsr = text.match(
      /\n#(\d+)=TESSELLATED_SHAPE_REPRESENTATION\('a',\(([^)]*)\),#(\d+)\)/)!;
    const brep = text.match(/\n#(\d+)=ADVANCED_BREP_SHAPE_REPRESENTATION\('a',\([^)]*\),#(\d+)\)/)!;
    assert.equal(tsr[3], brep[2], 'one context');
    const pds = text.match(new RegExp(`\\n#\\d+=SHAPE_DEFINITION_REPRESENTATION\\(#(\\d+),#${brep[1]}\\);`))![1];
    const alt = text.match(new RegExp(`\\n#(\\d+)=SHAPE_DEFINITION_REPRESENTATION\\(#${pds},#${tsr[1]}\\);`))!;
    assert.match(text, new RegExp(`\\n#\\d+=NAME_ATTRIBUTE\\('alternative shape representation',#${alt[1]}\\);`));
    assert.equal(text.split("NAME_ATTRIBUTE('alternative shape representation'").length - 1, 1);
    const v = await validationOf(text);
    assert.deepEqual([...v.keys()], [Number(pds)]);
    const a = v.get(Number(pds))!;
    // Two right triangles of area 1/2 (in the unit written): centres (1/3,1/3,0) and (1/3,0,1/3).
    assert.deepEqual(a['number of facets'], [2]);
    assert.ok(near(a['tessellated surface area'], [1 / unit ** 2]), `${a['tessellated surface area']}`);
    assert.ok(near(a.centroid![0], [1 / 3 / unit, 1 / 6 / unit, 1 / 6 / unit]), `${a.centroid}`);
    assert.ok(near(a['bounding box']![0], [0, 0, 0]) && near(a['bounding box']![1], [1 / unit, 1 / unit, 1 / unit]));
    // The area's unit: the context's length unit squared.
    const ctx = text.match(new RegExp(`\\n#${brep[2]}=\\(GEOMETRIC_REPRESENTATION_CONTEXT.*?`
      + 'GLOBAL_UNIT_ASSIGNED_CONTEXT'
      + '\\(\\(#(\\d+),'))!;
    const area = text.match(/MEASURE_REPRESENTATION_ITEM\('tessellated surface area',AREA_MEASURE\([^)]*\),#(\d+)\)/)!;
    const derived = text.match(new RegExp(`\\n#${area[1]}=\\(AREA_UNIT\\(\\)DERIVED_UNIT\\(\\(#(\\d+)\\)\\)\\);`))!;
    assert.match(text, new RegExp(`\\n#${derived[1]}=DERIVED_UNIT_ELEMENT\\(#${ctx[1]},2\\.\\);`));
    assert.deepEqual(await bindProblems(text), []);
  }
});

test('a mesh part\'s validation properties on its product; no marker: it is the main shape', async () => {
  const s = scene();
  const p = s.parts[0]!;
  delete p.brep;
  p.meshesFromFile = [p.meshForExport!];
  const { text } = write(s, { meshes: true });
  assert.ok(!text.includes('alternative shape representation'));
  const v = await validationOf(text);
  assert.equal(v.size, 1);
  assert.deepEqual([...v.values()][0]!['number of facets'], [2]);
  assert.deepEqual(await bindProblems(text), []);
});

/**
 * The fixture's mesh with its first two faces' distances and angles proven: face 22 bounded at 0.05 mm, 12 degrees;
 * the edge they share measured at 0.01 mm (within the faces' own).
 */
const proven = (m: Mesh) => {
  const r = m.faceTriageRecords!;
  r.edges = { entityId: Uint32Array.of(1), segments: Uint32Array.of(1), tolerance: Float64Array.of(1e-5),
    maxEdgeDeflectionMillimeters: Float64Array.of(0.01), edgeDeflectionCheck: Uint8Array.of(CHECK.measured),
    faceStart: Uint32Array.of(0, 2), faceIds: Uint32Array.from(m.faces.map((f) => f.source!)) };
  r.deflectionCheck[1] = CHECK.bounded, r.maxSurfaceDeflectionMillimeters[1] = 0.05;
  r.surfaceAngleCheck.set([CHECK.measured, CHECK.measured]);
  r.maxSurfaceAngleDeviationDegrees.set([6, 12]), r.longestEdge.set([1, Math.SQRT2]);
  return m;
};

test('the export mesh\'s accuracy parameters: what its records prove, in the unit written; none where unproven',
  async () => {
  for (const unit of [1, 25.4]) {
    const s = scene();
    proven(s.parts[0]!.meshForExport!);
    // A mesh part: its export mesh the same.
    const p = s.parts[1]!;
    delete p.brep;
    proven(p.meshForExport!);
    const { text } = write(s, { meshes: true, unit });
    for (const name of ['a', 'b']) {
      const m = text.match(new RegExp(`\\n#\\d+=TESSELLATED_SHAPE_REPRESENTATION_WITH_ACCURACY_PARAMETERS\\('${name}',`
        + '\\([^)]*\\),#\\d+,\\((.*)\\)\\);'))!;
      const got = [...m[1]!.matchAll(/([A-Z_]+)\(([^)]*)\)/g)].map((x) => [x[1], Number(x[2])] as const);
      assert.deepEqual(got.map((x) => x[0]), ['CHORDAL_DEVIATION', 'ANGULAR_DEVIATION', 'MAXIMUM_EDGE_LENGTH'], name);
      assert.ok(near(got.map((x) => x[1]), [0.05 / unit, 12 * Math.PI / 180, Math.SQRT2 / unit]),
        `${name} ${unit}: ${m[1]}`);
    }
    assert.deepEqual(await bindProblems(text), []);
  }
  // The fixture as it is: face 22's distance sampled, no angles or edges: nothing stated.
  const { text } = write(scene(), { meshes: true });
  assert.ok(!text.includes('ACCURACY_PARAMETERS'));
  assert.equal(text.split('=TESSELLATED_SHAPE_REPRESENTATION(').length - 1, 2);
});

/** What step-parser's binding finds wrong in a file, checking every value. */
async function bindProblems(text: string): Promise<string[]> {
  const m = await openModel(parseStep(Buffer.from(text, 'latin1')));
  const out = m.diagnostics.map((d) => d.message);
  for (let p = 0; p < m.file.count; p++) for (const d of m.bind(p, { check: true }).diagnostics) out.push(d.message);
  return out;
}

/** The scene with its first part's mesh proven, and its second a mesh part whose withheld face is left out. */
function roundTripScene(): Scene {
  const s = scene();
  proven(s.parts[0]!.meshForExport!);
  const p = s.parts[1]!, m = proven(p.meshForExport!);
  delete p.brep;
  // (A face without triangles has no place in a mesh part's file: its records would not be written.)
  const all = m.faceTriageRecords!, two = emptyRecords([1021, 1022], 1.75);
  for (const [k, col] of Object.entries(two)) if (ArrayBuffer.isView(col)) (col as Float64Array).set(
    (all[k as keyof typeof all] as Float64Array).subarray(0, 2));
  two.edges = all.edges!;
  m.faceTriageRecords = two;
  delete m.withheldFaces;
  return s;
}

/** A file's text with the B-rep's point (1, 0, 0) moved: the records' digest no longer matches. */
const edited = (text: string) => {
  const point = text.match(/\n(#\d+)=CARTESIAN_POINT\('',\(1\.,0\.,0\.\)\);/)!;
  return text.replace(point[0], point[0].replace('(1.,0.,0.)', '(1.,0.,0.5)'));
};

test('importStep: each mesh read a file mesh, its stated accuracy the file\'s, its records ours, in any unit',
  async () => {
  for (const unit of [1, 25.4]) {
    const s = roundTripScene();
    const { text } = write(s, { meshes: true, meshRecords: true, unit });
    const { scene: back } = await importStep(Buffer.from(text, 'latin1'));
    assert.deepEqual(sceneProblems(back), []);
    assert.deepEqual(back.diagnostics.filter((d) => hasCode(d, 'import.meshRecordsRefused')), []);
    const byName = new Map(back.parts.map((p) => [p.name, p]));
    for (const [name, k] of [['a', 0], ['b', 1]] as const) {
      const part = byName.get(name)!, sent = s.parts[k]!.meshForExport!;
      assert.equal(!!part.brep, name === 'a');
      assert.equal(part.meshesFromFile?.length, 1, name);
      const m = part.meshesFromFile![0]!;
      assert.equal(m.provenance, 'file');
      // Stated: 0.05 mm, 12 degrees, whatever the unit.
      assert.ok(Math.abs(m.statedAccuracy!.chordal! - 0.05) < 1e-12 && Math.abs(m.statedAccuracy!.angular! - 12)
        < 1e-12, `${name} ${unit}: ${JSON.stringify(m.statedAccuracy)}`);
      // (Its records saying its normals are oct16: the import made them so.)
      assert.deepEqual(m.tessParams, { ...params, octNormals: true });
      const got = m.faceTriageRecords!, want = sent.faceTriageRecords!;
      // The B-rep's faces keep their ids; a mesh part's are the file's tessellated faces, in the mesh's order.
      const ids = name === 'a' ? [21, 22, 23] : m.faces.map((f) => f.source);
      assert.deepEqual(Array.from(got.entityId), ids, name);
      for (const [col, v] of Object.entries(want)) {
        if (col !== 'entityId' && ArrayBuffer.isView(v)) assert.deepEqual(got[col as keyof typeof got], v, col);
      }
      assert.deepEqual([m.facesFromFallback, m.withheldFaces], name === 'a' ? [[22], [23]] : [[ids[1]], undefined]);
    }
  }
});

test('importStep: records refused once the file is edited, the mesh kept without them; none without meshRecords',
  async () => {
  const { text } = write(roundTripScene(), { meshes: true, meshRecords: true });
  const { scene: back } = await importStep(Buffer.from(edited(text), 'latin1'));
  const refused = back.diagnostics.filter((d) => hasCode(d, 'import.meshRecordsRefused'));
  // The B-rep's edit refuses part a's records; the mesh part's graph is its own.
  assert.equal(refused.length, 1);
  assert.deepEqual([refused[0]!.severity, refused[0]!.data], ['warning', { why: 'digest' }]);
  const mesh = text.match(/\n#(\d+)=TESSELLATED_SHAPE_REPRESENTATION_WITH_ACCURACY_PARAMETERS\('a',/)!;
  assert.deepEqual(refused[0]!.source, { format: 'step', id: Number(mesh[1]) });
  const a = back.parts.find((p) => p.name === 'a')!.meshesFromFile![0]!;
  assert.deepEqual([a.provenance, a.tessParams, a.faceTriageRecords, a.facesFromFallback, a.withheldFaces],
    ['file', undefined, undefined, undefined, undefined]);
  assert.ok(a.statedAccuracy?.chordal);
  const b = back.parts.find((p) => p.name === 'b')!.meshesFromFile![0]!;
  assert.ok(b.faceTriageRecords && b.tessParams);
  // Without meshRecords: no records, nothing refused, the stated accuracy still read.
  const plain = (await importStep(Buffer.from(write(roundTripScene(), { meshes: true }).text, 'latin1'))).scene;
  assert.deepEqual(plain.diagnostics.filter((d) => hasCode(d, 'import.meshRecordsRefused')), []);
  for (const p of plain.parts) {
    const m = p.meshesFromFile![0]!;
    assert.deepEqual([m.provenance, m.tessParams, m.faceTriageRecords], ['file', undefined, undefined]);
    assert.ok(Math.abs(m.statedAccuracy!.chordal! - 0.05) < 1e-12);
  }
  // A file stating no accuracy (the fixture unproven): none.
  const none = (await importStep(Buffer.from(write(scene(), { meshes: true }).text, 'latin1'))).scene;
  for (const p of none.parts) assert.equal(p.meshesFromFile![0]!.statedAccuracy, undefined);
});
