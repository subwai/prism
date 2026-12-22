import type { HostDatabase } from '#database/open';
import { unfinishedFilings } from '#database/schema';
import { eq } from 'drizzle-orm';

/** An upload on its way into the library; see `unfinished_filings`. */
export interface UnfinishedFiling {
  fileId: string;
  folderPath: string;
}

/** Records that the upload with `fileId` is about to be moved into `folderPath`. */
export function insertUnfinishedFiling(db: HostDatabase, filing: UnfinishedFiling): void {
  db.insert(unfinishedFilings)
    .values(filing)
    .onConflictDoUpdate({ set: filing, target: unfinishedFilings.fileId })
    .run();
}

/** Every filing a crash left unfinished; nearly always none. */
export function listUnfinishedFilings(db: HostDatabase): UnfinishedFiling[] {
  return db.select().from(unfinishedFilings).all();
}

/** Forgets the filing of the upload with `fileId`, once the catalog holds it. */
export function deleteUnfinishedFiling(db: HostDatabase, fileId: string): void {
  db.delete(unfinishedFilings).where(eq(unfinishedFilings.fileId, fileId)).run();
}
