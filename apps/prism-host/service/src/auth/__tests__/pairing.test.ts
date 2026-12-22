import {
  authorizeRequestDevice,
  changeHostPairedDeviceRole,
  resetHostOwnership,
  revokeHostPairedDevice,
} from '#auth/devices';
import { loadOrCreateHostIdentity } from '#auth/identity';
import { finishHostPairing, startHostPairing } from '#auth/pairing';
import {
  createPairingState,
  isPairingWindowOpen,
  openHostPairingWindow,
} from '#auth/pairing-window';
import { closeHostDatabase, openHostDatabase } from '#database/open';
import { buildHostCapabilities } from '#server/status-routes';
import { finishClientPake, generateDeviceIdentity, startClientPake } from '@prism/sync';
import { describe, expect, it } from 'vitest';

function pairDeviceDirectly(options: {
  code: string;
  db: ReturnType<typeof openHostDatabase>;
  deviceId: string;
  deviceName: string;
  hostIdentity: ReturnType<typeof loadOrCreateHostIdentity>;
  nowMs?: number;
  state: ReturnType<typeof createPairingState>;
}) {
  const clientIdentity = generateDeviceIdentity({ commonName: options.deviceName });
  const clientStart = startClientPake({
    clientFingerprint: clientIdentity.fingerprint,
    code: options.code,
    hostFingerprint: options.hostIdentity.spkiFingerprint,
  });

  const startOutcome = startHostPairing({
    db: options.db,
    hostIdentity: options.hostIdentity,
    nowMs: options.nowMs,
    peerFingerprint: clientIdentity.fingerprint,
    request: {
      clientPakeMessageBase64: Buffer.from(clientStart.message).toString('base64'),
      clientPublicKeyDerBase64: Buffer.from(clientIdentity.publicKeyDer).toString('base64'),
      deviceId: options.deviceId,
      deviceName: options.deviceName,
    },
    state: options.state,
  });
  expect(startOutcome.kind).toBe('ok');
  if (startOutcome.kind !== 'ok') {
    throw new Error(startOutcome.message);
  }

  const clientVerified = finishClientPake({
    hostConfirmMac: Buffer.from(startOutcome.response.hostConfirmMacBase64, 'base64'),
    hostMessage: Buffer.from(startOutcome.response.hostPakeMessageBase64, 'base64'),
    state: clientStart.state,
  });
  expect(clientVerified.kind).toBe('verified');
  if (clientVerified.kind !== 'verified') {
    throw new Error(clientVerified.reason);
  }

  const finishOutcome = finishHostPairing({
    capabilities: buildHostCapabilities(options.hostIdentity, '0.20.3'),
    db: options.db,
    hostIdentity: options.hostIdentity,
    nowMs: options.nowMs,
    peerFingerprint: clientIdentity.fingerprint,
    request: {
      clientConfirmMacBase64: Buffer.from(clientVerified.clientConfirmMac).toString('base64'),
      sessionId: startOutcome.response.sessionId,
    },
    state: options.state,
  });

  return { clientIdentity, finishOutcome };
}

describe('host auth, pairing window, and device governance', () => {
  it('persists host identity across loads and consumes single-use pairing windows', () => {
    const db = openHostDatabase(':memory:');
    try {
      const first = loadOrCreateHostIdentity(db, { name: 'Studio Host' });
      const second = loadOrCreateHostIdentity(db, { name: 'Ignored Rename' });
      expect(second.hostId).toBe(first.hostId);
      expect(second.spkiFingerprint).toBe(first.spkiFingerprint);
      expect(second.name).toBe('Studio Host');

      const state = createPairingState();
      const window = openHostPairingWindow(state, { nowMs: 10_000, role: 'owner' });
      expect(isPairingWindowOpen(state, 10_000)).toBe(true);

      const { clientIdentity, finishOutcome } = pairDeviceDirectly({
        code: window.formattedCode,
        db,
        deviceId: 'owner-1',
        deviceName: 'Owner MacBook',
        hostIdentity: first,
        nowMs: 10_500,
        state,
      });
      expect(finishOutcome.kind).toBe('ok');
      expect(isPairingWindowOpen(state, 10_500)).toBe(false);

      // A second device attempting to reuse the consumed setup code is rejected immediately.
      const secondDevice = generateDeviceIdentity({ commonName: 'Second Mac' });
      const retryStart = startHostPairing({
        db,
        hostIdentity: first,
        nowMs: 10_600,
        peerFingerprint: secondDevice.fingerprint,
        request: {
          clientPakeMessageBase64: Buffer.alloc(32, 7).toString('base64'),
          clientPublicKeyDerBase64: Buffer.from(secondDevice.publicKeyDer).toString('base64'),
          deviceId: 'owner-2',
          deviceName: 'Second Mac',
        },
        state,
      });
      expect(retryStart).toEqual({
        kind: 'error',
        message: 'This pairing code has already been used.',
        status: 403,
      });

      const auth = authorizeRequestDevice(db, clientIdentity.fingerprint, 'owner');
      expect(auth.kind).toBe('authorized');
    } finally {
      closeHostDatabase(db);
    }
  });

  it('rejects mismatched TLS cert / public key payloads and locks out after max attempts', () => {
    const db = openHostDatabase(':memory:');
    try {
      const hostIdentity = loadOrCreateHostIdentity(db, { name: 'Lockout Host' });
      const state = createPairingState();
      const window = openHostPairingWindow(state, {
        maxAttempts: 3,
        nowMs: 1000,
        role: 'owner',
      });

      const realClient = generateDeviceIdentity({ commonName: 'Real' });
      const otherClient = generateDeviceIdentity({ commonName: 'Other' });

      // Submitting another key's SPKI DER under `realClient`'s TLS certificate is rejected.
      const mismatch = startHostPairing({
        db,
        hostIdentity,
        nowMs: 1000,
        peerFingerprint: realClient.fingerprint,
        request: {
          clientPakeMessageBase64: Buffer.alloc(32, 3).toString('base64'),
          clientPublicKeyDerBase64: Buffer.from(otherClient.publicKeyDer).toString('base64'),
          deviceId: 'spoof',
          deviceName: 'Spoof',
        },
        state,
      });
      expect(mismatch.kind).toBe('error');
      if (mismatch.kind === 'error') {
        expect(mismatch.status).toBe(400);
      }

      // Three wrong-code starts consume the window's attempt budget; a fourth attempt locks it.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const wrongStart = startClientPake({
          clientFingerprint: realClient.fingerprint,
          code: 'ZZZZ-ZZZZ',
          hostFingerprint: hostIdentity.spkiFingerprint,
        });
        const response = startHostPairing({
          db,
          hostIdentity,
          nowMs: 1100 + attempt,
          peerFingerprint: realClient.fingerprint,
          request: {
            clientPakeMessageBase64: Buffer.from(wrongStart.message).toString('base64'),
            clientPublicKeyDerBase64: Buffer.from(realClient.publicKeyDer).toString('base64'),
            deviceId: `attempt-${attempt}`,
            deviceName: 'Guesser',
          },
          state,
        });
        expect(response.kind).toBe('ok');
        if (response.kind === 'ok') {
          const clientCheck = finishClientPake({
            hostConfirmMac: Buffer.from(response.response.hostConfirmMacBase64, 'base64'),
            hostMessage: Buffer.from(response.response.hostPakeMessageBase64, 'base64'),
            state: wrongStart.state,
          });
          expect(clientCheck.kind).toBe('failed');
        }
      }

      // Even with the right code, the 4th attempt is blocked with 429 and the window is locked.
      const legitStart = startClientPake({
        clientFingerprint: realClient.fingerprint,
        code: window.formattedCode,
        hostFingerprint: hostIdentity.spkiFingerprint,
      });
      const lockedOut = startHostPairing({
        db,
        hostIdentity,
        nowMs: 1200,
        peerFingerprint: realClient.fingerprint,
        request: {
          clientPakeMessageBase64: Buffer.from(legitStart.message).toString('base64'),
          clientPublicKeyDerBase64: Buffer.from(realClient.publicKeyDer).toString('base64'),
          deviceId: 'late-legit',
          deviceName: 'Legit',
        },
        state,
      });
      expect(lockedOut.kind).toBe('error');
      if (lockedOut.kind === 'error') {
        expect(lockedOut.status).toBe(429);
      }
      expect(isPairingWindowOpen(state, 1200)).toBe(false);
    } finally {
      closeHostDatabase(db);
    }
  });

  it('protects the last active owner from network demotion/revocation while allowing local reset', () => {
    const db = openHostDatabase(':memory:');
    try {
      const hostIdentity = loadOrCreateHostIdentity(db, { name: 'Gov Host' });
      const state = createPairingState();
      const firstWindow = openHostPairingWindow(state, { nowMs: 1000, role: 'owner' });
      const owner1 = pairDeviceDirectly({
        code: firstWindow.formattedCode,
        db,
        deviceId: 'owner-1',
        deviceName: 'Owner 1',
        hostIdentity,
        nowMs: 1000,
        state,
      });

      // Sole owner cannot revoke or demote itself over the network.
      expect(
        revokeHostPairedDevice(db, { actorRole: 'owner', deviceId: 'owner-1', nowMs: 2000 }),
      ).toMatchObject({ kind: 'error', status: 409 });
      expect(
        changeHostPairedDeviceRole(db, {
          actorRole: 'owner',
          deviceId: 'owner-1',
          role: 'member',
        }),
      ).toMatchObject({ kind: 'error', status: 409 });

      // Adding a second owner allows revoking the first over the network.
      const secondWindow = openHostPairingWindow(state, { nowMs: 2500, role: 'owner' });
      pairDeviceDirectly({
        code: secondWindow.formattedCode,
        db,
        deviceId: 'owner-2',
        deviceName: 'Owner 2',
        hostIdentity,
        nowMs: 2600,
        state,
      });
      const revoked = revokeHostPairedDevice(db, {
        actorRole: 'owner',
        deviceId: 'owner-1',
        nowMs: 3000,
      });
      expect(revoked.kind).toBe('ok');
      expect(authorizeRequestDevice(db, owner1.clientIdentity.fingerprint, 'viewer')).toEqual({
        kind: 'denied',
        reason: 'revoked',
      });

      // Local ownership reset revokes remaining owners and opens a fresh setup window.
      const reset = resetHostOwnership(db, state, { nowMs: 4000 });
      expect(reset.revokedOwnerCount).toBe(1);
      expect(reset.window.role).toBe('owner');
      expect(isPairingWindowOpen(state, 4000)).toBe(true);
    } finally {
      closeHostDatabase(db);
    }
  });
});
