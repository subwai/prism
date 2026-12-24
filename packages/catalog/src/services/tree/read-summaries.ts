import type { CatalogDatabase } from '#database/catalog-database';
import {
  coversByNumber,
  type StoredSummary,
  tilesAt,
} from '#repositories/entries/folder-summaries';
import { visibleAncestorSummaries } from '#services/tree/hidden-summaries';
import { ancestorsOfHiddenFolders, type FolderSummary, type PhotoEntry } from '@prism/shared';

/**
 * Returns `found` with each folder's tile, read from the folder's row. The tile stores
 * its covers as entry numbers, so this looks them up in the same call. That way the covers name
 * their files as they are now. When `excludedFolders` is non-empty, tiles of affected ancestors
 * are recomputed so hidden subfolders' covers never show through.
 */
export function withSummaries(
  db: CatalogDatabase,
  library: number,
  found: PhotoEntry[],
  excludedFolders: readonly string[] = [],
): PhotoEntry[] {
  const folderIds = found.filter((entry) => entry.kind === 'directory').map((entry) => entry.id);
  if (folderIds.length === 0) {
    return found;
  }
  const tiles = new Map(
    tilesAt(db, library, folderIds).flatMap(({ id, read, summary }) =>
      summary ? [[id, { read, summary }] as const] : [],
    ),
  );
  if (excludedFolders.length > 0) {
    const affected = ancestorsOfHiddenFolders(excludedFolders);
    if (folderIds.some((id) => affected.has(id))) {
      const visible = visibleAncestorSummaries(db, library, excludedFolders);
      for (const [id, summary] of visible) {
        const existing = tiles.get(id);
        if (existing) {
          tiles.set(id, { read: existing.read, summary });
        }
      }
    }
  }
  const numbers = [...new Set([...tiles.values()].flatMap(({ summary }) => summary.covers))];
  const covers = coversByNumber(db, numbers);
  return found.map((entry) => {
    const tile = tiles.get(entry.id);
    if (!tile) {
      return entry;
    }
    const summary: FolderSummary = {
      covers: tile.summary.covers.flatMap((number) => covers.get(number) ?? []),
      hasEntries: tile.summary.hasEntries,
      hasSubfolders: tile.summary.hasSubfolders,
      read: tile.read,
    };
    return { ...entry, summary };
  });
}

/** The tile of `folderId`, as the writer stores it (adjusted for hidden folders); `null` if none. */
export function tileOf(
  db: CatalogDatabase,
  library: number,
  folderId: string,
  excludedFolders: readonly string[] = [],
): StoredSummary | null {
  const stored = tilesAt(db, library, [folderId])[0]?.summary ?? null;
  if (!stored || excludedFolders.length === 0) {
    return stored;
  }
  const affected = ancestorsOfHiddenFolders(excludedFolders);
  if (!affected.has(folderId)) {
    return stored;
  }
  return visibleAncestorSummaries(db, library, excludedFolders).get(folderId) ?? stored;
}
