import { createSign, generateKeyPairSync } from 'node:crypto';

function derLen(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  let n = length;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}

function derSequence(...items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(...items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derInteger(bytes: Buffer): Buffer {
  const needsPad = (bytes[0] ?? 0) >= 0x80;
  return derTag(0x02, needsPad ? Buffer.concat([Buffer.from([0x00]), bytes]) : bytes);
}

function derBitString(bytes: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), bytes]));
}

function derOctetString(bytes: Buffer): Buffer {
  return derTag(0x04, bytes);
}

function derOid(oid: readonly number[]): Buffer {
  const out: number[] = [oid[0]! * 40 + oid[1]!];
  for (let i = 2; i < oid.length; i += 1) {
    let val = oid[i]!;
    const encoded: number[] = [val & 0x7f];
    val >>= 7;
    while (val > 0) {
      encoded.unshift((val & 0x7f) | 0x80);
      val >>= 7;
    }
    out.push(...encoded);
  }
  return derTag(0x06, Buffer.from(out));
}

function derUtf8(str: string): Buffer {
  return derTag(0x0c, Buffer.from(str, 'utf8'));
}

function derUtcTime(date: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, '0');
  const text =
    pad(date.getUTCFullYear() % 100) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z';
  return derTag(0x17, Buffer.from(text, 'ascii'));
}

function toPem(label: string, der: Buffer): string {
  const b64 = der.toString('base64');
  const lines = b64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

/**
 * Generates a minimal self-signed X.509 v3 RSA-SHA256 certificate with a DNS
 * Subject Alternative Name (SAN) using only `node:crypto` (no external openssl).
 */
export function generateSelfSignedCertForHost(dnsName: string): {
  readonly keyPem: string;
  readonly certPem: string;
} {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;

  const sha256WithRsaOid = derSequence(derOid([1, 2, 840, 113549, 1, 1, 11]), Buffer.from([0x05, 0x00]));
  const name = derSequence(derSet(derSequence(derOid([2, 5, 4, 3]), derUtf8(dnsName))));

  const now = new Date();
  const notBefore = new Date(now.getTime() - 60_000);
  const notAfter = new Date(now.getTime() + 24 * 60 * 60_000);

  // SubjectAltName extension: OID 2.5.29.17 -> SEQUENCE { [2] IMPLICIT IA5String(dnsName) }
  const sanValue = derSequence(derTag(0x82, Buffer.from(dnsName, 'ascii')));
  const sanExt = derSequence(derOid([2, 5, 29, 17]), derOctetString(sanValue));
  const extensions = derTag(0xa3, derSequence(sanExt));

  const tbsCert = derSequence(
    derTag(0xa0, derInteger(Buffer.from([0x02]))), // v3
    derInteger(Buffer.from([0x01, 0x02, 0x03, 0x04])),
    sha256WithRsaOid,
    name,
    derSequence(derUtcTime(notBefore), derUtcTime(notAfter)),
    name,
    spkiDer,
    extensions,
  );

  const signer = createSign('SHA256');
  signer.update(tbsCert);
  signer.end();
  const signature = signer.sign(privateKey);

  const certDer = derSequence(tbsCert, sha256WithRsaOid, derBitString(signature));
  return { keyPem, certPem: toPem('CERTIFICATE', certDer) };
}
