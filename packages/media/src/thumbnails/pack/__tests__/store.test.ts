import { openPackedThumbnailStore } from '#thumbnails/pack/open-store';
import { packFilePath } from '#thumbnails/pack/pack-files';
import { appendFile, mkdtemp, readdir, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

async function tempDirectory(prefix = 'packed-thumbnails-') {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  onTestFinished(() => rm(dir, { force: true, recursive: true }));
  return dir;
}

function bytesOf(fill: number, length: number): Uint8Array {
  const data = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) {
    data[index] = (fill + index) % 256;
  }
  return data;
}

test('puts, reads, overwrites, deletes, and persists thumbnails across reopen', async () => {
  const dir = await tempDirectory();
  const store = await openPackedThumbnailStore(dir);
  onTestFinished(() => store.close());

  const first = bytesOf(1, 128);
  const second = bytesOf(77, 256);
  const replacement = bytesOf(200, 64);

  expect(store.has('k1')).toBe(false);
  expect(await store.get('k1')).toBeUndefined();
  expect(store.stats()).toEqual({ count: 0, liveBytes: 0, packCount: 0, totalBytes: 0 });

  await store.put('k1', first);
  await store.put('k2', second);
  expect(store.has('k1')).toBe(true);
  expect(await store.get('k1')).toEqual(first);
  expect(await store.get('k2')).toEqual(second);
  expect(store.stats()).toEqual({ count: 2, liveBytes: 384, packCount: 1, totalBytes: 384 });

  // Overwriting appends the new version and marks the old slice dead.
  await store.put('k1', replacement);
  expect(await store.get('k1')).toEqual(replacement);
  expect(store.stats()).toEqual({ count: 2, liveBytes: 320, packCount: 1, totalBytes: 448 });

  expect(await store.delete('k2')).toBe(true);
  expect(await store.delete('k2')).toBe(false);
  expect(store.has('k2')).toBe(false);
  expect(await store.get('k2')).toBeUndefined();
  expect(store.stats()).toEqual({ count: 1, liveBytes: 64, packCount: 1, totalBytes: 448 });

  await store.close();

  // Reopening preserves everything and appends cleanly after the committed length.
  const reopened = await openPackedThumbnailStore(dir);
  onTestFinished(() => reopened.close());
  expect(reopened.stats()).toEqual({ count: 1, liveBytes: 64, packCount: 1, totalBytes: 448 });
  expect(await reopened.get('k1')).toEqual(replacement);

  const third = bytesOf(33, 90);
  await reopened.put('k3', third);
  expect(await reopened.get('k3')).toEqual(third);
  expect(await reopened.get('k1')).toEqual(replacement);
});

test('clearing deletes every thumbnail and pack file, and the store keeps working', async () => {
  const dir = await tempDirectory();
  const store = await openPackedThumbnailStore(dir, { maxPackBytes: 200 });
  for (const key of ['a', 'b', 'c']) {
    await store.put(key, bytesOf(1, 120));
  }
  // A read under way as the store is cleared ends before its file goes, and a write waits.
  const read = store.get('a');
  const cleared = store.clear();
  const written = store.put('later', bytesOf(9, 50));
  expect(await read).toEqual(bytesOf(1, 120));
  await Promise.all([cleared, written]);

  expect(store.has('a')).toBe(false);
  expect(await store.get('b')).toBeUndefined();
  expect(await store.get('later')).toEqual(bytesOf(9, 50));
  expect(store.stats()).toEqual({ count: 1, liveBytes: 50, packCount: 1, totalBytes: 50 });
  expect((await readdir(dir)).filter((name) => name.endsWith('.pack'))).toHaveLength(1);

  await store.close();
  const reopened = await openPackedThumbnailStore(dir);
  onTestFinished(() => reopened.close());
  expect(await reopened.get('later')).toEqual(bytesOf(9, 50));
});

test('rotates to new pack files at maxPackBytes and handles oversized single entries', async () => {
  const dir = await tempDirectory();
  const store = await openPackedThumbnailStore(dir, { maxPackBytes: 200 });
  onTestFinished(() => store.close());

  const payloads = new Map<string, Uint8Array>([
    ['a', bytesOf(1, 120)],
    ['b', bytesOf(2, 120)],
    ['c', bytesOf(3, 80)],
    // Larger than maxPackBytes: lands in its own fresh pack instead of looping.
    ['huge', bytesOf(4, 350)],
    ['d', bytesOf(5, 50)],
  ]);

  for (const [key, data] of payloads) {
    await store.put(key, data);
  }

  expect(store.stats().packCount).toBe(4);
  expect(store.stats().count).toBe(5);
  for (const [key, expected] of payloads) {
    expect(await store.get(key)).toEqual(expected);
  }
});

test('recovers cleanly from partial uncommitted appends and orphan pack files on open', async () => {
  const dir = await tempDirectory();
  const store = await openPackedThumbnailStore(dir, { maxPackBytes: 1024 });

  const one = bytesOf(10, 100);
  const two = bytesOf(20, 150);
  await store.put('one', one);
  await store.put('two', two);
  await store.close();

  // Simulate a crash mid-append: trailing uncommitted bytes in pack 1 plus an orphan pack 99.
  const packOne = packFilePath(dir, 1);
  const orphanPack = packFilePath(dir, 99);
  await appendFile(packOne, bytesOf(0xff, 73));
  await writeFile(orphanPack, bytesOf(0xaa, 50));
  expect((await stat(packOne)).size).toBe(323);

  const recovered = await openPackedThumbnailStore(dir, { maxPackBytes: 1024 });
  onTestFinished(() => recovered.close());

  // Uncommitted tail was truncated back to 250 and orphan pack was removed.
  expect((await stat(packOne)).size).toBe(250);
  expect(await readdir(dir)).not.toContain(path.basename(orphanPack));
  expect(await recovered.get('one')).toEqual(one);
  expect(await recovered.get('two')).toEqual(two);

  // Subsequent writes land directly at offset 250 without corruption.
  const three = bytesOf(30, 80);
  await recovered.put('three', three);
  expect((await stat(packOne)).size).toBe(330);
  expect(await recovered.get('three')).toEqual(three);
  expect(await recovered.get('one')).toEqual(one);
  expect(await recovered.get('two')).toEqual(two);
});

test('compacts packs with high dead-byte ratio, drops empty packs, and leaves healthy packs alone', async () => {
  const dir = await tempDirectory();
  const store = await openPackedThumbnailStore(dir, { maxPackBytes: 250 });
  onTestFinished(() => store.close());

  // Pack 1: 3 x 80 = 240 bytes -> delete 2 (67% dead) -> compacted.
  await store.put('p1-a', bytesOf(1, 80));
  await store.put('p1-b', bytesOf(2, 80));
  await store.put('p1-c', bytesOf(3, 80));
  // Pack 2: 3 x 80 = 240 bytes -> keep all (0% dead) -> untouched.
  await store.put('p2-a', bytesOf(4, 80));
  await store.put('p2-b', bytesOf(5, 80));
  await store.put('p2-c', bytesOf(6, 80));
  // Pack 3: 2 x 80 = 160 bytes -> delete all (100% dead) -> dropped without moving entries.
  await store.put('p3-a', bytesOf(7, 80));
  await store.put('p3-b', bytesOf(8, 80));

  expect(store.stats().packCount).toBe(3);

  await store.delete('p1-a');
  await store.delete('p1-b');
  await store.delete('p3-a');
  await store.delete('p3-b');

  const result = await store.compact({ minDeadRatio: 0.5 });
  expect(result).toEqual({
    bytesReclaimed: 320,
    entriesMoved: 1,
    packsCompacted: 2,
  });

  // Pack 1 and Pack 3 files were deleted; Pack 2 stayed untouched; Pack 4 holds moved 'p1-c'.
  const packFiles = (await readdir(dir)).filter((name) => name.endsWith('.pack')).toSorted();
  expect(packFiles).toEqual(['000002.pack', '000004.pack']);
  expect(store.stats()).toEqual({ count: 4, liveBytes: 320, packCount: 2, totalBytes: 320 });

  expect(await store.get('p1-c')).toEqual(bytesOf(3, 80));
  expect(await store.get('p2-a')).toEqual(bytesOf(4, 80));
  expect(await store.get('p2-b')).toEqual(bytesOf(5, 80));
  expect(await store.get('p2-c')).toEqual(bytesOf(6, 80));
});

test('bounds open read handles via LRU without breaking concurrent reads across many packs', async () => {
  const dir = await tempDirectory();
  const store = await openPackedThumbnailStore(dir, { maxOpenPacks: 2, maxPackBytes: 100 });
  onTestFinished(() => store.close());

  const expected = new Map<string, Uint8Array>();
  for (let index = 0; index < 8; index += 1) {
    const key = `pack-key-${index}`;
    const payload = bytesOf(index * 17, 90);
    expected.set(key, payload);
    await store.put(key, payload);
  }
  expect(store.stats().packCount).toBe(8);

  // Fire many concurrent reads spanning 8 packs while only 2 read handles may stay cached.
  const entries = [...expected.entries()];
  const results = await Promise.all(
    Array.from({ length: 40 }, (_unused, turn) => {
      const pair = entries[turn % entries.length];
      if (!pair) {
        throw new Error('Missing expected entry');
      }
      return store.get(pair[0]).then((actual) => ({ actual, expected: pair[1] }));
    }),
  );

  for (const { actual, expected: want } of results) {
    expect(actual).toEqual(want);
  }
});

test('survives heavy concurrent multi-pack reads with maxOpenPacks: 1 without EBADF', async () => {
  const dir = await tempDirectory();
  const store = await openPackedThumbnailStore(dir, { maxOpenPacks: 1, maxPackBytes: 100 });
  onTestFinished(() => store.close());

  const expected = new Map<string, Uint8Array>();
  for (let index = 0; index < 6; index += 1) {
    const key = `stress-key-${index}`;
    const payload = bytesOf(index * 29, 95);
    expected.set(key, payload);
    await store.put(key, payload);
  }
  expect(store.stats().packCount).toBe(6);

  // Mix bursts of same-pack cold opens and cross-pack reads so every open races eviction.
  const entries = [...expected.entries()];
  const requests = Array.from({ length: 120 }, (_unused, turn) => {
    const pair = entries[Math.floor(turn / 3) % entries.length];
    if (!pair) {
      throw new Error('Missing expected entry');
    }
    return store.get(pair[0]).then((actual) => ({ actual, expected: pair[1] }));
  });

  const results = await Promise.all(requests);
  for (const { actual, expected: want } of results) {
    expect(actual).toEqual(want);
  }
});

test('serializes concurrent puts and supports zero-byte entries cleanly', async () => {
  const dir = await tempDirectory();
  const store = await openPackedThumbnailStore(dir, { maxPackBytes: 300 });
  onTestFinished(() => store.close());

  const items = Array.from({ length: 25 }, (_unused, index) => ({
    bytes: index === 0 || index === 1 ? new Uint8Array(0) : bytesOf(index, 40 + index),
    key: `concurrent-${index}`,
  }));

  await Promise.all(items.map((item) => store.put(item.key, item.bytes)));

  expect(store.stats().count).toBe(items.length);
  for (const item of items) {
    expect(await store.get(item.key)).toEqual(item.bytes);
  }
});

test('aborts compaction cleanly, detects truncated packs, and rejects operations after close', async () => {
  const dir = await tempDirectory();
  const store = await openPackedThumbnailStore(dir, { maxPackBytes: 200 });

  await store.put('keep', bytesOf(1, 80));
  await store.put('drop', bytesOf(2, 100));
  await store.delete('drop');

  const aborted = new AbortController();
  aborted.abort();
  await expect(store.compact({ signal: aborted.signal })).rejects.toThrow(/abort/iu);
  expect(await store.get('keep')).toEqual(bytesOf(1, 80));

  // Truncating a pack file below an indexed entry's slice raises an error rather than returning partial bytes.
  await truncate(packFilePath(dir, 1), 10);
  await expect(store.get('keep')).rejects.toThrow(/Unexpected end of thumbnail pack/u);

  await store.close();
  await store.close();
  expect(() => store.has('keep')).toThrow(/closed/u);
  expect(() => store.stats()).toThrow(/closed/u);
  await expect(store.get('keep')).rejects.toThrow(/closed/u);
  await expect(store.put('after', bytesOf(3, 10))).rejects.toThrow(/closed/u);
});
