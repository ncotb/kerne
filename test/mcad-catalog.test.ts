import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { healTestScene, stepOf } from '../packages/cad-heal/test/scene.ts';
import { catalogText, entryOf, type FileStats, stepconvSummary, structure, updateCatalog, VERSION }
  from '../scripts/mcad-catalog.ts';

const SUMMARY = `12 parts (12 of 12 brep parts tessellated), 31 placed; 142154 triangles; 0.2 MB written
import 0.1 s, healing 0.7 s, tessellation 0.8 s (medium: 0.1 mm, 15 deg, edges 7.5 deg)
1 error, 2 warnings, 2 notes
  warning: face #10851: folded
`;

test("stepconv's summary: triangles, errors, warnings, the tessellation's seconds; none an error", () => {
  assert.deepEqual(stepconvSummary(SUMMARY), { triangles: 142154, errors: 1, warnings: 2, seconds: 0.8 });
  assert.deepEqual(stepconvSummary(SUMMARY.replace('1 error,', '0 errors,').replace('2 warnings', '1 warning')),
    { triangles: 142154, errors: 0, warnings: 1, seconds: 0.8 });
  assert.throws(() => stepconvSummary('stepconv: can\'t read x'), /summary not found/);
});

test('a file\'s structure: its B-rep parts, placements and faces, as the file has them', async () => {
  const step = stepOf(healTestScene());
  const text = Buffer.from(step).toString('latin1');
  const s = await structure(step);
  // (Counted in the file, independently: here a part per B-rep item, a solid or a surface model, each in a
  // representation of its own; a face per ADVANCED_FACE.)
  const count = (re: RegExp) => text.match(re)?.length ?? 0;
  assert.equal(s.faces, count(/=ADVANCED_FACE\(/g));
  assert.equal(s.parts, count(/=MANIFOLD_SOLID_BREP\(/g) + count(/=SHELL_BASED_SURFACE_MODEL\(/g));
  assert.ok(s.placed >= s.parts && s.parts > 0, JSON.stringify(s));
  assert.equal(s.unitMm, 1);
  assert.match(s.schema, /^AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF$/);
  assert.ok(s.sphere && s.sphere.radius > 0 && s.sphere.centre.length === 3);
  // In metres: the unit's millimetres.
  const metres = await structure(new Uint8Array(Buffer.from(text.replaceAll('SI_UNIT(.MILLI.,.METRE.)',
    'SI_UNIT($,.METRE.)'), 'latin1')));
  assert.equal(metres.unitMm, 1000);
});

test('the catalog\'s text is ASCII and ends with a newline', () => {
  const t = catalogText({ dataset: 'd', version: 1, host: 'h', models: [{ ...entryOf({ name: 'm', title: 'Caf\xe9',
    author_name: 'A', source_url: 's', license: 'L', license_file: 'L.txt', trademark: '' }, []) }] });
  assert.match(t, /"title": "Caf\\u00e9"/);
  assert.ok(t.endsWith('}\n'));
  assert.doesNotMatch(t, /trademark/);
  assert.deepEqual(JSON.parse(t).models[0].preview, 'previews/m.png');
  // Disabled by the table's column: yes (any case, spaces around), nothing else.
  for (const [v, on] of [['yes', true], [' YES ', true], ['no', false], ['', false], ['yes please', false],
    [undefined, false]] as const) {
    assert.equal(entryOf({ name: 'm', title: 'T', license_file: 'L.txt', ...(v !== undefined ? { disabled: v } : {}) },
      []).disabled, on, String(v));
  }
});

test('a file whose hash is known is taken from the catalog, not computed again; a model gone is dropped', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcad-catalog-'));
  try {
    fs.mkdirSync(path.join(dir, 'models'));
    fs.mkdirSync(path.join(dir, 'previews'));
    const gz = zlib.gzipSync(Buffer.from('ISO-10303-21;\n'));
    fs.writeFileSync(path.join(dir, 'models', 'a.stpZ'), gz);
    for (const f of ['a.png', 'a-thumb.png']) fs.writeFileSync(path.join(dir, 'previews', f), '');
    const sha = createHash('sha256').update(gz).digest('hex');
    const stats: FileStats = { path: 'models/old-name.stpZ', size: gz.length, stepSize: 14, sha256: sha,
      schema: 'S', unitMm: 1, parts: 1, placed: 2, faces: 3, triangles: { coarse: 1, medium: 2, fine: 3 },
      errors: 0, warnings: 0, meshSeconds: 1 };
    const row = { name: 'a', files: 'x/a.step', title: 'T', author_name: 'A', source_url: 'https://s', license: 'L',
      license_file: 'L.txt', checked_at: '2026-12-05T00:00Z', include: 'yes' };
    const cols = Object.keys(row) as (keyof typeof row)[];
    const table = path.join(dir, 't.tsv');
    fs.writeFileSync(table, `${cols.join('\t')}\n${cols.map((c) => row[c]).join('\t')}\n`);
    fs.writeFileSync(path.join(dir, 'catalog.json'), catalogText({ dataset: 'd', version: VERSION, host: 'old host',
      models: [entryOf(row, [stats]), { ...entryOf({ ...row, name: 'gone' }, [{ ...stats, sha256: 'f'.repeat(64) }]) }]
    }));
    const said = await updateCatalog(table, dir, { host: 'new host', previews: false });
    assert.deepEqual(said, ['wrote catalog.json']);
    const c = JSON.parse(fs.readFileSync(path.join(dir, 'catalog.json'), 'utf8'));
    assert.equal(c.host, 'old host');
    assert.deepEqual(c.models.map((m: { name: string }) => m.name), ['a']);
    assert.deepEqual(c.models[0].files, [{ ...stats, path: 'models/a.stpZ' }]);
    assert.deepEqual(await updateCatalog(table, dir, { previews: false }), []);
    // Another version's catalog: computed again, by the importer and stepconv at each profile (here on a model of
    // four parts), on this host.
    const c2 = JSON.parse(fs.readFileSync(path.join(dir, 'catalog.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, 'catalog.json'), catalogText({ ...c2, version: VERSION + 1 }));
    const model = zlib.gzipSync(stepOf(healTestScene()));
    fs.writeFileSync(path.join(dir, 'models', 'a.stpZ'), model);
    assert.deepEqual(await updateCatalog(table, dir, { host: 'new host', previews: false }),
      ['computed models/a.stpZ', 'wrote catalog.json']);
    const c3 = JSON.parse(fs.readFileSync(path.join(dir, 'catalog.json'), 'utf8'));
    const f = c3.models[0].files[0];
    assert.deepEqual([c3.version, c3.host, f.parts, f.sha256, f.size], [VERSION, 'new host', 4,
      createHash('sha256').update(model).digest('hex'), model.length]);
    // (Finer profiles, more triangles.)
    assert.ok(f.triangles.coarse > 0 && f.triangles.coarse < f.triangles.medium &&
      f.triangles.medium < f.triangles.fine, JSON.stringify(f.triangles));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a run that fails keeps what it computed before', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcad-catalog-'));
  try {
    fs.mkdirSync(path.join(dir, 'models'));
    fs.writeFileSync(path.join(dir, 'models', 'a.stpZ'), zlib.gzipSync(stepOf(healTestScene())));
    fs.writeFileSync(path.join(dir, 'models', 'b.stpZ'), 'not gzip');
    const cols = ['name', 'files', 'title', 'author_name', 'source_url', 'license', 'license_file', 'checked_at',
      'include'];
    const line = (n: string) => [n, `x/${n}.step`, 'T', 'A', 'https://s', 'L', 'L.txt', '2026-12-05T00:00Z', 'yes'];
    const table = path.join(dir, 't.tsv');
    fs.writeFileSync(table, [cols, line('a'), line('b')].map((l) => l.join('\t')).join('\n') + '\n');
    await assert.rejects(updateCatalog(table, dir, { previews: false }),
      (e) => (e as NodeJS.ErrnoException).code === 'Z_DATA_ERROR');
    const c = JSON.parse(fs.readFileSync(path.join(dir, 'catalog.json'), 'utf8'));
    assert.deepEqual(c.models.map((m: { name: string }) => m.name), ['a']);
    assert.equal(c.models[0].files[0].parts, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
