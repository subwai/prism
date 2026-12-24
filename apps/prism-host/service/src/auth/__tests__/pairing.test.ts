import { runPakePairing } from '#auth/__tests__/run-pake-pairing';
import {
  authorizeRequestDevice,
  changeHostPairedDeviceRole,
  describeRequestDevice,
  resetHostOwnership,
  revokeHostPairedDevice,
} from '#auth/devices';
import { loadOrCreateHostIdentity } from '#auth/identity';
import { startHostPairing } from '#auth/pairing';
import {
  createPairingState,
  isPairingWindowOpen,
  openHostPairingWindow,
} from '#auth/pairing-window';
import { closeHostDatabase, openHostDatabase } from '#database/open';
import { insertPairedDevice, listPairedDevices } from '#repositories/paired-devices';
import type { DeviceRole } from '@prism/shared';
import {
  type DeviceIdentity,
  finishClientPake,
  generateDeviceIdentity,
  startClientPake,
} from '@prism/sync';
import { describe, expect, it, onTestFinished } from 'vitest';

const ownerOne = generateDeviceIdentity({ commonName: 'Owner 1' });
const ownerTwo = generateDeviceIdentity({ commonName: 'Owner 2' });
const otherDevice = generateDeviceIdentity({ commonName: 'Other' });
const tabletOld = generateDeviceIdentity({ commonName: 'Tablet Old' });
const tabletNew = generateDeviceIdentity({ commonName: 'Tablet New' });

function openAuthDb(name = 'Studio Host') {
  const db = openHostDatabase(':memory:');
  onTestFinished(() => closeHostDatabase(db));
  const hostIdentity = loadOrCreateHostIdentity(db, { name });
  const state = createPairingState();
  const pair = (
    clientIdentity: DeviceIdentity,
    deviceId: string,
    nowMs: number,
    options: { code?: string; deviceName?: string; role?: DeviceRole } = {},
  ) => {
    const code =
      options.code ??
      openHostPairingWindow(state, { nowMs, role: options.role ?? 'owner' }).formattedCode;
    return runPakePairing({
      clientIdentity,
      code,
      db,
      deviceId,
      deviceName: options.deviceName ?? deviceId,
      hostIdentity,
      nowMs,
      state,
    });
  };
  return { db, hostIdentity, pair, state };
}

describe('host auth, pairing window, and device governance', () => {
  it('persists host identity across loads and consumes single-use pairing windows', () => {
    const { db, hostIdentity: first, pair, state } = openAuthDb('Studio Host');
    expect(loadOrCreateHostIdentity(db, { name: 'Ignored Rename' })).toMatchObject({
      hostId: first.hostId,
      name: 'Studio Host',
      spkiFingerprint: first.spkiFingerprint,
    });

    const window = openHostPairingWindow(state, { nowMs: 10_000, role: 'owner' });
    expect(isPairingWindowOpen(state, 10_000)).toBe(true);
    expect(
      pair(ownerOne, 'owner-1', 10_500, {
        code: window.formattedCode,
        deviceName: 'Owner MacBook',
      }),
    ).toMatchObject({ kind: 'finished', outcome: { kind: 'ok' } });
    expect(isPairingWindowOpen(state, 10_500)).toBe(false);

    // Reusing the consumed setup code is rejected immediately.
    expect(
      startHostPairing({
        db,
        hostIdentity: first,
        nowMs: 10_600,
        peerFingerprint: otherDevice.fingerprint,
        request: {
          clientPakeMessageBase64: Buffer.alloc(32, 7).toString('base64'),
          clientPublicKeyDerBase64: Buffer.from(otherDevice.publicKeyDer).toString('base64'),
          deviceId: 'owner-2',
          deviceName: 'Second Mac',
        },
        state,
      }),
    ).toEqual({
      kind: 'error',
      message: 'This pairing code has already been used.',
      status: 403,
    });
    expect(authorizeRequestDevice(db, ownerOne.fingerprint, 'owner').kind).toBe('authorized');
  });

  it('rejects mismatched TLS cert / public key payloads and locks out after max attempts', () => {
    const { db, hostIdentity, state } = openAuthDb('Lockout Host');
    const window = openHostPairingWindow(state, { maxAttempts: 3, nowMs: 1000, role: 'owner' });
    const startWith = (code: string, deviceId: string, nowMs: number) => {
      const clientStart = startClientPake({
        clientFingerprint: ownerOne.fingerprint,
        code,
        hostFingerprint: hostIdentity.spkiFingerprint,
      });
      const response = startHostPairing({
        db,
        hostIdentity,
        nowMs,
        peerFingerprint: ownerOne.fingerprint,
        request: {
          clientPakeMessageBase64: Buffer.from(clientStart.message).toString('base64'),
          clientPublicKeyDerBase64: Buffer.from(ownerOne.publicKeyDer).toString('base64'),
          deviceId,
          deviceName: deviceId,
        },
        state,
      });
      return { clientStart, response };
    };

    expect(
      startHostPairing({
        db,
        hostIdentity,
        nowMs: 1000,
        peerFingerprint: ownerOne.fingerprint,
        request: {
          clientPakeMessageBase64: Buffer.alloc(32, 3).toString('base64'),
          clientPublicKeyDerBase64: Buffer.from(otherDevice.publicKeyDer).toString('base64'),
          deviceId: 'spoof',
          deviceName: 'Spoof',
        },
        state,
      }),
    ).toMatchObject({ kind: 'error', status: 400 });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const { clientStart, response } = startWith(
        'ZZZZ-ZZZZ',
        `attempt-${attempt}`,
        1100 + attempt,
      );
      expect(response.kind).toBe('ok');
      if (response.kind === 'ok') {
        const check = finishClientPake({
          hostConfirmMac: Buffer.from(response.response.hostConfirmMacBase64, 'base64'),
          hostMessage: Buffer.from(response.response.hostPakeMessageBase64, 'base64'),
          state: clientStart.state,
        });
        expect(check.kind).toBe('failed');
      }
    }

    expect(startWith(window.formattedCode, 'late-legit', 1200).response).toMatchObject({
      kind: 'error',
      status: 429,
    });
    expect(isPairingWindowOpen(state, 1200)).toBe(false);
  });

  it('protects the last active owner from network demotion/revocation while allowing local reset', () => {
    const { db, pair, state } = openAuthDb('Gov Host');
    pair(ownerOne, 'owner-1', 1000);
    expect(
      revokeHostPairedDevice(db, { actorRole: 'owner', deviceId: 'owner-1', nowMs: 2000 }),
    ).toMatchObject({ kind: 'error', status: 409 });
    expect(
      changeHostPairedDeviceRole(db, { actorRole: 'owner', deviceId: 'owner-1', role: 'member' }),
    ).toMatchObject({ kind: 'error', status: 409 });

    pair(ownerTwo, 'owner-2', 2600);
    expect(
      revokeHostPairedDevice(db, { actorRole: 'owner', deviceId: 'owner-1', nowMs: 3000 }).kind,
    ).toBe('ok');
    expect(authorizeRequestDevice(db, ownerOne.fingerprint, 'viewer')).toEqual({
      kind: 'denied',
      reason: 'revoked',
    });

    const reset = resetHostOwnership(db, state, { nowMs: 4000 });
    expect(reset).toMatchObject({ revokedOwnerCount: 1, window: { role: 'owner' } });
    expect(isPairingWindowOpen(state, 4000)).toBe(true);
  });

  it('names a refused device and its short key in describeRequestDevice', () => {
    const { db } = openAuthDb();
    const fingerprint = `sha256:${'12'.repeat(32)}`;
    insertPairedDevice(db, {
      deviceId: 'laptop-1',
      lastSeenAtMs: null,
      name: 'MacBook Pro',
      pairedAtMs: 1000,
      publicKeyFingerprint: fingerprint,
      revokedAtMs: null,
      role: 'owner',
    });
    expect(describeRequestDevice(db, fingerprint)).toBe(
      'device "MacBook Pro" (key 12121212…12121212)',
    );
    expect(describeRequestDevice(db, `sha256:${'ab'.repeat(32)}`)).toBe(
      'device with key abababab…abababab',
    );
  });
});

describe('pairing active, conflicting, and revoked devices', () => {
  it('lets an active device pair again with its own key while keeping its existing role', () => {
    const { db, pair } = openAuthDb();
    pair(ownerOne, 'laptop-1', 1000, { deviceName: 'MacBook Pro' });
    expect(
      pair(ownerOne, 'laptop-1', 2000, { deviceName: 'MacBook Pro (dev)', role: 'viewer' }),
    ).toMatchObject({ kind: 'finished', outcome: { kind: 'ok', response: { role: 'owner' } } });
    expect(listPairedDevices(db)).toEqual([
      {
        deviceId: 'laptop-1',
        lastSeenAtMs: 2000,
        name: 'MacBook Pro (dev)',
        pairedAtMs: 2000,
        publicKeyFingerprint: ownerOne.fingerprint,
        revokedAtMs: null,
        role: 'owner',
      },
    ]);
  });

  it('refuses a different key claiming an active device ID, or an active key under a new ID', () => {
    const { db, pair, state } = openAuthDb();
    pair(ownerOne, 'laptop-1', 1000);
    const code = openHostPairingWindow(state, { nowMs: 2000, role: 'member' }).formattedCode;
    expect(pair(otherDevice, 'laptop-1', 2000, { code })).toMatchObject({
      kind: 'start-error',
      outcome: { kind: 'error', status: 409 },
    });
    expect(pair(ownerOne, 'laptop-2', 2000, { code })).toMatchObject({
      kind: 'start-error',
      outcome: { kind: 'error', status: 409 },
    });
    expect(authorizeRequestDevice(db, otherDevice.fingerprint, 'viewer')).toEqual({
      kind: 'denied',
      reason: 'unknown',
    });
  });

  it('allows the same device to re-pair after resetHostOwnership', () => {
    const { db, pair, state } = openAuthDb();
    pair(ownerOne, 'laptop-1', 1000);
    const reset = resetHostOwnership(db, state, { nowMs: 3000 });
    expect(reset.revokedOwnerCount).toBe(1);
    expect(authorizeRequestDevice(db, ownerOne.fingerprint, 'viewer')).toEqual({
      kind: 'denied',
      reason: 'revoked',
    });
    expect(
      pair(ownerOne, 'laptop-1', 3100, {
        code: reset.window.formattedCode,
        deviceName: 'MacBook Pro (Re-paired)',
      }),
    ).toMatchObject({ kind: 'finished', outcome: { kind: 'ok' } });
    expect(authorizeRequestDevice(db, ownerOne.fingerprint, 'owner')).toMatchObject({
      device: {
        deviceId: 'laptop-1',
        name: 'MacBook Pro (Re-paired)',
        revokedAtMs: null,
        role: 'owner',
      },
      kind: 'authorized',
    });
    expect(listPairedDevices(db)).toHaveLength(1);
  });

  it('allows re-pairing an individually revoked device even if its certificate rotated', () => {
    const { db, pair } = openAuthDb();
    pair(ownerOne, 'owner-1', 1000);
    pair(tabletOld, 'tablet-1', 1500, { role: 'member' });
    expect(
      revokeHostPairedDevice(db, { actorRole: 'owner', deviceId: 'tablet-1', nowMs: 2000 }).kind,
    ).toBe('ok');
    expect(pair(tabletNew, 'tablet-1', 2500, { role: 'viewer' })).toMatchObject({
      kind: 'finished',
      outcome: { kind: 'ok' },
    });
    expect(authorizeRequestDevice(db, tabletOld.fingerprint, 'viewer')).toEqual({
      kind: 'denied',
      reason: 'unknown',
    });
    expect(authorizeRequestDevice(db, tabletNew.fingerprint, 'viewer')).toMatchObject({
      device: { deviceId: 'tablet-1', revokedAtMs: null, role: 'viewer' },
      kind: 'authorized',
    });
  });
});
