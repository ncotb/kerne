// What each check's committed logs were made with, and a run's arguments with them as defaults. Each check with a log
// exports `logs` (CheckLogs): by log name (`<name>.log` beside it), the positional arguments after its script and the
// environment. Its own name's entry is its defaults, so a plain `node corpus_checks/<check>.ts` makes its log;
// CORPUS_LOG chooses another of its logs (heal_effect's heal_effect_kerne). round.ts takes a log's name in place of a
// check's; test/log-args.test.ts holds the entries to the README's Log column.
import path from 'node:path';

/** What a log was made with: the positional arguments after the script, and environment variables. */
export interface LogArgs {
  /** In order; a list's path relative to the repository's root. */
  args: readonly string[];
  env?: Readonly<Record<string, string>>;
}

/** A check's logs by name: the check's own name its defaults, others chosen by CORPUS_LOG. */
export type CheckLogs = Readonly<Record<string, LogArgs>>;

/** The variable choosing a check's log other than its own name's. */
export const LOG_VAR = 'CORPUS_LOG';

/** A check's name from its script's path. */
export const checkName = (script: string) => path.basename(script, '.ts');

/** A log asked for (CORPUS_LOG, or round.ts's name) that no check makes. */
export class UnknownLogError extends Error {
  readonly code = 'unknownLog';
  readonly check: string;
  readonly log: string;
  readonly known: readonly string[];
  constructor(check: string, log: string, known: readonly string[]) {
    super(`${check} makes no log ${log} (it makes ${known.join(', ') || 'none'})`);
    this.name = 'UnknownLogError';
    this.check = check;
    this.log = log;
    this.known = known;
  }
}

/** The log a run makes: CORPUS_LOG's, else the check's own name's. Throws UnknownLogError on one it doesn't make. */
export function chosenLog(script: string, logs: CheckLogs, env: NodeJS.ProcessEnv = process.env): [string, LogArgs] {
  const name = env[LOG_VAR] || checkName(script), log = logs[name];
  if (!log) throw new UnknownLogError(checkName(script), name, Object.keys(logs));
  return [name, log];
}

/**
 * A variable as the run sees it: the environment's where set, else the chosen log's. For reads at a module's top
 * level, which come before its main's logDefaults; it changes nothing (the module may be imported to read `logs`).
 */
export function logEnv(script: string, logs: CheckLogs, env: NodeJS.ProcessEnv = process.env):
  (name: string) => string | undefined {
  const [, log] = chosenLog(script, logs, env);
  return (name) => env[name] ?? log.env?.[name];
}

/**
 * A run's positional arguments with the chosen log's as defaults: each the command line's where given, else the log's;
 * and the log's environment set where unset, so the check's own reads and the runner's children see it. A check calls
 * it first in its main, and reads its environment after.
 */
export function logDefaults(script: string, logs: CheckLogs, argv: readonly string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env): string[] {
  const [, log] = chosenLog(script, logs, env);
  for (const [k, v] of Object.entries(log.env ?? {})) env[k] ??= v;
  const given = argv.slice(2), out = [...given];
  for (let i = given.length; i < log.args.length; i++) out.push(log.args[i]!);
  return out;
}

/** A log's arguments as written in the README's Log column: its environment, then its positional arguments. */
export function logLine(log: LogArgs): string {
  return [...Object.entries(log.env ?? {}).map(([k, v]) => `${k}=${v}`), ...log.args].join(' ');
}

/** The full list and size most checks' logs read: the whole corpus, files up to 1000 MB. */
export const FULL: readonly string[] = ['test_corpus/third_party.txt', '1000'];
