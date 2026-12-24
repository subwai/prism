import { parseHostWorkerConfig } from '#photos/host-config';
import {
  type AffectedTreeFolders,
  recordAffectedFolders,
  toCatchUpPageResult,
} from '#photos/host-worker/change-page-adapter';
import { describe, expect, it } from 'vitest';

describe('host-worker config parsing and change page adaptation', () => {
  it('refuses an incomplete launch config, and tracks removed folders', () => {
    expect(() => parseHostWorkerConfig({ hostId: '' })).toThrow();

    const affected: AffectedTreeFolders = {
      folders: new Set(),
      hasRemovedFolders: false,
      tiles: new Set(),
    };
    recordAffectedFolders(
      {
        catalogEpoch: 'epoch-1',
        entries: [],
        folderRatings: [],
        folders: [],
        formatVersion: 1,
        fromChangeNumber: 1,
        hasMore: false,
        latestChangeNumber: 2,
        removed: [{ changeNumber: 2, removedMs: 1000, rowId: '42', table: 'folders' }],
        requiresSnapshot: false,
        toChangeNumber: 2,
      },
      affected,
    );
    expect(affected.hasRemovedFolders).toBe(true);

    const adapted = toCatchUpPageResult(
      {
        catalogEpoch: 'epoch-2',
        entries: [],
        folderRatings: [],
        folders: [],
        formatVersion: 1,
        fromChangeNumber: 5,
        hasMore: false,
        latestChangeNumber: 9,
        removed: [],
        requiresSnapshot: true,
        toChangeNumber: 9,
      },
      'epoch-1',
    );
    expect(adapted).toMatchObject({ kind: 'requiresSnapshot', reason: 'epochChanged' });
  });
});
