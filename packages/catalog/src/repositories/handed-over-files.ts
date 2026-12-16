import { type CatalogDatabase, preparedOnce } from '#database/catalog-database';
import { handedOverFiles } from '#database/photo-index/schema';
import { excluded, matchAll } from '#repositories/queries/sql-helpers';
import { eq, sql } from 'drizzle-orm';

/** A file another connection's catalog handed over, as this catalog keeps it until adopted. */
export interface HandedOverRow {
  /** The file's ID, its path inside the library's folder. */
  path: string;
  size: number;
  modifiedMs: number;
  detailsFormat: number;
  /** The details, as the JSON text of `detailsFormat`. */
  exif: string;
  /** The key its thumbnail is kept under here until it is adopted, or `null` if none came. */
  thumbnailKey: string | null;
}

const keepQuery = preparedOnce((db) =>
  db
    .insert(handedOverFiles)
    .values({
      detailsFormat: sql.placeholder('detailsFormat'),
      exif: sql.placeholder('exif'),
      library: sql.placeholder('library'),
      modifiedMs: sql.placeholder('modifiedMs'),
      path: sql.placeholder('path'),
      size: sql.placeholder('size'),
      thumbnailKey: sql.placeholder('thumbnailKey'),
    })
    .onConflictDoUpdate({
      set: {
        detailsFormat: excluded(handedOverFiles.detailsFormat),
        exif: excluded(handedOverFiles.exif),
        modifiedMs: excluded(handedOverFiles.modifiedMs),
        size: excluded(handedOverFiles.size),
        thumbnailKey: excluded(handedOverFiles.thumbnailKey),
      },
      target: [handedOverFiles.library, handedOverFiles.path],
    })
    .prepare(),
);

/** Keeps `row`, in place of one kept before at its path. */
export function keepHandedOverFile(db: CatalogDatabase, library: number, row: HandedOverRow): void {
  keepQuery(db).run({ ...row, library });
}

const atPath = matchAll(
  eq(handedOverFiles.library, sql.placeholder('library')),
  eq(handedOverFiles.path, sql.placeholder('path')),
);

const atQuery = preparedOnce((db) =>
  db
    .select({
      detailsFormat: handedOverFiles.detailsFormat,
      exif: handedOverFiles.exif,
      modifiedMs: handedOverFiles.modifiedMs,
      path: handedOverFiles.path,
      size: handedOverFiles.size,
      thumbnailKey: handedOverFiles.thumbnailKey,
    })
    .from(handedOverFiles)
    .where(atPath)
    .prepare(),
);

/** The file handed over at `path`, if one waits there. */
export function handedOverFileAt(
  db: CatalogDatabase,
  library: number,
  path: string,
): HandedOverRow | undefined {
  return atQuery(db).get({ library, path });
}

const dropQuery = preparedOnce((db) => db.delete(handedOverFiles).where(atPath).prepare());

/** Drops the file handed over at `path`, once it is adopted or found changed. */
export function dropHandedOverFile(db: CatalogDatabase, library: number, path: string): void {
  dropQuery(db).run({ library, path });
}

/** Whether any handed-over file waits in `library`, which most libraries never have. */
export function hasHandedOverFiles(db: CatalogDatabase, library: number): boolean {
  return (
    db
      .select({ one: sql`1` })
      .from(handedOverFiles)
      .where(eq(handedOverFiles.library, library))
      .limit(1)
      .get() !== undefined
  );
}

/** How many handed-over files wait in `library`. */
export function countHandedOverFiles(db: CatalogDatabase, library: number): number {
  const row = db
    .select({ count: sql<number>`count(*)` })
    .from(handedOverFiles)
    .where(eq(handedOverFiles.library, library))
    .get();
  return row?.count ?? 0;
}

/** Drops every handed-over file of `library`. */
export function deleteHandedOverFilesOfLibrary(db: CatalogDatabase, library: number): void {
  db.delete(handedOverFiles).where(eq(handedOverFiles.library, library)).run();
}
