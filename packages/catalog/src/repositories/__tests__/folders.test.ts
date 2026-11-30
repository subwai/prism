import { entry, openCatalog, openDatabase } from '#__tests__/fixtures';
import { catalogDatabase } from '#database/catalog-database';
import { catalogEntriesAt, catalogEntriesIn } from '#repositories/entries/entries';
import { folderNumber, foldersInside, lastReadsOfFoldersInside } from '#repositories/folders';
import { keepFolderTimes, markIndexed, markRead } from '#repositories/indexed-folders';
import { registerLibrary } from '#repositories/libraries';
import { nameFold, nameKey, parentKey } from '#repositories/queries/codes';
import type { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';

interface FolderRow {
  folder: number;
  path: string;
  key: string;
  entry: number | null;
}

function foldersOf(database: DatabaseSync): FolderRow[] {
  return database
    .prepare('SELECT folder, path, key, entry FROM folders ORDER BY path')
    .all() as unknown as FolderRow[];
}

/** The folders' paths and keys, and whether each has a row. */
function folderPaths(database: DatabaseSync) {
  return database
    .prepare('SELECT path, key, entry IS NOT NULL AS rowed FROM folders ORDER BY path')
    .all();
}

/** Adds an entry to `entries` as a write would, with no help from the repositories. */
function insert(database: DatabaseSync, parent: number, name: string, kind: number): number {
  const row = database
    .prepare(
      `INSERT INTO entries (library, parent, name, name_key, name_fold, kind, grp)
      VALUES (1, ?, ?, ?, ?, ?, ?) RETURNING entry`,
    )
    .get(parent, name, nameKey(name), nameFold(name), kind, kind === 0 ? 0 : 1) as {
    entry: number;
  };
  return row.entry;
}

function remove(database: DatabaseSync, number: number) {
  database.prepare('DELETE FROM entries WHERE entry = ?').run(number);
}

/** A catalog of one library at `root`, and its own folder's number. */
function openLibrary(root = '/library') {
  const database = openDatabase();
  const db = catalogDatabase(database);
  expect(registerLibrary(db, root)).toBe(1);
  return { database, root: folderNumber(db, 1, '.') };
}

/** That every entry is in a folder `folders` has, and every folder's row is its own. */
function expectFoldersTrue(database: DatabaseSync) {
  expect(
    database
      .prepare('SELECT entry FROM entries WHERE parent NOT IN (SELECT folder FROM folders)')
      .all(),
  ).toEqual([]);
  expect(
    database
      .prepare(
        `SELECT folders.path FROM folders LEFT JOIN entries ON entries.entry = folders.entry
        WHERE folders.entry IS NOT NULL AND (entries.entry IS NULL OR entries.kind <> 0)`,
      )
      .all(),
  ).toEqual([]);
  expect(
    database
      .prepare(
        `SELECT path FROM folders WHERE entry IS NULL
        AND NOT EXISTS (SELECT 1 FROM entries WHERE parent = folders.folder)`,
      )
      .all(),
  ).toEqual([]);
}

test("a folder that comes is kept by its path and key, its parent's and its name joined", () => {
  const { database, root } = openLibrary();
  const trips = insert(database, root, 'Trips', 0);
  const tripsFolder = foldersOf(database).find((row) => row.path === 'Trips')?.folder ?? 0;
  const beach = insert(database, tripsFolder, 'Ö 10', 0);
  insert(database, tripsFolder, 'a.jpg', 1);
  expect(
    foldersOf(database).map(({ path, key, entry: number }) => ({ entry: number, key, path })),
  ).toEqual([
    { entry: null, key: '', path: '.' },
    { entry: trips, key: parentKey('Trips'), path: 'Trips' },
    { entry: beach, key: parentKey('Trips/Ö 10'), path: 'Trips/Ö 10' },
  ]);
  expectFoldersTrue(database);
});

test('the folders inside a folder are found however deep, and inside the library every one', () => {
  const { database, root } = openLibrary();
  insert(database, root, 'Trips', 0);
  insert(database, root, 'a.jpg', 1);
  const trips = foldersOf(database).find((row) => row.path === 'Trips')?.folder ?? 0;
  insert(database, trips, 'Beach', 0);
  const db = catalogDatabase(database);
  expect(foldersInside(db, 1, '.').toSorted()).toEqual(['Trips', 'Trips/Beach']);
  expect(foldersInside(db, 1, 'Trips')).toEqual(['Trips/Beach']);
});

test('the folders inside a folder come with what the catalog keeps of their last reads', () => {
  const { database, root } = openLibrary();
  insert(database, root, 'Trips', 0);
  const trips = foldersOf(database).find((row) => row.path === 'Trips')?.folder ?? 0;
  insert(database, trips, 'Beach', 0);
  insert(database, root, 'Album', 0);
  const db = catalogDatabase(database);
  const times = { changedMs: 2, inode: '7', modifiedMs: 1 };
  markIndexed(db, 1, 'Trips');
  keepFolderTimes(db, 1, 'Trips', times);
  markRead(db, 1, 'Trips', 1000);
  // Read to the end once, but its last read failed.
  markIndexed(db, 1, 'Trips/Beach');
  expect(
    lastReadsOfFoldersInside(db, 1, '.').toSorted((left, right) =>
      left.folderId.localeCompare(right.folderId),
    ),
  ).toEqual([
    { folderId: 'Album', readMs: null, times: null },
    { folderId: 'Trips', readMs: 1000, times },
    { folderId: 'Trips/Beach', readMs: null, times: null },
  ]);
  expect(lastReadsOfFoldersInside(db, 1, 'Trips')).toEqual([
    { folderId: 'Trips/Beach', readMs: null, times: null },
  ]);
});

test('the last reads of the folders inside a folder are searched for by path and by key', () => {
  const { database } = openLibrary();
  const plans: string[] = [];
  const prepare = database.prepare.bind(database);
  vi.spyOn(database, 'prepare').mockImplementation((text) => {
    plans.push(
      prepare(`EXPLAIN QUERY PLAN ${text}`)
        .all()
        .map((row) => String(row.detail))
        .join('\n'),
    );
    return prepare(text);
  });
  const db = catalogDatabase(database);
  lastReadsOfFoldersInside(db, 1, 'Trips');
  lastReadsOfFoldersInside(db, 1, '.');
  const reads = plans.filter((plan) => plan.includes('indexed_folders'));
  expect(reads.length).toBeGreaterThanOrEqual(2);
  for (const plan of reads) {
    expect(plan).toMatch(/SEARCH folders USING INDEX folders_path \(library=\?/u);
    expect(plan).toMatch(
      /SEARCH indexed_folders USING PRIMARY KEY \(library=\? AND directory_id=\?\)/u,
    );
  }
});

test("a folder's path is joined as the library's paths are, with `\\` on Windows", () => {
  const { database, root } = openLibrary(String.raw`C:\Photos`);
  insert(database, root, 'Trips', 0);
  const [, trips] = foldersOf(database);
  insert(database, trips?.folder ?? 0, 'Beach', 0);
  expect(foldersOf(database).map((row) => row.path)).toEqual([
    '.',
    'Trips',
    String.raw`Trips\Beach`,
  ]);
});

test('a folder whose row goes keeps its number while entries are in it, and goes with the last', () => {
  const { database, root } = openLibrary();
  const trips = insert(database, root, 'Trips', 0);
  const empty = insert(database, root, 'Empty', 0);
  const tripsFolder = foldersOf(database).find((row) => row.path === 'Trips')?.folder ?? 0;
  const photo = insert(database, tripsFolder, 'a.jpg', 1);

  remove(database, empty);
  expect(foldersOf(database).map((row) => row.path)).toEqual(['.', 'Trips']);
  remove(database, trips);
  expect(foldersOf(database)).toContainEqual({
    entry: null,
    folder: tripsFolder,
    key: 'trips',
    path: 'Trips',
  });
  expectFoldersTrue(database);

  // Its last entry takes it, and the library's folder with it, as nothing is left in either.
  remove(database, photo);
  expect(foldersOf(database)).toEqual([]);
});

test("an entry that changes kind gains or loses its folder's row", () => {
  const { database, root } = openLibrary();
  const number = insert(database, root, 'Trips', 1);
  expect(foldersOf(database).map((row) => row.path)).toEqual(['.']);

  database.prepare('UPDATE entries SET kind = 0, grp = 0 WHERE entry = ?').run(number);
  const [, trips] = foldersOf(database);
  expect(trips).toMatchObject({ entry: number, path: 'Trips' });
  insert(database, trips?.folder ?? 0, 'a.jpg', 1);

  // A file again, with what was inside it still there, which keeps its folder, row or not.
  database.prepare('UPDATE entries SET kind = 1, grp = 1 WHERE entry = ?').run(number);
  expect(foldersOf(database)).toContainEqual({ ...trips, entry: null });
  expectFoldersTrue(database);
});

test('a folder whose row comes after what is inside it keeps it, as one whose row came first', () => {
  const ids = ['a', 'a/b', 'a/b/c.jpg', 'a/d.jpg'];
  const laterDatabase = openDatabase();
  const later = openCatalog('/library', laterDatabase);
  later.write([{ entries: [entry('a/b/c.jpg')], kind: 'list' }]);
  later.write([{ entries: [entry('a/d.jpg')], kind: 'list' }]);
  later.write([{ entries: [entry('a'), entry('a/b')], kind: 'list' }]);
  const earlierDatabase = openDatabase();
  const earlier = openCatalog('/library', earlierDatabase);
  earlier.write([{ entries: ids.map((id) => entry(id)), kind: 'list' }]);

  for (const catalog of [later, earlier]) {
    expect(
      catalogEntriesAt(catalog.db, catalog.library, ids)
        .map(({ id }) => id)
        .toSorted(),
    ).toEqual(ids);
    expect(catalogEntriesIn(catalog.db, catalog.library, 'a/b').map(({ id }) => id)).toEqual([
      'a/b/c.jpg',
    ]);
  }
  expect(folderPaths(laterDatabase)).toEqual(folderPaths(earlierDatabase));
  expectFoldersTrue(laterDatabase);
});

test('removing a folder leaves no folder of what was inside it', () => {
  const database = openDatabase();
  const catalog = openCatalog('/library', database);
  catalog.write([
    {
      entries: ['a', 'a/b', 'a/b/c', 'a/b/c/d.jpg', 'a/e.jpg', 'ab', 'ab/f.jpg'].map((id) =>
        entry(id),
      ),
      kind: 'list',
    },
  ]);
  catalog.write([{ ids: ['a'], kind: 'remove' }]);
  expect(foldersOf(database).map((row) => row.path)).toEqual(['.', 'ab']);
  expectFoldersTrue(database);
});
