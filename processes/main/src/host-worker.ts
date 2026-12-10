import { type HostWorkerConfig, parseHostWorkerConfig } from '#photos/host-config';
import { HostWorkerBackend } from '#photos/host-worker/backend';
import { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { type CatalogSyncUpdate, HostSyncClient } from '#photos/host-worker/sync-client';
import { HostThumbnailStreamer } from '#photos/host-worker/thumbnail-stream';
import { HostViews } from '#photos/host-worker/views';
import type { HostMainMessage, WorkerMessage } from '#photos/messages';
import { activityReports } from '#photos/worker/messages/activity-reports';
import { answerWindowCall } from '#photos/worker/messages/window-calls';
import { Catalog } from '@prism/catalog';
import { thumbnailCache } from '@prism/media';
import { debug, serve, type WorkerEvent, type WorkerRequest } from '@prism/shared';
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

  const cache = thumbnailCache(config.cacheDirectory);
  const thumbnails = new HostThumbnailStreamer({
    cache,
    catalogStore,
    getClient: () => syncClient.getClient(),
    sendThumbnail: (thumbnail) => broadcast({ kind: 'thumbnail', thumbnail }),
  });

  syncClient.onOnline(() => thumbnails.onHostOnline());

  const activity = activityReports(
    () => syncClient.activity(),
    (now) => {
      logActivity('%o', now);
      broadcast({ activity: now, kind: 'activity' });
    },
  );
  syncClient.onActivityChange(activity.changed);
  catalogStore.onActivity(activity.changed);

  const backend = new HostWorkerBackend({
    catalogStore,
    syncClient,
    thumbnails,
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
      name: config.libraryName || config.displayName,
      readOnly: true,
      source: { hostId: config.hostId, kind: 'host', libraryId: config.libraryId },
      ...(updateRequired === undefined ? {} : { updateRequired }),
    },
    kind: 'ready',
  } satisfies WorkerMessage);

  syncClient.start();

  return {
    activity,
    backend,
    connectWindow,
    setPaused: (paused) => syncClient.setPaused(paused),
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
