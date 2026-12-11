import {
  type CatalogLookupConnection,
  closeCatalogLookup,
  openCatalogLookup,
} from '#database/open';
import type { HostEventBroadcaster } from '#library/event-broadcaster';
import { HostMediaPass } from '#library/media-pass';
import { HostPreviewCache } from '#library/preview-cache';
import { SnapshotManager } from '#snapshots/snapshot-manager';
import {
  Catalog,
  type CatalogMeta,
  knownIndexMigrations,
  prepareHostCatalog,
  STANDALONE_ROOT,
} from '@prism/catalog';
import { type ExpectedLibraryIdentity, PhotoLibrary } from '@prism/library';
import {
  openPackedThumbnailStore,
  type PackedThumbnailStore,
  type VideoStillOptions,
} from '@prism/media';
import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import path from 'node:path';

/** File name of the host's standalone library catalog under `<dataDir>/`. */
export const LIBRARY_CATALOG_FILE_NAME = 'library-catalog.db';
/** Subdirectory under `<dataDir>/` holding the packed thumbnail store and `pack-index.db`. */
export const THUMBNAILS_DIR_NAME = 'thumbnails';
/** Subdirectory under `<dataDir>/` holding compressed zstd catalog snapshots. */
export const SNAPSHOTS_DIR_NAME = 'snapshots';

/** Options for opening a `HostLibraryRuntime` for one configured library root. */
export interface HostLibraryRuntimeOptions {
  dataDir: string;
  events: HostEventBroadcaster;
  ffmpeg?: VideoStillOptions;
  identityCheck?: ExpectedLibraryIdentity;
  inProcessCatalog?: boolean;
  libraryId: string;
  libraryRootPath: string;
  nowMs?: () => number;
  snapshotIntervalMs?: number;
}

/** Opened resources handed into `HostLibraryRuntime` once startup succeeds. */
export interface OpenedHostLibraryResources {
  catalogFile: string;
  events: HostEventBroadcaster;
  initialMeta: CatalogMeta | null;
  library: PhotoLibrary;
  libraryId: string;
  libraryRootPath: string;
  lookupDb: CatalogLookupConnection;
  mediaPass: HostMediaPass;
  migrations: readonly string[];
  nowMs: () => number;
  packedStore: PackedThumbnailStore;
  previewCache: HostPreviewCache;
  snapshots: SnapshotManager;
}

/** Callbacks forwarded from background components back to the owning runtime. */
export interface HostLibraryResourceHooks {
  onDetailsWritten: () => void;
  onActivityChanged: () => void;
}

function resolveCatalogThreadScript(): string | null {
  const candidate = path.join(import.meta.dirname, 'catalog-thread.js');
  return existsSync(candidate) ? candidate : null;
}

/**
 * Opens all disk and background resources for a read-only `HostLibraryRuntime`, cleaning up any
 * partially opened handles if a later step throws.
 */
export async function openHostLibraryResources(
  options: HostLibraryRuntimeOptions,
  hooks: HostLibraryResourceHooks,
): Promise<OpenedHostLibraryResources> {
  const nowMs = options.nowMs ?? Date.now;
  const catalogFile = path.join(options.dataDir, LIBRARY_CATALOG_FILE_NAME);
  const thumbnailsDir = path.join(options.dataDir, THUMBNAILS_DIR_NAME);
  const snapshotsDir = path.join(options.dataDir, SNAPSHOTS_DIR_NAME);

  const prepared = prepareHostCatalog(catalogFile);
  if (prepared.kind === 'readOnlyNewer') {
    throw new Error(
      `Host catalog requires a newer version of Prism Host (unknown migrations: ${prepared.unknownMigrations.join(', ')}).`,
    );
  }

  // Resolve symlinks (such as macOS `/var` -> `/private/var`) so `PhotoLibrary.resolve()` checks
  // match `realpath` outputs; fall back to the configured path when the volume starts offline.
  const canonicalRoot = await realpath(options.libraryRootPath).catch(
    () => options.libraryRootPath,
  );
  const catalogThreadScript = options.inProcessCatalog ? null : resolveCatalogThreadScript();
  const connectCatalog = catalogThreadScript
    ? Catalog.threaded(catalogThreadScript, { views: false })
    : (files: typeof prepared.files, root: string) =>
        Catalog.inProcess(files, root, { views: false });

  let packedStore: PackedThumbnailStore | null = null;
  let lookupDb: CatalogLookupConnection | null = null;
  let library: PhotoLibrary | null = null;
  let snapshots: SnapshotManager | null = null;

  try {
    packedStore = await openPackedThumbnailStore(thumbnailsDir);
    lookupDb = openCatalogLookup(catalogFile);

    const openedLibrary = PhotoLibrary.open(canonicalRoot, {
      connect: () => connectCatalog(prepared.files, STANDALONE_ROOT),
      directoryReader: 'native',
      identityCheck: options.identityCheck,
      now: nowMs,
    });
    library = openedLibrary;

    const initialMeta = await openedLibrary.catalog.call('catalogMeta');
    const previewCache = new HostPreviewCache();
    const mediaPass = new HostMediaPass({
      ffmpeg: options.ffmpeg,
      library: openedLibrary,
      onDetailsWritten: hooks.onDetailsWritten,
      onThumbnailPacked: hooks.onActivityChanged,
      packedStore,
    });

    snapshots = new SnapshotManager({
      catalogFile,
      flushCatalog: () => openedLibrary.catalog.committed(),
      getCatalogState: async () => {
        const meta = await openedLibrary.catalog.call('catalogMeta');
        return meta ? { changeNumber: meta.changeNumber, epoch: meta.epoch } : null;
      },
      libraryId: options.libraryId,
      nowMs,
      onBuildingChanged: hooks.onActivityChanged,
      snapshotIntervalMs: options.snapshotIntervalMs,
      snapshotsDir,
    });
    await snapshots.start();

    return {
      catalogFile,
      events: options.events,
      initialMeta,
      library: openedLibrary,
      libraryId: options.libraryId,
      libraryRootPath: options.libraryRootPath,
      lookupDb,
      mediaPass,
      migrations: knownIndexMigrations(),
      nowMs,
      packedStore,
      previewCache,
      snapshots,
    };
  } catch (error) {
    await snapshots?.close().catch(() => null);
    await library?.close().catch(() => null);
    if (lookupDb) {
      closeCatalogLookup(lookupDb);
    }
    await packedStore?.close().catch(() => null);
    throw error;
  }
}
