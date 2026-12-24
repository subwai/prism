import {
  beforeFolders,
  FOLDERS,
  nameOrderBeforeFolders,
  rowsBeforeFolders,
  statementsOf,
  writeBeforeFolders,
} from '#__tests__/before-folders';
import { entry, openCatalog } from '#__tests__/fixtures';
import { catalogDatabase } from '#database/catalog-database';
import { openIndexToWrite, prepareIndex } from '#database/photo-index/open';
import { catalogEntriesAt, entryNumberOf } from '#repositories/entries/entries';
import { tilesAt } from '#repositories/entries/folder-summaries';
import { entriesByNumber } from '#repositories/entries/photo-entries';
import { scopeOrder } from '#repositories/entries/scope-orders';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

const SAMPLE_IDS = [
  'notes.txt',
  'Ö 10.jpg',
  'IMG_9.JPG',
  'img_10.jpg',
  '2019',
  '2019/Ö 0',
  '2019/Ö 0/IMG_0.mov',
  '2019/Ö 0/IMG_1.jpg',
  '2020',
  '2020/Trip 1',
  '2020/Trip 1/IMG_0.mov',
  '2020/Trip 1/IMG_1.jpg',
  '2020/Trip 1/RAW',
  '2020/Trip 1/RAW/Best',
  '2020/Trip 1/RAW/Best/a.jpg',
  '2020/Trip 1/RAW/DSC01.ARW',
  '2020/Ö 2',
  '2020/Ö 2/IMG_2.jpg',
  'Äldre',
  'Äldre/Trip 0',
  'Äldre/Trip 0/IMG_0.jpg',
  // Entries of folders whose rows were never written, as a read cut short leaves them.
  'Lost/Found/x.jpg',
  'Lost/Found/y.jpg',
];

async function indexFile() {
  const directory = await mkdtemp(path.join(tmpdir(), 'folders-migration-'));
  onTestFinished(() => rm(directory, { force: true, recursive: true }));
  return path.join(directory, 'photo-index.db');
}

test('the folders’ migration keeps every entry’s ID, folder, name, details and tile, and its number', async () => {
  const file = await indexFile();
  const before = beforeFolders(file);
  // Two libraries with the same paths, which each keep their own.
  for (const root of ['/library', '/other']) {
    before.prepare('INSERT INTO libraries (root, used_ms) VALUES (?, 0)').run(root);
  }
  const ids = SAMPLE_IDS;
  writeBeforeFolders(before, 1, ids);
  writeBeforeFolders(before, 2, ids.slice(0, 12));
  // Numbers past the last entry, as of entries since removed, are never given again.
  before.exec("UPDATE sqlite_sequence SET seq = seq + 100 WHERE name = 'items'");
  const rows = rowsBeforeFolders(before);
  const lastNumber = before.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'items'").get();
  const byName = [1, 2].map((library) => nameOrderBeforeFolders(before, library));
  const inTree = nameOrderBeforeFolders(before, 1, '2020');
  before.close();

  expect(prepareIndex(file)).toBe(file);
  const database = openIndexToWrite(file);
  onTestFinished(() => database.close());
  const db = catalogDatabase(database);
  const found = entriesByNumber(
    db,
    rows.map((row) => Number(row.item)),
  );
  const tiles = new Map<string, unknown>(
    [1, 2].flatMap((library) =>
      tilesAt(db, library, ids).map((tile) => [`${library}:${tile.id}`, tile.summary] as const),
    ),
  );
  for (const row of rows) {
    expect(found.get(Number(row.item))).toMatchObject({
      id: row.id,
      name: row.name,
      parentId: row.parentId,
    });
    expect(entryNumberOf(db, Number(row.library), String(row.id))).toBe(row.item);
    if (row.kind === 0) {
      expect(tiles.get(`${String(row.library)}:${String(row.id)}`)).toEqual({
        covers: JSON.parse(String(row.covers)),
        hasEntries: row.has_entries === 1,
        hasSubfolders: row.has_subfolders === 1,
      });
    }
  }
  const after = database
    .prepare(`SELECT entry AS item, library, size, modified_ms, exif_read, exif, rating, inode, has_entries,
      has_subfolders, covers FROM entries ORDER BY entry`)
    .all();
  expect(after).toEqual(
    rows.map(({ id: _id, parentId: _parentId, name: _name, kind: _kind, ...rest }) => rest),
  );
  expect(database.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'entries'").get()).toEqual(
    lastNumber,
  );
  for (const [index, library] of [1, 2].entries()) {
    const order = scopeOrder(db, library, { directoryId: '.', recursive: true }, 'name');
    expect([...order.entries]).toEqual(byName[index]);
  }
  const tree = scopeOrder(db, 1, { directoryId: '2020', recursive: true }, 'name');
  expect([...tree.entries]).toEqual(inTree);

  // The triggers are in: folder, tags, removed details, and sync tombstone triggers.
  const catalog = openCatalog('/library', database);
  catalog.write([{ entries: [entry('Lost/Found/z'), entry('Lost/Found/z/1.jpg')], kind: 'list' }]);
  expect(catalogEntriesAt(db, 1, ['Lost/Found/z/1.jpg']).map(({ id }) => id)).toEqual([
    'Lost/Found/z/1.jpg',
  ]);
  expect(
    database.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all(),
  ).toHaveLength(13);
});

test('the folders’ migration copies the entries through its index of paths, in order of number', () => {
  const database = beforeFolders(':memory:');
  onTestFinished(() => database.close());
  const statements = statementsOf(FOLDERS);
  const plans: string[] = [];
  for (const statement of statements) {
    if (statement.includes('INSERT')) {
      plans.push(
        database
          .prepare(`EXPLAIN QUERY PLAN ${statement}`)
          .all()
          .map((row) => String(row.detail))
          .join('\n'),
      );
    }
    database.exec(statement);
  }
  const [, others = '', copy = ''] = plans;
  // Each entry's folder is a search of `folders`, never a scan, which takes as long as the
  // library has folders for each entry.
  for (const plan of [others, copy]) {
    expect(plan).toMatch(
      /SEARCH folders USING (?:COVERING )?INDEX folders_path \(library=\? AND path=\?\)/u,
    );
  }
  expect(copy).toMatch(/^SCAN items$/mu);
  expect(copy).not.toMatch(/TEMP B-TREE/u);
});
