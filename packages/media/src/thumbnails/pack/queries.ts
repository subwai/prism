import type { PackIndex } from '#thumbnails/pack/open';
import { packedThumbnails, packs } from '#thumbnails/pack/schema';
import { eq, sql } from 'drizzle-orm';

/**
 * The packed thumbnail index's data layer: each function runs one query and returns plain values.
 * Every query that searches or sorts by a secondary index names it with `INDEXED BY`.
 */

/** Where one live thumbnail sits inside its pack file. */
export interface PackedEntry {
  key: string;
  packId: number;
  offset: number;
  length: number;
}

/** One pack file's tracked state in SQLite. */
export interface PackRecord {
  id: number;
  byteLength: number;
  liveBytes: number;
  liveCount: number;
  sealed: number;
}

/** Aggregate statistics across the packed thumbnail store. */
export interface PackedThumbnailStats {
  /** Number of live thumbnails currently stored. */
  count: number;
  /** Bytes occupied by live thumbnails across all pack files. */
  liveBytes: number;
  /** Total committed bytes across all pack files (live plus dead bytes awaiting compaction). */
  totalBytes: number;
  /** Number of pack files tracked by the store. */
  packCount: number;
}

/** Runs `write` in one transaction that acquires SQLite's write lock up front. */
export function transaction(db: PackIndex, write: () => void): void {
  db.transaction(write, { behavior: 'immediate' });
}

/** Finds where thumbnail `key` sits in its pack file, or `undefined` if absent. */
export function findPackedThumbnail(db: PackIndex, key: string): PackedEntry | undefined {
  return db
    .select({
      key: packedThumbnails.key,
      length: packedThumbnails.length,
      offset: packedThumbnails.offset,
      packId: packedThumbnails.packId,
    })
    .from(packedThumbnails)
    .where(eq(packedThumbnails.key, key))
    .get();
}

/** Whether thumbnail `key` is indexed in the store. */
export function hasPackedThumbnail(db: PackIndex, key: string): boolean {
  return (
    db
      .select({ key: packedThumbnails.key })
      .from(packedThumbnails)
      .where(eq(packedThumbnails.key, key))
      .get() !== undefined
  );
}

/** Records or replaces thumbnail `key`'s pack location; triggers update pack live totals. */
export function recordPackedThumbnail(db: PackIndex, entry: PackedEntry): void {
  db.insert(packedThumbnails)
    .values(entry)
    .onConflictDoUpdate({
      set: {
        length: sql`excluded.length`,
        offset: sql`excluded.offset`,
        packId: sql`excluded.pack_id`,
      },
      target: packedThumbnails.key,
    })
    .run();
}

/** Moves an existing thumbnail to a new pack and offset during compaction. */
export function relocatePackedThumbnail(
  db: PackIndex,
  key: string,
  packId: number,
  offset: number,
): void {
  db.update(packedThumbnails).set({ offset, packId }).where(eq(packedThumbnails.key, key)).run();
}

/** Removes thumbnail `key` from the index; returns whether a row was removed. */
export function deletePackedThumbnail(db: PackIndex, key: string): boolean {
  const result = db.delete(packedThumbnails).where(eq(packedThumbnails.key, key)).run();
  return Number(result.changes) > 0;
}

/**
 * Up to `limit` live thumbnails remaining in `packId`, ordered by offset so compaction reads the
 * pack file sequentially. Uses `packed_thumbnails_pack`.
 */
export function entriesInPack(db: PackIndex, packId: number, limit: number): PackedEntry[] {
  return db.all<PackedEntry>(sql`
    SELECT ${packedThumbnails.key} AS key,
           ${packedThumbnails.packId} AS packId,
           ${packedThumbnails.offset} AS offset,
           ${packedThumbnails.length} AS length
    FROM ${packedThumbnails} INDEXED BY packed_thumbnails_pack
    WHERE ${packedThumbnails.packId} = ${packId}
    ORDER BY ${packedThumbnails.offset}
    LIMIT ${limit}`);
}

/** The active unsealed pack accepting appends, or `undefined` if none exists yet. */
export function activePack(db: PackIndex): PackRecord | undefined {
  return db.get<PackRecord>(sql`
    SELECT ${packs.id} AS id,
           ${packs.byteLength} AS byteLength,
           ${packs.liveBytes} AS liveBytes,
           ${packs.liveCount} AS liveCount,
           ${packs.sealed} AS sealed
    FROM ${packs} INDEXED BY packs_sealed
    WHERE ${packs.sealed} = 0
    ORDER BY ${packs.id} DESC
    LIMIT 1`);
}

/** Every pack tracked by the store, oldest first. */
export function listPacks(db: PackIndex): PackRecord[] {
  return db
    .select({
      byteLength: packs.byteLength,
      id: packs.id,
      liveBytes: packs.liveBytes,
      liveCount: packs.liveCount,
      sealed: packs.sealed,
    })
    .from(packs)
    .orderBy(packs.id)
    .all();
}

/** The next unused monotonic pack ID. */
export function nextPackId(db: PackIndex): number {
  const row = db.get<{ nextId: number }>(sql`
    SELECT coalesce(max(${packs.id}), 0) + 1 AS nextId FROM ${packs}`);
  return row?.nextId ?? 1;
}

/** Inserts a new empty, unsealed pack record. */
export function createPack(db: PackIndex, id: number): void {
  db.insert(packs).values({ byteLength: 0, id, liveBytes: 0, liveCount: 0, sealed: 0 }).run();
}

/** Advances pack `id`'s committed byte length after an append. */
export function setPackByteLength(db: PackIndex, id: number, byteLength: number): void {
  db.update(packs).set({ byteLength }).where(eq(packs.id, id)).run();
}

/** Marks pack `id` sealed so future writes rotate to a new pack. */
export function sealPack(db: PackIndex, id: number): void {
  db.update(packs).set({ sealed: 1 }).where(eq(packs.id, id)).run();
}

/** Deletes pack `id`'s record once it has no live thumbnails left. */
export function deletePack(db: PackIndex, id: number): void {
  db.delete(packs).where(eq(packs.id, id)).run();
}

/** Store-wide counts and byte totals, summed from the small `packs` table rather than thumbnails. */
export function packStats(db: PackIndex): PackedThumbnailStats {
  const row = db.get<PackedThumbnailStats>(sql`
    SELECT coalesce(sum(${packs.liveCount}), 0) AS count,
           coalesce(sum(${packs.liveBytes}), 0) AS liveBytes,
           coalesce(sum(${packs.byteLength}), 0) AS totalBytes,
           count(*) AS packCount
    FROM ${packs}`);
  return row ?? { count: 0, liveBytes: 0, packCount: 0, totalBytes: 0 };
}
