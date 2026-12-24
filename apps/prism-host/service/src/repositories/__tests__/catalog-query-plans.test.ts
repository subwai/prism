import { closeCatalogLookup, openCatalogLookup } from '#database/open';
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
import { expect, onTestFinished, test, vi } from 'vitest';

/** A migrated, empty host catalog, opened as the host's read-only lookups open it. */
async function openEmptyHostCatalog() {
  const folder = await mkdtemp(path.join(tmpdir(), 'prism-host-plans-'));
  onTestFinished(() => rm(folder, { force: true, recursive: true }));
  const prepared = prepareHostCatalog(path.join(folder, 'library-catalog.db'));
  if (prepared.kind !== 'ready') {
    throw new Error('The test catalog did not open.');
  }
  // Opening it once makes its tables and the library's row.
  const catalog = Catalog.inProcess(prepared.files, STANDALONE_ROOT, { views: false });
  await catalog.call('catalogMeta');
  await catalog.close();
  const lookup = openCatalogLookup(prepared.files.file);
  onTestFinished(() => closeCatalogLookup(lookup));
  return lookup;
}

/** The query plan of each statement `run` reads with. */
function plansOf(lookup: ReturnType<typeof openCatalogLookup>, run: () => void): string[] {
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

test('finds files by size and entries by path through their named indexes', async () => {
  const lookup = await openEmptyHostCatalog();
  const [bySize = ''] = plansOf(lookup, () =>
    findCatalogFilesOfSize(lookup, { after: 0, limit: 256, sizeBytes: 2_200_000 }),
  );
  expect(bySize).toMatch(/SEARCH e USING INDEX entries_size \(library=\? AND size=\?/u);
  expect(bySize).not.toMatch(/TEMP B-TREE/u);

  // A mirror pages through every entry, so each page goes on by the primary key with no sort.
  const [page = ''] = plansOf(lookup, () =>
    listCatalogEntriesAfter(lookup, { after: 4096, limit: 4096 }),
  );
  expect(page).toBe(
    'SEARCH e USING INTEGER PRIMARY KEY (rowid>?)\nSEARCH f USING INTEGER PRIMARY KEY (rowid=?)',
  );

  const [byPath = ''] = plansOf(lookup, () =>
    findCatalogEntryInFolder(lookup, { folderId: 'Trips/2026', name: 'IMG_1.jpg' }),
  );
  expect(byPath).toMatch(/SEARCH f USING (?:COVERING )?INDEX folders_path/u);
  expect(byPath).toMatch(/SEARCH e USING (?:COVERING )?INDEX entries_name/u);

  const [inFolder = ''] = plansOf(lookup, () => listCatalogEntriesInFolder(lookup, 'Trips/2026'));
  expect(inFolder).toMatch(/SEARCH f USING (?:COVERING )?INDEX folders_path/u);
  expect(inFolder).toMatch(/SEARCH e USING (?:COVERING )?INDEX entries_name \(parent=\?\)/u);
});

test('counts what a folder holds through its named indexes, never the whole library', async () => {
  const lookup = await openEmptyHostCatalog();
  const [inside = ''] = plansOf(lookup, () =>
    countCatalogEntriesInside(lookup, { folderId: 'Trips', limit: 501 }),
  );
  expect(inside).toMatch(/SEARCH f USING (?:COVERING )?INDEX folders_path/u);
  expect(inside).toMatch(/SEARCH e USING (?:COVERING )?INDEX entries_name \(parent=\?\)/u);
  expect(inside).not.toMatch(/SCAN e/u);
});

test('counts a folder’s files for a move or a Trash run through the same indexes', async () => {
  const lookup = await openEmptyHostCatalog();
  const [files = ''] = plansOf(lookup, () => countCatalogFilesInside(lookup, 'Trips'));
  expect(files).toMatch(/SEARCH f USING (?:COVERING )?INDEX folders_path/u);
  expect(files).toMatch(/SEARCH e USING (?:COVERING )?INDEX entries_name \(parent=\?\)/u);
  expect(files).not.toMatch(/SCAN e/u);
});

test('pages through photos and videos by when they changed, without sorting', async () => {
  const lookup = await openEmptyHostCatalog();
  const [page = ''] = plansOf(lookup, () =>
    readMediaEntriesPage(lookup, { limit: 256, position: { changeNumber: 7, entry: 3 } }),
  );
  expect(page).toMatch(/SEARCH e USING INDEX entries_change \(library=\? AND change_number>\?\)/u);
  expect(page).not.toMatch(/TEMP B-TREE/u);
});
