import type { CatalogDatabase } from '#database/catalog-database';
import {
  deleteSyncedEntry,
  folderOfEntry,
  hasEntryNumber,
} from '#repositories/entries/sync-entries';
import {
  deleteAdjustmentsOfEntry,
  deleteSyncedEntryAdjustment,
} from '#repositories/entry-adjustments';
import { deleteSyncedEntryTag, deleteTagsOfEntry } from '#repositories/entry-tags';
import { deleteSyncedFolderRating } from '#repositories/folder-ratings';
import { deleteSyncedFolder, pathOfFolder } from '#repositories/folders';
import { deleteSyncedIndexedFolder } from '#repositories/indexed-folders';
import type { SyncRemovedRow } from '#repositories/removed-rows';
import type { CatchUpProgress } from '#services/catch-up/types';
import { parentIdOf } from '@prism/shared';

/**
 * Deletes the row the host removed, and notes in `progress` what that changed, including the
 * folder an entry or a subfolder left.
 */
export function applyRemovedRow(
  db: CatalogDatabase,
  library: number,
  row: SyncRemovedRow,
  progress: CatchUpProgress,
): void {
  switch (row.entityKind) {
    case 'entry': {
      const entry = Number(row.entityKey);
      if (!Number.isNaN(entry)) {
        const before = folderOfEntry(db, entry);
        if (deleteSyncedEntry(db, entry, row.changeNumber) && before) {
          progress.vacatedFolders.add(before.path);
        }
        // `entries_deleted` trigger is suppressed, so clean up orphaned tags and adjustments explicitly.
        if (!hasEntryNumber(db, entry)) {
          deleteTagsOfEntry(db, entry);
          deleteAdjustmentsOfEntry(db, entry);
        }
      }
      progress.structuralRows += 1;
      progress.onlyDetails = false;
      progress.treeChanged = true;
      break;
    }
    case 'folder': {
      const folder = Number(row.entityKey);
      if (!Number.isNaN(folder)) {
        const before = pathOfFolder(db, folder);
        if (deleteSyncedFolder(db, folder, row.changeNumber) && before !== null) {
          progress.vacatedFolders.add(parentIdOf(before));
        }
      }
      progress.structuralRows += 1;
      progress.onlyDetails = false;
      progress.treeChanged = true;
      break;
    }
    case 'entry_tag': {
      const [entry, tag] = JSON.parse(row.entityKey) as [number, string];
      deleteSyncedEntryTag(db, library, entry, tag, row.changeNumber);
      break;
    }
    case 'entry_adjustment': {
      const entry = Number(row.entityKey);
      if (!Number.isNaN(entry)) {
        deleteSyncedEntryAdjustment(db, library, entry, row.changeNumber);
      }
      break;
    }
    case 'folder_rating': {
      deleteSyncedFolderRating(db, library, row.entityKey, row.changeNumber);
      progress.onlyDetails = false;
      break;
    }
    case 'indexed_folder': {
      deleteSyncedIndexedFolder(db, library, row.entityKey, row.changeNumber);
      progress.onlyDetails = false;
      progress.treeChanged = true;
      break;
    }
    default: {
      row.entityKind satisfies never;
    }
  }
}
