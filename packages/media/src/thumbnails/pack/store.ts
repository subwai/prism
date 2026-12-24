import { transaction } from '#thumbnails/index-database';
import { type CompactionResult, type CompactOptions, compactPacks } from '#thumbnails/pack/compact';
import {
  deletePackIndex,
  openPackIndex,
  type PackIndex,
  packIndexFile,
} from '#thumbnails/pack/open';
import {
  openPackForWrite,
  packFilePath,
  PackReadPool,
  writeAll,
} from '#thumbnails/pack/pack-files';
import {
  activePack,
  createPack,
  deletePackedThumbnail,
  findPackedThumbnail,
  hasPackedThumbnail,
  listPacks,
  nextPackId,
  type PackedThumbnailStats,
  type PackRecord,
  packStats,
  recordPackedThumbnail,
  sealPack,
  setPackByteLength,
} from '#thumbnails/pack/queries';
import { OneAfterAnother } from '@prism/shared';
import { isNotFound } from '@prism/shared/fs-errors';
import { type FileHandle, open, rm } from 'node:fs/promises';

/**
 * Append-only packed thumbnail store for Prism Host.
 *
 * Keeps thumbnails in bounded ~128 MiB pack files indexed by SQLite, reading exact
 * `[offset, offset + length]` slices through a bounded pool of open read handles without caching
 * pack file contents in memory.
 */
export class PackedThumbnailStore {
  readonly #directory: string;
  readonly #maxPackBytes: number;
  #db: PackIndex;
  readonly #reads: PackReadPool;
  readonly #writes = new OneAfterAnother();
  #activePack: PackRecord | undefined;
  #activeWriteHandle: FileHandle | undefined;
  #closed = false;

  constructor(directory: string, db: PackIndex, maxPackBytes: number, maxOpenPacks: number) {
    this.#directory = directory;
    this.#db = db;
    this.#maxPackBytes = maxPackBytes;
    this.#reads = new PackReadPool(directory, maxOpenPacks);
    this.#activePack = activePack(db);
  }

  /** Where the pack files and `pack-index.db` live. */
  get directory(): string {
    return this.#directory;
  }

  /** Whether thumbnail `key` is currently indexed in the store. */
  has(key: string): boolean {
    this.#ensureOpen();
    return hasPackedThumbnail(this.#db, key);
  }

  /** Store-wide live count, live bytes, total committed bytes, and pack count. */
  stats(): PackedThumbnailStats {
    this.#ensureOpen();
    return packStats(this.#db);
  }

  /**
   * Reads thumbnail `key`'s exact byte slice from its pack file, or returns `undefined` if absent.
   * Retries once if compaction moved the entry to a newer pack right before the old pack opened.
   */
  async get(key: string): Promise<Uint8Array | undefined> {
    this.#ensureOpen();
    const entry = findPackedThumbnail(this.#db, key);
    if (!entry) {
      return undefined;
    }
    try {
      return await this.#reads.readSlice(entry.packId, entry.offset, entry.length);
    } catch (error) {
      if (!isNotFound(error) || this.#closed) {
        throw error;
      }
      const moved = findPackedThumbnail(this.#db, key);
      if (!moved || moved.packId === entry.packId) {
        return undefined;
      }
      return this.#reads.readSlice(moved.packId, moved.offset, moved.length);
    }
  }

  /**
   * Appends `bytes` under `key` to the active pack file (rotating at `maxPackBytes`) and records
   * its offset and length in SQLite. Partial writes are truncated without updating the index.
   */
  put(key: string, bytes: Uint8Array): Promise<void> {
    return this.#writes.run(async () => {
      this.#ensureOpen();
      const { pack, offset } = await this.#appendToActivePack(bytes);
      const nextByteLength = offset + bytes.byteLength;
      transaction(this.#db, () => {
        recordPackedThumbnail(this.#db, {
          key,
          length: bytes.byteLength,
          offset,
          packId: pack.id,
        });
        setPackByteLength(this.#db, pack.id, nextByteLength);
      });
      pack.byteLength = nextByteLength;
    });
  }

  /** Removes thumbnail `key` from the index, freeing its bytes for future compaction. */
  delete(key: string): Promise<boolean> {
    return this.#writes.run(() => {
      this.#ensureOpen();
      return Promise.resolve(deletePackedThumbnail(this.#db, key));
    });
  }

  /**
   * Rewrites live thumbnails out of packs whose dead-byte ratio meets `minDeadRatio` and deletes
   * the old pack files once drained.
   */
  compact(options: CompactOptions = {}): Promise<CompactionResult> {
    const minDeadRatio = options.minDeadRatio ?? 0.5;
    if (!Number.isFinite(minDeadRatio) || minDeadRatio < 0 || minDeadRatio > 1) {
      return Promise.reject(new RangeError('minDeadRatio must be a number between 0 and 1.'));
    }
    return this.#writes.run(() => {
      this.#ensureOpen();
      return compactPacks(
        {
          append: (bytes, pendingByteLength) => this.#appendToActivePack(bytes, pendingByteLength),
          db: this.#db,
          directory: this.#directory,
          maxPackBytes: this.#maxPackBytes,
          reads: this.#reads,
          sealIfActive: async (packId) => {
            if (this.#activePack?.id === packId) {
              await this.#sealActivePack();
            }
          },
          truncateUncommitted: async (byteLength) => {
            if (this.#activeWriteHandle) {
              await this.#activeWriteHandle.truncate(byteLength).catch(() => null);
            }
          },
        },
        options,
      );
    });
  }

  /**
   * Deletes every thumbnail and gives their disk space back. Writes asked for meanwhile wait, and
   * go into the empty store.
   */
  clear(): Promise<void> {
    return this.#writes.run(async () => {
      this.#ensureOpen();
      await this.#closeActiveWriteHandle(false);
      const packIds = listPacks(this.#db).map(({ id }) => id);
      try {
        deletePackIndex(this.#directory, this.#db);
      } finally {
        // Also if it couldn't be deleted, so the store goes on working with what it had.
        this.#db = openPackIndex(packIndexFile(this.#directory));
        this.#activePack = activePack(this.#db);
      }
      // The new index knows none of these files, so if the host stops here, the next start
      // removes the rest as orphans.
      for (const packId of packIds) {
        await this.#reads.evict(packId);
        await rm(packFilePath(this.#directory, packId), { force: true });
      }
    });
  }

  /** Waits for pending writes, syncs the active pack, and closes all file handles and SQLite. */
  async close(): Promise<void> {
    if (this.#closed) {
      return;
    }
    await this.#writes.run(async () => {
      if (this.#closed) {
        return;
      }
      this.#closed = true;
      await this.#closeActiveWriteHandle(true);
      await this.#reads.close();
      this.#db.$client.close();
    });
  }

  #ensureOpen(): void {
    if (this.#closed) {
      throw new Error('Packed thumbnail store is closed.');
    }
  }

  async #openActiveWriteHandle(packId: number): Promise<FileHandle> {
    this.#activeWriteHandle ??= await openPackForWrite(this.#directory, packId);
    return this.#activeWriteHandle;
  }

  async #closeActiveWriteHandle(sync: boolean): Promise<void> {
    const handle = this.#activeWriteHandle;
    if (!handle) {
      return;
    }
    this.#activeWriteHandle = undefined;
    try {
      if (sync) {
        await handle.datasync();
      }
    } finally {
      await handle.close();
    }
  }

  async #sealActivePack(): Promise<void> {
    const current = this.#activePack;
    if (!current) {
      return;
    }
    await this.#closeActiveWriteHandle(true);
    sealPack(this.#db, current.id);
    current.sealed = 1;
    this.#activePack = undefined;
  }

  async #ensureActivePackFor(bytesNeeded: number): Promise<PackRecord> {
    if (
      this.#activePack &&
      this.#activePack.byteLength > 0 &&
      this.#activePack.byteLength + bytesNeeded > this.#maxPackBytes
    ) {
      await this.#sealActivePack();
    }
    if (this.#activePack) {
      return this.#activePack;
    }
    const id = nextPackId(this.#db);
    // Create the pack file on disk first so an interrupted startup cleans it as an orphan rather
    // than leaving a `packs` row pointing at a missing file.
    this.#activeWriteHandle = await open(packFilePath(this.#directory, id), 'w+');
    createPack(this.#db, id);
    this.#activePack = { byteLength: 0, id, liveBytes: 0, liveCount: 0, sealed: 0 };
    return this.#activePack;
  }

  async #appendToActivePack(
    bytes: Uint8Array,
    pendingByteLength?: number,
  ): Promise<{ pack: PackRecord; offset: number }> {
    const pack = await this.#ensureActivePackFor(bytes.byteLength);
    const handle = await this.#openActiveWriteHandle(pack.id);
    const offset = pendingByteLength ?? pack.byteLength;
    try {
      await writeAll(handle, bytes, offset);
    } catch (error) {
      await handle.truncate(offset).catch(() => null);
      throw error;
    }
    return { offset, pack };
  }
}
