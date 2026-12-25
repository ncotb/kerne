// Whether this code runs in a kerne-workers worker process, which is one backend's alone: its main thread serves one
// request at a time and its only other thread is the pool's CPU reporter. kerne-workers' worker.process.ts sets the
// mark before it loads a backend; a backend reads it here, so it needs no dependency on kerne-workers. Only there may a
// native backend redirect the process's output during a call, or count the whole process's memory as its own.

/** The global kerne-workers' worker process sets to true (`globalThis[WORKER_PROCESS_MARK]`). */
export const WORKER_PROCESS_MARK: unique symbol = Symbol.for('@ncotb/kerne-workers process') as never;

type NodeGlobal = { process?: { getBuiltinModule?: (id: string) => unknown; memoryUsage?: { rss(): number } } };

/** Whether this is the main thread of a kerne-workers worker process (above). */
export function inWorkerProcess(): boolean {
  if ((globalThis as Record<symbol, unknown>)[WORKER_PROCESS_MARK] !== true) return false;
  const threads = (globalThis as NodeGlobal).process?.getBuiltinModule?.('node:worker_threads') as
    { isMainThread: boolean } | undefined;
  return threads?.isMainThread === true;
}

/**
 * The resident memory of this process in bytes where it is a kerne-workers worker process (the native backends'
 * `memoryBytes` there, so the pool recycles a worker whose allocator has kept a large part's memory), else 0: in a
 * thread or the caller's own process the process's memory isn't the backend's.
 */
export function workerProcessRss(): number {
  return inWorkerProcess() ? (globalThis as NodeGlobal).process?.memoryUsage?.rss() ?? 0 : 0;
}
