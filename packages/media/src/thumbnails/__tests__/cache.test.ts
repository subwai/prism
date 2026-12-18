import {
  clearedDirectory,
  clearThumbnailCache,
  hasThumbnail,
  pruneThumbnails,
  type ThumbnailCache,
  thumbnailCache,
  thumbnailFile,
  topLevelThumbnailFile,
} from '#thumbnails/cache';
import { upkeepThumbnailCache } from '#thumbnails/cache-upkeep';
import {
  indexedBytes,
  isRebuilt,
  leastRecentlyUsed,
  recordThumbnail,
} from '#thumbnails/thumbnail-index/queries';
import { closeThumbnailCache, markUsed } from '#thumbnails/thumbnail-uses';
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'thumbnail-cache-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return path.join(root, 'thumbnails');
}

/** A key that starts with `prefix`. */
function keyOf(prefix: string) {
  return prefix.padEnd(64, '0');
}

/** Writes a thumbnail of `bytes` bytes to `file`, last changed at `modifiedMs`. */
async function put(file: string, bytes: number, modifiedMs = Date.now()) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, 'x'.repeat(bytes));
  const time = new Date(modifiedMs);
  await utimes(file, time, time);
}

async function exists(file: string) {
  return Boolean(await stat(file).catch(() => null));
}

/** Every key the index has, used longest ago first. */
function indexed(cache: ThumbnailCache) {
  return leastRecentlyUsed(cache.index, 1000).map((thumbnail) => thumbnail.key);
}

test('pruning removes the thumbnails used longest ago, as the index says, down to the budget', async () => {
  const cache = thumbnailCache(await fixture(), 25);
  await upkeepThumbnailCache(cache);
  const oldest = keyOf('a1');
  const old = keyOf('b2');
  const used = keyOf('c3');
  const newest = keyOf('d4');
  for (const [at, key] of [oldest, old, used, newest].entries()) {
    await put(thumbnailFile(cache.directory, key), 10);
    recordThumbnail(cache.index, { key, size: 10, usedMs: 1000 + at });
  }
  // Shown since, so it counts as used now.
  await hasThumbnail(cache, used);
  // Removed behind the index's back, which only means it is pruned first.
  const gone = keyOf('0f');
  recordThumbnail(cache.index, { key: gone, size: 10, usedMs: 0 });
  // In a subfolder but not in the index: pruning never reads the subfolders, so it stays.
  const unindexed = keyOf('e5');
  await put(thumbnailFile(cache.directory, unindexed), 10);

  await pruneThumbnails(cache);

  expect(indexed(cache)).toEqual([newest, used]);
  expect(indexedBytes(cache.index)).toBe(20);
  for (const [key, kept] of [
    [oldest, false],
    [old, false],
    [newest, true],
    [used, true],
    [unindexed, true],
  ] as const) {
    expect(await exists(thumbnailFile(cache.directory, key))).toBe(kept);
  }
});

test('a thumbnail kept as earlier versions kept it is found, and moved into its subfolder', async () => {
  const cache = thumbnailCache(await fixture());
  const shown = keyOf('ab');
  const waiting = keyOf('cd');
  await put(topLevelThumbnailFile(cache.directory, shown), 10);
  await put(topLevelThumbnailFile(cache.directory, waiting), 20, 5000);

  await expect(hasThumbnail(cache, shown)).resolves.toBe(true);
  expect(await exists(thumbnailFile(cache.directory, shown))).toBe(true);
  expect(await exists(topLevelThumbnailFile(cache.directory, shown))).toBe(false);

  await upkeepThumbnailCache(cache);
  expect(await exists(thumbnailFile(cache.directory, waiting))).toBe(true);
  expect(await exists(topLevelThumbnailFile(cache.directory, waiting))).toBe(false);
  expect(cache.mayHaveTopLevelThumbnails).toBe(false);
  // Its file time stands for when it was last used.
  expect(leastRecentlyUsed(cache.index, 1)).toEqual([{ key: waiting, size: 20, usedMs: 5000 }]);
});

test('an index that was lost or cannot be read is made again from the folder', async () => {
  const directory = await fixture();
  const key = keyOf('12');
  await put(thumbnailFile(directory, key), 10, 7000);
  await mkdir(path.dirname(directory), { recursive: true });
  await writeFile(`${directory}.db`, 'not a database');

  const cache = thumbnailCache(directory, 0);
  expect(isRebuilt(cache.index)).toBe(false);
  // Until it is made again, the index may lack thumbnails, so pruning leaves them be.
  await pruneThumbnails(cache);
  expect(await exists(thumbnailFile(directory, key))).toBe(true);

  await upkeepThumbnailCache(cache);
  expect(leastRecentlyUsed(cache.index, 10)).toEqual([{ key, size: 10, usedMs: 7000 }]);
  await pruneThumbnails(cache);
  expect(await exists(thumbnailFile(directory, key))).toBe(false);
  expect(indexed(cache)).toEqual([]);
});

test('a thumbnail shown without a look at its file is marked used only if the index has it', async () => {
  const cache = thumbnailCache(await fixture(), 10);
  await upkeepThumbnailCache(cache);
  const first = keyOf('01');
  const second = keyOf('02');
  for (const [at, key] of [first, second].entries()) {
    await put(thumbnailFile(cache.directory, key), 10);
    recordThumbnail(cache.index, { key, size: 10, usedMs: at });
  }
  markUsed(cache, first);
  markUsed(cache, keyOf('ff'));
  await pruneThumbnails(cache);
  expect(indexed(cache)).toEqual([first]);
});

// Thumbnails go on being made while the cache is cleared, so files land in folders being deleted.
test('clearing the cache deletes and forgets every thumbnail, while new ones are still being written', async () => {
  const cache = thumbnailCache(await fixture());
  const buckets = 32;
  const keys = Array.from({ length: buckets }, (_unused, at) =>
    keyOf(at.toString(16).padStart(2, '0')),
  );
  await Promise.all(keys.map((key) => put(thumbnailFile(cache.directory, key), 10)));
  cache.index.$client.exec('BEGIN');
  try {
    for (const [at, key] of keys.entries()) {
      recordThumbnail(cache.index, { key, size: 10, usedMs: at });
    }
    cache.index.$client.exec('COMMIT');
  } catch (error) {
    cache.index.$client.exec('ROLLBACK');
    throw error;
  }
  const cleared = new AbortController();
  const writing = (async () => {
    for (let at = 0; !cleared.signal.aborted; at += 1) {
      const file = thumbnailFile(cache.directory, keys[at % buckets] ?? keys[0] ?? '');
      // A write can lose its folder to the clearing, as the app's own writes can.
      await mkdir(path.dirname(file), { recursive: true })
        .then(() => writeFile(file, 'x'))
        .catch(() => null);
    }
  })();

  await clearThumbnailCache(cache).finally(() => cleared.abort());
  await writing;

  expect(indexed(cache)).toEqual([]);
  expect(await exists(clearedDirectory(cache))).toBe(false);
});

test('closing a cache saves the uses still waiting, then closes its index', async () => {
  const directory = await fixture();
  const cache = thumbnailCache(directory);
  markUsed(cache, keyOf('aa'), 10);

  closeThumbnailCache(cache);

  expect(cache.saveTimer).toBeUndefined();
  expect(cache.index.$client.isOpen).toBe(false);
  const reopened = thumbnailCache(directory);
  onTestFinished(() => closeThumbnailCache(reopened));
  expect(indexedBytes(reopened.index)).toBe(10);
});
