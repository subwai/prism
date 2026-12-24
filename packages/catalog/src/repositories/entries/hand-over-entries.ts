import type { CatalogDatabase } from '#database/catalog-database';
import { entries } from '#database/photo-index/schema';
import { DETAILS_CODES } from '#repositories/queries/codes';
import { parentPath } from '#repositories/queries/entry-ids';
import { joinEntryId } from '@prism/shared';
import { type SQL, sql } from 'drizzle-orm';

// A file's inode is its number on its disk, which a rename or move keeps.

/** A photo or video whose details were read, as a hand-over sends it. */
export interface DetailsToHandOver {
  entry: number;
  id: string;
  size: number;
  modifiedMs: number;
  /** As `inodeOf` spells it, which names the file's thumbnail; `'0'` where the disk has none. */
  inode: string;
  /** The details, as the JSON text the catalog keeps. */
  exif: string;
}

interface DetailsRow extends Omit<DetailsToHandOver, 'id' | 'inode'> {
  parentId: string;
  name: string;
  inode: string | null;
}

/** Whether an entry of `kind` in `library` is numbered after `after` and has its details read. */
function hasDetailsAfter(library: number, { after, kind }: { after: number; kind: number }): SQL {
  return sql`${entries.library} = ${library} AND ${entries.kind} = ${kind}
    AND ${entries.entry} > ${after}
    AND ${entries.exifRead} = ${DETAILS_CODES.read} AND ${entries.exif} IS NOT NULL
    AND ${entries.size} IS NOT NULL AND ${entries.modifiedMs} IS NOT NULL`;
}

/**
 * Up to `limit` entries of `kind` in `library` whose details were read, numbered after `after`,
 * in order of number. Read through `entries_kind`, one kind at a time, so each page is a range
 * of the index rather than a scan of the library.
 */
export function detailsReadAfter(
  db: CatalogDatabase,
  library: number,
  page: { kind: number; after: number; limit: number },
): DetailsToHandOver[] {
  return db
    .all<DetailsRow>(sql`
      SELECT ${entries.entry} AS entry, ${parentPath} AS parentId, ${entries.name} AS name,
        ${entries.size} AS size, ${entries.modifiedMs} AS modifiedMs, ${entries.inode} AS inode,
        ${entries.exif} AS exif
      FROM ${entries} INDEXED BY entries_kind
      WHERE ${hasDetailsAfter(library, page)}
      ORDER BY ${entries.entry} LIMIT ${page.limit}`)
    .map((row) => detailsToHandOver(row));
}

/** How many entries of `kind` in `library` numbered after `after` have their details read. */
export function countDetailsReadAfter(
  db: CatalogDatabase,
  library: number,
  from: { kind: number; after: number },
): number {
  const row = db.get<{ count: number }>(sql`
    SELECT count(*) AS count FROM ${entries} INDEXED BY entries_kind
    WHERE ${hasDetailsAfter(library, from)}`);
  return row?.count ?? 0;
}

function detailsToHandOver({ parentId, name, inode, ...row }: DetailsRow): DetailsToHandOver {
  return { ...row, id: joinEntryId(parentId, name), inode: inode ?? '0' };
}
