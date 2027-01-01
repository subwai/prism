import type { MainMessage, WorkerMessage } from '#photos/messages';
import { activityReports } from '#photos/worker/messages/activity-reports';
import { WorkerBackend } from '#photos/worker/messages/backend';
import { folderChangeReports } from '#photos/worker/messages/folder-change-reports';
import { reportChanges } from '#photos/worker/messages/report-changes';
import { readStillImage, receiveStillImage } from '#photos/worker/messages/still-images';
import { WindowPorts } from '#photos/worker/messages/window-ports';
import { LibraryViews } from '#photos/worker/views/library-views';
import { Catalog, prepareIndex, prepareRatings } from '@prism/catalog';
import {
  folderLocation,
  moveShareTrashIntoLibrary,
  PhotoLibrary,
  watchFolder,
} from '@prism/library';
import { setRenderAcceleration, thumbnailCache, thumbnailCarrierOf } from '@prism/media';
import { debug, serve, type WorkerRequest } from '@prism/shared';
import path from 'node:path';

const CACHE_ARGUMENT = 3;
const INDEX_ARGUMENT = 4;
const RATINGS_ARGUMENT = 5;
const ROOT_ARGUMENT = 2;
const port = process.parentPort;
const root = process.argv[ROOT_ARGUMENT];
const cacheDirectory = process.argv[CACHE_ARGUMENT];
const indexFile = process.argv[INDEX_ARGUMENT];
const ratingsFile = process.argv[RATINGS_ARGUMENT];
const logViews = debug('worker:views');
const logActivity = debug('worker:activity');
const logTrash = debug('worker:trash');

if (!port || !root || !cacheDirectory || !indexFile || !ratingsFile) {
  throw new Error(
    'Launch the photo worker with a folder, cache directory, index file and ratings file.',
  );
}

// Upgrading a large catalog takes a minute or so, which the main process waits out and the
// window says.
const index = prepareIndex(indexFile, {
  onUpgrading: () => {
    port.postMessage({ kind: 'upgrading' } satisfies WorkerMessage);
  },
});
const cache = thumbnailCache(cacheDirectory);
const library = PhotoLibrary.open(root, {
  // Keeps a thumbnail a hand-over brought, as from the host's copy, under the share file's key.
  carryThumbnail: thumbnailCarrierOf(cache),
  connect: Catalog.threaded(path.join(import.meta.dirname, 'catalog-thread.js')),
  files: { index, ratings: prepareRatings(ratingsFile) },
});
const views = new LibraryViews(library);
const windows = new WindowPorts(logViews);
const backend = new WorkerBackend({
  cache,
  library,
  onFolderRenamed: (from, to) =>
    port.postMessage({ from, kind: 'folderRenamed', to } satisfies WorkerMessage),
  sendEvent: (event) => windows.send(event),
  // Quick Look and the Windows shell render still images of videos and HEIF photos, but only the
  // main process can reach them.
  stillImage:
    process.platform === 'darwin' || process.platform === 'win32'
      ? (...request) => readStillImage(port, ...request)
      : undefined,
  views,
});

views.onNewVersion((view) =>
  windows.send({ kind: 'update', update: { changes: null, views: [view] } }),
);

const activity = activityReports(
  () => library.activity.current(),
  (now) => {
    logActivity('%o', now);
    windows.send({ activity: now, kind: 'activity' });
  },
);
library.activity.onChange(activity.changed);

const folderChanges = folderChangeReports((event) => windows.send(event));
library.onFoldersChanged(folderChanges.report);
library.onDetailsForgotten(() =>
  port.postMessage({ kind: 'detailsForgotten' } satisfies WorkerMessage),
);

/** Answers the main process's `request`. */
async function respond(request: WorkerRequest): Promise<void> {
  port.postMessage(await serve(backend, request));
}

port.on('message', (event) => {
  const message = event.data as MainMessage;
  switch (message.kind) {
    case 'call': {
      respond(message.request);
      break;
    }
    case 'stillImageResponse': {
      receiveStillImage(message);
      break;
    }
    case 'connect': {
      const [window] = event.ports;
      if (window) {
        windows.connect(window, { activity: activity.last(), backend });
      }
      break;
    }
    case 'pauseBackgroundWork': {
      library.scheduler.setPaused('user', message.paused);
      break;
    }
    case 'setRenderAcceleration': {
      setRenderAcceleration(message.acceleration);
      break;
    }
    default: {
      // Never reached: TypeScript stops the build here if a kind is added without its own case.
      message satisfies never;
    }
  }
});
// The main process adds the session, which it names.
port.postMessage({
  folder: {
    id: '.',
    location: await folderLocation(library.root),
    name: path.basename(library.root) || library.root,
  },
  kind: 'ready',
} satisfies WorkerMessage);
library.share.watch(library.signal).catch(() => null);
watchFolder({
  report: (changes) =>
    reportChanges({ backend, library, sendEvent: (event) => windows.send(event), views }, changes),
  root: library.root,
  share: library.share,
  signal: library.signal,
});
library.checkEveryFolder();
// Once the library has an ID file, its Trash is inside it, and older batches at the top of its
// share move there, in the background.
moveShareTrashIntoLibrary(library).then(
  (move) => logTrash('moving the share’s Trash into the library: %o', move),
  (error: unknown) => logTrash('couldn’t move the share’s Trash into the library: %O', error),
);
