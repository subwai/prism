import { keepThumbnail, temporaryFile, type ThumbnailCache } from '#thumbnails/cache';
import { mkdir, rm, writeFile } from 'node:fs/promises';

const VALID_THUMBNAIL_KEY = /^[\da-f]{16,128}$/iu;

/**
 * Writes encoded WebP thumbnail `bytes` atomically into `cache` under `key` and updates the LRU
 * index, used when storing thumbnails streamed from a Prism Host. Rejects non-hex keys before
 * touching the filesystem as defense-in-depth against path traversal.
 */
export async function storeThumbnailBytes(
  cache: ThumbnailCache,
  key: string,
  bytes: Uint8Array,
): Promise<void> {
  if (!VALID_THUMBNAIL_KEY.test(key)) {
    throw new Error(`Invalid thumbnail cache key: ${key}`);
  }
  await mkdir(cache.directory, { recursive: true });
  const temporary = temporaryFile(cache, key);
  try {
    await writeFile(temporary, bytes);
    await keepThumbnail(cache, { key, size: bytes.byteLength, temporary });
  } finally {
    await rm(temporary, { force: true });
  }
}
