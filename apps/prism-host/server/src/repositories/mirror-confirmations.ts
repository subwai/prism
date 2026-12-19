import type { HostDatabase } from '#database/open';
import { mirrorConfirmations, pairedDevices } from '#database/schema';
import { and, eq, isNull, min } from 'drizzle-orm';

/** Records that the mirror `deviceId` has applied the log up to `confirmedSequence`. */
export function saveMirrorConfirmation(
  db: HostDatabase,
  confirmation: { deviceId: string; confirmedSequence: number; confirmedAtMs: number },
): void {
  const { confirmedAtMs, confirmedSequence } = confirmation;
  db.insert(mirrorConfirmations)
    .values(confirmation)
    .onConflictDoUpdate({
      set: { confirmedAtMs, confirmedSequence },
      target: mirrorConfirmations.deviceId,
    })
    .run();
}

/**
 * The lowest sequence every mirror still paired has confirmed, or `null` if no paired mirror has
 * pulled yet. Mirrors are few, so this reads every row of the table, and looks each device up by
 * its primary key.
 */
export function findLowestMirrorConfirmation(db: HostDatabase): number | null {
  const row = db
    .select({ lowest: min(mirrorConfirmations.confirmedSequence) })
    .from(mirrorConfirmations)
    .innerJoin(
      pairedDevices,
      and(
        eq(pairedDevices.deviceId, mirrorConfirmations.deviceId),
        isNull(pairedDevices.revokedAtMs),
      ),
    )
    .get();
  return row?.lowest ?? null;
}
