import {
  type HostAddressUpdate,
  hostReadOnlyReason,
  type HostWorkerConfig,
  parseHostAddressUpdates,
  parseHostWorkerConfig,
} from '#photos/host-config';
import { addedFilesFolderBeside } from '#photos/host-worker/added-files';
import { HostWorkerBackend } from '#photos/host-worker/backend';
import { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { HostEdits } from '#photos/host-worker/host-edits';
import { LibraryHosts } from '#photos/host-worker/library-hosts';
import { readNoteSigner } from '#photos/host-worker/note-signer';
import { OutboxSync } from '#photos/host-worker/outbox-sync';
import { freeBytesOnDisk } from '#photos/host-worker/pinned-originals/local-copies';
import { PinnedOriginals } from '#photos/host-worker/pinned-originals/pinned-originals';
import { type CatalogSyncUpdate, HostSyncClient } from '#photos/host-worker/sync-client';
import { hostTakesNotes, watchHostOffline } from '#photos/host-worker/sync-connection';
import { HostThumbnailStreamer } from '#photos/host-worker/thumbnail-stream';
import { HostViews } from '#photos/host-worker/views';
import type { HostMainMessage, OpenedRoot, WorkerMessage } from '#photos/messages';
import { activityReports } from '#photos/worker/messages/activity-reports';
import { WindowPorts } from '#photos/worker/messages/window-ports';
import { Catalog } from '@prism/catalog';
import { setRenderAcceleration, thumbnailCache } from '@prism/media';
import { debug, type LibraryUpdate, serve, type ViewState } from '@prism/shared';
import type { HostCapabilities } from '@prism/sync';
import path from 'node:path';

const port = process.parentPort;
const logViews = debug('host-worker:views');
const logActivity = debug('host-worker:activity');

if (!port) {
  throw new Error('Launch host-worker as an Electron utility process.');
}

interface ActiveHostWorker {
  activity: ReturnType<typeof activityReports>;
  backend: HostWorkerBackend;
  windows: WindowPorts;
  setPaused: (paused: boolean) => void;
  updateHostAddresses: (hosts: HostAddressUpdate[]) => void;
}

let active: ActiveHostWorker | null = null;

/** Tells main that the catalog is being upgraded, which can take longer than a start should. */
function tellMainUpgrading(): void {
  port.postMessage({ kind: 'upgrading' } satisfies WorkerMessage);
}

/** What the windows have to show again after the catalog caught up with the host by `update`. */
function libraryUpdateOf(update: CatalogSyncUpdate, views: ViewState[]): LibraryUpdate {
  // A whole new catalog, or folders gone from this one, can change anything on screen.
  if (update.kind === 'snapshot' || update.hasRemovedFolders) {
    return { changes: { changed: [], everything: true }, views };
  }
  return { changes: null, folders: update.folders, tiles: update.tiles, views };
}

/** Whether `update` changes anything in the window's tree or open views. */
function hasWindowUpdate(update: LibraryUpdate): boolean {
  return (
    update.changes !== null ||
    (update.folders?.length ?? 0) > 0 ||
    (update.tiles?.length ?? 0) > 0 ||
    update.views.length > 0
  );
}

/** The library as main and the windows know it. */
function openedLibraryOf(
  { deviceRole, hostId, hostRole, libraryId }: HostWorkerConfig,
  name: string,
  updateRequired: string | null,
): OpenedRoot {
  return {
    id: '.',
    location: 'network',
    name,
    readOnlyReason: hostReadOnlyReason({ deviceRole, hostRole }) ?? undefined,
    source: { hostId, kind: 'host', libraryId },
    ...(updateRequired === null ? {} : { updateRequired }),
  };
}

function startHostWorker(config: HostWorkerConfig): ActiveHostWorker {
  const catalogThreadEntry = path.join(import.meta.dirname, 'catalog-thread.js');
  const catalogStore = new HostCatalogStore({
    catalogFile: config.catalogFile,
    connect: Catalog.threaded(catalogThreadEntry, { views: true }),
    onUpgrading: tellMainUpgrading,
  });

  const views = new HostViews(catalogStore);
  const windows = new WindowPorts(logViews);
  // Made once the sync client they use is; a catalog update can only come after that.
  let outboxSync: OutboxSync | null = null;
  let pinned: PinnedOriginals | null = null;
  let thumbnails: HostThumbnailStreamer | null = null;
  // What the host said it supports when last reached; the outbox sync sends notes only to a primary.
  let hostCapabilities: HostCapabilities | null = null;
  // Why this Mac can't edit now: its role and the host's can change while the library is open.
  const readOnlyReason = () =>
    hostReadOnlyReason({
      deviceRole: hostCapabilities?.deviceRole ?? config.deviceRole,
      hostRole: hostCapabilities?.hostRole ?? config.hostRole,
    });

  views.onNewVersion((view) => {
    windows.send({ kind: 'update', update: { changes: null, views: [view] } });
  });

  async function handleCatalogUpdated(update: CatalogSyncUpdate): Promise<void> {
    const refreshedViews =
      update.kind === 'snapshot' || update.wasSwapped ? await views.reloadAfterCatalogSwap() : [];
    // First, so an added file the host filed into a pinned folder is kept, not downloaded again.
    await outboxSync?.catalogUpdated();
    pinned?.catalogUpdated(update);
    if (update.kind !== 'catchUp' || !update.onlyDetails || update.editsChanged) {
      thumbnails?.onCatalogUpdated();
    }
    const windowUpdate = libraryUpdateOf(update, refreshedViews);
    if (hasWindowUpdate(windowUpdate)) {
      windows.send({ kind: 'update', update: windowUpdate });
    }
  }

  const syncClient = new HostSyncClient({
    catalogStore,
    config,
    onCatalogUpdated: handleCatalogUpdated,
    onUpgrading: tellMainUpgrading,
  });

  const pinnedOriginals = new PinnedOriginals({
    catalogFile: config.catalogFile,
    catalogStore,
    freeBytes: freeBytesOnDisk,
    getClient: () => syncClient.getClient(),
  });
  pinned = pinnedOriginals;

  const addedFilesFolder = addedFilesFolderBeside(config.catalogFile);
  const outbox = new OutboxSync({
    addedFilesFolder,
    catalogStore,
    getClient: () => syncClient.getClient(),
    hostTakesNotes: () => hostTakesNotes(hostCapabilities),
    keepAddedFile: (add) => pinnedOriginals.keepAddedFile(add),
  });
  outboxSync = outbox;

  const hosts = new LibraryHosts({ config, syncClient });
  const thumbnailStreamer = new HostThumbnailStreamer({
    cache: thumbnailCache(config.cacheDirectory),
    catalogStore,
    getHost: () => hosts.current(),
    sendThumbnail: (thumbnail) => windows.send({ kind: 'thumbnail', thumbnail }),
  });
  thumbnails = thumbnailStreamer;
  hosts.onOtherHostChange(() => {
    if (hosts.otherHostName() !== null) {
      thumbnailStreamer.onHostOnline();
    }
  });

  const activity = activityReports(
    () => ({
      ...syncClient.activity(),
      otherHost: hosts.otherHostName(),
      outbox: outbox.activity(),
      pinned: pinnedOriginals.activity(),
      readOnlyReason: readOnlyReason(),
    }),
    (now) => {
      logActivity('%o', now);
      windows.send({ activity: now, kind: 'activity' });
    },
  );
  syncClient.onOnline((capabilities) => {
    hostCapabilities = capabilities;
    thumbnailStreamer.onHostOnline();
    outbox.connected();
    pinnedOriginals.hostOnline();
    activity.changed();
    // Main remembers the roles, so the library opens with the right edit rights next time.
    const { deviceRole, hostRole } = capabilities;
    port.postMessage({ kind: 'roles', roles: { deviceRole, hostRole } } satisfies WorkerMessage);
  });

  watchHostOffline(syncClient.onStatusChange, (offline) =>
    port.postMessage({ kind: 'hostOffline', offline } satisfies WorkerMessage),
  );
  syncClient.onActivityChange(activity.changed);
  hosts.onOtherHostChange(activity.changed);
  catalogStore.onActivity(activity.changed);
  outbox.onChange(activity.changed);
  pinnedOriginals.onChange(activity.changed);

  const edits = new HostEdits({
    addedFilesFolder,
    catalogStore,
    onOutboxChanged: () => outbox.wake(),
    readOnlyReason,
    readSigner: () => readNoteSigner(config.identityFile),
    views,
  });
  const libraryName = config.libraryName || config.displayName;
  const backend = new HostWorkerBackend({
    catalogStore,
    edits,
    hosts,
    libraryName,
    onFolderRenamed: (from, to) =>
      port.postMessage({ from, kind: 'folderRenamed', to } satisfies WorkerMessage),
    pinned: pinnedOriginals,
    syncClient,
    thumbnails: thumbnailStreamer,
    views,
  });

  port.postMessage({
    folder: openedLibraryOf(config, libraryName, catalogStore.updateRequiredMessage),
    kind: 'ready',
  } satisfies WorkerMessage);

  syncClient.start();
  // Counts what waits, and sends it once the host is reached.
  outbox.wake();
  pinnedOriginals
    .start()
    .catch((error: unknown) => logActivity('pinned originals failed to start: %o', error));

  return {
    activity,
    backend,
    setPaused: (paused) => {
      syncClient.setPaused(paused);
      pinnedOriginals.setPaused(paused);
    },
    updateHostAddresses: (updates) => {
      const own = updates.find((update) => update.hostId === config.hostId);
      if (own) {
        syncClient.updateAddresses(own);
      }
      hosts.updateHostAddresses(updates);
    },
    windows,
  };
}

port.on('message', (event) => {
  const message = event.data as HostMainMessage;
  switch (message.kind) {
    case 'init': {
      active ??= startHostWorker(parseHostWorkerConfig(message.config));
      break;
    }
    case 'call': {
      if (active) {
        serve(active.backend, message.request)
          .then((response) => port.postMessage(response))
          .catch(() => null);
      }
      break;
    }
    case 'connect': {
      const [window] = event.ports;
      if (window && active) {
        active.windows.connect(window, {
          activity: active.activity.last(),
          backend: active.backend,
        });
      }
      break;
    }
    case 'pauseBackgroundWork': {
      active?.setPaused(message.paused);
      break;
    }
    case 'setRenderAcceleration': {
      setRenderAcceleration(message.acceleration);
      break;
    }
    case 'updateHostAddresses': {
      active?.updateHostAddresses(parseHostAddressUpdates(message.hosts));
      break;
    }
    case 'stillImageResponse': {
      break;
    }
    default: {
      message satisfies never;
    }
  }
});
