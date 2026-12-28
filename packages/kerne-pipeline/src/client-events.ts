// A session's work events back into the events the viewer takes (model-load.ts' ModelEvents), for a client of a
// server: the inverse of pipeline.ts' sayer. Each event's blobs are fetched together (the host's `fetch`, by hash) and
// decoded as views on their bytes (blobs.ts); an EventDecoder hands the events on in the order they were pushed,
// however their fetches end. Usable in a browser worker: no Node API, nothing of the pipeline's own work.
//
// What differs from the model worker's events: a part's B-rep model stays a hash (`modelBlob`), fetched when asked
// (fetchPartModel), and no analysis comes with it (the server keeps analyses: their shell volumes are in the measures);
// a `files` event has no `back` (the server holds its own meshes, never lent by a client); a scene's parts' `brep`
// holds no model, as postable's. A join's events (kerne-session's joinEvents: the scene, the parts kept, the end) are
// work events too and decode the same way.

import { openBrep } from '@ncotb/cad-brep';
import type { Diagnostic, Measures, Mesh, Scene } from '@ncotb/cad-scene';
import type { WorkEvent } from '@ncotb/kerne-session';
import { decodeBlob, decodeMesh } from './blobs.ts';
import type { FileMeshFacts, ModelEvent } from './model-load.ts';
import type { PartModel } from './part-model.ts';
import { SLOTS } from './mesh-lending.ts';

/** Bytes by their hash (a server's `GET /blob/<hash>`). */
export type FetchBlob = (hash: string) => Promise<Uint8Array>;

type Of<T extends ModelEvent['type']> = Extract<ModelEvent, { type: T }>;

/** A part meshed, as a client gets it: the model worker's `mesh` event with its model a hash, and no analysis. */
export type ClientMeshEvent = Omit<Of<'mesh'>, 'model' | 'analysis'> & {
  /** The part's B-rep model's blob (fetchPartModel). */
  modelBlob: string;
};

/** A part held, as a client gets it: the model worker's `held` event with its model a hash, and no analysis. */
export type ClientHeldEvent = Omit<Of<'held'>, 'model' | 'analysis'> & {
  /** The part's B-rep model's blob (fetchPartModel). */
  modelBlob: string;
};

/** An export's progress: parts meshed for it of those to mesh. */
export interface ExportProgressEvent {
  /** What it is. */
  type: 'export-progress';
  /** Parts meshed. */
  done: number;
  /** Parts to mesh. */
  total: number;
}

/** A work event as the viewer takes it (the file's comment). */
export type ClientEvent = Exclude<ModelEvent, { type: 'mesh' | 'held' | 'files' }> | ClientMeshEvent
  | ClientHeldEvent | Omit<Of<'files'>, 'back'> | ExportProgressEvent;

/** Why a work event couldn't be decoded. */
export type DecodeErrorCode = 'unknownEvent' | 'field' | 'fetch';

/**
 * A work event not decoded: `unknownEvent` a type no pipeline says, `field` a field that isn't what the pipeline puts
 * there (`field` names it), `fetch` a blob the fetch failed on (`cause` its error).
 */
export class DecodeError extends Error {
  /** What was wrong. */
  readonly code: DecodeErrorCode;
  /** The event's type. */
  readonly event: string;
  /** The field, where one was wrong or its blob not fetched. */
  readonly field: string | undefined;
  constructor(code: DecodeErrorCode, event: string, field: string | undefined, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'DecodeError';
    this.code = code;
    this.event = event;
    this.field = field;
  }
}

/** One event's fetches: each hash fetched once, whatever names it. */
function fetcher(ev: WorkEvent, fetch: FetchBlob) {
  const got = new Map<string, Promise<Uint8Array>>();
  return (field: string, hash: unknown): Promise<Uint8Array> => {
    if (typeof hash !== 'string') {
      return Promise.reject(new DecodeError('field', ev.type, field, `${ev.type}'s ${field} names no blob`));
    }
    let p = got.get(hash);
    if (!p) {
      got.set(hash, p = fetch(hash).catch((e: unknown) => {
        throw new DecodeError('fetch', ev.type, field, `${ev.type}'s ${field}: blob ${hash} not fetched`, e);
      }));
    }
    return p;
  };
}

const partOf = (ev: WorkEvent): number => {
  if (typeof ev.part !== 'number') throw new DecodeError('field', ev.type, 'part', `${ev.type} names no part`);
  return ev.part;
};

/**
 * A scene's blob back into the scene the page holds: its meshes by their blobs, each blob fetched once. Within a part,
 * one blob is one mesh (a slot and the file mesh it is, as the model worker's); across parts, each part its own Mesh,
 * its arrays views on the same bytes (the page lends, restores and disposes meshes per part).
 */
async function sceneOf(value: unknown, get: (field: string, hash: unknown) => Promise<Uint8Array>): Promise<Scene> {
  const s = value as Scene;
  const parts = await Promise.all(s.parts.map(async (p) => {
    const meshes = new Map<string, Promise<Mesh>>();
    const mesh = (ref: unknown): Promise<Mesh> => {
      const hash = (ref as { blob?: unknown } | null)?.blob;
      const key = typeof hash === 'string' ? hash : '';
      let m = meshes.get(key);
      if (!m) meshes.set(key, m = get('scene.mesh', hash).then(decodeMesh));
      return m;
    };
    const q = { ...p };
    if (p.brep) q.brep = { model: undefined as never };
    if (p.meshesFromFile) q.meshesFromFile = await Promise.all(p.meshesFromFile.map(mesh));
    for (const k of SLOTS) if (p[k]) q[k] = await mesh(p[k]);
    return q;
  }));
  return { ...s, parts };
}

/** A work event back into the event the viewer takes (the file's comment); rejects with a DecodeError. */
export async function decodeWorkEvent(ev: WorkEvent, fetch: FetchBlob): Promise<ClientEvent> {
  const get = fetcher(ev, fetch);
  const blob = async (field: string) => decodeBlob(await get(field, ev[field]));
  switch (ev.type) {
    case 'importing':
      return { type: 'importing', progress: ev.progress as unknown as Of<'importing'>['progress'] };
    case 'healing':
      return { type: 'healing', parts: (ev.parts ?? []) as number[] };
    case 'healed':
      return { type: 'healed', part: partOf(ev) };
    case 'slots':
      return { type: 'slots', slots: ev.slots as unknown as Of<'slots'>['slots'] };
    case 'scene': {
      if (typeof ev.edgeParts !== 'number') {
        throw new DecodeError('field', ev.type, 'edgeParts', 'scene says no count of edge parts');
      }
      return { type: 'scene', scene: await sceneOf(await blob('scene'), get), edgeParts: ev.edgeParts };
    }
    case 'mesh': {
      const part = partOf(ev);
      if (typeof ev.model !== 'string') throw new DecodeError('field', ev.type, 'model', 'mesh names no model');
      if (ev.mesh !== null && typeof ev.mesh !== 'string') {
        throw new DecodeError('field', ev.type, 'mesh', 'mesh\'s mesh is neither a blob nor null');
      }
      const [mesh, measures, foundEdges] = await Promise.all([
        ev.mesh === null ? undefined : get('mesh', ev.mesh).then(decodeMesh),
        ev.measures === undefined ? undefined : blob('measures') as Promise<Measures>,
        ev.foundEdges === undefined ? undefined : blob('foundEdges') as Promise<Float32Array>]);
      return { type: 'mesh', part, mesh, modelBlob: ev.model, ...(measures ? { measures } : {}),
        ...(foundEdges ? { foundEdges } : {}) };
    }
    case 'held': {
      const part = partOf(ev);
      if (typeof ev.model !== 'string') throw new DecodeError('field', ev.type, 'model', 'held names no model');
      const measures = ev.measures === undefined ? undefined : await blob('measures') as Measures;
      return { type: 'held', part, modelBlob: ev.model, ...(measures ? { measures } : {}) };
    }
    case 'files': {
      const part = partOf(ev);
      const [meshes, foundEdges] = await Promise.all([blob('meshes') as Promise<FileMeshFacts[]>,
        ev.foundEdges === undefined ? undefined : blob('foundEdges') as Promise<Float32Array>]);
      return { type: 'files', part, meshes, ...(typeof ev.drawn === 'number' ? { drawn: ev.drawn } : {}),
        ...(foundEdges ? { foundEdges } : {}) };
    }
    case 'edges':
      return { type: 'edges', part: partOf(ev), positions: await blob('positions') as Float32Array };
    case 'done': {
      const diagnostics = await blob('diagnostics') as Diagnostic[];
      return { type: 'done', diagnostics, ...(ev.meshing ? { meshing: ev.meshing as unknown as Of<'done'>['meshing'] }
        : {}), ...(ev.bounds ? { bounds: ev.bounds as unknown as Of<'done'>['bounds'] } : {}) };
    }
    case 'export-progress':
      return { type: 'export-progress', done: Number(ev.done), total: Number(ev.total) };
    default:
      throw new DecodeError('unknownEvent', ev.type, undefined, `no pipeline says ${ev.type}`);
  }
}

/**
 * Work events decoded as they come, handed on in the order pushed: each event's blobs fetched at once, beside the
 * events before it, and the event said once it and every one before it are decoded. After an event fails, nothing more
 * is said (what follows may need it: a mesh its scene), and `onError` hears of it once.
 */
export class EventDecoder {
  private readonly fetch: FetchBlob;
  private readonly onEvent: (ev: ClientEvent) => void;
  private readonly onError: (e: unknown) => void;
  private queue: Promise<void> = Promise.resolve();
  private failed = false;

  /** A decoder fetching by `fetch`, saying each event to `onEvent` and the first failure to `onError`. */
  constructor(fetch: FetchBlob, onEvent: (ev: ClientEvent) => void, onError: (e: unknown) => void) {
    this.fetch = fetch;
    this.onEvent = onEvent;
    this.onError = onError;
  }

  /** A work event, after every one pushed before it. */
  push(ev: WorkEvent): void {
    if (this.failed) return;
    const decoded = decodeWorkEvent(ev, this.fetch);
    // (Its rejection is taken in turn below; seen now, so it isn't reported as unhandled while earlier ones wait.)
    decoded.catch(() => {});
    this.queue = this.queue.then(async () => {
      if (this.failed) return;
      let out: ClientEvent;
      try {
        out = await decoded;
      } catch (e) {
        this.failed = true;
        this.onError(e);
        return;
      }
      this.onEvent(out);
    });
  }

  /** Resolves once every event pushed so far is said (or the decoder has failed). */
  idle(): Promise<void> {
    return this.queue;
  }
}

/**
 * A part's B-rep model fetched by its blob (a ClientMeshEvent's or ClientHeldEvent's `modelBlob`) and opened: its
 * buffer, the page's to hold (PartModel, without an analysis). Throws cad-brep's BrepFormatError where the bytes
 * aren't a model, and a DecodeError (`fetch`) where the fetch fails.
 */
export async function fetchPartModel(hash: string, fetch: FetchBlob): Promise<PartModel> {
  let bytes: Uint8Array;
  try {
    bytes = await fetch(hash);
  } catch (e) {
    throw new DecodeError('fetch', 'model', 'model', `model ${hash} not fetched`, e);
  }
  // (The page's own buffer, the model's bytes alone, as the model worker hands one over.)
  const model = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer as ArrayBuffer : bytes.slice().buffer;
  openBrep(new Uint8Array(model));
  return { model };
}
