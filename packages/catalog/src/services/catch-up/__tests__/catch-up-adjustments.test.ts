import { entry, openDatabase } from '#__tests__/fixtures';
import { catalogDatabase } from '#database/catalog-database';
import { ensureCatalogMeta } from '#repositories/catalog-meta';
import { entryAt } from '#repositories/entries/photo-entries';
import { entryAdjustmentsAt } from '#repositories/entry-adjustments';
import { registerLibrary } from '#repositories/libraries';
import { applyCatchUpPages } from '#services/catch-up/apply-changes';
import { readChangesSince } from '#services/catch-up/read-changes';
import type { CatchUpCursor, CatchUpPage } from '#services/catch-up/types';
import { writeCatalog } from '#services/writes/write-catalog';
import { Catalog } from '#threads/client';
import { emptyFilter } from '@prism/shared';
import { expect, onTestFinished, test } from 'vitest';

test('host catch-up syncs entry_adjustments across paged cursors and applies tombstones with triggers suppressed', () => {
  const hostRaw = openDatabase();
  const clientRaw = openDatabase();
  const hostDb = catalogDatabase(hostRaw);
  const clientDb = catalogDatabase(clientRaw);
  const hostLibrary = registerLibrary(hostDb, '/');
  const clientLibrary = registerLibrary(clientDb, '/');
  const hostMeta = ensureCatalogMeta(hostDb);

  writeCatalog(hostDb, hostLibrary, [
    {
      entries: [entry('Trips'), entry('Trips/a.cr3'), entry('Trips/b.cr3'), entry('Trips/c.cr3')],
      kind: 'list',
    },
  ]);

  function pullPages(sinceChangeNumber: number, limit: number): CatchUpPage[] {
    const pages: CatchUpPage[] = [];
    let cursor: CatchUpCursor | undefined;
    let upToChangeNumber: number | undefined;
    for (;;) {
      const result = readChangesSince(hostDb, hostLibrary, {
        cursor,
        expectedEpoch: hostMeta.epoch,
        limit,
        sinceChangeNumber,
        upToChangeNumber,
      });
      expect(result.kind).toBe('page');
      if (result.kind !== 'page') {
        throw new Error('Expected page result.');
      }
      pages.push(result.page);
      upToChangeNumber = result.page.toChangeNumber;
      if (!result.page.hasMore || !result.page.nextCursor) {
        break;
      }
      cursor = result.page.nextCursor;
    }
    return pages;
  }

  const baseApplied = applyCatchUpPages(clientDb, clientLibrary, pullPages(0, 100));

  writeCatalog(hostDb, hostLibrary, [
    {
      kind: 'upsertSidecars',
      sidecars: [
        {
          id: 'Trips/a.cr3',
          sidecarInode: '1',
          sidecarModifiedMs: 1000,
          sidecarName: 'a.xmp',
          sidecarSize: 100,
        },
        {
          id: 'Trips/b.cr3',
          sidecarInode: '2',
          sidecarModifiedMs: 1000,
          sidecarName: 'b.xmp',
          sidecarSize: 200,
        },
        {
          id: 'Trips/c.cr3',
          sidecarInode: '3',
          sidecarModifiedMs: 1000,
          sidecarName: 'c.xmp',
          sidecarSize: 300,
        },
      ],
    },
    {
      adjustments: [
        {
          adjustmentsHash: 'hash-a',
          adjustmentsJson: '{"schemaVersion":1,"crop":{"top":0.1}}',
          hasUnsupported: false,
          id: 'Trips/a.cr3',
          readState: 1,
          sidecarModifiedMs: 1000,
          sidecarSize: 100,
          source: 'sidecar',
        },
        {
          adjustmentsHash: 'hash-b',
          adjustmentsJson: '{"schemaVersion":1,"hasSettings":true}',
          hasUnsupported: true,
          id: 'Trips/b.cr3',
          readState: 1,
          sidecarModifiedMs: 1000,
          sidecarSize: 200,
          source: 'sidecar',
        },
        {
          adjustmentsHash: 'hash-c',
          adjustmentsJson: '{"schemaVersion":1,"hasSettings":true}',
          hasUnsupported: false,
          id: 'Trips/c.cr3',
          readState: 1,
          sidecarModifiedMs: 1000,
          sidecarSize: 300,
          source: 'sidecar',
        },
      ],
      kind: 'storeAdjustments',
    },
  ]);

  const adjPages = pullPages(baseApplied.toChangeNumber, 1);
  expect(adjPages.some((page) => page.nextCursor?.section === 'entryAdjustments')).toBe(true);
  const adjApplied = applyCatchUpPages(clientDb, clientLibrary, adjPages);
  // Adjustments-only updates stay details-only and never count as structural changes.
  expect(adjApplied.onlyDetails).toBe(true);
  expect(adjApplied.structuralRows).toBe(0);
  // The photos' thumbnails are other ones now, though.
  expect(adjApplied.editsChanged).toBe(true);

  expect(entryAt(clientDb, clientLibrary, 'Trips/a.cr3')?.adjustmentsHash).toBe('hash-a');
  expect(entryAdjustmentsAt(clientDb, clientLibrary, 'Trips/b.cr3')).toMatchObject({
    adjustmentsHash: 'hash-b',
    hasUnsupported: true,
    readState: 1,
    sidecarName: 'b.xmp',
    source: 'sidecar',
  });

  // Clear `a.cr3` sidecar (tombstone), re-create `b.cr3` after clearing (survives old tombstone),
  // and remove `c.cr3` entry altogether (cleans up orphaned `entry_adjustments` with triggers suppressed).
  writeCatalog(hostDb, hostLibrary, [
    { ids: ['Trips/a.cr3', 'Trips/b.cr3'], kind: 'clearSidecars' },
  ]);
  writeCatalog(hostDb, hostLibrary, [
    {
      kind: 'upsertSidecars',
      sidecars: [
        {
          id: 'Trips/b.cr3',
          sidecarInode: '22',
          sidecarModifiedMs: 2000,
          sidecarName: 'b.xmp',
          sidecarSize: 250,
        },
      ],
    },
    {
      adjustments: [
        {
          adjustmentsHash: 'hash-b2',
          adjustmentsJson: '{"schemaVersion":1,"v":2}',
          hasUnsupported: false,
          id: 'Trips/b.cr3',
          readState: 1,
          sidecarModifiedMs: 2000,
          sidecarSize: 250,
          source: 'sidecar',
        },
      ],
      kind: 'storeAdjustments',
    },
  ]);
  writeCatalog(hostDb, hostLibrary, [{ ids: ['Trips/c.cr3'], kind: 'remove' }]);

  applyCatchUpPages(clientDb, clientLibrary, pullPages(adjApplied.toChangeNumber, 2));

  expect(entryAdjustmentsAt(clientDb, clientLibrary, 'Trips/a.cr3')).toBeNull();
  expect(entryAt(clientDb, clientLibrary, 'Trips/a.cr3')?.adjustmentsHash).toBeUndefined();
  expect(entryAdjustmentsAt(clientDb, clientLibrary, 'Trips/b.cr3')).toMatchObject({
    adjustmentsHash: 'hash-b2',
    sidecarSize: 250,
  });
  expect(entryAt(clientDb, clientLibrary, 'Trips/c.cr3')).toBeNull();
  expect(clientRaw.prepare('SELECT count(*) AS total FROM entry_adjustments').get()).toEqual({
    total: 1,
  });
  expect(clientRaw.prepare('SELECT count(*) AS total FROM removed_rows').get()).toEqual({
    total: 0,
  });
});

test('Catalog client exposes adjustmentsHash on view rows, unreadAdjustments, and hidden-folder guards', async () => {
  const catalog = Catalog.inProcess(
    { index: ':memory:', kind: 'shared', ratings: ':memory:' },
    '/lib',
  );
  onTestFinished(() => catalog.close());

  catalog.write({
    entries: [entry('Private'), entry('Private/secret.cr3'), entry('Trips/a.cr3')],
    kind: 'list',
  });
  catalog.write({
    kind: 'upsertSidecars',
    sidecars: [
      {
        id: 'Private/secret.cr3',
        sidecarInode: '1',
        sidecarModifiedMs: 1000,
        sidecarName: 'secret.xmp',
        sidecarSize: 120,
      },
      {
        id: 'Trips/a.cr3',
        sidecarInode: '2',
        sidecarModifiedMs: 1000,
        sidecarName: 'a.xmp',
        sidecarSize: 150,
      },
    ],
  });

  const unread = await catalog.call('unreadAdjustments', 0, 10);
  expect(unread.map((item) => item.id)).toEqual(['Private/secret.cr3', 'Trips/a.cr3']);

  catalog.write({
    adjustments: [
      {
        adjustmentsHash: 'view-hash',
        adjustmentsJson: '{"schemaVersion":1,"hasSettings":true}',
        hasUnsupported: false,
        id: 'Trips/a.cr3',
        readState: 1,
        sidecarModifiedMs: 1000,
        sidecarSize: 150,
        source: 'sidecar',
      },
    ],
    kind: 'storeAdjustments',
  });
  await catalog.committed();

  const version = await catalog.call('openView', 'grid', {
    descending: false,
    directoryId: 'Trips',
    filter: emptyFilter(),
    recursive: false,
    search: '',
    show: 'all',
    sort: 'name',
    suggesting: false,
  });
  const rows = await catalog.call('viewRows', 'grid', version.version, 0, 10);
  expect(rows?.[0]).toMatchObject({ adjustmentsHash: 'view-hash', id: 'Trips/a.cr3' });

  const entryNumber = await catalog.call('entryNumber', 'Trips/a.cr3');
  expect(await catalog.call('entryAdjustmentsByNumber', entryNumber ?? 0)).toMatchObject({
    adjustmentsHash: 'view-hash',
    sidecarName: 'a.xmp',
  });

  await catalog.call('setExcludedFolders', ['Private']);
  expect(await catalog.call('entryAdjustmentsAt', 'Private/secret.cr3')).toBeNull();
  expect(await catalog.call('entryAdjustmentsAt', 'Trips/a.cr3')).toMatchObject({
    adjustmentsHash: 'view-hash',
  });
});
