// serve's self-signed certificate, read back by node:crypto's X509Certificate (not by node-forge, which made it).

import assert from 'node:assert/strict';
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { test } from 'node:test';
import { CERTIFICATE_DAYS, selfSignedCertificate } from '../src/serve/certificate.ts';

test('serve certificate: localhost and the names given, addresses as IP entries, 30 days, its own key', () => {
  const now = new Date(Date.UTC(2026, 11, 27, 12, 0, 0));
  const { cert, key } = selfSignedCertificate(['Box.Local', '192.168.1.20', '[fd00::5]', 'fe80::1%en0', 'a b'], now);
  const x = new X509Certificate(cert);
  const alt = (x.subjectAltName ?? '').split(', ').sort();
  assert.deepEqual(alt, ['DNS:box.local', 'DNS:localhost', 'IP Address:192.168.1.20', 'IP Address:FD00:0:0:0:0:0:0:5']
    .sort());
  assert.equal(CERTIFICATE_DAYS, 30);
  assert.equal(new Date(x.validFrom).getTime(), now.getTime() - 3_600_000);
  assert.equal(new Date(x.validTo).getTime(), now.getTime() + 30 * 86_400_000);
  assert.equal(x.ca, false);
  assert.ok(x.checkPrivateKey(createPrivateKey(key)));
  assert.ok(x.verify(x.publicKey));
  assert.ok(x.checkIP('192.168.1.20'));
  assert.equal(x.checkHost('localhost'), 'localhost');
  assert.equal(x.checkHost('other.local'), undefined);
});

test('serve certificate: no names given still covers localhost; two makings differ in key and serial', () => {
  const a = selfSignedCertificate([]), b = selfSignedCertificate([]);
  const xa = new X509Certificate(a.cert), xb = new X509Certificate(b.cert);
  assert.equal(xa.subjectAltName, 'DNS:localhost');
  assert.notEqual(xa.serialNumber, xb.serialNumber);
  assert.notEqual(a.key, b.key);
});

test('serve certificate: the serial is positive (DER: its first byte below 0x80) every time', () => {
  // (X509Certificate shows a negative serial with a leading '-'.)
  for (let i = 0; i < 24; i++) {
    assert.match(new X509Certificate(selfSignedCertificate([]).cert).serialNumber, /^[0-9A-F]+$/);
  }
});
