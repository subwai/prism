import type { PackedThumbnailStore } from '@prism/media';
import type { HostActivity } from '@prism/sync';

/**
 * How many thumbnails the packed store holds, of how many there will be: one for each photo the
 * details pass counts, or as many as it holds if that is more. `null` if the store can't say.
 */
export function packedThumbnailProgress(
  store: PackedThumbnailStore,
  details: HostActivity['details'],
): HostActivity['packedThumbnails'] {
  try {
    const { count } = store.stats();
    return { built: count, total: details ? Math.max(details.photos, count) : count };
  } catch {
    return null;
  }
}
