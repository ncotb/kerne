// Publishes every package to npm under @ncotb, rarely and by hand, apart from the viewer's deployment: from any
// machine with the full checkout (modules built: check-dist; the corpus, for the release check) and npm logged in as
// an @ncotb publisher (`npm login`), whoever runs it giving npm's 2FA as it asks. It refuses unless the tree is clean
// and HEAD is the release's tag (V<version>, pushed); runs the release check (npm-check.ts), then publishes the staged
// packages in dependency order, each with public access. A version already on npm is skipped, so a run cut short
// resumes where it stopped. Then it deprecates the packages retired (npm-retired.ts: renamed, merged, removed) that
// aren't deprecated so already; and it refuses, before publishing anything, a package of the scope on npm that's
// neither in the workspace nor retired.
//   npm run publish-npm [-- --dry-run]   (--dry-run: npm publish --dry-run, no tag or login needed; deprecations
//   said, not made, and the scope's packages read from npm only when logged in)

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { retiredPackages, retiredProblems, retiredSteps } from './npm-retired.ts';

const repo = path.resolve(import.meta.dirname, '..');
const dry = process.argv.includes('--dry-run');
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
const die = (why: string): never => {
  console.error(`publish-npm: ${why}`);
  process.exit(1);
};

const version = (JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')) as { version: string }).version;
const tag = `V${version}`;
if (!dry) {
  if (git('status', '--porcelain')) die('the tree has uncommitted changes');
  if (!git('tag', '--points-at', 'HEAD').split('\n').includes(tag)) die(`HEAD isn't tagged ${tag}`);
  if (!git('ls-remote', '--tags', 'origin', tag)) die(`${tag} isn't pushed`);
  const who = spawnSync('npm', ['whoami'], { encoding: 'utf8' });
  if (who.status !== 0) die('not logged in to npm: npm login');
  console.log(`publishing ${tag} as ${who.stdout.trim()}`);
}

// The scope's packages on npm against the workspace's and the retired ones, before anything is published.
const SCOPE = '@ncotb';
const workspace = fs.readdirSync(path.join(repo, 'packages'))
  .map((d) => path.join(repo, 'packages', d, 'package.json'))
  .filter((f) => fs.existsSync(f)).map((f) => (JSON.parse(fs.readFileSync(f, 'utf8')) as { name: string }).name);
const retired = retiredPackages();
const listed = spawnSync('npm', ['access', 'list', 'packages', SCOPE, '--json'], { encoding: 'utf8' });
const onNpm = listed.status === 0 ? Object.keys(JSON.parse(listed.stdout || '{}') as Record<string, string>)
  : undefined;
if (!onNpm) {
  if (!dry) die(`couldn't list ${SCOPE}'s packages on npm: ${listed.stderr.trim()}`);
  console.log(`(${SCOPE}'s packages on npm not listed, so retired packages not checked: not logged in?)`);
}
if (onNpm) {
  const p = retiredProblems(onNpm, workspace, retired);
  if (p.stray.length) {
    die(`on npm, neither in the workspace nor in scripts/npm-retired.json: ${p.stray.join(', ')}`);
  }
  if (p.both.length) die(`in the workspace and in scripts/npm-retired.json: ${p.both.join(', ')}`);
  if (p.empty.length) die(`retired without a message in scripts/npm-retired.json: ${p.empty.join(', ')}`);
}

// The release check stages and packs every package, and tries them as a dependent would.
const checked = spawnSync(process.execPath, [path.join(repo, 'scripts/npm-check.ts')], { stdio: 'inherit' });
if (checked.status !== 0) die('the release check failed');

// Dependency order: each package after the @ncotb packages it depends on.
const staged = path.join(repo, '.npm/packages');
const pkgs = fs.readdirSync(staged).map((d) => ({ dir: path.join(staged, d), ...(JSON.parse(fs.readFileSync(
  path.join(staged, d, 'package.json'), 'utf8')) as { name: string; version: string;
  dependencies?: Record<string, string>; peerDependencies?: Record<string, string> }) }));
const order: typeof pkgs = [];
const visit = (p: (typeof pkgs)[number], seen: Set<string>) => {
  if (order.includes(p)) return;
  if (seen.has(p.name)) die(`a dependency cycle through ${p.name}`);
  seen.add(p.name);
  for (const d of Object.keys({ ...p.dependencies, ...p.peerDependencies })) {
    const dep = pkgs.find((q) => q.name === d);
    if (dep) visit(dep, seen);
  }
  order.push(p);
};
for (const p of pkgs) visit(p, new Set());

for (const p of order) {
  if (p.version !== version) die(`${p.name} is ${p.version}, not ${version}`);
  const on = spawnSync('npm', ['view', `${p.name}@${p.version}`, 'version'], { encoding: 'utf8' });
  // (A dry run too: npm publish --dry-run refuses a version already published.)
  if (on.status === 0 && on.stdout.trim() === p.version) {
    console.log(`${p.name}@${p.version}: on npm already`);
    continue;
  }
  console.log(`${p.name}@${p.version}: publishing${dry ? ' (dry run)' : ''}`);
  const r = spawnSync('npm', ['publish', p.dir, '--access', 'public', ...(dry ? ['--dry-run'] : [])],
    { stdio: 'inherit' });
  if (r.status !== 0) die(`${p.name} failed: fix and run again (what's published is kept)`);
}
console.log(`${dry ? 'dry run: ' : ''}${order.length} packages ${dry ? 'would be ' : ''}published as ${tag}`);

// The retired packages deprecated, each once (npm deprecate without a range: every version).
if (onNpm) {
  const deprecated: Record<string, string | undefined> = {};
  for (const name of Object.keys(retired)) {
    if (!onNpm.includes(name)) continue;
    const v = spawnSync('npm', ['view', name, 'deprecated', '--json'], { encoding: 'utf8' });
    if (v.status !== 0) die(`couldn't read ${name}'s deprecation: ${v.stderr.trim()}`);
    deprecated[name] = v.stdout.trim() ? JSON.parse(v.stdout) as string : undefined;
  }
  for (const step of retiredSteps(onNpm, retired, deprecated)) {
    if (step.action === 'notOnNpm') console.log(`${step.name}: retired, never on npm`);
    else if (step.action === 'done') console.log(`${step.name}: deprecated already`);
    else if (dry) console.log(`${step.name}: would be deprecated: ${step.message}`);
    else {
      console.log(`${step.name}: deprecating: ${step.message}`);
      const r = spawnSync('npm', ['deprecate', step.name, step.message], { stdio: 'inherit' });
      if (r.status !== 0) die(`deprecating ${step.name} failed: run again (what's done is kept)`);
    }
  }
}
