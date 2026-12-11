import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CatalogError, datasetCatalog, DEFAULT_CATALOG, figures, formatLabel, formatSize, legacyDemo, parseCatalog,
  type DemoFile } from '../src/demo.ts';

test('sizes in powers of 1000, one decimal, rounding up into the next unit', () => {
  const cases: [number, string][] = [
    [0, '0B'], [512, '512B'], [999, '999B'], [1000, '1.0k'], [8200, '8.2k'], [8249, '8.2k'], [8250, '8.3k'],
    [999_949, '999.9k'], [999_950, '1.0M'], [23_400_000, '23.4M'], [999_960_000, '1.0G'], [8_200_000_000, '8.2G'],
    [1_500_000_000_000, '1.5T'], [2_000_000_000_000_000, '2000.0T'],
  ];
  for (const [bytes, text] of cases) assert.equal(formatSize(bytes), text, `${bytes}`);
});

const FILE = { path: 'models/m.stpZ', size: 10, schema: 'AP242_MANAGED', parts: 2, placed: 3, faces: 4,
  triangles: { coarse: 5, medium: 6, fine: 7 }, sphere: { radius: 50 } };

test('a catalog: its well-formed models and files, in order, what they lack filled in, those disabled left out; ' +
  'not a catalog throws', () => {
  const model = { name: 'm', title: 'M', author: 'A', license: 'L', source: 's', thumbnail: 'previews/m-thumb.png',
    preview: 'previews/m.png', files: [FILE] };
  assert.deepEqual(parseCatalog({ models: [
    model, { ...model, name: 'off', disabled: true }, { ...model, name: '' }, { ...model, title: 3 },
    { ...model, files: [] }, { ...model, files: {} }, null,
    { name: 'n', title: 'N', files: [{ path: 'models/n.stpZ', size: 1, triangles: { medium: 2, fine: -1, x: 'y' },
      sphere: { radius: 'r' } }, { path: '', size: 1 }, { path: 'models/o.stpZ', size: Infinity }, null] },
  ] }), [
    { name: 'm', title: 'M', author: 'A', license: 'L', source: 's', thumbnail: 'previews/m-thumb.png',
      files: [FILE] },
    { name: 'n', title: 'N', author: '', license: '', source: '', files: [{ path: 'models/n.stpZ', size: 1,
      schema: '', parts: 0, placed: 0, faces: 0, triangles: { medium: 2 } }] },
  ]);
  assert.deepEqual(parseCatalog({ models: [] }), []);
  for (const bad of [null, [], {}, { models: {} }, 'x']) {
    assert.throws(() => parseCatalog(bad), (e) => e instanceof CatalogError && e.code === 'notCatalog');
  }
});

test('a file\'s format: its AP from its name, else its schema\'s first word, else its name', () => {
  const f = (path: string, schema = ''): DemoFile => ({ ...FILE, path, schema });
  assert.equal(formatLabel(f('models/sit-stand-ap203.stpZ', 'CONFIG_CONTROL_DESIGN')), 'AP203');
  assert.equal(formatLabel(f('models/x-AP214-y.stpZ')), 'AP214');
  assert.equal(formatLabel(f('models/m.stpZ', 'AUTOMOTIVE_DESIGN')), 'AUTOMOTIVE');
  assert.equal(formatLabel(f('models/m.stpZ')), 'm.stpZ');
  assert.equal(formatLabel(f('models/snap-ap242x.stpZ', 'S')), 'S');
});

test('a file\'s figures: size, parts and placements, triangles at the profile (medium if it has none), extent', () => {
  assert.equal(figures(FILE, 'fine'), '10B \u00b7 2 parts (3 placed) \u00b7 7 triangles (fine) \u00b7 100 mm across');
  assert.equal(figures(FILE, 'custom'),
    '10B \u00b7 2 parts (3 placed) \u00b7 6 triangles (medium) \u00b7 100 mm across');
  assert.equal(figures({ ...FILE, parts: 1, placed: 1, triangles: {}, sphere: undefined, size: 1_234_567 }, 'medium'),
    '1.2M \u00b7 1 part');
  assert.equal(figures({ ...FILE, triangles: { medium: 1_500_000 }, placed: 1234, parts: 1234 }, 'medium'),
    '10B \u00b7 1,234 parts \u00b7 1.5M triangles (medium) \u00b7 100 mm across');
});

test('the demo links of old name the dataset\'s models; others nothing', () => {
  assert.equal(legacyDemo('demo/ohmm-ap242.step'),
    'https://huggingface.co/datasets/ncotb/mcad-step/resolve/main/models/ohmm.stpZ');
  assert.equal(legacyDemo('demo/rpbp-ap242.step', 'http://localhost/c/catalog.json'),
    'http://localhost/c/models/rpbp.stpZ');
  assert.equal(legacyDemo('demo/other.step'), undefined);
  assert.equal(legacyDemo('ohmm-ap242.step'), undefined);
  assert.equal(DEFAULT_CATALOG, datasetCatalog());
});

test("the dataset's catalog at a revision: main by default, a branch, tag or commit; anything else throws", () => {
  assert.equal(datasetCatalog(), 'https://huggingface.co/datasets/ncotb/mcad-step/resolve/main/catalog.json');
  for (const rev of ['0f36286d15e46d4237ff86b771c9c8d63ea623df', 'v1.0', 'release_2', 'main']) {
    assert.equal(datasetCatalog(rev), `https://huggingface.co/datasets/ncotb/mcad-step/resolve/${rev}/catalog.json`);
  }
  for (const rev of ['', '../x', 'a/b', 'a b', '.hidden', '-x', 'a?b', 'a#b']) {
    assert.throws(() => datasetCatalog(rev), (e) => e instanceof CatalogError && e.code === 'notRevision', rev);
  }
});
