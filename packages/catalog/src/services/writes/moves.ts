import type { CatalogDatabase } from '#database/catalog-database';
import { entryNumberOf, moveEntry } from '#repositories/entries/entries';
import { summaryAt } from '#repositories/entries/folder-summaries';
import { folderNumber, foldersInside, holdsFolder, moveFolders } from '#repositories/folders';
import { moveIndexed, unmarkIndexedInside } from '#repositories/indexed-folders';
import { KIND_CODES } from '#repositories/queries/codes';
import { commitWrite, noEffects, type WriteEffects } from '#services/writes/commit-write';
import type { WriteResult } from '#services/writes/write-result';
import { isInsideFolder, parentIdOf, placeOf } from '@prism/shared';

/**
 * Moves the entry at `from` to `to`, and everything inside it, without reading anything again:
 * its row and those of the folders inside it take their new paths, and every entry keeps its
 * number, and with it its details, tags and place in covers. It changes nothing if the catalog
 * has no entry at `from`, or has something at `to` already, or `to` is inside `from`.
 */
function move(
  db: CatalogDatabase,
  library: number,
  {
    changeNumber,
    effects,
    from,
    to,
  }: { from: string; to: string; effects: WriteEffects; changeNumber: number },
): void {
  if (
    isInsideFolder(to, from) ||
    entryNumberOf(db, library, from) === undefined ||
    entryNumberOf(db, library, to) !== undefined ||
    holdsFolder(db, library, to)
  ) {
    return;
  }
  const { parentId, name } = placeOf(to);
  const moved = moveEntry(db, library, {
    changeNumber,
    from,
    name,
    parent: folderNumber(db, library, parentId, changeNumber),
  });
  if (!moved) {
    return;
  }
  effects.folders.add(parentIdOf(from));
  effects.folders.add(parentId);
  // Covers show their entries' IDs, so the tiles showing this one, or the covers of a folder,
  // show otherwise, as far up as they pass.
  effects.rewritten.add(moved.entry);
  if (moved.kind === KIND_CODES.directory) {
    moveFolders(db, library, from, to, changeNumber);
    unmarkIndexedInside(db, library, to);
    moveIndexed(db, library, from, to, changeNumber);
    for (const entry of summaryAt(db, library, to)?.summary?.covers ?? []) {
      effects.rewritten.add(entry);
    }
    // The tree reads again the subfolders of every folder whose ID changed.
    for (const id of [parentIdOf(from), parentId, to, ...foldersInside(db, library, to)]) {
      effects.subfolders.add(id);
    }
  }
}

/**
 * Moves the entry at `from` to `to` in one transaction, as the app moved it on disk; see `move`.
 * Returns what it wrote, or `null` if the catalog cannot, which then learns of it otherwise.
 */
export function moveInCatalog(
  db: CatalogDatabase,
  library: number,
  from: string,
  to: string,
): WriteResult | null {
  const result = commitWrite(db, library, (changeNumber) => {
    const effects = noEffects();
    move(db, library, { changeNumber, effects, from, to });
    return {
      adopted: [],
      changedSinceRead: [],
      effects,
      leftThumbnails: [],
      newlyUnread: [],
      onlyDetails: false,
      toRead: [],
    };
  });
  // A move the catalog can't make stops before it changes a row, and one it makes always does.
  return result.changed ? result : null;
}
