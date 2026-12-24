import type { HostDatabase } from '#database/open';
import { keptFilesSetting } from '#database/schema';
import { DEFAULT_KEPT_DAYS } from '@prism/shared';
import { eq } from 'drizzle-orm';

const SETTING_ID = 1;

/** How many days this host keeps a file it replaced or deleted as a mirror. */
export function findKeptDays(db: HostDatabase): number {
  const row = db
    .select({ keptDays: keptFilesSetting.keptDays })
    .from(keptFilesSetting)
    .where(eq(keptFilesSetting.id, SETTING_ID))
    .get();
  return row?.keptDays ?? DEFAULT_KEPT_DAYS;
}

export function saveKeptDays(db: HostDatabase, keptDays: number): void {
  db.insert(keptFilesSetting)
    .values({ id: SETTING_ID, keptDays })
    .onConflictDoUpdate({ set: { keptDays }, target: keptFilesSetting.id })
    .run();
}
