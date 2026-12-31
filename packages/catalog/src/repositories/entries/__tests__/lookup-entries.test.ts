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
  findCatalogSidecarInFolder,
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
  const planOf = (run: () => void) => explainPlans(database, run)[0] ?? '';

  expect(planOf(() => findCatalogEntryByNumber(db, 42))).toBe(
    'SEARCH entries USING INTEGER PRIMARY KEY (rowid=?)\nSEARCH folders USING INTEGER PRIMARY KEY (rowid=?)',
  );
  expect(planOf(() => listCatalogEntriesAfter(db, { after: 4096, limit: 4096 }))).toBe(
    'SEARCH entries USING INTEGER PRIMARY KEY (rowid>?)\nSEARCH folders USING INTEGER PRIMARY KEY (rowid=?)\nSEARCH entry_adjustments USING INTEGER PRIMARY KEY (rowid=?) LEFT-JOIN',
  );

  const planChecks: [() => void, RegExp[], RegExp[]][] = [
    [
      () => findCatalogEntriesByNumbers(db, [1, 2, 3]),
      [
        /SEARCH entries USING INTEGER PRIMARY KEY \(rowid=\?\)/u,
        /SEARCH folders USING INTEGER PRIMARY KEY \(rowid=\?\)/u,
      ],
      [/SCAN entries/u],
    ],
    [
      () => findCatalogFilesOfSize(db, { after: 0, limit: 256, sizeBytes: 2_200_000 }),
      [/SEARCH entries USING INDEX entries_size \(library=\? AND size=\?/u],
      [/TEMP B-TREE/u],
    ],
    [
      () => findCatalogEntryInFolder(db, { folderId: 'Trips/2026', name: 'IMG_1.jpg' }),
      [
        /SEARCH folders USING (?:COVERING )?INDEX folders_path/u,
        /SEARCH entries USING (?:COVERING )?INDEX entries_name/u,
      ],
      [],
    ],
    [
      () => findCatalogSidecarInFolder(db, { folderId: 'Trips/2026', sidecarName: 'IMG_1.xmp' }),
      [
        /SEARCH folders USING (?:COVERING )?INDEX folders_path/u,
        /SEARCH entries USING (?:COVERING )?INDEX entries_name \(parent=\? AND name>\? AND name<\?\)/u,
        /SEARCH entry_adjustments USING INTEGER PRIMARY KEY/u,
      ],
      [],
    ],
    [
      () => listCatalogEntriesInFolder(db, 'Trips/2026'),
      [
        /SEARCH folders USING (?:COVERING )?INDEX folders_path/u,
        /SEARCH entries USING (?:COVERING )?INDEX entries_name \(parent=\?\)/u,
      ],
      [],
    ],
    [
      () => countCatalogFilesInside(db, 'Trips'),
      [
        /SEARCH folders USING (?:COVERING )?INDEX folders_path/u,
        /SEARCH entries USING INDEX entries_name \(parent=\?\)/u,
      ],
      [/SCAN entries/u, /SCAN folders/u],
    ],
    [
      () => countCatalogFilesInside(db, '.'),
      [/SEARCH entries USING COVERING INDEX entries_kind \(library=\?\)/u],
      [/SCAN entries/u],
    ],
    [
      () => readMediaEntriesPage(db, { limit: 256, position: { changeNumber: 7, entry: 3 } }),
      [/SEARCH entries USING INDEX entries_change \(library=\? AND change_number>\?\)/u],
      [/TEMP B-TREE/u],
    ],
  ];

  for (const [run, matches, forbids] of planChecks) {
    const plan = planOf(run);
    for (const pattern of matches) {
      expect(plan).toMatch(pattern);
    }
    for (const pattern of forbids) {
      expect(plan).not.toMatch(pattern);
    }
  }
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
  expect([
    ...findCatalogEntriesByNumbers(db, [
      rootPhoto.entry,
      beachPhoto.entry,
      rootPhoto.entry,
      999_999,
    ]).entries(),
  ]).toEqual([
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
  expect([firstEntries.length, restEntries.length]).toEqual([3, 2]);
  expect([...firstEntries, ...restEntries].map((row) => row.id).toSorted()).toEqual([
    'Trips',
    'Trips/beach.jpg',
    'Trips/clip.mov',
    'notes.txt',
    'root.jpg',
  ]);

  const page1 = readMediaEntriesPage(db, { limit: 2, position: null });
  const page2 = readMediaEntriesPage(db, { limit: 2, position: page1.end });
  expect([page1.entries.length, page2.entries.length]).toEqual([2, 1]);
  expect(readMediaEntriesPage(db, { limit: 2, position: page2.end })).toEqual({
    end: null,
    entries: [],
  });
  expect([...page1.entries, ...page2.entries].map((row) => row.id).toSorted()).toEqual([
    'Trips/beach.jpg',
    'Trips/clip.mov',
    'root.jpg',
  ]);
});

test('counts files inside the library root and nested subfolders without matching sibling prefixes', () => {
  const catalog = openCatalog(STANDALONE_ROOT);
  catalog.write([
    {
      entries: [
        ...[
          'top.jpg',
          'Trips',
          'Trips/a.jpg',
          'Trips/2026',
          'Trips/2026/b.jpg',
          'Trips/Empty',
          'Trips 2',
          'Trips 2/c.jpg',
          'Trips0',
          'Trips0/d.jpg',
          'Trips2',
          'Trips2/e.jpg',
        ].map((id) => entry(id)),
        entry('Trips/2026/notes.txt', { kind: 'file' }),
      ],
      kind: 'list',
    },
  ]);

  expect([
    countCatalogFilesInside(catalog.db, '.'),
    countCatalogFilesInside(catalog.db, 'Trips'),
    countCatalogFilesInside(catalog.db, 'Trips/2026'),
    countCatalogFilesInside(catalog.db, 'Trips/Empty'),
    countCatalogFilesInside(catalog.db, 'Missing'),
  ]).toEqual([7, 3, 2, 0, 0]);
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
    writeCatalog(writerDb, registerLibrary(writerDb, STANDALONE_ROOT), [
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
