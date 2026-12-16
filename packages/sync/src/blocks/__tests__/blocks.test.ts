import {
  BLOCK_SIZE_BYTES,
  BlockHasher,
  type BlockHashTable,
  checkPatchRanges,
  contentHashOfTable,
  countBlocks,
  decodeBlockHashTable,
  encodeBlockHashTable,
  FilePatchSchema,
  findChangedBlocks,
  hasBlockHashTable,
  MAX_PATCH_RANGES,
  measurePatchBody,
  planBlockPatch,
} from '#blocks';
import { createHash } from 'node:crypto';
import { safeParse } from 'valibot';
import { describe, expect, it } from 'vitest';

/** A file of `sizeBytes` whose every block holds different bytes. */
function makeFile(sizeBytes: number): Buffer {
  const file = Buffer.alloc(sizeBytes);
  for (let offset = 0; offset < sizeBytes; offset += 4096) {
    file.writeUInt32BE(offset, offset);
  }
  return file;
}

function hashInChunks(file: Uint8Array, chunkSize: number) {
  const hasher = new BlockHasher();
  for (let offset = 0; offset < file.length; offset += chunkSize) {
    hasher.update(file.subarray(offset, offset + chunkSize));
  }
  return hasher.finish();
}

function tableOf(file: Uint8Array): BlockHashTable {
  return hashInChunks(file, 1024 * 1024).table;
}

function sha256(bytes: Uint8Array): Buffer {
  return createHash('sha256').update(bytes).digest();
}

describe('BlockHasher', () => {
  const file = makeFile(2 * BLOCK_SIZE_BYTES + 1234);

  it('hashes each 4 MiB block, the last one short', () => {
    const { table } = hashInChunks(file, 64 * 1024);
    const expected = Buffer.concat([
      sha256(file.subarray(0, BLOCK_SIZE_BYTES)),
      sha256(file.subarray(BLOCK_SIZE_BYTES, 2 * BLOCK_SIZE_BYTES)),
      sha256(file.subarray(2 * BLOCK_SIZE_BYTES)),
    ]);
    expect(table.fileSizeBytes).toBe(file.length);
    expect(Buffer.from(table.blockHashes).equals(expected)).toBe(true);
  });

  it('gives the same table whatever size the chunks are', () => {
    const fromSmallChunks = hashInChunks(file, 1000);
    const fromOddChunks = hashInChunks(file, BLOCK_SIZE_BYTES + 7);
    const fromOneChunk = hashInChunks(file, file.length);
    expect(fromOddChunks.contentHash).toBe(fromSmallChunks.contentHash);
    expect(fromOneChunk.contentHash).toBe(fromSmallChunks.contentHash);
  });

  it('names the content hash by the SHA-256 of the block hashes', () => {
    const { contentHash, table } = hashInChunks(file, 1024 * 1024);
    const expected = createHash('sha256').update(table.blockHashes).digest('hex');
    expect(contentHash).toBe(`sha256-4mib-blocks:${expected}`);
    expect(contentHashOfTable(table)).toBe(contentHash);
  });

  it('gives an empty file no blocks', () => {
    const { table } = new BlockHasher().finish();
    expect(table.fileSizeBytes).toBe(0);
    expect(table.blockHashes).toHaveLength(0);
  });

  it('gives a file of exactly one block one hash', () => {
    const { table } = hashInChunks(makeFile(BLOCK_SIZE_BYTES), 4096);
    expect(table.blockHashes).toHaveLength(32);
  });

  it('refuses bytes after it finished', () => {
    const hasher = new BlockHasher();
    hasher.finish();
    expect(() => hasher.update(Buffer.from('late'))).toThrow();
  });
});

describe('block-hash table form', () => {
  const table = tableOf(makeFile(3 * BLOCK_SIZE_BYTES - 5));

  it('reads back what it wrote', () => {
    const decoded = decodeBlockHashTable(encodeBlockHashTable(table));
    expect(decoded.kind).toBe('valid');
    if (decoded.kind === 'valid') {
      expect(decoded.table.fileSizeBytes).toBe(table.fileSizeBytes);
      expect(Buffer.from(decoded.table.blockHashes).equals(table.blockHashes)).toBe(true);
    }
  });

  it('takes 14 bytes plus 32 per block', () => {
    expect(encodeBlockHashTable(table)).toHaveLength(14 + 3 * 32);
  });

  it('refuses bytes that are not a table', () => {
    expect(decodeBlockHashTable(Buffer.from('not a table at all')).kind).toBe('malformed');
    expect(decodeBlockHashTable(Buffer.alloc(3)).kind).toBe('malformed');
  });

  it('refuses a newer version rather than guessing', () => {
    const bytes = Buffer.from(encodeBlockHashTable(table));
    bytes.writeUInt16BE(2, 4);
    expect(decodeBlockHashTable(bytes)).toEqual({ formatVersion: 2, kind: 'unknown-version' });
  });

  it('refuses a table whose hash count does not fit its size', () => {
    const bytes = Buffer.from(encodeBlockHashTable(table));
    expect(decodeBlockHashTable(bytes.subarray(0, -32)).kind).toBe('malformed');
    expect(() =>
      encodeBlockHashTable({ blockHashes: table.blockHashes, fileSizeBytes: 1 }),
    ).toThrow();
  });

  it('keeps tables only for files over 16 MiB', () => {
    expect(hasBlockHashTable(16 * 1024 * 1024)).toBe(false);
    expect(hasBlockHashTable(16 * 1024 * 1024 + 1)).toBe(true);
    expect(countBlocks(0)).toBe(0);
    expect(countBlocks(BLOCK_SIZE_BYTES + 1)).toBe(2);
  });
});

describe('finding changed blocks', () => {
  const before = makeFile(3 * BLOCK_SIZE_BYTES);

  it('finds a block whose bytes changed', () => {
    const after = Buffer.from(before);
    after[BLOCK_SIZE_BYTES + 10] = 0xff;
    expect(findChangedBlocks({ after: tableOf(after), before: tableOf(before) })).toEqual([1]);
  });

  it('counts a grown last block and new blocks as changed', () => {
    const after = Buffer.concat([before, Buffer.alloc(BLOCK_SIZE_BYTES + 1, 7)]);
    expect(findChangedBlocks({ after: tableOf(after), before: tableOf(before) })).toEqual([3, 4]);
  });

  it('finds nothing when a file was only cut short at a block edge', () => {
    const after = before.subarray(0, 2 * BLOCK_SIZE_BYTES);
    expect(findChangedBlocks({ after: tableOf(after), before: tableOf(before) })).toEqual([]);
  });
});

describe('file patches', () => {
  const hash = `sha256:${'a'.repeat(64)}`;

  it('plans one range per changed block, hashed by that block', () => {
    const before = makeFile(3 * BLOCK_SIZE_BYTES);
    const after = Buffer.concat([before, Buffer.alloc(100, 1)]);
    after[5] = 0xff;
    const plan = planBlockPatch({ after: tableOf(after), before: tableOf(before) });
    expect(plan.kind).toBe('patch');
    if (plan.kind !== 'patch') {
      return;
    }
    const { patch } = plan;
    expect(patch.ranges.map((range) => [range.offset, range.length])).toEqual([
      [0, BLOCK_SIZE_BYTES],
      [3 * BLOCK_SIZE_BYTES, 100],
    ]);
    expect(patch.ranges[1]?.hash).toBe(
      `sha256:${sha256(after.subarray(3 * BLOCK_SIZE_BYTES)).toString('hex')}`,
    );
    expect(measurePatchBody(patch)).toBe(BLOCK_SIZE_BYTES + 100);
    expect(safeParse(FilePatchSchema, patch).success).toBe(true);
  });

  it('sends the whole file when more blocks changed than a patch holds', () => {
    const blockCount = MAX_PATCH_RANGES + 1;
    const before = {
      blockHashes: Buffer.alloc(blockCount * 32, 1),
      fileSizeBytes: blockCount * BLOCK_SIZE_BYTES,
    };
    const after = { ...before, blockHashes: Buffer.alloc(blockCount * 32, 2) };
    expect(planBlockPatch({ after, before })).toEqual({ kind: 'whole-file' });
  });

  it('accepts exact ranges from an edit that kept the length', () => {
    const patch = {
      ranges: [
        { hash, length: 12, offset: 100 },
        { hash, length: 4, offset: 112 },
      ],
      sizeAfterBytes: 2_000_000,
      sizeBeforeBytes: 2_000_000,
    };
    expect(checkPatchRanges(patch)).toBeNull();
  });

  it('accepts a patch that only cuts the file short', () => {
    expect(checkPatchRanges({ ranges: [], sizeAfterBytes: 10, sizeBeforeBytes: 20 })).toBeNull();
  });

  it.each([
    {
      name: 'overlapping ranges',
      patch: {
        ranges: [
          { hash, length: 10, offset: 0 },
          { hash, length: 10, offset: 5 },
        ],
        sizeAfterBytes: 100,
        sizeBeforeBytes: 100,
      },
    },
    {
      name: 'a range past the new size',
      patch: {
        ranges: [{ hash, length: 10, offset: 95 }],
        sizeAfterBytes: 100,
        sizeBeforeBytes: 100,
      },
    },
    {
      name: 'growth the ranges leave a hole in',
      patch: {
        ranges: [
          { hash, length: 10, offset: 100 },
          { hash, length: 10, offset: 120 },
        ],
        sizeAfterBytes: 130,
        sizeBeforeBytes: 100,
      },
    },
    {
      name: 'growth with no ranges',
      patch: { ranges: [], sizeAfterBytes: 101, sizeBeforeBytes: 100 },
    },
  ])('refuses $name', ({ patch }) => {
    expect(checkPatchRanges(patch)).not.toBeNull();
    expect(safeParse(FilePatchSchema, patch).success).toBe(false);
  });

  it('refuses a range longer than a block and unknown fields', () => {
    const tooLong = {
      ranges: [{ hash, length: BLOCK_SIZE_BYTES + 1, offset: 0 }],
      sizeAfterBytes: BLOCK_SIZE_BYTES + 1,
      sizeBeforeBytes: BLOCK_SIZE_BYTES + 1,
    };
    expect(safeParse(FilePatchSchema, tooLong).success).toBe(false);
    const extraField = { ranges: [], sizeAfterBytes: 1, sizeBeforeBytes: 1, wholeFile: true };
    expect(safeParse(FilePatchSchema, extraField).success).toBe(false);
  });
});
