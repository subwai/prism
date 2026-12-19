import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { AHEAD_ROWS, nearestFirst } from '#photos/worker/on-screen/nearest-first';
import type { LatestScreenContents } from '#photos/worker/on-screen/screen-contents';
import type { NumberedCatalogEntry } from '@prism/catalog';
import { listedThumbnailKey, mediaKind } from '@prism/media';
import { MAX_THUMBNAIL_STREAM_ITEMS, type ThumbnailStreamPriority } from '@prism/sync';

/** One media entry queued for thumbnail streaming, paired with its screen priority. */
export interface PrioritizedThumbnailCandidate {
  entryId: string;
  priority: ThumbnailStreamPriority;
}

/** Computes the local 5 GB cache key for a host catalog entry, or `null` if incomplete/non-media. */
export function keyForNumberedEntry(entry: NumberedCatalogEntry): string | null {
  if (entry.size === null || entry.modifiedMs === null) {
    return null;
  }
  const kind = mediaKind(entry.id);
  if (!kind) {
    return null;
  }
  return listedThumbnailKey(
    {
      file: entry.id,
      inode: entry.inode ?? '0',
      modifiedMs: entry.modifiedMs,
      size: entry.size,
    },
    kind === 'video',
  );
}

/**
 * Builds the deduplicated screen-order list of media entries to fetch from the host: visible tiles
 * first, then nearby folder covers (and nearby photos/videos in views under 1,000 items).
 */
export async function collectScreenThumbnailCandidates(params: {
  catalogStore: HostCatalogStore;
  isCurrent: () => boolean;
  screen: LatestScreenContents;
}): Promise<PrioritizedThumbnailCandidate[]> {
  const { catalogStore, isCurrent, screen } = params;
  const seen = new Set<string>();
  const candidates: PrioritizedThumbnailCandidate[] = [];

  const push = (entryId: string, priority: ThumbnailStreamPriority): void => {
    if (candidates.length >= MAX_THUMBNAIL_STREAM_ITEMS || seen.has(entryId)) {
      return;
    }
    if (!mediaKind(entryId)) {
      return;
    }
    seen.add(entryId);
    candidates.push({ entryId, priority });
  };

  for (const entryId of screen.shown) {
    push(entryId, 'visible');
  }

  for (const { end, start, viewId } of screen.views) {
    if (!isCurrent() || candidates.length >= MAX_THUMBNAIL_STREAM_ITEMS) {
      break;
    }
    const range = await catalogStore
      .withCatalog((catalog) =>
        catalog.call('viewFiles', viewId, start - AHEAD_ROWS / 2, end + AHEAD_ROWS / 2, AHEAD_ROWS),
      )
      .catch(() => null);
    if (!range || !isCurrent()) {
      continue;
    }
    for (const index of nearestFirst(range.files.length, start - range.start, end - range.start)) {
      const file = range.files[index];
      if (!file) {
        continue;
      }
      if (file.kind === 'directory' && file.cover) {
        push(file.cover.id, 'folder-cover');
      } else if (file.kind !== 'directory' && range.whole) {
        // Only prefetch non-visible photo/video thumbnails ahead of the scroll in views < 1,000 items.
        push(file.id, 'nearby');
      }
    }
  }

  return candidates;
}
