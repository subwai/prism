import type { FolderRead } from '#photos/worker/indexer/index-run';
import type { CurrentPriority } from '#photos/worker/scheduler/scheduler';
import type { Scope } from '@prism/catalog';
import { runAFewAtATime } from '@prism/shared';
import path from 'node:path';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.

// How many folders a walk hands the scheduler at once. The scheduler then reads them as its
// folder limits allow.
const READ_AHEAD = 16;

/** How deep `id` is inside the library, whose own folder is `.`. */
export function depthOf(id: string): number {
  return id === '.' ? 0 : id.split(path.sep).length;
}

/**
 * How a walk found a folder:
 * - `own`: the scope's own folder, which is on screen.
 * - `known`: one the catalog knew inside the scope as the walk began. It is found again on disk
 *   with its links resolved, because it may have changed.
 * - `listed`: one a read listed inside a folder already resolved, after the walk began: a read in
 *   this walk, or another read that wrote it to the catalog meanwhile. It is new to the catalog
 *   (on an empty catalog, every folder is), so it has no folder times.
 */
export type FoundAs = 'own' | 'known' | 'listed';

export interface FolderWalk {
  scope: Scope;
  /**
   * Lists the folders the catalog knows inside the scope. A recursive walk lists them as it
   * begins, and again each time it runs out of folders, for those other reads wrote meanwhile.
   */
  listKnownFolders: () => Promise<string[]>;
  /**
   * Reads a folder at `priority`; `found` says how the walk found it. A folder skipped, as one
   * already read, returns no subfolders: the walk finds them in the catalog instead.
   */
  read: (folder: string, found: FoundAs, priority: CurrentPriority) => Promise<FolderRead>;
  onRead: (folder: string, read: FolderRead) => void;
  /** Called with how many folders the walk has looked at, of how many it has found so far. */
  onProgress?: (looked: number, found: number) => void;
  signal: AbortSignal;
}

/**
 * The folders a walk has found, in the order it reads them, breadth first, each once. The first
 * is the scope's own folder, which the walk reads alone before taking the rest.
 */
function foldersToWalk(ownFolder: string) {
  const order = [ownFolder];
  const seen = new Set(order);
  // Folders the catalog knew as the walk began are found again on disk, because they may have
  // changed. Folders found later were listed inside a folder already resolved.
  const known = new Set(order);
  let next = 1;
  return {
    /** Adds the folders in `ids` not found yet, shallowest first, and returns how many. */
    add(ids: string[], found: 'known' | 'listed'): number {
      const unseen = ids.filter((id) => !seen.has(id));
      for (const id of unseen.toSorted((left, right) => depthOf(left) - depthOf(right))) {
        order.push(id);
        seen.add(id);
        if (found === 'known') {
          known.add(id);
        }
      }
      return unseen.length;
    },
    /** How many folders the walk has found. */
    count: () => order.length,
    foundAs: (id: string): FoundAs => (known.has(id) ? 'known' : 'listed'),
    /** The next folder after the scope's own to read, or `null` if every one found was taken. */
    takeNext(): string | null {
      const folder = order[next];
      if (folder === undefined) {
        return null;
      }
      next += 1;
      return folder;
    },
  };
}

/**
 * Reads the folders of a scope breadth first, until done or `signal` aborts: its own folder,
 * then the ones the catalog knew inside it, shallowest first, then the ones the reads find.
 *
 * A folder another read already read is skipped, and its subfolders are taken from the catalog
 * rather than asked for one folder at a time: asking for each took 3,300 calls a second on the
 * window's side of the catalog as a walk skipped a library of 43,000 folders. So once the walk
 * runs out of folders, it lists the catalog's folders in the scope once more and walks those it
 * has not seen. That takes one or two lists, and at most one per level of folders when another
 * read is reading an empty catalog ahead of it.
 */
export async function walkFolders({
  scope,
  listKnownFolders,
  read,
  onRead,
  onProgress,
  signal,
}: FolderWalk) {
  const folders = foldersToWalk(scope.directoryId);
  const listKnown = () => (scope.recursive ? listKnownFolders() : Promise.resolve([]));
  folders.add(await listKnown(), 'known');
  let looked = 0;
  onProgress?.(looked, folders.count());
  const handleRead = (folder: string, done: FolderRead) => {
    onRead(folder, done);
    folders.add(scope.recursive ? done.subfolders : [], 'listed');
    looked += 1;
    onProgress?.(looked, folders.count());
  };
  // The scope's own folder goes first, because it is on screen, and alone: if it cannot be read,
  // as when the share is offline, nothing inside it can be either.
  const own = await read(scope.directoryId, 'own', () => (signal.aborted ? null : 'visible'));
  handleRead(scope.directoryId, own);
  if (own.error !== null) {
    return;
  }
  // The rest are a re-check in the background. They are handed to the scheduler, which orders
  // reads across walks, a few at a time instead of all at once: a library can hold a hundred
  // thousand folders, which would take a hundred megabytes to queue, and a walk that stops must
  // leave the rest unread.
  const background = () => (signal.aborted ? null : 'background');
  const readInBackground = (folder: string) =>
    read(folder, folders.foundAs(folder), background).then((done) => handleRead(folder, done));
  const takeNext = () => (signal.aborted ? null : folders.takeNext());
  do {
    await runAFewAtATime({ limit: READ_AHEAD, run: readInBackground, takeNext });
    signal.throwIfAborted();
  } while (folders.add(await listKnown(), 'listed') > 0);
}
