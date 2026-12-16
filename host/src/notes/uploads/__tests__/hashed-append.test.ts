import {
  expectSameBytes,
  hashOfBytes,
  makeBytes,
  makeTempFolder,
  streamOf,
} from '#notes/uploads/__tests__/upload-temp';
import { contentHashOf, createContentHasher } from '#notes/uploads/content-hash';
import { appendHashed, type HashedLength } from '#notes/uploads/hashed-append';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

function emptyHash(): HashedLength {
  return { byteCount: 0, hasher: createContentHasher() };
}

test('appends a stream and hashes what it wrote, across two streams', async () => {
  const file = path.join(await makeTempFolder(), 'upload.part');
  const bytes = makeBytes(100_000);
  const hashed = emptyHash();
  await appendHashed({
    body: streamOf(bytes.subarray(0, 40_000)),
    file,
    hashed,
    maxBytes: 100_000,
  });
  await appendHashed({ body: streamOf(bytes.subarray(40_000)), file, hashed, maxBytes: 100_000 });
  expect(hashed.byteCount).toBe(100_000);
  expect(contentHashOf(hashed.hasher)).toBe(hashOfBytes(bytes));
  expectSameBytes(await readFile(file), bytes);
});

test('keeps the file and its hash matching when the stream fails midway', async () => {
  const file = path.join(await makeTempFolder(), 'upload.part');
  const bytes = makeBytes(100_000);
  const hashed = emptyHash();
  await expect(
    appendHashed({
      body: streamOf(bytes, { chunkSize: 10_000, failAfterChunks: 3 }),
      file,
      hashed,
      maxBytes: 100_000,
    }),
  ).rejects.toThrow('The connection dropped.');
  expect(hashed.byteCount).toBe(30_000);
  expect(await readFile(file)).toEqual(bytes.subarray(0, 30_000));
});

test('stops before a stream passes the most bytes allowed', async () => {
  const file = path.join(await makeTempFolder(), 'upload.part');
  const hashed = emptyHash();
  const result = await appendHashed({
    body: streamOf(makeBytes(50_000), { chunkSize: 10_000 }),
    file,
    hashed,
    maxBytes: 25_000,
  });
  expect(result).toEqual({ kind: 'too-many-bytes' });
  expect(hashed.byteCount).toBe(20_000);
  expect((await readFile(file)).byteLength).toBe(20_000);
});
