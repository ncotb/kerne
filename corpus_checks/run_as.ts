// The build of every module with a native one, in every corpus check: RUN_AS=native or RUN_AS=wasm (each module's
// init option runAs), unset each one's own default (native where its binding is built, else the WebAssembly
// module). kerne-cli convert runs get runAsArgs, its --run-as, which sets every module's build as this does. The
// modules: the backends tess-kerne, kerne-smlib and kerne-occt (a pool's backend options, backendOptions, or a
// backend's own init, kerneOptions), and cad-geom and cad-oracle (healing, the mesh judge, the area oracle,
// records), which load in every thread that uses them: loadBuilds in a check's own processes (checkHeader in its main
// one, runner-child.ts in its children) before anything else loads them, so each package's plain init() answers that
// module from then on, and poolBuilds in each pool, whose workers load them first. A module that can't run as asked
// (its binding not built, or failing to load) stops the check: RunAsError where its own init loads another build or
// a backend's binding isn't there, a pool's PoolError 'buildRefused' where a worker's does. The header says which
// build each module runs (buildsLine, checkHeader's). round.ts passes RUN_AS to its checks with the rest of its
// environment. Read where asked: a value other than the two throws.
import type { ModuleBuilds } from '../packages/kerne-workers/src/node.ts';
import { init as initGeom } from '../packages/cad-geom/src/index.ts';
import { init as initOracle } from '../packages/cad-oracle/src/index.ts';
import { workerIsolation as kerneIsolation } from '../packages/tess-kerne/src/index.ts';
import { workerIsolation as smlibIsolation } from '../packages/kerne-smlib/src/index.ts';
import { workerIsolation as occtIsolation } from '../packages/kerne-occt/src/index.ts';

export type RunAs = 'native' | 'wasm';

/** The backends whose build RUN_AS sets (a pool's backend options). */
export type BuiltBackend = 'tess-kerne' | 'kerne-smlib' | 'kerne-occt';

/** RUN_AS parsed: undefined where unset or empty. */
export function parseRunAs(value: string | undefined): RunAs | undefined {
  if (value === undefined || value === '') return undefined;
  if (value === 'native' || value === 'wasm') return value;
  throw new Error(`RUN_AS=${value}: native or wasm`);
}

/** The build RUN_AS asks for, undefined where unset. */
export function runAsAsked(): RunAs | undefined {
  return parseRunAs(process.env.RUN_AS);
}

/** A module that can't run as RUN_AS asks: `module` which, `ranAs` the build it would run as. */
export class RunAsError extends Error {
  /** The module. */
  readonly module: BuiltBackend | 'cad-geom' | 'cad-oracle';
  /** The build asked. */
  readonly asked: RunAs;
  /** The build it runs as instead. */
  readonly ranAs: RunAs;

  constructor(module: RunAsError['module'], asked: RunAs, ranAs: RunAs) {
    super(`RUN_AS=${asked}: ${module} runs as ${ranAs}`);
    this.name = 'RunAsError';
    this.module = module;
    this.asked = asked;
    this.ranAs = ranAs;
  }
}

/** A backend's init options for the build asked (none where RUN_AS is unset). */
export function kerneOptions(): { runAs?: RunAs } {
  const runAs = runAsAsked();
  return runAs ? { runAs } : {};
}

/** A pool backend's `options` for package `pkg`: its build where it's a BuiltBackend and RUN_AS is set, else none. */
export function backendOptions(pkg: string): { options?: { runAs?: RunAs } } {
  return (pkg === 'tess-kerne' || pkg === 'kerne-smlib' || pkg === 'kerne-occt') && runAsAsked()
    ? { options: kerneOptions() } : {};
}

/** A pool's `builds` for the build asked: cad-geom's and cad-oracle's in its workers (none where RUN_AS is unset). */
export function poolBuilds(): { builds?: ModuleBuilds } {
  const runAs = runAsAsked();
  return runAs ? { builds: { geom: runAs, oracle: runAs } } : {};
}

/** kerne-cli convert's arguments for the build asked (its --run-as: every module's). */
export function runAsArgs(): string[] {
  const runAs = runAsAsked();
  return runAs ? ['--run-as', runAs] : [];
}

/**
 * cad-geom's and cad-oracle's modules loaded in this thread as RUN_AS asks (each its default where unset), before
 * anything else loads them; RunAsError where one loads as another build. The build each runs as.
 */
export async function loadBuilds(): Promise<{ geom: RunAs; oracle: RunAs }> {
  const runAs = runAsAsked(), opts = runAs ? { runAs } : undefined;
  const geom = (await initGeom(opts)).ranAs, oracle = (await initOracle(opts)).ranAs;
  if (runAs && geom !== runAs) throw new RunAsError('cad-geom', runAs, geom);
  if (runAs && oracle !== runAs) throw new RunAsError('cad-oracle', runAs, oracle);
  return { geom, oracle };
}

/**
 * The build backend `pkg` meshes as, by whether it will try its binding and the file is there (a binding there that
 * fails to load still falls back, warned on each result); RunAsError where RUN_AS asks native and it isn't built.
 */
export function backendBuild(pkg: BuiltBackend, runAs = runAsAsked()): RunAs {
  const isolation = { 'tess-kerne': kerneIsolation, 'kerne-smlib': smlibIsolation, 'kerne-occt': occtIsolation }[pkg];
  const build = isolation(runAs ? { runAs } : {}) === 'process' ? 'native' : 'wasm';
  if (runAs && build !== runAs) throw new RunAsError(pkg, runAs, build);
  return build;
}

/**
 * Whether a pool's workers for backend `pkg`, given `options` (its build: `runAs`; by default RUN_AS's), are processes
 * of their own (a native backend's) rather than threads of the process that starts the pool. Never throws: a build
 * that can't run as asked fails at the pool's init, not here.
 */
export function workerProcesses(pkg: BuiltBackend, options: { runAs?: RunAs } = kerneOptions()): boolean {
  const isolation = { 'tess-kerne': kerneIsolation, 'kerne-smlib': smlibIsolation, 'kerne-occt': occtIsolation }[pkg];
  return isolation(options) === 'process';
}

const WORD: Record<RunAs, string> = { native: 'native', wasm: 'WebAssembly' };

/**
 * The header's line: the build each module runs as, the backends `backends` (the ones the check meshes with) and
 * cad-geom and cad-oracle (loadBuilds', loading them here), and why (RUN_AS's value). Throws RunAsError where one
 * can't run as asked.
 */
export async function buildsLine(backends: BuiltBackend[] = []): Promise<string> {
  const runAs = runAsAsked(), { geom, oracle } = await loadBuilds();
  const each = [...backends.map((b) => `${b} ${WORD[backendBuild(b, runAs)]}`), `cad-geom ${WORD[geom]}`,
    `cad-oracle ${WORD[oracle]}`];
  return `builds: ${each.join(', ')} (${runAs ? `RUN_AS=${runAs}` : 'RUN_AS unset, each its default'})`;
}
