import { makeTempFolder } from '#notes/uploads/__tests__/upload-temp';
import { readFileContents, readFileContentsWithPatch } from '#operations/read-file-contents';
import { BlockHasher } from '@prism/sync';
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
});
