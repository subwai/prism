import type { LoadedHostIdentity } from '#auth/identity';
import {
  type CatalogLookupConnection,
  closeCatalogLookup,
  type HostDatabase,
  openCatalogLookup,
} from '#database/open';
import { HostDetailsPass } from '#library/details-pass';
import type { HostEventBroadcaster } from '#library/event-broadcaster';
import { HandOverIntake } from '#library/hand-over-intake';
import { openHostMirror } from '#library/host-mirror';
import { type HostPrimary, openHostPrimary } from '#library/host-primary';
import { labelLibraryFolder } from '#library/label-library-folder';
import { HostPreviewCache } from '#library/preview-cache';
import { HostThumbnails } from '#library/thumbnails/host-thumbnails';
import type { MirrorProblem } from '#mirror/mirror-problem';
import type { MirrorPuller } from '#mirror/mirror-puller';
import type { HostFinder } from '#mirror/take-over/tell-old-primary';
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
/** Where thumbnails a hand-over brought wait until their files are adopted; see `HandOverIntake`. */
const HAND_OVER_THUMBNAILS_DIR_NAME = 'hand-over-thumbnails';
/** Subdirectory under `<dataDir>/` holding compressed zstd catalog snapshots. */
export const SNAPSHOTS_DIR_NAME = 'snapshots';

/** Options for opening a `HostLibraryRuntime` for one configured library root. */
export interface HostLibraryRuntimeOptions {
  dataDir: string;
  events: HostEventBroadcaster;
  ffmpeg?: VideoStillOptions;
  /** The host's own database, which keeps the hashes of library files uploads were checked against. */
  hostDb: HostDatabase;
  /** Finds hosts on the local network; tests pass one that doesn't use it. */
  hostFinder?: HostFinder;
  /** This host's keys, and what it is for the library: only a primary takes uploads. */
  hostIdentity: LoadedHostIdentity;
  identityCheck?: ExpectedLibraryIdentity;
  inProcessCatalog?: boolean;
  libraryId: string;
  libraryRootPath: string;
  /**
   * How often a mirror looks for changes on its primary, and a promoted one for the primary it
   * replaced; tests make it short.
   */
  mirrorCheckIntervalMs?: number;
  nowMs?: () => number;
  /** Hears that a mirror took over as the primary, so the runtime has to be opened again. */
  onBecamePrimary: () => void;
  /** Hears when a mirror meets another problem, or `null` once it is gone. */
  onMirrorProblemChanged: (problem: MirrorProblem | null) => void;
  /** Called when a background or on-demand catalog snapshot starts or finishes building. */
  onSnapshotBuildingChanged?: (building: boolean) => void;
  outsideQuietTimeMs?: number;
  ownerConfirmationLimit?: number;
  snapshotIntervalMs?: number;
}

/** Opened resources handed into `HostLibraryRuntime` once startup succeeds. */
export interface OpenedHostLibraryResources {
  catalogFile: string;
  events: HostEventBroadcaster;
  identityCheck: ExpectedLibraryIdentity | undefined;
  initialMeta: CatalogMeta | null;
  library: PhotoLibrary;
  libraryId: string;
  libraryRootPath: string;
  lookupDb: CatalogLookupConnection;
  detailsPass: HostDetailsPass;
  migrations: readonly string[];
  /** Follows the primary, on a mirror; `null` on any other host. */
  mirror: MirrorPuller | null;
  nowMs: () => number;
  previewCache: HostPreviewCache;
  snapshots: SnapshotManager;
  thumbnails: HostThumbnails;
  /** What only a primary has; `null` on any other host. */
  primary: HostPrimary | null;
}

/** Callbacks forwarded from background components back to the owning runtime. */
export interface HostLibraryResourceHooks {
  onDetailsWritten: () => void;
  onActivityChanged: () => void;
  /** The host wrote into the library and its catalog: it filed an upload, or applied a note. */
  onLibraryWritten: () => void;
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
    const handOver = new HandOverIntake({
      directory: path.join(options.dataDir, HAND_OVER_THUMBNAILS_DIR_NAME),
      library: openedLibrary,
      onDetailsWritten: hooks.onDetailsWritten,
      onThumbnailPacked: hooks.onActivityChanged,
      packedStore,
    });
    const detailsPass = new HostDetailsPass({
      handOver,
      library: openedLibrary,
      onDetailsWritten: hooks.onDetailsWritten,
    });
    const thumbnails = new HostThumbnails({
      ffmpeg: options.ffmpeg,
      library: openedLibrary,
      lookupDb,
      onChanged: hooks.onActivityChanged,
      store: packedStore,
      whenDetailsRead: () => detailsPass.whenIdle(),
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
      onBuildingChanged: (building) => {
        hooks.onActivityChanged();
        options.onSnapshotBuildingChanged?.(building);
      },
      snapshotIntervalMs: options.snapshotIntervalMs,
      snapshotsDir,
    });
    await snapshots.start();
    labelLibraryFolder({
      db: options.hostDb,
      host: options.hostIdentity,
      library: openedLibrary,
    });
    const primary =
      options.hostIdentity.role === 'primary'
        ? await openHostPrimary({
            db: options.hostDb,
            detailsPass,
            host: options.hostIdentity,
            hostFinder: options.hostFinder,
            library: openedLibrary,
            lookupDb,
            nowMs,
            onLibraryWritten: hooks.onLibraryWritten,
            outsideQuietTimeMs: options.outsideQuietTimeMs,
            ownerConfirmationLimit: options.ownerConfirmationLimit,
            packedStore,
            tryOldPrimaryIntervalMs: options.mirrorCheckIntervalMs,
          })
        : null;
    const mirror =
      options.hostIdentity.role === 'mirror'
        ? openHostMirror({
            checkIntervalMs: options.mirrorCheckIntervalMs,
            db: options.hostDb,
            folder: canonicalRoot,
            host: options.hostIdentity,
            libraryId: options.libraryId,
            nowMs,
            onBecamePrimary: options.onBecamePrimary,
            onProblemChanged: options.onMirrorProblemChanged,
          })
        : null;

    return {
      catalogFile,
      detailsPass,
      events: options.events,
      identityCheck: options.identityCheck,
      initialMeta,
      library: openedLibrary,
      libraryId: options.libraryId,
      libraryRootPath: options.libraryRootPath,
      lookupDb,
      migrations: knownIndexMigrations(),
      mirror,
      nowMs,
      previewCache,
      primary,
      snapshots,
      thumbnails,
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
