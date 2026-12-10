import type { WorkerBackend } from '#photos/worker/messages/backend';
import type { LibraryViews } from '#photos/worker/views/library-views';
import type { PathChanges, PhotoLibrary } from '@prism/library';
import {
  debug,
  findStaleEntryIds,
  type FolderChanges,
  OneAfterAnother,
  type WorkerEvent,
} from '@prism/shared';

const log = debug('worker:changes');

/** Where a batch of changes goes: the library, its views, its worker's backend, and the windows. */
export interface ChangeTargets {
  library: PhotoLibrary;
  views: LibraryViews;
  backend: Pick<WorkerBackend, 'remakeStaleThumbnails'>;
  sendEvent: (event: WorkerEvent) => void;
}

/**
 * Sends the windows what changed on disk, in two steps.
 * 1. The entries whose thumbnails and originals are out of date are sent at once, as they need
 *    nothing more. Only then are the thumbnails on screen made again, so the new ones arrive
 *    after the window has dropped the old ones.
 * 2. The changes themselves wait for the views' versions that include them, and go out together
 *    with those versions, so a window applies both at once.
 */
async function sendChanges(
  { library, views: libraryViews, backend, sendEvent }: ChangeTargets,
  { changed, everything }: PathChanges,
) {
  if (everything) {
    library.forget();
    libraryViews.reloadOpenViews();
  }
  const changes: FolderChanges = {
    changed: everything ? [] : await library.describeChanges(changed),
    everything,
  };
  const stale = findStaleEntryIds(changes.changed);
  if (stale.length > 0) {
    sendEvent({ entryIds: stale, kind: 'stale' });
    backend.remakeStaleThumbnails(stale);
  }
  log(
    'saw %o, sent %o',
    changed.map(({ id }) => id),
    everything
      ? 'everything'
      : changes.changed.map(({ id, contentChanged, entry }) =>
          entry ? `${id}${contentChanged ? ' (rewritten)' : ''}` : `${id} (gone)`,
        ),
  );
  if (changes.everything || changes.changed.length > 0) {
    // Changes still go out if the catalog cannot say what the views are now.
    const views = await libraryViews.current().catch(() => []);
    sendEvent({ kind: 'update', update: { changes, views } });
  }
}

/**
 * Batches are sent in the order they came, each after the one before. A worker serves one library.
 */
const batchesInTurn = new OneAfterAnother();

/** Sends the windows a batch of changes, after the batches before it. */
export function reportChanges(to: ChangeTargets, changes: PathChanges): void {
  // A batch that fails to describe is lost, but must not stop the ones after it.
  batchesInTurn
    .run(() => sendChanges(to, changes))
    .catch((error: unknown) => log('failed to describe: %s', String(error)));
}
