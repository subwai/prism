import type { HostDatabase } from '#database/open';
import { noteDevices } from '#database/schema';
import { eq } from 'drizzle-orm';

/** The device's highest applied note number, or 0 if none was applied. By the primary key. */
export function findLastAppliedSequence(db: HostDatabase, deviceId: string): number {
  const row = db
    .select({ sequence: noteDevices.lastAppliedSequence })
    .from(noteDevices)
    .where(eq(noteDevices.deviceId, deviceId))
    .get();
  return row?.sequence ?? 0;
}

/** Records the device's highest applied note number. */
export function saveLastAppliedSequence(
  db: HostDatabase,
  device: { deviceId: string; sequence: number },
): void {
  const row = { deviceId: device.deviceId, lastAppliedSequence: device.sequence };
  db.insert(noteDevices)
    .values(row)
    .onConflictDoUpdate({ set: row, target: noteDevices.deviceId })
    .run();
}
