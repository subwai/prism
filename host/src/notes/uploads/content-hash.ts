import { CONTENT_HASH_ALGORITHM } from '@prism/sync';
import { createHash, type Hash } from 'node:crypto';
import { createReadStream } from 'node:fs';

// The content hash names a file by its bytes, as `sha256:<hex>`, the way devices name the files
// they upload. The algorithm is named in every hash, so a later build can add another.

/**
 * How much of a file one read takes. Large reads keep a spinning disk streaming rather than
 * seeking; 1 MiB is one or two of its tracks.
 */
const READ_SIZE = 1024 * 1024;

/** A new, empty hasher for content hashes. */
export function createContentHasher(): Hash {
  return createHash(CONTENT_HASH_ALGORITHM);
}

/** The content hash of everything `hasher` was given, as `sha256:<hex>`. */
export function contentHashOf(hasher: Hash): string {
  return `${CONTENT_HASH_ALGORITHM}:${hasher.digest('hex')}`;
}

/** Gives `hasher` the first `byteCount` bytes of `file`, read from the start in large reads. */
export async function hashFileStart(hasher: Hash, file: string, byteCount: number): Promise<void> {
  if (byteCount === 0) {
    return;
  }
  const stream = createReadStream(file, { end: byteCount - 1, highWaterMark: READ_SIZE });
  for await (const chunk of stream) {
    hasher.update(chunk as Buffer);
  }
}

/** The content hash of all of `file`. */
export async function hashWholeFile(file: string, sizeBytes: number): Promise<string> {
  const hasher = createContentHasher();
  await hashFileStart(hasher, file, sizeBytes);
  return contentHashOf(hasher);
}
