// The operation tree: the ordered, grouped operations a scene is made by. The text and edits are text.ts's (also
// `@ncotb/kerne-optree/text`, without cad-scene); the executor is run.ts's.

export * from './text.ts';
export { Executor, graftRunner, structuralRunner } from './run.ts';
export type { DetailReport, ExecutorOptions, Graft, LedgerReport, Outcome, Reference, Result, RunContext, Runner,
  Status } from './run.ts';
