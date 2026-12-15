// tess-kerne's build for every corpus check that meshes with it: RUN_AS=native or RUN_AS=wasm (its init option
// runAs), unset its own default (native where its binding is built, else the WebAssembly module). A check passes
// kerneOptions() into tess-kerne's init (a pool's backend options), kerne-cli convert runs get runAsArgs(), and the
// header says which build meshed (checkHeader's `kerne`, corpus.ts). round.ts passes it to its checks with the rest
// of its environment. Read where asked (a check asks as it starts, for its header and its backends): a value other
// than the two throws.
import { workerIsolation } from '../packages/tess-kerne/src/index.ts';

export type RunAs = 'native' | 'wasm';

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

/** tess-kerne's init options for the build asked (none where RUN_AS is unset). */
export function kerneOptions(): { runAs?: RunAs } {
  const runAs = runAsAsked();
  return runAs ? { runAs } : {};
}

/** A pool backend's `options` for package `pkg`: tess-kerne's build where it's tess-kerne and RUN_AS is set. */
export function backendOptions(pkg: string): { options?: { runAs?: RunAs } } {
  return pkg === 'tess-kerne' && runAsAsked() ? { options: kerneOptions() } : {};
}

/** kerne-cli convert's arguments for the build asked. */
export function runAsArgs(): string[] {
  const runAs = runAsAsked();
  return runAs ? ['--run-as', runAs] : [];
}

/**
 * The header's line: which build meshes, by whether tess-kerne will try its binding and the file is there (a binding
 * there that fails to load still falls back, warned on each result).
 */
export function runAsLine(runAs = runAsAsked()): string {
  const native = workerIsolation(runAs ? { runAs } : {}) === 'process';
  const why = runAs ? `RUN_AS=${runAs}` : 'RUN_AS unset, its default';
  return `tess-kerne: ${native ? 'native' : 'WebAssembly'} (${why})`;
}
