import { keepFirstPrimaryRecord } from '#auth/primary-records';
import type { HostDatabase } from '#database/open';
import type { TestDevice } from '#notes/__tests__/test-notes';
import { listOperationTextsAfter } from '#repositories/operations';
import {
  hashPrimaryRecord,
  type OperationEntry,
  PRIMARY_RECORD_FORMAT_VERSION,
  readOperation,
  type SignedPrimaryRecord,
  signPrimaryRecord,
} from '@prism/sync';

// Primary records and operation-log entries for tests of the host's operation log.

/** The library's first primary record naming `hostKey`, signed by the owner `owner`. */
export function signFirstPrimaryRecord(options: {
  hostKey: string;
  libraryId: string;
  owner: Pick<TestDevice, 'deviceId' | 'identity'>;
}): SignedPrimaryRecord {
  return signPrimaryRecord({
    identity: options.owner.identity,
    record: {
      confirmedAtMs: Date.now(),
      confirmedByDeviceId: options.owner.deviceId,
      continuesAfter: null,
      epoch: 1,
      formatVersion: PRIMARY_RECORD_FORMAT_VERSION,
      libraryId: options.libraryId,
      previousRecordHash: null,
      primaryHostKey: options.hostKey,
      primaryNumber: 1,
      reason: 'first-primary',
    },
  });
}

/** Keeps a first primary record naming `hostKey`, so the host's operation log starts writing. */
export function keepTestPrimaryRecord(
  db: HostDatabase,
  options: { hostKey: string; owner: Pick<TestDevice, 'deviceId' | 'identity'> },
): void {
  const signedRecord = signFirstPrimaryRecord({ ...options, libraryId: 'test-library' });
  keepFirstPrimaryRecord(db, {
    recordHash: hashPrimaryRecord(signedRecord.recordText),
    signedRecord,
  });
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
