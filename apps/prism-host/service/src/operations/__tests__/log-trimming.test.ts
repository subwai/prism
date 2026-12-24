import { openHostDatabase } from '#database/open';
import { TEST_HOST_KEY } from '#notes/__tests__/primary-library';
import { pairDevice } from '#notes/__tests__/test-notes';
import {
  keepTestPrimaryRecord,
  logAddedFolder,
  readLoggedEntries,
} from '#operations/__tests__/test-operations';
import { trimOperationLog } from '#operations/log-trimming';
import { saveMirrorConfirmation } from '#repositories/mirror-confirmations';
import { findOperationLogHead } from '#repositories/operation-log-head';
import { findOldestOperationSequence, listOperationSizesAfter } from '#repositories/operations';
import { revokePairedDevice } from '#repositories/paired-devices';
import { describe, expect, it } from 'vitest';

const DAY_MS = 24 * 60 * 60 * 1000;
const LIMITS = { maxAgeMs: 90 * DAY_MS, maxBytes: 1024 ** 3 };

/** A log of `count` entries, each recorded a day after the one before, from day 1. */
function logOf(count: number) {
  const db = openHostDatabase(':memory:');
  keepTestPrimaryRecord(db, {
    hostKey: TEST_HOST_KEY,
    owner: pairDevice(db, 'owner-mac', 'owner'),
  });
  revokePairedDevice(db, 'owner-mac', 0);
  for (let day = 1; day <= count; day += 1) {
    logAddedFolder(db, { hostKey: TEST_HOST_KEY, nowMs: day * DAY_MS, path: `Day ${day}` });
  }
  return db;
}

describe('trimming the operation log', () => {
  it('keeps every entry while no mirror has pulled and the log is within its caps', () => {
    const db = logOf(10);
    expect(trimOperationLog(db, { limits: LIMITS, nowMs: 11 * DAY_MS })).toBe(0);
    expect(findOldestOperationSequence(db)).toBe(1);
  });

  it('trims entries older than the age cap', () => {
    const db = logOf(10);
    const limits = { ...LIMITS, maxAgeMs: 5 * DAY_MS };
    expect(trimOperationLog(db, { limits, nowMs: 11 * DAY_MS })).toBe(5);
    expect(findOldestOperationSequence(db)).toBe(6);
  });

  it('trims the oldest entries while the log is over its size cap, and keeps its size', () => {
    const db = logOf(10);
    const sizes = listOperationSizesAfter(db, { afterSequence: 0, limit: 10 });
    const lastFourBytes = sizes.slice(6).reduce((total, entry) => total + entry.sizeBytes, 0);
    const limits = { ...LIMITS, maxBytes: lastFourBytes };
    expect(trimOperationLog(db, { limits, nowMs: 11 * DAY_MS })).toBe(6);
    expect(findOperationLogHead(db)).toMatchObject({
      keptBytes: lastFourBytes,
      lastSequence: 10,
    });
  });

  it('trims what every paired mirror confirmed, leaving out revoked ones', () => {
    const db = logOf(10);
    pairDevice(db, 'mirror-a');
    pairDevice(db, 'mirror-b');
    pairDevice(db, 'old-mirror');
    saveMirrorConfirmation(db, { confirmedAtMs: 0, confirmedSequence: 7, deviceId: 'mirror-a' });
    saveMirrorConfirmation(db, { confirmedAtMs: 0, confirmedSequence: 4, deviceId: 'mirror-b' });
    saveMirrorConfirmation(db, { confirmedAtMs: 0, confirmedSequence: 1, deviceId: 'old-mirror' });
    revokePairedDevice(db, 'old-mirror', 0);

    expect(trimOperationLog(db, { limits: LIMITS, nowMs: 11 * DAY_MS })).toBe(4);
    expect(findOldestOperationSequence(db)).toBe(5);
  });

  it('trims every entry when all are confirmed, and the next entry still carries on from the last', () => {
    const db = logOf(3);
    pairDevice(db, 'mirror');
    saveMirrorConfirmation(db, { confirmedAtMs: 0, confirmedSequence: 3, deviceId: 'mirror' });
    trimOperationLog(db, { limits: LIMITS, nowMs: 4 * DAY_MS });
    expect(findOldestOperationSequence(db)).toBeNull();

    logAddedFolder(db, { hostKey: TEST_HOST_KEY, path: 'Day 4' });
    expect(readLoggedEntries(db)).toMatchObject([{ sequence: 4 }]);
  });
});
