// corpus_checks/heal_checks.ts: two scans compared (codes new or grown fail, a hash difference is reported, failures
// and files on one side only fail), a scan's lines read back, and a real file's record (cad-heal's test scene as
// STEP, through the script's child mode) read by the same reader and compared with itself.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { healParts, healTestScene, stepOf } from '../packages/cad-heal/test/scene.ts';
import { validateBrep } from '../packages/cad-brep/src/index.ts';
import { compareScans, comparisonFails, type FileRecord, partCheck, type PartCheck, readScan }
  from '../corpus_checks/heal_checks.ts';

const SCRIPT = path.join(import.meta.dirname, '../corpus_checks/heal_checks.ts');
const part = (source: number, hash: string, checks: Record<string, number> = {}): PartCheck =>
  ({ source, hash, checks });
const scan = (...files: FileRecord[]) => new Map(files.map((f) => [f.file, f]));
const A = { file: 'a.stp', parts: [part(10, 'aa', { 'warning:brep.outerBounds': 1 }), part(20, 'bb')] };
const B = { file: 'b.stp', parts: [part(30, 'cc', { 'error:brep.loopOpen': 2 })] };

test('heal_checks: the same scans pass, every part the same', () => {
  const c = compareScans(scan(A, B), scan(A, B));
  assert.equal(c.same, 3);
  assert.deepEqual([c.hashes, c.grown, c.fewer, c.failed, c.partsDiffer, c.oneSide], [[], [], [], [], [], [[], []]]);
  assert.deepEqual(c.errors, { 'error:brep.loopOpen': [2, 2] });
  assert.equal(comparisonFails(c), false);
});

test('heal_checks: a part healed to other bytes is reported, not failed; a code fewer is reported', () => {
  const B2 = { file: 'b.stp', parts: [part(30, 'dd', { 'error:brep.loopOpen': 1 })] };
  const c = compareScans(scan(A, B), scan(A, B2));
  assert.equal(c.same, 2);
  assert.deepEqual(c.hashes, [{ file: 'b.stp', part: 0, source: 30 }]);
  assert.deepEqual(c.fewer, [{ file: 'b.stp', source: 30, code: 'error:brep.loopOpen', base: 2, change: 1 }]);
  assert.deepEqual(c.errors, { 'error:brep.loopOpen': [2, 1] });
  assert.equal(comparisonFails(c), false);
});

test('heal_checks: a code new or grown in a part fails, whatever its severity; warnings not among the errors', () => {
  const grown = { file: 'b.stp', parts: [part(30, 'cc', { 'error:brep.loopOpen': 3 })] };
  const c = compareScans(scan(A, B), scan(A, grown));
  assert.deepEqual(c.grown, [{ file: 'b.stp', source: 30, code: 'error:brep.loopOpen', base: 2, change: 3 }]);
  assert.equal(comparisonFails(c), true);
  const added = { file: 'a.stp', parts: [A.parts[0]!, part(20, 'bb', { 'warning:brep.outerBounds': 1 })] };
  const d = compareScans(scan(A, B), scan(added, B));
  assert.deepEqual(d.grown, [{ file: 'a.stp', source: 20, code: 'warning:brep.outerBounds', base: 0, change: 1 }]);
  assert.deepEqual(d.hashes, []);
  assert.deepEqual(d.errors, { 'error:brep.loopOpen': [2, 2] });
  assert.equal(comparisonFails(d), true);
});

test('heal_checks: a failure in both scans is reported; in one only, a file in one only, or parts that differ, fail',
  () => {
  const gone = { file: 'b.stp', failed: 'SIGTERM' };
  const both = compareScans(scan(A, gone), scan(A, gone));
  assert.deepEqual(both.failed, [{ file: 'b.stp', base: 'SIGTERM', change: 'SIGTERM' }]);
  assert.equal(comparisonFails(both), false);
  const one = compareScans(scan(A, B), scan(A, gone));
  assert.deepEqual(one.failed, [{ file: 'b.stp', base: undefined, change: 'SIGTERM' }]);
  assert.equal(comparisonFails(one), true);
  const other = compareScans(scan(A, gone), scan(A, B));
  assert.equal(comparisonFails(other), true);
  const only = compareScans(scan(A, B), scan(A));
  assert.deepEqual(only.oneSide, [['b.stp'], []]);
  assert.equal(comparisonFails(only), true);
  assert.deepEqual(compareScans(scan(A), scan(A, B)).oneSide, [[], ['b.stp']]);
  assert.equal(comparisonFails(compareScans(scan(A), scan(A, B))), true);
  const swapped = { file: 'a.stp', parts: [A.parts[1]!, A.parts[0]!] };
  const p = compareScans(scan(A, B), scan(swapped, B));
  assert.deepEqual(p.partsDiffer, ['a.stp']);
  assert.equal(p.same, 1);
  assert.equal(comparisonFails(p), true);
  const fewer = { file: 'a.stp', parts: [A.parts[0]!] };
  assert.deepEqual(compareScans(scan(A, B), scan(fewer, B)).partsDiffer, ['a.stp']);
});

test('heal_checks: a part\'s checks count each code as often as validateBrep says it', () => {
  // The box with two faces' same_sense out of range: brep.field twice.
  const m = healParts().find((x) => x.name === 'box')!.model;
  m.face.sameSense[0] = 7, m.face.sameSense[1] = 7;
  const want: Record<string, number> = {};
  for (const x of validateBrep(m)) want[`${x.severity}:${x.code}`] = (want[`${x.severity}:${x.code}`] ?? 0) + 1;
  assert.ok(want['error:brep.field']! >= 2, JSON.stringify(want));
  const r = partCheck(m, 5);
  assert.deepEqual(r.checks, want);
  assert.equal(r.source, 5);
  assert.notEqual(partCheck(healParts().find((x) => x.name === 'box')!.model, 5).hash, r.hash);
});

test('heal_checks: a scan read back, its header and the last record of a file', () => {
  const text = [JSON.stringify({ healVersion: 61 }), JSON.stringify(A), JSON.stringify({ file: 'b.stp', failed: 9 }),
    JSON.stringify(B), ''].join('\n');
  const r = readScan(text);
  assert.deepEqual(r.header, { healVersion: 61 });
  assert.deepEqual([...r.files.keys()], ['a.stp', 'b.stp']);
  assert.deepEqual(r.files.get('b.stp'), B);
  assert.equal(readScan(JSON.stringify(A)).header, undefined);
  assert.throws(() => readScan('{"x":1}'), Error);
});

test('heal_checks: a real file\'s record, from the script\'s child, read by the reader and compared with itself',
  () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-checks-'));
  try {
    const step = path.join(dir, 'scene.stp');
    fs.writeFileSync(step, stepOf(healTestScene()));
    const run = () => spawnSync(process.execPath, [SCRIPT, 'one', step], { encoding: 'utf8' });
    const r = run();
    assert.equal(r.status, 0, r.stderr);
    const { files } = readScan(r.stdout);
    assert.equal(files.size, 1);
    const [rec] = [...files.values()];
    assert.equal(rec!.failed, undefined);
    assert.equal(rec!.parts!.length, healParts().length);
    for (const p of rec!.parts!) {
      assert.ok(Number.isInteger(p.source) && p.source > 0, `${p.source}`);
      assert.match(p.hash, /^[0-9a-f]{16}$/);
      for (const [k, n] of Object.entries(p.checks)) {
        assert.match(k, /^(error|warning|info):brep\.\w+$/);
        assert.ok(Number.isInteger(n) && n > 0, `${k} ${n}`);
      }
    }
    assert.equal(new Set(rec!.parts!.map((p) => p.source)).size, rec!.parts!.length);
    // The same file again, the same record but for its time.
    const twice = readScan(run().stdout).files;
    assert.deepEqual([...twice.values()][0]!.parts, rec!.parts);
    const c = compareScans(files, twice);
    assert.equal(c.same, healParts().length);
    assert.equal(comparisonFails(c), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
