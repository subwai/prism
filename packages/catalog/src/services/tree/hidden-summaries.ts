import type { CatalogDatabase } from '#database/catalog-database';
import { countUnread } from '#repositories/entries/details';
import { mediaIn } from '#repositories/entries/folder-contents';
import { coversByNumber, type StoredSummary } from '#repositories/entries/folder-summaries';
import {
  visibleContentsOf,
  visibleSubfoldersWithCovers,
} from '#repositories/entries/hidden-entries';
import { isIndexed } from '#repositories/indexed-folders';
import {
  ancestorsOfHiddenFolders,
  depthOf,
  isPathHidden,
  NO_COVERS,
  packCover,
  packTile,
  parentIdOf,
  placeOf,
  type SerializedTreeListing,
  topLevelHiddenFolders,
  type TreeFolder,
  type TreeFolderCover,
  treeListingFromText,
  treeListingToText,
  writeCoverSet,
} from '@prism/shared';

const MAX_COVERS = 4;

/**
 * Recomputes the visible tile summary (`hasEntries`, `hasSubfolders`, `covers`) for every
 * ancestor of `excludedFolders`, deepest first. Only those ancestors can have their covers or
 * child flags affected by hiding folders below them, so even in a 40,000-folder library this
 * touches only a handful of folders.
 */
export function visibleAncestorSummaries(
  db: CatalogDatabase,
  library: number,
  excludedFolders: readonly string[],
): Map<string, StoredSummary> {
  const top = topLevelHiddenFolders(excludedFolders);
  if (top.length === 0) {
    return new Map();
  }
  const ancestors = ancestorsOfHiddenFolders(top);
  // Direct hidden child names per parent folder.
  const excludedChildrenByParent = new Map<string, string[]>();
  for (const hiddenId of top) {
    const { parentId, name } = placeOf(hiddenId);
    const names = excludedChildrenByParent.get(parentId) ?? [];
    names.push(name);
    excludedChildrenByParent.set(parentId, names);
  }
  // How many direct visible children of each ancestor are themselves ancestors of hidden folders.
  const affectedChildCount = new Map<string, number>();
  for (const id of ancestors) {
    if (id !== '.') {
      const parentId = parentIdOf(id);
      affectedChildCount.set(parentId, (affectedChildCount.get(parentId) ?? 0) + 1);
    }
  }
  const byDepth = [...ancestors].toSorted((left, right) => depthOf(right) - depthOf(left));
  const summaries = new Map<string, StoredSummary>();

  for (const folderId of byDepth) {
    const excludedNames = excludedChildrenByParent.get(folderId) ?? [];
    const contents = visibleContentsOf(db, library, folderId, excludedNames);
    const own = contents.hasEntries ? mediaIn(db, library, folderId, MAX_COVERS) : [];
    let covers = own;
    if (own.length === 0 && contents.hasSubfolders) {
      const limit = (affectedChildCount.get(folderId) ?? 0) + 1;
      const candidates = visibleSubfoldersWithCovers(db, library, folderId, excludedNames, limit);
      for (const candidate of candidates) {
        const effectiveCovers = summaries.get(candidate.id)?.covers ?? candidate.covers;
        if (effectiveCovers.length > 0) {
          covers = effectiveCovers;
          break;
        }
      }
    }
    summaries.set(folderId, { ...contents, covers });
  }
  return summaries;
}

/**
 * Filters hidden folders out of `listing` and replaces the tiles of their visible ancestors so no
 * parent folder leaks a hidden subfolder's cover or shows an expand arrow for hidden-only
 * children.
 */
export function filterTreeListing(
  db: CatalogDatabase,
  library: number,
  listing: SerializedTreeListing,
  excludedFolders: readonly string[],
): SerializedTreeListing {
  if (excludedFolders.length === 0) {
    return listing;
  }
  const hiddenSet = new Set(topLevelHiddenFolders(excludedFolders));
  const ancestorSummaries = visibleAncestorSummaries(db, library, excludedFolders);
  if (ancestorSummaries.size === 0) {
    return listing;
  }

  // Look up cover metadata for every cover entry needed by recomputed ancestor tiles.
  const coverNumbers = new Set<number>();
  for (const summary of ancestorSummaries.values()) {
    for (const entry of summary.covers) {
      coverNumbers.add(entry);
    }
  }
  const byNumber = coversByNumber(db, [...coverNumbers]);

  let { covers } = listing;
  const appendedSets = new Map<string, number>();
  function packUpdatedTile(summary: StoredSummary, read: boolean) {
    let coversAt = NO_COVERS;
    if (summary.covers.length > 0) {
      const key = summary.covers.join(',');
      let existing = appendedSets.get(key);
      if (existing === undefined) {
        existing = covers.length;
        appendedSets.set(key, existing);
        const packed = summary.covers.flatMap((entry): TreeFolderCover[] => {
          const cover = byNumber.get(entry);
          return cover ? [packCover(cover)] : [];
        });
        covers += writeCoverSet(packed);
      }
      coversAt = existing;
    }
    return packTile({
      coversAt,
      hasEntries: summary.hasEntries,
      hasSubfolders: summary.hasSubfolders,
      read,
    });
  }

  const folders: [string, TreeFolder[]][] = [];
  for (const [parentId, siblings] of listing.folders) {
    if (isPathHidden(hiddenSet, parentId)) {
      continue;
    }
    const visibleSiblings: TreeFolder[] = [];
    for (const [id, name, tile] of siblings) {
      if (isPathHidden(hiddenSet, id)) {
        continue;
      }
      const updated = ancestorSummaries.get(id);
      if (updated && tile !== null) {
        // Keep the folder's existing `read` flag from the packed tile (`tile[3]`).
        visibleSiblings.push([id, name, packUpdatedTile(updated, tile[3])]);
      } else {
        visibleSiblings.push([id, name, tile]);
      }
    }
    folders.push([parentId, visibleSiblings]);
  }

  const rootUpdated = ancestorSummaries.get('.');
  const root =
    rootUpdated && listing.root !== null
      ? packUpdatedTile(rootUpdated, isIndexed(db, library, '.'))
      : listing.root;

  return { covers, folders, root };
}

/** Subtracts unread photo counts of `excludedFolders` from the whole-library unread count. */
export function visibleLibraryUnread(
  db: CatalogDatabase,
  library: number,
  totalUnread: number,
  excludedFolders: readonly string[],
): number {
  if (excludedFolders.length === 0) {
    return totalUnread;
  }
  let hiddenUnread = 0;
  for (const directoryId of excludedFolders) {
    hiddenUnread += countUnread(db, library, { directoryId, recursive: true });
  }
  return Math.max(0, totalUnread - hiddenUnread);
}

/**
 * Filters hidden folders out of a serialized tree listing string. Returns `text` unchanged when
 * nothing is excluded so the fast path pays zero parsing cost.
 */
export function filterTreeText(
  db: CatalogDatabase,
  library: number,
  text: string,
  excludedFolders: readonly string[],
): string {
  if (excludedFolders.length === 0) {
    return text;
  }
  return treeListingToText(
    filterTreeListing(db, library, treeListingFromText(text), excludedFolders),
  );
}
