import type { HostDatabase } from '#database/open';
import { hashWholeFile } from '#notes/uploads/content-hash';
import { findFileHash, type HashedFileState, storeFileHash } from '#repositories/file-hashes';
import { readFileId } from '@prism/fs-native';
import { stat } from 'node:fs/promises';

// Hashing a library file means reading all of it: about 1.2 s for a 185 MB video off a spinning
// disk. So each hash is kept in `host.db` by the file's ID, size and modified time, and a file is
// read whole at most once while it stays unchanged. The rows live on the host's SSD, not in
// memory, so the cache costs no memory however many files it holds.

/** What a look at a file finds that a kept hash depends on. */
async function readHashedState(file: string): Promise<HashedFileState> {
  const [fileId, stats] = await Promise.all([readFileId(file), stat(file)]);
  return { fileId, modifiedMs: stats.mtimeMs, sizeBytes: stats.size };
}

function isSameState(left: HashedFileState, right: HashedFileState): boolean {
  return (
    left.fileId === right.fileId &&
    left.sizeBytes === right.sizeBytes &&
    left.modifiedMs === right.modifiedMs
  );
}

/** Content hashes of library files, each worked out once while its file is unchanged. */
export class FileHashCache {
  readonly #db: HostDatabase;

  constructor(db: HostDatabase) {
    this.#db = db;
  }

  /**
   * The content hash of `file`, from the cache if it was hashed as it is now, or else read whole
   * and kept. `null` if the file changed while it was read, so its bytes were a mix of two.
   */
  async hashOf(file: string): Promise<string | null> {
    const before = await readHashedState(file);
    const kept = findFileHash(this.#db, before);
    if (kept !== null) {
      return kept;
    }
    const contentHash = await hashWholeFile(file, before.sizeBytes);
    if (!isSameState(before, await readHashedState(file))) {
      return null;
    }
    storeFileHash(this.#db, before, contentHash);
    return contentHash;
  }

  /** Keeps `contentHash` for `file`, whose bytes were already checked, without reading them. */
  async remember(file: string, contentHash: string): Promise<void> {
    storeFileHash(this.#db, await readHashedState(file), contentHash);
  }
}
