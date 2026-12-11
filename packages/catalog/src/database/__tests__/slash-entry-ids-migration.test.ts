import { indexBefore, MIGRATION_TESTS_TIMEOUT_MS } from '#__tests__/before-folders';
import { catalogDatabase } from '#database/catalog-database';
import { openIndexToWrite, prepareIndex } from '#database/photo-index/open';
import { catalogEntriesAt } from '#repositories/entries/entries';
import { folderNumber } from '#repositories/folders';
import { nameFold, nameKey } from '#repositories/queries/codes';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { expect, onTestFinished, test, vi } from 'vitest';

vi.setConfig({ testTimeout: MIGRATION_TESTS_TIMEOUT_MS });

const SLASH_ENTRY_IDS = '20261211232451_slash-entry-ids';
const WINDOWS = 1;
const MAC = 2;

async function indexFile() {
  const directory = await mkdtemp(path.join(tmpdir(), 'slash-entry-ids-'));
  onTestFinished(() => rm(directory, { force: true, recursive: true }));
  return path.join(directory, 'photo-index.db');
}

/** The folder of `library` at `folderPath`, as the catalog before the migration kept it. */
function folderOf(database: DatabaseSync, library: number, folderPath: string): number {
  const row = database
    .prepare('SELECT folder FROM folders WHERE library = ? AND path = ?')
    .get(library, folderPath) as { folder: number } | undefined;
  if (!row) {
    throw new Error(`No folder at ${folderPath}.`);
  }
  return row.folder;
}

/** Adds an entry as a build before the migration did, whose triggers made its folder's row. */
function insert(
  database: DatabaseSync,
  { library, parent, name, kind }: { library: number; parent: string; name: string; kind: 0 | 1 },
) {
  database
    .prepare(
      `INSERT INTO entries (library, parent, name, name_key, name_fold, kind, grp)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      library,
      folderOf(database, library, parent),
      name,
      nameKey(name),
      nameFold(name),
      kind,
      kind,
    );
}

/** A library at `root` with its own folder, as a build before the migration kept it. */
function addLibrary(database: DatabaseSync, library: number, root: string) {
  database
    .prepare('INSERT INTO libraries (library, root, used_ms) VALUES (?, ?, 0)')
    .run(library, root);
  database.prepare("INSERT INTO folders (library, path, key) VALUES (?, '.', '')").run(library);
  database
    .prepare("INSERT INTO tree_listings (library, format, body) VALUES (?, 1, 'listing')")
    .run(library);
}

/**
 * A catalog as builds before the migration wrote it, holding a library a Windows build opened,
 * whose folders' paths it joined with `\`, and a Mac's library with a `\` inside its names.
 */
async function catalogBeforeMigration() {
  const file = await indexFile();
  const before = indexBefore(file, SLASH_ENTRY_IDS);
  addLibrary(before, WINDOWS, String.raw`C:\Users\me\Pictures`);
  insert(before, { kind: 0, library: WINDOWS, name: 'Trips', parent: '.' });
  insert(before, { kind: 0, library: WINDOWS, name: 'Beach', parent: 'Trips' });
  insert(before, { kind: 1, library: WINDOWS, name: 'sea.jpg', parent: String.raw`Trips\Beach` });
  addLibrary(before, MAC, '/Volumes/Photos');
  insert(before, { kind: 0, library: MAC, name: String.raw`a\b`, parent: '.' });
  insert(before, { kind: 0, library: MAC, name: 'Trips', parent: '.' });
  insert(before, { kind: 0, library: MAC, name: String.raw`c\d`, parent: 'Trips' });
  insert(before, { kind: 1, library: MAC, name: 'sun.jpg', parent: String.raw`Trips/c\d` });
  const markRead = before.prepare(
    'INSERT INTO indexed_folders (library, directory_id, read_ms) VALUES (?, ?, 0)',
  );
  markRead.run(WINDOWS, String.raw`Trips\Beach`);
  markRead.run(MAC, String.raw`Trips/c\d`);
  const rate = before.prepare(
    'INSERT INTO folder_ratings (library, path, rating, rated_ms) VALUES (?, ?, 4, 0)',
  );
  rate.run(WINDOWS, String.raw`Trips\Beach`);
  rate.run(MAC, String.raw`Trips/c\d`);
  const removed = before.prepare(
    `INSERT INTO removed_rows (library, entity_kind, entity_key, change_number, removed_at)
    VALUES (?, 'indexed_folder', ?, 1, 0)`,
  );
  removed.run(WINDOWS, String.raw`Trips\Gone`);
  removed.run(MAC, String.raw`e\f`);
  before.close();
  expect(prepareIndex(file)).toBe(file);
  const database = openIndexToWrite(file);
  onTestFinished(() => database.close());
  return database;
}

function column(database: DatabaseSync, sql: string, library: number): unknown[] {
  return database
    .prepare(sql)
    .all(library)
    .map((row) => Object.values(row)[0]);
}

test('a library a Windows build wrote takes `/` between the names of every ID', async () => {
  const database = await catalogBeforeMigration();
  const paths = (sql: string) => column(database, sql, WINDOWS);

  expect(paths('SELECT path FROM folders WHERE library = ? ORDER BY path')).toEqual([
    '.',
    'Trips',
    'Trips/Beach',
  ]);
  expect(paths('SELECT directory_id FROM indexed_folders WHERE library = ?')).toEqual([
    'Trips/Beach',
  ]);
  expect(paths('SELECT path FROM folder_ratings WHERE library = ?')).toEqual(['Trips/Beach']);
  expect(paths('SELECT entity_key FROM removed_rows WHERE library = ?')).toEqual(['Trips/Gone']);
  // The tree listing names folders by their IDs, so the writer builds it again.
  expect(paths('SELECT library FROM tree_listings WHERE library = ?')).toEqual([]);

  const db = catalogDatabase(database);
  expect(catalogEntriesAt(db, WINDOWS, ['Trips/Beach/sea.jpg'])).toMatchObject([
    { id: 'Trips/Beach/sea.jpg' },
  ]);
  // A folder added after the migration is joined with `/` too.
  insert(database, { kind: 0, library: WINDOWS, name: 'Day 1', parent: 'Trips/Beach' });
  expect(folderNumber(db, WINDOWS, 'Trips/Beach/Day 1')).toBe(
    folderOf(database, WINDOWS, 'Trips/Beach/Day 1'),
  );
});

test('a Mac’s library is left as it was, with the `\\` inside its names', async () => {
  const database = await catalogBeforeMigration();
  const paths = (sql: string) => column(database, sql, MAC);

  expect(paths('SELECT path FROM folders WHERE library = ? ORDER BY path')).toEqual([
    '.',
    'Trips',
    String.raw`Trips/c\d`,
    String.raw`a\b`,
  ]);
  expect(paths('SELECT directory_id FROM indexed_folders WHERE library = ?')).toEqual([
    String.raw`Trips/c\d`,
  ]);
  expect(paths('SELECT path FROM folder_ratings WHERE library = ?')).toEqual([
    String.raw`Trips/c\d`,
  ]);
  expect(paths('SELECT entity_key FROM removed_rows WHERE library = ?')).toEqual([String.raw`e\f`]);
  expect(paths('SELECT body FROM tree_listings WHERE library = ?')).toEqual(['listing']);
  expect(
    catalogEntriesAt(catalogDatabase(database), MAC, [String.raw`Trips/c\d/sun.jpg`]),
  ).toMatchObject([{ id: String.raw`Trips/c\d/sun.jpg` }]);
});
