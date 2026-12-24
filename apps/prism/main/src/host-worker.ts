import { type HostWorkerConfig, parseHostWorkerConfig } from '#photos/host-config';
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
import { hostTakesNotes } from '#photos/host-worker/sync-connection';
import { HostThumbnailStreamer } from '#photos/host-worker/thumbnail-stream';
import { HostViews } from '#photos/host-worker/views';
import type { HostMainMessage, WorkerMessage } from '#photos/messages';
import { activityReports } from '#photos/worker/messages/activity-reports';
import { answerWindowCall } from '#photos/worker/messages/window-calls';
import { Catalog } from '@prism/catalog';
import { thumbnailCache } from '@prism/media';
import { debug, serve, type WorkerEvent, type WorkerRequest } from '@prism/shared';
import type { HostCapabilities } from '@prism/sync';
import type { MessagePortMain } from 'electron';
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
  connectWindow: (window: MessagePortMain) => void;
  setPaused: (paused: boolean) => void;
}

let active: ActiveHostWorker | null = null;

function startHostWorker(config: HostWorkerConfig): ActiveHostWorker {
  const catalogThreadEntry = path.join(import.meta.dirname, 'catalog-thread.js');
  const catalogStore = new HostCatalogStore({
    catalogFile: config.catalogFile,
    connect: Catalog.threaded(catalogThreadEntry, { views: true }),
    onUpgrading: () => {
      // eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron IPC has no targetOrigin.
      port.postMessage({ kind: 'upgrading' } satisfies WorkerMessage);
    },
  });

  const views = new HostViews(catalogStore);
  const windows = new Set<MessagePortMain>();
  // Made once the sync client they use is; a catalog update can only come after that.
  let outboxSync: OutboxSync | null = null;
  let pinned: PinnedOriginals | null = null;
  let thumbnails: HostThumbnailStreamer | null = null;
  // What the host said it supports when last reached; the outbox sync sends notes only to a primary.
  let hostCapabilities: HostCapabilities | null = null;

  function broadcast(event: WorkerEvent): void {
    for (const view of event.kind === 'update' ? event.update.views : []) {
      logViews('%s at version %d: %d entries', view.viewId, view.version, view.count);
    }
    for (const window of windows) {
      // eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron IPC has no targetOrigin.
      window.postMessage(event);
    }
  }

  views.onNewVersion((view) => {
    broadcast({ kind: 'update', update: { changes: null, views: [view] } });
  });

  async function handleCatalogUpdated(update: CatalogSyncUpdate): Promise<void> {
    const refreshedViews = await views.reloadAfterCatalogSwap();
    // First, so an added file the host filed into a pinned folder is kept, not downloaded again.
    await outboxSync?.catalogUpdated();
    pinned?.catalogUpdated(update);
    thumbnails?.onCatalogUpdated();
    switch (update.kind) {
      case 'snapshot': {
        broadcast({
          kind: 'update',
          update: {
            changes: { changed: [], everything: true },
            views: refreshedViews,
          },
        });
        break;
      }
      case 'catchUp': {
        broadcast({
          kind: 'update',
          update: update.hasRemovedFolders
            ? {
                changes: { changed: [], everything: true },
                views: refreshedViews,
              }
            : {
                changes: null,
                folders: update.folders,
                tiles: update.tiles,
                views: refreshedViews,
              },
        });
        break;
      }
      default: {
        update satisfies never;
      }
    }
  }

  const syncClient = new HostSyncClient({
    catalogStore,
    config,
    onCatalogUpdated: handleCatalogUpdated,
    onUpgrading: () => {
      // eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron IPC has no targetOrigin.
      port.postMessage({ kind: 'upgrading' } satisfies WorkerMessage);
    },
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
    sendThumbnail: (thumbnail) => broadcast({ kind: 'thumbnail', thumbnail }),
  });
  thumbnails = thumbnailStreamer;
  hosts.onOtherHostChange(() => {
    if (hosts.otherHostName() !== null) {
      thumbnailStreamer.onHostOnline();
    }
  });

  syncClient.onOnline((capabilities) => {
    hostCapabilities = capabilities;
    thumbnailStreamer.onHostOnline();
    outbox.connected();
    pinnedOriginals.hostOnline();
    // Main remembers the host's role, so the library opens with the right edit rights next time.
    // eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron IPC has no targetOrigin.
    port.postMessage({ hostRole: capabilities.hostRole, kind: 'hostRole' } satisfies WorkerMessage);
  });

  const activity = activityReports(
    () => ({
      ...syncClient.activity(),
      otherHost: hosts.otherHostName(),
      outbox: outbox.activity(),
      pinned: pinnedOriginals.activity(),
    }),
    (now) => {
      logActivity('%o', now);
      broadcast({ activity: now, kind: 'activity' });
    },
  );
  syncClient.onActivityChange(activity.changed);
  hosts.onOtherHostChange(activity.changed);
  catalogStore.onActivity(activity.changed);
  outbox.onChange(activity.changed);
  pinnedOriginals.onChange(activity.changed);

  const edits = new HostEdits({
    addedFilesFolder,
    catalogStore,
    editing: config.editing,
    onOutboxChanged: () => outbox.wake(),
    readSigner: () => readNoteSigner(config.identityFile),
    views,
  });
  const libraryName = config.libraryName || config.displayName;
  const backend = new HostWorkerBackend({
    catalogStore,
    edits,
    hosts,
    libraryName,
    pinned: pinnedOriginals,
    syncClient,
    thumbnails: thumbnailStreamer,
    views,
  });

  async function respondToWindow(window: MessagePortMain, message: unknown): Promise<void> {
    const response = await answerWindowCall(backend, message);
    if (response) {
      // eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron IPC has no targetOrigin.
      window.postMessage(response);
    }
  }

  function connectWindow(window: MessagePortMain): void {
    windows.add(window);
    // eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron IPC has no targetOrigin.
    window.postMessage({ activity: activity.last(), kind: 'activity' } satisfies WorkerEvent);
    window.on('message', (event) => respondToWindow(window, event.data));
    window.on('close', () => windows.delete(window));
    window.start();
  }

  const updateRequired = catalogStore.updateRequiredMessage ?? undefined;
  // eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron IPC has no targetOrigin.
  port.postMessage({
    folder: {
      id: '.',
      location: 'network',
      name: libraryName,
      ...(config.editing.kind === 'read-only' ? { readOnlyReason: config.editing.reason } : {}),
      source: { hostId: config.hostId, kind: 'host', libraryId: config.libraryId },
      ...(updateRequired === undefined ? {} : { updateRequired }),
    },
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
    connectWindow,
    setPaused: (paused) => {
      syncClient.setPaused(paused);
      pinnedOriginals.setPaused(paused);
    },
  };
}

async function respond(backend: HostWorkerBackend, request: WorkerRequest): Promise<void> {
  // eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron IPC has no targetOrigin.
  port.postMessage(await serve(backend, request));
}

port.on('message', (event) => {
  const message = event.data as HostMainMessage;
  switch (message.kind) {
    case 'init': {
      if (!active) {
        active = startHostWorker(parseHostWorkerConfig(message.config));
      }
      break;
    }
    case 'call': {
      if (active) {
        respond(active.backend, message.request);
      }
      break;
    }
    case 'connect': {
      const [window] = event.ports;
      if (window && active) {
        active.connectWindow(window);
      }
      break;
    }
    case 'pauseBackgroundWork': {
      active?.setPaused(message.paused);
      break;
    }
    case 'stillImageResponse': {
      // Host libraries stream thumbnails from Prism Host and never request local video stills.
      break;
    }
    default: {
      message satisfies never;
    }
  }
});
