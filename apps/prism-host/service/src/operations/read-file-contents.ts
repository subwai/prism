import { affectedBlockIndexes } from '#operations/patch-ranges';
import type { ChangedByteRange, SeenFile } from '#operations/pending-change';
import type { KeptFileContents } from '#repositories/file-contents';
import {
  BLOCK_HASH_LENGTH_BYTES,
  BLOCK_SIZE_BYTES,
  BlockHasher,
  type BlockHashTable,
  contentHashOfTable,
  countBlocks,
  encodeBlockHashTable,
  type FilePatch,
  hasBlockHashTable,
  type PatchRange,
} from '@prism/sync';
import { createHash } from 'node:crypto';
import { type FileHandle, open } from 'node:fs/promises';

/**
 * How much is read at a time: 1 MiB, a few long reads a second on a spinning disk, which keeps
 * the memory used for one file small whatever its size.
 */
const READ_SIZE_BYTES = 1024 * 1024;

/** What a file read returns when a patch was built alongside its content hash. */
export interface FileContentsWithPatch {
  contents: KeptFileContents;
  patch: FilePatch;
}

/**
 * Reads the file at `file` whole, once, and returns its content hash, with its block-hash table
 * if it is over 16 MiB. Returns `null` if the file isn't as `expected` any more, before or after
 * the read, since then the hash may not be of the bytes a log entry names. Throws if `signal`
 * aborts.
 */
export function readFileContents(options: {
  file: string;
  expected: SeenFile;
  signal: AbortSignal;
}): Promise<KeptFileContents | null> {
  return withExpectedOpenFile(options, async (handle) => {
    const { contentHash, table } = await hashWholeFile(handle, options.signal);
    return toKeptContents(options.expected, contentHash, table);
  });
}

/**
 * Reads the file at `file` whole once (to compute its content hash and optional block table) and
 * hashes each normalized patch span, returning both the kept contents and the `FilePatch`. Used
 * when Prism knows the exact byte ranges it wrote, but no previous block table was kept yet.
 */
export function readFileContentsWithPatch(options: {
  expected: SeenFile;
  file: string;
  signal: AbortSignal;
  sizeBeforeBytes: number;
  spans: readonly ChangedByteRange[];
}): Promise<FileContentsWithPatch | null> {
  return withExpectedOpenFile(options, async (handle) => {
    const { contentHash, table } = await hashWholeFile(handle, options.signal);
    const ranges = await hashPatchSpans(handle, options.spans, options.signal);
    if (!ranges) {
      return null;
    }
    return {
      contents: toKeptContents(options.expected, contentHash, table),
      patch: {
        ranges,
        sizeAfterBytes: options.expected.sizeBytes,
        sizeBeforeBytes: options.sizeBeforeBytes,
      },
    };
  });
}

/**
 * Updates an existing 4 MiB block-hash table by reading ONLY the blocks touched by `spans` (plus
 * any truncated tail block), and hashes each span for the `FilePatch`. Avoids reading a large
 * video whole when Prism only edited a few kilobytes of tags.
 */
export function readUpdatedFileBlocks(options: {
  beforeTable: BlockHashTable;
  expected: SeenFile;
  file: string;
  signal: AbortSignal;
  spans: readonly ChangedByteRange[];
}): Promise<FileContentsWithPatch | null> {
  const { beforeTable, expected, signal, spans } = options;
  return withExpectedOpenFile(options, async (handle) => {
    const totalAfter = countBlocks(expected.sizeBytes);
    const nextHashes = Buffer.alloc(totalAfter * BLOCK_HASH_LENGTH_BYTES);
    const copyBytes = Math.min(beforeTable.blockHashes.length, nextHashes.length);
    nextHashes.set(beforeTable.blockHashes.subarray(0, copyBytes), 0);

    const blocksToRead = affectedBlockIndexes({
      sizeAfterBytes: expected.sizeBytes,
      sizeBeforeBytes: beforeTable.fileSizeBytes,
      spans,
    });
    for (const index of blocksToRead) {
      const offset = index * BLOCK_SIZE_BYTES;
      const length = Math.min(BLOCK_SIZE_BYTES, expected.sizeBytes - offset);
      // oxlint-disable-next-line no-await-in-loop -- sequential reads on one handle
      const digest = await hashSlice(handle, { length, offset, signal });
      if (!digest) {
        return null;
      }
      digest.copy(nextHashes, index * BLOCK_HASH_LENGTH_BYTES);
    }

    const ranges = await hashPatchSpans(handle, spans, signal);
    if (!ranges) {
      return null;
    }
    const table: BlockHashTable = { blockHashes: nextHashes, fileSizeBytes: expected.sizeBytes };
    return {
      contents: toKeptContents(expected, contentHashOfTable(table), table),
      patch: {
        ranges,
        sizeAfterBytes: expected.sizeBytes,
        sizeBeforeBytes: beforeTable.fileSizeBytes,
      },
    };
  });
}

/** Opens `file`, verifies `expected` before and after `read`, and closes it cleanly. */
async function withExpectedOpenFile<Value>(
  options: { expected: SeenFile; file: string; signal: AbortSignal },
  read: (handle: FileHandle) => Promise<Value | null>,
): Promise<Value | null> {
  const { expected, file } = options;
  const handle = await open(file, 'r').catch(() => null);
  if (!handle) {
    return null;
  }
  try {
    if (!isAsExpected(await handle.stat(), expected)) {
      return null;
    }
    const value = await read(handle);
    if (value === null || !isAsExpected(await handle.stat(), expected)) {
      return null;
    }
    return value;
  } finally {
    await handle.close();
  }
}

async function hashWholeFile(handle: FileHandle, signal: AbortSignal) {
  const hasher = new BlockHasher();
  const buffer = Buffer.alloc(READ_SIZE_BYTES);
  let position = 0;
  for (;;) {
    signal.throwIfAborted();
    // oxlint-disable-next-line no-await-in-loop -- sequential streaming read
    const { bytesRead } = await handle.read(buffer, 0, READ_SIZE_BYTES, position);
    if (bytesRead === 0) {
      break;
    }
    hasher.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
  }
  return hasher.finish();
}

async function hashPatchSpans(
  handle: FileHandle,
  spans: readonly ChangedByteRange[],
  signal: AbortSignal,
): Promise<PatchRange[] | null> {
  const ranges: PatchRange[] = [];
  for (const span of spans) {
    // oxlint-disable-next-line no-await-in-loop -- sequential reads on one handle
    const digest = await hashSlice(handle, { length: span.length, offset: span.offset, signal });
    if (!digest) {
      return null;
    }
    ranges.push({
      hash: `sha256:${digest.toString('hex')}`,
      length: span.length,
      offset: span.offset,
    });
  }
  return ranges;
}

/** Hashes exactly `length` bytes starting at `offset`, returning `null` on an unexpected short read. */
async function hashSlice(
  handle: FileHandle,
  options: { length: number; offset: number; signal: AbortSignal },
): Promise<Buffer | null> {
  const { length, offset, signal } = options;
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(Math.min(length, READ_SIZE_BYTES));
  let position = offset;
  let remaining = length;
  while (remaining > 0) {
    signal.throwIfAborted();
    const toRead = Math.min(remaining, buffer.length);
    // oxlint-disable-next-line no-await-in-loop -- sequential reads on one handle
    const { bytesRead } = await handle.read(buffer, 0, toRead, position);
    if (bytesRead === 0) {
      return null;
    }
    hash.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
    remaining -= bytesRead;
  }
  return hash.digest();
}

function toKeptContents(
  expected: SeenFile,
  contentHash: string,
  table: BlockHashTable,
): KeptFileContents {
  return {
    blockTable: hasBlockHashTable(table.fileSizeBytes) ? encodeBlockHashTable(table) : null,
    contentHash,
    modifiedMs: expected.modifiedTimeMs,
    sizeBytes: expected.sizeBytes,
  };
}

function isAsExpected(stats: { mtimeMs: number; size: number }, expected: SeenFile): boolean {
  return stats.size === expected.sizeBytes && stats.mtimeMs === expected.modifiedTimeMs;
}
