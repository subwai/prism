import { type TreeEntry, treeInside } from '#repositories/entries/entries';
import { planEntriesWithPendingEdits } from '#services/outbox/pending-edits';
import { storedEntryRatings } from '#services/ratings/stored-ratings';
import { listTrashFiles } from '#services/trash/list-trash-files';
import type { PlanEntry } from '#services/trash/plan-entry';
import { planTrash } from '#services/trash/plan-trash';
import type { ViewSources } from '#services/views/catalog-views';
import {
  isPathHidden,
  isRating,
  type SiteCountValues,
  topLevelHiddenFolders,
  type TrashChoices,
  type TrashEntry,
  type TrashFileList,
  type TrashPlan,
} from '@prism/shared';

/** What a site counted of `row`, if its file says. */
function siteCountsOf({ likeCount, viewCount, approvalPercent }: TreeEntry) {
  const counts: SiteCountValues = {};
  if (likeCount !== null) {
    counts.likeCount = likeCount;
  }
  if (viewCount !== null) {
    counts.viewCount = viewCount;
  }
  if (approvalPercent !== null) {
    counts.approvalPercent = approvalPercent;
  }
  return Object.keys(counts).length > 0 ? counts : undefined;
}

/** The details of `row` the sheet filters by, if it has any. */
function detailsOf(row: TreeEntry): TrashEntry['exif'] {
  const { camera, lens, tags } = row;
  const siteCounts = siteCountsOf(row);
  if (camera === null && lens === null && tags.length === 0 && !siteCounts) {
    return undefined;
  }
  const exif: NonNullable<TrashEntry['exif']> = siteCounts ? { siteCounts } : {};
  if (camera !== null) {
    exif.camera = camera;
  }
  if (lens !== null) {
    exif.lens = lens;
  }
  if (tags.length > 0) {
    exif.tags = tags;
  }
  return exif;
}

/**
 * Everything inside `folderId`, as a plan judges it: whether each is among `matches`, the
 * entries a view of everything inside it lets through, so they match as they do anywhere else,
 * its rating from either place ratings are kept, and pending notes' changes, leaving out what
 * they already move to the Trash.
 */
function entriesOf(
  { db, library, overlay, stored }: ViewSources,
  folderId: string,
  matches: Int32Array,
  excludedFolders: readonly string[] = [],
): PlanEntry[] {
  const topHidden = topLevelHiddenFolders(excludedFolders);
  const hiddenSet = new Set(topHidden);
  if (isPathHidden(hiddenSet, folderId)) {
    return [];
  }
  const matching = new Set(matches);
  const kept = new Map(
    storedEntryRatings(db, library, stored).map(({ entry, rating }) => [entry, rating]),
  );
  const entries = treeInside(db, library, folderId).flatMap((row): PlanEntry[] => {
    // Keep top-level locked hidden folders as silent sentinels so their parent is never treated
    // as empty, and drop everything nested inside them.
    if (hiddenSet.has(row.id)) {
      return [
        {
          id: row.id,
          kind: 'directory',
          lockedHidden: true,
          matches: false,
          modifiedMs: row.modifiedMs,
          name: row.name,
          parentId: row.parentId,
          size: row.size,
        },
      ];
    }
    if (isPathHidden(hiddenSet, row.id)) {
      return [];
    }
    const entry: PlanEntry = {
      id: row.id,
      kind: row.kind,
      matches: matching.has(row.entry),
      modifiedMs: row.modifiedMs,
      name: row.name,
      parentId: row.parentId,
      size: row.size,
    };
    const rating = isRating(row.rating) ? row.rating : kept.get(row.entry);
    if (rating !== undefined) {
      entry.rating = rating;
    }
    const exif = detailsOf(row);
    if (exif) {
      entry.exif = exif;
    }
    return [entry];
  });
  return planEntriesWithPendingEdits(overlay, folderId, entries);
}

/** What moving the matches inside `folderId` to the Trash would move, as `choices` decide. */
export function planViewTrash(
  sources: ViewSources,
  folderId: string,
  matches: Int32Array,
  choices: TrashChoices,
  excludedFolders: readonly string[] = [],
): TrashPlan {
  return planTrash(folderId, entriesOf(sources, folderId, matches, excludedFolders), choices);
}

/** Every entry the plan `planViewTrash` makes would move, one by one. */
export function listViewTrashFiles(
  sources: ViewSources,
  folderId: string,
  matches: Int32Array,
  choices: TrashChoices,
  excludedFolders: readonly string[] = [],
): TrashFileList {
  const entries = entriesOf(sources, folderId, matches, excludedFolders);
  return listTrashFiles(folderId, entries, planTrash(folderId, entries, choices));
}
