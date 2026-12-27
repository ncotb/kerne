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
  return name !== undefined && hosts.names.has(name);
};

/**
 * Whether a request's Origin is the server's own: its scheme, and a host it answers to with its port. A request
 * without one is refused too where this is asked (a browser always sends it on a WebSocket and on a POST).
 */
export function originAllowed(origin: string | undefined, hosts: Hosts): boolean {
  if (!origin) return false;
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  if (u.protocol !== (hosts.secure ? 'https:' : 'http:') || u.pathname !== '/' || u.username || u.search) {
    return false;
  }
  return hostAllowed(u.host, hosts);
}
