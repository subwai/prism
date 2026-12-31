import { HostEventBroadcaster } from '#library/event-broadcaster';
import { parsePreviewQueryParams } from '#library/preview-cache';
import { wantedAdjustments } from '#library/wanted-adjustments';
import { catchUpResultToWireResponse } from '#server/routes/change-page-wire';
import type { CatchUpPageResult } from '@prism/catalog';
import { entryThumbnailKey, listedThumbnailKey } from '@prism/media';
import {
  CatalogChangesResponseSchema,
  DEFAULT_PREVIEW_DIMENSION_PX,
  type HostEvent,
  MAX_PREVIEW_DIMENSION_PX,
  MIN_PREVIEW_DIMENSION_PX,
  parseProtocolMessage,
  type SyncEventSink,
} from '@prism/sync';
import { describe, expect, it, vi } from 'vitest';

function createMockEventSink(): {
  closeRemote: () => void;
  events: HostEvent[];
  sink: SyncEventSink;
} {
  const events: HostEvent[] = [];
  const closed = Promise.withResolvers<null>();
  let isClosed = false;
  const closeRemote = (): void => {
    if (!isClosed) {
      isClosed = true;
      closed.resolve(null);
    }
  };
  return {
    closeRemote,
    events,
    sink: {
      close: closeRemote,
      closed: closed.promise.then(() => {
        // Resolve as void once closed.
      }),
      send: (event: unknown) => {
        if (isClosed) {
          return Promise.reject(new Error('closed'));
        }
        events.push(event as HostEvent);
        return Promise.resolve();
      },
    },
  };
}

describe('host library helpers', () => {
  it('computes identical thumbnail keys to client screen-candidates formula', () => {
    const photoKey = entryThumbnailKey({
      id: '2026/Summer/beach.jpg',
      inode: '987654',
      modifiedMs: 1_700_000_000_000,
      size: 123_456,
    });
    expect(photoKey).toBe(
      listedThumbnailKey(
        {
          file: '2026/Summer/beach.jpg',
          inode: '987654',
          modifiedMs: 1_700_000_000_000,
          size: 123_456,
        },
        false,
      ),
    );

    const videoNoInode = entryThumbnailKey({
      id: 'clips/demo.mp4',
      inode: null,
      modifiedMs: 1_700_000_123_456,
      size: 9_000_000,
    });
    expect(videoNoInode).toBe(
      listedThumbnailKey(
        {
          file: 'clips/demo.mp4',
          inode: '0',
          modifiedMs: 1_700_000_123_456,
          size: 9_000_000,
        },
        true,
      ),
    );

    expect(
      entryThumbnailKey({ id: 'notes.txt', inode: '1', modifiedMs: 1000, size: 10 }),
    ).toBeNull();
    expect(
      entryThumbnailKey({ id: 'photo.jpg', inode: '1', modifiedMs: null, size: 10 }),
    ).toBeNull();
  });

  it('parses and clamps preview query parameters safely', () => {
    expect(parsePreviewQueryParams(new URLSearchParams())).toEqual({
      kind: 'ok',
      params: {
        format: 'webp',
        isFullSize: false,
        maxDimensionPx: DEFAULT_PREVIEW_DIMENSION_PX,
      },
    });
    expect(parsePreviewQueryParams(new URLSearchParams('full=1'))).toMatchObject({
      params: { isFullSize: true },
    });
    expect(parsePreviewQueryParams(new URLSearchParams('maxDimension=64&format=jpeg'))).toEqual({
      kind: 'ok',
      params: { format: 'jpeg', isFullSize: false, maxDimensionPx: MIN_PREVIEW_DIMENSION_PX },
    });
    expect(parsePreviewQueryParams(new URLSearchParams('maxDimensionPx=99999'))).toEqual({
      kind: 'ok',
      params: { format: 'webp', isFullSize: false, maxDimensionPx: MAX_PREVIEW_DIMENSION_PX },
    });
    expect(parsePreviewQueryParams(new URLSearchParams('format=bmp'))).toMatchObject({
      kind: 'invalid',
    });
    expect(parsePreviewQueryParams(new URLSearchParams('maxDimensionPx=-10'))).toMatchObject({
      kind: 'invalid',
    });
  });

  it('keeps nothing of an edited photo once its edits changed again', async () => {
    const adjustments = {
      hash: 'new',
      settings: { hasSettings: true, schemaVersion: 1 as const },
    };
    const library = { adjustmentsOf: vi.fn(() => Promise.resolve(adjustments)) };
    await expect(wantedAdjustments(library, 'a.jpg', null)).resolves.toBeNull();
    // Most photos have no edits, so they cost no look at the catalog.
    expect(library.adjustmentsOf).not.toHaveBeenCalled();
    await expect(wantedAdjustments(library, 'a.jpg', 'new')).resolves.toBe(adjustments);
    await expect(wantedAdjustments(library, 'a.jpg', 'old')).rejects.toThrow(/edits changed/u);
  });

  it('throttles catalog-changed pushes, coalesces detailsOnly, and cleans up disconnected sinks', async () => {
    vi.useFakeTimers();
    try {
      const broadcaster = new HostEventBroadcaster({
        catalogChangeThrottleMs: 100,
        heartbeatIntervalMs: 0,
      });

      const client = createMockEventSink();
      const subPromise = broadcaster.subscribe(client.sink);
      expect(broadcaster.connectedClients).toBe(1);

      // First notice fires immediately.
      broadcaster.notifyCatalogChanged({
        catalogEpoch: 'ep-1',
        detailsOnly: true,
        latestChangeNumber: 1,
        libraryId: 'lib-1',
      });
      expect(client.events).toHaveLength(1);
      expect(client.events[0]).toMatchObject({
        detailsOnly: true,
        kind: 'catalog-changed',
        latestChangeNumber: 1,
      });

      // Two notices within the throttle window coalesce into one; structural (detailsOnly: false) wins.
      vi.advanceTimersByTime(10);
      broadcaster.notifyCatalogChanged({
        catalogEpoch: 'ep-1',
        detailsOnly: true,
        latestChangeNumber: 2,
        libraryId: 'lib-1',
      });
      broadcaster.notifyCatalogChanged({
        catalogEpoch: 'ep-1',
        detailsOnly: false,
        latestChangeNumber: 3,
        libraryId: 'lib-1',
      });
      expect(client.events).toHaveLength(1);

      vi.advanceTimersByTime(90);
      expect(client.events).toHaveLength(2);
      expect(client.events[1]).toMatchObject({
        detailsOnly: false,
        kind: 'catalog-changed',
        latestChangeNumber: 3,
      });

      client.closeRemote();
      await subPromise;
      expect(broadcaster.connectedClients).toBe(0);
      broadcaster.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('maps CatchUpPageResult to schema-valid CatalogChangesResponse', () => {
    const requiresSnapshotResult: CatchUpPageResult = {
      currentChangeNumber: 55,
      epoch: 'epoch-2',
      kind: 'requiresSnapshot',
      minRetainedChangeNumber: 10,
      reason: 'tombstonesPruned',
      schemaVersion: 1,
    };
    const wireReset = parseProtocolMessage(
      CatalogChangesResponseSchema,
      catchUpResultToWireResponse({
        fromChangeNumber: 2,
        result: requiresSnapshotResult,
      }),
    );
    expect(wireReset.requiresSnapshot).toBe(true);
    expect(wireReset.requiresSnapshotReason).toBe('tombstonesPruned');
    expect(wireReset.minRetainedChangeNumber).toBe(10);

    const pageResult: CatchUpPageResult = {
      kind: 'page',
      page: {
        entries: [
          {
            accessedMs: 1000,
            approvalPercent: null,
            camera: 'Sony A7',
            changeNumber: 12,
            covers: null,
            createdMs: 1000,
            detailsOnly: 1,
            entry: 7,
            exif: '{}',
            exifRead: 1,
            grp: 1,
            hasEntries: null,
            hasSubfolders: null,
            inode: '99',
            kind: 1,
            lens: '35mm',
            likeCount: null,
            modifiedMs: 2000,
            name: 'sunset.jpg',
            nameFold: 'sunset.jpg',
            nameKey: 'sunset.jpg',
            parent: 1,
            rating: 5,
            size: 4096,
            takenMs: 1500,
            viewCount: null,
          },
        ],
        entryTags: [{ changeNumber: 12, entry: 7, tag: 'vacation' }],
        epoch: 'epoch-2',
        folderRatings: [{ changeNumber: 12, path: '2026', ratedMs: 2000, rating: 4 }],
        folders: [{ changeNumber: 11, entry: 2, folder: 1, key: '2026', path: '2026' }],
        hasMore: true,
        indexedFolders: [{ changeNumber: 11, directoryId: '2026' }],
        librarySummary: { changeNumber: 12, covers: '[7]', hasEntries: 1, hasSubfolders: 1 },
        nextCursor: { changeNumber: 12, entry: 7, section: 'entries' },
        removedRows: [
          {
            changeNumber: 12,
            entityKey: '99',
            entityKind: 'entry',
            id: 1,
            removedAt: 2000,
          },
        ],
        schemaVersion: 1,
        toChangeNumber: 12,
        totalEntries: 1,
      },
    };
    const wirePage = parseProtocolMessage(
      CatalogChangesResponseSchema,
      catchUpResultToWireResponse({
        fromChangeNumber: 10,
        latestChangeNumber: 15,
        minRetainedChangeNumber: 0,
        result: pageResult,
      }),
    );
    expect(wirePage.requiresSnapshot).toBe(false);
    expect(wirePage.entries[0]?.detailsOnly).toBe(true);
    expect(wirePage.entryTags).toEqual([{ changeNumber: 12, entry: 7, tag: 'vacation' }]);
    expect(wirePage.indexedFolders).toEqual([{ changeNumber: 11, directoryId: '2026' }]);
    expect(wirePage.librarySummary?.hasEntries).toBe(true);
    expect(wirePage.removed[0]?.table).toBe('entries');
    expect(wirePage.nextCursor).toEqual({ changeNumber: 12, entry: 7, section: 'entries' });
    expect(wirePage.latestChangeNumber).toBe(15);
  });
});
