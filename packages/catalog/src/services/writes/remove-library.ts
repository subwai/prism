import type { CatalogDatabase } from '#database/catalog-database';
import { deleteEntriesOfLibrary } from '#repositories/entries/entries';
import { deleteAdjustmentsOfLibrary } from '#repositories/entry-adjustments';
import { deleteTagsOfLibrary } from '#repositories/entry-tags';
import { deleteFolderRatingsOfLibrary } from '#repositories/folder-ratings';
import { deleteFoldersOfLibrary } from '#repositories/folders';
import { deleteIndexedFoldersOfLibrary } from '#repositories/indexed-folders';
import { deleteLibrary } from '#repositories/libraries';
import { deleteRemovedRowsOfLibrary } from '#repositories/removed-rows';
import { deleteStoredTreeListing } from '#repositories/tree-listings';
import { forgetHandOver } from '#services/hand-over/keep-pages';

/**
 * Removes `library` and everything the catalog holds of it. Its own row goes first, so its
 * photos' rows leave no details or tombstones behind, as photos removed from a library do.
 */
export function removeLibrary(db: CatalogDatabase, library: number): void {
  deleteLibrary(db, library);
  deleteTagsOfLibrary(db, library);
  deleteAdjustmentsOfLibrary(db, library);
  deleteEntriesOfLibrary(db, library);
  deleteFoldersOfLibrary(db, library);
  deleteIndexedFoldersOfLibrary(db, library);
  deleteFolderRatingsOfLibrary(db, library);
  deleteRemovedRowsOfLibrary(db, library);
  deleteStoredTreeListing(db, library);
  forgetHandOver(db, library);
}
