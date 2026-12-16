import { type CatalogDatabase, totalChanges } from '#database/catalog-database';
import type { UnreadableFile } from '#repositories/entries/details';
import { removeEntry } from '#repositories/entries/entries';
import { type SavedEntry, saveEntry } from '#repositories/entries/save-entry';
import {
  type FolderTimes,
  keepFolderTimes,
  markIndexed,
  markRead,
  unmarkIndexedInside,
} from '#repositories/indexed-folders';
import { markFullRead, markFullReadStarted } from '#repositories/libraries';
import { KIND_CODES, KINDS_WITH_DETAILS } from '#repositories/queries/codes';
import { forgetNextBatch, startForgettingDetails } from '#services/details/forget-details';
import type { PhotoFile, ReadDetails } from '#services/details/reusable-details';
import { adoptHandedOverFiles } from '#services/hand-over/adopt-files';
import {
  commitWrite,
  noEffects,
  type WorkDone,
  type WriteEffects,
} from '#services/writes/commit-write';
import {
  storeReadDetails,
  storeReusableDetails,
  storeUnreadable,
} from '#services/writes/write-details';
import type { WriteResult } from '#services/writes/write-result';
import { parentIdOf, type PhotoEntry } from '@prism/shared';

/** What changes the catalog, applied in order and together. */
export type CatalogWrite =
  /** Entries as a read listed them, or as a change on disk left them. */
  | { kind: 'list'; entries: PhotoEntry[] }
  /** Entries that went, folders with everything inside them. */
  | { kind: 'remove'; ids: string[] }
  /** A folder read to the end, whose rows are now all it holds. */
  | { kind: 'markIndexed'; folderId: string }
  /**
   * A folder's times as a read to the end with nothing failing began, at `readMs`, or `null` if
   * one failed.
   */
  | { kind: 'folder-times'; folderId: string; times: FolderTimes | null; readMs: number }
  /** A walk that reads every folder of the library in full began, at `at`. */
  | { kind: 'startFullRead'; at: number }
  /** A walk that read every folder of the library in full got to the end, at `at`. */
  | { kind: 'finishFullRead'; at: number }
  /** Details read from photos' files. */
  | { kind: 'storeDetails'; details: ReadDetails[] }
  /** Photos whose details could not be read from their files, as they were then. */
  | { kind: 'markUnreadable'; files: UnreadableFile[] }
  /** Photos whose details the catalog may have stored before, as their files are now. */
  | { kind: 'reuseDetails'; photos: PhotoFile[] }
  /** Photos, as their files are now, whose details another connection may have handed over. */
  | { kind: 'adoptHandedOver'; photos: PhotoFile[] }
  /**
   * Start forgetting the details of every photo, so each is read again, and drop those of removed
   * rows. The catalog file is shared, so this reaches every library's photos, not only this one's.
   */
  | { kind: 'startForgettingDetails' }
  /** Forget the details of the next batch of photos, if a forget is under way. */
  | { kind: 'forgetDetailsBatch' };

/** The writes that change only photos' details, which most views' orders never read. */
const DETAILS_KINDS = new Set<CatalogWrite['kind']>([
  'adoptHandedOver',
  'forgetDetailsBatch',
  'markUnreadable',
  'reuseDetails',
  'storeDetails',
]);

/** How many entries a write holds, to tell when enough are waiting. */
export function sizeOf(write: CatalogWrite): number {
  switch (write.kind) {
    case 'list': {
      return write.entries.length;
    }
    case 'remove': {
      return write.ids.length;
    }
    case 'storeDetails': {
      return write.details.length;
    }
    case 'markUnreadable': {
      return write.files.length;
    }
    case 'reuseDetails':
    case 'adoptHandedOver': {
      return write.photos.length;
    }
    case 'markIndexed':
    case 'folder-times':
    case 'startFullRead':
    case 'finishFullRead':
    case 'startForgettingDetails':
    case 'forgetDetailsBatch': {
      return 1;
    }
    // No default
  }
}

/**
 * Adds or updates an entry. A changed file loses its details, as they described what it held
 * before. Returns the entry's number if it is a photo or video left without details.
 */
function listEntry(
  db: CatalogDatabase,
  library: number,
  entry: PhotoEntry,
  effects: WriteEffects,
  changeNumber: number,
) {
  const row = saveEntry(db, library, entry, changeNumber);
  if (row.outcome !== 'unchanged') {
    noteListed(entry, row, effects);
  }
  return KINDS_WITH_DETAILS.includes(row.kind) && row.exifRead === 0 ? row.entry : undefined;
}

/** Notes what an entry a save added or changed changes in the tree. */
function noteListed(entry: PhotoEntry, row: SavedEntry, effects: WriteEffects) {
  effects.folders.add(entry.parentId);
  if (row.kind !== KIND_CODES.directory) {
    // Reads list only what is new or changed, so a cover listed has a new thumbnail.
    effects.rewritten.add(row.entry);
    return;
  }
  // A new folder starts with a tile of its own, and a changed one has its tile worked out again.
  effects.folders.add(entry.id);
  // Only a new folder changes its parent's subfolders. Listing them again for a change of times
  // took 17 ms for a folder of 1,441 subfolders, and a walk changes most folders' times.
  if (row.outcome === 'added') {
    effects.subfolders.add(entry.parentId);
  }
}

function recordUnsynced(
  db: CatalogDatabase,
  effects: WriteEffects,
  write: () => void,
  alsoUnshown = false,
) {
  const before = totalChanges(db);
  write();
  const delta = totalChanges(db) - before;
  effects.unsynced += delta;
  if (alsoUnshown) {
    effects.unshown += delta;
  }
}

/**
 * Applies `write`, noting in `done.effects` the folders whose tiles it may change: those an entry
 * came to or left, a folder listed, and one marked read. Details change no tile, as covers are
 * chosen by kind and name.
 */
function applyWrite(
  db: CatalogDatabase,
  library: number,
  write: CatalogWrite,
  done: WorkDone,
  changeNumber: number,
) {
  const { effects } = done;
  switch (write.kind) {
    case 'list': {
      for (const entry of write.entries) {
        const unread = listEntry(db, library, entry, effects, changeNumber);
        if (unread !== undefined) {
          done.newlyUnread.push(unread);
        }
      }
      return;
    }
    case 'remove': {
      for (const id of write.ids) {
        const folder = removeEntry(db, library, id);
        unmarkIndexedInside(db, library, id);
        // IDs are paths inside the library's folder, so a removed entry's folder is its path's.
        effects.folders.add(parentIdOf(id));
        if (folder) {
          effects.subfolders.add(parentIdOf(id));
        }
      }
      return;
    }
    case 'markIndexed': {
      if (markIndexed(db, library, write.folderId, changeNumber)) {
        effects.read.add(write.folderId);
      }
      effects.folders.add(write.folderId);
      return;
    }
    case 'folder-times': {
      recordUnsynced(db, effects, () => keepFolderTimes(db, library, write.folderId, write.times));
      if (write.times !== null) {
        // Every read of a folder changes when it was read; count as unshown and unsynced.
        recordUnsynced(
          db,
          effects,
          () => markRead(db, library, write.folderId, write.readMs),
          true,
        );
      }
      return;
    }
    case 'startFullRead': {
      recordUnsynced(db, effects, () => markFullReadStarted(db, library, write.at));
      return;
    }
    case 'finishFullRead': {
      recordUnsynced(db, effects, () => markFullRead(db, library, write.at));
      return;
    }
    case 'storeDetails': {
      storeReadDetails(db, library, write.details, done, changeNumber);
      return;
    }
    case 'markUnreadable': {
      storeUnreadable(db, library, write.files, done, changeNumber);
      return;
    }
    case 'reuseDetails': {
      storeReusableDetails(db, library, write.photos, done, changeNumber);
      return;
    }
    case 'adoptHandedOver': {
      const { adopted, changedSinceRead, leftThumbnails } = adoptHandedOverFiles(db, {
        changeNumber,
        library,
        photos: write.photos,
      });
      done.adopted.push(...adopted);
      done.changedSinceRead.push(...changedSinceRead);
      done.leftThumbnails.push(...leftThumbnails);
      return;
    }
    case 'startForgettingDetails': {
      recordUnsynced(db, effects, () => startForgettingDetails(db));
      return;
    }
    case 'forgetDetailsBatch': {
      effects.unsynced += forgetNextBatch(db, changeNumber);
    }
    // No default
  }
}

/**
 * Applies `writes` to `library` in one transaction, with the tiles of the folders they change,
 * and says which photos it left without details: those listed afresh, and those whose details it
 * left out as their files changed. It also says whether it changed any row, which a read that
 * finds everything as the catalog has it does not.
 */
export function writeCatalog(
  db: CatalogDatabase,
  library: number,
  writes: CatalogWrite[],
): WriteResult {
  return commitWrite(db, library, (changeNumber) => {
    const done: WorkDone = {
      adopted: [],
      changedSinceRead: [],
      effects: noEffects(),
      leftThumbnails: [],
      newlyUnread: [],
      // A photo found unreadable changes only how far its details got, which views only count.
      onlyDetails: writes.every((write) => DETAILS_KINDS.has(write.kind)),
      toRead: [],
    };
    for (const write of writes) {
      applyWrite(db, library, write, done, changeNumber);
    }
    return done;
  });
}
