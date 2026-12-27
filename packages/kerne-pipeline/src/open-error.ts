// Why opening a model failed, as data: an open's failure carries its kind (OpenError's code), whatever its message
// says, for the viewer's outcomes (kerne-gui's outcomes.ts) and a server's refusals alike.

/** Why an open failed. */
export type OpenErrorCode =
  /** The server couldn't be reached (or refused the page by CORS). */
  | 'unreachable'
  /** The server said 404. */
  | 'notFound'
  /** The server answered with another error status (`status`). */
  | 'refused'
  /** A file read again: moved, deleted, changed on disk, or offline. */
  | 'unreadable'
  /** A file read again with nowhere to read it from. */
  | 'nowhere'
  /** A .gltf whose .bin or image wasn't given with it. */
  | 'missingResource'
  /** A file of no format the viewer opens. */
  | 'unknownFormat'
  /** Files given, none of them a model. */
  | 'noModel'
  /** Load Demo or URL...'s text neither a URL nor a path within the content root. */
  | 'notAUrl'
  /** A sub-tree asked for (Open File Subtree..., subtree=) that the file's tree has no node at. */
  | 'noSubtree'
  /** Anything else (the model worker's import failing, ...): its message says what. */
  | 'failed';

/** An open's failure of a known kind. */
export class OpenError extends Error {
  /** Its kind. */
  readonly code: OpenErrorCode;
  /** The HTTP status, where the server answered with one. */
  readonly status?: number;
  constructor(code: OpenErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'OpenError';
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

/** An error's open-failure kind: an OpenError's own, anything else's `failed`. */
export const openErrorCode = (e: unknown): OpenErrorCode => (e instanceof OpenError ? e.code : 'failed');
