import { authorizeRequestDevice, resetHostOwnership, revokeHostPairedDevice } from '#auth/devices';
import { loadOrCreateHostIdentity } from '#auth/identity';
import { finishHostPairing, startHostPairing } from '#auth/pairing';
import { createPairingState, openHostPairingWindow } from '#auth/pairing-window';
import { closeHostDatabase, openHostDatabase } from '#database/open';
import { listPairedDevices } from '#repositories/paired-devices';
import { buildHostCapabilities } from '#server/status-routes';
import {
  type DeviceIdentity,
  finishClientPake,
  generateDeviceIdentity,
  startClientPake,
} from '@prism/sync';
import { describe, expect, it } from 'vitest';

function runPakePairing(options: {
  clientIdentity: DeviceIdentity;
  code: string;
  db: ReturnType<typeof openHostDatabase>;
  deviceId: string;
  deviceName: string;
  hostIdentity: ReturnType<typeof loadOrCreateHostIdentity>;
  nowMs: number;
  state: ReturnType<typeof createPairingState>;
}) {
  const clientStart = startClientPake({
    clientFingerprint: options.clientIdentity.fingerprint,
    code: options.code,
    hostFingerprint: options.hostIdentity.spkiFingerprint,
  });

  const startOutcome = startHostPairing({
    db: options.db,
    hostIdentity: options.hostIdentity,
    nowMs: options.nowMs,
    peerFingerprint: options.clientIdentity.fingerprint,
    request: {
      clientPakeMessageBase64: Buffer.from(clientStart.message).toString('base64'),
      clientPublicKeyDerBase64: Buffer.from(options.clientIdentity.publicKeyDer).toString('base64'),
      deviceId: options.deviceId,
      deviceName: options.deviceName,
    },
    state: options.state,
  });
  if (startOutcome.kind !== 'ok') {
    return { kind: 'start-error' as const, outcome: startOutcome };
  }

  const verified = finishClientPake({
    hostConfirmMac: Buffer.from(startOutcome.response.hostConfirmMacBase64, 'base64'),
    hostMessage: Buffer.from(startOutcome.response.hostPakeMessageBase64, 'base64'),
    state: clientStart.state,
  });
  expect(verified.kind).toBe('verified');
  if (verified.kind !== 'verified') {
    throw new Error(verified.reason);
  }

  const finishOutcome = finishHostPairing({
    capabilities: buildHostCapabilities(options.hostIdentity, '0.20.3'),
    db: options.db,
    hostIdentity: options.hostIdentity,
    nowMs: options.nowMs,
    peerFingerprint: options.clientIdentity.fingerprint,
    request: {
      clientConfirmMacBase64: Buffer.from(verified.clientConfirmMac).toString('base64'),
      sessionId: startOutcome.response.sessionId,
    },
    state: options.state,
  });

  return { kind: 'finished' as const, outcome: finishOutcome };
}

describe('host device re-pairing after revocation or ownership reset', () => {
  it('allows the same device to re-pair after resetHostOwnership while rejecting active duplicates', () => {
    const db = openHostDatabase(':memory:');
    try {
      const hostIdentity = loadOrCreateHostIdentity(db, { name: 'Studio Host' });
      const state = createPairingState();
      const laptop = generateDeviceIdentity({ commonName: 'MacBook Pro' });

      const initialWindow = openHostPairingWindow(state, { nowMs: 1000, role: 'owner' });
      const firstPair = runPakePairing({
        clientIdentity: laptop,
        code: initialWindow.formattedCode,
        db,
        deviceId: 'laptop-1',
        deviceName: 'MacBook Pro',
        hostIdentity,
        nowMs: 1000,
        state,
      });
      expect(firstPair.kind).toBe('finished');

      // While still active, re-pairing with the same cert or deviceId is refused with 409.
      const duplicateWindow = openHostPairingWindow(state, { nowMs: 2000, role: 'owner' });
      const activeDuplicate = runPakePairing({
        clientIdentity: laptop,
        code: duplicateWindow.formattedCode,
        db,
        deviceId: 'laptop-1',
        deviceName: 'MacBook Pro',
        hostIdentity,
        nowMs: 2000,
        state,
      });
      expect(activeDuplicate).toMatchObject({
        kind: 'start-error',
        outcome: { kind: 'error', status: 409 },
      });

      // Resetting ownership revokes the owner and opens a fresh setup window.
      const reset = resetHostOwnership(db, state, { nowMs: 3000 });
      expect(reset.revokedOwnerCount).toBe(1);
      expect(authorizeRequestDevice(db, laptop.fingerprint, 'viewer')).toEqual({
        kind: 'denied',
        reason: 'revoked',
      });

      // The same laptop can re-pair with the fresh setup code and regain active owner access.
      const repaired = runPakePairing({
        clientIdentity: laptop,
        code: reset.window.formattedCode,
        db,
        deviceId: 'laptop-1',
        deviceName: 'MacBook Pro (Re-paired)',
        hostIdentity,
        nowMs: 3100,
        state,
      });
      expect(repaired.kind).toBe('finished');
      if (repaired.kind === 'finished') {
        expect(repaired.outcome.kind).toBe('ok');
      }

      expect(authorizeRequestDevice(db, laptop.fingerprint, 'owner')).toMatchObject({
        device: {
          deviceId: 'laptop-1',
          name: 'MacBook Pro (Re-paired)',
          revokedAtMs: null,
          role: 'owner',
        },
        kind: 'authorized',
      });
      expect(listPairedDevices(db)).toHaveLength(1);
    } finally {
      closeHostDatabase(db);
    }
  });

  it('allows re-pairing an individually revoked device even if its certificate rotated', () => {
    const db = openHostDatabase(':memory:');
    try {
      const hostIdentity = loadOrCreateHostIdentity(db, { name: 'Studio Host' });
      const state = createPairingState();
      const owner = generateDeviceIdentity({ commonName: 'Owner' });
      const memberOldKey = generateDeviceIdentity({ commonName: 'Tablet' });
      const memberNewKey = generateDeviceIdentity({ commonName: 'Tablet' });

      const ownerWindow = openHostPairingWindow(state, { nowMs: 1000, role: 'owner' });
      expect(
        runPakePairing({
          clientIdentity: owner,
          code: ownerWindow.formattedCode,
          db,
          deviceId: 'owner-1',
          deviceName: 'Owner',
          hostIdentity,
          nowMs: 1000,
          state,
        }).kind,
      ).toBe('finished');

      const memberWindow = openHostPairingWindow(state, { nowMs: 1500, role: 'member' });
      expect(
        runPakePairing({
          clientIdentity: memberOldKey,
          code: memberWindow.formattedCode,
          db,
          deviceId: 'tablet-1',
          deviceName: 'Tablet',
          hostIdentity,
          nowMs: 1500,
          state,
        }).kind,
      ).toBe('finished');

      expect(
        revokeHostPairedDevice(db, { actorRole: 'owner', deviceId: 'tablet-1', nowMs: 2000 }).kind,
      ).toBe('ok');

      const rePairWindow = openHostPairingWindow(state, { nowMs: 2500, role: 'viewer' });
      const rePaired = runPakePairing({
        clientIdentity: memberNewKey,
        code: rePairWindow.formattedCode,
        db,
        deviceId: 'tablet-1',
        deviceName: 'Tablet',
        hostIdentity,
        nowMs: 2500,
        state,
      });
      expect(rePaired.kind).toBe('finished');
      if (rePaired.kind === 'finished') {
        expect(rePaired.outcome.kind).toBe('ok');
      }

      // Old revoked key stays unauthorized; new key is authorized as viewer.
      expect(authorizeRequestDevice(db, memberOldKey.fingerprint, 'viewer')).toEqual({
        kind: 'denied',
        reason: 'unknown',
      });
      expect(authorizeRequestDevice(db, memberNewKey.fingerprint, 'viewer')).toMatchObject({
        device: { deviceId: 'tablet-1', revokedAtMs: null, role: 'viewer' },
        kind: 'authorized',
      });
    } finally {
      closeHostDatabase(db);
    }
  });
});
