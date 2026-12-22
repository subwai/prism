import { runPakePairing } from '#auth/__tests__/run-pake-pairing';
import { describeRequestDevice } from '#auth/devices';
import { loadOrCreateHostIdentity } from '#auth/identity';
import { createPairingState, openHostPairingWindow } from '#auth/pairing-window';
import { closeHostDatabase, openHostDatabase } from '#database/open';
import { generateDeviceIdentity } from '@prism/sync';
import { describe, expect, it } from 'vitest';

describe('describeRequestDevice', () => {
  it('names a refused device and its short key in the log line', () => {
    const db = openHostDatabase(':memory:');
    try {
      const hostIdentity = loadOrCreateHostIdentity(db, { name: 'Studio Host' });
      const state = createPairingState();
      const laptop = generateDeviceIdentity({ commonName: 'MacBook Pro' });
      const window = openHostPairingWindow(state, { nowMs: 1000, role: 'owner' });
      runPakePairing({
        clientIdentity: laptop,
        code: window.formattedCode,
        db,
        deviceId: 'laptop-1',
        deviceName: 'MacBook Pro',
        hostIdentity,
        nowMs: 1000,
        state,
      });
      const hex = laptop.fingerprint.replace('sha256:', '');
      const shortKey = `${hex.slice(0, 8)}…${hex.slice(-8)}`;

      expect(describeRequestDevice(db, laptop.fingerprint)).toBe(
        `device "MacBook Pro" (key ${shortKey})`,
      );
      expect(describeRequestDevice(db, `sha256:${'ab'.repeat(32)}`)).toBe(
        'device with key abababab…abababab',
      );
    } finally {
      closeHostDatabase(db);
    }
  });
});
