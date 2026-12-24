import type { CatalogPoint } from '#photos/host-worker/catalog-point';
import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { copyPathOf } from '#photos/host-worker/pinned-originals/copies-folder';
import {
  DONE,
  type DownloadContext,
  downloadFiles,
  type DownloadsEnd,
  worseEnd,
} from '#photos/host-worker/pinned-originals/download-files';
import {
  type ReadFolder,
  type VisitedFolder,
  walkDown,
  walkEach,
} from '#photos/host-worker/pinned-originals/folder-walk';
import {
  deleteCopiesOutside,
  deleteLocalItems,
  listLocalItems,
  moveLocalFolder,
} from '#photos/host-worker/pinned-originals/local-copies';
import {
  changeOfCounts,
  countsOfCopies,
  isFullyHeld,
  isSameCounts,
  NO_COUNTS,
  sumOfCounts,
} from '#photos/host-worker/pinned-originals/pinned-counts';
import type {
  FoldersCounted,
  PinnedProgress,
} from '#photos/host-worker/pinned-originals/pinned-progress';
import { depthOf, joinEntryId, type PinnedCounts, pinnedFolderHolding } from '@prism/shared';

// The steps of one pass through the pinned folders: counting what they hold while deleting the
// copies they no longer hold, then downloading what is missing or changed.

/** What a pass needs besides downloads: the pinned folders, and how to read one. */
export interface PassContext extends DownloadContext {
  pinned: readonly string[];
  read: ReadFolder;
}

/** What a folder was last counted as, if it has downloads still to do; see `PinnedProgress`. */
type CountedAs = (folderId: string) => PinnedCounts | undefined;

/**
 * Counts what every pinned folder holds and what this Mac holds of it, deleting the copies the
 * pins no longer hold.
 */
async function countAllPinned(pass: PassContext): Promise<FoldersCounted> {
  await deleteCopiesOutside(pass.copiesFolder, pass.pinned);
  let counts = NO_COUNTS;
  const unfinished = new Map<string, PinnedCounts | null>();
  await walkDown({
    read: pass.read,
    roots: pass.pinned,
    signal: pass.signal,
    visit: async ({ folder, folderId, plan }) => {
      await deleteLocalItems(folder, plan.toDelete);
      counts = sumOfCounts(counts, plan.counts);
      if (!isFullyHeld(plan.counts)) {
        unfinished.set(folderId, plan.counts);
      }
      return plan.subfolders;
    },
  });
  return { change: counts, unfinished };
}

/**
 * How the counts change with what changed in `folderIds`, deleting the copies they no longer
 * hold. A folder counted before as `countedAs` says, or else as exactly the copies it holds, so
 * the change is what it holds now less that. A folder the catalog no longer lists is gone with
 * its copies, so they are counted before they are deleted. The deepest folders go first, so a
 * folder's own count comes before its parent deletes it.
 */
async function countFolders(
  pass: PassContext,
  folderIds: readonly string[],
  countedAs: CountedAs,
): Promise<FoldersCounted> {
  let change = NO_COUNTS;
  const unfinished = new Map<string, PinnedCounts | null>();
  const countedNow: CountedAs = (folderId) =>
    unfinished.has(folderId) ? (unfinished.get(folderId) ?? undefined) : countedAs(folderId);
  await walkEach({
    folders: deepestFirst(folderIds),
    read: pass.read,
    signal: pass.signal,
    visit: async (visited) => {
      const { folder, folderId, local, plan } = visited;
      const gone = await countFoldersGone(pass.copiesFolder, visited, countedNow);
      const before = sumOfCounts(countedNow(folderId) ?? countsOfCopies(local), gone.counts);
      change = sumOfCounts(change, changeOfCounts(plan.counts, before));
      unfinished.set(folderId, isFullyHeld(plan.counts) ? null : plan.counts);
      for (const goneId of gone.folderIds) {
        unfinished.set(goneId, null);
      }
      await deleteLocalItems(folder, plan.toDelete);
    },
  });
  return { change, unfinished };
}

/**
 * Moves the copies of folders the host renamed to their new place, when both are pinned, so they
 * needn't be downloaded again, and notes the new places in `progress` for a look.
 */
export async function moveRenamedCopies(pass: PassContext, progress: PinnedProgress) {
  const isPinned = (folder: string) => pinnedFolderHolding(pass.pinned, folder) !== null;
  for (const rename of progress.takeRenames().filter(({ to }) => isPinned(to))) {
    const isMoved =
      isPinned(rename.from) &&
      (await moveLocalFolder(
        copyPathOf(pass.copiesFolder, rename.from),
        copyPathOf(pass.copiesFolder, rename.to),
      ));
    progress.movedFolder(rename, isMoved);
  }
}

/**
 * Counts every pinned folder when `checked` is `null`, or else adds what changed in the folders
 * whose photos changed after it and in those `progress` says need a look, made at `catalog`.
 */
export async function countPinned(options: {
  catalog: CatalogPoint;
  catalogStore: HostCatalogStore;
  checked: number | null;
  pass: PassContext;
  progress: PinnedProgress;
}): Promise<void> {
  const { catalog, checked, pass, progress } = options;
  const revisit = progress.foldersToRevisit();
  if (checked === null) {
    progress.countedEverything(await countAllPinned(pass), catalog, revisit);
    return;
  }
  const changed = await options.catalogStore.withCatalog((reader) =>
    reader.call('foldersWithMediaChangedSince', checked),
  );
  const folders = [...changed, ...revisit].filter(
    (folder) => pinnedFolderHolding(pass.pinned, folder) !== null,
  );
  const countedAs: CountedAs = (folderId) => progress.unfinishedCounts(folderId);
  progress.countedSome(await countFolders(pass, folders, countedAs), catalog, revisit);
}

/**
 * Downloads what the folders with downloads still to do lack, and says how that ended. It stops
 * reading folders once downloads stop, as for a whole-library pin that is some 40,000 folders.
 */
export async function downloadUnfinished(
  pass: PassContext,
  progress: PinnedProgress,
): Promise<DownloadsEnd> {
  let end = DONE;
  for (const folderId of progress.unfinishedFolders()) {
    pass.signal.throwIfAborted();
    const { folder, plan } = await pass.read(folderId);
    const counted = progress.unfinishedCounts(folderId);
    if (counted && isSameCounts(counted, plan.counts)) {
      end = worseEnd(end, await downloadFiles(pass, folder, plan.toDownload));
    } else {
      // It changed since it was counted, so its counts would go wrong.
      progress.revisitLater(folderId);
    }
    if (end.kind === 'stopped') {
      break;
    }
  }
  return end;
}

function deepestFirst(folderIds: readonly string[]): string[] {
  return [...new Set(folderIds)].toSorted((first, second) => depthOf(second) - depthOf(first));
}

/**
 * The copies in the folders of copies inside `visited` that the catalog no longer lists, and
 * those folders, read from this Mac's disk alone.
 */
async function countFoldersGone(
  copiesFolder: string,
  { folderId, local, plan }: VisitedFolder,
  countedAs: CountedAs,
): Promise<{ counts: PinnedCounts; folderIds: string[] }> {
  const toDelete = new Set(plan.toDelete);
  const waiting = local
    .filter((item) => item.kind === 'folder' && toDelete.has(item.name))
    .map((item) => joinEntryId(folderId, item.name));
  let counts = NO_COUNTS;
  const folderIds: string[] = [];
  for (let goneId = waiting.pop(); goneId !== undefined; goneId = waiting.pop()) {
    const items = await listLocalItems(copyPathOf(copiesFolder, goneId));
    counts = sumOfCounts(counts, countedAs(goneId) ?? countsOfCopies(items));
    folderIds.push(goneId);
    for (const item of items) {
      if (item.kind === 'folder') {
        waiting.push(joinEntryId(goneId, item.name));
      }
    }
  }
  return { counts, folderIds };
}
