import { affectedBlockIndexes } from '#operations/patch-ranges';
import type { ChangedByteRange, SeenFile } from '#operations/pending-change';
import type { KeptFileContents } from '#repositories/file-contents';
import {
  BLOCK_HASH_LENGTH_BYTES,
  BLOCK_SIZE_BYTES,
  BLOCK_TABLE_MIN_FILE_SIZE_BYTES,
  BlockHasher,
  type BlockHashTable,
  contentHashOfTable,
  countBlocks,
  encodeBlockHashTable,
  type FilePatch,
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

/** Optional block sizing overrides for tests; production always uses the 4 MiB / 16 MiB defaults. */
interface BlockSizingOptions {
  blockSizeBytes?: number;
  blockTableMinBytes?: number;
}

/**
 * Reads the file at `file` whole, once, and returns its content hash, with its block-hash table
 * if it is over 16 MiB. Returns `null` if the file isn't as `expected` any more, before or after
 * the read, since then the hash may not be of the bytes a log entry names. Throws if `signal`
 * aborts.
 */
export function readFileContents(
  options: BlockSizingOptions & {
    file: string;
    expected: SeenFile;
    signal: AbortSignal;
  },
): Promise<KeptFileContents | null> {
  const blockSizeBytes = options.blockSizeBytes ?? BLOCK_SIZE_BYTES;
  const blockTableMinBytes = options.blockTableMinBytes ?? BLOCK_TABLE_MIN_FILE_SIZE_BYTES;
  return withExpectedOpenFile(options, async (handle) => {
    const { contentHash, table } = await hashWholeFile(handle, options.signal, blockSizeBytes);
    return toKeptContents(options.expected, contentHash, table, {
      blockSizeBytes,
      blockTableMinBytes,
    });
  });
}

/**
 * Reads the file at `file` whole once (to compute its content hash and optional block table) and
 * hashes each normalized patch span, returning both the kept contents and the `FilePatch`. Used
 * when Prism knows the exact byte ranges it wrote, but no previous block table was kept yet.
 */
export function readFileContentsWithPatch(
  options: BlockSizingOptions & {
    expected: SeenFile;
    file: string;
    signal: AbortSignal;
    sizeBeforeBytes: number;
    spans: readonly ChangedByteRange[];
  },
): Promise<FileContentsWithPatch | null> {
  const blockSizeBytes = options.blockSizeBytes ?? BLOCK_SIZE_BYTES;
  const blockTableMinBytes = options.blockTableMinBytes ?? BLOCK_TABLE_MIN_FILE_SIZE_BYTES;
  return withExpectedOpenFile(options, async (handle) => {
    const { contentHash, table } = await hashWholeFile(handle, options.signal, blockSizeBytes);
    const ranges = await hashPatchSpans(handle, options.spans, options.signal);
    if (!ranges) {
      return null;
    }
    return {
      contents: toKeptContents(options.expected, contentHash, table, {
        blockSizeBytes,
        blockTableMinBytes,
      }),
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
export function readUpdatedFileBlocks(
  options: BlockSizingOptions & {
    beforeTable: BlockHashTable;
    expected: SeenFile;
    file: string;
    signal: AbortSignal;
    spans: readonly ChangedByteRange[];
  },
): Promise<FileContentsWithPatch | null> {
  const { beforeTable, expected, signal, spans } = options;
  const blockSizeBytes = options.blockSizeBytes ?? BLOCK_SIZE_BYTES;
  const blockTableMinBytes = options.blockTableMinBytes ?? BLOCK_TABLE_MIN_FILE_SIZE_BYTES;
  return withExpectedOpenFile(options, async (handle) => {
    const totalAfter =
      blockSizeBytes === BLOCK_SIZE_BYTES
        ? countBlocks(expected.sizeBytes)
        : Math.ceil(expected.sizeBytes / blockSizeBytes);
    const nextHashes = Buffer.alloc(totalAfter * BLOCK_HASH_LENGTH_BYTES);
    const copyBytes = Math.min(beforeTable.blockHashes.length, nextHashes.length);
    nextHashes.set(beforeTable.blockHashes.subarray(0, copyBytes), 0);

    const blocksToRead = affectedBlockIndexes({
      blockSizeBytes,
      sizeAfterBytes: expected.sizeBytes,
      sizeBeforeBytes: beforeTable.fileSizeBytes,
      spans,
    });
    for (const index of blocksToRead) {
      const offset = index * blockSizeBytes;
      const length = Math.min(blockSizeBytes, expected.sizeBytes - offset);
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
      contents: toKeptContents(expected, contentHashOfTable(table), table, {
        blockSizeBytes,
        blockTableMinBytes,
      }),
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

async function hashWholeFile(handle: FileHandle, signal: AbortSignal, blockSizeBytes: number) {
  if (blockSizeBytes === BLOCK_SIZE_BYTES) {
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

  // Custom block sizing is only used by fast small-file tests.
  const finishedHashes: Buffer[] = [];
  const buffer = Buffer.alloc(blockSizeBytes);
  let position = 0;
  for (;;) {
    signal.throwIfAborted();
    // oxlint-disable-next-line no-await-in-loop -- sequential streaming read
    const { bytesRead } = await handle.read(buffer, 0, blockSizeBytes, position);
    if (bytesRead === 0) {
      break;
    }
    finishedHashes.push(createHash('sha256').update(buffer.subarray(0, bytesRead)).digest());
    position += bytesRead;
  }
  const table: BlockHashTable = {
    blockHashes: Buffer.concat(finishedHashes),
    fileSizeBytes: position,
  };
  return { contentHash: contentHashOfTable(table), table };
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
  options: { blockSizeBytes: number; blockTableMinBytes: number },
): KeptFileContents {
  let blockTable: Uint8Array | null = null;
  if (table.fileSizeBytes > options.blockTableMinBytes) {
    blockTable =
      options.blockSizeBytes === BLOCK_SIZE_BYTES ? encodeBlockHashTable(table) : table.blockHashes;
  }
  return {
    blockTable,
    contentHash,
    modifiedMs: expected.modifiedTimeMs,
    sizeBytes: expected.sizeBytes,
  };
}

function isAsExpected(stats: { mtimeMs: number; size: number }, expected: SeenFile): boolean {
  return stats.size === expected.sizeBytes && stats.mtimeMs === expected.modifiedTimeMs;
}
