import {
  type AuthorizedDeviceRecord,
  authorizePairedDevice,
  canRevokeDevice,
  fingerprintCertificate,
  fingerprintSpkiDer,
  generateDeviceIdentity,
  hasRequiredRole,
  isCertificateExpired,
  verifyPinnedCertificate,
} from '#auth';
import { X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';

describe('X.509 self-signed identity and pinned public-key verification', () => {
  it('generates a valid self-signed ECDSA P-256 certificate whose SPKI fingerprint matches its key', () => {
    const identity = generateDeviceIdentity({ commonName: 'prism-host-test' });
    const x509 = new X509Certificate(identity.certificatePem);

    expect(x509.publicKey.asymmetricKeyType).toBe('ec');
    expect(x509.subject).toContain('CN=prism-host-test');
    expect(x509.verify(x509.publicKey)).toBe(true);
    expect(fingerprintCertificate(x509)).toBe(identity.fingerprint);
    expect(fingerprintSpkiDer(identity.publicKeyDer)).toBe(identity.fingerprint);
    expect(isCertificateExpired(x509)).toBe(false);
    expect(verifyPinnedCertificate(x509, identity.fingerprint)).toEqual({
      fingerprint: identity.fingerprint,
      kind: 'matched',
    });
  });

  it('accepts an expired certificate when its pinned public key matches', () => {
    const expiredIdentity = generateDeviceIdentity({
      commonName: 'expired-device',
      notAfter: new Date('2020-01-02T00:00:00Z'),
      notBefore: new Date('2020-01-01T00:00:00Z'),
    });
    const x509 = new X509Certificate(expiredIdentity.certificatePem);

    expect(isCertificateExpired(x509)).toBe(true);
    expect(verifyPinnedCertificate(x509, expiredIdentity.fingerprint)).toEqual({
      fingerprint: expiredIdentity.fingerprint,
      kind: 'matched',
    });
  });

  it('rejects a valid non-expired certificate with a mismatched public key or missing cert', () => {
    const expected = generateDeviceIdentity({ commonName: 'real-host' });
    const impostor = generateDeviceIdentity({ commonName: 'impostor-host' });

    expect(isCertificateExpired(impostor.certificatePem)).toBe(false);
    expect(verifyPinnedCertificate(impostor.certificatePem, expected.fingerprint)).toMatchObject({
      actualFingerprint: impostor.fingerprint,
      kind: 'mismatch',
    });
    expect(verifyPinnedCertificate(undefined, expected.fingerprint)).toMatchObject({
      actualFingerprint: null,
      kind: 'mismatch',
    });
  });
});

describe('device authorization and revocation checks', () => {
  const owner = generateDeviceIdentity({ commonName: 'owner' });
  const member = generateDeviceIdentity({ commonName: 'member' });
  const revoked = generateDeviceIdentity({ commonName: 'revoked' });
  const stranger = generateDeviceIdentity({ commonName: 'stranger' });

  const devices: AuthorizedDeviceRecord[] = [
    {
      deviceId: 'dev-owner',
      publicKeyFingerprint: owner.fingerprint,
      revokedAtMs: null,
      role: 'owner',
    },
    {
      deviceId: 'dev-member',
      publicKeyFingerprint: member.fingerprint,
      revokedAtMs: null,
      role: 'member',
    },
    {
      deviceId: 'dev-revoked',
      publicKeyFingerprint: revoked.fingerprint,
      revokedAtMs: 1_700_000_000_000,
      role: 'owner',
    },
  ];

  it('enforces role hierarchy and blocks revoked or unknown devices immediately', () => {
    expect(hasRequiredRole('owner', 'member')).toBe(true);
    expect(hasRequiredRole('member', 'viewer')).toBe(true);
    expect(hasRequiredRole('viewer', 'member')).toBe(false);

    expect(authorizePairedDevice(devices, owner.fingerprint, 'owner')).toMatchObject({
      device: { deviceId: 'dev-owner' },
      kind: 'authorized',
    });
    expect(authorizePairedDevice(devices, member.fingerprint, 'owner')).toEqual({
      kind: 'denied',
      reason: 'insufficient-role',
    });
    expect(authorizePairedDevice(devices, revoked.fingerprint, 'viewer')).toEqual({
      kind: 'denied',
      reason: 'revoked',
    });
    expect(authorizePairedDevice(devices, stranger.fingerprint, 'viewer')).toEqual({
      kind: 'denied',
      reason: 'unknown',
    });
  });

  it('prevents remotely revoking the last owner while allowing host-local or multi-owner revocation', () => {
    expect(
      canRevokeDevice({ activeOwnerCount: 1, actorRole: 'member', targetRole: 'viewer' }),
    ).toMatchObject({ allowed: false });

    expect(
      canRevokeDevice({ activeOwnerCount: 1, actorRole: 'owner', targetRole: 'owner' }),
    ).toMatchObject({ allowed: false });

    expect(
      canRevokeDevice({ activeOwnerCount: 2, actorRole: 'owner', targetRole: 'owner' }),
    ).toEqual({ allowed: true });

    expect(
      canRevokeDevice({ activeOwnerCount: 1, actorRole: 'host-local', targetRole: 'owner' }),
    ).toEqual({ allowed: true });
  });
});
