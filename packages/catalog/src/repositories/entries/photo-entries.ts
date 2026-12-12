import type { CatalogDatabase } from '#database/catalog-database';
import { entries } from '#database/photo-index/schema';
import { kindOf } from '#repositories/queries/codes';
import { atId, parentPath } from '#repositories/queries/entry-ids';
import { isIn } from '#repositories/queries/sql-helpers';
import { isRating, joinEntryId, type PhotoEntry, type PhotoExif } from '@prism/shared';
import { sql } from 'drizzle-orm';

// Entries as the window shows them, with their details and ratings. `entries.ts` reads what the
// catalog keeps to compare with the disk.

const entryColumns = {
  accessedMs: entries.accessedMs,
  createdMs: entries.createdMs,
  entry: entries.entry,
  exif: entries.exif,
  exifRead: entries.exifRead,
  inode: entries.inode,
  kind: entries.kind,
  modifiedMs: entries.modifiedMs,
  name: entries.name,
  parentId: parentPath,
  rating: entries.rating,
  size: entries.size,
};

/** `entryColumns`, for a query that names its index, which Drizzle's builder cannot. */
const entrySelection = sql.join(
  Object.entries(entryColumns).map(([name, column]) => sql`${column} AS ${sql.identifier(name)}`),
  sql`, `,
);

type EntryColumns = Pick<
  typeof entries.$inferSelect,
  Exclude<keyof typeof entryColumns, 'parentId'>
> & {
  parentId: string;
};

function entryOf(row: EntryColumns): PhotoEntry {
  const entry: PhotoEntry = {
    id: joinEntryId(row.parentId, row.name),
    kind: kindOf(row.kind),
    name: row.name,
    parentId: row.parentId,
  };
  if (row.size !== null) {
    entry.metadata = {
      accessedMs: row.accessedMs ?? 0,
      createdMs: row.createdMs ?? 0,
      modifiedMs: row.modifiedMs ?? 0,
      size: row.size,
    };
    // Names the entry's thumbnail, so the window's request for it needs no look at the catalog.
    if (row.inode !== null) {
      entry.metadata.inode = row.inode;
    }
  }
  if (entry.kind === 'image' && row.exifRead !== 0) {
    entry.exif = row.exif === null ? {} : (JSON.parse(row.exif) as PhotoExif);
  }
  if (isRating(row.rating)) {
    entry.rating = row.rating;
  }
  return entry;
}

/** The entries numbered `numbers`, by number, leaving out any that are gone. */
export function entriesByNumber(db: CatalogDatabase, numbers: number[]): Map<number, PhotoEntry> {
  const rows = db.select(entryColumns).from(entries).where(isIn(entries.entry, numbers)).all();
  return new Map(rows.map((row) => [row.entry, entryOf(row)]));
}

/**
 * The entry at `id`, or `null` if the catalog has none: one search of `entries_name`, however
 * large its folder, where SQLite could read the whole library through `entries_kind`.
 */
export function entryAt(db: CatalogDatabase, library: number, id: string): PhotoEntry | null {
  const row = db.get<EntryColumns>(
    sql`SELECT ${entrySelection} FROM ${entries} INDEXED BY entries_name WHERE ${atId(library, id)}`,
  );
  return row ? entryOf(row) : null;
}

/** The entries numbered `numbers`, in that order, leaving out any that are gone. */
export function entriesInOrder(db: CatalogDatabase, numbers: number[]): PhotoEntry[] {
  const found = entriesByNumber(db, numbers);
  return numbers.flatMap((entry) => found.get(entry) ?? []);
}
