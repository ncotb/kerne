// What src/index.ts calls of a build of cad-oracle: the WebAssembly module (wasmCore: arrays copied into and out of
// its heap around each call) or the Node-API binding (nativeCore: arrays passed in place, build.sh native), the same
// C API either way (native/src/cad_oracle_api.cpp, every co_<name> called by <name>), and how init picks one. As
// cad-geom's src/core.ts, but for the API's prefix, its strings and cad-geom's scratch.

/** A typed array a C function reads or writes, of its pointer's element type. */
export type Typed = Float64Array | Float32Array | Int32Array | Uint32Array | Uint8Array;

/**
 * An argument to a C function: a number; an array it reads (`in`; undefined: a null pointer); an array it writes
 * (`out`, filled in after the call); or the bytes it takes and frees (`owned`: a model's buffer, copied for it).
 */
export type CoreArg = number | { in: Typed | undefined } | { out: Typed } | { owned: Uint8Array };

/** A build of cad-oracle: its C API by name, without the `co_`. */
export interface OracleCore {
  /** Which build it is. */
  readonly ranAs: 'native' | 'wasm';
  /** Whether the build has co_<name>. */
  has(name: string): boolean;
  /** co_<name>(args), its result a number. */
  call(name: string, ...args: CoreArg[]): number;
  /** co_<name>(args), its result a string (a `const char*`). */
  text(name: string, ...args: number[]): string;
}

/** What the WebAssembly module's glue gives: its memory, allocator and C API. */
export interface OracleExports {
  /** The module's memory as bytes (Emscripten's view, replaced when memory grows). */
  HEAPU8: Uint8Array;
  /** Emscripten's malloc. */
  _malloc(n: number): number;
  /** Emscripten's free. */
  _free(p: number): void;
  /** A C string in the module's memory, as a string. */
  UTF8ToString(p: number): string;
  /** The C API's functions. */
  [name: `_co_${string}`]: ((...args: number[]) => number) | undefined;
}

/** The binding's exports: every co_ function by its name. */
export type NativeExports = Record<string, unknown> & { co_api_version(): number };

const bytesOf = (a: Typed) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

/** The core over the WebAssembly module: arrays copied into one block of its heap, outputs copied out after. */
export function wasmCore(x: OracleExports): OracleCore {
  const fn = (name: string) => {
    const f = x[`_co_${name}`];
    if (typeof f !== 'function') throw new TypeError(`cad-oracle: the module has no co_${name}`);
    return f;
  };
  return {
    ranAs: 'wasm',
    has: (name) => typeof x[`_co_${name}`] === 'function',
    call(name, ...args) {
      const f = fn(name);
      let total = 0;
      for (const a of args) if (typeof a === 'object' && !('owned' in a)) total += ((('in' in a ? a.in?.byteLength
        : a.out.byteLength) ?? 0) + 7) & ~7;
      const base = total ? x._malloc(total) : 0;
      try {
        let at = base;
        const ptrs: number[] = [];
        for (const a of args) {
          if (typeof a === 'number') { ptrs.push(a); continue; }
          if ('owned' in a) {
            // (Taken by the callee, which frees it: not freed here.)
            const p = x._malloc(Math.max(1, a.owned.length));
            x.HEAPU8.set(a.owned, p);
            ptrs.push(p);
            continue;
          }
          const arr = 'in' in a ? a.in : a.out;
          if (arr === undefined) { ptrs.push(0); continue; }
          ptrs.push(at);
          if ('in' in a) x.HEAPU8.set(bytesOf(arr), at);
          at += (arr.byteLength + 7) & ~7;
        }
        const s = f(...ptrs);
        // (The heap's view read after the call: memory may have grown in it.)
        args.forEach((a, i) => {
          if (typeof a === 'object' && 'out' in a) {
            bytesOf(a.out).set(x.HEAPU8.subarray(ptrs[i]!, ptrs[i]! + a.out.byteLength));
          }
        });
        return s;
      } finally {
        if (base) x._free(base);
      }
    },
    text: (name, ...args) => x.UTF8ToString(fn(name)(...args) >>> 0),
  };
}

/** The core over the native binding: arrays passed as they are, read and written in place. */
export function nativeCore(b: NativeExports): OracleCore {
  const fn = (name: string) => {
    const f = b[`co_${name}`];
    if (typeof f !== 'function') throw new TypeError(`cad-oracle: the binding has no co_${name}`);
    return f as (...v: unknown[]) => unknown;
  };
  return {
    ranAs: 'native',
    has: (name) => typeof b[`co_${name}`] === 'function',
    call(name, ...args) {
      const f = fn(name);
      const vals = args.map((a) => (typeof a === 'number' ? a : 'owned' in a ? a.owned : 'in' in a ? a.in ?? null
        : a.out));
      return f.apply(undefined, vals) as number;
    },
    text: (name, ...args) => fn(name).apply(undefined, args) as string,
  };
}

/** Why the native binding wasn't used where it was tried: no file, not Node, it failed to load, another API. */
export interface NativeUnavailable {
  /** What went wrong. */
  kind: 'missing' | 'notNode' | 'loadFailed' | 'apiVersion';
  /** The binding's file name. */
  file: string;
  /** The loader's error where it failed to load, else empty. */
  reason: string;
}

type NodeProcess = { platform: string; arch: string; getBuiltinModule?: (id: string) => unknown;
  dlopen?: (m: { exports: unknown }, file: string) => void };
const nodeProcess = () => (globalThis as { process?: NodeProcess }).process;

/** The native binding's file for this platform and architecture, in dist (build.sh native). */
export function nativeFile(): string {
  const p = nodeProcess();
  return decodeURIComponent(new URL(`../dist/cad_oracle-${p?.platform}-${p?.arch}.node`, import.meta.url).pathname);
}

/**
 * The binding at `file` loaded and checked against `apiVersion`, or why it couldn't be. dlopen, not require: whatever
 * the file's name, only a native addon, never JSON or JavaScript.
 */
export function loadNative(file: string, apiVersion: number):
  { binding: NativeExports } | { unavailable: NativeUnavailable } {
  const name = file.slice(file.lastIndexOf('/') + 1);
  const no = (kind: NativeUnavailable['kind'], reason = '') => ({ unavailable: { kind, file: name, reason } });
  const node = nodeProcess();
  const fs = node?.getBuiltinModule?.('node:fs') as { existsSync(p: string): boolean } | undefined;
  if (!fs || !node?.dlopen) return no('notNode');
  if (!fs.existsSync(file)) return no('missing');
  const m: { exports: unknown } = { exports: {} };
  try {
    node.dlopen(m, file);
  } catch (e) {
    return no('loadFailed', e instanceof Error ? e.message : String(e));
  }
  const b = m.exports as Partial<NativeExports>;
  if (typeof b.co_api_version !== 'function' || typeof b.co_judge_mesh !== 'function') {
    return no('loadFailed', 'not cad-oracle\'s binding');
  }
  if (b.co_api_version() !== apiVersion) return no('apiVersion');
  return { binding: b as NativeExports };
}
