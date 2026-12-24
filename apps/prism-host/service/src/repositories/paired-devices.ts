import type { HostDatabase } from '#database/open';
import { pairedDevices } from '#database/schema';
import type { DeviceRole } from '@prism/shared';
import { and, asc, count, eq, isNotNull, isNull, or } from 'drizzle-orm';

/** Stored paired-device row from `paired_devices`. */
export interface PairedDeviceRecord {
  deviceId: string;
  lastSeenAtMs: number | null;
  name: string;
  pairedAtMs: number;
  publicKeyFingerprint: string;
  revokedAtMs: number | null;
  role: DeviceRole;
}

const PAIRED_DEVICE_COLUMNS = {
  deviceId: pairedDevices.deviceId,
  lastSeenAtMs: pairedDevices.lastSeenAtMs,
  name: pairedDevices.name,
  pairedAtMs: pairedDevices.pairedAtMs,
  publicKeyFingerprint: pairedDevices.publicKeyFingerprint,
  revokedAtMs: pairedDevices.revokedAtMs,
  role: pairedDevices.role,
};

/** Returns every paired device (active and revoked), oldest pairing first. */
export function listPairedDevices(db: HostDatabase): PairedDeviceRecord[] {
  return db
    .select(PAIRED_DEVICE_COLUMNS)
    .from(pairedDevices)
    .orderBy(asc(pairedDevices.pairedAtMs), asc(pairedDevices.deviceId))
    .all();
}

/** The library's owners: they pair with every host, so those paired here are the ones to trust. */
export function listActiveOwners(db: HostDatabase): PairedDeviceRecord[] {
  return listPairedDevices(db).filter(
    ({ revokedAtMs, role }) => role === 'owner' && revokedAtMs === null,
  );
}

/** Finds a paired device by its device ID, or returns `null`. */
export function findPairedDeviceById(
  db: HostDatabase,
  deviceId: string,
): PairedDeviceRecord | null {
  return (
    db
      .select(PAIRED_DEVICE_COLUMNS)
      .from(pairedDevices)
      .where(eq(pairedDevices.deviceId, deviceId))
      .get() ?? null
  );
}

/** Finds a paired device by its pinned SPKI public-key fingerprint, or returns `null`. */
export function findPairedDeviceByFingerprint(
  db: HostDatabase,
  publicKeyFingerprint: string,
): PairedDeviceRecord | null {
  return (
    db
      .select(PAIRED_DEVICE_COLUMNS)
      .from(pairedDevices)
      .where(eq(pairedDevices.publicKeyFingerprint, publicKeyFingerprint))
      .get() ?? null
  );
}

/** Counts active (non-revoked) devices holding the `owner` role. */
export function countActiveOwners(db: HostDatabase): number {
  const row = db
    .select({ total: count() })
    .from(pairedDevices)
    .where(and(eq(pairedDevices.role, 'owner'), isNull(pairedDevices.revokedAtMs)))
    .get();
  return row?.total ?? 0;
}

/** Counts all active (non-revoked) paired devices across all roles. */
export function countActivePairedDevices(db: HostDatabase): number {
  const row = db
    .select({ total: count() })
    .from(pairedDevices)
    .where(isNull(pairedDevices.revokedAtMs))
    .get();
  return row?.total ?? 0;
}

/** Stores a newly paired device record. */
export function insertPairedDevice(db: HostDatabase, device: PairedDeviceRecord): void {
  db.insert(pairedDevices).values(device).run();
}

/**
 * Removes revoked device rows that share `deviceId` or `publicKeyFingerprint` so a previously
 * revoked device can be re-paired with a fresh authorized pairing code without colliding with
 * unique constraints. Active rows (`revokedAtMs IS NULL`) are never deleted.
 */
export function deleteRevokedPairedDevicesMatching(
  db: HostDatabase,
  options: { deviceId: string; publicKeyFingerprint: string },
): void {
  const matchesDevice = or(
    eq(pairedDevices.deviceId, options.deviceId),
    eq(pairedDevices.publicKeyFingerprint, options.publicKeyFingerprint),
  );
  db.delete(pairedDevices)
    .where(and(isNotNull(pairedDevices.revokedAtMs), matchesDevice))
    .run();
}

/** Saves a device's new name and pairing times after it paired again with the same key. */
export function updatePairedDeviceAfterPairingAgain(
  db: HostDatabase,
  device: Pick<PairedDeviceRecord, 'deviceId' | 'lastSeenAtMs' | 'name' | 'pairedAtMs'>,
): void {
  db.update(pairedDevices)
    .set({ lastSeenAtMs: device.lastSeenAtMs, name: device.name, pairedAtMs: device.pairedAtMs })
    .where(eq(pairedDevices.deviceId, device.deviceId))
    .run();
}

/** Renames a paired device. Returns whether a row matched `deviceId`. */
export function renamePairedDevice(db: HostDatabase, deviceId: string, name: string): boolean {
  const result = db
    .update(pairedDevices)
    .set({ name })
    .where(eq(pairedDevices.deviceId, deviceId))
    .run();
  return Number(result.changes) > 0;
}

/** Updates a paired device's role. Returns whether a row matched `deviceId`. */
export function updatePairedDeviceRole(
  db: HostDatabase,
  deviceId: string,
  role: DeviceRole,
): boolean {
  const result = db
    .update(pairedDevices)
    .set({ role })
    .where(eq(pairedDevices.deviceId, deviceId))
    .run();
  return Number(result.changes) > 0;
}

/** Marks a paired device revoked at `revokedAtMs`. Returns whether an active row was updated. */
export function revokePairedDevice(
  db: HostDatabase,
  deviceId: string,
  revokedAtMs: number,
): boolean {
  const result = db
    .update(pairedDevices)
    .set({ revokedAtMs })
    .where(and(eq(pairedDevices.deviceId, deviceId), isNull(pairedDevices.revokedAtMs)))
    .run();
  return Number(result.changes) > 0;
}

/** Revokes every active owner (used only by local host ownership reset). */
export function revokeAllActiveOwners(db: HostDatabase, revokedAtMs: number): number {
  const result = db
    .update(pairedDevices)
    .set({ revokedAtMs })
    .where(and(eq(pairedDevices.role, 'owner'), isNull(pairedDevices.revokedAtMs)))
    .run();
  return Number(result.changes);
}

/** Records the timestamp of a paired device's most recent authenticated request. */
export function touchPairedDeviceLastSeen(
  db: HostDatabase,
  deviceId: string,
  lastSeenAtMs: number,
): void {
  db.update(pairedDevices).set({ lastSeenAtMs }).where(eq(pairedDevices.deviceId, deviceId)).run();
}
