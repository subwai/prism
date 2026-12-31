import { startLoopbackHost } from '#photos/host-worker/__tests__/loopback-host';
import {
  makeLoopbackConfig,
  makeTestEntry,
  makeTestSpec,
  testHostEdits,
  testPinnedOriginals,
  testTempDirectory,
} from '#photos/host-worker/__tests__/loopback-wire';
import { HostWorkerBackend } from '#photos/host-worker/backend';
import { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { LibraryHosts } from '#photos/host-worker/library-hosts';
import { type CatalogSyncUpdate, HostSyncClient } from '#photos/host-worker/sync-client';
import { HostThumbnailStreamer } from '#photos/host-worker/thumbnail-stream';
import { HostViews } from '#photos/host-worker/views';
import { Catalog } from '@prism/catalog';
import { thumbnailCache } from '@prism/media';
import { JOB_KINDS, treeListingFromText, type ViewState } from '@prism/shared';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';

function waitForEvent<Value>(
  subscribe: (resolve: (value: Value) => void) => () => void,
  timeoutMs = 5000,
): Promise<Value> {
  return new Promise<Value>((resolve, reject) => {
    const state: { unsubscribe?: () => void } = {};
    const timer = setTimeout(() => {
      state.unsubscribe?.();
      reject(new Error(`Timed out waiting after ${timeoutMs}ms.`));
    }, timeoutMs);
    state.unsubscribe = subscribe((value) => {
      clearTimeout(timer);
      state.unsubscribe?.();
      resolve(value);
    });
  });
}

describe('host-worker initial snapshot, incremental catch-up, epoch rotation, and live push', () => {
  it('downloads initial snapshot, updates open views via live NDJSON catch-up, and handles epoch rotation', async () => {
    const dir = await testTempDirectory('prism-host-sync-');
    const host = await startLoopbackHost(dir);
    onTestFinished(() => host.close());

    host.catalog.write({
      entries: [
        makeTestEntry('Trips', 'directory', '10'),
        makeTestEntry('Trips/beach.jpg', 'image', '11'),
        makeTestEntry('Trips/sunset.jpg', 'image', '12'),
      ],
      kind: 'list',
    });
    host.catalog.write({ folderId: '.', kind: 'markIndexed' });
    host.catalog.write({ folderId: 'Trips', kind: 'markIndexed' });
    host.catalog.write({
      details: [
        {
          exif: { camera: 'Fujifilm X-T5', rating: 4 },
          id: 'Trips/beach.jpg',
          modifiedMs: 2000,
          size: 4096,
        },
      ],
      kind: 'storeDetails',
    });
    await host.catalog.committed();
    await host.rebuildSnapshot();

    const clientCatalogFile = path.join(dir, 'client-host.db');
    const cacheDir = path.join(dir, 'thumbs');
    const catalogStore = new HostCatalogStore({
      catalogFile: clientCatalogFile,
      connect: (files, root) => Catalog.inProcess(files, root, { views: true }),
    });
    const views = new HostViews(catalogStore);
    const waiters: ((entry: { update: CatalogSyncUpdate; views: ViewState[] }) => void)[] = [];
    const nextUpdate = () =>
      new Promise<{ update: CatalogSyncUpdate; views: ViewState[] }>((resolve) => {
        waiters.push(resolve);
      });

    const config = makeLoopbackConfig({
      cacheDirectory: cacheDir,
      catalogFile: clientCatalogFile,
      fingerprint: host.hostIdentity.fingerprint,
      identityFile: path.join(dir, 'unused.json'),
      libraryId: host.libraryId,
      port: host.port,
    });
    const syncClient = new HostSyncClient({
      catalogStore,
      clientIdentity: host.clientIdentity,
      config,
      initialBackoffMs: 50,
      onCatalogUpdated: async (update) => {
        const refreshed =
          update.kind === 'snapshot' || update.wasSwapped
            ? await views.reloadAfterCatalogSwap()
            : [];
        for (const resolve of waiters.splice(0)) {
          resolve({ update, views: refreshed });
        }
      },
    });
    const hosts = new LibraryHosts({
      clientIdentity: host.clientIdentity,
      config,
      syncClient,
    });
    const thumbnails = new HostThumbnailStreamer({
      cache: thumbnailCache(cacheDir),
      catalogStore,
      getHost: () => hosts.current(),
      sendThumbnail: () => null,
    });
    const backend = new HostWorkerBackend({
      catalogStore,
      edits: testHostEdits({ catalogStore, views }),
      hosts,
      libraryName: 'Family Photos',
      pinned: testPinnedOriginals({ catalogStore }),
      syncClient,
      thumbnails,
      views,
    });
    onTestFinished(async () => {
      thumbnails.close();
      await syncClient.close();
      views.closeAll();
      await catalogStore.close();
    });

    const initialSync = nextUpdate();
    syncClient.start();
    expect((await initialSync).update).toEqual({ kind: 'snapshot' });

    const wholeTree = treeListingFromText(await backend.listWholeTree());
    const treeIds = wholeTree.folders.flatMap(([, subfolders]) => subfolders.map(([id]) => id));
    expect(treeIds).toContain('Trips');
    expect(await backend.getEntry('Trips/beach.jpg')).toMatchObject({
      id: 'Trips/beach.jpg',
      rating: 4,
    });
    expect(await backend.getFolderState('Trips')).toEqual({
      error: null,
      missing: false,
      read: true,
    });
    const hostBeachNumber = await host.catalog.call('entryNumber', 'Trips/beach.jpg');
    expect(await backend.locateOriginal('Trips/beach.jpg')).toEqual({
      entry: hostBeachNumber,
      hostId: 'host-1',
      needsConversion: false,
    });
    expect(
      (await backend.readFileInfo('Trips/beach.jpg')).some((group) => group.name === 'Camera'),
    ).toBe(true);

    // Open a view before mutating the host catalog.
    const opened = await backend.openView(makeTestSpec('Trips'));
    expect(opened.count).toBe(2);
    expect(
      (await backend.viewRows(opened.viewId, opened.version, 0, 10))?.map((row) => row.id),
    ).toEqual(['Trips/beach.jpg', 'Trips/sunset.jpg']);

    // Mutate host catalog and push a live NDJSON catalog-changed event.
    host.catalog.write({
      entries: [makeTestEntry('Trips/mountain.jpg', 'image', '13')],
      kind: 'list',
    });
    host.catalog.write({ ids: ['Trips/sunset.jpg'], kind: 'remove' });
    await host.catalog.committed();
    const hostMeta = await host.catalog.call('catalogMeta');

    const generationBeforeCatchUp = catalogStore.generation;
    const viewUpdated = waitForEvent<ViewState>((resolve) =>
      views.onNewVersion((view) => {
        if (view.viewId === opened.viewId) {
          resolve(view);
        }
      }),
    );
    const catchUpDone = nextUpdate();
    await host.pushEvent({
      catalogEpoch: hostMeta?.epoch ?? '',
      detailsOnly: false,
      kind: 'catalog-changed',
      latestChangeNumber: hostMeta?.changeNumber ?? 0,
      libraryId: host.libraryId,
      timestampMs: Date.now(),
    });

    const second = await catchUpDone;
    expect(second.update).toMatchObject({ kind: 'catchUp', wasSwapped: false });
    expect(catalogStore.generation).toBe(generationBeforeCatchUp);
    const updatedView = await viewUpdated;
    expect(updatedView.version).toBeGreaterThan(opened.version);
    expect(
      (await backend.viewRows(opened.viewId, updatedView.version, 0, 10))?.map((row) => row.id),
    ).toEqual(['Trips/beach.jpg', 'Trips/mountain.jpg']);

    // Host epoch rotation forces a fresh snapshot restore and updates the open view cleanly.
    const rotated = await host.catalog.call('rotateEpoch');
    host.catalog.write({
      entries: [makeTestEntry('Trips/valley.jpg', 'image', '14')],
      kind: 'list',
    });
    await host.catalog.committed();
    await host.rebuildSnapshot();

    const snapshotAgain = nextUpdate();
    await host.pushEvent({
      catalogEpoch: rotated.epoch,
      detailsOnly: false,
      kind: 'catalog-changed',
      latestChangeNumber: rotated.changeNumber + 1,
      libraryId: host.libraryId,
      timestampMs: Date.now(),
    });
    const third = await snapshotAgain;
    expect(third.update).toEqual({ kind: 'snapshot' });
    expect(catalogStore.generation).toBe(generationBeforeCatchUp + 1);
    const afterRotateView = third.views.find((view) => view.viewId === opened.viewId);
    expect(afterRotateView?.version).toBeGreaterThan(updatedView.version);
    expect(afterRotateView?.count).toBe(3);
    expect(await backend.viewRows(opened.viewId, updatedView.version, 0, 10)).toBeNull();

    // Host activity push is mapped cleanly onto desktop Activity.
    const activityChanged = waitForEvent<boolean>((resolve) =>
      syncClient.onActivityChange(() => resolve(true)),
    );
    const zeroJobs = Object.fromEntries(
      JOB_KINDS.map((kind) => [kind, { running: 0, waiting: 0 }]),
    ) as Record<(typeof JOB_KINDS)[number], { running: number; waiting: number }>;
    await host.pushEvent({
      activity: {
        connectedClients: 1,
        details: { photos: 100, read: 55, unreadable: 1 },
        jobs: zeroJobs,
        lastCheck: null,
        offline: false,
        packedThumbnails: { built: 40, total: 100 },
        snapshotBuilding: false,
        updatedMs: Date.now(),
        waitingForLaunchCheck: false,
        walk: null,
      },
      kind: 'activity',
    });
    await activityChanged;
    expect(syncClient.activity().details).toEqual({ photos: 100, read: 55, unreadable: 1 });
    expect(syncClient.activity().offline).toBe(false);
  });
});
