import { closeHostDatabase, openHostDatabase } from '#database/open';
import { TEST_HOST_KEY } from '#notes/__tests__/primary-library';
import { pairDevice } from '#notes/__tests__/test-notes';
import { keepTestPrimaryRecord, readLoggedEntries } from '#operations/__tests__/test-operations';
import {
  coalesceOutsideChange,
  type OutsideChange,
} from '#operations/outside-changes/coalesce-outside-change';
import { OutsideChangeQueue } from '#operations/outside-changes/outside-change-queue';
import { describe, expect, it, onTestFinished } from 'vitest';

const FILE_V1 = { modifiedTimeMs: 1000, sizeBytes: 100 };
const FILE_V2 = { modifiedTimeMs: 2000, sizeBytes: 500 };

describe('coalescing outside changes inside the quiet window', () => {
  it('merges a growing file copy into one added file at the latest size', () => {
    const added: OutsideChange = { file: FILE_V1, kind: 'add-file', path: 'Trips/a.mov' };
    const grown: OutsideChange = {
      after: FILE_V2,
      before: FILE_V1,
      changedRanges: null,
      kind: 'change-file',
      path: 'Trips/a.mov',
    };
    expect(coalesceOutsideChange(added, grown)).toEqual({
      change: { file: FILE_V2, kind: 'add-file', path: 'Trips/a.mov' },
      kind: 'replace',
    });
  });

  it('drops temp files or empty folders created and deleted inside the quiet window', () => {
    expect(
      coalesceOutsideChange(
        { file: FILE_V1, kind: 'add-file', path: 'Trips/tmp.jpg' },
        { kind: 'delete', path: 'Trips/tmp.jpg', target: { file: FILE_V1, kind: 'file' } },
      ),
    ).toEqual({ kind: 'drop' });

    expect(
      coalesceOutsideChange(
        { kind: 'add-folder', path: 'Trips/Empty' },
        { kind: 'delete', path: 'Trips/Empty', target: { fileCount: 0, kind: 'folder' } },
      ),
    ).toEqual({ kind: 'drop' });
  });

  it('keeps the original before-state across repeated writes and turns delete+add into a write', () => {
    const write1: OutsideChange = {
      after: FILE_V1,
      before: { modifiedTimeMs: 500, sizeBytes: 50 },
      changedRanges: null,
      kind: 'change-file',
      path: 'Trips/a.jpg',
    };
    const write2: OutsideChange = {
      after: FILE_V2,
      before: FILE_V1,
      changedRanges: null,
      kind: 'change-file',
      path: 'Trips/a.jpg',
    };
    expect(coalesceOutsideChange(write1, write2)).toEqual({
      change: {
        after: FILE_V2,
        before: { modifiedTimeMs: 500, sizeBytes: 50 },
        changedRanges: null,
        kind: 'change-file',
        path: 'Trips/a.jpg',
      },
      kind: 'replace',
    });

    // Save-via-delete-and-recreate (common in photo editors) merges into one change.
    const deleted: OutsideChange = {
      kind: 'delete',
      path: 'Trips/a.jpg',
      target: { file: FILE_V1, kind: 'file' },
    };
    const recreated: OutsideChange = {
      file: FILE_V2,
      kind: 'add-file',
      path: 'Trips/a.jpg',
    };
    expect(coalesceOutsideChange(deleted, recreated)).toEqual({
      change: {
        after: FILE_V2,
        before: FILE_V1,
        changedRanges: null,
        kind: 'change-file',
        path: 'Trips/a.jpg',
      },
      kind: 'replace',
    });
  });
});

/** A primary's queue with a clock the test sets, and how to read what it has logged. */
function makeQueue(options: { maxBuffered?: number } = {}) {
  const db = openHostDatabase(':memory:');
  const owner = pairDevice(db, 'owner-mac', 'owner');
  keepTestPrimaryRecord(db, { hostKey: TEST_HOST_KEY, owner });
  const clock = { nowMs: 10_000 };
  const queue = new OutsideChangeQueue({
    ...options,
    db,
    hostKey: TEST_HOST_KEY,
    nowMs: () => clock.nowMs,
    quietTimeMs: 5000,
  });
  onTestFinished(() => {
    queue.close();
    closeHostDatabase(db);
  });
  return { clock, logged: () => readLoggedEntries(db).map(({ change }) => change), queue };
}

describe('OutsideChangeQueue', () => {
  it('logs a file once nothing has changed it for the quiet time', () => {
    const { clock, logged, queue } = makeQueue();
    queue.record([{ file: FILE_V1, kind: 'add-file', path: 'Trips/video.mov' }]);
    clock.nowMs = 12_000;
    const grown = { after: FILE_V2, before: FILE_V1, changedRanges: null };
    queue.record([{ ...grown, kind: 'change-file', path: 'Trips/video.mov' }]);
    // Its quiet time began again, so it ends at 17,000.
    clock.nowMs = 16_999;
    queue.flushReady();
    expect(logged()).toEqual([]);
    expect(queue.bufferedCount).toBe(1);

    clock.nowMs = 17_000;
    queue.flushReady();
    expect(logged()).toEqual([{ file: FILE_V2, kind: 'add-file', path: 'Trips/video.mov' }]);
    expect(queue.bufferedCount).toBe(0);
  });

  it('logs what still waits when it closes, as nothing else would remember it', () => {
    const { logged, queue } = makeQueue();
    queue.record([{ kind: 'add-folder', path: 'Trips/New' }]);
    queue.close();
    expect(logged()).toEqual([{ kind: 'add-folder', path: 'Trips/New' }]);
  });

  it('logs the oldest changes early rather than hold more than its cap', () => {
    const { logged, queue } = makeQueue({ maxBuffered: 2 });
    queue.record(['A', 'B', 'C'].map((path) => ({ kind: 'add-folder', path })));
    expect(queue.bufferedCount).toBe(2);
    expect(logged()).toEqual([{ kind: 'add-folder', path: 'A' }]);
  });

  it('logs the changes in the same places as one Prism is about to log, and no others', () => {
    const { logged, queue } = makeQueue();
    const changes = ['Trips', 'Trips/Day 1', 'Trips/Day 1/Best', 'Trips/Day 2', 'Trips/Day 10'];
    queue.record(changes.map((path) => ({ kind: 'add-folder', path })));
    queue.logTouchedBy([
      {
        fromPath: 'Trips/Day 1',
        kind: 'move',
        target: { fileCount: 0, kind: 'folder' },
        toPath: 'Trips/First day',
      },
    ]);
    expect(logged()).toMatchObject([
      { path: 'Trips' },
      { path: 'Trips/Day 1' },
      { path: 'Trips/Day 1/Best' },
    ]);
    expect(queue.bufferedCount).toBe(2);
  });
});
