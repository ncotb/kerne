// npm-stage.ts's choice of the Node-API bindings a package ships: a binding's name read from its file's, each one of
// the platforms shipped staged where its record is the tree's inputs hash, every other refused with why; and the
// platforms a staged package lacks, per module.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindingFile, bindingsToStage, missingPlatforms, PLATFORMS, REQUIRED_PLATFORMS } from '../scripts/npm-stage.ts';

test('bindingFile: <name>-<platform>-<arch>.node, nothing else', () => {
  assert.deepEqual(bindingFile('cad_geom-darwin-arm64.node'), { name: 'cad_geom', platform: 'darwin-arm64' });
  assert.deepEqual(bindingFile('tess_kerne-linux-x64.node'), { name: 'tess_kerne', platform: 'linux-x64' });
  for (const f of ['cad_geom-darwin-arm64.node.inputs', 'cad_geom.wasm', 'cad_geom.mjs', 'cad_geom-darwin.node',
    'x/cad_geom-darwin-arm64.node']) assert.equal(bindingFile(f), undefined, f);
});

test('bindingsToStage: fresh bindings of the platforms shipped staged; another platform, an unknown module, no '
  + 'record, a stale record refused', () => {
  const hashes: Record<string, string> = { cad_geom: 'g1', tess_kerne: 't1' };
  const records: Record<string, string> = { 'cad_geom-darwin-arm64.node': 'g1', 'cad_geom-linux-x64.node': 'g0',
    'cad_geom-win32-x64.node': 'g1', 'other-darwin-arm64.node': 'o1', 'tess_kerne-linux-arm64.node': 't1' };
  const files = ['cad_geom.wasm', 'cad_geom-darwin-arm64.node', 'cad_geom-darwin-arm64.node.inputs',
    'cad_geom-linux-x64.node', 'cad_geom-win32-x64.node', 'cad_geom-darwin-x64.node', 'other-darwin-arm64.node',
    'tess_kerne-linux-arm64.node'];
  assert.deepEqual(bindingsToStage(files, (n) => hashes[n], (f) => records[f]), {
    stage: ['cad_geom-darwin-arm64.node', 'tess_kerne-linux-arm64.node'],
    problems: [{ file: 'cad_geom-darwin-x64.node', why: 'unrecorded' }, { file: 'cad_geom-linux-x64.node',
      why: 'stale' }, { file: 'cad_geom-win32-x64.node', why: 'platform' }, { file: 'other-darwin-arm64.node',
      why: 'unknown' }] });
  assert.deepEqual(bindingsToStage(['cad_geom.wasm'], () => 'h', () => 'h'), { stage: [], problems: [] });
});

test('missingPlatforms: per module with a binding, the platforms shipped it lacks', () => {
  assert.deepEqual([...PLATFORMS], ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64']);
  assert.deepEqual(missingPlatforms(['b-linux-x64.node', 'a.wasm', 'a-darwin-arm64.node', 'b-darwin-arm64.node',
    'b-darwin-x64.node', 'b-linux-arm64.node']), { a: ['darwin-x64', 'linux-arm64', 'linux-x64'] });
  assert.deepEqual(missingPlatforms(['a.wasm', 'a.mjs']), {});
  assert.deepEqual(missingPlatforms(PLATFORMS.map((p) => `a-${p}.node`)), {});
  assert.deepEqual([...REQUIRED_PLATFORMS], ['darwin-arm64']);
  assert.deepEqual(missingPlatforms(['a-darwin-x64.node', 'b-darwin-arm64.node', 'c-linux-x64.node',
    'c-darwin-arm64.node'], REQUIRED_PLATFORMS), { a: ['darwin-arm64'] });
  assert.deepEqual(missingPlatforms(['a-linux-x64.node'], ['linux-x64', 'darwin-x64']), { a: ['darwin-x64'] });
});
