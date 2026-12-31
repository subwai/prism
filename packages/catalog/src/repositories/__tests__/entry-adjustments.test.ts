import { entry, openCatalog, openDatabase } from '#__tests__/fixtures';
import { explainPlans } from '#__tests__/query-plans';
import { catalogDatabase } from '#database/catalog-database';
import { ensureCatalogMeta, readCatalogMeta } from '#repositories/catalog-meta';
import { catalogEntriesIn, entryNumberOf } from '#repositories/entries/entries';
import { findCatalogEntryByNumber } from '#repositories/entries/lookup-entries';
import { entryAt } from '#repositories/entries/photo-entries';
import {
  entryAdjustmentsAt,
  entryAdjustmentsByNumber,
  sidecarsInFolder,
  unreadAdjustmentsAfter,
} from '#repositories/entry-adjustments';
import { registerLibrary } from '#repositories/libraries';
import { removeLibrary } from '#services/writes/remove-library';
import { writeCatalog } from '#services/writes/write-catalog';
import { expect, test } from 'vitest';

function sidecar(id: string, sidecarName: string, size = 400, modifiedMs = 1000, inode = '101') {
  return {
    id,
    sidecarInode: inode,
    sidecarModifiedMs: modifiedMs,
    sidecarName,
    sidecarSize: size,
  };
}

test('entry-adjustments queries use their named indexes with no temp B-tree', () => {
  const database = openDatabase();
  const { db, library, write } = openCatalog('/library', database);
  write([
    { entries: [entry('Trips'), entry('Trips/a.cr3'), entry('Trips/b.cr3')], kind: 'list' },
    { kind: 'upsertSidecars', sidecars: [sidecar('Trips/a.cr3', 'a.xmp', 512)] },
  ]);
  const entryA = entryNumberOf(db, library, 'Trips/a.cr3') ?? 0;

  const unreadPlans = explainPlans(database, () => {
    unreadAdjustmentsAfter(db, library, 0, 50);
  });
  expect(unreadPlans).toHaveLength(1);
  expect(unreadPlans[0]).toMatch(
    /SEARCH entry_adjustments USING INDEX entry_adjustments_unread \(library=\? AND entry>\?\)/u,
  );
  expect(unreadPlans[0]).not.toMatch(/TEMP B-TREE FOR ORDER BY/u);

  const atPlans = explainPlans(database, () => {
    entryAdjustmentsAt(db, library, 'Trips/a.cr3');
  });
  expect(atPlans).toHaveLength(1);
  expect(atPlans[0]).toMatch(/USING (?:COVERING )?INDEX folders_path/u);
  expect(atPlans[0]).toMatch(/USING (?:COVERING )?INDEX entries_name/u);
  expect(atPlans[0]).toMatch(/SEARCH entry_adjustments USING INTEGER PRIMARY KEY \(rowid=\?\)/u);

  const byNumberPlans = explainPlans(database, () => {
    entryAdjustmentsByNumber(db, entryA);
  });
  expect(byNumberPlans).toHaveLength(1);
  expect(byNumberPlans[0]).toMatch(
    /SEARCH entry_adjustments USING INTEGER PRIMARY KEY \(rowid=\?\)/u,
  );

  const folderPlans = explainPlans(database, () => {
    sidecarsInFolder(db, library, 'Trips');
  });
  expect(folderPlans).toHaveLength(1);
  expect(folderPlans[0]).toMatch(/USING (?:COVERING )?INDEX folders_path/u);
  expect(folderPlans[0]).toMatch(/USING (?:COVERING )?INDEX entries_parent/u);
  expect(folderPlans[0]).toMatch(
    /SEARCH entry_adjustments USING INTEGER PRIMARY KEY \(rowid=\?\)/u,
  );
  expect(folderPlans[0]).not.toMatch(/TEMP B-TREE/u);
});

test('sidecar upsert, unread batching, parsed adjustments, and staleness guard round-trip cleanly', () => {
  const database = openDatabase();
  const db = catalogDatabase(database);
  const library = registerLibrary(db, '/');
  ensureCatalogMeta(db);

  writeCatalog(db, library, [{ entries: [entry('Trips'), entry('Trips/a.cr3')], kind: 'list' }]);
  const entryA = entryNumberOf(db, library, 'Trips/a.cr3') ?? 0;

  // Unedited entries omit `adjustmentsHash` so existing callers and thumbnails see no change.
  expect(entryAt(db, library, 'Trips/a.cr3')?.adjustmentsHash).toBeUndefined();
  expect(catalogEntriesIn(db, library, 'Trips').every((row) => !('adjustmentsHash' in row))).toBe(
    true,
  );
  expect(findCatalogEntryByNumber(db, entryA)?.adjustmentsHash).toBeUndefined();

  // Upserting sidecar metadata marks `read_state = 0` and advances `change_number` without view churn.
  const firstUpsert = writeCatalog(db, library, [
    { kind: 'upsertSidecars', sidecars: [sidecar('Trips/a.cr3', 'a.xmp')] },
  ]);
  expect(firstUpsert.changed).toBe(false);
  const afterUpsert = readCatalogMeta(db)?.changeNumber ?? 0;
  expect(afterUpsert).toBeGreaterThan(1);

  // Re-upserting identical sidecar metadata stamps nothing.
  writeCatalog(db, library, [
    { kind: 'upsertSidecars', sidecars: [sidecar('Trips/a.cr3', 'a.xmp')] },
  ]);
  expect(readCatalogMeta(db)?.changeNumber).toBe(afterUpsert);
  expect(unreadAdjustmentsAfter(db, library, 0, 10)).toEqual([
    {
      entry: entryA,
      id: 'Trips/a.cr3',
      sidecarInode: '101',
      sidecarModifiedMs: 1000,
      sidecarName: 'a.xmp',
      sidecarSize: 400,
      source: 'sidecar',
    },
  ]);

  // Storing parsed adjustments updates `entry_adjustments` and `entries.adjustments_hash` together.
  const parsed = {
    adjustmentsHash: 'hash-v1',
    adjustmentsJson: '{"schemaVersion":1,"hasSettings":true}',
    hasUnsupported: true,
    id: 'Trips/a.cr3',
    readState: 1 as const,
    sidecarModifiedMs: 1000,
    sidecarSize: 400,
    source: 'sidecar' as const,
  };
  const stored = writeCatalog(db, library, [{ adjustments: [parsed], kind: 'storeAdjustments' }]);
  expect(stored.changed).toBe(true);
  expect(stored.onlyDetails).toBe(true);
  const afterStore = readCatalogMeta(db)?.changeNumber ?? 0;
  expect(unreadAdjustmentsAfter(db, library, 0, 10)).toEqual([]);
  expect(entryAt(db, library, 'Trips/a.cr3')?.adjustmentsHash).toBe('hash-v1');
  expect(findCatalogEntryByNumber(db, entryA)?.adjustmentsHash).toBe('hash-v1');
  expect(entryAdjustmentsAt(db, library, 'Trips/a.cr3')).toEqual({
    adjustmentsHash: 'hash-v1',
    adjustmentsJson: '{"schemaVersion":1,"hasSettings":true}',
    entry: entryA,
    hasUnsupported: true,
    readState: 1,
    sidecarInode: '101',
    sidecarModifiedMs: 1000,
    sidecarName: 'a.xmp',
    sidecarSize: 400,
    source: 'sidecar',
  });

  // Storing identical parsed adjustments stamps nothing.
  writeCatalog(db, library, [{ adjustments: [parsed], kind: 'storeAdjustments' }]);
  expect(readCatalogMeta(db)?.changeNumber).toBe(afterStore);

  // Inode-only change keeps `read_state = 1`; size/modifiedMs change resets `read_state = 0`.
  writeCatalog(db, library, [
    { kind: 'upsertSidecars', sidecars: [sidecar('Trips/a.cr3', 'a.xmp', 400, 1000, '202')] },
  ]);
  expect(entryAdjustmentsByNumber(db, entryA)?.readState).toBe(1);
  writeCatalog(db, library, [
    { kind: 'upsertSidecars', sidecars: [sidecar('Trips/a.cr3', 'a.xmp', 450, 2000, '202')] },
  ]);
  expect(entryAdjustmentsByNumber(db, entryA)?.readState).toBe(0);

  // Stale parsed write (matching old sidecar size/time) is ignored.
  const staleChange = readCatalogMeta(db)?.changeNumber ?? 0;
  writeCatalog(db, library, [
    { adjustments: [{ ...parsed, adjustmentsHash: 'stale' }], kind: 'storeAdjustments' },
  ]);
  expect(readCatalogMeta(db)?.changeNumber).toBe(staleChange);
  expect(entryAdjustmentsByNumber(db, entryA)?.readState).toBe(0);

  // Marking unreadable (`readState: 2`) clears `entries.adjustments_hash`.
  writeCatalog(db, library, [
    {
      adjustments: [
        {
          adjustmentsHash: null,
          adjustmentsJson: null,
          hasUnsupported: false,
          id: 'Trips/a.cr3',
          readState: 2,
          sidecarModifiedMs: 2000,
          sidecarSize: 450,
          source: 'sidecar',
        },
      ],
      kind: 'storeAdjustments',
    },
  ]);
  expect(entryAdjustmentsByNumber(db, entryA)?.readState).toBe(2);
  expect(entryAt(db, library, 'Trips/a.cr3')?.adjustmentsHash).toBeUndefined();
});

test('embedded adjustments, clearSidecars tombstones, entry cascade, and removeLibrary work cleanly', () => {
  const database = openDatabase();
  const db = catalogDatabase(database);
  const library = registerLibrary(db, '/');
  ensureCatalogMeta(db);

  writeCatalog(db, library, [
    {
      entries: [entry('Trips'), entry('Trips/a.cr3'), entry('Trips/b.jpg'), entry('Trips/c.dng')],
      kind: 'list',
    },
    { kind: 'upsertSidecars', sidecars: [sidecar('Trips/a.cr3', 'a.xmp')] },
    {
      adjustments: [
        {
          adjustmentsHash: 'emb-hash',
          adjustmentsJson: '{"schemaVersion":1,"hasSettings":true}',
          hasUnsupported: false,
          id: 'Trips/b.jpg',
          readState: 1,
          source: 'embedded',
        },
        {
          adjustmentsHash: 'ignored-emb',
          adjustmentsJson: '{}',
          hasUnsupported: false,
          id: 'Trips/a.cr3',
          readState: 1,
          source: 'embedded',
        },
        {
          adjustmentsHash: 'c-hash',
          adjustmentsJson: '{}',
          hasUnsupported: false,
          id: 'Trips/c.dng',
          readState: 1,
          source: 'embedded',
        },
      ],
      kind: 'storeAdjustments',
    },
  ]);
  const entryA = entryNumberOf(db, library, 'Trips/a.cr3') ?? 0;
  const entryB = entryNumberOf(db, library, 'Trips/b.jpg') ?? 0;

  expect(entryAt(db, library, 'Trips/b.jpg')?.adjustmentsHash).toBe('emb-hash');
  expect(entryAdjustmentsByNumber(db, entryB)?.source).toBe('embedded');
  // Embedded write never clobbers an existing sidecar row.
  expect(entryAdjustmentsByNumber(db, entryA)?.source).toBe('sidecar');
  // `sidecarsInFolder` lists only `'sidecar'` rows in that folder, omitting `'embedded'` rows.
  expect(sidecarsInFolder(db, library, 'Trips')).toEqual([sidecar('Trips/a.cr3', 'a.xmp')]);
  expect(sidecarsInFolder(db, library, '.')).toEqual([]);

  // Clearing adjustments deletes the row, resets `entries.adjustments_hash`, and records a tombstone.
  writeCatalog(db, library, [{ ids: ['Trips/b.jpg'], kind: 'clearSidecars' }]);
  expect(entryAdjustmentsByNumber(db, entryB)).toBeNull();
  expect(entryAt(db, library, 'Trips/b.jpg')?.adjustmentsHash).toBeUndefined();
  expect(
    database
      .prepare(
        "SELECT entity_kind, entity_key FROM removed_rows WHERE entity_kind = 'entry_adjustment'",
      )
      .all(),
  ).toEqual([{ entity_key: String(entryB), entity_kind: 'entry_adjustment' }]);

  // Deleting an entry cascades to `entry_adjustments` without an extra `entry_adjustment` tombstone.
  writeCatalog(db, library, [{ ids: ['Trips/a.cr3'], kind: 'remove' }]);
  expect(entryAdjustmentsByNumber(db, entryA)).toBeNull();
  expect(
    database
      .prepare(
        "SELECT entity_key FROM removed_rows WHERE entity_kind = 'entry_adjustment' AND entity_key = ?",
      )
      .all(String(entryA)),
  ).toEqual([]);

  // Removing a library deletes its `entry_adjustments` rows cleanly.
  removeLibrary(db, library);
  expect(database.prepare('SELECT count(*) AS total FROM entry_adjustments').get()).toEqual({
    total: 0,
  });
});
