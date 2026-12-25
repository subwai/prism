import { type TreeEntry, treeInside } from '#repositories/entries/entries';
import { tagsByIds } from '#repositories/entry-tags';
import { planEntriesWithPendingEdits } from '#services/outbox/pending-edits';
import { storedEntryRatings } from '#services/ratings/stored-ratings';
import { listTrashFiles } from '#services/trash/list-trash-files';
import type { PlanEntry } from '#services/trash/plan-entry';
import { planTrash } from '#services/trash/plan-trash';
import type { ViewSources } from '#services/views/catalog-views';
import { entrySetOf } from '#services/views/entry-set';
import {
  isPathHidden,
  isPhotoOrVideo,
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

/** The details of `row` the sheet filters by, if it has any (tags are attached after planning). */
function detailsOf(row: TreeEntry): TrashEntry['exif'] {
  const { camera, lens } = row;
  const siteCounts = siteCountsOf(row);
  if (camera === null && lens === null && !siteCounts) {
    return undefined;
  }
  const exif: NonNullable<TrashEntry['exif']> = siteCounts ? { siteCounts } : {};
  if (camera !== null) {
    exif.camera = camera;
  }
  if (lens !== null) {
    exif.lens = lens;
  }
  return exif;
}

/** Largest positive entry number in `numbers`, to size a typed-array bitmap without a DB query. */
function largestOf(numbers: Int32Array): number {
  let largest = 0;
  for (const number of numbers) {
    if (number > largest) {
      largest = number;
    }
  }
  return largest;
}

/** Batch-loads tags only for the photo/video entries actually shown in a plan or file list. */
function attachTags({ db, library }: ViewSources, shown: readonly TrashEntry[]): void {
  const byId = new Map<string, TrashEntry>();
  for (const entry of shown) {
    if (isPhotoOrVideo(entry)) {
      byId.set(entry.id, entry);
    }
  }
  if (byId.size === 0) {
    return;
  }
  for (const [id, tags] of tagsByIds(db, library, [...byId.keys()])) {
    const target = byId.get(id);
    if (target) {
      target.exif = target.exif ? { ...target.exif, tags } : { tags };
    }
  }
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
  const hiddenSet = new Set(topLevelHiddenFolders(excludedFolders));
  if (hiddenSet.size > 0 && isPathHidden(hiddenSet, folderId)) {
    return [];
  }
  const matching = entrySetOf(matches, largestOf(matches));
  const kept = new Map(
    storedEntryRatings(db, library, stored).map(({ entry, rating }) => [entry, rating]),
  );
  const entries: PlanEntry[] = [];
  for (const row of treeInside(db, library, folderId)) {
    // Keep top-level locked hidden folders as silent sentinels so their parent is never treated
    // as empty, and drop everything nested inside them.
    if (hiddenSet.size > 0) {
      if (hiddenSet.has(row.id)) {
        entries.push({
          id: row.id,
          kind: 'directory',
          lockedHidden: true,
          matches: false,
          modifiedMs: row.modifiedMs,
          name: row.name,
          parentId: row.parentId,
          size: row.size,
        });
        continue;
      }
      if (isPathHidden(hiddenSet, row.id)) {
        continue;
      }
    }
    const entry: PlanEntry = {
      id: row.id,
      kind: row.kind,
      matches: matching[row.entry] === 1,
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
    entries.push(entry);
  }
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
  const plan = planTrash(folderId, entriesOf(sources, folderId, matches, excludedFolders), choices);
  attachTags(
    sources,
    plan.groups.flatMap((group) => group.rows.map((row) => row.entry)),
  );
  return plan;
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
  const files = listTrashFiles(folderId, entries, planTrash(folderId, entries, choices));
  attachTags(sources, [
    ...files.trashed.map(({ entry }) => entry),
    ...files.moved.map(({ entry }) => entry),
  ]);
  return files;
}
