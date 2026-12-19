// scripts/native-target.sh, what a Node-API binding is built for, run with stand-ins for the compiler and xcrun; and
// check-dist.ts naming bindings and their records by the target it exports.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const root = path.join(import.meta.dirname, '..');
const helper = path.join(root, 'scripts/native-target.sh');
const pinned = /^NATIVE_COMPILER_darwin='(.*), SDK (.*)'$/m.exec(fs.readFileSync(helper, 'utf8'));

type Target = { code: number; target?: string; tflags?: string[]; shared?: string[]; exported?: string };

/** The helper sourced with c++ and xcrun answering as given, and env: its exit code, and what it set if it passed. */
function target(compiler: string, sdk: string, env: Record<string, string> = {}): Target {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'native-target-'));
  try {
    fs.writeFileSync(path.join(bin, 'c++'), `#!/bin/sh\necho '${compiler}'\necho 'Target: elsewhere'\n`,
      { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'xcrun'), `#!/bin/sh\necho '${sdk}'\n`, { mode: 0o755 });
    const script = `NODE=${JSON.stringify(process.execPath)}; . ${JSON.stringify(helper)}
printf '%s\\n' "$TARGET" "\${TFLAGS[*]}" "\${SHARED[*]}" "$KERNE_NATIVE_TARGET"`;
    const { ARCH: _a, NATIVE_COMPILER: _n, ...rest } = process.env;
    const r = spawnSync('bash', ['-c', script], { env: { ...rest, PATH: `${bin}:${process.env.PATH}`, ...env },
      encoding: 'utf8' });
    if (r.status !== 0) return { code: r.status ?? -1 };
    const [t, flags, shared, exported] = r.stdout.split('\n');
    return { code: 0, target: t, tflags: flags!.split(' ').filter(Boolean), shared: shared!.split(' '),
      exported };
  } finally {
    fs.rmSync(bin, { recursive: true });
  }
}

test('native-target.sh on macOS: the host\'s or ARCH\'s target for the oldest macOS Node runs on, with the pinned '
  + 'compiler only', { skip: process.platform !== 'darwin' }, () => {
  assert.ok(pinned, 'a pin for macOS');
  const [compiler, sdk] = [pinned[1]!, pinned[2]!];
  const host = `darwin-${process.arch}`;
  const own = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  assert.deepEqual(target(compiler, sdk), { code: 0, target: host, tflags: ['-arch', own,
    '-mmacosx-version-min=13.5'], shared: ['-bundle', '-undefined', 'dynamic_lookup'], exported: host });
  assert.deepEqual(target(compiler, sdk, { ARCH: 'x64' }), { code: 0, target: 'darwin-x64', tflags: ['-arch',
    'x86_64', '-mmacosx-version-min=13.5'], shared: ['-bundle', '-undefined', 'dynamic_lookup'],
    exported: 'darwin-x64' });
  assert.equal(target(compiler, sdk, { ARCH: 'arm64' }).tflags![1], 'arm64');
  assert.equal(target(compiler, sdk, { ARCH: 'ia32' }).code, 2);
  // Another compiler, or the pinned one with another SDK: refused, unless NATIVE_COMPILER=any.
  assert.equal(target('Apple clang version 1.0.0', sdk).code, 1);
  assert.equal(target(compiler, '1.0').code, 1);
  assert.equal(target(compiler, sdk, { NATIVE_COMPILER: 'pinned' }).code, 0);
  assert.deepEqual(target('Apple clang version 1.0.0', sdk, { NATIVE_COMPILER: 'any', ARCH: 'x64' }).target,
    'darwin-x64');
});

test('native-target.sh elsewhere: the host\'s target only, no pin', { skip: process.platform === 'darwin' }, () => {
  const host = `${process.platform}-${process.arch}`;
  assert.deepEqual(target('gcc 1', ''), { code: 0, target: host, tflags: [], shared: ['-shared'], exported: host });
  assert.equal(target('gcc 1', '', { ARCH: process.arch === 'x64' ? 'arm64' : 'x64' }).code, 2);
});

test('check-dist: a binding and its record named by KERNE_NATIVE_TARGET, else by this host', () => {
  const names = (env: Record<string, string>) => {
    const { KERNE_NATIVE_TARGET: _, ...rest } = process.env;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { artifact } from ${JSON.stringify(
      path.join(root, 'scripts/check-dist.ts'))}; const a = artifact('cad_geom.node');
      console.log(JSON.stringify([a.outputs(''), a.record]));`], { env: { ...rest, ...env }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout) as [string[], string];
  };
  const host = `packages/cad-geom/dist/cad_geom-${process.platform}-${process.arch}.node`;
  assert.deepEqual(names({}), [[host], `${host}.inputs`]);
  const x = 'packages/cad-geom/dist/cad_geom-linux-x64.node';
  assert.deepEqual(names({ KERNE_NATIVE_TARGET: 'linux-x64' }), [[x], `${x}.inputs`]);
});
