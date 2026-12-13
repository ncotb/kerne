// The @ncotb packages no longer published (renamed, merged into another, removed), for publish-npm.ts: npm can't
// rename a package, and unpublishing is all but closed once a version is out, so a retired name is deprecated (still
// installable, every install warned) with a message saying where it went. The names and messages are in
// npm-retired.json, `{"@ncotb/old": "renamed @ncotb/new"}`; a package leaves the workspace in the same commit that
// adds it there.

import fs from 'node:fs';
import path from 'node:path';

/** The retired packages and their deprecation messages, as committed. */
export function retiredPackages(): Record<string, string> {
  return JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'npm-retired.json'), 'utf8')) as
    Record<string, string>;
}

/** What stops a release before anything is published. Each list sorted; all empty, nothing does. */
export interface RetiredProblems {
  /** On npm under the scope, neither in the workspace nor retired: it would be left as it is, unexplained. */
  stray: string[];
  /** Both in the workspace and retired. */
  both: string[];
  /** Retired with an empty message (npm reads an empty message as taking a deprecation back). */
  empty: string[];
}

/** The problems of a release whose workspace publishes `workspace`, with `onNpm` the scope's packages on npm. */
export function retiredProblems(onNpm: readonly string[], workspace: readonly string[],
  retired: Readonly<Record<string, string>>): RetiredProblems {
  const ours = new Set(workspace);
  return {
    stray: onNpm.filter((n) => !ours.has(n) && !Object.hasOwn(retired, n)).sort(),
    both: workspace.filter((n) => Object.hasOwn(retired, n)).sort(),
    empty: Object.keys(retired).filter((n) => !retired[n]!.trim()).sort(),
  };
}

/** One retired package's step: deprecated with its message, or as it is (deprecated so already, or never on npm). */
export interface RetiredStep {
  name: string;
  message: string;
  action: 'deprecate' | 'done' | 'notOnNpm';
}

/**
 * Each retired package's step, by name: `deprecated` is npm's deprecation message of its latest version (undefined:
 * none). A package deprecated with another message is deprecated again with the committed one.
 */
export function retiredSteps(onNpm: readonly string[], retired: Readonly<Record<string, string>>,
  deprecated: Readonly<Record<string, string | undefined>>): RetiredStep[] {
  const there = new Set(onNpm);
  return Object.keys(retired).sort().map((name) => {
    const message = retired[name]!;
    const action = !there.has(name) ? 'notOnNpm' : deprecated[name] === message ? 'done' : 'deprecate';
    return { name, message, action };
  });
}
