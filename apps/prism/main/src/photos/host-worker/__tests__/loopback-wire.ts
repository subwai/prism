import type { HostWorkerConfig } from '#photos/host-config';
import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { HostEdits } from '#photos/host-worker/host-edits';
import { PinnedOriginals } from '#photos/host-worker/pinned-originals/pinned-originals';
import type { HostViews } from '#photos/host-worker/views';
import { buildSnapshotFromFile, type Catalog, type CatchUpPage } from '@prism/catalog';
import { emptyFilter, type PhotoEntry, type ViewSpec } from '@prism/shared';
import {
  type CatalogChangesRequest,
  CatalogChangesRequestSchema,
  type CatalogChangesResponse,
  CHANGE_FORMAT_VERSION,
  SNAPSHOT_FORMAT_VERSION,
  type SnapshotMetadata,
  type SyncServerRequest,
  type SyncServerResponse,
  type SyncTransportClient,
} from '@prism/sync';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';

const REMOVED_KIND_TO_TABLE = {
  entry: 'entries',
  entry_adjustment: 'entry_adjustments',
  entry_tag: 'entry_tags',
  folder: 'folders',
  folder_rating: 'folder_ratings',
  indexed_folder: 'indexed_folders',
} as const;

/** Creates a temp directory automatically cleaned up when the current Vitest test ends. */
export async function testTempDirectory(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  onTestFinished(() => rm(dir, { force: true, recursive: true }));
  return dir;
}

/** Builds a synthetic `PhotoEntry` for seeding a loopback host catalog. */
export function makeTestEntry(id: string, kind: PhotoEntry['kind'], inode: string): PhotoEntry {
  const lastSlash = id.lastIndexOf('/');
  const parentId = lastSlash === -1 ? '.' : id.slice(0, lastSlash);
  const name = lastSlash === -1 ? id : id.slice(lastSlash + 1);
  return {
    id,
    kind,
    metadata: { accessedMs: 1000, createdMs: 1000, inode, modifiedMs: 2000, size: 4096 },
    name,
    parentId,
  };
}

/** Builds a default recursive `ViewSpec` for tests. */
export function makeTestSpec(directoryId = '.', show: ViewSpec['show'] = 'all'): ViewSpec {
  return {
    descending: false,
    directoryId,
    filter: emptyFilter(),
    recursive: true,
    search: '',
    show,
    sort: 'name',
    suggesting: false,
  };
}

/** Builds a loopback `HostWorkerConfig` pointing at `127.0.0.1:port`. */
export function makeLoopbackConfig(params: {
  cacheDirectory: string;
  catalogFile: string;
  fingerprint: string;
  identityFile: string;
  libraryId: string;
  port: number;
}): HostWorkerConfig {
  return {
    addresses: { custom: null, local: '127.0.0.1', public: null },
    cacheDirectory: params.cacheDirectory,
    catalogFile: params.catalogFile,
    deviceRole: 'owner',
    displayName: 'Living Room NAS',
    fingerprint: params.fingerprint,
    hostId: 'host-1',
    hostRole: 'primary',
    identityFile: params.identityFile,
    libraryId: params.libraryId,
    libraryName: 'Family Photos',
    otherHosts: [],
    port: params.port,
    prismVersion: '0.20.3',
  };
}

/** Converts a `@prism/catalog` `CatchUpPage` into the Host API wire `CatalogChangesResponse`. */
function pageToWireResponse(page: CatchUpPage, fromChangeNumber: number): CatalogChangesResponse {
  return {
    catalogEpoch: page.epoch,
    entries: page.entries.map((entry) => ({
      accessedMs: entry.accessedMs,
      ...(entry.adjustmentsHash === undefined ? {} : { adjustmentsHash: entry.adjustmentsHash }),
      approvalPercent: entry.approvalPercent,
      camera: entry.camera,
      changeNumber: entry.changeNumber,
      covers: entry.covers,
      createdMs: entry.createdMs,
      detailsOnly: entry.detailsOnly === 1,
      entry: entry.entry,
      exif: entry.exif,
      exifRead: entry.exifRead,
      hasEntries: entry.hasEntries === null ? null : entry.hasEntries === 1,
      hasSubfolders: entry.hasSubfolders === null ? null : entry.hasSubfolders === 1,
      inode: entry.inode,
      kind: entry.kind,
      lens: entry.lens,
      likeCount: entry.likeCount,
      modifiedMs: entry.modifiedMs,
      name: entry.name,
      parent: entry.parent,
      rating: entry.rating as 1 | 2 | 3 | 4 | 5 | null,
      size: entry.size,
      tags: [],
      takenMs: entry.takenMs,
      viewCount: entry.viewCount,
    })),
    ...(page.entryAdjustments === undefined
      ? {}
      : {
          entryAdjustments: page.entryAdjustments.map((row) => ({
            adjustmentsHash: row.adjustmentsHash,
            adjustmentsJson: row.adjustmentsJson,
            changeNumber: row.changeNumber,
            entry: row.entry,
            hasUnsupported: row.hasUnsupported === 1,
            readState: row.readState,
            sidecarInode: row.sidecarInode,
            sidecarModifiedMs: row.sidecarModifiedMs,
            sidecarName: row.sidecarName,
            sidecarSize: row.sidecarSize,
            source: row.source,
          })),
        }),
    entryTags: page.entryTags,
    folderRatings: page.folderRatings.map((row) => ({
      changeNumber: row.changeNumber,
      path: row.path,
      ratedMs: row.ratedMs,
      rating: row.rating,
    })),
    folders: page.folders.map((folder) => ({
      changeNumber: folder.changeNumber,
      entry: folder.entry,
      folder: folder.folder,
      path: folder.path,
    })),
    formatVersion: CHANGE_FORMAT_VERSION,
    fromChangeNumber,
    hasMore: page.hasMore,
    indexedFolders: page.indexedFolders,
    latestChangeNumber: page.toChangeNumber,
    librarySummary: page.librarySummary
      ? {
          changeNumber: page.librarySummary.changeNumber,
          covers: page.librarySummary.covers,
          hasEntries:
            page.librarySummary.hasEntries === null ? null : page.librarySummary.hasEntries === 1,
          hasSubfolders:
            page.librarySummary.hasSubfolders === null
              ? null
              : page.librarySummary.hasSubfolders === 1,
        }
      : null,
    nextCursor: page.nextCursor,
    removed: page.removedRows.map((row) => ({
      changeNumber: row.changeNumber,
      removedMs: row.removedAt,
      rowId: row.entityKey,
      table: REMOVED_KIND_TO_TABLE[row.entityKind],
    })),
    requiresSnapshot: false,
    toChangeNumber: page.toChangeNumber,
    totalEntries: page.totalEntries,
  };
}

/** Builds a compressed zstd snapshot from a test host catalog and computes its wire metadata. */
export async function buildTestSnapshot(options: {
  catalog: Catalog;
  catalogFile: string;
  libraryId: string;
  snapshotFile: string;
}): Promise<{ bytes: Buffer; meta: SnapshotMetadata }> {
  await options.catalog.committed();
  const built = await buildSnapshotFromFile(options.catalogFile, {
    outputFile: options.snapshotFile,
  });
  const bytes = await readFile(options.snapshotFile);
  return {
    bytes,
    meta: {
      catalogEpoch: built.epoch,
      changeNumber: built.changeNumber,
      compressedBytes: bytes.byteLength,
      compression: 'zstd',
      createdMs: Date.now(),
      formatVersion: SNAPSHOT_FORMAT_VERSION,
      libraryId: options.libraryId,
      migrations: built.migrations,
      rawBytes: built.rawBytes,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    },
  };
}

/** Reads catalog changes for `body` into a wire `CatalogChangesResponse`, or forces snapshot mode. */
export async function readChangesWireResponse(
  catalog: Catalog,
  body: CatalogChangesRequest,
  forceReason?: 'epochChanged' | 'tombstonesPruned' | null,
): Promise<CatalogChangesResponse> {
  const result = forceReason
    ? null
    : await catalog.call('readChangesSince', {
        cursor: body.cursor,
        expectedEpoch: body.catalogEpoch,
        limit: body.limit,
        sinceChangeNumber: body.sinceChangeNumber,
        upToChangeNumber: body.upToChangeNumber,
      });
  if (result?.kind === 'page') {
    return pageToWireResponse(result.page, body.sinceChangeNumber);
  }
  const meta = result ? null : await catalog.call('catalogMeta');
  const latest = result ? result.currentChangeNumber : (meta?.changeNumber ?? 0);
  return {
    catalogEpoch: result ? result.epoch : (meta?.epoch ?? ''),
    entries: [],
    folderRatings: [],
    folders: [],
    formatVersion: CHANGE_FORMAT_VERSION,
    fromChangeNumber: body.sinceChangeNumber,
    hasMore: false,
    latestChangeNumber: latest,
    minRetainedChangeNumber: result ? result.minRetainedChangeNumber : latest,
    removed: [],
    requiresSnapshot: true,
    requiresSnapshotReason: result ? result.reason : (forceReason ?? 'epochChanged'),
    toChangeNumber: latest,
  };
}

/** Answers `POST /api/v1/catalog/changes` from a loopback host's `catalog`. */
export async function answerCatalogChanges(
  catalog: Catalog,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const body = await request.readJson(CatalogChangesRequestSchema);
  response.sendJson(200, await readChangesWireResponse(catalog, body));
}

/** The edits of a host library in a test; read-only unless `readOnlyReason` says otherwise. */
export function testHostEdits(options: {
  catalogStore: HostCatalogStore;
  views: HostViews;
  readOnlyReason?: string | null;
  addedFilesFolder?: string;
}): HostEdits {
  return new HostEdits({
    addedFilesFolder: options.addedFilesFolder ?? path.join(tmpdir(), 'prism-unused-added'),
    catalogStore: options.catalogStore,
    onOutboxChanged: () => null,
    readOnlyReason: () =>
      options.readOnlyReason === undefined ? 'This host is read-only.' : options.readOnlyReason,
    readSigner: () => Promise.reject(new Error('This test signs no notes.')),
    views: options.views,
  });
}

/** The pinned originals of a host library in a test, kept beside its catalog, with room to spare. */
export function testPinnedOriginals(options: {
  catalogStore: HostCatalogStore;
  getClient?: () => SyncTransportClient | null;
}): PinnedOriginals {
  const pinned = new PinnedOriginals({
    catalogFile: options.catalogStore.catalogFile,
    catalogStore: options.catalogStore,
    freeBytes: () => Promise.resolve(Number.MAX_SAFE_INTEGER),
    getClient: options.getClient ?? (() => null),
  });
  onTestFinished(() => pinned.close());
  return pinned;
}
