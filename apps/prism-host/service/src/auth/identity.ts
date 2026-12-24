import type { HostDatabase } from '#database/open';
import {
  type HostIdentityRecord,
  insertHostIdentity,
  readHostIdentity,
} from '#repositories/host-identity';
import { fingerprintSpkiDer, generateDeviceIdentity } from '@prism/sync';
import { randomUUID, X509Certificate } from 'node:crypto';
import { hostname } from 'node:os';

/** Loaded host identity with its SPKI public key ready for pairing responses. */
export interface LoadedHostIdentity extends HostIdentityRecord {
  publicKeyDer: Uint8Array;
  publicKeyDerBase64: string;
}

function extractPublicKeyDer(certificatePem: string): Uint8Array {
  const certificate = new X509Certificate(certificatePem);
  return new Uint8Array(certificate.publicKey.export({ format: 'der', type: 'spki' }));
}

function hydrateIdentity(record: HostIdentityRecord): LoadedHostIdentity {
  const publicKeyDer = extractPublicKeyDer(record.certificatePem);
  const actualFingerprint = fingerprintSpkiDer(publicKeyDer);
  if (actualFingerprint !== record.spkiFingerprint) {
    throw new Error('Stored host certificate fingerprint does not match host_identity record.');
  }
  return {
    ...record,
    publicKeyDer,
    publicKeyDerBase64: Buffer.from(publicKeyDer).toString('base64'),
  };
}

/**
 * Loads the persisted host TLS identity from `host.db`, or creates and persists a fresh Ed25519
 * identity on first start (in the `'read-only'` role until an owner changes it).
 */
export function loadOrCreateHostIdentity(
  db: HostDatabase,
  options: { name?: string } = {},
): LoadedHostIdentity {
  const existing = readHostIdentity(db);
  if (existing) {
    return hydrateIdentity(existing);
  }

  const displayName = options.name?.trim() || hostname() || 'Prism Host';
  const generated = generateDeviceIdentity({ commonName: displayName });
  const record: HostIdentityRecord = {
    certificatePem: generated.certificatePem,
    hostId: randomUUID(),
    libraryId: null,
    libraryRootFileId: null,
    libraryRootPath: null,
    libraryVolumeId: null,
    name: displayName,
    privateKeyPem: generated.privateKeyPem,
    role: 'read-only',
    spkiFingerprint: generated.fingerprint,
  };
  insertHostIdentity(db, record);
  return {
    ...record,
    publicKeyDer: generated.publicKeyDer,
    publicKeyDerBase64: Buffer.from(generated.publicKeyDer).toString('base64'),
  };
}
