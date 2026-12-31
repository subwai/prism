import { beforeFolders, FOLDERS, indexBefore, MIGRATIONS } from '#__tests__/before-folders';
import { explainPlans } from '#__tests__/query-plans';
import { catalogDatabase } from '#database/catalog-database';
import { migrateIndex } from '#database/migrate';
import { openIndexToWrite, prepareIndex } from '#database/photo-index/open';
import { scopeOrder } from '#repositories/entries/scope-orders';
import { countStructuralEntryChangesSince } from '#repositories/entries/sync-entries';
import { nameFold, nameKey } from '#repositories/queries/codes';
import { NewerDatabaseError } from '@prism/shared/sqlite';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, onTestFinished, test, vi } from 'vitest';

/** The migrations from the folders' migration on, which an index before it then applies. */
const SINCE_FOLDERS = MIGRATIONS.map(({ name }) => name).filter((name) => name >= FOLDERS);

async function indexFile() {
  const directory = await mkdtemp(path.join(tmpdir(), 'index-migrations-'));
  onTestFinished(() => rm(directory, { force: true, recursive: true }));
  return path.join(directory, 'photo-index.db');
}

function migrationsOf(database: DatabaseSync) {
  const rows = database.prepare('SELECT name FROM __drizzle_migrations ORDER BY id').all();
  return rows.map((row) => String(row.name));
}

test('a new index has every migration, and opening it again applies none', async () => {
  const file = await indexFile();
  const first = openIndexToWrite(file);
  const applied = migrationsOf(first);
  expect(applied.length).toBeGreaterThan(0);
  expect(applied.at(-1)).toMatch(/^\d{14}_/u);
  first.close();
  const again = openIndexToWrite(file);
  onTestFinished(() => again.close());
  expect(migrationsOf(again)).toEqual(applied);
});

test('an index that cannot be read starts afresh', async () => {
  const file = await indexFile();
  await writeFile(file, 'not a database, but long enough to look like a damaged one');
  expect(prepareIndex(file)).toBe(file);
  const database = openIndexToWrite(file);
  onTestFinished(() => database.close());
  expect(migrationsOf(database).length).toBeGreaterThan(0);
});

test('an index a newer build migrated is left for that build', async () => {
  const file = await indexFile();
  const database = openIndexToWrite(file);
  database
    .prepare('INSERT INTO __drizzle_migrations (hash, created_at, name) VALUES (?, ?, ?)')
    .run('', Date.now(), '29991231000000_from-the-future');
  database.close();
  // Closed before the folder goes: Windows can't delete a file a connection still has open.
  const newer = new DatabaseSync(file);
  expect(() => migrateIndex(newer)).toThrow(NewerDatabaseError);
  newer.close();

  const before = await stat(file);
  vi.spyOn(process, 'emitWarning').mockImplementation(() => null);
  // This session keeps its index in memory instead, and the file stays as it was.
  expect(prepareIndex(file)).toBe(':memory:');
  expect((await stat(file)).ino).toBe(before.ino);
});

test('a library sorted by name or date taken reads straight from its index', () => {
  const database = openIndexToWrite(':memory:');
  onTestFinished(() => database.close());
  const plans: string[] = [];
  const prepare = database.prepare.bind(database);
  vi.spyOn(database, 'prepare').mockImplementation((text) => {
    if (text.includes('json_group_array')) {
      plans.push(
        prepare(`EXPLAIN QUERY PLAN ${text}`)
          .all(1)
          .map((row) => String(row.detail))
          .join('\n'),
      );
    }
    return prepare(text);
  });
  const db = catalogDatabase(database);
  for (const sort of ['name', 'taken'] as const) {
    scopeOrder(db, 1, { directoryId: '.', recursive: true }, sort);
  }
  expect(plans.length).toBeGreaterThanOrEqual(2);
  for (const plan of plans) {
    expect(plan).toMatch(/USING (?:COVERING )?INDEX (?:folders_key|entries_taken)/u);
    // Only names alike are sorted again, by entry number, rather than every row.
    expect(plan).not.toMatch(/TEMP B-TREE FOR ORDER BY/u);
  }
});

test('opening an index with migrations to apply says so first, but a new one or one up to date does not', async () => {
  const file = await indexFile();
  const upgrading = vi.fn();
  prepareIndex(file, { onUpgrading: upgrading });
  prepareIndex(file, { onUpgrading: upgrading });
  expect(upgrading).not.toHaveBeenCalled();

  const other = await indexFile();
  beforeFolders(other).close();
  prepareIndex(other, { onUpgrading: upgrading });
  expect(upgrading).toHaveBeenCalledOnce();
  const migrated = openIndexToWrite(other);
  onTestFinished(() => migrated.close());
  expect(migrationsOf(migrated).filter((name) => name >= FOLDERS)).toEqual(SINCE_FOLDERS);
});

test('entries_structural_change migration upgrades an older DB without losing data and indexes existing rows', async () => {
  const migrationName = '20261225091752_entries-structural-change';
  const file = await indexFile();
  const before = indexBefore(file, migrationName);
  before.prepare("INSERT INTO libraries (library, root, used_ms) VALUES (1, '/photos', 0)").run();
  before.prepare("INSERT INTO folders (folder, library, path, key) VALUES (1, 1, '.', '')").run();
  const insert = before.prepare(`
    INSERT INTO entries (
      library, parent, name, name_key, name_fold, kind, grp, exif, change_number, details_only
    ) VALUES (1, 1, ?, ?, ?, 1, 1, ?, ?, ?)
  `);
  insert.run(
    'structural-old.jpg',
    nameKey('structural-old.jpg'),
    nameFold('structural-old.jpg'),
    null,
    2,
    0,
  );
  insert.run(
    'details-only.jpg',
    nameKey('details-only.jpg'),
    nameFold('details-only.jpg'),
    '{"camera":"Sony"}',
    5,
    1,
  );
  insert.run(
    'structural-new.jpg',
    nameKey('structural-new.jpg'),
    nameFold('structural-new.jpg'),
    null,
    6,
    0,
  );
  before.close();

  expect(prepareIndex(file)).toBe(file);
  const migrated = openIndexToWrite(file);
  onTestFinished(() => migrated.close());

  expect(migrationsOf(migrated)).toContain(migrationName);
  expect(
    migrated
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'entries_structural_change'",
      )
      .get(),
  ).toEqual({ name: 'entries_structural_change' });
  expect(
    migrated
      .prepare('SELECT name, exif, change_number, details_only FROM entries ORDER BY change_number')
      .all(),
  ).toEqual([
    { change_number: 2, details_only: 0, exif: null, name: 'structural-old.jpg' },
    { change_number: 5, details_only: 1, exif: '{"camera":"Sony"}', name: 'details-only.jpg' },
    { change_number: 6, details_only: 0, exif: null, name: 'structural-new.jpg' },
  ]);

  const db = catalogDatabase(migrated);
  expect(countStructuralEntryChangesSince(db, 1, 0, 100)).toBe(2);
  expect(countStructuralEntryChangesSince(db, 1, 3, 100)).toBe(1);
  const plans = explainPlans(migrated, () => {
    countStructuralEntryChangesSince(db, 1, 0, 100);
  });
  expect(plans).toHaveLength(1);
  expect(plans[0]).toMatch(
    /SEARCH entries USING COVERING INDEX entries_structural_change \(library=\? AND change_number>\?\)/u,
  );
});

test('entry-adjustments migrations upgrade an older DB, keep rows intact, and install indexes and triggers', async () => {
  const schemaMigration = '20261231121626_entry-adjustments';
  const triggerMigration = '20261231121630_entry-adjustments-triggers';
  const file = await indexFile();
  const before = indexBefore(file, schemaMigration);
  before.prepare("INSERT INTO libraries (library, root, used_ms) VALUES (1, '/photos', 0)").run();
  before.prepare("INSERT INTO folders (folder, library, path, key) VALUES (1, 1, '.', '')").run();
  before
    .prepare(
      'INSERT INTO entries (library, parent, name, name_key, name_fold, kind, grp) VALUES (1, 1, ?, ?, ?, 1, 1)',
    )
    .run('IMG_0001.CR3', nameKey('IMG_0001.CR3'), nameFold('IMG_0001.CR3'));
  before.close();

  expect(prepareIndex(file)).toBe(file);
  const migrated = openIndexToWrite(file);
  onTestFinished(() => migrated.close());

  const applied = migrationsOf(migrated);
  expect(applied).toContain(schemaMigration);
  expect(applied).toContain(triggerMigration);

  // Existing entries keep `adjustments_hash = NULL`.
  expect(migrated.prepare('SELECT entry, name, adjustments_hash FROM entries').all()).toEqual([
    { adjustments_hash: null, entry: 1, name: 'IMG_0001.CR3' },
  ]);

  // Both indexes and the tombstone trigger exist.
  expect(
    migrated
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('entry_adjustments_unread', 'entry_adjustments_change') ORDER BY name",
      )
      .all(),
  ).toEqual([{ name: 'entry_adjustments_change' }, { name: 'entry_adjustments_unread' }]);
  expect(
    migrated
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'entry_adjustments_tombstone'",
      )
      .get(),
  ).toEqual({ name: 'entry_adjustments_tombstone' });

  // Deleting an entry cascades to `entry_adjustments` without creating a redundant adjustment tombstone.
  migrated
    .prepare(
      "INSERT INTO entry_adjustments (entry, library, source, sidecar_name, read_state) VALUES (1, 1, 'sidecar', 'IMG_0001.xmp', 0)",
    )
    .run();
  migrated.prepare('DELETE FROM entries WHERE entry = 1').run();
  expect(migrated.prepare('SELECT count(*) AS total FROM entry_adjustments').get()).toEqual({
    total: 0,
  });
  expect(
    migrated
      .prepare(
        "SELECT entity_kind, entity_key FROM removed_rows WHERE entity_kind IN ('entry', 'entry_adjustment') ORDER BY id",
      )
      .all(),
  ).toEqual([{ entity_key: '1', entity_kind: 'entry' }]);
});
