import type { MainMessage, WorkerMessage } from '#photos/messages';
import { activityReports } from '#photos/worker/messages/activity-reports';
import { WorkerBackend } from '#photos/worker/messages/backend';
import { folderChangeReports } from '#photos/worker/messages/folder-change-reports';
import { reportChanges } from '#photos/worker/messages/report-changes';
import { readStillImage, receiveStillImage } from '#photos/worker/messages/still-images';
import { answerWindowCall } from '#photos/worker/messages/window-calls';
import { LibraryViews } from '#photos/worker/views/library-views';
import { Catalog, prepareIndex, prepareRatings } from '@prism/catalog';
import {
  folderLocation,
  moveShareTrashIntoLibrary,
  openExistingJournalForLibrary,
  openJournalForLibrary,
  PhotoLibrary,
  recoverUnfinishedWrites,
  watchFolder,
} from '@prism/library';
import { thumbnailCache, thumbnailCarrierOf } from '@prism/media';
import { debug, serve, type WorkerEvent, type WorkerRequest } from '@prism/shared';
import type { MessagePortMain } from 'electron';
import path from 'node:path';

const CACHE_ARGUMENT = 3;
const INDEX_ARGUMENT = 4;
const RATINGS_ARGUMENT = 5;
const APPLY_JOURNALS_ARGUMENT = 6;
const ROOT_ARGUMENT = 2;
const port = process.parentPort;
const root = process.argv[ROOT_ARGUMENT];
const cacheDirectory = process.argv[CACHE_ARGUMENT];
const indexFile = process.argv[INDEX_ARGUMENT];
const ratingsFile = process.argv[RATINGS_ARGUMENT];
const applyJournals = process.argv[APPLY_JOURNALS_ARGUMENT];
const logViews = debug('worker:views');
const logActivity = debug('worker:activity');
const logTrash = debug('worker:trash');
const logWrites = debug('worker:writes');

if (!port || !root || !cacheDirectory || !indexFile || !ratingsFile || !applyJournals) {
  throw new Error(
    'Launch the photo worker with a folder, cache directory, index file, ratings file and apply journals folder.',
  );
}

// Upgrading a large catalog takes a minute or so, which the main process waits out and the
// window says.
const index = prepareIndex(indexFile, () => {
  // eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron IPC has no targetOrigin.
  port.postMessage({ kind: 'upgrading' } satisfies WorkerMessage);
});
const cache = thumbnailCache(cacheDirectory);
const library = PhotoLibrary.open(root, {
  // Keeps a thumbnail a hand-over brought, as from the host's copy, under the share file's key.
  carryThumbnail: thumbnailCarrierOf(cache),
  connect: Catalog.threaded(path.join(import.meta.dirname, 'catalog-thread.js')),
  files: { index, ratings: prepareRatings(ratingsFile) },
  // Closed as the worker's process ends, which lets the next worker for this library take it.
  openApplyJournal: () => openJournalForLibrary({ folder: applyJournals, root }),
  // Launch recovery checks only existing journals, so opening a folder read-only creates none.
  openExistingApplyJournal: () => openExistingJournalForLibrary({ folder: applyJournals, root }),
});
const views = new LibraryViews(library);
const backend = new WorkerBackend({
  cache,
  library,
  sendEvent: (event) => broadcast(event),
  // Quick Look and the Windows shell render still images of videos and HEIF photos, but only the
  // main process can reach them.
  stillImage:
    process.platform === 'darwin' || process.platform === 'win32'
      ? (...request) => readStillImage(port, ...request)
      : undefined,
  views,
});

/** Window ports. They are sent every event, and may call only the window's methods. */
const windows = new Set<MessagePortMain>();

/** Sends every window an event it did not ask for; see `WorkerEvent`. */
function broadcast(event: WorkerEvent) {
  for (const view of event.kind === 'update' ? event.update.views : []) {
    logViews(
      '%s at version %d: %d entries%s',
      view.viewId,
      view.version,
      view.count,
      view.loading ? ', loading' : '',
    );
  }
  for (const window of windows) {
    // eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron IPC has no targetOrigin.
    window.postMessage(event);
  }
}
views.onNewVersion((view) =>
  broadcast({ kind: 'update', update: { changes: null, views: [view] } }),
);

const activity = activityReports(
  () => library.activity.current(),
  (now) => {
    logActivity('%o', now);
    broadcast({ activity: now, kind: 'activity' });
  },
);
library.activity.onChange(activity.changed);

const folderChanges = folderChangeReports(broadcast);
library.onFoldersChanged(folderChanges.report);
library.onDetailsForgotten(() =>
  // eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron IPC has no targetOrigin.
  port.postMessage({ kind: 'detailsForgotten' } satisfies WorkerMessage),
);

/** Answers the main process's `request`. */
async function respond(request: WorkerRequest): Promise<void> {
  // eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron IPC has no targetOrigin.
  port.postMessage(await serve(backend, request));
}

/** Answers what the window sent over `window`, if it is a call; see `answerWindowCall`. */
async function respondToWindow(window: MessagePortMain, message: unknown): Promise<void> {
  const response = await answerWindowCall(backend, message);
  if (response) {
    // eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron IPC has no targetOrigin.
    window.postMessage(response);
  }
}

/** The window's page calls this worker directly over `window`, without the main process. */
function connect(window: MessagePortMain) {
  windows.add(window);
  // A window is only sent changes, so it is sent what is under way when it connects.
  // eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron IPC has no targetOrigin.
  window.postMessage({ activity: activity.last(), kind: 'activity' } satisfies WorkerEvent);
  window.on('message', (event) => respondToWindow(window, event.data));
  window.on('close', () => windows.delete(window));
  window.start();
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
        connect(window);
      }
      break;
    }
    case 'pauseBackgroundWork': {
      library.scheduler.setPaused('user', message.paused);
      break;
    }
    default: {
      // Never reached: TypeScript stops the build here if a kind is added without its own case.
      message satisfies never;
    }
  }
});
// The main process adds the session, which it names.
// eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron IPC has no targetOrigin.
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
  report: (changes) => reportChanges({ backend, library, sendEvent: broadcast, views }, changes),
  root: library.root,
  share: library.share,
  signal: library.signal,
});
library.checkEveryFolder();
// A rating that a crash or power cut stopped midway is finished or undone as the worker starts,
// once the folder can be reached; while it is offline, the journal keeps it for the next start.
recoverUnfinishedWrites(library).then(
  (outcomes) => logWrites('finished or undid unfinished writes: %o', outcomes),
  (error: unknown) => logWrites('couldn’t finish or undo unfinished writes: %O', error),
);
// Once the library has an ID file, its Trash is inside it, and older batches at the top of its
// share move there, in the background.
moveShareTrashIntoLibrary(library).then(
  (move) => logTrash('moving the share’s Trash into the library: %o', move),
  (error: unknown) => logTrash('couldn’t move the share’s Trash into the library: %O', error),
);
