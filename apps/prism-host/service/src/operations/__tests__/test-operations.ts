import { keepFirstPrimaryRecord } from '#auth/primary-records';
import type { HostDatabase } from '#database/open';
import type { TestDevice } from '#notes/__tests__/test-notes';
import { logChanges } from '#operations/operation-log';
import { listOperationTextsAfter } from '#repositories/operations';
import {
  hashPrimaryRecord,
  type OperationEntry,
  readOperation,
  type SignedPrimaryRecord,
  signFirstPrimaryRecord,
  signHandoverRecord,
  signPromotionRecord,
} from '@prism/sync';

// Primary records and operation-log entries for tests of the host's operation log.

/** The library's first primary record naming `hostKey`, signed by the owner `owner`. */
export function signOwnersFirstRecord(options: {
  hostKey: string;
  libraryId: string;
  owner: Pick<TestDevice, 'deviceId' | 'identity'>;
}): SignedPrimaryRecord {
  const { hostKey, libraryId, owner } = options;
  return signFirstPrimaryRecord({ confirmedAtMs: Date.now(), hostKey, libraryId, signer: owner });
}

interface NextRecordOptions {
  continuesAfter: { hash: string; sequence: number } | null;
  hostKey: string;
  owner: Pick<TestDevice, 'deviceId' | 'identity'>;
  previous: SignedPrimaryRecord;
}

/** The record after `previous`, moving the primary to `hostKey`, signed by the owner `owner`. */
export function signOwnersHandoverRecord(options: NextRecordOptions): SignedPrimaryRecord {
  const { owner, ...move } = options;
  return signHandoverRecord({ ...move, confirmedAtMs: Date.now(), signer: owner });
}

/** The record after `previous`, promoting `hostKey` as the primary is gone, signed by `owner`. */
export function signOwnersPromotionRecord(options: NextRecordOptions): SignedPrimaryRecord {
  const { owner, ...promotion } = options;
  return signPromotionRecord({ ...promotion, confirmedAtMs: Date.now(), signer: owner });
}

/** Keeps a first primary record naming `hostKey`, so the host's operation log starts writing. */
export function keepTestPrimaryRecord(
  db: HostDatabase,
  options: { hostKey: string; owner: Pick<TestDevice, 'deviceId' | 'identity'> },
): SignedPrimaryRecord {
  const signedRecord = signOwnersFirstRecord({ ...options, libraryId: 'test-library' });
  keepFirstPrimaryRecord(db, {
    recordHash: hashPrimaryRecord(signedRecord.recordText),
    signedRecord,
  });
  return signedRecord;
}

/** Logs that Prism added the folder at `path`. `keepTestPrimaryRecord` must have named `hostKey`. */
export function logAddedFolder(
  db: HostDatabase,
  options: { hostKey: string; nowMs?: number; path: string },
): void {
  const { hostKey, nowMs = 0, path } = options;
  logChanges(db, { changes: [{ kind: 'add-folder', path }], hostKey, nowMs, source: 'prism' });
}

/** Every entry the log holds, read back and checked. */
export function readLoggedEntries(db: HostDatabase): OperationEntry[] {
  return listOperationTextsAfter(db, { afterSequence: 0, limit: 100_000 }).map(({ entryText }) => {
    const read = readOperation(entryText);
    if (read.kind !== 'valid') {
      throw new Error(`An entry in the log doesn't read back: ${read.kind}`);
    }
    return read.entry;
  });
}
