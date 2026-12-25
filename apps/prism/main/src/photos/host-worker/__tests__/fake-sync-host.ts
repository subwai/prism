import {
  makeTestEntry,
  pageToWireResponse,
  testTempDirectory,
} from '#photos/host-worker/__tests__/loopback-wire';
import { HostCatalogStore } from '#photos/host-worker/catalog-store';
import {
  buildSnapshotFromFile,
  Catalog,
  prepareHostCatalog,
  STANDALONE_ROOT,
} from '@prism/catalog';
import {
  type CatalogChangesRequest,
  type CatalogChangesResponse,
  CHANGE_FORMAT_VERSION,
  HOST_API_PATHS,
  PRISM_HEADERS,
  SNAPSHOT_FORMAT_VERSION,
  type SnapshotMetadata,
  type SyncTransportClient,
} from '@prism/sync';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { onTestFinished } from 'vitest';

/** Fake HTTP/2 transport backed directly by an in-process host `Catalog` for <100 ms unit tests. */
export async function createFakeSyncHost(options: { views?: boolean } = {}) {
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

  // Seed the client catalog at the exact same epoch and change number (including WAL writes).
  await host.call('storeTreeListingNow');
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
  let forceRequiresSnapshotReason: 'epochChanged' | 'tombstonesPruned' | null = null;
  let cachedSnapshot: { bytes: Buffer; meta: SnapshotMetadata } | null = null;

  async function buildSnapshot() {
    await host.committed();
    const built = await buildSnapshotFromFile(hostFile, { outputFile: snapshotFile });
    const bytes = await readFile(snapshotFile);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const meta: SnapshotMetadata = {
      catalogEpoch: built.epoch,
      changeNumber: built.changeNumber,
      compressedBytes: bytes.byteLength,
      compression: 'zstd',
      createdMs: Date.now(),
      formatVersion: SNAPSHOT_FORMAT_VERSION,
      libraryId: 'lib-1',
      migrations: built.migrations,
      rawBytes: built.rawBytes,
      sha256,
    };
    cachedSnapshot = { bytes, meta };
    return cachedSnapshot;
  }

  const client = {
    close: () => Promise.resolve(),
    openStream: async (request: { path: string }) => {
      if (request.path !== HOST_API_PATHS.snapshotDownload) {
        throw new Error(`Unexpected stream path: ${request.path}`);
      }
      const snapshot = cachedSnapshot ?? (await buildSnapshot());
      return {
        body: Readable.from([snapshot.bytes]),
        close: () => null,
        headers: {
          [PRISM_HEADERS.catalogEpoch]: snapshot.meta.catalogEpoch,
          [PRISM_HEADERS.changeNumber]: String(snapshot.meta.changeNumber),
          [PRISM_HEADERS.snapshotFormat]: String(snapshot.meta.formatVersion),
          [PRISM_HEADERS.snapshotSha256]: snapshot.meta.sha256,
        },
        status: 200,
      };
    },
    requestJson: async (request: { body?: unknown; path: string }) => {
      if (request.path === HOST_API_PATHS.snapshotMeta) {
        const snapshot = cachedSnapshot ?? (await buildSnapshot());
        return { body: snapshot.meta, headers: {}, status: 200 };
      }
      if (request.path === HOST_API_PATHS.catalogChanges) {
        const body = request.body as CatalogChangesRequest;
        changeRequests.push(body);
        if (forceRequiresSnapshotReason) {
          const meta = await host.call('catalogMeta');
          const response: CatalogChangesResponse = {
            catalogEpoch: meta?.epoch ?? '',
            entries: [],
            folderRatings: [],
            folders: [],
            formatVersion: CHANGE_FORMAT_VERSION,
            fromChangeNumber: body.sinceChangeNumber,
            hasMore: false,
            latestChangeNumber: meta?.changeNumber ?? 0,
            minRetainedChangeNumber: meta?.changeNumber ?? 0,
            removed: [],
            requiresSnapshot: true,
            requiresSnapshotReason: forceRequiresSnapshotReason,
            toChangeNumber: meta?.changeNumber ?? 0,
          };
          return { body: response, headers: {}, status: 200 };
        }
        const result = await host.call('readChangesSince', {
          cursor: body.cursor,
          expectedEpoch: body.catalogEpoch,
          limit: body.limit,
          sinceChangeNumber: body.sinceChangeNumber,
          upToChangeNumber: body.upToChangeNumber,
        });
        const response: CatalogChangesResponse =
          result.kind === 'requiresSnapshot'
            ? {
                catalogEpoch: result.epoch,
                entries: [],
                folderRatings: [],
                folders: [],
                formatVersion: CHANGE_FORMAT_VERSION,
                fromChangeNumber: body.sinceChangeNumber,
                hasMore: false,
                latestChangeNumber: result.currentChangeNumber,
                minRetainedChangeNumber: result.minRetainedChangeNumber,
                removed: [],
                requiresSnapshot: true,
                requiresSnapshotReason: result.reason,
                toChangeNumber: result.currentChangeNumber,
              }
            : pageToWireResponse(result.page, body.sinceChangeNumber);
        return { body: response, headers: {}, status: 200 };
      }
      throw new Error(`Unexpected request path: ${request.path}`);
    },
  } as unknown as SyncTransportClient;

  return {
    buildSnapshot,
    catalogStore,
    changeRequests,
    client,
    host,
    setForceRequiresSnapshot: (reason: 'epochChanged' | 'tombstonesPruned' | null) => {
      forceRequiresSnapshotReason = reason;
    },
  };
}
