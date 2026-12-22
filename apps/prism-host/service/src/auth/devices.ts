import { openHostPairingWindow, type PairingState } from '#auth/pairing-window';
import { type HostDatabase, runHostTransaction } from '#database/open';
import {
  countActiveOwners,
  findPairedDeviceByFingerprint,
  findPairedDeviceById,
  listPairedDevices,
  type PairedDeviceRecord,
  renamePairedDevice,
  revokeAllActiveOwners,
  revokePairedDevice,
  updatePairedDeviceRole,
} from '#repositories/paired-devices';
import { formatShortFingerprint } from '@prism/shared';
import {
  authorizePairedDevice,
  canRevokeDevice,
  type DeviceRole,
  type PairedDevice,
  type PairingWindowState,
} from '@prism/sync';

export type RequestAuthorization =
  | { device: PairedDeviceRecord; kind: 'authorized' }
  | { kind: 'denied'; reason: 'missing-cert' | 'unknown' | 'revoked' | 'insufficient-role' };

export type DeviceMutationResult =
  | { device: PairedDevice; kind: 'ok' }
  | { kind: 'error'; message: string; status: number };

/** Converts a database `paired_devices` row into the wire `PairedDevice` payload. */
function toProtocolPairedDevice(record: PairedDeviceRecord): PairedDevice {
  return {
    deviceId: record.deviceId,
    lastSeenMs: record.lastSeenAtMs,
    name: record.name,
    pairedAtMs: record.pairedAtMs,
    publicKeyFingerprint: record.publicKeyFingerprint,
    revokedAtMs: record.revokedAtMs,
    role: record.role,
  };
}

/**
 * Checks whether an incoming request's TLS public-key fingerprint belongs to an active paired
 * device with at least `requiredRole`.
 */
export function authorizeRequestDevice(
  db: HostDatabase,
  peerFingerprint: string | null,
  requiredRole: DeviceRole = 'viewer',
): RequestAuthorization {
  if (peerFingerprint === null) {
    return { kind: 'denied', reason: 'missing-cert' };
  }
  const matched = findPairedDeviceByFingerprint(db, peerFingerprint);
  const verdict = authorizePairedDevice(matched ? [matched] : [], peerFingerprint, requiredRole);
  if (verdict.kind !== 'authorized') {
    return { kind: 'denied', reason: verdict.reason };
  }
  return { device: matched as PairedDeviceRecord, kind: 'authorized' };
}

/**
 * Names the device behind a TLS key for the host's log, such as `device "MacBook Pro" (key
 * 01234567…89abcdef)`, or just its short key when the host has never paired it. The key tells
 * apart two builds of Prism on one computer: they share a name but each has a key of its own.
 */
export function describeRequestDevice(db: HostDatabase, peerFingerprint: string): string {
  const key = `key ${formatShortFingerprint(peerFingerprint)}`;
  const device = findPairedDeviceByFingerprint(db, peerFingerprint);
  return device ? `device "${device.name}" (${key})` : `device with ${key}`;
}

/** Returns all paired devices (active and revoked) formatted for the Host API. */
export function listHostPairedDevices(db: HostDatabase): PairedDevice[] {
  return listPairedDevices(db).map((record) => toProtocolPairedDevice(record));
}

/** Renames a paired device after verifying it exists. */
export function renameHostPairedDevice(
  db: HostDatabase,
  options: { deviceId: string; name: string },
): DeviceMutationResult {
  const trimmedName = options.name.trim();
  if (trimmedName.length === 0) {
    return { kind: 'error', message: 'Device name must not be empty.', status: 400 };
  }
  const updated = renamePairedDevice(db, options.deviceId, trimmedName);
  if (!updated) {
    return { kind: 'error', message: 'Paired device not found.', status: 404 };
  }
  const device = findPairedDeviceById(db, options.deviceId);
  if (!device) {
    return { kind: 'error', message: 'Paired device not found.', status: 404 };
  }
  return { device: toProtocolPairedDevice(device), kind: 'ok' };
}

/**
 * Changes a paired device's role. Prevents demoting the last active owner over the network so the
 * host cannot be left ownerless.
 */
export function changeHostPairedDeviceRole(
  db: HostDatabase,
  options: { actorRole: DeviceRole | 'host-local'; deviceId: string; role: DeviceRole },
): DeviceMutationResult {
  if (options.actorRole !== 'owner' && options.actorRole !== 'host-local') {
    return {
      kind: 'error',
      message: 'Only an owner may change paired device roles.',
      status: 403,
    };
  }
  return runHostTransaction(db, () => {
    const target = findPairedDeviceById(db, options.deviceId);
    if (!target) {
      return { kind: 'error', message: 'Paired device not found.', status: 404 };
    }
    if (target.revokedAtMs !== null) {
      return {
        kind: 'error',
        message: 'Cannot change the role of a revoked device.',
        status: 409,
      };
    }
    if (
      target.role === 'owner' &&
      options.role !== 'owner' &&
      options.actorRole !== 'host-local' &&
      countActiveOwners(db) < 2
    ) {
      return {
        kind: 'error',
        message: 'Demoting the last owner requires a second owner or an action on the host itself.',
        status: 409,
      };
    }
    updatePairedDeviceRole(db, options.deviceId, options.role);
    const updated = findPairedDeviceById(db, options.deviceId);
    if (!updated) {
      return { kind: 'error', message: 'Paired device not found.', status: 404 };
    }
    return { device: toProtocolPairedDevice(updated), kind: 'ok' };
  });
}

/**
 * Revokes a paired device immediately. Revoking an owner over the network requires at least one
 * other active owner; revoking the last owner is allowed only locally on the host itself.
 */
export function revokeHostPairedDevice(
  db: HostDatabase,
  options: { actorRole: DeviceRole | 'host-local'; deviceId: string; nowMs?: number },
): DeviceMutationResult {
  const nowMs = options.nowMs ?? Date.now();
  return runHostTransaction(db, () => {
    const target = findPairedDeviceById(db, options.deviceId);
    if (!target) {
      return { kind: 'error', message: 'Paired device not found.', status: 404 };
    }
    if (target.revokedAtMs !== null) {
      return { device: toProtocolPairedDevice(target), kind: 'ok' };
    }
    const permission = canRevokeDevice({
      activeOwnerCount: countActiveOwners(db),
      actorRole: options.actorRole,
      targetRole: target.role,
    });
    if (!permission.allowed) {
      return {
        kind: 'error',
        message: permission.reason,
        status: options.actorRole === 'owner' || options.actorRole === 'host-local' ? 409 : 403,
      };
    }
    revokePairedDevice(db, options.deviceId, nowMs);
    const revoked = findPairedDeviceById(db, options.deviceId);
    if (!revoked) {
      return { kind: 'error', message: 'Paired device not found.', status: 404 };
    }
    return { device: toProtocolPairedDevice(revoked), kind: 'ok' };
  });
}

/**
 * Revokes every active owner device, for when all of them are lost, and returns how many. Only
 * someone on the host itself can do this. The photo library is untouched.
 */
export function revokeAllOwners(db: HostDatabase, nowMs: number = Date.now()): number {
  return runHostTransaction(db, () => revokeAllActiveOwners(db, nowMs));
}

/**
 * Local-only ownership reset on a running host: revokes all active owners and opens a fresh
 * one-time `owner` setup window.
 */
export function resetHostOwnership(
  db: HostDatabase,
  pairingState: PairingState,
  options: { nowMs?: number; ttlMs?: number } = {},
): { revokedOwnerCount: number; window: PairingWindowState } {
  const nowMs = options.nowMs ?? Date.now();
  const revokedOwnerCount = revokeAllOwners(db, nowMs);
  const window = openHostPairingWindow(pairingState, {
    nowMs,
    role: 'owner',
    ttlMs: options.ttlMs,
  });
  return { revokedOwnerCount, window };
}
