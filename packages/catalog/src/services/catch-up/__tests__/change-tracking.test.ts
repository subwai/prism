import { details, entry, openDatabase } from '#__tests__/fixtures';
import { catalogDatabase } from '#database/catalog-database';
import { readCatalogMeta, rotateEpoch } from '#repositories/catalog-meta';
import { registerLibrary } from '#repositories/libraries';
import { TOMBSTONE_RETENTION_MS } from '#repositories/removed-rows';
import { pruneRemovedRows } from '#services/catch-up/prune-tombstones';
import { readChangesSince } from '#services/catch-up/read-changes';
import type { CatchUpCursor } from '#services/catch-up/types';
import { rateStored, type StoredRatings } from '#services/ratings/stored-ratings';
import { moveInCatalog } from '#services/writes/moves';
import { writeCatalog } from '#services/writes/write-catalog';
import { expect, test, vi } from 'vitest';

function openStandalone() {
  const database = openDatabase();
  const db = catalogDatabase(database);
  const library = registerLibrary(db, '/');
  const stored: StoredRatings = { db, kind: 'embedded', library };
  return { database, db, library, stored };
}

test('unchanged re-lists, launch checks, weekly full reads, and identical details stamp nothing', () => {
  const { db, library, stored } = openStandalone();
  const folderTimes = { changedMs: 100, inode: '10', modifiedMs: 100 };

  writeCatalog(db, library, [
    { entries: [entry('Trips'), entry('Trips/a.jpg')], kind: 'list' },
    { folderId: 'Trips', kind: 'markIndexed' },
  ]);
  const afterInitial = readCatalogMeta(db)?.changeNumber ?? 0;
  expect(afterInitial).toBe(1);

  // Re-listing identical entries stamps nothing.
  writeCatalog(db, library, [
    { entries: [entry('Trips'), entry('Trips/a.jpg')], kind: 'list' },
    { folderId: 'Trips', kind: 'markIndexed' },
  ]);
  expect(readCatalogMeta(db)?.changeNumber).toBe(afterInitial);

  // Weekly full read and folder-times / readMs bookkeeping stamp nothing.
  writeCatalog(db, library, [
    { at: 1000, kind: 'startFullRead' },
    { folderId: 'Trips', kind: 'folder-times', readMs: 1000, times: folderTimes },
    { at: 2000, kind: 'finishFullRead' },
  ]);
  expect(readCatalogMeta(db)?.changeNumber).toBe(afterInitial);

  // Storing details + site counts + tags stamps once; storing identical details stamps nothing.
  const exif = {
    camera: 'Sony A7',
    rating: 4 as const,
    siteCounts: { approvalPercent: 95, countedMs: 1000, likeCount: 120, viewCount: 500 },
    tags: ['beach', 'sunset'],
  };
  writeCatalog(db, library, [{ details: [details('Trips/a.jpg', exif)], kind: 'storeDetails' }]);
  const afterDetails = readCatalogMeta(db)?.changeNumber ?? 0;
  expect(afterDetails).toBe(afterInitial + 1);

  writeCatalog(db, library, [{ details: [details('Trips/a.jpg', exif)], kind: 'storeDetails' }]);
  expect(readCatalogMeta(db)?.changeNumber).toBe(afterDetails);

  // Rating a folder stamps once; re-rating to the same star stamps nothing.
  rateStored(stored, 'Trips', 5);
  const afterRate = readCatalogMeta(db)?.changeNumber ?? 0;
  expect(afterRate).toBe(afterDetails + 1);

  rateStored(stored, 'Trips', 5);
  expect(readCatalogMeta(db)?.changeNumber).toBe(afterRate);
});

test('deletions record tombstones, 90-day pruning updates minRetainedChangeNumber, and epoch rotates', () => {
  const { database, db, library, stored } = openStandalone();

  writeCatalog(db, library, [
    { entries: [entry('Trips'), entry('Trips/a.jpg'), entry('Trips/b.jpg')], kind: 'list' },
    {
      details: [
        details('Trips/a.jpg', { tags: ['keep', 'drop'] }),
        details('Trips/b.jpg', { tags: ['gone'] }),
      ],
      kind: 'storeDetails',
    },
  ]);
  rateStored(stored, 'Trips', 4);
  const beforeRemovals = readCatalogMeta(db)?.changeNumber ?? 0;

  // Removing one tag from an existing entry records an `entry_tag` tombstone without re-stamping `keep`.
  writeCatalog(db, library, [
    { details: [details('Trips/a.jpg', { tags: ['keep'] })], kind: 'storeDetails' },
  ]);
  // Removing `Trips/b.jpg` records an `entry` tombstone (and no redundant `entry_tag` tombstone).
  writeCatalog(db, library, [{ ids: ['Trips/b.jpg'], kind: 'remove' }]);
  // Removing the folder rating records a `folder_rating` tombstone.
  rateStored(stored, 'Trips', null);
  // Moving `Trips` to `Travel` moves folder and records updated folder row.
  moveInCatalog(db, library, 'Trips', 'Travel');

  const meta = readCatalogMeta(db);
  expect(meta?.changeNumber).toBeGreaterThan(beforeRemovals);

  const pageResult = readChangesSince(db, library, {
    expectedEpoch: meta?.epoch,
    sinceChangeNumber: beforeRemovals,
  });
  expect(pageResult.kind).toBe('page');
  if (pageResult.kind !== 'page') {
    throw new Error('Expected page result.');
  }
  const kinds = pageResult.page.removedRows.map((row) => row.entityKind);
  expect(kinds).toContain('entry_tag');
  expect(kinds).toContain('entry');
  expect(kinds).toContain('folder_rating');
  // Only the removed tag on `a.jpg` was tombstoned, not `b.jpg`'s tag.
  expect(pageResult.page.removedRows.filter((row) => row.entityKind === 'entry_tag')).toHaveLength(
    1,
  );

  // Backdate the oldest tombstone to 91 days ago and prune.
  const now = Date.now();
  const [oldest] = pageResult.page.removedRows;
  expect(oldest).toBeDefined();
  database
    .prepare('UPDATE removed_rows SET removed_at = ? WHERE id = ?')
    .run(now - TOMBSTONE_RETENTION_MS - 1000, oldest?.id ?? 0);

  const pruned = pruneRemovedRows(db, { nowMs: now });
  expect(pruned.pruned).toBe(1);
  expect(pruned.minRetainedChangeNumber).toBe(oldest?.changeNumber);

  // A client older than `minRetainedChangeNumber` is told to take a fresh snapshot.
  const staleClient = readChangesSince(db, library, {
    expectedEpoch: meta?.epoch,
    sinceChangeNumber: beforeRemovals,
  });
  expect(staleClient).toMatchObject({ kind: 'requiresSnapshot', reason: 'tombstonesPruned' });

  // A client at `minRetainedChangeNumber` can still catch up incrementally.
  const recentClient = readChangesSince(db, library, {
    expectedEpoch: meta?.epoch,
    sinceChangeNumber: pruned.minRetainedChangeNumber,
  });
  expect(recentClient.kind).toBe('page');

  // Rotating epoch forces all clients with the old epoch to take a fresh snapshot.
  const rotated = rotateEpoch(db);
  expect(rotated.epoch).not.toBe(meta?.epoch);
  const wrongEpoch = readChangesSince(db, library, {
    expectedEpoch: meta?.epoch,
    sinceChangeNumber: rotated.changeNumber,
  });
  expect(wrongEpoch).toMatchObject({ kind: 'requiresSnapshot', reason: 'epochChanged' });
});

test('readChangesSince counts entries only on page 1 and skips countEntries on continuation pages', () => {
  const { database, db, library } = openStandalone();
  const photos = Array.from({ length: 8 }, (_unused, index) => entry(`Trips/p-${index}.jpg`));
  writeCatalog(db, library, [{ entries: [entry('Trips'), ...photos], kind: 'list' }]);
  const meta = readCatalogMeta(db);
  if (!meta) {
    throw new Error('Expected catalog_meta row.');
  }

  // Baseline unpaged read for comparison.
  const fullResult = readChangesSince(db, library, {
    expectedEpoch: meta.epoch,
    limit: 100,
    sinceChangeNumber: 0,
  });
  expect(fullResult.kind).toBe('page');
  if (fullResult.kind !== 'page') {
    throw new Error('Expected page result.');
  }

  const preparedSql: string[] = [];
  const prepare = database.prepare.bind(database);
  const spy = vi.spyOn(database, 'prepare').mockImplementation((text) => {
    preparedSql.push(text);
    return prepare(text);
  });

  try {
    const pagedFolders: number[] = [];
    const pagedEntries: number[] = [];
    let cursor: CatchUpCursor | undefined;
    let upToChangeNumber: number | undefined;
    let pageNumber = 0;

    for (;;) {
      preparedSql.length = 0;
      const result = readChangesSince(db, library, {
        cursor,
        expectedEpoch: meta.epoch,
        limit: 3,
        sinceChangeNumber: 0,
        upToChangeNumber,
      });
      expect(result.kind).toBe('page');
      if (result.kind !== 'page') {
        throw new Error('Expected page result.');
      }
      pageNumber += 1;
      const countQueries = preparedSql.filter(
        (text) => /select\s+count\(\*\)/iu.test(text) && /\bentries\b/iu.test(text),
      );

      if (pageNumber === 1) {
        expect(result.page.totalEntries).toBe(9);
        expect(countQueries).toHaveLength(1);
      } else {
        expect(result.page.totalEntries).toBe(0);
        expect(result.page.librarySummary).toBeNull();
        expect(countQueries).toHaveLength(0);
      }

      pagedFolders.push(...result.page.folders.map((row) => row.folder));
      pagedEntries.push(...result.page.entries.map((row) => row.entry));
      upToChangeNumber = result.page.toChangeNumber;
      if (!result.page.hasMore || !result.page.nextCursor) {
        break;
      }
      cursor = result.page.nextCursor;
    }

    expect(pageNumber).toBeGreaterThanOrEqual(4);
    expect(pagedFolders).toEqual(fullResult.page.folders.map((row) => row.folder));
    expect(pagedEntries).toEqual(fullResult.page.entries.map((row) => row.entry));
  } finally {
    spy.mockRestore();
  }
});
