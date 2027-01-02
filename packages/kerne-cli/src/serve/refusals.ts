// serve's refusals of requests and startup, and its notices at startup: a code and data (each request's JSON body,
// or what standard error says), and each code's one message builder.

/** Each refusal's data. */
export interface ServeRefusalData {
  /** Not logged in: no cookie this server gave. */
  'serve.loginNeeded': Record<string, never>;
  /** A login's name or password wrong. */
  'serve.badLogin': Record<string, never>;
  /** Too many failed logins from this address lately: `retryMs`, when another may be tried at the latest. */
  'serve.rateLimited': { retryMs: number };
  /** The request's Host isn't one the server answers to (`host`, as sent). */
  'serve.badHost': { host: string };
  /** The request's Origin isn't the server's own (`origin`, as sent; '' none). */
  'serve.badOrigin': { origin: string };
  /** Nothing at this path (`path`). */
  'serve.notFound': { path: string };
  /** The method isn't one this path takes. */
  'serve.badMethod': { method: string; path: string };
  /** A request's body past its limit (`limit`, bytes). */
  'serve.tooLarge': { limit: number };
  /** A request's body not what the route reads (`at`, the field). */
  'serve.badRequest': { at: string };
  /** An `open` naming a root this server hasn't (`root`, as named). */
  'serve.noRoot': { root: number };
  /** An `open` naming a path that isn't a file inside its root (`path`, as named). */
  'serve.badPath': { root: number; path: string };
  /** An `open` naming an upload this server hasn't (`upload`). */
  'serve.noUpload': { upload: string };
  /** A `settings` command naming one the host owns (`setting`; ServeOptions.hostSettings): refused whole. */
  'serve.hostSetting': { setting: string };
  /** An export's file asked for by another user than the one who exported it, or one no longer kept. */
  'serve.noExport': { id: string };
  /** serve's pipeline's worker thread ended under a work (`error`, why): that work failed; the next starts another. */
  'serve.workerLost': { error: string };
  /** serve's pipeline's worker thread couldn't make its pools (`error`, why): the work failed. */
  'serve.setupFailed': { error: string };
  /** An option's value the server can't use (`option` without its dashes). */
  'serve.badOption': { option: string; given: string };
  /** A file an option names unreadable (`option`, `file`; `nodeCode`, the file system's error code). */
  'serve.unreadable': { option: string; file: string; nodeCode?: string };
  /** A users file's line not `name:password` or a name twice (`at`, the line from 1; 0 for --user). */
  'serve.badUsers': { option: string; at: number };
  /** Listening refused (`nodeCode`, such as EADDRINUSE). */
  'serve.listen': { host: string; port: number; nodeCode?: string };
  /** The uploads kept would pass their total (`limit`, bytes; --upload-total). */
  'serve.uploadsFull': { limit: number };
  /** An export's file not written under --out (`file`; `nodeCode`, the file system's error code): it failed. */
  'serve.writeFailed': { file: string; nodeCode?: string };
  /** The work threw as it was started, or a command couldn't be taken: a fault of the server's, not the request's. */
  'serve.internal': Record<string, never>;
  /**
   * A notice, not a refusal: no --client, and no viewer's build where serve looks for one (`dir`, the checkout's
   * packages/kerne-gui/dist; null, kerne-cli not run from a checkout and no @ncotb/kerne-gui-build installed beside
   * it), so serve starts serving no viewer.
   */
  'serve.noClient': { dir: string | null };
}

/** A refusal's code. */
export type ServeRefusalCode = keyof ServeRefusalData;

/** A refusal: its code, data and words (made from the data, never read back). */
export type ServeRefusal = { [C in ServeRefusalCode]: { code: C; data: ServeRefusalData[C]; message: string } }[
  ServeRefusalCode];

/** Each code's words. */
export const SERVE_REFUSAL_MESSAGES: { [C in ServeRefusalCode]: (d: ServeRefusalData[C]) => string } = {
  'serve.loginNeeded': () => 'not logged in',
  'serve.badLogin': () => 'wrong name or password',
  'serve.rateLimited': (d) => `too many failed logins: try again in ${Math.ceil(d.retryMs / 1000)} s`,
  'serve.badHost': (d) => `not a host this server answers to: ${d.host || '(none)'}`,
  'serve.badOrigin': (d) => `not this server's origin: ${d.origin || '(none)'}`,
  'serve.notFound': (d) => `nothing at ${d.path}`,
  'serve.badMethod': (d) => `${d.path} doesn't take ${d.method}`,
  'serve.tooLarge': (d) => `more than ${d.limit} bytes`,
  'serve.badRequest': (d) => `not a request this takes: ${d.at}`,
  'serve.noRoot': (d) => `no root ${d.root}`,
  'serve.badPath': (d) => `not a file in root ${d.root}: ${d.path}`,
  'serve.noUpload': (d) => `no upload ${d.upload}`,
  'serve.hostSetting': (d) => `the setting ${d.setting} is the server's own`,
  'serve.noExport': (d) => `no export ${d.id} for you`,
  'serve.workerLost': (d) => `the pipeline's worker ended (${d.error || 'no reason given'}): its work failed`,
  'serve.setupFailed': (d) => `the pipeline's worker couldn't start (${d.error || 'no reason given'}): its work failed`,
  'serve.badOption': (d) => `--${d.option}: can't use ${d.given}`,
  'serve.unreadable': (d) => `--${d.option}: can't read ${d.file}${d.nodeCode ? ` (${d.nodeCode})` : ''}`,
  'serve.badUsers': (d) => `--${d.option}: ${d.at ? `line ${d.at} ` : ''}isn't name:password, or a name is twice`,
  'serve.listen': (d) => `can't listen on ${d.host}:${d.port}${d.nodeCode ? ` (${d.nodeCode})` : ''}`,
  'serve.uploadsFull': (d) => `the uploads kept would pass ${d.limit} bytes`,
  'serve.writeFailed': (d) => `can't write ${d.file}${d.nodeCode ? ` (${d.nodeCode})` : ''}`,
  'serve.internal': () => 'the server failed to take this',
  'serve.noClient': (d) => d.dir === null ? 'no viewer served: install @ncotb/kerne-gui-build beside kerne-cli '
    + '(npm install @ncotb/kerne-gui-build) and start again, or pass --client <dir>, a build of the viewer'
    : `no viewer served: ${d.dir} holds no build; run npm run build -w @ncotb/kerne-gui and start again, or pass `
    + '--client <dir>',
};

/** A refusal of a code, its words made. */
export function serveRefusal<C extends ServeRefusalCode>(code: C, data: ServeRefusalData[C]): ServeRefusal {
  return { code, data, message: (SERVE_REFUSAL_MESSAGES[code] as (d: ServeRefusalData[C]) => string)(data) } as
    ServeRefusal;
}
