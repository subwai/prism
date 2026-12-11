import type { CatalogDatabase } from '#database/catalog-database';
import { device } from '#database/outbox/schema';
import { excluded } from '#repositories/queries/sql-helpers';
import type { HybridTime } from '@prism/sync';
import { eq } from 'drizzle-orm';

/** Where the device's numbering of its notes and its clock are; see `device`. */
export interface DeviceNumbering {
  deviceId: string;
  lastSequence: number;
  clock: HybridTime;
}

const ROW_ID = 1;

/** The device's numbering, or `null` before its first note. */
export function readDeviceNumbering(db: CatalogDatabase): DeviceNumbering | null {
  const row = db.select().from(device).where(eq(device.id, ROW_ID)).get();
  if (!row) {
    return null;
  }
  return {
    clock: { counter: row.clockCounter, wallTimeMs: row.clockWallTimeMs },
    deviceId: row.deviceId,
    lastSequence: row.lastSequence,
  };
}

/** Saves the device's numbering after it took a sequence number and a time for a note. */
export function saveDeviceNumbering(db: CatalogDatabase, numbering: DeviceNumbering): void {
  const row = {
    clockCounter: numbering.clock.counter,
    clockWallTimeMs: numbering.clock.wallTimeMs,
    deviceId: numbering.deviceId,
    lastSequence: numbering.lastSequence,
  };
  db.insert(device)
    .values({ ...row, id: ROW_ID })
    .onConflictDoUpdate({
      set: {
        clockCounter: excluded(device.clockCounter),
        clockWallTimeMs: excluded(device.clockWallTimeMs),
        lastSequence: excluded(device.lastSequence),
      },
      target: device.id,
    })
    .run();
}
