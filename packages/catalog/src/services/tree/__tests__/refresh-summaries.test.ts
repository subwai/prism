import { changedAt, entry, openCatalog, openDatabase, type TestCatalog } from '#__tests__/fixtures';
import { catalogDatabase } from '#database/catalog-database';
import {
  coversByNumber,
  firstSubfolderCovers,
  storeSummary,
  summaryAt,
  tilesAt,
} from '#repositories/entries/folder-summaries';
import { entriesByNumber } from '#repositories/entries/photo-entries';
import { librarySummary } from '#repositories/libraries';
import { withSummaries } from '#services/tree/read-summaries';
import { expect, test, vi } from 'vitest';

/** The tile a read gives the folder `id`, its covers by ID. */
function tileOf(catalog: TestCatalog, id: string) {
  const [found] = withSummaries(catalog.db, catalog.library, [entry(id)]);
  const summary = found?.summary;
  return summary && { ...summary, covers: summary.covers.map((cover) => cover.id) };
}

/** The covers a read gives the folder `id`, by ID. */
function coversOf(catalog: TestCatalog, id: string) {
  return tileOf(catalog, id)?.covers;
}

test("a folder's tile says what it holds, and its own photos and videos, photos first", () => {
  const catalog = openCatalog();
  catalog.write([
    {
      entries: [
        entry('Trip'),
        entry('Trip/clip.mov', { kind: 'video' }),
        entry('Trip/notes.txt', { kind: 'file' }),
        ...['e', 'd', 'c', 'b', 'a'].map((name) => entry(`Trip/${name}.jpg`)),
        entry('Trip/Day'),
        entry('Empty'),
      ],
      kind: 'list',
    },
    { folderId: 'Trip', kind: 'markIndexed' },
  ]);
  expect(tileOf(catalog, 'Trip')).toEqual({
    covers: ['Trip/a.jpg', 'Trip/b.jpg', 'Trip/c.jpg', 'Trip/d.jpg'],
    hasEntries: true,
    hasSubfolders: true,
    read: true,
  });
  expect(tileOf(catalog, 'Empty')).toEqual({
    covers: [],
    hasEntries: false,
    hasSubfolders: false,
    read: false,
  });

  catalog.write([
    { ids: ['Trip/a.jpg', 'Trip/b.jpg', 'Trip/c.jpg', 'Trip/d.jpg'], kind: 'remove' },
  ]);
  expect(coversOf(catalog, 'Trip')).toEqual(['Trip/e.jpg', 'Trip/clip.mov']);
  // A rename lists the new name and removes the old one.
  catalog.write([
    { entries: [entry('Trip/0.jpg')], kind: 'list' },
    { ids: ['Trip/e.jpg'], kind: 'remove' },
  ]);
  expect(coversOf(catalog, 'Trip')).toEqual(['Trip/0.jpg', 'Trip/clip.mov']);
  catalog.write([{ ids: ['Trip/Day'], kind: 'remove' }]);
  expect(tileOf(catalog, 'Trip')).toMatchObject({ hasSubfolders: false });
});

test('a cover names its file as it is now, and holds only what finds its thumbnail', () => {
  const catalog = openCatalog();
  catalog.write([{ entries: [entry('Trip'), entry('Trip/a.jpg')], kind: 'list' }]);
  catalog.write([
    {
      entries: [
        entry('Trip/a.jpg', {
          exif: { camera: 'Test Camera' },
          metadata: { ...changedAt(2000), inode: '7' },
        }),
      ],
      kind: 'list',
    },
  ]);
  const [found] = withSummaries(catalog.db, catalog.library, [entry('Trip')]);
  expect(found?.summary?.covers).toEqual([
    { id: 'Trip/a.jpg', kind: 'image', metadata: { inode: '7', modifiedMs: 2000, size: 50 } },
  ]);
});

test('a folder with no photos of its own borrows those of the first folder inside it with any, however deep', () => {
  const catalog = openCatalog();
  catalog.write([
    {
      entries: [
        entry('2024'),
        entry('2024/01 Empty'),
        entry('2024/02 Trip'),
        entry('2024/02 Trip/Day 1'),
        entry('2024/02 Trip/Day 1/a.jpg'),
        entry('2024/03 Home'),
        entry('2024/03 Home/b.jpg'),
      ],
      kind: 'list',
    },
  ]);
  // The first by name with any, own or borrowed, rather than the shallowest.
  expect(coversOf(catalog, '2024')).toEqual(['2024/02 Trip/Day 1/a.jpg']);
  expect(coversOf(catalog, '2024/02 Trip')).toEqual(['2024/02 Trip/Day 1/a.jpg']);

  // A photo of its own takes over, and is passed up in turn.
  catalog.write([{ entries: [entry('2024/02 Trip/z.jpg')], kind: 'list' }]);
  expect(coversOf(catalog, '2024/02 Trip')).toEqual(['2024/02 Trip/z.jpg']);
  expect(coversOf(catalog, '2024')).toEqual(['2024/02 Trip/z.jpg']);

  // A folder before it that comes to have photos gives the parent its covers instead.
  catalog.write([{ entries: [entry('2024/01 Empty/c.jpg')], kind: 'list' }]);
  expect(coversOf(catalog, '2024')).toEqual(['2024/01 Empty/c.jpg']);

  // And once the photos all go, the next folder gives its covers.
  catalog.write([{ ids: ['2024/01 Empty/c.jpg', '2024/02 Trip'], kind: 'remove' }]);
  expect(coversOf(catalog, '2024')).toEqual(['2024/03 Home/b.jpg']);
});

test('covers are passed up only as far as they change, and the tree hears of the folders whose tiles did', () => {
  const catalog = openCatalog();
  catalog.write([
    {
      entries: [
        entry('A'),
        entry('A/own.jpg'),
        entry('A/B'),
        entry('A/B/C'),
        ...['1', '2', '3', '4'].map((name) => entry(`A/B/C/${name}.jpg`)),
      ],
      kind: 'list',
    },
  ]);
  // A fifth photo after the four covers changes C's tile not at all.
  expect(catalog.write([{ entries: [entry('A/B/C/9.jpg')], kind: 'list' }]).tiles).toEqual([]);
  // One before them changes C's covers, and B's, which borrows them, but not A's, its own.
  const changed = catalog.write([{ entries: [entry('A/B/C/0.jpg')], kind: 'list' }]);
  expect(changed.tiles).toEqual(['A/B/C', 'A/B']);
  expect(coversOf(catalog, 'A')).toEqual(['A/own.jpg']);
  expect(coversOf(catalog, 'A/B')?.[0]).toBe('A/B/C/0.jpg');

  // A cover whose file is replaced is the same entry, but its thumbnail changed.
  const replaced = entry('A/B/C/0.jpg', { metadata: changedAt(5000) });
  expect(catalog.write([{ entries: [replaced], kind: 'list' }]).tiles).toEqual(['A/B/C', 'A/B']);
  // Details change no tile.
  expect(catalog.write([{ kind: 'reuseDetails', photos: [] }]).tiles).toEqual([]);
});

test("the library's row keeps the library's folder's tile, and the tree hears of it as it changes", () => {
  const catalog = openCatalog();
  catalog.write([{ entries: [entry('A'), entry('A/a.jpg')], kind: 'list' }]);
  // It borrows A's covers, as any folder with none of its own does.
  function covers() {
    const numbers = librarySummary(catalog.db, catalog.library)?.covers ?? [];
    return [...entriesByNumber(catalog.db, numbers).values()].map((cover) => cover.id);
  }
  expect(covers()).toEqual(['A/a.jpg']);
  // A photo of its own, which only the library's folder holds, is its cover then.
  expect(catalog.write([{ entries: [entry('own.jpg')], kind: 'list' }]).tiles).toEqual(['.']);
  expect(covers()).toEqual(['own.jpg']);
});

test('the tree hears of a folder once it is read to the end, as its row shows, though its tile is the same', () => {
  const catalog = openCatalog();
  catalog.write([{ entries: [entry('A'), entry('A/B'), entry('A/B/a.jpg')], kind: 'list' }]);
  // Only the first time, and with no folder holding it to list again.
  expect(catalog.write([{ folderId: 'A/B', kind: 'markIndexed' }])).toMatchObject({
    folders: [],
    tiles: ['A/B'],
  });
  expect(catalog.write([{ folderId: 'A/B', kind: 'markIndexed' }]).tiles).toEqual([]);
  // The library's folder, which no folder holds, too.
  expect(catalog.write([{ folderId: '.', kind: 'markIndexed' }]).tiles).toEqual(['.']);
  expect(catalog.write([{ folderId: '.', kind: 'markIndexed' }]).tiles).toEqual([]);
});

test('the queries behind tiles each read through an index, never the whole library', () => {
  const database = openDatabase();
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
  summaryAt(db, 1, 'Trips');
  storeSummary(db, 1, 'Trips', { covers: [], hasEntries: false, hasSubfolders: false });
  firstSubfolderCovers(db, 1, 'Trips');
  tilesAt(db, 1, ['Trips']);
  coversByNumber(db, [1, 2]);
  // A query Drizzle runs from `sql` is prepared twice, so plans repeat.
  const used = new Set(plans);
  for (const index of [
    /^SEARCH entries USING INDEX entries_name \(parent=\? AND name=\?\)$/mu,
    // The first folder by name with covers, with nothing to sort, so the read stops there.
    /^SEARCH entries USING INDEX entries_folders_with_covers \(parent=\?\)$/mu,
    /^SEARCH folders USING INDEX folders_path \(library=\? AND path=\?\)$/mu,
    /SEARCH indexed_folders USING PRIMARY KEY/u,
    /^SEARCH entries USING INTEGER PRIMARY KEY \(rowid=\?\)/mu,
  ]) {
    expect([...used].some((plan) => index.test(plan))).toBe(true);
  }
  for (const plan of plans) {
    expect(plan).not.toMatch(/^SCAN (?:entries|folders)\b/mu);
  }
});
