import { details, entry } from '#__tests__/fixtures';
import { catalogDatabase } from '#database/catalog-database';
import { STANDALONE_ROOT } from '#database/connections';
import { openIndexToRead, openIndexToWrite, prepareHostCatalog } from '#database/photo-index/open';
import { readCatalogMeta, rotateEpoch } from '#repositories/catalog-meta';
import { hasStoredTreeListing } from '#repositories/tree-listings';
import { applyCatchUpToFile } from '#services/catch-up/cow-swap';
import { readChangesSince } from '#services/catch-up/read-changes';
import { CATCH_UP_PAGE_SIZE } from '#services/catch-up/types';
import { buildSnapshotFromFile } from '#services/snapshots/build-snapshot';
import { restoreSnapshot } from '#services/snapshots/restore-snapshot';
import { TREE_LISTING_FORMAT } from '#services/tree/tree-listing';
import { Catalog } from '#threads/client';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

async function tempDir() {
  const directory = await mkdtemp(path.join(tmpdir(), 'catalog-catch-up-'));
  onTestFinished(() => rm(directory, { force: true, recursive: true }));
  return directory;
}

async function createHostAndClient(directory: string) {
  const hostFile = path.join(directory, 'host.db');
  const snapshotFile = path.join(directory, 'initial.db.zst');
  const clientFile = path.join(directory, 'client.db');

  const hostPrepared = prepareHostCatalog(hostFile);
  if (hostPrepared.kind !== 'ready') {
    throw new Error('Expected ready host catalog.');
  }
  const host = Catalog.inProcess(hostPrepared.files, STANDALONE_ROOT, { views: false });
  host.write({
    entries: [entry('Trips'), entry('Trips/a.jpg'), entry('Trips/b.jpg')],
    kind: 'list',
  });
  host.write({ folderId: 'Trips', kind: 'markIndexed' });
  await host.committed();
  await host.call('rate', 'Trips', 3);

  await buildSnapshotFromFile(hostFile, { outputFile: snapshotFile });
  await restoreSnapshot({ snapshotFile, targetFile: clientFile });
  return { clientFile, host, hostFile };
}

test('multi-page catch-up (>4096 rows) preserves host IDs, suppresses local triggers, and supports CoW clone swap', async () => {
  const directory = await tempDir();
  const { clientFile, host, hostFile } = await createHostAndClient(directory);
  onTestFinished(() => host.close());

  const bulk = Array.from({ length: 4200 }, (_unused, index) => entry(`Bulk/photo-${index}.jpg`));
  host.write({ entries: [entry('Bulk'), ...bulk], kind: 'list' });
  host.write({
    details: [
      details('Trips/a.jpg', {
        camera: 'Nikon Z8',
        rating: 5,
        siteCounts: { approvalPercent: 90, countedMs: 1000, likeCount: 18, viewCount: 20 },
        tags: ['favorite', 'raw'],
      }),
    ],
    kind: 'storeDetails',
  });
  host.write({ ids: ['Trips/b.jpg'], kind: 'remove' });
  host.write({ folderId: 'Bulk', kind: 'markIndexed' });
  await host.committed();
  await host.call('rate', 'Bulk', 5);
  await host.call('rate', 'Trips', null);

  let pageCount = 0;
  const result = await applyCatchUpToFile({
    batchSize: CATCH_UP_PAGE_SIZE,
    cloneMode: 'auto',
    fetchPage: (request) => {
      pageCount += 1;
      return host.call('readChangesSince', request);
    },
    minEntriesForRatio: 100_000,
    targetFile: clientFile,
  });

  expect(result.kind).toBe('applied');
  if (result.kind !== 'applied') {
    throw new Error('Expected applied catch-up.');
  }
  expect(pageCount).toBeGreaterThanOrEqual(2);
  if (process.platform === 'darwin') {
    expect(result.strategy).toBe('cowClone');
  }
  expect(result.result.treeChanged).toBe(true);
  expect(result.result.onlyDetails).toBe(false);

  const hostDb = openIndexToRead(hostFile);
  const clientDb = openIndexToRead(clientFile);
  onTestFinished(() => {
    hostDb.close();
    clientDb.close();
  });

  expect(readCatalogMeta(catalogDatabase(clientDb))?.changeNumber).toBe(
    readCatalogMeta(catalogDatabase(hostDb))?.changeNumber,
  );
  // Client suppressed local tombstone triggers during catch-up.
  expect(clientDb.prepare('SELECT count(*) AS total FROM removed_rows').get()).toEqual({
    total: 0,
  });
  expect(
    clientDb
      .prepare("SELECT entry, name, rating, like_count FROM entries WHERE name = 'a.jpg'")
      .get(),
  ).toEqual(
    hostDb
      .prepare("SELECT entry, name, rating, like_count FROM entries WHERE name = 'a.jpg'")
      .get(),
  );
  expect(clientDb.prepare('SELECT count(*) AS total FROM entries').get()).toEqual(
    hostDb.prepare('SELECT count(*) AS total FROM entries').get(),
  );
  expect(clientDb.prepare('SELECT folder, path, entry FROM folders ORDER BY folder').all()).toEqual(
    hostDb.prepare('SELECT folder, path, entry FROM folders ORDER BY folder').all(),
  );
  expect(clientDb.prepare('SELECT path, rating FROM folder_ratings ORDER BY path').all()).toEqual([
    { path: 'Bulk', rating: 5 },
  ]);
  expect(hasStoredTreeListing(catalogDatabase(clientDb), 1, TREE_LISTING_FORMAT)).toBe(true);
});

test('batched WAL fallback applies catch-up and re-created ratings survive older tombstones', async () => {
  const directory = await tempDir();
  const { clientFile, host } = await createHostAndClient(directory);
  onTestFinished(() => host.close());

  await host.call('rate', 'Trips', null);
  await host.call('rate', 'Trips', 5);
  host.write({ entries: [entry('Trips/c.jpg')], kind: 'list' });
  await host.committed();

  const result = await applyCatchUpToFile({
    batchSize: 2,
    cloneMode: 'never',
    fetchPage: (request) => host.call('readChangesSince', request),
    minEntriesForRatio: 100_000,
    targetFile: clientFile,
  });

  expect(result.kind).toBe('applied');
  if (result.kind !== 'applied') {
    throw new Error('Expected applied result.');
  }
  expect(result.strategy).toBe('batchedWal');

  const prepared = prepareHostCatalog(clientFile);
  if (prepared.kind !== 'ready') {
    throw new Error('Expected ready client catalog.');
  }
  const client = Catalog.inProcess(prepared.files, STANDALONE_ROOT);
  onTestFinished(() => client.close());
  expect(await client.call('entryAt', 'Trips')).toMatchObject({ id: 'Trips', rating: 5 });
  expect(await client.call('entryAt', 'Trips/c.jpg')).toMatchObject({ id: 'Trips/c.jpg' });
});

test('10% structural threshold recommends snapshot, while details-only changes do not trigger it', async () => {
  const directory = await tempDir();
  const hostFile = path.join(directory, 'host.db');
  const snapshotFile = path.join(directory, 'snap.db.zst');
  const clientFile = path.join(directory, 'client.db');

  const hostPrepared = prepareHostCatalog(hostFile);
  if (hostPrepared.kind !== 'ready') {
    throw new Error('Expected ready host.');
  }
  const host = Catalog.inProcess(hostPrepared.files, STANDALONE_ROOT, { views: false });
  onTestFinished(() => host.close());

  // Seed 200 photos so 10% threshold = 20 structural changes.
  const photos = Array.from({ length: 200 }, (_unused, index) => entry(`p-${index}.jpg`));
  host.write({ entries: photos, kind: 'list' });
  await host.committed();
  await buildSnapshotFromFile(hostFile, { outputFile: snapshotFile });
  await restoreSnapshot({ snapshotFile, targetFile: clientFile });
  const baselineMeta = await host.call('catalogMeta');

  // Update details ONLY on 100 photos (50% of library) — must NOT trigger snapshot threshold.
  host.write({
    details: Array.from({ length: 100 }, (_unused, index) =>
      details(`p-${index}.jpg`, { camera: 'Canon R5', rating: 4 }),
    ),
    kind: 'storeDetails',
  });
  await host.committed();

  const detailsRecommendation = await host.call('recommendCatchUp', {
    expectedEpoch: baselineMeta?.epoch,
    minEntriesForRatio: 100,
    sinceChangeNumber: baselineMeta?.changeNumber ?? 0,
    snapshotRatio: 0.1,
  });
  expect(detailsRecommendation.kind).toBe('catchUp');
  expect(detailsRecommendation.structuralChanges).toBe(0);

  const detailsCatchUp = await applyCatchUpToFile({
    fetchPage: (request) => host.call('readChangesSince', request),
    minEntriesForRatio: 100,
    snapshotRatio: 0.1,
    targetFile: clientFile,
  });
  expect(detailsCatchUp.kind).toBe('applied');
  if (detailsCatchUp.kind !== 'applied') {
    throw new Error('Expected applied details-only catch-up.');
  }
  expect(detailsCatchUp.result.onlyDetails).toBe(true);
  expect(detailsCatchUp.result.structuralRows).toBe(0);

  // Add 30 new structural entries (> 10% of 230) -> recommends fresh snapshot.
  const afterDetails = await host.call('catalogMeta');
  const added = Array.from({ length: 30 }, (_unused, index) => entry(`new-${index}.jpg`));
  host.write({ entries: added, kind: 'list' });
  await host.committed();

  const structuralRecommendation = await host.call('recommendCatchUp', {
    expectedEpoch: afterDetails?.epoch,
    minEntriesForRatio: 100,
    sinceChangeNumber: afterDetails?.changeNumber ?? 0,
    snapshotRatio: 0.1,
  });
  expect(structuralRecommendation).toMatchObject({ kind: 'snapshot', reason: 'tooManyChanges' });

  const abortedCatchUp = await applyCatchUpToFile({
    cloneMode: 'auto',
    fetchPage: (request) => host.call('readChangesSince', request),
    minEntriesForRatio: 100,
    snapshotRatio: 0.1,
    targetFile: clientFile,
  });
  expect(abortedCatchUp).toMatchObject({ kind: 'requiresSnapshot', reason: 'tooManyChanges' });

  // Rotating host epoch also returns requiresSnapshot (epochChanged).
  const hostRaw = openIndexToWrite(hostFile);
  rotateEpoch(catalogDatabase(hostRaw));
  hostRaw.close();
  const epochResult = await applyCatchUpToFile({
    fetchPage: (request) => {
      const db = openIndexToRead(hostFile);
      try {
        return readChangesSince(catalogDatabase(db), 1, request);
      } finally {
        db.close();
      }
    },
    targetFile: clientFile,
  });
  expect(epochResult).toMatchObject({ kind: 'requiresSnapshot', reason: 'epochChanged' });
});

test('a catch-up names the folders that entries or folders left, by their paths before it', async () => {
  const directory = await tempDir();
  const { clientFile, host } = await createHostAndClient(directory);
  onTestFinished(() => host.close());

  host.write({
    entries: [entry('Album'), entry('Album/Inner'), entry('Album/c.jpg')],
    kind: 'list',
  });
  await host.committed();
  const first = await applyCatchUpToFile({
    cloneMode: 'never',
    fetchPage: (request) => host.call('readChangesSince', request),
    targetFile: clientFile,
  });
  // Only additions: nothing left a folder.
  expect(first.kind === 'applied' && first.result.vacatedFolders).toEqual([]);

  host.write({ ids: ['Trips/a.jpg'], kind: 'remove' });
  await host.call('move', 'Trips/b.jpg', 'Album/b.jpg');
  await host.call('move', 'Album/Inner', 'Album/Outer');
  await host.call('rate', 'Album/c.jpg', 4);
  await host.committed();
  const second = await applyCatchUpToFile({
    cloneMode: 'never',
    fetchPage: (request) => host.call('readChangesSince', request),
    targetFile: clientFile,
  });
  expect(second.kind === 'applied' && second.result.vacatedFolders.toSorted()).toEqual([
    'Album',
    'Trips',
  ]);
  expect(second.kind === 'applied' && second.result.renamedFolders).toEqual([
    { from: 'Album/Inner', to: 'Album/Outer' },
  ]);
});
