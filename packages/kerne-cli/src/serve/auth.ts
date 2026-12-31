// serve's authentication: none, one password (every client the same user), or users with passwords. A login sets a
// session cookie (256 random bits, kept in memory only), which every route but the login's checks. Passwords are
// compared in constant time; failed logins are limited per address.

import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';

/** Who may log in: nobody needs to, one password, or users by name. */
export type AuthMode =
  | { kind: 'none' }
  | { kind: 'password'; password: string }
  | { kind: 'users'; users: Map<string, string> };

/** The user every client is where the server has one identity (no authentication, or one password). */
export const ONE_USER = 'local';

/** The cookie's name. */
export const COOKIE = 'kerne-session';

/** Failed logins an address may make in a window before it's refused (`serve.rateLimited`). */
export const LOGIN_FAILURES = 5;
/** The window, in milliseconds. */
export const LOGIN_WINDOW_MS = 60_000;

// (Each side hashed first, so the comparison's time doesn't depend on where they differ or on their lengths.)
const digestOf = (s: string) => createHash('sha256').update(s, 'utf8').digest();
const same = (a: string, b: string) => timingSafeEqual(digestOf(a), digestOf(b));

/** What a login attempt gave. */
export type LoginResult =
  | { ok: true; user: string; cookie: string }
  | { ok: false; code: 'serve.badLogin' | 'serve.rateLimited' };

const PRUNE_EACH = 4;

/** The server's logins and the cookies they gave. */
export class Auth {
  /** How the server authenticates. */
  readonly mode: AuthMode;
  private readonly cookies = new Map<string, string>();
  // (Failed logins' times by address, the address of the latest failure last: pruned from the front.)
  private readonly failures = new Map<string, number[]>();
  private readonly now: () => number;

  /** `now`, the clock (milliseconds), for the rate limit's window. */
  constructor(mode: AuthMode, now: () => number = Date.now) {
    this.mode = mode;
    this.now = now;
  }

  /** Whether clients log in at all. */
  get required(): boolean {
    return this.mode.kind !== 'none';
  }

  /** Whether users log in by name (else, where logins are required, by one password). */
  get named(): boolean {
    return this.mode.kind === 'users';
  }

  /** A login from `address`: a cookie for the user, or why not. */
  login(address: string, user: string | undefined, password: string): LoginResult {
    const t = this.now();
    this.prune(t);
    const recent = (this.failures.get(address) ?? []).filter((x) => t - x < LOGIN_WINDOW_MS);
    if (recent.length >= LOGIN_FAILURES) {
      this.failures.set(address, recent);
      return { ok: false, code: 'serve.rateLimited' };
    }
    let who: string | undefined;
    if (this.mode.kind === 'none') who = ONE_USER;
    else if (this.mode.kind === 'password') who = same(password, this.mode.password) ? ONE_USER : undefined;
    else {
      // (An unknown user compared against a password of its own all the same: the time doesn't tell users apart.)
      const want = user !== undefined ? this.mode.users.get(user) : undefined;
      const ok = same(password, want ?? '\u0000no user');
      who = ok && want !== undefined ? user : undefined;
    }
    if (who === undefined) {
      recent.push(t);
      this.failures.delete(address);
      this.failures.set(address, recent);
      return { ok: false, code: 'serve.badLogin' };
    }
    this.failures.delete(address);
    const cookie = randomBytes(32).toString('hex');
    this.cookies.set(cookie, who);
    return { ok: true, user: who, cookie };
  }

  /** How many addresses have failed logins kept (for tests). */
  get failing(): number {
    return this.failures.size;
  }

  /**
   * Addresses whose last failure is past the window, dropped from the front: at most PRUNE_EACH a login, and each
   * failed login adds at most one, so the map holds little more than the window's failures.
   */
  private prune(t: number): void {
    let n = 0;
    for (const [address, times] of this.failures) {
      if (n++ >= PRUNE_EACH || t - times[times.length - 1]! < LOGIN_WINDOW_MS) break;
      this.failures.delete(address);
    }
  }

  /** The user a request's Cookie header logs in as; undefined where it has no cookie this server gave. */
  userOf(cookieHeader: string | undefined): string | undefined {
    if (!this.required) return ONE_USER;
    const value = cookieValue(cookieHeader, COOKIE);
    return value === undefined ? undefined : this.cookies.get(value);
  }

  /** A cookie no longer valid (a logout). */
  forget(cookieHeader: string | undefined): void {
    const value = cookieValue(cookieHeader, COOKIE);
    if (value !== undefined) this.cookies.delete(value);
  }
}

/** A cookie's value in a Cookie header; undefined where it isn't there. */
export function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

/** The Set-Cookie header for a login's cookie: HttpOnly, SameSite=Strict, Secure over https. */
export const setCookie = (cookie: string, secure: boolean): string =>
  `${COOKIE}=${cookie}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;

/**
 * Users from a users file's text: one `name:password` a line (the first colon separates them; blank lines and lines
 * starting with # skipped). Refused (`at`, the line's number from 1) where a line has no colon, an empty name, or a
 * name given twice.
 */
export function parseUsers(text: string): Map<string, string> | { at: number } {
  const users = new Map<string, string>();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim() || line.startsWith('#')) continue;
    const one = parseUser(line);
    if (!one || users.has(one[0])) return { at: i + 1 };
    users.set(one[0], one[1]);
  }
  return users;
}

/** `name:password` split at its first colon; undefined where there's none, or the name or the password is empty. */
export function parseUser(s: string): [string, string] | undefined {
  const c = s.indexOf(':');
  return c > 0 && c < s.length - 1 ? [s.slice(0, c), s.slice(c + 1)] : undefined;
}
