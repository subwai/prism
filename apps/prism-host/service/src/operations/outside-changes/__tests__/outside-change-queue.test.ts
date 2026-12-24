import { closeHostDatabase, openHostDatabase } from '#database/open';
import {
  coalesceOutsideChange,
  OutsideChangeQueue,
  type OutsidePendingChange,
} from '#operations/outside-changes/outside-change-queue';
import { decodePendingOperation } from '#operations/pending-change';
import {
  countPendingOperations,
  deletePendingOperation,
  findNextReadyPendingOperation,
} from '#repositories/pending-operations';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

const FILE_V1 = { modifiedTimeMs: 1000, sizeBytes: 100 };
const FILE_V2 = { modifiedTimeMs: 2000, sizeBytes: 500 };

describe('coalescing outside changes inside the quiet window', () => {
  it('merges a growing file copy into one file-added at the latest size', () => {
    const added: OutsidePendingChange = { file: FILE_V1, kind: 'file-added', path: 'Trips/a.mov' };
    const grown: OutsidePendingChange = {
      after: FILE_V2,
      before: FILE_V1,
      kind: 'file-written',
      path: 'Trips/a.mov',
    };
    expect(coalesceOutsideChange(added, grown)).toEqual({
      change: { file: FILE_V2, kind: 'file-added', path: 'Trips/a.mov' },
      kind: 'replace',
    });
  });

  it('drops temp files or empty folders created and deleted inside the quiet window', () => {
    expect(
      coalesceOutsideChange(
        { file: FILE_V1, kind: 'file-added', path: 'Trips/tmp.jpg' },
        { kind: 'deleted', path: 'Trips/tmp.jpg', target: { file: FILE_V1, kind: 'file' } },
      ),
    ).toEqual({ kind: 'drop' });

    expect(
      coalesceOutsideChange(
        { kind: 'folder-added', path: 'Trips/Empty' },
        { kind: 'deleted', path: 'Trips/Empty', target: { fileCount: 0, kind: 'folder' } },
      ),
    ).toEqual({ kind: 'drop' });
  });

  it('keeps the original before-state across repeated writes and turns delete+add into a write', () => {
    const write1: OutsidePendingChange = {
      after: FILE_V1,
      before: { modifiedTimeMs: 500, sizeBytes: 50 },
      kind: 'file-written',
      path: 'Trips/a.jpg',
    };
    const write2: OutsidePendingChange = {
      after: FILE_V2,
      before: FILE_V1,
      kind: 'file-written',
      path: 'Trips/a.jpg',
    };
    expect(coalesceOutsideChange(write1, write2)).toEqual({
      change: {
        after: FILE_V2,
        before: { modifiedTimeMs: 500, sizeBytes: 50 },
        kind: 'file-written',
        path: 'Trips/a.jpg',
      },
      kind: 'replace',
    });

    // Save-via-delete-and-recreate (common in photo editors) merges into one file-written.
    const deleted: OutsidePendingChange = {
      kind: 'deleted',
      path: 'Trips/a.jpg',
      target: { file: FILE_V1, kind: 'file' },
    };
    const recreated: OutsidePendingChange = {
      file: FILE_V2,
      kind: 'file-added',
      path: 'Trips/a.jpg',
    };
    expect(coalesceOutsideChange(deleted, recreated)).toEqual({
      change: { after: FILE_V2, before: FILE_V1, kind: 'file-written', path: 'Trips/a.jpg' },
      kind: 'replace',
    });
  });
});

describe('OutsideChangeQueue', () => {
  it('holds changes for quietTimeMs, coalesces bursts, and persists remaining entries on close', () => {
    const db = openHostDatabase(':memory:');
    onTestFinished(() => closeHostDatabase(db));
    let now = 10_000;
    const onFlushed = vi.fn();
    const queue = new OutsideChangeQueue({
      db,
      nowMs: () => now,
      onFlushed,
      quietTimeMs: 5000,
    });

    queue.record([{ file: FILE_V1, kind: 'file-added', path: 'Trips/video.mov' }]);
    now = 12_000;
    queue.record([
      { after: FILE_V2, before: FILE_V1, kind: 'file-written', path: 'Trips/video.mov' },
    ]);
    // Still inside the reset 5 s quiet window (ready at 17_000).
    queue.flushReady();
    expect(countPendingOperations(db)).toBe(0);
    expect(queue.bufferedCount).toBe(1);

    now = 17_000;
    queue.flushReady();
    expect(queue.bufferedCount).toBe(0);
    expect(onFlushed).toHaveBeenCalledTimes(1);
    const pending = findNextReadyPendingOperation(db, now);
    expect(pending).not.toBeNull();
    if (pending) {
      expect(decodePendingOperation(pending.changeJson)).toEqual({
        change: { file: FILE_V2, kind: 'file-added', path: 'Trips/video.mov' },
        source: 'outside',
      });
      deletePendingOperation(db, pending.id);
    }

    // Buffered changes still waiting at shutdown are persisted with their future readyAtMs.
    queue.record([{ kind: 'folder-added', path: 'Trips/New' }]);
    queue.close();
    expect(countPendingOperations(db)).toBe(1);
    expect(findNextReadyPendingOperation(db, now)).toBeNull();
    expect(findNextReadyPendingOperation(db, now + 5000)).not.toBeNull();
  });

  it('caps in-memory buffer size by flushing oldest entries to pending_operations', () => {
    const db = openHostDatabase(':memory:');
    onTestFinished(() => closeHostDatabase(db));
    const now = 10_000;
    const queue = new OutsideChangeQueue({
      db,
      maxBuffered: 2,
      nowMs: () => now,
      onFlushed: () => null,
      quietTimeMs: 5000,
    });
    onTestFinished(() => queue.close());

    queue.record([
      { kind: 'folder-added', path: 'A' },
      { kind: 'folder-added', path: 'B' },
      { kind: 'folder-added', path: 'C' },
    ]);
    expect(queue.bufferedCount).toBe(2);
    expect(countPendingOperations(db)).toBe(1);
  });
});
