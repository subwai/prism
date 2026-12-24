import {
  type CatalogLookupConnection,
  closeCatalogLookup,
  openCatalogLookup,
} from '#database/open';
import {
  countCatalogEntriesInside,
  countCatalogFilesInside,
  findCatalogEntryInFolder,
  findCatalogFilesOfSize,
  listCatalogEntriesAfter,
  listCatalogEntriesInFolder,
  readMediaEntriesPage,
} from '#repositories/catalog-entries';
import { Catalog, prepareHostCatalog, STANDALONE_ROOT } from '@prism/catalog';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { SQLInputValue } from 'node:sqlite';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';

let folder: string;
let lookup: CatalogLookupConnection;

beforeAll(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'prism-host-plans-'));
  const prepared = prepareHostCatalog(path.join(folder, 'library-catalog.db'));
  if (prepared.kind !== 'ready') {
    throw new Error('The test catalog did not open.');
  }
  // Opening it once makes its tables and the library's row.
  const catalog = Catalog.inProcess(prepared.files, STANDALONE_ROOT, { views: false });
  await catalog.call('catalogMeta');
  await catalog.close();
  lookup = openCatalogLookup(prepared.files.file);
});

afterAll(async () => {
  closeCatalogLookup(lookup);
  await rm(folder, { force: true, recursive: true });
});

/** The query plan of each statement `run` reads with. */
function plansOf(run: () => void): string[] {
  const plans: string[] = [];
  const prepare = lookup.prepare.bind(lookup);
  const spy = vi.spyOn(lookup, 'prepare').mockImplementation((text) => {
    const explain = prepare(`EXPLAIN QUERY PLAN ${text}`);
    const statement = prepare(text);
    const recordPlan = (params: SQLInputValue[]) => {
      plans.push(
        explain
          .all(...params)
          .map((row) => String(row.detail))
          .join('\n'),
      );
    };
    const all = statement.all.bind(statement);
    const get = statement.get.bind(statement);
    vi.spyOn(statement, 'all').mockImplementation((...params) => {
      recordPlan(params as SQLInputValue[]);
      return all(...params);
    });
    vi.spyOn(statement, 'get').mockImplementation((...params) => {
      recordPlan(params as SQLInputValue[]);
      return get(...params);
    });
    return statement;
  });
  try {
    run();
  } finally {
    spy.mockRestore();
  }
  return plans;
}

test('finds files by size and entries by path through their named indexes', () => {
  const [bySize = ''] = plansOf(() =>
    findCatalogFilesOfSize(lookup, { after: 0, limit: 256, sizeBytes: 2_200_000 }),
  );
  expect(bySize).toMatch(/SEARCH e USING INDEX entries_size \(library=\? AND size=\?/u);
  expect(bySize).not.toMatch(/TEMP B-TREE/u);

  // A mirror pages through every entry, so each page goes on by the primary key with no sort.
  const [page = ''] = plansOf(() => listCatalogEntriesAfter(lookup, { after: 4096, limit: 4096 }));
  expect(page).toBe(
    'SEARCH e USING INTEGER PRIMARY KEY (rowid>?)\nSEARCH f USING INTEGER PRIMARY KEY (rowid=?)',
  );

  const [byPath = ''] = plansOf(() =>
    findCatalogEntryInFolder(lookup, { folderId: 'Trips/2026', name: 'IMG_1.jpg' }),
  );
  expect(byPath).toMatch(/SEARCH f USING (?:COVERING )?INDEX folders_path/u);
  expect(byPath).toMatch(/SEARCH e USING (?:COVERING )?INDEX entries_name/u);

  const [inFolder = ''] = plansOf(() => listCatalogEntriesInFolder(lookup, 'Trips/2026'));
  expect(inFolder).toMatch(/SEARCH f USING (?:COVERING )?INDEX folders_path/u);
  expect(inFolder).toMatch(/SEARCH e USING (?:COVERING )?INDEX entries_name \(parent=\?\)/u);
});

test('counts what a folder holds through its named indexes, never the whole library', () => {
  const [inside = ''] = plansOf(() =>
    countCatalogEntriesInside(lookup, { folderId: 'Trips', limit: 501 }),
  );
  expect(inside).toMatch(/SEARCH f USING (?:COVERING )?INDEX folders_path/u);
  expect(inside).toMatch(/SEARCH e USING (?:COVERING )?INDEX entries_name \(parent=\?\)/u);
  expect(inside).not.toMatch(/SCAN e/u);
});

test('counts a folder’s files for a move or a Trash run through the same indexes', () => {
  const [files = ''] = plansOf(() => countCatalogFilesInside(lookup, 'Trips'));
  expect(files).toMatch(/SEARCH f USING (?:COVERING )?INDEX folders_path/u);
  expect(files).toMatch(/SEARCH e USING (?:COVERING )?INDEX entries_name \(parent=\?\)/u);
  expect(files).not.toMatch(/SCAN e/u);
});

test('pages through photos and videos by when they changed, without sorting', () => {
  const [page = ''] = plansOf(() =>
    readMediaEntriesPage(lookup, { limit: 256, position: { changeNumber: 7, entry: 3 } }),
  );
  expect(page).toMatch(/SEARCH e USING INDEX entries_change \(library=\? AND change_number>\?\)/u);
  expect(page).not.toMatch(/TEMP B-TREE/u);
});
