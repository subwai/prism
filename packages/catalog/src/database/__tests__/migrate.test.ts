import { beforeFolders, FOLDERS, MIGRATIONS } from '#__tests__/before-folders';
import { catalogDatabase } from '#database/catalog-database';
import { migrateIndex } from '#database/migrate';
import { openIndexToWrite, prepareIndex } from '#database/photo-index/open';
import { scopeOrder } from '#repositories/entries/scope-orders';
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
