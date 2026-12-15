// The host's multicast DNS name (`<host>.local`: Bonjour on macOS, Avahi with nss-mdns on Linux, Windows 10 and later),
// where it resolves here to one of this host's own LAN addresses: an address for the dev server that phones and
// tablets on the LAN resolve themselves, unlike a DHCP lease's IP, which goes stale. Undefined where there's none (no
// mDNS responder, or the name another host's).

import dns from 'node:dns/promises';
import os from 'node:os';

/** `<host>.local` from a host name: macOS's already is; elsewhere its first label (a domain's dropped). */
export function mdnsName(hostname: string): string {
  return hostname.endsWith('.local') ? hostname : `${hostname.split('.')[0]}.local`;
}

/** The host's `.local` name, if it resolves within `timeoutMs` to one of its non-internal addresses. */
export async function lanName(timeoutMs = 2000): Promise<string | undefined> {
  const name = mdnsName(os.hostname());
  const own = new Set(Object.values(os.networkInterfaces()).flat().filter((i) => i && !i.internal)
    .map((i) => i!.address));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const found = await Promise.race([
    dns.lookup(name, { all: true }).then((as) => as.some((a) => own.has(a.address)), () => false),
    new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); }),
  ]);
  clearTimeout(timer);
  return found ? name : undefined;
}
