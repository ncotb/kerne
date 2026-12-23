// convert's refusals: why it stopped before converting, as a code and data (ConvertRefusal), and each code's one
// message builder (REFUSAL_MESSAGES, refusalMessage), whose words are what standard error says. A usage refusal (the
// command line, exit 1) is followed there by the usage text; a failure (exit 2) isn't.

import { type Diagnostic, messageOf } from '@ncotb/cad-scene';

/** Each refusal's data. Options are named without their dashes. */
export interface RefusalData {
  /** The command line refused by Node's parseArgs: its words, and its error code where it gives one. */
  args: { said: string; nodeCode?: string };
  /** --describe-target or --target naming no target. */
  targetName: { option: 'describe-target' | 'target'; given: string; targets: string[] };
  /** Not one input file. */
  inputs: { given: number };
  /** --appearance's file not one this reads (`problem`: cad-scene's appearance.malformed or appearance.version). */
  appearance: { file: string; problem: Diagnostic };
  /** No -o. */
  noOutput: Record<string, never>;
  /** -o - without --format. */
  stdoutNeedsFormat: Record<string, never>;
  /** No format with the output's extension (`extension`, else the output's name where it has none). */
  formatFromName: { name: string };
  /** --format naming none. */
  unknownFormat: { format: string };
  /** A value not among those an option takes. */
  notAllowed: { option: 'gltf-compression' | 'step-schema' | 'unit' | 'heal-on' | 'heal-off' | 'encoding' | 'backend'
    | 'fallback' | 'profile' | 'run-as' | 'input-format' | 'failing-parts' | 'obj-up'; given: string;
    allowed: string[] };
  /** A number an option refuses: not positive, negative, not whole, out of its range, past its most. */
  badNumber: { option: string; rule: 'positive' | 'nonNegative' | 'whole' | 'range' | 'atMost'; min?: number;
    max?: number };
  /** An option that needs another, or a setting it lacks. */
  needs: { option: string; needs: 'draco' | 'ap242' | 'cache' | 'meshes' | 'kerne' | 'extras' | 'notDraco' };
  /** An option for other formats' output: glTF (glb and gltf), gltf alone (its separate buffer), 3MF or STEP. */
  onlyFor: { option: string; format: 'gltf' | 'gltfFile' | '3mf' | 'step' | 'stl' | 'obj' };
  /** An option that doesn't apply to this output's format. */
  notFor: { option: string; format: '3mf' | 'step' | 'stl' | 'obj' };
  /**
   * An option for B-rep parts (healing, meshing, the backends, B-rep edges, STEP's text encoding) with input in a
   * format whose parts are meshes (`format`, @ncotb/importers' name).
   */
  needsBrep: { option: string; format: string };
  /**
   * An option for input whose importer makes its meshes' normals (`formats`, @ncotb/importers' names: INPUT_FORMATS'
   * `creases`), with input in another (`format`).
   */
  needsCreases: { option: string; format: string; formats: string[] };
  /** Two options given together that exclude each other. */
  together: { options: [string, string] };
  /** More than one meshing profile (each as given: `coarse`, `profile fine`). */
  profiles: { profiles: string[] };
  /** More than one target (each as given: `manufacturing`, `target analysis`). */
  targets: { targets: string[] };
  /** A format that writes a file beside its output, to standard output. */
  sidecarToStdout: { format: string; sidecar: string };
  /** The fallback backend the backend itself. */
  fallbackIsBackend: { backend: string };
  /** A fix both turned on and off. */
  fixTwice: { fix: string };
  /** --subtree naming no node of the model's tree (cad-scene's tree paths). */
  subtree: { given: string };
  /**
   * A failure: the input unreadable (`said`: why; `nodeCode` the file system's error code where it gives one, such as
   * ENOENT).
   */
  read: { input: string; said: string; nodeCode?: string };
  /** A failure: the output unwritable (`said` and `nodeCode` as `read`'s). */
  write: { output: string; said: string; nodeCode?: string };
  /**
   * A failure: the backend, or the fallback backend where one was asked for (`fallback`), not starting (`said`: the
   * error's message).
   */
  backendStart: { backend: string; fallback?: string; said: string };
  /** A failure: healing the imported models failing (`said`: the error's message). */
  heal: { said: string };
  /**
   * A failure: cad-geom's or cad-oracle's module running as another build than --run-as asks: `why` 'binding', its
   * native binding not built or not loading; 'thread', this thread's first module of it (what its plain loads answer,
   * an earlier convert's in this process) another build.
   */
  build: { module: 'cad-geom' | 'cad-oracle'; asked: 'native' | 'wasm'; ranAs: 'native' | 'wasm';
    why: 'binding' | 'thread' };
}
/** The kinds of refusal, `ConvertRefusal`'s `code`. */
export type RefusalCode = keyof RefusalData;

/** The failures (exit 2); the rest are usage refusals (exit 1). */
const FAILURES: ReadonlySet<RefusalCode> = new Set(['read', 'write', 'backendStart', 'heal', 'build']);

const list = (xs: readonly string[], last = ' or ') => (xs.length < 2 ? xs.join('')
  : `${xs.slice(0, -1).join(', ')}${last}${xs[xs.length - 1]}`);

/** Each code's words, from its data alone. */
export const REFUSAL_MESSAGES: { [C in RefusalCode]: (d: RefusalData[C]) => string } = {
  args: (d) => d.said,
  targetName: (d) => `--${d.option} takes ${list(d.targets)}, not '${d.given}'`,
  inputs: () => 'expected one input file',
  noOutput: () => 'expected an output file (-o)',
  stdoutNeedsFormat: () => 'writing standard output needs --format',
  formatFromName: (d) => `can't tell the format from '${d.name}'; use --format`,
  unknownFormat: (d) => `unknown format '${d.format}'`,
  notAllowed: (d) => {
    switch (d.option) {
      case 'unit': return `--unit must be one of ${d.allowed.join(', ')}, not '${d.given}'`;
      case 'heal-on': case 'heal-off':
        return `--${d.option} takes fixes from ${d.allowed.join(', ')}, not '${d.given}'`;
      case 'encoding': return `unknown encoding '${d.given}'`;
      case 'backend': return `unknown backend '${d.given}'`;
      case 'fallback': return `unknown fallback backend '${d.given}'`;
      default: return `--${d.option} must be ${list(d.allowed)}, not '${d.given}'`;
    }
  },
  badNumber: (d) => {
    switch (d.rule) {
      case 'positive': return `--${d.option} must be a positive number`;
      case 'nonNegative': return `--${d.option} must be a non-negative number`;
      case 'whole': return `--${d.option} must be a whole number`;
      case 'range': return `--${d.option} must be a whole number from ${d.min} to ${d.max}`;
      case 'atMost': return `--${d.option} must be at most ${d.max} degrees`;
    }
  },
  needs: (d) => {
    switch (d.needs) {
      case 'draco': return `--${d.option} applies to Draco compression`;
      case 'ap242': return `--${d.option} needs ap242 (AP214 has no tessellated geometry)`;
      case 'cache': return `--${d.option} needs --cache`;
      case 'meshes': return `--${d.option} applies to meshes: STEP output meshes nothing without --step-meshes`;
      case 'kerne': return `--${d.option} applies to the kerne backend (-b or --fallback)`;
      case 'extras': return `--${d.option} needs --extras (glTF's and 3MF's records are in our extras)`;
      case 'notDraco': return `--${d.option} needs --gltf-compression meshopt or none (Draco renumbers each `
        + 'primitive\'s vertices apart)';
    }
  },
  onlyFor: (d) => `--${d.option} applies to ${d.format === 'gltf' ? 'glb and gltf' : d.format === 'gltfFile'
    ? 'gltf' : d.format} output${d.format === 'gltfFile' ? ' (GLB holds its buffer)' : ''}`,
  notFor: (d) => `--${d.option} doesn't apply to ${d.format} output`,
  needsBrep: (d) => `--${d.option} applies to B-rep parts (STEP input); ${d.format} input holds meshes, written as `
    + 'they are',
  needsCreases: (d) => `--${d.option} applies to ${d.formats.join(', ')} input, whose normals it makes; ${d.format} `
    + 'input has its own',
  together: (d) => (d.options[0] === 'keep-failing' && d.options[1] === 'cache'
    ? '--keep-failing with --cache: its meshes aren\'t to be cached as normal ones'
    : `--${d.options[0]} and --${d.options[1]} together`),
  profiles: (d) => `${d.profiles.map((n) => `--${n}`).join(', ')}: one meshing profile at most`,
  targets: (d) => `${d.targets.map((n) => `--${n}`).join(', ')}: one target at most`,
  sidecarToStdout: (d) => `${d.format} writes a ${d.sidecar} file beside the output, so not to standard output`,
  fallbackIsBackend: (d) => `the fallback backend can't be the backend (${d.backend}); none for none`,
  fixTwice: (d) => `${d.fix} both in --heal-on and --heal-off`,
  subtree: (d) => `--subtree: no node '${d.given}' in the model's tree`,
  read: (d) => `can't read ${d.input}: ${d.said}`,
  appearance: (d) => `${d.file}: ${messageOf(d.problem.code, d.problem.data as never)}`,
  write: (d) => `can't write ${d.output}: ${d.said}`,
  backendStart: (d) => `can't start the ${d.backend}${d.fallback ? ` or ${d.fallback}` : ''} backend: ${d.said}`,
  heal: (d) => `can't heal: ${d.said}`,
  build: (d) => `--run-as ${d.asked}: ${d.module} runs as ${d.ranAs} here (${d.why === 'binding'
    ? 'its native binding not built, or not loading' : 'this thread loaded it so first'})`,
};

/** A refusal's words, as standard error says them, from its code and data (`REFUSAL_MESSAGES`). */
export function refusalMessage<C extends RefusalCode>(code: C, data: RefusalData[C]): string {
  return (REFUSAL_MESSAGES[code] as (d: RefusalData[C]) => string)(data);
}

/** Why convert stopped before converting: its code and data, the exit code it returns, the message its words. */
export class ConvertRefusal<C extends RefusalCode = RefusalCode> extends Error {
  /** Why, the key to `data` and the message. */
  readonly code: C;
  /** The facts the message is made from, by `code`. */
  readonly data: RefusalData[C];
  /** 1 for a usage refusal, 2 for a failure. */
  readonly exit: 1 | 2;
  constructor(code: C, data: RefusalData[C]) {
    super(refusalMessage(code, data));
    this.name = 'ConvertRefusal';
    this.code = code;
    this.data = data;
    this.exit = FAILURES.has(code) ? 2 : 1;
  }
}
