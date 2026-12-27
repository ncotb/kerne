// serve's self-signed certificate, for --host without --cert and --key: made by the openssl command at startup, for
// the names and addresses the server answers to, valid 30 days, kept in memory only. Browsers warn of it once.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';

/**
 * A self-signed certificate and its key (PEM) for these names (host names, or IPv4 and IPv6 addresses, IPv6 with
 * or without brackets); undefined where the openssl command isn't there or fails.
 */
export function selfSignedCertificate(names: Iterable<string>): { cert: string; key: string } | undefined {
  const alt: string[] = [];
  for (const raw of names) {
    const n = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
    if (!n || /[,\s]/.test(n)) continue;
    alt.push(isIP(n) ? `IP:${n}` : `DNS:${n}`);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerne-cert-'));
  try {
    const key = path.join(dir, 'key.pem'), cert = path.join(dir, 'cert.pem');
    const r = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
      '-nodes', '-keyout', key, '-out', cert, '-days', '30', '-subj', '/CN=kerne-cli serve',
      ...(alt.length ? ['-addext', `subjectAltName=${alt.join(',')}`] : [])],
    { stdio: ['ignore', 'ignore', 'ignore'], timeout: 30_000 });
    if (r.status !== 0) return undefined;
    return { cert: fs.readFileSync(cert, 'utf8'), key: fs.readFileSync(key, 'utf8') };
  } catch {
    return undefined;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
