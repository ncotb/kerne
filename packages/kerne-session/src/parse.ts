// A command as it came from a client, checked: anything may arrive over a network.

import { refusal, type Refusal } from './codes.ts';
import type { Command, Json, OverrideChange, TreeEdit, TreePlace } from './types.ts';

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

function placeOf(v: unknown): TreePlace | undefined {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined;
  const p = v as Record<string, unknown>;
  if (!Number.isSafeInteger(p.index) || (p.index as number) < 0) return undefined;
  if (p.parent !== undefined && typeof p.parent !== 'string') return undefined;
  return { index: p.index as number, ...(p.parent !== undefined ? { parent: p.parent } : {}) };
}

/** An edit of the optree with nothing but its own fields, or undefined. */
function editOf(v: unknown): TreeEdit | undefined {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined;
  const e = v as Record<string, unknown>;
  const text = (x: unknown): x is string => typeof x === 'string';
  switch (e.op) {
    case 'insert': {
      const at = e.at === undefined ? undefined : placeOf(e.at);
      if (!text(e.text) || (e.at !== undefined && !at)) return undefined;
      return { op: 'insert', text: e.text, ...(at ? { at } : {}) };
    }
    case 'remove':
      return isPaths(e.ids) ? { op: 'remove', ids: e.ids } : undefined;
    case 'move': {
      const at = placeOf(e.at);
      return text(e.id) && at ? { op: 'move', id: e.id, at } : undefined;
    }
    case 'change':
      return text(e.text) ? { op: 'change', text: e.text } : undefined;
    case 'suppress':
      return isPaths(e.ids) && typeof e.suppressed === 'boolean'
        ? { op: 'suppress', ids: e.ids, suppressed: e.suppressed } : undefined;
    case 'group':
      return isPaths(e.ids) && text(e.name) ? { op: 'group', ids: e.ids, name: e.name } : undefined;
    case 'ungroup':
      return text(e.id) ? { op: 'ungroup', id: e.id } : undefined;
    case 'rename':
      return text(e.id) && text(e.name) ? { op: 'rename', id: e.id, name: e.name } : undefined;
    case 'bar': {
      const at = e.at === undefined ? undefined : placeOf(e.at);
      return e.at !== undefined && !at ? undefined : { op: 'bar', ...(at ? { at } : {}) };
    }
    case 'refer':
      return text(e.from) && text(e.to) ? { op: 'refer', from: e.from, to: e.to } : undefined;
    case 'detail':
      return text(e.part) && text(e.from) && text(e.to)
        ? { op: 'detail', part: e.part, from: e.from, to: e.to } : undefined;
    default:
      return undefined;
  }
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
    case 'load':
      return c.file !== undefined && isJson(c.file) ? { type: 'load', file: c.file } : bad('file');
    case 'edit': {
      if (!Array.isArray(c.edits)) return bad('edits');
      const edits: TreeEdit[] = [];
      for (let i = 0; i < c.edits.length; i++) {
        const e = editOf(c.edits[i]);
        if (!e) return bad(`edits[${i}]`);
        edits.push(e);
      }
      return { type: 'edit', edits };
    }
    case 'save':
      return c.request !== undefined && isJson(c.request) ? { type: 'save', request: c.request } : bad('request');
    case 'new': case 'mesh': case 'cancel': case 'undo': case 'redo':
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
