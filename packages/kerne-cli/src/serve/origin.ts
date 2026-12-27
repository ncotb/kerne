// serve's Origin and Host checks, made with or without authentication: without them any page the user visits could
// drive a server on their machine (a WebSocket opened from another site, or DNS rebinding a name to 127.0.0.1).

/** The names and addresses the server answers to, with its port and scheme. */
export interface Hosts {
  /** Host names and addresses, lowercase, without the port (IPv6 in brackets: `[::1]`). */
  names: ReadonlySet<string>;
  /** The port it listens on. */
  port: number;
  /** Whether it serves https. */
  secure: boolean;
  /**
   * The addresses clients reach it by through a proxy that ends TLS (`tailscale serve`, a reverse proxy), as
   * URL origins (`https://box.tailnet.ts.net`): each accepted exactly as an Origin, its host (with its port) as a
   * Host, though neither is the server's own scheme or port. Forwarded headers (X-Forwarded-*) are never read.
   */
  origins: ReadonlySet<string>;
}

/**
 * A --origin's value as a URL origin (`https://box.tailnet.ts.net`, the scheme's default port left out);
 * undefined unless it is an http or https URL with no path, user, query or fragment.
 */
export function originOf(text: string): string | undefined {
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return undefined;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
  if (u.pathname !== '/' || u.username || u.password || u.search || u.hash) return undefined;
  return u.origin;
}

/** Whether any of these origins is https, so a login's cookie must be Secure. */
export const anySecure = (origins: Iterable<string>): boolean => {
  for (const o of origins) if (new URL(o).protocol === 'https:') return true;
  return false;
};

/** Whether a Host header names one of the proxied origins' hosts, with its port (or its scheme's default). */
function proxiedHost(header: string, hosts: Hosts): boolean {
  for (const scheme of ['http:', 'https:']) {
    let u: URL;
    try {
      u = new URL(`${scheme}//${header.trim()}`);
    } catch {
      continue;
    }
    if (u.pathname === '/' && !u.username && hosts.origins.has(u.origin)) return true;
  }
  return false;
}

/**
 * A Host header's name, lowercase, where its port is the server's (or it gives none and the scheme's default is);
 * undefined otherwise.
 */
export function hostName(header: string | undefined, hosts: Hosts): string | undefined {
  if (!header) return undefined;
  const h = header.trim().toLowerCase();
  let name: string, port: string | undefined;
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    if (end < 0) return undefined;
    name = h.slice(0, end + 1);
    const rest = h.slice(end + 1);
    if (rest && !rest.startsWith(':')) return undefined;
    port = rest ? rest.slice(1) : undefined;
  } else {
    const c = h.lastIndexOf(':');
    name = c < 0 ? h : h.slice(0, c);
    port = c < 0 ? undefined : h.slice(c + 1);
  }
  const want = port === undefined ? (hosts.secure ? 443 : 80) : Number(port);
  if (port !== undefined && !/^\d+$/.test(port)) return undefined;
  return want === hosts.port ? name : undefined;
}

/** Whether a request's Host is one the server answers to. */
export const hostAllowed = (header: string | undefined, hosts: Hosts): boolean => {
  const name = hostName(header, hosts);
  if (name !== undefined && hosts.names.has(name)) return true;
  return !!header && proxiedHost(header, hosts);
};

/**
 * Whether a request's Origin is the server's own (its scheme, and a host it answers to with its port) or one of
 * the proxied origins exactly. A request without one is refused too where this is asked (a browser always sends
 * it on a WebSocket and on a POST).
 */
export function originAllowed(origin: string | undefined, hosts: Hosts): boolean {
  if (!origin) return false;
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  if (u.pathname !== '/' || u.username || u.search) return false;
  if (hosts.origins.has(u.origin)) return true;
  if (u.protocol !== (hosts.secure ? 'https:' : 'http:')) return false;
  const name = hostName(u.host, hosts);
  return name !== undefined && hosts.names.has(name);
}
