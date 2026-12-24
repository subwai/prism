import type { CatalogDatabase } from '#database/catalog-database';
import { catalogEntriesByNumber, type CatalogEntry } from '#repositories/entries/entries';
import { tilesAt } from '#repositories/entries/folder-summaries';
import { visibleAncestorSummaries } from '#services/tree/hidden-summaries';
import { ancestorsOfHiddenFolders } from '@prism/shared';

/**
 * An entry of a view as the catalog last listed its file, and, for a folder, the first of the
 * covers its tile keeps, which its tile shows; a folder whose tile is not worked out has none.
 */
export interface ViewFile extends CatalogEntry {
  cover?: CatalogEntry;
}

/** The entries numbered `numbers`, in that order, with folders' covers, leaving out any gone. */
export function viewFiles(
  db: CatalogDatabase,
  library: number,
  numbers: number[],
  excludedFolders: readonly string[] = [],
): ViewFile[] {
  const found = catalogEntriesByNumber(db, numbers);
  // Read afresh, so each can take its cover in place.
  const files: ViewFile[] = numbers.flatMap((entry) => found.get(entry) ?? []);
  const folderIds = files.filter((file) => file.kind === 'directory').map((file) => file.id);
  const firsts = new Map(
    tilesAt(db, library, folderIds).flatMap(({ id, summary }) => {
      const [first] = summary?.covers ?? [];
      return first === undefined ? [] : [[id, first] as const];
    }),
  );
  if (excludedFolders.length > 0 && folderIds.length > 0) {
    const affected = ancestorsOfHiddenFolders(excludedFolders);
    if (folderIds.some((id) => affected.has(id))) {
      const visible = visibleAncestorSummaries(db, library, excludedFolders);
      for (const id of folderIds) {
        const updated = visible.get(id);
        if (!updated) {
          continue;
        }
        const [first] = updated.covers;
        if (first === undefined) {
          firsts.delete(id);
        } else {
          firsts.set(id, first);
        }
      }
    }
  }
  const covers = catalogEntriesByNumber(db, [...firsts.values()]);
  for (const file of files) {
    const cover = covers.get(firsts.get(file.id) ?? -1);
    if (cover) {
      file.cover = cover;
    }
  }
  return files;
}
