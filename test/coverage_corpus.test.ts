// corpus_checks/coverage_corpus.ts: a run in which no file was checked fails, saying so, rather than printing an
// empty report and exiting 0 (a backend that won't start fails it too: runner.ts, test/runner.test.ts); HEAL=1 heals
// the parts before the backends mesh them, and counts ours's faces the fallback is asked for (ASKED= their rows).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { healTestScene, stepOf } from '../packages/cad-heal/test/scene.ts';
import { beyondRepair } from '../corpus_checks/kerne_causes.ts';
import { plantedPart } from '../corpus_checks/corpus.ts';
import { importStep } from '../packages/step-import/src/index.ts';
import { referenceRequest } from '../corpus_checks/coverage_corpus.ts';
import { BrepBuilder } from '../packages/cad-brep/src/index.ts';
import { partRequest, TARGETS } from '../packages/cad-scene/src/index.ts';
import { causeKey, COLUMNS, failuresText, type FailureRow, FailuresFormatError, parseFailures, profileOf,
  readFailures, rowOf, rowsAgree, sortRows } from '../corpus_checks/failure_rows.ts';

const SCRIPT = new URL('../corpus_checks/coverage_corpus.ts', import.meta.url).pathname;

test('coverage_corpus: no file to check is an error, a nonzero exit naming the lists', { timeout: 60_000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-empty-'));
  try {
    const list = path.join(dir, 'none.txt');
    fs.writeFileSync(list, '');
    const r = spawnSync(process.execPath, [SCRIPT, list], { encoding: 'utf8',
      env: { ...process.env, CHILDREN: '1' } });
    assert.notEqual(r.status, 0);
    assert.ok(r.stderr.includes(`Error: coverage: no file ran: 0 listed (${list}), 0 over 1000 MB, 0 failed`),
      r.stderr);
    assert.doesNotMatch(r.stdout, /^## /m, 'no report');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const MODULES = ['tess-kerne/dist/tess_kerne.wasm', 'kerne-occt/dist/kerne_occt.wasm',
  'kerne-smlib/dist/kerne_smlib.wasm']
  .filter((m) => !fs.existsSync(new URL(`../packages/${m}`, import.meta.url)));
const THIRD_PARTY = new URL('../test_corpus/third_party/', import.meta.url).pathname;

test('coverage_corpus: HEAL=1 heals the parts before meshing; without it they are meshed as imported',
  { timeout: 300_000, skip: MODULES.length ? `modules not built: ${MODULES.join(', ')}` : false }, () => {
  // cad-heal's test scene: its part "stray" has a B-spline edge with a pole thrown far out, so ours fails its face as
  // imported (its use placed on the projection's feet, which pass through a point of its boundary twice), and meshes
  // it once strayPole has moved the pole.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-heal-'));
  try {
    fs.writeFileSync(path.join(dir, 'heal.step'), stepOf(healTestScene()));
    const list = path.join(dir, 'list.txt');
    fs.writeFileSync(list, `${path.relative(THIRD_PARTY, path.join(dir, 'heal.step'))}\n`);
    const run = (heal: string) => {
      const r = spawnSync(process.execPath, [SCRIPT, list], { encoding: 'utf8',
        env: { ...process.env, CHILDREN: '1', HEAL: heal } });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    };
    const off = run('0'), on = run('1');
    assert.match(off, /; healing off; /);
    assert.match(on, /; healing on \(cad-heal's default fixes\); /);
    assert.match(off, /faces without triangles failed 1 of 9 /);
    assert.match(off, /heal\.step #\d+ face #\d+ \(plane\): invalidModel: boundaryThroughPoint /);
    assert.match(on, /ours parts: ok 4, partial 0, no triangles 0, /);
    assert.match(on, /ours: faces beyond repair \(input, apart from our failures\): 0 of 9 /);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('coverage_corpus: FAILURES= writes a row per face ours fails, checked against the tallies; a row dropped or '
  + 'its cause swapped is seen', { timeout: 300_000,
  skip: MODULES.length ? `modules not built: ${MODULES.join(', ')}` : false }, () => {
  // cad-heal's test scene as imported: ours fails one face, a plane of the part "stray", by its boundary passing
  // through a point of itself (invalidModel, boundaryThroughPoint), and meshes the rest.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-failures-'));
  try {
    fs.writeFileSync(path.join(dir, 'heal.step'), stepOf(healTestScene()));
    const list = path.join(dir, 'list.txt');
    const entry = path.relative(THIRD_PARTY, path.join(dir, 'heal.step'));
    fs.writeFileSync(list, `${entry}\n`);
    const out = path.join(dir, 'failures.tsv');
    const run = (plant: string) => spawnSync(process.execPath, [SCRIPT, list], { encoding: 'utf8',
      env: { ...process.env, CHILDREN: '1', HEAL: '0', FAILURES: out, PLANT: plant } });
    const said = (x: ReturnType<typeof run>) => `stdout:\n${x.stdout}\nstderr:\n${x.stderr}`;
    const r = run('');
    assert.equal(r.status, 0, said(r));
    assert.match(r.stdout, /they agree with the tallies: yes$/m, said(r));
    const rows = readFailures(out);
    assert.equal(rows.length, 1, said(r));
    const [row] = rows;
    assert.equal(row!.file, entry);
    assert.ok(row!.part > 0 && row!.face > 0);
    assert.deepEqual([row!.surface, row!.source, row!.status, row!.kind, row!.cls],
      ['plane', 'face', 'invalidModel', 'boundaryThroughPoint', 'failure']);
    // Its part and face as the report names them.
    assert.ok(r.stdout.includes(`heal.step #${row!.part} face #${row!.face} (plane): `), said(r));
    // Planted: the row left out, or its status replaced, must disagree with the tallies (the planted run passing).
    for (const plant of ['dropped', 'swapped']) {
      const p = run(plant);
      assert.equal(p.status, 0, `${plant}: ${said(p)}`);
      assert.match(p.stdout, /they agree with the tallies: NO$/m, `${plant}: ${said(p)}`);
      const back = readFailures(out);
      if (plant === 'dropped') assert.equal(back.length, 0);
      else assert.deepEqual([back.length, back[0]!.status], [1, 'planted']);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const PE_T4 = 'gkv311-opencascade-dataset/step/bm2_pe_t4-B.stp';
test('coverage_corpus: FAILURES= rows say which references mesh each face, checked against the matrix', {
  timeout: 300_000, skip: MODULES.length ? `modules not built: ${MODULES.join(', ')}`
    : !fs.existsSync(path.join(THIRD_PARTY, PE_T4)) ? 'corpus not pulled' : false }, () => {
  // bm2_pe_t4-B #877, as imported: faces ours fails that OCCT meshes and SMLib doesn't (a plane meshed to no
  // triangles, cylinders and a B-spline crossing themselves in (u, v), a cylinder winding with no pole to cut to), so
  // the references' columns differ on a failed face.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-refs-'));
  try {
    const list = path.join(dir, 'list.txt');
    fs.writeFileSync(list, `${PE_T4}\n`);
    const out = path.join(dir, 'failures.tsv');
    const r = spawnSync(process.execPath, [SCRIPT, list], { encoding: 'utf8',
      env: { ...process.env, CHILDREN: '1', HEAL: '0', FAILURES: out } });
    const said = `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`;
    assert.equal(r.status, 0, said);
    assert.match(r.stdout, /they agree with the tallies: yes$/m, said);
    const rows = readFailures(out);
    assert.ok(rows.every((x) => x.file === PE_T4), said);
    const split = rows.filter((x) => x.part === 877 && x.occt && !x.smlib);
    assert.ok(split.length >= 1, said);
    // Each such face is one the report lists ours failing.
    for (const x of split) assert.ok(r.stdout.includes(`bm2_pe_t4-B.stp #877 face #${x.face} (${x.surface}): `), said);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('failure_rows: rows written and read back as they were, sorted by file, part and face; a file that isn\'t one '
  + 'refused by its code and line', () => {
  const row = (file: string, part: number, face: number, o: Partial<FailureRow> = {}): FailureRow => ({ file, part,
    face, surface: 'bSplineSurface', source: 'face', status: 'invalidModel', kind: 'boundaryCrossing', occt: true,
    smlib: false, cls: 'failure', profile: 'medium', ...o });
  const rows = [row('b.stp', 7, 3), row('a.stp', 12, 1), row('a.stp', 9, 40, { source: 'part', status: 'crash',
    kind: '', occt: false, smlib: true }), row('a.stp', 9, 5, { source: 'none', status: '', kind: '',
    cls: 'beyond repair' })];
  const sorted = sortRows([...rows]);
  assert.deepEqual(sorted.map((r) => [r.file, r.part, r.face]), [['a.stp', 9, 5], ['a.stp', 9, 40],
    ['a.stp', 12, 1], ['b.stp', 7, 3]]);
  const text = failuresText(sorted);
  assert.equal(text.split('\n')[0],
    'file\tpart\tface\tsurface\tsource\tstatus\tkind\tocct\tsmlib\tclass\tprofile');
  assert.equal(text.split('\n')[2], 'a.stp\t9\t40\tbSplineSurface\tpart\tcrash\t\tfails\tmeshes\tfailure\tmedium');
  assert.deepEqual(parseFailures(text), sorted);
  assert.deepEqual(parseFailures(failuresText([])), []);
  // The cause each tallies by, as coverage_corpus keys its causes.
  assert.deepEqual(sorted.map(causeKey), ['not in our diagnostics', 'part crash', 'invalidModel: boundaryCrossing',
    'invalidModel: boundaryCrossing']);
  assert.equal(causeKey(row('a', 1, 1, { kind: '' })), 'invalidModel: (no kind)');
  const refused = (t: string, code: string, line: number) => assert.throws(() => parseFailures(t),
    (e: unknown) => e instanceof FailuresFormatError && e.code === code && e.line === line, `${code} ${line}`);
  const lines = text.split('\n');
  refused(lines.slice(1).join('\n'), 'header', 1);
  refused([COLUMNS.slice(1).join('\t'), ...lines.slice(1)].join('\n'), 'header', 1);
  const at = (k: number, field: number, v: string) => lines.map((l, i) => (i === k ? l.split('\t')
    .map((f, j) => (j === field ? v : f)).join('\t') : l)).join('\n');
  refused(lines.map((l, i) => (i === 3 ? `${l}\tx` : l)).join('\n'), 'fields', 4);
  refused(at(2, 1, '9a'), 'value', 3);
  refused(at(2, 2, '-1'), 'value', 3);
  refused(at(1, 4, 'faces'), 'value', 2);
  refused(at(4, 7, 'mesh'), 'value', 5);
  refused(at(4, 8, ''), 'value', 5);
  refused(at(4, 10, 'rough'), 'value', 5);
  // The one profile the rows were meshed at: none for no rows, refused where two differ (the first other's line).
  assert.equal(profileOf(sorted), 'medium');
  assert.equal(profileOf([]), undefined);
  assert.equal(profileOf(parseFailures(at(1, 10, 'coarse').split('\n').slice(0, 2).join('\n'))), 'coarse');
  assert.throws(() => profileOf(parseFailures(at(3, 10, 'coarse'))),
    (e: unknown) => e instanceof FailuresFormatError && e.code === 'profiles' && e.line === 4);
});

test('failure_rows: a face\'s row from its own cause, else its part\'s status, else none, each reference kept apart; '
  + 'rows agree with the tallies only by count, cause and class, and cause and references alike', () => {
  const at = { file: 'f.stp', part: 3, face: 10, surface: 'cylinder', cls: 'failure', profile: 'coarse' as const };
  assert.deepEqual(rowOf({ ...at, cause: { status: 'invalidModel', kind: 'boundaryCrossing' }, partStatus: 'partial',
    occt: true, smlib: false }), { ...at, source: 'face', status: 'invalidModel', kind: 'boundaryCrossing',
    occt: true, smlib: false });
  assert.deepEqual(rowOf({ ...at, cause: { status: 'unsupported' }, occt: false, smlib: true }), { ...at,
    source: 'face', status: 'unsupported', kind: '', occt: false, smlib: true });
  assert.deepEqual(rowOf({ ...at, partStatus: 'crash', occt: false, smlib: true }), { ...at, source: 'part',
    status: 'crash', kind: '', occt: false, smlib: true });
  assert.deepEqual(rowOf({ ...at, occt: true, smlib: true }), { ...at, source: 'none', status: '', kind: '',
    occt: true, smlib: true });
  // Two failures and one beyond repair, the references differing on each failure; the tallies written out by hand.
  const rows = [rowOf({ ...at, cause: { status: 'invalidModel', kind: 'boundaryCrossing' }, occt: true, smlib: false }),
    rowOf({ ...at, face: 11, surface: 'plane', partStatus: 'crash', occt: false, smlib: true }),
    rowOf({ ...at, face: 12, cause: { status: 'invalidModel', kind: 'edgeOffSurface' }, occt: false, smlib: false,
      cls: 'beyond repair' })];
  const t = { failed: 2, beyond: 1,
    causes: new Map([['invalidModel: boundaryCrossing (cylinder)', 1], ['part crash (plane)', 1]]),
    beyondCauses: new Map([['invalidModel: edgeOffSurface (cylinder)', 1]]),
    failedMatrix: new Map([['invalidModel: boundaryCrossing\tSMLib fails', 1], ['part crash\tOCCT fails', 1],
      ['invalidModel: edgeOffSurface\tboth fail', 1]]) };
  assert.ok(rowsAgree(rows, t));
  const off = (i: number, o: Partial<FailureRow>) => rows.map((r, k) => (k === i ? { ...r, ...o } : r));
  assert.ok(!rowsAgree(rows.slice(1), t), 'a row missing');
  assert.ok(!rowsAgree([...rows, rows[0]!], t), 'a row twice');
  assert.ok(!rowsAgree(off(0, { smlib: true }), t), 'a reference swapped');
  assert.ok(!rowsAgree(off(1, { occt: true, smlib: false }), t), 'both references swapped');
  assert.ok(!rowsAgree(off(0, { kind: 'boundaryThroughPoint' }), t), 'a cause swapped');
  assert.ok(!rowsAgree(off(0, { surface: 'plane' }), t), 'a surface swapped');
  assert.ok(!rowsAgree(off(2, { cls: 'failure' }), t), 'a class swapped');
  assert.ok(!rowsAgree(off(2, { cls: 'other' }), t), 'no class');
  // (A row of no class among rows that otherwise add up: counted in, not skipped.)
  assert.ok(!rowsAgree([...rows, { ...rows[0]!, face: 13, cls: 'other' }], { ...t, failed: 3 }),
    'an extra of no class');
  assert.ok(!rowsAgree(rows, { ...t, failed: 3 }), 'a count off');
});

test('beyondRepair: the far-off cause\'s kind (a use with no feet on its surface); no other kind, not the face kept '
  + 'far off or failed past its deflection, nor a face given no kind', () => {
  assert.ok(beyondRepair('edgeOffSurface'));
  for (const k of [undefined, '', 'boundaryCrossing', 'boundaryThroughPoint', 'useNotPlaced', 'useNotSampled',
    'pastDeflection', 'capped', 'noTriangles', 'outOfMemory', 'edgeoffsurface', 'edgeOffSurface ']) {
    assert.ok(!beyondRepair(k), String(k));
  }
});

const B25415 = 'gkv311-opencascade-dataset/step/bug25415_part_of_hdrv8w64p254_4x2_1016x502h838p.stp';
test('coverage_corpus: HEAL=1 passes each healed part\'s analysis: faces through edges healing grew past repair are '
  + 'meshed, kept with their distance off their surfaces', { timeout: 300_000,
  skip: MODULES.length ? `modules not built: ${MODULES.join(', ')}`
    : !fs.existsSync(path.join(THIRD_PARTY, B25415)) ? 'corpus not pulled' : false }, () => {
  // bug25415 #418: two line edges 2.39 and 0.44 mm off their plane faces on a part of uncertainty 1e-5. As imported,
  // 1 face kept far off and 6 failed; healed without lineOnVertices and curveFromFaces (which give the lines their
  // chords), tolerances grown up to 3.32 mm, 13 faces kept far off.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-past-'));
  try {
    const list = path.join(dir, 'list.txt');
    fs.writeFileSync(list, `${B25415}\n`);
    const kept = path.join(dir, 'kept.tsv');
    const run = (heal: string, env: Record<string, string> = {}) => {
      const r = spawnSync(process.execPath, [SCRIPT, list], { encoding: 'utf8',
        env: { ...process.env, CHILDREN: '1', HEAL: heal, HEAL_OFF: 'lineOnVertices,curveFromFaces', ...env } });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    };
    const off = run('0'), on = run('1', { KEPT: kept });
    assert.match(on, /healing on \(cad-heal's default fixes but lineOnVertices, curveFromFaces\)/);
    assert.match(off, /ours: faces beyond repair \(input, apart from our failures\): 0 of 14 /);
    assert.match(off, /ours: faces kept with defects \(meshed, counted as meshed\): 1 of 14 /);
    assert.match(off, /faces without triangles failed 6 of 14 /);
    assert.match(on, /ours: faces beyond repair \(input, apart from our failures\): 0 of 14 /);
    assert.match(on, /ours: faces kept with defects \(meshed, counted as meshed\): 13 of 14 /);
    assert.match(on, /faces without triangles failed 0 of 14 /);
    // KEPT: a row per face kept, each of part #418, each past its deflection (the edges far off), no face twice.
    const rows = fs.readFileSync(kept, 'utf8').split('\n').filter((l) => l);
    assert.equal(rows[0], 'file\tpart\tface\tdefect');
    const body = rows.slice(1).map((l) => l.split('\t'));
    assert.equal(body.length, 13);
    assert.ok(body.every((f) => f[0] === B25415 && f[1] === '418' && f[3] === 'past d'), rows.join('\n'));
    assert.equal(new Set(body.map((f) => f[2])).size, 13);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('coverage_corpus: ROUNDS= tallies our split rounds per part and lists those from 16 up, a TSV line each',
  { timeout: 300_000, skip: MODULES.length ? `modules not built: ${MODULES.join(', ')}`
    : !fs.existsSync(path.join(THIRD_PARTY, B25415)) ? 'corpus not pulled' : false }, () => {
  // bug25415 #418, as imported: its refinement takes 26 rounds, from 16 up, short of the cap, in a moment.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-rounds-'));
  try {
    const list = path.join(dir, 'list.txt');
    fs.writeFileSync(list, `${B25415}\n`);
    const r = spawnSync(process.execPath, [SCRIPT, list], { encoding: 'utf8',
      env: { ...process.env, CHILDREN: '1', ROUNDS: path.join(dir, 'rounds') } });
    // (Each failure with the run's output and its errors.)
    const said = (x: typeof r) => `stdout:\n${x.stdout}\nstderr:\n${x.stderr}`;
    assert.equal(r.status, 0, said(r));
    assert.match(r.stdout, /our split rounds per part: at the cap of 48 0, 16 to 47 1, under 16 0, over 120 s CPU /,
      said(r));
    assert.match(r.stdout, /### Parts ours split in 16 or more rounds \(1\)/, said(r));
    assert.match(r.stdout, /bug25415\S* #418 \(14 faces\): 26 rounds, \d+ faces unsplit, 6 failed, /, said(r));
    const tsv = fs.readdirSync(dir).filter((f) => /^rounds\.\d+\.tsv$/.test(f));
    assert.equal(tsv.length, 1, said(r));
    const [where, rounds, , failed, cpu, triangles, status] = fs.readFileSync(path.join(dir, tsv[0]!), 'utf8').trim()
      .split('\t');
    assert.match(where!, /bug25415.* #418$/);
    assert.deepEqual([rounds, failed, status], ['26', '6', 'partial'], said(r));
    assert.ok(Number(cpu) >= 0 && Number(triangles) > 0);
    // Over a CPU cap of 1 ms: by the last round its progress named (none past the first pass), at least. (The
    // WebAssembly module's: progress is reported at most every 100 ms, and natively the part takes less, so it ends
    // before a report past the cap.)
    fs.rmSync(path.join(dir, tsv[0]!));
    const o = spawnSync(process.execPath, [SCRIPT, list], { encoding: 'utf8',
      env: { ...process.env, CHILDREN: '1', ROUNDS: path.join(dir, 'rounds'), CPU_MS: '1', RUN_AS: 'wasm' } });
    assert.equal(o.status, 0, said(o));
    assert.match(o.stdout, new RegExp('^builds: tess-kerne WebAssembly, kerne-smlib WebAssembly, '
      + 'kerne-occt WebAssembly, cad-geom WebAssembly, cad-oracle WebAssembly \\(RUN_AS=wasm\\)$', 'm'), said(o));
    assert.match(o.stdout,
      /at the cap of 48 0, 16 to 47 0, under 16 0, over 0\.001 s CPU \(by the last round seen\) 1,/, said(o));
    const over = fs.readdirSync(dir).filter((f) => /^rounds\.\d+\.tsv$/.test(f));
    assert.equal(over.length, 1, said(o));
    // (Its 14 faces failed: none meshed. As imported 8 meshed and 6 failed.)
    const line = fs.readFileSync(path.join(dir, over[0]!), 'utf8').trim().split('\t');
    assert.deepEqual([line[1], line[3]], ['>=0', '14'], said(o));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('coverage_corpus: HEAL=1 counts the faces ours meshes that the fallback is asked for, ASKED= a row each; '
  + 'PLANT=asked\'s face counted by crit-distance; PLANT=holes\'s face counted bounded by holes only', {
  timeout: 300_000,
  skip: MODULES.length ? `modules not built: ${MODULES.join(', ')}` : false }, async () => {
  // cad-heal's test scene, healed: ours meshes every face, none asked of the fallback (its faces are planes and
  // cylinders within the deflection). Its file named so the plant's hash picks one of its parts.
  const bytes = stepOf(healTestScene());
  const { scene } = await importStep(bytes, { heal: { heal: true } });
  const ids = scene.parts.filter((p) => p.brep && p.brep.model.face.surface.length).map((p) => p.sources[0]!.id);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-asked-'));
  try {
    // (The names as the check gives them: relative to the corpus's directory.)
    const name = Array.from({ length: 1000 }, (_, n) => path.relative(THIRD_PARTY, path.join(dir, `heal-${n}.step`)))
      .find((x) => ids.some((id) => plantedPart(`${x} #${id}`)))!;
    const planted = ids.filter((id) => plantedPart(`${name} #${id}`));
    fs.writeFileSync(path.join(THIRD_PARTY, name), bytes);
    const list = path.join(dir, 'list.txt');
    fs.writeFileSync(list, `${name}\n`);
    const out = path.join(dir, 'asked.tsv');
    const run = (plant: string) => {
      const r = spawnSync(process.execPath, [SCRIPT, list], { encoding: 'utf8',
        env: { ...process.env, CHILDREN: '1', HEAL: '1', ASKED: out, PLANT: plant } });
      assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
      return { stdout: r.stdout, rows: fs.readFileSync(out, 'utf8').trim().split('\n') };
    };
    const clean = run('');
    assert.match(clean.stdout, /ours: faces it meshes that the fallback is asked for \(rendering, triaged as /);
    assert.match(clean.stdout, /triages it\): 0 of 9 \(0\.00%\), in 0 parts; by criterion past the target: none; /);
    assert.match(clean.stdout, /parts ours meshed without records to triage 0/);
    assert.deepEqual(clean.rows, ['file\tpart\tface\tsurface\tcriteria\tkept']);
    const p = run('asked');
    const n = planted.length;
    assert.match(p.stdout, new RegExp(`planted: ${n} cases, ${n} seen as expected, 0 missed`));
    // (One face planted in each planted part.)
    assert.match(p.stdout, new RegExp(`fallback is asked for \\(rendering, [^)]*\\): ${n} of 9 \\([0-9.]+%\\), in ${n} `
      + 'parts; '));
    assert.match(p.stdout, new RegExp(`by criterion past the target: crit-distance error ${n}[;,]`));
    // (None of its faces is bounded by holes only; with PLANT=holes, one meshed face in each planted part said to be.)
    assert.match(clean.stdout, /bounded by holes only \(kerne\.holesOnly\): 0 in 0 parts, 0 of them meshed/);
    const h = run('holes');
    assert.match(h.stdout, new RegExp(`planted: ${n} cases, ${n} seen as expected, 0 missed`));
    assert.match(h.stdout, new RegExp(`bounded by holes only \\(kerne\\.holesOnly\\): ${n} in ${n} parts, ${n} of `
      + 'them meshed'));
    assert.match(h.stdout, /### Faces ours says are bounded by holes only \(/);
    assert.equal(p.rows.length, 1 + n);
    for (const row of p.rows.slice(1)) {
      const [file, part, , , criteria] = row.split('\t');
      assert.equal(file, name);
      assert.ok(planted.includes(Number(part)), row);
      assert.match(criteria!, /^crit-distance:error:1000000:/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('coverage_corpus: the references\' request is ours\'s, the users\', less measures and records', () => {
  const b = new BrepBuilder();
  b.addItem({ kind: 'point', point: [0, 0, 0] });
  const ours = partRequest({ origin: [1, 2, 3], brep: { model: b.finish() } }, { target: TARGETS.rendering });
  const ref = referenceRequest(ours);
  assert.deepEqual([ours.measures, ours.records, ref.measures, ref.records], [true, true, false, false]);
  const { measures: _m, records: _r, ...rest } = ref, { measures: _m2, records: _r2, ...same } = ours;
  assert.deepEqual(rest, same);
  assert.deepEqual([ref.minAngle, ref.thinTilt, ref.edges], [Math.PI / 18, 0, true]);
});
