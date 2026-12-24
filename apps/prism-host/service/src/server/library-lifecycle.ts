import { type LoadedHostIdentity, loadOrCreateHostIdentity } from '#auth/identity';
import type { PairingState } from '#auth/pairing-window';
import type { ControlEventBroadcaster } from '#control/control-events';
import type { ConfigureLibraryRootResult } from '#control/control-route-context';
import type { HostControlServer } from '#control/control-server';
import type { HostLogBuffer } from '#control/log-buffer';
import type { HostDatabase } from '#database/open';
import type { HostAdvertiser } from '#discovery/mdns-advertiser';
import type { HostPortMapper } from '#discovery/remote/port-mapper';
import { validateLibraryRootPath } from '#disk/path-safety';
import type { HostEventBroadcaster } from '#library/event-broadcaster';
import { HostLibraryRuntime } from '#library/host-library';
import {
  LIBRARY_CATALOG_FILE_NAME,
  SNAPSHOTS_DIR_NAME,
  THUMBNAILS_DIR_NAME,
} from '#library/host-library-setup';
import { describeMirrorProblem } from '#mirror/mirror-problem';
import { deleteAllFileContents } from '#repositories/file-contents';
import {
  updateHostLibraryRoot,
  updateHostLibraryVolumeIdentity,
} from '#repositories/host-identity';
import type { PrismHostOptions } from '#server/host-server-helpers';
import type { KeepAwakeController } from '#server/keep-awake';
import type { HostSettings } from '#settings';
import { type ExpectedLibraryIdentity, readVolumeIdentity } from '@prism/library';
import type { Http2SyncServer } from '@prism/sync';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';

/** Internal handles owned by a running `PrismHost` instance. */
export interface PrismHostDependencies {
  advertiser: HostAdvertiser | null;
  controlEvents: ControlEventBroadcaster | null;
  controlServer: HostControlServer | null;
  db: HostDatabase;
  events: HostEventBroadcaster;
  identity: LoadedHostIdentity;
  initialSetupCode: string | null;
  keepAwake: KeepAwakeController;
  libraryRuntime: HostLibraryRuntime | null;
  logBuffer: HostLogBuffer;
  nowMs: () => number;
  options: PrismHostOptions;
  pairingState: PairingState;
  portMapper: HostPortMapper | null;
  server: Http2SyncServer;
  settings: HostSettings;
  startedAtMs: number;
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
  logBuffer: HostLogBuffer;
  nowMs: () => number;
  onBecamePrimary: () => void;
  options: PrismHostOptions;
}): Promise<HostLibraryRuntime | null> {
  const { db, events, identity, logBuffer, nowMs, onBecamePrimary, options } = params;
  if (!identity.libraryRootPath || !identity.libraryId) {
    return Promise.resolve(null);
  }
  return HostLibraryRuntime.open({
    dataDir: options.dataDir,
    events,
    ffmpeg: options.ffmpeg,
    hostDb: db,
    hostFinder: options.hostFinder,
    hostIdentity: identity,
    identityCheck: volumeIdentityCheckOf(identity),
    inProcessCatalog: options.inProcessCatalog,
    libraryId: identity.libraryId,
    libraryRootPath: identity.libraryRootPath,
    mirrorCheckIntervalMs: options.mirrorCheckIntervalMs,
    nowMs,
    onBecamePrimary: () => {
      logBuffer.info('library', 'This mirror took over as the library’s primary.');
      onBecamePrimary();
    },
    onMirrorProblemChanged: (problem) => {
      if (problem) {
        logBuffer.warn('library', describeMirrorProblem(problem));
      } else {
        logBuffer.info('library', 'The mirror is following the primary again.');
      }
    },
    onSnapshotBuildingChanged: (building) => {
      logBuffer.info(
        'snapshots',
        building ? 'Started building catalog snapshot.' : 'Finished catalog snapshot.',
      );
    },
    snapshotIntervalMs: options.snapshotIntervalMs,
  });
}

/**
 * Validates `folderPath`, persists the library root and volume identity to `host.db`, switches the
 * live library runtime, and notifies host state listeners. Shared by the HTTP/2 and control APIs.
 */
export async function configureHostLibraryRoot(params: {
  allowedBrowseRoots?: readonly string[];
  db: HostDatabase;
  folderPath: string;
  getHostIdentity: () => LoadedHostIdentity;
  logBuffer?: HostLogBuffer;
  onHostStateChanged: () => void;
  onLibraryConfigured: (updated: LoadedHostIdentity) => Promise<void>;
  refreshHostIdentity: () => LoadedHostIdentity;
}): Promise<ConfigureLibraryRootResult> {
  if (params.getHostIdentity().role === 'mirror') {
    const message = 'This host is a mirror, which keeps its copy in the folder it was given.';
    return { kind: 'error', message, status: 409 };
  }
  const validation = await validateLibraryRootPath(params.folderPath, {
    allowedRoots: params.allowedBrowseRoots,
  });
  if (validation.kind !== 'ok') {
    return validation;
  }

  const volume = await readVolumeIdentity(validation.path);
  const current = params.getHostIdentity();
  const libraryId =
    current.libraryRootPath === validation.path && current.libraryId
      ? current.libraryId
      : randomUUID();
  updateHostLibraryRoot(params.db, {
    libraryId,
    libraryRootFileId: volume.rootFileId,
    libraryRootPath: validation.path,
    libraryVolumeId: volume.volumeId,
  });
  const updated = params.refreshHostIdentity();
  await params.onLibraryConfigured(updated);
  params.logBuffer?.info('library', `Configured library folder: ${updated.libraryRootPath}`);
  params.onHostStateChanged();
  return {
    kind: 'ok',
    libraryId: updated.libraryId,
    libraryRootPath: updated.libraryRootPath,
  };
}

/**
 * Opens the read-only library runtime at host startup if a library root is already persisted in
 * `host.db`, recording its volume identity first if upgrading from an older `host.db`.
 */
export async function openStartupLibraryRuntime(params: {
  db: HostDatabase;
  events: HostEventBroadcaster;
  identity: LoadedHostIdentity;
  logBuffer: HostLogBuffer;
  nowMs: () => number;
  onBecamePrimary: () => void;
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
  const runtime = await openHostLibraryForIdentity({ ...params, identity });
  return { identity, runtime };
}

/** Stops all active server resources safely during startup failure or shutdown. */
export async function stopServerResources(resources: {
  advertiser: HostAdvertiser | null;
  controlEvents?: ControlEventBroadcaster | null;
  controlServer?: HostControlServer | null;
  events: HostEventBroadcaster;
  keepAwake?: KeepAwakeController | null;
  libraryRuntime: HostLibraryRuntime | null;
  portMapper: HostPortMapper | null;
  server: Http2SyncServer | null;
}): Promise<void> {
  await resources.controlServer?.close().catch(() => null);
  resources.controlEvents?.close();
  resources.events.close();
  await resources.portMapper?.stop().catch(() => null);
  await resources.advertiser?.stop().catch(() => null);
  await resources.server?.close().catch(() => null);
  await resources.libraryRuntime?.close().catch(() => null);
  resources.keepAwake?.close();
}

/**
 * Whether the host's library runtime must open again for `updated`: its folder changed, or its
 * role did, as only a primary's runtime takes notes and uploads, and only a mirror's follows one.
 */
export function needsNewLibraryRuntime(
  current: HostLibraryRuntime | null,
  updated: LoadedHostIdentity,
): boolean {
  return (
    current?.libraryId !== updated.libraryId ||
    current.libraryRootPath !== updated.libraryRootPath ||
    (current.primary !== null) !== (updated.role === 'primary') ||
    (current.mirror !== null) !== (updated.role === 'mirror')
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
  logBuffer: HostLogBuffer;
  nowMs: () => number;
  /** Hears that a mirror took over as the primary, so the runtime has to be opened again. */
  onBecamePrimary: () => void;
  options: PrismHostOptions;
  previous: HostLibraryRuntime | null;
  updated: LoadedHostIdentity;
}): Promise<HostLibraryRuntime | null> {
  const { db, isClosed, options, previous, updated } = params;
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
  return openHostLibraryForIdentity({ ...params, identity: updated });
}
