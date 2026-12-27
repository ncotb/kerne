// A command as it came from a client, checked: anything may arrive over a network.

import { refusal, type Refusal } from './codes.ts';
import type { Command, Json, OverrideChange } from './types.ts';

/** How deep a command's JSON may nest. */
const DEPTH = 32;

function isJson(v: unknown, depth = 0): v is Json {
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v !== 'object' || depth >= DEPTH) return false;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) if (!isJson(v[i], depth + 1)) return false;
    return true;
  }
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return false;
  for (const k of Object.keys(v)) if (!isJson((v as Record<string, unknown>)[k], depth + 1)) return false;
  return true;
}

const isRecord = (v: unknown): v is Record<string, Json> => isJson(v) && typeof v === 'object' && v !== null
  && !Array.isArray(v);

function isPaths(v: unknown): v is string[] {
  if (!Array.isArray(v)) return false;
  for (let i = 0; i < v.length; i++) if (typeof v[i] !== 'string') return false;
  return true;
}

function isChanges(v: unknown): v is OverrideChange[] {
  if (!Array.isArray(v)) return false;
  for (let i = 0; i < v.length; i++) {
    const c = v[i] as unknown;
    if (!Array.isArray(c) || c.length !== 2 || typeof c[0] !== 'string' || !(c[1] === null || isRecord(c[1]))) {
      return false;
    }
  }
  return true;
}

/** A command from what a client sent, with nothing but its own fields; or why it isn't one. */
export function parseCommand(v: unknown): Command | Refusal {
  const bad = (at: string) => refusal('session.malformed', { at });
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return bad('command');
  const c = v as Record<string, unknown>;
  switch (c.type) {
    case 'open':
      return c.source !== undefined && isJson(c.source) ? { type: 'open', source: c.source } : bad('source');
    case 'settings':
      if (!isRecord(c.changes)) return bad('changes');
      if (c.mesh !== undefined && typeof c.mesh !== 'boolean') return bad('mesh');
      return { type: 'settings', changes: c.changes, ...(c.mesh ? { mesh: true } : {}) };
    case 'mesh': case 'cancel': case 'undo': case 'redo':
      return { type: c.type };
    case 'appearance':
      if (!isChanges(c.changes)) return bad('changes');
      if (c.selection !== undefined && !isPaths(c.selection)) return bad('selection');
      return { type: 'appearance', changes: c.changes, ...(c.selection ? { selection: c.selection } : {}) };
    case 'select':
      if (c.mode !== 'set' && c.mode !== 'add' && c.mode !== 'remove') return bad('mode');
      return isPaths(c.paths) ? { type: 'select', mode: c.mode, paths: c.paths } : bad('paths');
    case 'detection':
      return c.values !== undefined && isJson(c.values) ? { type: 'detection', values: c.values } : bad('values');
    case 'detect': case 'export':
      return c.request !== undefined && isJson(c.request) ? { type: c.type, request: c.request } : bad('request');
    default:
      return bad('type');
  }
}
