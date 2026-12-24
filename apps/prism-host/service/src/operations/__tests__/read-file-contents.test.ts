import { makeTempFolder } from '#notes/uploads/__tests__/upload-temp';
import {
  readFileContents,
  readFileContentsWithPatch,
  readUpdatedFileBlocks,
} from '#operations/read-file-contents';
import { BLOCK_SIZE_BYTES, BlockHasher, decodeBlockHashTable } from '@prism/sync';
import { createHash } from 'node:crypto';
import { stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** Writes `bytes` to a new file and returns it with its size and modified time. */
async function writeTestFile(bytes: Buffer) {
  const file = path.join(await makeTempFolder('prism-file-contents-'), 'file.bin');
  await writeFile(file, bytes);
  const stats = await stat(file);
  return { expected: { modifiedTimeMs: stats.mtimeMs, sizeBytes: stats.size }, file };
}

function contentHashOf(bytes: Buffer): string {
  const hasher = new BlockHasher();
  hasher.update(bytes);
  return hasher.finish().contentHash;
}

const { signal } = new AbortController();

describe('reading a file’s contents', () => {
  it('hashes a small file whole, with no block table', async () => {
    const bytes = Buffer.from('a photo’s bytes');
    const { expected, file } = await writeTestFile(bytes);
    expect(await readFileContents({ expected, file, signal })).toEqual({
      blockTable: null,
      contentHash: contentHashOf(bytes),
      modifiedMs: expected.modifiedTimeMs,
      sizeBytes: bytes.length,
    });
  });

  it('keeps an encoded block table for a file over the block-table threshold', async () => {
    const bytes = Buffer.alloc(300, 7);
    const { expected, file } = await writeTestFile(bytes);
    const contents = await readFileContents({
      blockTableMinBytes: 256,
      expected,
      file,
      signal,
    });
    expect(contents?.contentHash).toBe(contentHashOf(bytes));
    const table = decodeBlockHashTable(contents?.blockTable ?? new Uint8Array());
    expect(table).toMatchObject({ kind: 'valid', table: { fileSizeBytes: bytes.length } });
  });

  it('reads nothing of a file that isn’t as expected, or isn’t there', async () => {
    const { expected, file } = await writeTestFile(Buffer.from('abc'));
    const changed = { ...expected, sizeBytes: 4 };
    expect(await readFileContents({ expected: changed, file, signal })).toBeNull();
    const gone = path.join(path.dirname(file), 'gone.bin');
    expect(await readFileContents({ expected, file: gone, signal })).toBeNull();
  });

  it('builds an exact patch alongside the content hash', async () => {
    const bytes = Buffer.from('0123456789abcdef');
    const { expected, file } = await writeTestFile(bytes);
    const result = await readFileContentsWithPatch({
      expected,
      file,
      signal,
      sizeBeforeBytes: bytes.length,
      spans: [{ length: 4, offset: 6 }],
    });
    expect(result?.contents.contentHash).toBe(contentHashOf(bytes));
    expect(result?.patch).toEqual({
      ranges: [
        {
          hash: `sha256:${createHash('sha256').update(bytes.subarray(6, 10)).digest('hex')}`,
          length: 4,
          offset: 6,
        },
      ],
      sizeAfterBytes: bytes.length,
      sizeBeforeBytes: bytes.length,
    });
  });

  it('updates only touched blocks on a multi-block file and matches a full re-hash', async () => {
    const blockSizing = { blockSizeBytes: 64, blockTableMinBytes: 256 };
    const original = Buffer.alloc(272, 3);
    const { expected: beforeExpected, file } = await writeTestFile(original);
    const beforeContents = await readFileContents({
      ...blockSizing,
      expected: beforeExpected,
      file,
      signal,
    });
    expect(beforeContents?.blockTable).not.toBeNull();
    if (!beforeContents?.blockTable) {
      return;
    }

    // Mutate bytes in block 0 and append 16 bytes past the end (in block 4).
    const appended = Buffer.alloc(16, 9);
    const updated = Buffer.concat([original, appended]);
    Buffer.from('RATED').copy(updated, 12);
    await writeFile(file, updated);
    const afterStats = await stat(file);
    const afterExpected = { modifiedTimeMs: afterStats.mtimeMs, sizeBytes: afterStats.size };

    const result = await readUpdatedFileBlocks({
      ...blockSizing,
      beforeTable: {
        blockHashes: beforeContents.blockTable,
        fileSizeBytes: original.length,
      },
      expected: afterExpected,
      file,
      signal,
      spans: [
        { length: 5, offset: 12 },
        { length: 16, offset: original.length },
      ],
    });
    const full = await readFileContents({
      ...blockSizing,
      expected: afterExpected,
      file,
      signal,
    });
    expect(result?.contents.contentHash).toBe(full?.contentHash);
    expect(result?.contents.blockTable).toEqual(full?.blockTable);
    expect(result?.patch.ranges).toHaveLength(2);
    expect(result?.patch.sizeBeforeBytes).toBe(original.length);
    expect(result?.patch.sizeAfterBytes).toBe(updated.length);
    expect(BLOCK_SIZE_BYTES).toBe(4 * 1024 * 1024);
  });
});
