/* oxlint-disable no-bitwise -- ASN.1 DER length and serial-number bit masking use bit operations. */
import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto';

/** A device or host's long-lived TLS identity: ECDSA P-256 keypair, self-signed cert, and SPKI pin. */
export interface DeviceIdentity {
  /** PEM-encoded self-signed X.509 v3 certificate for TLS and mTLS. */
  certificatePem: string;
  /** SHA-256 fingerprint of the DER SubjectPublicKeyInfo (`sha256:<hex>`). */
  fingerprint: string;
  /** PEM-encoded PKCS#8 ECDSA P-256 private key. */
  privateKeyPem: string;
  /** DER-encoded SubjectPublicKeyInfo bytes. */
  publicKeyDer: Uint8Array;
}

export interface GenerateIdentityOptions {
  /** Certificate Common Name (for diagnostics only; trust comes from the pinned public key). */
  commonName?: string;
  /** Certificate expiry date; defaults to 100 years from now (pinning ignores expiry). */
  notAfter?: Date;
  /** Certificate start date; defaults to 24 hours before now to tolerate clock skew. */
  notBefore?: Date;
  sanDnsNames?: readonly string[];
  sanIpAddresses?: readonly string[];
}

export interface SelfSignedCertOptions extends GenerateIdentityOptions {
  commonName: string;
  privateKey: KeyObject;
  publicKey: KeyObject;
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const HUNDRED_YEARS_MS = 100 * 365 * ONE_DAY_MS;

// RFC 5758 ecdsa-with-SHA256 AlgorithmIdentifier: SEQUENCE { OID 1.2.840.10045.4.3.2 }, no params.
// Electron links BoringSSL, which does not support Ed25519 TLS certificates, so device and host
// TLS identities use ECDSA P-256 (supported by both Electron/BoringSSL and plain Node/OpenSSL).
const ECDSA_WITH_SHA256_ALG_ID = Buffer.from('300a06082a8648ce3d040302', 'hex');
// RFC 8410 Ed25519 AlgorithmIdentifier: SEQUENCE { OID 1.3.101.112 } with no parameters.
const ED25519_ALG_ID = Buffer.from('300506032b6570', 'hex');
// X.509 v3 version field: [0] EXPLICIT INTEGER 2.
const X509_VERSION_V3 = Buffer.from('a003020102', 'hex');

function encodeDerLength(length: number): Buffer {
  if (length < 0x80) {
    return Buffer.from([length]);
  }
  const bytes: number[] = [];
  let remaining = length;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Uint8Array): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeDerLength(content.length), content]);
}

function derSequence(items: readonly Uint8Array[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(items: readonly Uint8Array[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derPositiveInteger(rawBytes: Uint8Array): Buffer {
  let offset = 0;
  while (offset < rawBytes.length - 1 && rawBytes[offset] === 0) {
    offset += 1;
  }
  const trimmed = rawBytes.subarray(offset);
  const firstByte = trimmed[0] ?? 0;
  const payload = firstByte >= 0x80 ? Buffer.concat([Buffer.from([0]), trimmed]) : trimmed;
  return derTag(0x02, payload);
}

function derBitString(bytes: Uint8Array, unusedBits = 0): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([unusedBits]), bytes]));
}

function derOctetString(bytes: Uint8Array): Buffer {
  return derTag(0x04, bytes);
}

function derOid(encodedArcBytes: readonly number[]): Buffer {
  return derTag(0x06, Buffer.from(encodedArcBytes));
}

function derUtf8String(text: string): Buffer {
  return derTag(0x0c, Buffer.from(text, 'utf8'));
}

function padTwo(value: number): string {
  return String(value).padStart(2, '0');
}

function derTime(date: Date): Buffer {
  const year = date.getUTCFullYear();
  const rest =
    `${padTwo(date.getUTCMonth() + 1)}${padTwo(date.getUTCDate())}` +
    `${padTwo(date.getUTCHours())}${padTwo(date.getUTCMinutes())}${padTwo(date.getUTCSeconds())}Z`;
  // RFC 5280 requires UTCTime for 1950–2049 and GeneralizedTime outside that range.
  if (year >= 1950 && year <= 2049) {
    const shortYear = padTwo(year % 100);
    return derTag(0x17, Buffer.from(`${shortYear}${rest}`, 'ascii'));
  }
  return derTag(0x18, Buffer.from(`${String(year).padStart(4, '0')}${rest}`, 'ascii'));
}

function encodeName(commonName: string): Buffer {
  // OID 2.5.4.3 (id-at-commonName)
  const attr = derSequence([derOid([0x55, 0x04, 0x03]), derUtf8String(commonName)]);
  return derSequence([derSet([attr])]);
}

function encodeIpv4Bytes(address: string): Buffer | null {
  const parts = address.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/u.test(part)) {
      return null;
    }
    const num = Number(part);
    if (num < 0 || num > 255) {
      return null;
    }
    octets.push(num);
  }
  return Buffer.from(octets);
}

function encodeExtension(oid: readonly number[], value: Uint8Array, critical = false): Buffer {
  const fields: Uint8Array[] = [derOid(oid)];
  if (critical) {
    fields.push(Buffer.from([0x01, 0x01, 0xff]));
  }
  fields.push(derOctetString(value));
  return derSequence(fields);
}

function buildExtensions(dnsNames: readonly string[], ipAddresses: readonly string[]): Buffer {
  // basicConstraints (2.5.29.19): CA:FALSE
  const basicConstraints = encodeExtension([0x55, 0x1d, 0x13], derSequence([]), true);
  // keyUsage (2.5.29.15): digitalSignature (bit 0)
  const keyUsage = encodeExtension([0x55, 0x1d, 0x0f], derBitString(Buffer.from([0x80]), 7), true);
  // extendedKeyUsage (2.5.29.37): serverAuth + clientAuth
  const eku = encodeExtension(
    [0x55, 0x1d, 0x25],
    derSequence([
      derOid([0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x01]),
      derOid([0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x02]),
    ]),
  );

  const sanEntries: Buffer[] = [];
  for (const dnsName of dnsNames) {
    sanEntries.push(derTag(0x82, Buffer.from(dnsName, 'ascii')));
  }
  for (const ipAddress of ipAddresses) {
    const ipv4 = encodeIpv4Bytes(ipAddress);
    if (ipv4) {
      sanEntries.push(derTag(0x87, ipv4));
    } else if (ipAddress === '::1') {
      const loopback = Buffer.alloc(16);
      loopback[15] = 1;
      sanEntries.push(derTag(0x87, loopback));
    }
  }

  const extensions = [basicConstraints, keyUsage, eku];
  if (sanEntries.length > 0) {
    extensions.push(encodeExtension([0x55, 0x1d, 0x11], derSequence(sanEntries)));
  }
  return derTag(0xa3, derSequence(extensions));
}

function derToPem(der: Uint8Array, label: string): string {
  const base64 = Buffer.from(der).toString('base64');
  const lines: string[] = [];
  for (let offset = 0; offset < base64.length; offset += 64) {
    lines.push(base64.slice(offset, offset + 64));
  }
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

/** Builds a self-signed X.509 v3 certificate in PEM format for an ECDSA P-256 or Ed25519 keypair. */
export function createSelfSignedCertificatePem(options: SelfSignedCertOptions): string {
  const now = Date.now();
  const notBefore = options.notBefore ?? new Date(now - ONE_DAY_MS);
  const notAfter = options.notAfter ?? new Date(now + HUNDRED_YEARS_MS);
  const dnsNames = options.sanDnsNames ?? ['localhost'];
  const ipAddresses = options.sanIpAddresses ?? ['127.0.0.1', '::1'];

  // Set bit 6 of byte 0 to guarantee a positive 16-byte serial number with no leading zero strip.
  const serialBytes = randomBytes(16);
  serialBytes[0] = (serialBytes[0] ?? 0) & 0x7f;
  if (serialBytes[0] === 0) {
    serialBytes[0] = 1;
  }

  const isEd25519 = options.privateKey.asymmetricKeyType === 'ed25519';
  const signatureAlgId = isEd25519 ? ED25519_ALG_ID : ECDSA_WITH_SHA256_ALG_ID;

  const subject = encodeName(options.commonName);
  const spkiDer = options.publicKey.export({ format: 'der', type: 'spki' });
  const tbsCertificate = derSequence([
    X509_VERSION_V3,
    derPositiveInteger(serialBytes),
    signatureAlgId,
    subject,
    derSequence([derTime(notBefore), derTime(notAfter)]),
    subject,
    spkiDer,
    buildExtensions(dnsNames, ipAddresses),
  ]);

  const signature = isEd25519
    ? sign(null, tbsCertificate, options.privateKey)
    : sign('sha256', tbsCertificate, options.privateKey);
  const certificateDer = derSequence([tbsCertificate, signatureAlgId, derBitString(signature)]);
  return derToPem(certificateDer, 'CERTIFICATE');
}

/** Generates a fresh ECDSA P-256 identity keypair, self-signed X.509 certificate, and SPKI fingerprint. */
export function generateDeviceIdentity(options: GenerateIdentityOptions = {}): DeviceIdentity {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicKeyDer = publicKey.export({ format: 'der', type: 'spki' });
  const certificatePem = createSelfSignedCertificatePem({
    commonName: options.commonName ?? 'prism-device',
    notAfter: options.notAfter,
    notBefore: options.notBefore,
    privateKey,
    publicKey,
    sanDnsNames: options.sanDnsNames,
    sanIpAddresses: options.sanIpAddresses,
  });

  const digest = createHash('sha256').update(publicKeyDer).digest('hex');
  return {
    certificatePem,
    fingerprint: `sha256:${digest}`,
    privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    publicKeyDer: new Uint8Array(publicKeyDer),
  };
}
