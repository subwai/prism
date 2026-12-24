import type { HostDatabase } from '#database/open';
import {
  deleteRevokedPairedDevicesMatching,
  findPairedDeviceByFingerprint,
  findPairedDeviceById,
  insertPairedDevice,
  type PairedDeviceRecord,
  updatePairedDeviceAfterPairingAgain,
} from '#repositories/paired-devices';
import type { DeviceRole } from '@prism/shared';

/**
 * What pairing a device means for the devices the host already has:
 * - `new`: no active device has this key or this ID.
 * - `again`: the same device, with the same key and ID, is already active. It may have
 *   forgotten the host on its side. It proved it holds that key over TLS, so pairing again
 *   just refreshes its record and keeps the role that key already has.
 * - `conflict`: another active device has this key or this ID, so pairing would replace it.
 */
export type PairingMatch =
  | { kind: 'new' }
  | { device: PairedDeviceRecord; kind: 'again' }
  | { kind: 'conflict' };

export function matchPairingDevice(
  db: HostDatabase,
  deviceId: string,
  publicKeyFingerprint: string,
): PairingMatch {
  const byFingerprint = findPairedDeviceByFingerprint(db, publicKeyFingerprint);
  const byId = findPairedDeviceById(db, deviceId);
  const activeByFingerprint = byFingerprint?.revokedAtMs === null ? byFingerprint : null;
  const activeById = byId?.revokedAtMs === null ? byId : null;
  if (activeByFingerprint === null && activeById === null) {
    return { kind: 'new' };
  }
  if (activeByFingerprint !== null && activeByFingerprint.deviceId === deviceId) {
    return { device: activeByFingerprint, kind: 'again' };
  }
  return { kind: 'conflict' };
}

export const DEVICE_CONFLICT_MESSAGE =
  'Another device paired with this host already uses this device ID or key.';

/**
 * Stores the device that just proved the pairing code. A device pairing again keeps its row and
 * its role, with its new name and pairing time. Any other device gets a new row with the code's
 * role, after clearing revoked rows that would collide with its ID or key.
 */
export function savePairedDevice(
  db: HostDatabase,
  options: {
    match: Exclude<PairingMatch, { kind: 'conflict' }>;
    nowMs: number;
    session: { clientFingerprint: string; deviceId: string; deviceName: string; role: DeviceRole };
  },
): PairedDeviceRecord {
  const { match, nowMs, session } = options;
  if (match.kind === 'again') {
    const refreshed: PairedDeviceRecord = {
      ...match.device,
      lastSeenAtMs: nowMs,
      name: session.deviceName,
      pairedAtMs: nowMs,
    };
    updatePairedDeviceAfterPairingAgain(db, refreshed);
    return refreshed;
  }
  const device: PairedDeviceRecord = {
    deviceId: session.deviceId,
    lastSeenAtMs: nowMs,
    name: session.deviceName,
    pairedAtMs: nowMs,
    publicKeyFingerprint: session.clientFingerprint,
    revokedAtMs: null,
    role: session.role,
  };
  deleteRevokedPairedDevicesMatching(db, {
    deviceId: device.deviceId,
    publicKeyFingerprint: device.publicKeyFingerprint,
  });
  insertPairedDevice(db, device);
  return device;
}
