import {
  appliedMigrationNames,
  applyMigrations,
  NewerDatabaseError,
  pendingMigrations,
  readMigrations,
} from '#sqlite/migrations';
import { DatabaseSync } from 'node:sqlite';
import { expect, onTestFinished, test } from 'vitest';

const FIRST = '20261108051323_albums';
const SECOND = '20261109120000_album-names';

const known = readMigrations({
  [`./migrations/${SECOND}/migration.sql`]: 'ALTER TABLE albums ADD COLUMN name text',
  [`./migrations/${FIRST}/migration.sql`]:
    'CREATE TABLE albums (id INTEGER PRIMARY KEY);\n--> statement-breakpoint\nINSERT INTO albums (id) VALUES (7)',
});

function newDatabase() {
  const database = new DatabaseSync(':memory:');
  onTestFinished(() => database.close());
  return database;
}

test('reads the bundled migrations oldest first, with when each was made', () => {
  expect(known.map(({ madeAtMs, name }) => [name, new Date(madeAtMs).toISOString()])).toEqual([
    [FIRST, '2026-11-08T05:13:23.000Z'],
    [SECOND, '2026-11-09T12:00:00.000Z'],
  ]);
});

test('applies only what the database lacks, and then nothing', () => {
  const database = newDatabase();
  const target = { database, databaseName: 'album index', known };
  expect(applyMigrations({ ...target, known: known.slice(0, 1) })).toEqual([FIRST]);
  expect(pendingMigrations(target).map(({ name }) => name)).toEqual([SECOND]);
  expect(applyMigrations(target)).toEqual([SECOND]);
  expect(applyMigrations(target)).toEqual([]);
  expect(appliedMigrationNames(database)).toEqual([FIRST, SECOND]);
  expect(database.prepare('SELECT * FROM albums').all()).toEqual([{ id: 7, name: null }]);
});

test('refuses a database a newer build migrated, and leaves it as it is', () => {
  const database = newDatabase();
  applyMigrations({ database, databaseName: 'album index', known });
  const older = { database, databaseName: 'album index', known: known.slice(0, 1) };
  expect(() => applyMigrations(older)).toThrow(NewerDatabaseError);
  expect(() => applyMigrations(older)).toThrow(`The album index has migrations this build`);
  expect(appliedMigrationNames(database)).toEqual([FIRST, SECOND]);
});

test('applies none of the migrations if one fails', () => {
  const database = newDatabase();
  const broken = readMigrations({
    [`./migrations/${FIRST}/migration.sql`]: 'CREATE TABLE albums (id INTEGER PRIMARY KEY)',
    [`./migrations/${SECOND}/migration.sql`]: 'ALTER TABLE missing ADD COLUMN name text',
  });
  expect(() => applyMigrations({ database, databaseName: 'album index', known: broken })).toThrow(
    'missing',
  );
  expect(database.isTransaction).toBe(false);
  expect(appliedMigrationNames(database)).toEqual([]);
});
