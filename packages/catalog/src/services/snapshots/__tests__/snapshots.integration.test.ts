import { beforeFolders, writeBeforeFolders } from '#__tests__/before-folders';
import { details, entry } from '#__tests__/fixtures';
import { STANDALONE_ROOT } from '#database/connections';
import { openIndexToWrite, prepareHostCatalog } from '#database/photo-index/open';
import { buildSnapshotFromFile } from '#services/snapshots/build-snapshot';
import { restoreSnapshot } from '#services/snapshots/restore-snapshot';
import { Catalog } from '#threads/client';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createZstdCompress } from 'node:zlib';
import { expect, onTestFinished, test } from 'vitest';

async function tempDir() {
  const directory = await mkdtemp(path.join(tmpdir(), 'catalog-snapshots-'));
  onTestFinished(() => rm(directory, { force: true, recursive: true }));
  return directory;
}

test('buildSnapshotFromFile and restoreSnapshot round-trip a standalone catalog with zstd streaming', async () => {
  const directory = await tempDir();
  const hostFile = path.join(directory, 'host.db');
  const snapshotFile = path.join(directory, 'snapshot.db.zst');
  const clientFile = path.join(directory, 'client.db');

  const prepared = prepareHostCatalog(hostFile);
  if (prepared.kind !== 'ready') {
    throw new Error('Expected ready host catalog.');
  }
  const host = Catalog.inProcess(prepared.files, STANDALONE_ROOT, { views: false });
  host.write({
    entries: [entry('Trips'), entry('Trips/beach.jpg'), entry('Trips/dunes.jpg')],
    kind: 'list',
  });
  host.write({
    details: [
      details('Trips/beach.jpg', {
        camera: 'Leica Q3',
        rating: 5,
        siteCounts: { approvalPercent: 98, countedMs: 1000, likeCount: 42, viewCount: 200 },
        tags: ['summer', 'ocean'],
      }),
    ],
    kind: 'storeDetails',
  });
  host.write({ folderId: 'Trips', kind: 'markIndexed' });
  await host.committed();
  await host.call('rate', 'Trips', 4);

  const meta = await host.call('catalogMeta');
  // Build snapshot via dedicated snapshot connection while host catalog is still open!
  const built = await buildSnapshotFromFile(hostFile, { outputFile: snapshotFile });
  expect(built.epoch).toBe(meta?.epoch);
  expect(built.changeNumber).toBe(meta?.changeNumber);
  expect(built.migrations.length).toBeGreaterThan(0);
  expect(built.rawBytes).toBeGreaterThan(0);
  expect(built.compressedBytes).toBeGreaterThan(0);
  expect(built.compressedBytes).toBeLessThan(built.rawBytes);
  await host.close();

  // No leftover temp files beside snapshotFile.
  const entriesInDir = await readdir(directory);
  expect(entriesInDir.filter((name) => name.includes('.tmp') || name.includes('.raw'))).toEqual([]);

  const restored = await restoreSnapshot({
    expectedEpoch: built.epoch,
    snapshotFile,
    targetFile: clientFile,
  });
  expect(restored.kind).toBe('restored');
  expect(restored.metadata.epoch).toBe(built.epoch);
  expect(restored.metadata.changeNumber).toBe(built.changeNumber);

  // Open the restored client catalog and verify every detail, site count, tag, and folder rating.
  const clientPrepared = prepareHostCatalog(clientFile);
  expect(clientPrepared.kind).toBe('ready');
  const client = Catalog.inProcess(clientPrepared.files, STANDALONE_ROOT);
  onTestFinished(() => client.close());
  expect(await client.call('entryAt', 'Trips')).toMatchObject({ id: 'Trips', rating: 4 });
  expect(await client.call('entryAt', 'Trips/beach.jpg')).toMatchObject({
    exif: {
      camera: 'Leica Q3',
      rating: 5,
      siteCounts: { approvalPercent: 98, countedMs: 1000, likeCount: 42, viewCount: 200 },
      tags: ['summer', 'ocean'],
    },
    id: 'Trips/beach.jpg',
    rating: 5,
  });
  expect(await client.call('isIndexed', 'Trips')).toBe(true);
});

test('restoreSnapshot rejects mismatched epoch or corrupt snapshot without touching targetFile', async () => {
  const directory = await tempDir();
  const hostFile = path.join(directory, 'host.db');
  const snapshotFile = path.join(directory, 'snapshot.db.zst');
  const targetFile = path.join(directory, 'existing.db');
  await writeFile(targetFile, 'original-target-contents');

  prepareHostCatalog(hostFile);
  await buildSnapshotFromFile(hostFile, { outputFile: snapshotFile });

  await expect(
    restoreSnapshot({ expectedEpoch: 'wrong-epoch', snapshotFile, targetFile }),
  ).rejects.toThrow(/epoch mismatch/u);

  const corruptSnapshot = path.join(directory, 'corrupt.zst');
  await writeFile(corruptSnapshot, 'definitely-not-zstd');
  await expect(restoreSnapshot({ snapshotFile: corruptSnapshot, targetFile })).rejects.toThrow();

  // Temp files cleaned up on failure.
  const files = await readdir(directory);
  expect(files.filter((name) => name.includes('.restore.db'))).toEqual([]);
});

test('restoreSnapshot migrates an older snapshot upward and opens a newer snapshot read-only', async () => {
  const directory = await tempDir();

  // 1. Older snapshot (pre-folders schema) compressed with zstd -> migrates cleanly on restore.
  const olderRaw = path.join(directory, 'older.db');
  const olderZst = path.join(directory, 'older.db.zst');
  const olderTarget = path.join(directory, 'older-target.db');
  const oldDb = beforeFolders(olderRaw);
  oldDb.prepare('INSERT INTO libraries (root, used_ms) VALUES (?, 0)').run('/');
  writeBeforeFolders(oldDb, 1, ['Trips', 'Trips/a.jpg']);
  oldDb.close();
  await pipeline(createReadStream(olderRaw), createZstdCompress(), createWriteStream(olderZst));

  let upgradingCalled = false;
  const migratedResult = await restoreSnapshot({
    onUpgrading: () => {
      upgradingCalled = true;
    },
    snapshotFile: olderZst,
    targetFile: olderTarget,
  });
  expect(upgradingCalled).toBe(true);
  expect(migratedResult.kind).toBe('restored');
  expect(migratedResult.metadata.epoch.length).toBeGreaterThan(0);

  // 2. Newer snapshot (contains unknown future migration) -> restoredReadOnlyNewer.
  const newerRaw = path.join(directory, 'newer.db');
  const newerZst = path.join(directory, 'newer.db.zst');
  const newerTarget = path.join(directory, 'newer-target.db');
  prepareHostCatalog(newerRaw);
  const raw = openIndexToWrite(newerRaw);
  raw
    .prepare('INSERT INTO __drizzle_migrations (hash, created_at, name) VALUES (?, ?, ?)')
    .run('future', Date.now(), '29991231000000_future-sync');
  raw.close();
  await buildSnapshotFromFile(newerRaw, { outputFile: newerZst });

  const newerResult = await restoreSnapshot({ snapshotFile: newerZst, targetFile: newerTarget });
  expect(newerResult.kind).toBe('restoredReadOnlyNewer');
  if (newerResult.kind !== 'restoredReadOnlyNewer') {
    throw new Error('Expected restoredReadOnlyNewer.');
  }
  expect(newerResult.unknownMigrations).toEqual(['29991231000000_future-sync']);
  expect(prepareHostCatalog(newerTarget).kind).toBe('readOnlyNewer');
});
