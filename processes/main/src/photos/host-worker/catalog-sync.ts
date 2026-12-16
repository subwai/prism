import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import {
  type AffectedTreeFolders,
  buildCatalogChangesRequest,
  recordAffectedFolders,
  toCatchUpPageResult,
} from '#photos/host-worker/change-page-adapter';
import { downloadSnapshot } from '#photos/host-worker/snapshot-download';
import { API_VERSION_HEADERS } from '#photos/host-worker/sync-connection';
import {
  applyCatchUpToFile,
  type CatchUpPageRequest,
  type CatchUpPageResult,
  type FolderRename,
  inspectIndexFile,
  restoreSnapshot,
} from '@prism/catalog';
import { debug } from '@prism/shared';
import {
  CatalogChangesResponseSchema,
  HOST_API_PATHS,
  type SyncTransportClient,
} from '@prism/sync';

const log = debug('host-worker:sync');

/** Summary emitted after the local per-host catalog file is updated from the host. */
export type CatalogSyncUpdate =
  | { kind: 'snapshot' }
  | {
      folders: string[];
      hasRemovedFolders: boolean;
      kind: 'catchUp';
      onlyDetails: boolean;
      tiles: string[];
      treeChanged: boolean;
      /** See `CatchUpApplyResult.vacatedFolders`. */
      vacatedFolders: string[];
      renamedFolders: FolderRename[];
    };

/** Outcome of one catalog synchronization pass against the host. */
export type CatalogSyncPassOutcome =
  | { kind: 'upToDate' }
  | { kind: 'updated'; readOnlyNewer: boolean; update: CatalogSyncUpdate };

/** Parameters for running one snapshot or incremental catch-up sync pass. */
export interface SyncCatalogPassOptions {
  catalogStore: HostCatalogStore;
  client: SyncTransportClient;
  hostEpoch: string | null;
  onUpgrading?: () => void;
  requestTimeoutMs: number;
  signal: AbortSignal;
}

async function downloadAndRestore(
  options: SyncCatalogPassOptions,
): Promise<CatalogSyncPassOutcome> {
  const { catalogStore, client, onUpgrading, requestTimeoutMs, signal } = options;
  const downloaded = await downloadSnapshot({
    catalogFile: catalogStore.catalogFile,
    client,
    signal,
    timeoutMs: requestTimeoutMs,
  });
  try {
    const restored = await catalogStore.replaceFile(({ beforeSwap }) =>
      restoreSnapshot({
        beforeSwap,
        expectedEpoch: downloaded.metadata.catalogEpoch,
        onUpgrading,
        snapshotFile: downloaded.snapshotFile,
        targetFile: catalogStore.catalogFile,
      }),
    );
    return {
      kind: 'updated',
      readOnlyNewer: restored.kind === 'restoredReadOnlyNewer',
      update: { kind: 'snapshot' },
    };
  } finally {
    await downloaded.cleanup();
  }
}

/**
 * Runs one catalog sync pass: restores a fresh resumable zstd snapshot when the local catalog is
 * empty or its epoch differs from the host's, or applies 4,096-row incremental catch-up pages via
 * copy-on-write clone swap (falling back to snapshot if tombstones were pruned or >10% changed).
 */
export async function runCatalogSyncPass(
  options: SyncCatalogPassOptions,
): Promise<CatalogSyncPassOutcome> {
  const { catalogStore, client, hostEpoch, requestTimeoutMs, signal } = options;
  if (catalogStore.isReadOnlyNewer) {
    return { kind: 'upToDate' };
  }

  const { meta: localMeta } = inspectIndexFile(catalogStore.catalogFile);
  // A brand-new local catalog gets a random epoch that never matches the host's epoch, so
  // checking `localMeta.epoch !== hostEpoch` catches both initial opens and host epoch rotations.
  if (!localMeta || (hostEpoch !== null && localMeta.epoch !== hostEpoch)) {
    return await downloadAndRestore(options);
  }

  const affected: AffectedTreeFolders = {
    folders: new Set(),
    hasRemovedFolders: false,
    tiles: new Set(),
  };
  const fetchPage = async (request: CatchUpPageRequest): Promise<CatchUpPageResult> => {
    const { body } = await client.requestJson({
      body: buildCatalogChangesRequest(request),
      headers: API_VERSION_HEADERS,
      method: 'POST',
      path: HOST_API_PATHS.catalogChanges,
      schema: CatalogChangesResponseSchema,
      signal,
      timeoutMs: requestTimeoutMs,
    });
    if (!body.requiresSnapshot) {
      recordAffectedFolders(body, affected);
    }
    return toCatchUpPageResult(body, request.expectedEpoch);
  };

  const outcome = await catalogStore.replaceFile(({ beforeSwap }) =>
    applyCatchUpToFile({
      beforeSwap,
      cloneMode: 'auto',
      fetchPage,
      targetFile: catalogStore.catalogFile,
    }),
  );

  switch (outcome.kind) {
    case 'upToDate': {
      return { kind: 'upToDate' };
    }
    case 'requiresSnapshot': {
      log('incremental catch-up requires snapshot (%s)', outcome.reason);
      return await downloadAndRestore(options);
    }
    case 'applied': {
      if (outcome.strategy === 'batchedWal') {
        await catalogStore.reopenAfterInPlaceUpdate();
      }
      return {
        kind: 'updated',
        readOnlyNewer: false,
        update: {
          folders: [...affected.folders],
          hasRemovedFolders: affected.hasRemovedFolders,
          kind: 'catchUp',
          onlyDetails: outcome.result.onlyDetails,
          renamedFolders: outcome.result.renamedFolders,
          tiles: [...affected.tiles],
          treeChanged: outcome.result.treeChanged,
          vacatedFolders: outcome.result.vacatedFolders,
        },
      };
    }
    default: {
      return outcome satisfies never;
    }
  }
}
