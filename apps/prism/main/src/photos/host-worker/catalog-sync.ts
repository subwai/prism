import type { CatalogPoint } from '#photos/host-worker/catalog-point';
import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import {
  buildCatchUpUpdate,
  type CatchUpSyncUpdate,
  DEFAULT_MAX_IN_PLACE_PAGES,
  fetchInitialCatchUpPages,
} from '#photos/host-worker/catch-up-pages';
import {
  type AffectedTreeFolders,
  buildCatalogChangesRequest,
  recordAffectedFolders,
  toCatchUpPageResult,
} from '#photos/host-worker/change-page-adapter';
import { downloadSnapshot, fetchSnapshotMeta } from '#photos/host-worker/snapshot-download';
import {
  applyCatchUpToFile,
  type CatalogMeta,
  CATCH_UP_PAGE_SIZE,
  type CatchUpPageRequest,
  type CatchUpPageResult,
  restoreSnapshot,
  type SnapshotRequiredReason,
} from '@prism/catalog';
import { debug } from '@prism/shared';
import {
  API_VERSION_HEADERS,
  CatalogChangesResponseSchema,
  HOST_API_PATHS,
  type SyncTransportClient,
} from '@prism/sync';

const log = debug('host-worker:sync');

/**
 * How long the host may take to answer about its snapshot. It builds one first when it has none,
 * which takes far longer than other answers: it copies and compresses the whole catalog.
 */
const SNAPSHOT_TIMEOUT_MS = 5 * 60_000;

/** Summary emitted after the local per-host catalog file is updated from the host. */
export type CatalogSyncUpdate = { kind: 'snapshot' } | CatchUpSyncUpdate;

/** Outcome of one catalog synchronization pass against the host. */
export type CatalogSyncPassOutcome =
  | { kind: 'upToDate' }
  | { kind: 'updated'; update: CatalogSyncUpdate };

/** Parameters for running one snapshot or incremental catch-up sync pass. */
export interface SyncCatalogPassOptions {
  /** Maximum rows requested per catch-up page; defaults to `CATCH_UP_PAGE_SIZE`. */
  batchSize?: number;
  catalogStore: HostCatalogStore;
  client: SyncTransportClient;
  hostEpoch: string | null;
  /** Maximum pages applied in-place before falling back to file-level CoW swap; defaults to 2. */
  maxInPlacePages?: number;
  onUpgrading?: () => void;
  requestTimeoutMs: number;
  signal: AbortSignal;
}

type CatchUpPassOutcome =
  | { kind: 'upToDate' }
  | { kind: 'requiresSnapshot'; reason: SnapshotRequiredReason }
  | { kind: 'updated'; update: CatchUpSyncUpdate };

async function downloadAndRestore(
  options: SyncCatalogPassOptions,
): Promise<CatalogSyncPassOutcome> {
  const { catalogStore, client, onUpgrading, signal } = options;
  const downloaded = await downloadSnapshot({
    catalogFile: catalogStore.catalogFile,
    client,
    signal,
    timeoutMs: SNAPSHOT_TIMEOUT_MS,
  });
  try {
    await catalogStore.replaceFile(({ beforeSwap }) =>
      restoreSnapshot({
        beforeSwap,
        expectedEpoch: downloaded.metadata.catalogEpoch,
        onUpgrading,
        snapshotFile: downloaded.snapshotFile,
        targetFile: catalogStore.catalogFile,
      }),
    );
    return { kind: 'updated', update: { kind: 'snapshot' } };
  } finally {
    await downloaded.cleanup();
  }
}

/** Whether the host's snapshot holds changes the local catalog lacks. */
async function hasNewerSnapshot(
  { client, signal }: SyncCatalogPassOptions,
  local: CatalogPoint,
): Promise<boolean> {
  const snapshot = await fetchSnapshotMeta(client, signal, SNAPSHOT_TIMEOUT_MS);
  return snapshot.catalogEpoch !== local.epoch || snapshot.changeNumber > local.changeNumber;
}

/**
 * Reads the changes since the local catalog's last one, 4,096 rows at a time. Small passes (at
 * most `maxInPlacePages` pages) apply in-place on the open catalog writer thread so the page cache
 * and open views stay warm; larger passes fall back to copy-on-write clone-and-swap on disk.
 * With `atAnySize`, it reads them all however many there are; otherwise it stops and answers
 * `requiresSnapshot` once structural changes exceed a tenth of the library.
 */
async function catchUp(
  options: SyncCatalogPassOptions,
  localMeta: CatalogMeta,
  { atAnySize }: { atAnySize: boolean },
): Promise<CatchUpPassOutcome> {
  const {
    batchSize = CATCH_UP_PAGE_SIZE,
    catalogStore,
    client,
    maxInPlacePages = DEFAULT_MAX_IN_PLACE_PAGES,
    requestTimeoutMs,
    signal,
  } = options;
  const affected: AffectedTreeFolders = {
    folders: new Set(),
    hasRemovedFolders: false,
    tiles: new Set(),
  };
  const fetchNetworkPage = async (request: CatchUpPageRequest): Promise<CatchUpPageResult> => {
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

  const initial = await fetchInitialCatchUpPages({
    atAnySize,
    batchSize,
    fetchNetworkPage,
    localMeta,
    maxInPlacePages,
  });

  switch (initial.kind) {
    case 'upToDate': {
      return { kind: 'upToDate' };
    }
    case 'requiresSnapshot': {
      return { kind: 'requiresSnapshot', reason: initial.reason };
    }
    case 'readyInPlace': {
      const result = await catalogStore.withCatalog((catalog) =>
        catalog.call('applyCatchUpPages', initial.pages),
      );
      return {
        kind: 'updated',
        update: buildCatchUpUpdate({ affected, result, wasSwapped: false }),
      };
    }
    case 'needsFileSwap': {
      let prefetchedIndex = 0;
      const fetchPage = (request: CatchUpPageRequest): Promise<CatchUpPageResult> => {
        const cached = initial.prefetched[prefetchedIndex];
        if (cached) {
          prefetchedIndex += 1;
          return Promise.resolve({ kind: 'page', page: cached });
        }
        return fetchNetworkPage(request);
      };
      const outcome = await catalogStore.replaceFile(({ beforeSwap }) =>
        applyCatchUpToFile({
          batchSize,
          beforeSwap,
          cloneMode: 'auto',
          fetchPage,
          targetFile: catalogStore.catalogFile,
          ...(atAnySize ? { snapshotRatio: Infinity } : {}),
        }),
      );
      switch (outcome.kind) {
        case 'upToDate': {
          return { kind: 'upToDate' };
        }
        case 'requiresSnapshot': {
          return { kind: 'requiresSnapshot', reason: outcome.reason };
        }
        case 'applied': {
          if (outcome.strategy === 'batchedWal') {
            await catalogStore.reopenAfterInPlaceUpdate();
          }
          return {
            kind: 'updated',
            update: buildCatchUpUpdate({ affected, result: outcome.result, wasSwapped: true }),
          };
        }
        default: {
          return outcome satisfies never;
        }
      }
    }
    default: {
      return initial satisfies never;
    }
  }
}

/**
 * Runs one catalog sync pass. It restores the host's snapshot when the local catalog is empty or
 * its epoch differs from the host's, and otherwise reads the changes since the last pass.
 *
 * When over a tenth of the library changed, or the host no longer knows what was removed since,
 * it restores the snapshot instead, but only one newer than the local catalog. While a host reads
 * its library for the first time, its catalog outgrows its last snapshot within seconds.
 * Restoring that same snapshot again would undo what was caught up and never get further, so the
 * changes are read however many there are.
 *
 * A restored snapshot can be a while behind the host, so the caller runs another pass after it.
 */
export async function runCatalogSyncPass(
  options: SyncCatalogPassOptions,
): Promise<CatalogSyncPassOutcome> {
  const { catalogStore, hostEpoch } = options;
  if (catalogStore.isReadOnlyNewer) {
    return { kind: 'upToDate' };
  }

  const localMeta = await catalogStore.withCatalog((catalog) => catalog.call('catalogMeta'));
  // A brand-new local catalog gets a random epoch that never matches the host's epoch, so
  // checking `localMeta.epoch !== hostEpoch` catches both initial opens and host epoch rotations.
  if (!localMeta || (hostEpoch !== null && localMeta.epoch !== hostEpoch)) {
    return await downloadAndRestore(options);
  }

  let outcome = await catchUp(options, localMeta, { atAnySize: false });
  if (outcome.kind === 'requiresSnapshot') {
    log('incremental catch-up requires snapshot (%s)', outcome.reason);
    if (await hasNewerSnapshot(options, localMeta)) {
      return await downloadAndRestore(options);
    }
    outcome = await catchUp(options, localMeta, { atAnySize: true });
  }

  switch (outcome.kind) {
    case 'upToDate': {
      return { kind: 'upToDate' };
    }
    case 'requiresSnapshot': {
      throw new Error(`The host has no snapshot newer than this catalog (${outcome.reason}).`);
    }
    case 'updated': {
      return outcome;
    }
    default: {
      return outcome satisfies never;
    }
  }
}
