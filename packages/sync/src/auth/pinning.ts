import { createHash, type KeyObject, timingSafeEqual, X509Certificate } from 'node:crypto';

/** Prefix naming the hash algorithm in every public-key fingerprint. */
export const FINGERPRINT_PREFIX = 'sha256:';

export type PinVerificationResult =
  | { fingerprint: string; kind: 'matched' }
  | { actualFingerprint: string | null; kind: 'mismatch'; reason: string };

/** Computes the pinned `sha256:<hex>` fingerprint of DER-encoded SubjectPublicKeyInfo bytes. */
export function fingerprintSpkiDer(spkiDer: Uint8Array): string {
  return `${FINGERPRINT_PREFIX}${createHash('sha256').update(spkiDer).digest('hex')}`;
}

/** Computes the pinned `sha256:<hex>` fingerprint of a `KeyObject` public key. */
export function fingerprintPublicKey(publicKey: KeyObject): string {
  const spkiDer = publicKey.export({ format: 'der', type: 'spki' });
  return fingerprintSpkiDer(spkiDer);
}

function toX509(cert: X509Certificate | string | Uint8Array): X509Certificate {
  return cert instanceof X509Certificate ? cert : new X509Certificate(cert);
}

/**
 * Extracts the pinned SPKI public-key fingerprint from an X.509 certificate without consulting
 * certificate expiry dates.
 */
export function fingerprintCertificate(cert: X509Certificate | string | Uint8Array): string {
  return fingerprintPublicKey(toX509(cert).publicKey);
}

/** Compares two public-key fingerprints in constant time. */
export function fingerprintsEqual(first: string, second: string): boolean {
  const left = Buffer.from(first, 'utf8');
  const right = Buffer.from(second, 'utf8');
  if (left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(left, right);
}

/**
 * Verifies that a peer's TLS certificate carries the expected pinned public key.
 *
 * Intentionally ignores the certificate's `validFrom` and `validTo` dates so paired devices are
 * never locked out when a self-signed certificate expires. OpenSSL still proves private-key
 * possession during the TLS handshake before this check runs.
 */
export function verifyPinnedCertificate(
  cert: X509Certificate | string | Uint8Array | undefined,
  expectedFingerprint: string,
): PinVerificationResult {
  if (!cert) {
    return {
      actualFingerprint: null,
      kind: 'mismatch',
      reason: 'Peer presented no TLS certificate.',
    };
  }
  const actualFingerprint = fingerprintCertificate(cert);
  if (!fingerprintsEqual(actualFingerprint, expectedFingerprint)) {
    return {
      actualFingerprint,
      kind: 'mismatch',
      reason: 'Peer public key does not match the pinned fingerprint.',
    };
  }
  return { fingerprint: actualFingerprint, kind: 'matched' };
}

/** Reports whether an X.509 certificate's `validTo` timestamp is before `nowMs`. */
export function isCertificateExpired(
  cert: X509Certificate | string | Uint8Array,
  nowMs: number = Date.now(),
): boolean {
  const x509 = toX509(cert);
  return x509.validToDate.getTime() < nowMs;
}
