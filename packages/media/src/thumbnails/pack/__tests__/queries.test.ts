import { openPackIndex, type PackIndex } from '#thumbnails/pack/open';
import {
  activePack,
  createPack,
  deletePack,
  deletePackedThumbnail,
  entriesInPack,
  findPackedThumbnail,
  hasPackedThumbnail,
  packStats,
  recordPackedThumbnail,
  relocatePackedThumbnail,
  sealPack,
  setPackByteLength,
} from '#thumbnails/pack/queries';
import { NewerDatabaseError } from '@prism/shared/sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

function explainPlans(db: PackIndex): string[] {
  const plans: string[] = [];
  const database = db.$client;
  const prepare = database.prepare.bind(database);
  vi.spyOn(database, 'prepare').mockImplementation((text) => {
    plans.push(
      prepare(`EXPLAIN QUERY PLAN ${text}`)
        .all()
        .map((row) => String(row.detail))
        .join('\n'),
    );
    return prepare(text);
  });
  return plans;
}

function summedLive(db: PackIndex): { count: number; liveBytes: number } {
  const row = db.$client
    .prepare(
      'SELECT count(*) AS count, coalesce(sum(length), 0) AS liveBytes FROM packed_thumbnails',
    )
    .get() as { count: number; liveBytes: number };
  return { count: Number(row.count), liveBytes: Number(row.liveBytes) };
}

test('compaction scans entries in pack order through packed_thumbnails_pack', () => {
  const db = openPackIndex(':memory:');
  onTestFinished(() => db.$client.close());
  createPack(db, 1);
  recordPackedThumbnail(db, { key: 'second', length: 20, offset: 100, packId: 1 });
  recordPackedThumbnail(db, { key: 'first', length: 10, offset: 0, packId: 1 });
  recordPackedThumbnail(db, { key: 'third', length: 30, offset: 200, packId: 1 });

  const plans = explainPlans(db);
  const rows = entriesInPack(db, 1, 2);

  expect(rows.map((row) => row.key)).toEqual(['first', 'second']);
  expect(plans.join('\n')).toMatch(/SEARCH packed_thumbnails USING INDEX packed_thumbnails_pack/u);
  expect(plans.join('\n')).not.toMatch(/USE TEMP B-TREE/u);
});

test('active pack lookup uses packs_sealed and key lookups use the primary key', () => {
  const db = openPackIndex(':memory:');
  onTestFinished(() => db.$client.close());
  createPack(db, 1);
  sealPack(db, 1);
  createPack(db, 2);
  recordPackedThumbnail(db, { key: 'thumb-1', length: 42, offset: 0, packId: 2 });

  const plans = explainPlans(db);
  expect(activePack(db)?.id).toBe(2);
  expect(findPackedThumbnail(db, 'thumb-1')).toEqual({
    key: 'thumb-1',
    length: 42,
    offset: 0,
    packId: 2,
  });
  expect(hasPackedThumbnail(db, 'thumb-1')).toBe(true);

  const combined = plans.join('\n');
  expect(combined).toMatch(/SEARCH packs USING INDEX packs_sealed/u);
  expect(combined).toMatch(/SEARCH packed_thumbnails USING PRIMARY KEY/u);
});

test('triggers keep pack live_bytes and live_count accurate across inserts, updates, relocations, and deletes', () => {
  const db = openPackIndex(':memory:');
  onTestFinished(() => db.$client.close());
  createPack(db, 1);
  createPack(db, 2);

  recordPackedThumbnail(db, { key: 'a', length: 100, offset: 0, packId: 1 });
  recordPackedThumbnail(db, { key: 'b', length: 50, offset: 100, packId: 1 });
  setPackByteLength(db, 1, 150);

  // Overwrite 'a' with a new size in the same pack.
  recordPackedThumbnail(db, { key: 'a', length: 80, offset: 150, packId: 1 });
  setPackByteLength(db, 1, 230);
  expect(packStats(db)).toEqual({ count: 2, liveBytes: 130, packCount: 2, totalBytes: 230 });
  expect(summedLive(db)).toEqual({ count: 2, liveBytes: 130 });

  // Relocate 'b' into pack 2.
  relocatePackedThumbnail(db, 'b', 2, 0);
  setPackByteLength(db, 2, 50);
  expect(packStats(db)).toEqual({ count: 2, liveBytes: 130, packCount: 2, totalBytes: 280 });
  expect(summedLive(db)).toEqual({ count: 2, liveBytes: 130 });

  // Delete 'a' and remove now-empty pack 1.
  expect(deletePackedThumbnail(db, 'a')).toBe(true);
  expect(deletePackedThumbnail(db, 'missing')).toBe(false);
  deletePack(db, 1);
  expect(packStats(db)).toEqual({ count: 1, liveBytes: 50, packCount: 1, totalBytes: 50 });
  expect(summedLive(db)).toEqual({ count: 1, liveBytes: 50 });
});

test('opening an index with unknown future migrations throws NewerDatabaseError without deleting it', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'pack-index-newer-'));
  onTestFinished(() => rm(folder, { force: true, recursive: true }));
  const file = path.join(folder, 'pack-index.db');

  const initial = openPackIndex(file);
  initial.$client
    .prepare(
      "INSERT INTO __drizzle_migrations (hash, created_at, name) VALUES ('future', 9999999999999, '20990101000000_future')",
    )
    .run();
  initial.$client.close();

  expect(() => openPackIndex(file)).toThrow(NewerDatabaseError);
});
