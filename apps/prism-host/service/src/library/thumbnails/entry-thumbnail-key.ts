import { listedThumbnailKey, mediaKind } from '@prism/media';

/** Minimal catalog entry fields required to compute a client/host shared thumbnail key. */
export interface ThumbnailKeyEntry {
  /** Library-relative POSIX path (e.g. `2026/beach.jpg`). */
  id: string;
  /** Inode recorded by the host indexer, or `null`. */
  inode: string | null;
  /** Last modified timestamp (ms), or `null`. */
  modifiedMs: number | null;
  /** Byte length, or `null`. */
  size: number | null;
}

/**
 * Computes the exact thumbnail key shared between Prism Host's packed thumbnail store and every
 * client's local 5 GB thumbnail cache (matching `screen-candidates.ts`).
 */
export function entryThumbnailKey(entry: ThumbnailKeyEntry): string | null {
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
