import { entry, openCatalog, openDatabase } from '#__tests__/fixtures';
import { catalogEntriesIn, findInScope, numberedEntriesIn } from '#repositories/entries/entries';
import { entryAt } from '#repositories/entries/photo-entries';
import { expect, test, vi } from 'vitest';

test("a folder's contents and entries by ID are found through their indexes, never by reading the library", () => {
  const database = openDatabase();
  const catalog = openCatalog('/library', database);
  const { db, library } = catalog;
  // Folders of photos, videos and folders, as a library holds them. The app never runs
  // `ANALYZE`, so SQLite plans without counts, as it does here.
  const folderIds = ['Trips', 'Album', 'Trips/Beach'];
  const listed = [
    ...folderIds.map((folder) => entry(folder)),
    ...folderIds.flatMap((folder) =>
      Array.from({ length: 55 }, (_entry, index) =>
        index < 50
          ? entry(`${folder}/${index}.jpg`)
          : entry(`${folder}/${index}.mov`, { kind: 'video' }),
      ),
    ),
  ];
  catalog.write([{ entries: listed, kind: 'list' }]);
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

  expect(catalogEntriesIn(db, library, 'Trips')).toHaveLength(56);
  const folderContentsPlan = plans.splice(0).join('\n');
  // `entries_kind` would read every entry of the library to find the folder's.
  expect(folderContentsPlan).toMatch(/SEARCH entries USING INDEX entries_parent \(parent=\?\)/u);
  expect(folderContentsPlan).not.toMatch(/entries_kind/u);

  const numbered = numberedEntriesIn(db, library, 'Trips');
  expect(numbered).toHaveLength(56);
  expect(numbered.every((numberedEntry) => numberedEntry.entry > 0)).toBe(true);
  const numberedPlan = plans.splice(0).join('\n');
  expect(numberedPlan).toMatch(/SEARCH entries USING INDEX entries_parent \(parent=\?\)/u);
  expect(numberedPlan).not.toMatch(/entries_kind/u);

  const asked = ['Trips/1.jpg', 'Trips/Beach/52.mov', 'Album/3.jpg'];
  for (const recursive of [false, true]) {
    for (const directoryId of ['.', 'Trips']) {
      findInScope(db, library, { directoryId, recursive }, asked);
    }
  }
  expect(plans.length).toBeGreaterThanOrEqual(4);
  for (const plan of plans) {
    expect(plan).toMatch(/SEARCH entries USING INDEX entries_name \(parent=\? AND name=\?\)/u);
    expect(plan).not.toMatch(/entries_kind/u);
  }
  expect(findInScope(db, library, { directoryId: 'Trips', recursive: true }, asked)).toEqual([
    expect.objectContaining({ id: 'Trips/1.jpg', kind: 'image' }),
    expect.objectContaining({ id: 'Trips/Beach/52.mov', kind: 'video' }),
  ]);
});

test('an entry is found by its ID through `entries_name`, whatever its folder holds', () => {
  const database = openDatabase();
  const catalog = openCatalog('/library', database);
  const { db, library } = catalog;
  const listed = [
    entry('Trips'),
    ...Array.from({ length: 50 }, (_entry, index) => entry(`Trips/${index}`)),
    entry('Trips/Beach/a.jpg'),
  ];
  catalog.write([{ entries: listed, kind: 'list' }]);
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

  expect(entryAt(db, library, 'Trips/7')).toMatchObject({ id: 'Trips/7', kind: 'directory' });
  expect(entryAt(db, library, 'Trips/Beach/a.jpg')).toMatchObject({ kind: 'image' });
  expect(entryAt(db, library, '.')).toBeNull();
  expect(entryAt(db, library, 'Gone/a.jpg')).toBeNull();
  expect(plans.length).toBeGreaterThanOrEqual(4);
  for (const plan of plans) {
    expect(plan).toMatch(/SEARCH entries USING INDEX entries_name \(parent=\? AND name=\?\)/u);
    expect(plan).toMatch(/folders_path \(library=\? AND path=\?\)/u);
  }
});
