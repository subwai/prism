import { type LoadedHostIdentity, loadOrCreateHostIdentity } from '#auth/identity';
import type { PairingState } from '#auth/pairing-window';
import type { HostDatabase } from '#database/open';
import type { HostAdvertiser } from '#discovery/mdns-advertiser';
import type { HostPortMapper } from '#discovery/remote/port-mapper';
import type { HostEventBroadcaster } from '#library/event-broadcaster';
import { HostLibraryRuntime } from '#library/host-library';
import {
  LIBRARY_CATALOG_FILE_NAME,
  SNAPSHOTS_DIR_NAME,
  THUMBNAILS_DIR_NAME,
} from '#library/host-library-setup';
import { deleteAllFileContents } from '#repositories/file-contents';
import { updateHostLibraryVolumeIdentity } from '#repositories/host-identity';
import type { PrismHostOptions } from '#server/host-server-helpers';
import { type ExpectedLibraryIdentity, readVolumeIdentity } from '@prism/library';
import type { Http2SyncServer } from '@prism/sync';
import { rm } from 'node:fs/promises';
import path from 'node:path';

/** Internal handles owned by a running `PrismHost` instance. */
export interface PrismHostDependencies {
  advertiser: HostAdvertiser | null;
  db: HostDatabase;
  events: HostEventBroadcaster;
  identity: LoadedHostIdentity;
  initialSetupCode: string | null;
  libraryRuntime: HostLibraryRuntime | null;
  nowMs: () => number;
  options: PrismHostOptions;
  pairingState: PairingState;
  portMapper: HostPortMapper | null;
  server: Http2SyncServer;
}

/** Builds the read-only volume identity guard from persisted `host_identity` fields, if set. */
function volumeIdentityCheckOf(identity: LoadedHostIdentity): ExpectedLibraryIdentity | undefined {
  if (!identity.libraryVolumeId || !identity.libraryRootFileId) {
    return undefined;
  }
  return {
    kind: 'volume',
    rootFileId: identity.libraryRootFileId,
    volumeId: identity.libraryVolumeId,
  };
}

/** Removes catalog, snapshot, and packed thumbnail files from `dataDir` before switching libraries. */
async function clearPreviousLibraryState(dataDir: string): Promise<void> {
  const catalogFile = path.join(dataDir, LIBRARY_CATALOG_FILE_NAME);
  await Promise.all([
    rm(catalogFile, { force: true }),
    rm(`${catalogFile}-wal`, { force: true }),
    rm(`${catalogFile}-shm`, { force: true }),
    rm(path.join(dataDir, SNAPSHOTS_DIR_NAME), { force: true, recursive: true }),
    rm(path.join(dataDir, THUMBNAILS_DIR_NAME), { force: true, recursive: true }),
  ]);
}

/** Opens a `HostLibraryRuntime` for an already-persisted `identity`, or returns `null`. */
function openHostLibraryForIdentity(params: {
  db: HostDatabase;
  events: HostEventBroadcaster;
  identity: LoadedHostIdentity;
  nowMs: () => number;
  options: PrismHostOptions;
}): Promise<HostLibraryRuntime | null> {
  const { db, events, identity, nowMs, options } = params;
  if (!identity.libraryRootPath || !identity.libraryId) {
    return Promise.resolve(null);
  }
  return HostLibraryRuntime.open({
    dataDir: options.dataDir,
    events,
    ffmpeg: options.ffmpeg,
    hostDb: db,
    hostKey: identity.spkiFingerprint,
    hostRole: identity.role,
    identityCheck: volumeIdentityCheckOf(identity),
    inProcessCatalog: options.inProcessCatalog,
    libraryId: identity.libraryId,
    libraryRootPath: identity.libraryRootPath,
    nowMs,
    snapshotIntervalMs: options.snapshotIntervalMs,
  });
}

/**
 * Opens the read-only library runtime at host startup if a library root is already persisted in
 * `host.db`, recording its volume identity first if upgrading from an older `host.db`.
 */
export async function openStartupLibraryRuntime(params: {
  db: HostDatabase;
  events: HostEventBroadcaster;
  identity: LoadedHostIdentity;
  nowMs: () => number;
  options: PrismHostOptions;
}): Promise<{ identity: LoadedHostIdentity; runtime: HostLibraryRuntime | null }> {
  let { identity } = params;
  if (!identity.libraryRootPath || !identity.libraryId) {
    return { identity, runtime: null };
  }
  if (!identity.libraryVolumeId || !identity.libraryRootFileId) {
    const volume = await readVolumeIdentity(identity.libraryRootPath).catch(() => null);
    if (volume) {
      updateHostLibraryVolumeIdentity(params.db, {
        libraryRootFileId: volume.rootFileId,
        libraryVolumeId: volume.volumeId,
      });
      identity = loadOrCreateHostIdentity(params.db);
    }
  }
  const runtime = await openHostLibraryForIdentity({
    db: params.db,
    events: params.events,
    identity,
    nowMs: params.nowMs,
    options: params.options,
  });
  return { identity, runtime };
}

/** Stops all active server resources safely during startup failure or shutdown. */
export async function stopServerResources(resources: {
  advertiser: HostAdvertiser | null;
  events: HostEventBroadcaster;
  libraryRuntime: HostLibraryRuntime | null;
  portMapper: HostPortMapper | null;
  server: Http2SyncServer | null;
}): Promise<void> {
  resources.events.close();
  await resources.portMapper?.stop().catch(() => null);
  await resources.advertiser?.stop().catch(() => null);
  await resources.server?.close().catch(() => null);
  await resources.libraryRuntime?.close().catch(() => null);
}

/**
 * Whether the host's library runtime must open again for `updated`: its folder changed, or its
 * role did, as only a primary's runtime takes notes and uploads.
 */
export function needsNewLibraryRuntime(
  current: HostLibraryRuntime | null,
  updated: LoadedHostIdentity,
): boolean {
  return (
    current?.libraryId !== updated.libraryId ||
    current.libraryRootPath !== updated.libraryRootPath ||
    (current.primary !== null) !== (updated.role === 'primary')
  );
}

/**
 * Transitions the host from `previous` to a new `HostLibraryRuntime` for `updated`, clearing old
 * catalog/snapshot/thumbnail files and kept file hashes when `libraryId` changes.
 */
export async function switchHostLibraryRuntime(params: {
  db: HostDatabase;
  events: HostEventBroadcaster;
  isClosed: () => boolean;
  nowMs: () => number;
  options: PrismHostOptions;
  previous: HostLibraryRuntime | null;
  updated: LoadedHostIdentity;
}): Promise<HostLibraryRuntime | null> {
  const { db, events, isClosed, nowMs, options, previous, updated } = params;
  const libraryChanged = previous !== null && previous.libraryId !== updated.libraryId;
  await previous?.close().catch(() => null);
  if (libraryChanged) {
    await clearPreviousLibraryState(options.dataDir);
    // Kept by library path, which another library uses for different files.
    deleteAllFileContents(db);
  }
  if (isClosed()) {
    return null;
  }
  return openHostLibraryForIdentity({ db, events, identity: updated, nowMs, options });
}
