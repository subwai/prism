import type { CatalogSyncUpdate } from '#photos/host-worker/catalog-sync';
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
} from '#photos/host-worker/pinned-originals/local-copies';
import {
  changeOfCounts,
  countsOfCopies,
  NO_COUNTS,
  sumOfCounts,
} from '#photos/host-worker/pinned-originals/pinned-counts';
import type { PinnedCounts } from '@prism/shared';

// The steps of one pass through the pinned folders: counting what they hold while deleting the
// copies they no longer hold, then downloading what is missing or changed.

/** Which folders a pass goes through: every pinned one, or only those whose photos changed. */
export type PassScope = { kind: 'everything' } | { kind: 'changed'; folders: string[] };

/**
 * Whether a catch-up of the catalog takes a pass through every pinned folder: removed files and
 * added or renamed folders do, as the catalog no longer says where their copies were. For other
 * changes, the folders whose photos changed are enough.
 */
export function needsFullPassAfter(update: CatalogSyncUpdate): boolean {
  return (
    update.kind === 'snapshot' ||
    update.folders.length > 0 ||
    update.hasRemovedEntries ||
    update.hasRemovedFolders
  );
}

/** What a pass needs besides downloads: the pinned folders, and how to read one. */
export interface PassContext extends DownloadContext {
  pinned: readonly string[];
  read: ReadFolder;
}

/**
 * Counts what every pinned folder holds and what this Mac holds of it, deleting the copies the
 * pins no longer hold.
 */
export async function countAllPinned(pass: PassContext): Promise<PinnedCounts> {
  await deleteCopiesOutside(pass.copiesFolder, pass.pinned);
  let counts = NO_COUNTS;
  await walkDown({
    read: pass.read,
    roots: pass.pinned,
    signal: pass.signal,
    visit: async ({ folder, plan }) => {
      await deleteLocalItems(folder, plan.toDelete);
      counts = sumOfCounts(counts, plan.counts);
      return plan.subfolders;
    },
  });
  return counts;
}

/**
 * How the counts change with what changed in `folders`, deleting the copies they no longer hold.
 * After a complete pass every copy was up to date, so what a folder held then is what its copies
 * add up to, and the change is what it holds now less that.
 */
export async function countChangedFolders(
  pass: PassContext,
  folders: readonly string[],
): Promise<PinnedCounts> {
  let change = NO_COUNTS;
  await walkEach({
    folders,
    read: pass.read,
    signal: pass.signal,
    visit: async ({ folder, local, plan }) => {
      await deleteLocalItems(folder, plan.toDelete);
      change = sumOfCounts(change, changeOfCounts(plan.counts, countsOfCopies(local)));
    },
  });
  return change;
}

/** Downloads what the folders in `scope` lack, and says how that ended. */
export async function downloadMissing(pass: PassContext, scope: PassScope): Promise<DownloadsEnd> {
  let end = DONE;
  const download = async ({ folder, plan }: VisitedFolder): Promise<void> => {
    if (plan.toDownload.length > 0 && end.kind !== 'stopped') {
      end = worseEnd(end, await downloadFiles(pass, folder, plan.toDownload));
    }
  };
  const { read, signal } = pass;
  switch (scope.kind) {
    case 'everything': {
      await walkDown({
        read,
        roots: pass.pinned,
        signal,
        visit: async (visited) => {
          await download(visited);
          return end.kind === 'stopped' ? [] : visited.plan.subfolders;
        },
      });
      break;
    }
    case 'changed': {
      await walkEach({ folders: scope.folders, read, signal, visit: download });
      break;
    }
    default: {
      scope satisfies never;
    }
  }
  return end;
}
