// Healing's and meshing's time, by part (Part.work, set by cad-heal's healScene and tessellateScene) and summed. The
// two phases overlap where parts are meshed as they're healed (tessellateScene's `ready`), so each phase's time is
// the sum of its parts' (each from when a worker took its jobs, never their wait in a queue), not the span of the
// phase.

import type { Scene, WorkSpan } from './scene.ts';
import type { WorkMeter } from './tessellator.ts';

/** A WorkMeter keeping what it's told: the jobs' summed time, the first start and the last end. */
export interface PartMeter extends WorkMeter {
  /** The jobs' summed time (ms). */
  ms: number;
  /** How many jobs were told. */
  jobs: number;
  /** The first job's start (performance.now()); Infinity with no jobs. */
  startMs: number;
  /** The last job's end (performance.now()); -Infinity with no jobs. */
  endMs: number;
}

/** A new meter, with no jobs told. */
export function partMeter(): PartMeter {
  const m: PartMeter = {
    ms: 0, jobs: 0, startMs: Infinity, endMs: -Infinity,
    add: (start, end) => {
      m.ms += end - start;
      m.jobs++;
      m.startMs = Math.min(m.startMs, start);
      m.endMs = Math.max(m.endMs, end);
    },
  };
  return m;
}

/**
 * A part's span in a phase run from `t0` to `t1` on this thread: its meter's jobs where it has any (the workers'
 * time) plus `hereMs` (time on this thread besides waiting for them), else, the work all here, `t1 - t0`.
 */
export function spanOf(m: PartMeter, t0: number, t1: number, hereMs = 0): WorkSpan {
  return m.jobs ? { startMs: m.startMs, endMs: t1, ms: m.ms + hereMs } : { startMs: t0, endMs: t1, ms: t1 - t0 };
}

/** A run's times: its wall time and each phase's parts' summed times, with healing's share of both. */
export interface WorkTimes {
  /** From `startMs` to the last part's meshing's (else healing's) end. */
  wallMs: number;
  /** The parts' healing times summed (WorkSpan.ms), in milliseconds. */
  healMs: number;
  /** The parts' meshing times summed (WorkSpan.ms), in milliseconds. */
  meshMs: number;
  /** healMs / (healMs + meshMs); 0 with neither. */
  healShare: number;
  /** The parts healed (those with a healing span). */
  healed: number;
  /** The parts meshed (those with a meshing span). */
  meshed: number;
}

/** The times of the scene's parts' last healing and meshing (`parts`, default all), the run begun at `startMs`. */
export function workTimes(scene: Scene, startMs: number, parts?: readonly number[]): WorkTimes {
  let healMs = 0, meshMs = 0, end = startMs, healed = 0, meshed = 0;
  for (const i of parts ?? scene.parts.map((_, k) => k)) {
    const w = scene.parts[i]?.work;
    if (w?.heal) healMs += w.heal.ms, end = Math.max(end, w.heal.endMs), healed++;
    if (w?.mesh) meshMs += w.mesh.ms, end = Math.max(end, w.mesh.endMs), meshed++;
  }
  return { wallMs: end - startMs, healMs, meshMs, healShare: healMs + meshMs ? healMs / (healMs + meshMs) : 0,
    healed, meshed };
}
