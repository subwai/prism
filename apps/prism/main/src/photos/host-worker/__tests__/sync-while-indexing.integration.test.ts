import {
  type LoopbackHostFixture,
  startLoopbackHost,
} from '#photos/host-worker/__tests__/loopback-host';
import {
  makeLoopbackConfig,
  makeTestEntry,
  testTempDirectory,
} from '#photos/host-worker/__tests__/loopback-wire';
import { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { type CatalogSyncUpdate, HostSyncClient } from '#photos/host-worker/sync-client';
import { Catalog } from '@prism/catalog';
import { Listeners } from '@prism/shared';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

/** Lists photos numbered `from` up to `to` on the host, as its first check of the library does. */
async function listPhotosOnHost(host: LoopbackHostFixture, from: number, to: number) {
  host.catalog.write({
    entries: Array.from({ length: to - from }, (_entry, index) =>
      makeTestEntry(`photo-${from + index}.jpg`, 'image', String(1000 + from + index)),
    ),
    kind: 'list',
  });
  await host.catalog.committed();
}

/** Starts a client of `host` that keeps its own catalog in `directory`. */
function startSyncClient(host: LoopbackHostFixture, directory: string) {
  const catalogFile = path.join(directory, 'client-host.db');
  const catalogStore = new HostCatalogStore({
    catalogFile,
    connect: (files, root) => Catalog.inProcess(files, root, { views: true }),
  });
  const updates: CatalogSyncUpdate['kind'][] = [];
  const updated = new Listeners();
  const syncClient = new HostSyncClient({
    catalogStore,
    clientIdentity: host.clientIdentity,
    config: makeLoopbackConfig({
      cacheDirectory: path.join(directory, 'thumbs'),
      catalogFile,
      fingerprint: host.hostIdentity.fingerprint,
      identityFile: path.join(directory, 'unused.json'),
      libraryId: host.libraryId,
      port: host.port,
    }),
    initialBackoffMs: 50,
    onCatalogUpdated: (update) => {
      updates.push(update.kind);
      updated.tell();
      return Promise.resolve();
    },
  });
  onTestFinished(async () => {
    await syncClient.close();
    await catalogStore.close();
  });
  syncClient.start();

  const hasPhoto = (id: string) =>
    catalogStore.withCatalog(async (catalog) => (await catalog.call('entryAt', id)) !== null);
  return {
    updates,
    /** Settles once the client's own catalog has the photo. */
    async waitForPhoto(id: string) {
      for (;;) {
        const nextUpdate = Promise.withResolvers<null>();
        const stopListening = updated.add(() => nextUpdate.resolve(null));
        const isThere = await hasPhoto(id);
        if (!isThere) {
          await nextUpdate.promise;
        }
        stopListening();
        if (isThere) {
          return;
        }
      }
    },
    whenIdle: syncClient.whenSyncIdle,
  };
}

/** Tells the host's clients that its catalog changed. */
async function pushCatalogChanged(host: LoopbackHostFixture) {
  const meta = await host.catalog.call('catalogMeta');
  await host.pushEvent({
    catalogEpoch: meta?.epoch ?? '',
    detailsOnly: false,
    kind: 'catalog-changed',
    latestChangeNumber: meta?.changeNumber ?? 0,
    libraryId: host.libraryId,
    timestampMs: Date.now(),
  });
}

/** A host that made its snapshot when it had listed 10 photos. */
async function startHostWithEarlySnapshot(directory: string) {
  const host = await startLoopbackHost(directory);
  onTestFinished(() => host.close());
  await listPhotosOnHost(host, 0, 10);
  await host.rebuildSnapshot();
  return host;
}

test('shows what a host has listed since its last snapshot, however much that is', async () => {
  const directory = await testTempDirectory('prism-host-indexing-');
  const host = await startHostWithEarlySnapshot(directory);
  await listPhotosOnHost(host, 10, 130);

  const client = startSyncClient(host, directory);
  await client.waitForPhoto('photo-129.jpg');
  expect(client.updates).toEqual(['snapshot', 'catchUp']);
});

test('doesn’t download the same snapshot again as the host lists much more', async () => {
  const directory = await testTempDirectory('prism-host-same-snapshot-');
  const host = await startHostWithEarlySnapshot(directory);
  const client = startSyncClient(host, directory);
  await client.waitForPhoto('photo-9.jpg');
  await client.whenIdle();

  await listPhotosOnHost(host, 10, 130);
  await pushCatalogChanged(host);
  await client.waitForPhoto('photo-129.jpg');
  expect(client.updates).toEqual(['snapshot', 'catchUp']);
  expect(host.snapshotRequests).toHaveLength(1);
});

test('downloads a newer snapshot when much of the library changed since the last sync', async () => {
  const directory = await testTempDirectory('prism-host-newer-snapshot-');
  const host = await startHostWithEarlySnapshot(directory);
  const client = startSyncClient(host, directory);
  await client.waitForPhoto('photo-9.jpg');
  await client.whenIdle();

  await listPhotosOnHost(host, 10, 130);
  await host.rebuildSnapshot();
  await listPhotosOnHost(host, 130, 140);
  await pushCatalogChanged(host);
  await client.waitForPhoto('photo-139.jpg');
  expect(client.updates).toEqual(['snapshot', 'snapshot', 'catchUp']);
});
