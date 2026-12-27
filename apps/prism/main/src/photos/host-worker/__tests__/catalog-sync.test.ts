import {
  buildTestSnapshot,
  makeTestEntry,
  makeTestSpec,
  readChangesWireResponse,
  testTempDirectory,
} from '#photos/host-worker/__tests__/loopback-wire';
import { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { runCatalogSyncPass } from '#photos/host-worker/catalog-sync';
import { HostViews } from '#photos/host-worker/views';
import { Catalog, prepareHostCatalog, STANDALONE_ROOT } from '@prism/catalog';
import type { ViewState } from '@prism/shared';
import {
  type CatalogChangesRequest,
  HOST_API_PATHS,
  PRISM_HEADERS,
  type SnapshotMetadata,
  type SyncTransportClient,
} from '@prism/sync';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

/** Fake HTTP/2 transport backed by an in-process host `Catalog` for <100 ms unit tests. */
async function createFakeSyncHost(options: { views?: boolean } = {}) {
  const dir = await testTempDirectory('prism-catalog-sync-unit-');
  const hostFile = path.join(dir, 'host.db');
  const clientFile = path.join(dir, 'client.db');
  const snapshotFile = path.join(dir, 'host-snapshot.db.zst');

  const prepared = prepareHostCatalog(hostFile);
  if (prepared.kind !== 'ready') {
    throw new Error('Expected ready host catalog.');
  }
  const host = Catalog.inProcess(prepared.files, STANDALONE_ROOT, { views: false });
  onTestFinished(() => host.close());

  host.write({
    entries: [
      makeTestEntry('Trips', 'directory', '10'),
      makeTestEntry('Trips/a.jpg', 'image', '11'),
      makeTestEntry('Trips/b.jpg', 'image', '12'),
    ],
    kind: 'list',
  });
  host.write({ folderId: '.', kind: 'markIndexed' });
  host.write({ folderId: 'Trips', kind: 'markIndexed' });
  await host.committed();
  await host.call('storeTreeListingNow');

  // Seed the client catalog at the exact same epoch and change number (including WAL writes).
  const seedDb = new DatabaseSync(hostFile);
  try {
    seedDb.exec(`VACUUM INTO '${clientFile.replaceAll("'", "''")}'`);
  } finally {
    seedDb.close();
  }

  const catalogStore = new HostCatalogStore({
    catalogFile: clientFile,
    connect: (files, root) => Catalog.inProcess(files, root, { views: options.views ?? false }),
  });
  onTestFinished(() => catalogStore.close());

  const changeRequests: CatalogChangesRequest[] = [];
  let forceReason: 'epochChanged' | 'tombstonesPruned' | null = null;
  let cachedSnapshot: { bytes: Buffer; meta: SnapshotMetadata } | null = null;

  const buildSnapshot = async () => {
    cachedSnapshot = await buildTestSnapshot({
      catalog: host,
      catalogFile: hostFile,
      libraryId: 'lib-1',
      snapshotFile,
    });
    return cachedSnapshot;
  };

  const client = {
    close: () => Promise.resolve(),
    openStream: async (request: { path: string }) => {
      if (request.path !== HOST_API_PATHS.snapshotDownload) {
        throw new Error(`Unexpected stream path: ${request.path}`);
      }
      const { bytes, meta } = cachedSnapshot ?? (await buildSnapshot());
      return {
        body: Readable.from([bytes]),
        close: () => null,
        headers: {
          [PRISM_HEADERS.catalogEpoch]: meta.catalogEpoch,
          [PRISM_HEADERS.changeNumber]: String(meta.changeNumber),
          [PRISM_HEADERS.snapshotFormat]: String(meta.formatVersion),
          [PRISM_HEADERS.snapshotSha256]: meta.sha256,
        },
        status: 200,
      };
    },
    requestJson: async (request: { body?: unknown; path: string }) => {
      if (request.path === HOST_API_PATHS.snapshotMeta) {
        return { body: (cachedSnapshot ?? (await buildSnapshot())).meta, headers: {}, status: 200 };
      }
      if (request.path === HOST_API_PATHS.catalogChanges) {
        const body = request.body as CatalogChangesRequest;
        changeRequests.push(body);
        return {
          body: await readChangesWireResponse(host, body, forceReason),
          headers: {},
          status: 200,
        };
      }
      throw new Error(`Unexpected request path: ${request.path}`);
    },
  } as unknown as SyncTransportClient;

  const sync = async (overrides: Partial<Parameters<typeof runCatalogSyncPass>[0]> = {}) =>
    runCatalogSyncPass({
      catalogStore,
      client,
      hostEpoch: overrides.hostEpoch ?? (await host.call('catalogMeta'))?.epoch ?? null,
      requestTimeoutMs: 5000,
      signal: new AbortController().signal,
      ...overrides,
    });

  const entryAt = (id: string) => catalogStore.withCatalog((cat) => cat.call('entryAt', id));
  const writeEntries = async (entries: ReturnType<typeof makeTestEntry>[]) => {
    host.write({ entries, kind: 'list' });
    await host.committed();
  };

  return {
    buildSnapshot,
    catalogStore,
    changeRequests,
    entryAt,
    host,
    setForceRequiresSnapshot: (reason: 'epochChanged' | 'tombstonesPruned' | null) => {
      forceReason = reason;
    },
    sync,
    writeEntries,
  };
}

describe('runCatalogSyncPass incremental fast path and CoW fallback', () => {
  it('applies small structural and details-only catch-ups in-place without reopening the catalog', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { catalogStore, entryAt, host, sync, writeEntries } = await createFakeSyncHost({
      views: true,
    });
    const views = new HostViews(catalogStore);
    onTestFinished(() => views.closeAll());

    const replaced = vi.fn();
    catalogStore.onCatalogReplaced(replaced);
    const currentCatalog = () => catalogStore.withCatalog((catalog) => Promise.resolve(catalog));
    const catalogBefore = await currentCatalog();

    const opened = await views.open(makeTestSpec('Trips'));
    expect(opened.count).toBe(2);

    const viewUpdated = new Promise<ViewState>((resolve) => {
      const stop = views.onNewVersion((state) => {
        if (state.viewId === opened.viewId) {
          stop();
          resolve(state);
        }
      });
    });

    // 1. Small structural catch-up fits within the in-place page budget.
    await writeEntries([makeTestEntry('Trips/c.jpg', 'image', '13')]);

    expect(await sync()).toMatchObject({
      kind: 'updated',
      update: { kind: 'catchUp', onlyDetails: false, wasSwapped: false },
    });
    expect(catalogStore.generation).toBe(1);
    expect(replaced).not.toHaveBeenCalled();
    expect(await currentCatalog()).toBe(catalogBefore);

    // Open views update through ViewQueue without reloadAfterCatalogSwap().
    await vi.advanceTimersByTimeAsync(500);
    const nextView = await viewUpdated;
    expect(nextView.count).toBe(3);
    expect(nextView.version).toBeGreaterThan(opened.version);

    // 2. Details-only catch-up (continuous EXIF pushes) also applies in-place without a swap.
    host.write({
      details: [
        {
          exif: { camera: 'Fujifilm X100VI', rating: 5 },
          id: 'Trips/a.jpg',
          modifiedMs: 2000,
          size: 4096,
        },
      ],
      kind: 'storeDetails',
    });
    await host.committed();
    expect(await sync()).toMatchObject({
      kind: 'updated',
      update: { kind: 'catchUp', onlyDetails: true, treeChanged: false, wasSwapped: false },
    });
    expect(catalogStore.generation).toBe(1);
    expect(replaced).not.toHaveBeenCalled();
    expect(await currentCatalog()).toBe(catalogBefore);
    expect(await entryAt('Trips/a.jpg')).toMatchObject({ id: 'Trips/a.jpg', rating: 5 });

    // 3. Rating a photo rewrites the file (`list` + `storeDetails`): must report `onlyDetails: false`.
    const rated = makeTestEntry('Trips/b.jpg', 'image', '12');
    if (rated.metadata) {
      rated.metadata = { ...rated.metadata, modifiedMs: 3000, size: 4120 };
    }
    host.write({ entries: [rated], kind: 'list' });
    host.write({
      details: [{ exif: { rating: 4 }, id: 'Trips/b.jpg', modifiedMs: 3000, size: 4120 }],
      kind: 'storeDetails',
    });
    await host.committed();
    expect(await sync()).toMatchObject({
      kind: 'updated',
      update: { kind: 'catchUp', onlyDetails: false, wasSwapped: false },
    });
  });

  it('falls back to CoW swap for large catch-ups, reuses prefetched pages, and preserves prior in-place writes', async () => {
    const { catalogStore, changeRequests, entryAt, sync, writeEntries } =
      await createFakeSyncHost();
    const replaced = vi.fn();
    catalogStore.onCatalogReplaced(replaced);

    // First apply a small in-place catch-up so the WAL holds committed in-place rows.
    await writeEntries([makeTestEntry('Trips/in-place.jpg', 'image', '20')]);
    expect(await sync({ batchSize: 2, maxInPlacePages: 2 })).toMatchObject({
      kind: 'updated',
      update: { kind: 'catchUp', wasSwapped: false },
    });
    expect(catalogStore.generation).toBe(1);

    // Now write 6 entries so with batchSize=2 (3 pages > maxInPlacePages=2) catch-up uses CoW swap.
    changeRequests.length = 0;
    await writeEntries(
      Array.from({ length: 6 }, (_unused, index) =>
        makeTestEntry(`Trips/bulk-${index}.jpg`, 'image', String(30 + index)),
      ),
    );

    expect(await sync({ batchSize: 2, maxInPlacePages: 2 })).toMatchObject({
      kind: 'updated',
      update: { kind: 'catchUp', wasSwapped: true },
    });
    expect(catalogStore.generation).toBe(2);
    expect(replaced).toHaveBeenCalledTimes(1);
    // The 2 prefetched pages were NOT re-fetched over the network when falling back to CoW swap.
    expect(changeRequests.length).toBeLessThanOrEqual(4);
    expect(changeRequests[0]?.cursor).toBeUndefined();
    expect(changeRequests[1]?.cursor).toBeDefined();
    expect(await entryAt('Trips/in-place.jpg')).not.toBeNull();
    expect(await entryAt('Trips/bulk-5.jpg')).not.toBeNull();
  });

  it('falls back to snapshot restore on epoch mismatch or requiresSnapshot from the host', async () => {
    const {
      buildSnapshot,
      catalogStore,
      entryAt,
      host,
      setForceRequiresSnapshot,
      sync,
      writeEntries,
    } = await createFakeSyncHost();

    // 1. requiresSnapshot (tombstonesPruned) triggers snapshot restore when a newer snapshot exists.
    await writeEntries([makeTestEntry('Trips/after-prune.jpg', 'image', '40')]);
    await buildSnapshot();
    setForceRequiresSnapshot('tombstonesPruned');

    expect(await sync()).toEqual({ kind: 'updated', update: { kind: 'snapshot' } });
    expect(catalogStore.generation).toBe(2);
    expect(await entryAt('Trips/after-prune.jpg')).not.toBeNull();

    // 2. Host epoch mismatch triggers snapshot restore directly without attempting catch-up.
    setForceRequiresSnapshot(null);
    const rotated = await host.call('rotateEpoch');
    await writeEntries([makeTestEntry('Trips/after-rotate.jpg', 'image', '41')]);
    await buildSnapshot();

    expect(await sync({ hostEpoch: rotated.epoch })).toEqual({
      kind: 'updated',
      update: { kind: 'snapshot' },
    });
    expect(catalogStore.generation).toBe(3);
    expect(await entryAt('Trips/after-rotate.jpg')).not.toBeNull();
  });
});
