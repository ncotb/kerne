// serve's self-signed certificate, for --host without --cert and --key: made at startup with node-forge (pure
// JavaScript, so on every platform), the key by node:crypto, kept in memory only. Browsers warn of it once.

import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import forge from 'node-forge';

/** How long the certificate is valid, in days from its making. */
export const CERTIFICATE_DAYS = 30;

/** How long before its making the certificate is valid from: a device whose clock is a little behind accepts it. */
export const CERTIFICATE_EARLY_MS = 3_600_000;

/**
 * A self-signed certificate and its key (PEM) for localhost and these names (host names, or IPv4 and IPv6
 * addresses, IPv6 with or without brackets; an address with a zone, such as `fe80::1%en0`, is left out), valid
 * {@link CERTIFICATE_DAYS} days from `now` (and an hour before it, {@link CERTIFICATE_EARLY_MS}).
 */
export function selfSignedCertificate(names: Iterable<string>, now = new Date()): { cert: string; key: string } {
  const dns = new Set<string>(['localhost']), ips = new Set<string>();
  for (const raw of names) {
    const n = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
    if (!n || /[%,\s]/.test(n)) continue;
    (isIP(n) ? ips : dns).add(n.toLowerCase());
  }
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(pair.publicKey.export({ type: 'spki', format: 'pem' }) as string);
  // A positive serial: the first byte's top bit clear.
  const serial = randomBytes(16);
  serial[0] = serial[0]! & 0x7f;
  cert.serialNumber = serial.toString('hex');
  cert.validity.notBefore = new Date(now.getTime() - CERTIFICATE_EARLY_MS);
  cert.validity.notAfter = new Date(now.getTime() + CERTIFICATE_DAYS * 86_400_000);
  const subject = [{ name: 'commonName', value: 'kerne-cli serve' }];
  cert.setSubject(subject);
  cert.setIssuer(subject);
  const alt: { type: number; value?: string; ip?: string }[] = [];
  for (const d of dns) alt.push({ type: 2, value: d });
  for (const ip of ips) alt.push({ type: 7, ip });
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames: alt },
  ]);
  cert.sign(forge.pki.privateKeyFromPem(key), forge.md.sha256.create());
  return { cert: forge.pki.certificateToPem(cert), key };
}
