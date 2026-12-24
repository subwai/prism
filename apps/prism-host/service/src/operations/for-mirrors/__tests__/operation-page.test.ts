import { openHostDatabase } from '#database/open';
import { TEST_HOST_KEY } from '#notes/__tests__/primary-library';
import { pairDevice } from '#notes/__tests__/test-notes';
import { keepTestPrimaryRecord, logAddedFolder } from '#operations/__tests__/test-operations';
import { readOperationPage } from '#operations/for-mirrors/operation-page';
import { trimOperationLog } from '#operations/log-trimming';
import { findLowestMirrorConfirmation } from '#repositories/mirror-confirmations';
import { describe, expect, it } from 'vitest';

const LIMITS = { maxAgeMs: Number.MAX_SAFE_INTEGER, maxBytes: Number.MAX_SAFE_INTEGER };

/** A log of `count` empty-folder entries, and a paired mirror that pulls it. */
function logOf(count: number) {
  const db = openHostDatabase(':memory:');
  keepTestPrimaryRecord(db, { hostKey: TEST_HOST_KEY, owner: pairDevice(db, 'mirror') });
  for (let index = 1; index <= count; index += 1) {
    logAddedFolder(db, { hostKey: TEST_HOST_KEY, nowMs: index, path: `Folder ${index}` });
  }
  return db;
}

function pull(db: ReturnType<typeof logOf>, afterSequence: number, maxEntries?: number) {
  return readOperationPage(db, {
    deviceId: 'mirror',
    nowMs: 0,
    request: maxEntries === undefined ? { afterSequence } : { afterSequence, maxEntries },
  });
}

describe('pages of the operation log', () => {
  it('gives the entries after the one asked for, a page at a time', () => {
    const db = logOf(5);
    const page = pull(db, 1, 2);
    expect(page).toMatchObject({ kind: 'entries', lastSequence: 5 });
    expect(
      page.kind === 'entries' && page.entries.map((text) => JSON.parse(text).sequence),
    ).toEqual([2, 3]);
    expect(pull(db, 5)).toEqual({ entries: [], kind: 'entries', lastSequence: 5 });
  });

  it('counts asking as confirming, and says when the entries asked for were trimmed', () => {
    const db = logOf(5);
    pull(db, 3);
    expect(findLowestMirrorConfirmation(db)).toBe(3);
    trimOperationLog(db, { limits: LIMITS, nowMs: 0 });

    expect(pull(db, 1)).toEqual({ kind: 'trimmed', oldestSequence: 4 });
    // A mirror further along than the log never confirms past its last entry.
    pull(db, 9);
    expect(findLowestMirrorConfirmation(db)).toBe(5);
  });
});
