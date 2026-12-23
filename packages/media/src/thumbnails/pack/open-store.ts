import { openPackIndex, packIndexFile } from '#thumbnails/pack/open';
import { recoverPackFiles } from '#thumbnails/pack/pack-files';
import { PackedThumbnailStore } from '#thumbnails/pack/store';
import { mkdir } from 'node:fs/promises';

/**
 * Default target size of each append-only pack file: 128 MiB keeps a ~21 GB thumbnail library
 * (about 1.85M thumbnails) in ~170 pack files instead of millions of tiny files on NTFS.
 */
export const DEFAULT_PACK_TARGET_BYTES = 128 * 1024 * 1024;

/** Default cap on open read-only pack file handles kept warm for ~1–2 ms slice reads. */
const DEFAULT_MAX_OPEN_PACKS = 32;

/** Options for opening a packed thumbnail store. */
export interface PackedThumbnailStoreOptions {
  /** Target size in bytes at which writes rotate to a new pack file. Defaults to 128 MiB. */
  maxPackBytes?: number;
  /** Maximum open read-only pack file handles kept in the LRU cache. Defaults to 32. */
  maxOpenPacks?: number;
}

/**
 * Opens (or creates) a packed thumbnail store in `directory`, running SQLite migrations and
 * recovering from any partial append or orphan pack file left by an earlier crash.
 */
export async function openPackedThumbnailStore(
  directory: string,
  options: PackedThumbnailStoreOptions = {},
): Promise<PackedThumbnailStore> {
  const maxPackBytes = options.maxPackBytes ?? DEFAULT_PACK_TARGET_BYTES;
  const maxOpenPacks = options.maxOpenPacks ?? DEFAULT_MAX_OPEN_PACKS;
  if (!Number.isSafeInteger(maxPackBytes) || maxPackBytes <= 0) {
    throw new RangeError('maxPackBytes must be a positive integer.');
  }
  if (!Number.isSafeInteger(maxOpenPacks) || maxOpenPacks <= 0) {
    throw new RangeError('maxOpenPacks must be a positive integer.');
  }
  await mkdir(directory, { recursive: true });
  const db = openPackIndex(packIndexFile(directory));
  try {
    await recoverPackFiles(directory, db);
    return new PackedThumbnailStore(directory, db, maxPackBytes, maxOpenPacks);
  } catch (error) {
    db.$client.close();
    throw error;
  }
}
