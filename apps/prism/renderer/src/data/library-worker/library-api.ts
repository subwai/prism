import type { LibraryWorker } from '#data/library-worker/library-worker';
import {
  mainProcessErrorMessage,
  type OutboxAPI,
  type PhotoRoot,
  type PhotosAPI,
  type PhotosMainAPI,
  type PinnedOriginalsAPI,
  type TrashAPI,
} from '@prism/shared';

/** What a call that returns nothing gives the window once it succeeds. */
function done() {
  return { kind: 'done' as const };
}

/** What a failed call gives the window, which shows the message to the user. */
function failed(error: unknown) {
  return { error: mainProcessErrorMessage(error), kind: 'failed' as const };
}

/**
 * The photo API: the main process's part, `main`, for picking folders, menus and files, and the
 * rest asked of the library's `worker` directly.
 */
export function photosAPI(main: PhotosMainAPI, worker: LibraryWorker): PhotosAPI {
  /** Waits for the port to the opened library's worker, which the preload posts on its way. */
  async function connectTo(root: PhotoRoot | null) {
    if (root) {
      await worker.connected(root.session);
    }
    return root;
  }
  return {
    // The main process answers the rest of `main` as it is.
    ...main,
    closeFolder: async () => {
      worker.close();
      await main.closeFolder();
    },
    closeView: (viewId) => worker.call('closeView', viewId),
    getEntry: (entryId) => worker.call('getEntry', entryId),
    getFolderState: (directoryId) => worker.call('getFolderState', directoryId),
    listFoldersById: (folderIds) => worker.call('listFoldersById', folderIds),
    listSubfolders: (parentIds) => worker.call('listSubfolders', parentIds),
    listWholeTree: () => worker.call('listWholeTree'),
    onActivity: (listener) => worker.onActivity(listener),
    onStale: (listener) => worker.staleEntries.add(listener),
    onThumbnail: (listener) => worker.thumbnails.add(listener),
    onUpdate: (listener) => worker.updates.add(listener),
    openFolder: () => main.openFolder().then(connectTo),
    openHostLibrary: (hostId, libraryId) =>
      main.openHostLibrary(hostId, libraryId).then(async (root) => {
        await worker.connected(root.session);
        return root;
      }),
    openView: (spec) => worker.call('openView', spec),
    // Failures are the user's to read, such as a photo on a disk that can't be changed.
    rateEntry: (entryId, rating) =>
      worker
        .call('rate', entryId, rating)
        .then((entry) => ({ entry, kind: 'rated' as const }), failed),
    readAdjustments: (entryId) => worker.call('readAdjustments', entryId),
    // Failures are the user's to read, such as the share being offline.
    readFileInfo: (entryId) =>
      worker
        .call('readFileInfo', entryId)
        .then((groups) => ({ groups, kind: 'read' as const }), failed),
    refresh: () => worker.call('refresh'),
    // Failures are the user's to read, such as a name already taken, so they come back as values.
    renameEntry: (entryId, name) =>
      worker
        .call('rename', entryId, name)
        .then(({ changes, entry }) => ({ changes, entry, kind: 'renamed' as const }), failed),
    reportScreenContents: (contents) => worker.call('reportScreenContents', contents),
    restoreLibrary: () => main.restoreLibrary().then(connectTo),
    // A still image stored as the folder closes comes back as a failed result, which the tile
    // shows, rather than as an error.
    storeThumbnail: (stillImage) =>
      worker.call('storeThumbnail', stillImage).catch((error: unknown) => ({
        message: mainProcessErrorMessage(error),
        status: 'failed' as const,
      })),
    viewErrors: (viewId) => worker.call('viewErrors', viewId),
    viewFacets: (viewId) => worker.call('viewFacets', viewId),
    viewIndexOf: (viewId, version, entryId) => worker.call('viewIndexOf', viewId, version, entryId),
    viewRows: (viewId, version, start, count) =>
      worker.call('viewRows', viewId, version, start, count),
  };
}

/**
 * What waits to reach the primary host: the main process adds photos, from its open dialog, and
 * the library's `worker` answers the rest directly.
 */
export function outboxAPI(main: Pick<OutboxAPI, 'addPhotos'>, worker: LibraryWorker): OutboxAPI {
  return {
    addPhotos: (folderId) => main.addPhotos(folderId),
    dismissSetAsideEdits: (opIds) => worker.call('dismissSetAsideEdits', opIds),
    setAsideEdits: () => worker.call('setAsideEdits'),
  };
}

/** Which folders of a library on a host this Mac keeps the originals of, asked of its `worker`. */
export function pinnedOriginalsAPI(worker: LibraryWorker): PinnedOriginalsAPI {
  return {
    setFolderPinned: (folderId, isPinned) => worker.call('setFolderPinned', folderId, isPinned),
  };
}

/** Moving a view's matches to the Trash, asked of the library's `worker` directly. */
export function trashAPI(worker: LibraryWorker): TrashAPI {
  return {
    // Failures are the user's to read, such as a share gone offline, so they come back as values.
    deleteTrashBatch: (batchId) => worker.call('deleteTrashBatch', batchId).then(done, failed),
    emptyPrismTrash: () => worker.call('emptyPrismTrash').then(done, failed),
    getTrashLocation: () => worker.call('getTrashLocation'),
    onTrashProgress: (listener) => worker.trashProgress.add(listener),
    prismTrash: () => worker.call('prismTrash'),
    prismTrashContents: (batchId) => worker.call('prismTrashContents', batchId),
    putBackTrashBatch: (batchId) =>
      worker
        .call('putBackTrashBatch', batchId)
        .then((summary) => ({ ...summary, kind: 'undone' as const }), failed),
    trashView: (viewId, version, choices, destination) =>
      worker
        .call('trashView', viewId, version, choices, destination)
        .then((summary) => ({ ...summary, kind: 'ran' as const }), failed),
    undoTrash: (runId) =>
      worker
        .call('undoTrash', runId)
        .then((summary) => ({ ...summary, kind: 'undone' as const }), failed),
    viewTrashFiles: (viewId, version, choices) =>
      worker.call('viewTrashFiles', viewId, version, choices),
    viewTrashPlan: (viewId, version, choices) =>
      worker.call('viewTrashPlan', viewId, version, choices),
  };
}
