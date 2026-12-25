import { details, entry, openDatabase } from '#__tests__/fixtures';
import { catalogDatabase } from '#database/catalog-database';
import { ensureCatalogMeta, readCatalogMeta } from '#repositories/catalog-meta';
import { registerLibrary } from '#repositories/libraries';
import { hasStoredTreeListing } from '#repositories/tree-listings';
import { applyCatchUpPages } from '#services/catch-up/apply-changes';
import { readChangesSince } from '#services/catch-up/read-changes';
import { storeTreeListing, TREE_LISTING_FORMAT } from '#services/tree/tree-listing';
import { writeCatalog } from '#services/writes/write-catalog';
import { expect, test } from 'vitest';

test('finishCatchUp invalidates stale tree_listings on tree changes without rebuilding and preserves it on details-only catch-ups', () => {
  const hostRaw = openDatabase();
  const clientRaw = openDatabase();
  const hostDb = catalogDatabase(hostRaw);
  const clientDb = catalogDatabase(clientRaw);
  const hostLibrary = registerLibrary(hostDb, '/');
  const clientLibrary = registerLibrary(clientDb, '/');
  const hostMeta = ensureCatalogMeta(hostDb);

  writeCatalog(hostDb, hostLibrary, [
    { entries: [entry('Trips'), entry('Trips/a.jpg')], kind: 'list' },
    { folderId: 'Trips', kind: 'markIndexed' },
  ]);
  const initialPage = readChangesSince(hostDb, hostLibrary, { sinceChangeNumber: 0 });
  expect(initialPage.kind).toBe('page');
  if (initialPage.kind !== 'page') {
    throw new Error('Expected initial catch-up page.');
  }
  applyCatchUpPages(clientDb, clientLibrary, [initialPage.page]);
  storeTreeListing(clientDb, clientLibrary);
  expect(hasStoredTreeListing(clientDb, clientLibrary, TREE_LISTING_FORMAT)).toBe(true);

  // Details-only catch-up keeps the valid stored tree listing intact.
  writeCatalog(hostDb, hostLibrary, [
    { details: [details('Trips/a.jpg', { camera: 'Leica Q3', rating: 5 })], kind: 'storeDetails' },
  ]);
  const detailsPage = readChangesSince(hostDb, hostLibrary, {
    expectedEpoch: hostMeta.epoch,
    sinceChangeNumber: initialPage.page.toChangeNumber,
  });
  expect(detailsPage.kind).toBe('page');
  if (detailsPage.kind !== 'page') {
    throw new Error('Expected details page.');
  }
  const detailsResult = applyCatchUpPages(clientDb, clientLibrary, [detailsPage.page]);
  expect(detailsResult.onlyDetails).toBe(true);
  expect(detailsResult.treeChanged).toBe(false);
  expect(hasStoredTreeListing(clientDb, clientLibrary, TREE_LISTING_FORMAT)).toBe(true);

  // Tree-affecting catch-up invalidates the stored tree listing without rebuilding synchronously.
  writeCatalog(hostDb, hostLibrary, [{ entries: [entry('NewFolder')], kind: 'list' }]);
  const treePage = readChangesSince(hostDb, hostLibrary, {
    expectedEpoch: hostMeta.epoch,
    sinceChangeNumber: detailsPage.page.toChangeNumber,
  });
  expect(treePage.kind).toBe('page');
  if (treePage.kind !== 'page') {
    throw new Error('Expected tree page.');
  }
  const treeResult = applyCatchUpPages(clientDb, clientLibrary, [treePage.page]);
  expect(treeResult.treeChanged).toBe(true);
  expect(hasStoredTreeListing(clientDb, clientLibrary, TREE_LISTING_FORMAT)).toBe(false);

  // Empty page list leaves catalog_meta intact.
  const beforeEmpty = readCatalogMeta(clientDb);
  const emptyResult = applyCatchUpPages(clientDb, clientLibrary, []);
  expect(emptyResult.appliedRows).toBe(0);
  expect(readCatalogMeta(clientDb)).toEqual(beforeEmpty);
});
