import { runPakePairing } from '#auth/__tests__/run-pake-pairing';
import { authorizeRequestDevice } from '#auth/devices';
import { loadOrCreateHostIdentity } from '#auth/identity';
import { createPairingState, openHostPairingWindow } from '#auth/pairing-window';
import { closeHostDatabase, openHostDatabase } from '#database/open';
import { listPairedDevices } from '#repositories/paired-devices';
import { generateDeviceIdentity } from '@prism/sync';
import { describe, expect, it } from 'vitest';

describe('pairing a device that is still paired', () => {
  it('lets an active device pair again with its own key, keeping the role its key has', () => {
    const db = openHostDatabase(':memory:');
    try {
      const hostIdentity = loadOrCreateHostIdentity(db, { name: 'Studio Host' });
      const state = createPairingState();
      const laptop = generateDeviceIdentity({ commonName: 'MacBook Pro' });
      const ownerWindow = openHostPairingWindow(state, { nowMs: 1000, role: 'owner' });
      runPakePairing({
        clientIdentity: laptop,
        code: ownerWindow.formattedCode,
        db,
        deviceId: 'laptop-1',
        deviceName: 'MacBook Pro',
        hostIdentity,
        nowMs: 1000,
        state,
      });

      // The laptop forgot the host on its side and pairs again with a viewer code.
      const viewerWindow = openHostPairingWindow(state, { nowMs: 2000, role: 'viewer' });
      const pairedAgain = runPakePairing({
        clientIdentity: laptop,
        code: viewerWindow.formattedCode,
        db,
        deviceId: 'laptop-1',
        deviceName: 'MacBook Pro (dev)',
        hostIdentity,
        nowMs: 2000,
        state,
      });

      expect(pairedAgain).toMatchObject({
        kind: 'finished',
        outcome: { kind: 'ok', response: { role: 'owner' } },
      });
      expect(listPairedDevices(db)).toEqual([
        {
          deviceId: 'laptop-1',
          lastSeenAtMs: 2000,
          name: 'MacBook Pro (dev)',
          pairedAtMs: 2000,
          publicKeyFingerprint: laptop.fingerprint,
          revokedAtMs: null,
          role: 'owner',
        },
      ]);
    } finally {
      closeHostDatabase(db);
    }
  });

  it('refuses a different key that claims an active device ID, or an active key under a new ID', () => {
    const db = openHostDatabase(':memory:');
    try {
      const hostIdentity = loadOrCreateHostIdentity(db, { name: 'Studio Host' });
      const state = createPairingState();
      const laptop = generateDeviceIdentity({ commonName: 'MacBook Pro' });
      const impostor = generateDeviceIdentity({ commonName: 'Impostor' });
      const ownerWindow = openHostPairingWindow(state, { nowMs: 1000, role: 'owner' });
      runPakePairing({
        clientIdentity: laptop,
        code: ownerWindow.formattedCode,
        db,
        deviceId: 'laptop-1',
        deviceName: 'MacBook Pro',
        hostIdentity,
        nowMs: 1000,
        state,
      });

      const secondWindow = openHostPairingWindow(state, { nowMs: 2000, role: 'member' });
      const sameIdOtherKey = runPakePairing({
        clientIdentity: impostor,
        code: secondWindow.formattedCode,
        db,
        deviceId: 'laptop-1',
        deviceName: 'Impostor',
        hostIdentity,
        nowMs: 2000,
        state,
      });
      const sameKeyOtherId = runPakePairing({
        clientIdentity: laptop,
        code: secondWindow.formattedCode,
        db,
        deviceId: 'laptop-2',
        deviceName: 'MacBook Pro',
        hostIdentity,
        nowMs: 2000,
        state,
      });

      expect(sameIdOtherKey).toMatchObject({
        kind: 'start-error',
        outcome: { kind: 'error', status: 409 },
      });
      expect(sameKeyOtherId).toMatchObject({
        kind: 'start-error',
        outcome: { kind: 'error', status: 409 },
      });
      expect(authorizeRequestDevice(db, impostor.fingerprint, 'viewer')).toEqual({
        kind: 'denied',
        reason: 'unknown',
      });
    } finally {
      closeHostDatabase(db);
    }
  });
});
