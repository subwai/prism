import { closeHostDatabase, openHostDatabase } from '#database/open';
import { hashOfBytes, makeBytes, makeTempFolder } from '#notes/uploads/__tests__/upload-temp';
import { FileHashCache } from '#notes/uploads/file-hash-cache';
import { open, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

/** A whole second, which `utimes` sets exactly, unlike the fractions a disk's own times have. */
const SET_TIME_SECONDS = 1_700_000_000;

/** Rewrites `file`'s bytes in place with others of the same length, keeping its set times. */
async function rewriteKeepingTimes(file: string, bytes: Buffer): Promise<void> {
  const handle = await open(file, 'r+');
  await handle.write(bytes, 0, bytes.byteLength, 0);
  await handle.close();
  await utimes(file, SET_TIME_SECONDS, SET_TIME_SECONDS);
}

test('keeps a file’s hash across a restart, and reads the file again once it changes', async () => {
  const folder = await makeTempFolder();
  const databaseFile = path.join(folder, 'host.db');
  const file = path.join(folder, 'IMG_1.jpg');
  const original = makeBytes(200_000, 1);
  await writeFile(file, original);
  await utimes(file, SET_TIME_SECONDS, SET_TIME_SECONDS);

  const firstDb = openHostDatabase(databaseFile);
  expect(await new FileHashCache(firstDb).hashOf(file)).toBe(hashOfBytes(original));
  closeHostDatabase(firstDb);

  // Other bytes under the same ID, size and modified time: a cache that read the file again
  // would see them, so the old hash shows the kept one was used.
  await rewriteKeepingTimes(file, makeBytes(200_000, 2));
  const db = openHostDatabase(databaseFile);
  try {
    const cache = new FileHashCache(db);
    expect(await cache.hashOf(file)).toBe(hashOfBytes(original));

    await utimes(file, SET_TIME_SECONDS + 5, SET_TIME_SECONDS + 5);
    expect(await cache.hashOf(file)).toBe(hashOfBytes(makeBytes(200_000, 2)));

    const longer = makeBytes(200_001, 3);
    await writeFile(file, longer);
    expect(await cache.hashOf(file)).toBe(hashOfBytes(longer));
  } finally {
    closeHostDatabase(db);
  }
});

test('remembers a hash it is given, without reading the file', async () => {
  const folder = await makeTempFolder();
  const file = path.join(folder, 'clip.mov');
  await writeFile(file, makeBytes(1000));
  const db = openHostDatabase(':memory:');
  try {
    const cache = new FileHashCache(db);
    await cache.remember(file, 'sha256:given');
    expect(await cache.hashOf(file)).toBe('sha256:given');
  } finally {
    closeHostDatabase(db);
  }
});
