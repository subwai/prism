import {
  type FolderStates,
  isDue,
  TO_CHECK,
  TO_READ,
  wasCheckedBefore,
} from '#photos/worker/indexer/folder-states';
import type { FolderRead, IndexOptions, IndexRun } from '#photos/worker/indexer/index-run';
import type { LibraryWalker } from '#photos/worker/indexer/library-walker';
import { WalkLane } from '#photos/worker/indexer/walk-lane';
import type { CurrentPriority } from '#photos/worker/scheduler/scheduler';
import type { Catalog, Scope } from '@prism/catalog';
import { errorMessage } from '@prism/shared';
import path from 'node:path';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.

/**
 * How long a view that opens trusts a folder found unchanged, counted from when the pass that
 * checked it ended (see `CheckTime`): after this, it looks at the folder's times again. The
 * watcher may not hear of what another computer changes on the share, so without it, a view
 * opened hours after the launch's check would show such changes only at the next launch. Within
 * it, the views opened around a launch look nothing up again.
 */
const RECHECK_AFTER_MS = 10 * 60 * 1000;

/** What a walk of a scope uses. */
export interface ScopeWalkSources {
  catalog: Catalog;
  /** What the indexer knows of each folder. */
  states: FolderStates;
  /** Walks the folders inside the scope, as a front lane. */
  walker: LibraryWalker;
  /** Reads a folder on show at once, unless this session read it, once its rows are written. */
  readOnShow: (folderId: string, priority: CurrentPriority) => Promise<FolderRead>;
  now: () => number;
}

/** What a walk of a scope asks for. */
interface ScopeRequest extends IndexOptions {
  scope: Scope;
  /** Stops the walk, as the view closes. */
  signal: AbortSignal;
}

/** Whether `folderId` is the scope's own folder or inside it. */
function isInScope({ directoryId }: Scope, folderId: string) {
  return (
    directoryId === '.' ||
    folderId === directoryId ||
    folderId.startsWith(`${directoryId}${path.sep}`)
  );
}

/**
 * Reads the folders of a scope the catalog may have wrong, as a view opens: its own folder at
 * once, as it is on show, and then, for a view of everything inside it, the folders inside it
 * that are due, ahead of the walker's other folders. The scope runs no walk of its own, so a
 * folder a pass over every folder looks at too is looked at once.
 */
export function walkScope(sources: ScopeWalkSources, request: ScopeRequest): IndexRun {
  const run: Omit<IndexRun, 'done'> = { error: null, errors: [], finished: false };
  const done = (async () => {
    try {
      // Listed first, so the folders the catalog knows are checked by their times, not read.
      if (request.scope.recursive) {
        await listFoldersInScope(sources, request);
      }
      const own = await readOwnFolder(sources, request);
      run.errors.push(...own.errors);
      run.error = own.error;
      if (own.error === null && request.scope.recursive && !request.signal.aborted) {
        await walkInside(sources, request, run);
      }
    } catch (error) {
      run.error ??= errorMessage(error);
    } finally {
      run.finished = true;
    }
  })();
  return Object.assign(run, { done });
}

/** Reads the scope's own folder, on show, after marking all its folders to read for a refresh. */
async function readOwnFolder({ readOnShow, states }: ScopeWalkSources, request: ScopeRequest) {
  const { fullRead = false, scope, signal } = request;
  if (fullRead) {
    const inside = [...states.ids()].filter((id) => isInScope(scope, id));
    states.markToRead(new Set([scope.directoryId, ...inside]));
  }
  const read = await readOnShow(scope.directoryId, () => (signal.aborted ? null : 'visible'));
  for (const id of read.subfolders) {
    states.addFound(id);
  }
  return read;
}

/**
 * Adds the folders the catalog has in the scope that are not known yet, with their folder times,
 * and returns them: to read for a refresh, to check otherwise.
 */
async function listFoldersInScope(
  { catalog, states }: Pick<ScopeWalkSources, 'catalog' | 'states'>,
  { fullRead = false, scope }: Pick<ScopeRequest, 'fullRead' | 'scope'>,
) {
  const listing = await catalog.call('lastReadsToWalk', scope.directoryId);
  return states.add(listing, () => (fullRead ? TO_READ : TO_CHECK));
}

/**
 * Hands the walker the folders inside the scope that are due, as a front lane, and settles once
 * it has looked at them. Those found unchanged over `RECHECK_AFTER_MS` ago are due again. The
 * catalog's folders in the scope are listed as it begins, and again as the lane runs dry, for
 * folders other reads wrote meanwhile.
 */
async function walkInside(
  { catalog, now, states, walker }: ScopeWalkSources,
  { fullRead = false, scope, signal }: ScopeRequest,
  run: Omit<IndexRun, 'done'>,
) {
  const checkedLongAgo = [...states.ids()].filter(
    (id) => isInScope(scope, id) && wasCheckedBefore(states.stateOf(id), now() - RECHECK_AFTER_MS),
  );
  states.forget(checkedLongAgo);
  const due = [...states.ids()].filter(
    (id) => id !== scope.directoryId && isInScope(scope, id) && isDue(states.stateOf(id)),
  );
  const ended = Promise.withResolvers<null>();
  walker.addFrontLane(
    new WalkLane(due),
    {
      // A view's own look counts from when it was.
      checkedAt: () => ({ ms: now() }),
      drained: async () => {
        await catalog.committed();
        return listFoldersInScope({ catalog, states }, { fullRead, scope });
      },
      ended: () => ended.resolve(null),
      fullRead,
      holds: (id) => isInScope(scope, id),
      looked: (_folderId, read) => run.errors.push(...(read?.errors ?? [])),
    },
    signal,
  );
  await ended.promise;
}
