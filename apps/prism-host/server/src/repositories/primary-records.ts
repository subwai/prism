import type { HostDatabase } from '#database/open';
import { primaryRecords } from '#database/schema';
import type { SignedPrimaryRecord } from '@prism/sync';
import { asc, desc } from 'drizzle-orm';

/** A primary record as the host keeps it: as its owner signed it, with its hash. */
export interface StoredPrimaryRecord {
  primaryNumber: number;
  recordHash: string;
  signed: SignedPrimaryRecord;
}

/** Keeps a record that passed its checks. */
export function insertPrimaryRecord(db: HostDatabase, record: StoredPrimaryRecord): void {
  db.insert(primaryRecords)
    .values({
      primaryNumber: record.primaryNumber,
      recordHash: record.recordHash,
      recordText: record.signed.recordText,
      signature: record.signed.signature,
      signerKey: record.signed.signerKey,
    })
    .run();
}

function storedRecordOf(row: typeof primaryRecords.$inferSelect): StoredPrimaryRecord {
  return {
    primaryNumber: row.primaryNumber,
    recordHash: row.recordHash,
    signed: { recordText: row.recordText, signature: row.signature, signerKey: row.signerKey },
  };
}

/** The record with the highest number, by the primary key, or `null` if the host has none. */
export function findNewestPrimaryRecord(db: HostDatabase): StoredPrimaryRecord | null {
  const row = db
    .select()
    .from(primaryRecords)
    .orderBy(desc(primaryRecords.primaryNumber))
    .limit(1)
    .get();
  return row ? storedRecordOf(row) : null;
}

/** Up to `limit` records, oldest first, by the primary key. */
export function listPrimaryRecords(db: HostDatabase, limit: number): StoredPrimaryRecord[] {
  return db
    .select()
    .from(primaryRecords)
    .orderBy(asc(primaryRecords.primaryNumber))
    .limit(limit)
    .all()
    .map((row) => storedRecordOf(row));
}
