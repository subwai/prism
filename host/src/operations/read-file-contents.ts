import type { SeenFile } from '#operations/pending-change';
import type { KeptFileContents } from '#repositories/file-contents';
import { BlockHasher, encodeBlockHashTable, hasBlockHashTable } from '@prism/sync';
import { open } from 'node:fs/promises';

/**
 * How much is read at a time: 1 MiB, a few long reads a second on a spinning disk, which keeps
 * the memory used for one file small whatever its size.
 */
const READ_SIZE_BYTES = 1024 * 1024;

/**
 * Reads the file at `file` whole, once, and returns its content hash, with its block-hash table
 * if it is over 16 MiB. Returns `null` if the file isn't as `expected` any more, before or after
 * the read, since then the hash may not be of the bytes a log entry names. Throws if `signal`
 * aborts.
 */
export async function readFileContents(options: {
  file: string;
  expected: SeenFile;
  signal: AbortSignal;
}): Promise<KeptFileContents | null> {
  const { expected, file, signal } = options;
  const handle = await open(file, 'r').catch(() => null);
  if (!handle) {
    return null;
  }
  try {
    if (!isAsExpected(await handle.stat(), expected)) {
      return null;
    }
    const hasher = new BlockHasher();
    const buffer = Buffer.alloc(READ_SIZE_BYTES);
    let position = 0;
    for (;;) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, 0, READ_SIZE_BYTES, position);
      if (bytesRead === 0) {
        break;
      }
      hasher.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    if (!isAsExpected(await handle.stat(), expected)) {
      return null;
    }
    const { contentHash, table } = hasher.finish();
    return {
      blockTable: hasBlockHashTable(table.fileSizeBytes) ? encodeBlockHashTable(table) : null,
      contentHash,
      modifiedMs: expected.modifiedTimeMs,
      sizeBytes: expected.sizeBytes,
    };
  } finally {
    await handle.close();
  }
}

function isAsExpected(stats: { mtimeMs: number; size: number }, expected: SeenFile): boolean {
  return stats.size === expected.sizeBytes && stats.mtimeMs === expected.modifiedTimeMs;
}
