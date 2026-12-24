import { transaction } from '#thumbnails/index-database';
import type { PackIndex } from '#thumbnails/pack/open';
import { packFilePath, type PackReadPool, readExact } from '#thumbnails/pack/pack-files';
import {
  deletePack,
  entriesInPack,
  listPacks,
  type PackedEntry,
  type PackRecord,
  relocatePackedThumbnail,
  setPackByteLength,
} from '#thumbnails/pack/queries';
import { type FileHandle, open, rm } from 'node:fs/promises';

/** Entries read per batch when compacting a pack so memory stays bounded. */
const COMPACT_BATCH_SIZE = 256;

/** Options controlling which packs compaction rewrites. */
export interface CompactOptions {
  /** Compact packs whose dead-byte ratio is at least this fraction (0 to 1). Defaults to 0.5. */
  minDeadRatio?: number;
  /** Only compact packs with at least this many dead bytes. Defaults to 0. */
  minDeadBytes?: number;
  /** Stops cleanly between batches and packs when aborted. */
  signal?: AbortSignal;
}

/** Summary of what a compaction run reclaimed. */
export interface CompactionResult {
  /** Number of pack files compacted and removed from disk. */
  packsCompacted: number;
  /** Number of live thumbnails moved into newer pack files. */
  entriesMoved: number;
  /** Net disk bytes reclaimed (dead bytes freed from the removed pack files). */
  bytesReclaimed: number;
}

/** Callbacks the store provides so compaction reuses the same append and seal lifecycle. */
export interface CompactionTarget {
  readonly directory: string;
  readonly db: PackIndex;
  readonly reads: PackReadPool;
  readonly maxPackBytes: number;
  /** Seals the active pack if its ID matches `packId`. */
  sealIfActive: (packId: number) => Promise<void>;
  /** Appends `bytes` to the active pack at `pendingByteLength` (or its committed end). */
  append: (
    bytes: Uint8Array,
    pendingByteLength?: number,
  ) => Promise<{ pack: PackRecord; offset: number }>;
  /** Truncates uncommitted bytes off the active write handle if a batch aborts or fails. */
  truncateUncommitted: (byteLength: number) => Promise<void>;
}

interface PendingRelocation {
  key: string;
  offset: number;
}

function isCandidate(pack: PackRecord, minDeadRatio: number, minDeadBytes: number): boolean {
  if (pack.byteLength === 0) {
    return pack.liveCount === 0 && pack.sealed === 1;
  }
  const deadBytes = pack.byteLength - pack.liveBytes;
  return deadBytes >= minDeadBytes && deadBytes / pack.byteLength >= minDeadRatio;
}

async function relocateBatch(
  target: CompactionTarget,
  sourcePackId: number,
  sourceHandle: FileHandle,
  batch: readonly PackedEntry[],
  signal?: AbortSignal,
): Promise<number> {
  let pending: PendingRelocation[] = [];
  let pendingPack: PackRecord | undefined;
  let pendingByteLength = 0;

  function commitPending() {
    if (!pendingPack || pending.length === 0) {
      return;
    }
    const destination = pendingPack;
    const committedLength = pendingByteLength;
    const relocations = pending;
    transaction(target.db, () => {
      for (const item of relocations) {
        relocatePackedThumbnail(target.db, item.key, destination.id, item.offset);
      }
      setPackByteLength(target.db, destination.id, committedLength);
    });
    destination.byteLength = committedLength;
    pending = [];
    pendingPack = undefined;
  }

  try {
    for (const entry of batch) {
      signal?.throwIfAborted();
      const bytes =
        entry.length === 0
          ? new Uint8Array(0)
          : await readExact(sourceHandle, entry.offset, entry.length, sourcePackId);

      if (
        pendingPack &&
        pendingByteLength > 0 &&
        pendingByteLength + bytes.byteLength > target.maxPackBytes
      ) {
        commitPending();
      }

      const { pack, offset } = await target.append(
        bytes,
        pendingPack ? pendingByteLength : undefined,
      );
      pendingPack = pack;
      pendingByteLength = offset + bytes.byteLength;
      pending.push({ key: entry.key, offset });
    }
    commitPending();
    return batch.length;
  } catch (error) {
    if (pendingPack) {
      await target.truncateUncommitted(pendingPack.byteLength);
    }
    throw error;
  }
}

async function compactSinglePack(
  target: CompactionTarget,
  pack: PackRecord,
  signal?: AbortSignal,
): Promise<number> {
  await target.sealIfActive(pack.id);
  let moved = 0;
  if (entriesInPack(target.db, pack.id, 1).length > 0) {
    const sourceHandle = await open(packFilePath(target.directory, pack.id), 'r');
    try {
      for (;;) {
        signal?.throwIfAborted();
        const batch = entriesInPack(target.db, pack.id, COMPACT_BATCH_SIZE);
        if (batch.length === 0) {
          break;
        }
        moved += await relocateBatch(target, pack.id, sourceHandle, batch, signal);
      }
    } finally {
      await sourceHandle.close();
    }
  }
  deletePack(target.db, pack.id);
  await target.reads.evict(pack.id);
  await rm(packFilePath(target.directory, pack.id), { force: true });
  return moved;
}

/**
 * Rewrites live entries out of packs whose dead-byte ratio meets `options.minDeadRatio` and
 * deletes the drained pack files. Must be called under the store's serialized write queue.
 */
export async function compactPacks(
  target: CompactionTarget,
  options: CompactOptions,
): Promise<CompactionResult> {
  const minDeadRatio = options.minDeadRatio ?? 0.5;
  const minDeadBytes = options.minDeadBytes ?? 0;
  const { signal } = options;
  const candidates = listPacks(target.db).filter((pack) =>
    isCandidate(pack, minDeadRatio, minDeadBytes),
  );

  // Seal any candidate that is currently the active pack up front so entries relocated out of an
  // earlier candidate never land inside a later candidate scheduled for deletion.
  for (const pack of candidates) {
    await target.sealIfActive(pack.id);
  }

  let packsCompacted = 0;
  let entriesMoved = 0;
  let bytesReclaimed = 0;

  for (const pack of candidates) {
    signal?.throwIfAborted();
    const moved = await compactSinglePack(target, pack, signal);
    packsCompacted += 1;
    entriesMoved += moved;
    bytesReclaimed += pack.byteLength - pack.liveBytes;
  }

  return { bytesReclaimed, entriesMoved, packsCompacted };
}
