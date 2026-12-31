import type { CatalogDatabase } from '#database/catalog-database';
import { catalogEntriesIn, type CatalogEntry } from '#repositories/entries/entries';
import { type SidecarMetadata, sidecarsInFolder } from '#repositories/entry-adjustments';
import { lastReadsOfFoldersInside } from '#repositories/folders';
import { isIndexed, lastFolderRead, type LastFolderRead } from '#repositories/indexed-folders';

/**
 * What the catalog keeps of the last reads of `directoryId` and every folder it has inside it,
 * which a walk of them compares each folder against, so it asks nothing more per folder.
 */
export function lastReadsToWalk(
  db: CatalogDatabase,
  library: number,
  directoryId: string,
): LastFolderRead[] {
  return [
    lastFolderRead(db, library, directoryId),
    ...lastReadsOfFoldersInside(db, library, directoryId),
  ];
}

/** What the catalog has of a folder before a read of it. */
export interface FolderBeforeRead {
  /** What the catalog holds directly inside the folder. */
  entries: CatalogEntry[];
  /** Companion `.xmp` sidecars recorded for entries directly inside the folder. */
  sidecars: SidecarMetadata[];
  /** Whether the catalog had read the folder to the end before. */
  isIndexed: boolean;
}

/** What the catalog has of `directoryId` before a read of it; see `FolderBeforeRead`. */
export function folderBeforeRead(
  db: CatalogDatabase,
  library: number,
  directoryId: string,
): FolderBeforeRead {
  return {
    entries: catalogEntriesIn(db, library, directoryId),
    isIndexed: isIndexed(db, library, directoryId),
    sidecars: sidecarsInFolder(db, library, directoryId),
  };
}
