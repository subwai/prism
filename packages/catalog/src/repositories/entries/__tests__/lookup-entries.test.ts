import { changedAt, entry, openCatalog, openDatabase } from '#__tests__/fixtures';
import { explainPlans } from '#__tests__/query-plans';
import { catalogDatabase } from '#database/catalog-database';
import { STANDALONE_ROOT } from '#database/connections';
import {
  closeCatalogLookup,
  openCatalogLookup,
  openIndexToWrite,
  prepareHostCatalog,
} from '#database/photo-index/open';
import {
  countCatalogFilesInside,
  findCatalogEntriesByNumbers,
  findCatalogEntryByNumber,
  findCatalogEntryInFolder,
  findCatalogFilesOfSize,
  listCatalogEntriesAfter,
  listCatalogEntriesInFolder,
  readMediaEntriesPage,
} from '#repositories/entries/lookup-entries';
import { registerLibrary } from '#repositories/libraries';
import { writeCatalog } from '#services/writes/write-catalog';
import { sql } from 'drizzle-orm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

test('every lookup query uses its named index or primary key without scanning or sorting', () => {
  const database = openDatabase();
  const { db } = openCatalog(STANDALONE_ROOT, database);

  const [byNumber = ''] = explainPlans(database, () => {
    findCatalogEntryByNumber(db, 42);
  });
  expect(byNumber).toBe(
    'SEARCH entries USING INTEGER PRIMARY KEY (rowid=?)\nSEARCH folders USING INTEGER PRIMARY KEY (rowid=?)',
  );

  const [byNumbers = ''] = explainPlans(database, () => {
    findCatalogEntriesByNumbers(db, [1, 2, 3]);
  });
  expect(byNumbers).toMatch(/SEARCH entries USING INTEGER PRIMARY KEY \(rowid=\?\)/u);
  expect(byNumbers).toMatch(/SEARCH folders USING INTEGER PRIMARY KEY \(rowid=\?\)/u);
  expect(byNumbers).not.toMatch(/SCAN entries/u);

  const [bySize = ''] = explainPlans(database, () => {
    findCatalogFilesOfSize(db, { after: 0, limit: 256, sizeBytes: 2_200_000 });
  });
  expect(bySize).toMatch(/SEARCH entries USING INDEX entries_size \(library=\? AND size=\?/u);
  expect(bySize).not.toMatch(/TEMP B-TREE/u);

  const [page = ''] = explainPlans(database, () => {
    listCatalogEntriesAfter(db, { after: 4096, limit: 4096 });
  });
  expect(page).toBe(
    'SEARCH entries USING INTEGER PRIMARY KEY (rowid>?)\nSEARCH folders USING INTEGER PRIMARY KEY (rowid=?)',
  );

  const [byPath = ''] = explainPlans(database, () => {
    findCatalogEntryInFolder(db, { folderId: 'Trips/2026', name: 'IMG_1.jpg' });
  });
  expect(byPath).toMatch(/SEARCH folders USING (?:COVERING )?INDEX folders_path/u);
  expect(byPath).toMatch(/SEARCH entries USING (?:COVERING )?INDEX entries_name/u);

  const [inFolder = ''] = explainPlans(database, () => {
    listCatalogEntriesInFolder(db, 'Trips/2026');
  });
  expect(inFolder).toMatch(/SEARCH folders USING (?:COVERING )?INDEX folders_path/u);
  expect(inFolder).toMatch(/SEARCH entries USING (?:COVERING )?INDEX entries_name \(parent=\?\)/u);

  const [subfolderCount = ''] = explainPlans(database, () => {
    countCatalogFilesInside(db, 'Trips');
  });
  expect(subfolderCount).toMatch(/SEARCH folders USING (?:COVERING )?INDEX folders_path/u);
  expect(subfolderCount).toMatch(/SEARCH entries USING INDEX entries_name \(parent=\?\)/u);
  expect(subfolderCount).not.toMatch(/SCAN entries/u);
  expect(subfolderCount).not.toMatch(/SCAN folders/u);

  const [rootCount = ''] = explainPlans(database, () => {
    countCatalogFilesInside(db, '.');
  });
  expect(rootCount).toMatch(/SEARCH entries USING COVERING INDEX entries_kind \(library=\?\)/u);
  expect(rootCount).not.toMatch(/SCAN entries/u);

  const [mediaPage = ''] = explainPlans(database, () => {
    readMediaEntriesPage(db, { limit: 256, position: { changeNumber: 7, entry: 3 } });
  });
  expect(mediaPage).toMatch(
    /SEARCH entries USING INDEX entries_change \(library=\? AND change_number>\?\)/u,
  );
  expect(mediaPage).not.toMatch(/TEMP B-TREE/u);
});

test('looks up entries by number, path, folder, size and pages through entries and media', () => {
  const catalog = openCatalog(STANDALONE_ROOT);
  const { db } = catalog;
  catalog.write([
    {
      entries: [
        entry('root.jpg', { metadata: changedAt(1000, 100) }),
        entry('notes.txt', { kind: 'file', metadata: changedAt(1000, 100) }),
        entry('Trips'),
        entry('Trips/beach.jpg', { metadata: changedAt(2000, 100) }),
        entry('Trips/clip.mov', { kind: 'video', metadata: changedAt(3000, 500) }),
      ],
      kind: 'list',
    },
  ]);

  const rootPhoto = findCatalogEntryInFolder(db, { folderId: '.', name: 'root.jpg' });
  const beachPhoto = findCatalogEntryInFolder(db, { folderId: 'Trips', name: 'beach.jpg' });
  const tripsFolder = findCatalogEntryInFolder(db, { folderId: '.', name: 'Trips' });
  expect(rootPhoto).toMatchObject({ id: 'root.jpg', kind: 'image', modifiedMs: 1000, size: 100 });
  expect(beachPhoto).toMatchObject({
    id: 'Trips/beach.jpg',
    kind: 'image',
    modifiedMs: 2000,
    size: 100,
  });
  expect(tripsFolder).toMatchObject({ id: 'Trips', kind: 'directory', size: null });
  expect(findCatalogEntryInFolder(db, { folderId: 'Trips', name: 'missing.jpg' })).toBeNull();

  if (!rootPhoto || !beachPhoto || !tripsFolder) {
    throw new Error('Expected seeded entries to be present.');
  }

  expect(findCatalogEntryByNumber(db, rootPhoto.entry)).toEqual(rootPhoto);
  expect(findCatalogEntryByNumber(db, 999_999)).toBeNull();

  expect(findCatalogEntriesByNumbers(db, [])).toEqual(new Map());
  const batch = findCatalogEntriesByNumbers(db, [
    rootPhoto.entry,
    beachPhoto.entry,
    rootPhoto.entry,
    999_999,
  ]);
  expect([...batch.entries()]).toEqual([
    [rootPhoto.entry, rootPhoto],
    [beachPhoto.entry, beachPhoto],
  ]);

  expect(listCatalogEntriesInFolder(db, '.').map((row) => row.id)).toEqual([
    'Trips',
    'notes.txt',
    'root.jpg',
  ]);
  expect(listCatalogEntriesInFolder(db, 'Trips').map((row) => row.id)).toEqual([
    'Trips/beach.jpg',
    'Trips/clip.mov',
  ]);
  expect(listCatalogEntriesInFolder(db, 'Missing')).toEqual([]);

  const firstOfSize = findCatalogFilesOfSize(db, { after: 0, limit: 2, sizeBytes: 100 });
  const restOfSize = findCatalogFilesOfSize(db, {
    after: firstOfSize.at(-1)?.entry ?? 0,
    limit: 2,
    sizeBytes: 100,
  });
  expect([...firstOfSize, ...restOfSize].map((row) => row.id).toSorted()).toEqual([
    'Trips/beach.jpg',
    'notes.txt',
    'root.jpg',
  ]);

  const firstEntries = listCatalogEntriesAfter(db, { after: 0, limit: 3 });
  const restEntries = listCatalogEntriesAfter(db, {
    after: firstEntries.at(-1)?.entry ?? 0,
    limit: 10,
  });
  expect(firstEntries).toHaveLength(3);
  expect(restEntries).toHaveLength(2);
  expect([...firstEntries, ...restEntries].map((row) => row.id).toSorted()).toEqual([
    'Trips',
    'Trips/beach.jpg',
    'Trips/clip.mov',
    'notes.txt',
    'root.jpg',
  ]);

  const page1 = readMediaEntriesPage(db, { limit: 2, position: null });
  const page2 = readMediaEntriesPage(db, { limit: 2, position: page1.end });
  const page3 = readMediaEntriesPage(db, { limit: 2, position: page2.end });
  expect(page1.entries).toHaveLength(2);
  expect(page2.entries).toHaveLength(1);
  expect(page3).toEqual({ end: null, entries: [] });
  expect([...page1.entries, ...page2.entries].map((row) => row.id).toSorted()).toEqual([
    'Trips/beach.jpg',
    'Trips/clip.mov',
    'root.jpg',
  ]);
});

test('counts files inside the library root and nested subfolders without matching sibling prefixes', () => {
  const catalog = openCatalog(STANDALONE_ROOT);
  const { db } = catalog;
  catalog.write([
    {
      entries: [
        entry('top.jpg'),
        entry('Trips'),
        entry('Trips/a.jpg'),
        entry('Trips/2026'),
        entry('Trips/2026/b.jpg'),
        entry('Trips/2026/notes.txt', { kind: 'file' }),
        entry('Trips/Empty'),
        entry('Trips 2'),
        entry('Trips 2/c.jpg'),
        entry('Trips0'),
        entry('Trips0/d.jpg'),
        entry('Trips2'),
        entry('Trips2/e.jpg'),
      ],
      kind: 'list',
    },
  ]);

  expect(countCatalogFilesInside(db, '.')).toBe(7);
  expect(countCatalogFilesInside(db, 'Trips')).toBe(3);
  expect(countCatalogFilesInside(db, 'Trips/2026')).toBe(2);
  expect(countCatalogFilesInside(db, 'Trips/Empty')).toBe(0);
  expect(countCatalogFilesInside(db, 'Missing')).toBe(0);
});

test('openCatalogLookup opens a standalone catalog read-only', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'prism-catalog-lookup-'));
  onTestFinished(() => rmSync(folder, { force: true, recursive: true }));

  const prepared = prepareHostCatalog(path.join(folder, 'library-catalog.db'));
  if (prepared.kind !== 'ready') {
    throw new Error('Expected test catalog to prepare cleanly.');
  }

  const writer = openIndexToWrite(prepared.files.file);
  try {
    const writerDb = catalogDatabase(writer);
    const library = registerLibrary(writerDb, STANDALONE_ROOT);
    writeCatalog(writerDb, library, [
      { entries: [entry('Trips'), entry('Trips/a.jpg')], kind: 'list' },
    ]);
  } finally {
    writer.close();
  }

  const lookup = openCatalogLookup(prepared.files.file);
  onTestFinished(() => closeCatalogLookup(lookup));

  expect(findCatalogEntryInFolder(lookup, { folderId: 'Trips', name: 'a.jpg' })).toMatchObject({
    id: 'Trips/a.jpg',
    kind: 'image',
  });
  expect(countCatalogFilesInside(lookup, '.')).toBe(1);
  expect(lookup.get<{ query_only: number }>(sql`PRAGMA query_only`)).toEqual({ query_only: 1 });
  expect(() => lookup.run(sql`DELETE FROM entries`)).toThrow();
});
