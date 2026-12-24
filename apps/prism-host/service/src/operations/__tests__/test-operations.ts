import { keepFirstPrimaryRecord } from '#auth/primary-records';
import type { HostDatabase } from '#database/open';
import type { TestDevice } from '#notes/__tests__/test-notes';
import { listOperationTextsAfter } from '#repositories/operations';
import {
  hashPrimaryRecord,
  type OperationEntry,
  readOperation,
  type SignedPrimaryRecord,
  signFirstPrimaryRecord,
  signHandoverRecord,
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

/** The record after `previous`, naming `hostKey` as the next primary, signed by the owner `owner`. */
export function signOwnersHandoverRecord(options: {
  continuesAfter: { hash: string; sequence: number } | null;
  hostKey: string;
  owner: Pick<TestDevice, 'deviceId' | 'identity'>;
  previous: SignedPrimaryRecord;
}): SignedPrimaryRecord {
  const { owner, ...move } = options;
  return signHandoverRecord({ ...move, confirmedAtMs: Date.now(), signer: owner });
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
