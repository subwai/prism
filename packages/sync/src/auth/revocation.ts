import { fingerprintsEqual } from '#auth/pinning';
import type { DeviceRole } from '@prism/shared';

/** Minimal paired-device record needed to enforce pinning, roles, and revocations. */
export interface AuthorizedDeviceRecord {
  deviceId: string;
  publicKeyFingerprint: string;
  revokedAtMs: number | null;
  role: DeviceRole;
}

export type DeviceAuthorizationResult =
  | { device: AuthorizedDeviceRecord; kind: 'authorized' }
  | { kind: 'denied'; reason: 'unknown' | 'revoked' | 'insufficient-role' };

export type RevocationPermission = { allowed: true } | { allowed: false; reason: string };

const ROLE_RANK: Record<DeviceRole, number> = {
  member: 2,
  owner: 3,
  viewer: 1,
};

/** Whether `actual` meets or exceeds `required` (`owner` > `member` > `viewer`). */
export function hasRequiredRole(actual: DeviceRole, required: DeviceRole): boolean {
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}

/**
 * Checks whether a peer's TLS public-key fingerprint belongs to an active, non-revoked paired
 * device with at least `requiredRole`.
 */
export function authorizePairedDevice(
  devices: Iterable<AuthorizedDeviceRecord>,
  peerFingerprint: string,
  requiredRole: DeviceRole = 'viewer',
): DeviceAuthorizationResult {
  let matched: AuthorizedDeviceRecord | null = null;
  for (const device of devices) {
    if (fingerprintsEqual(device.publicKeyFingerprint, peerFingerprint)) {
      matched = device;
      break;
    }
  }
  if (!matched) {
    return { kind: 'denied', reason: 'unknown' };
  }
  if (matched.revokedAtMs !== null) {
    return { kind: 'denied', reason: 'revoked' };
  }
  if (!hasRequiredRole(matched.role, requiredRole)) {
    return { kind: 'denied', reason: 'insufficient-role' };
  }
  return { device: matched, kind: 'authorized' };
}

/**
 * Checks whether an actor may revoke a target device.
 *
 * Only an owner (or a local action on the host itself) may revoke devices, and revoking an owner
 * over the network requires at least one other active owner so the host is never left ownerless.
 */
export function canRevokeDevice(options: {
  activeOwnerCount: number;
  actorRole: DeviceRole | 'host-local';
  targetRole: DeviceRole;
}): RevocationPermission {
  if (options.actorRole !== 'owner' && options.actorRole !== 'host-local') {
    return { allowed: false, reason: 'Only an owner may revoke paired devices.' };
  }
  if (
    options.targetRole === 'owner' &&
    options.actorRole !== 'host-local' &&
    options.activeOwnerCount < 2
  ) {
    return {
      allowed: false,
      reason: 'Revoking the last owner requires a second owner or an action on the host itself.',
    };
  }
  return { allowed: true };
}
