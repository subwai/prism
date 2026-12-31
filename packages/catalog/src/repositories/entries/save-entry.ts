import { type CatalogDatabase, preparedOnce, prepareStatement } from '#database/catalog-database';
import { entries } from '#database/photo-index/schema';
import { folderNumber } from '#repositories/folders';
import { KIND_CODES, nameFold, nameKey } from '#repositories/queries/codes';
import { atPlaceholderId } from '#repositories/queries/entry-ids';
import { excluded } from '#repositories/queries/sql-helpers';
import { type PhotoEntry, placeOf } from '@prism/shared';
import { type Column, type SQL, sql } from 'drizzle-orm';

// A file's inode is its number on its disk, which a rename or move keeps.

/** What a save did to an entry's row. */
type SaveOutcome =
  /** The catalog had no row for it, and now has one. */
  | 'added'
  /** Its row was there, and the save changed it. */
  | 'changed'
  /** Its row was there just as the save listed it, so nothing changed. */
  | 'unchanged';

/** An entry as a save left it, and whether it is a photo whose details are still to read. */
export interface SavedEntry {
  entry: number;
  kind: number;
  exifRead: number;
  outcome: SaveOutcome;
}

/** Whether the file a save lists is as it was when its details were read. */
const unchanged = sql`(${entries.kind} IS ${excluded(entries.kind)}
  AND ${entries.size} IS ${excluded(entries.size)}
  AND ${entries.modifiedMs} IS ${excluded(entries.modifiedMs)})`;

/** `column` as it is if the file is unchanged, or `otherwise` as its details no longer hold. */
function ifUnchanged(column: Column, otherwise: SQL) {
  return sql`iif(${unchanged}, ${column}, ${otherwise})`;
}

/** Whether a save lists the entry otherwise than its row has it. */
const listedOtherwise = sql`NOT (${sql.join(
  [
    entries.accessedMs,
    entries.createdMs,
    entries.grp,
    entries.inode,
    entries.kind,
    entries.modifiedMs,
    entries.nameFold,
    entries.nameKey,
    entries.size,
  ].map((column) => sql`${column} IS ${excluded(column)}`),
  sql` AND `,
)})`;

const saveQuery = preparedOnce((db) =>
  db
    .insert(entries)
    .values({
      accessedMs: sql.placeholder('accessedMs'),
      changeNumber: sql.placeholder('changeNumber'),
      createdMs: sql.placeholder('createdMs'),
      detailsOnly: 0,
      grp: sql.placeholder('grp'),
      inode: sql.placeholder('inode'),
      kind: sql.placeholder('kind'),
      library: sql.placeholder('library'),
      modifiedMs: sql.placeholder('modifiedMs'),
      name: sql.placeholder('name'),
      nameFold: sql.placeholder('nameFold'),
      nameKey: sql.placeholder('nameKey'),
      parent: sql.placeholder('parent'),
      size: sql.placeholder('size'),
    })
    .onConflictDoUpdate({
      // SQLite reads every value of the old row, so the order these are set in is no matter.
      set: {
        accessedMs: excluded(entries.accessedMs),
        approvalPercent: ifUnchanged(entries.approvalPercent, sql`NULL`),
        camera: ifUnchanged(entries.camera, sql`NULL`),
        changeNumber: excluded(entries.changeNumber),
        createdMs: excluded(entries.createdMs),
        detailsOnly: 0,
        exif: ifUnchanged(entries.exif, sql`NULL`),
        exifRead: ifUnchanged(entries.exifRead, sql`0`),
        grp: excluded(entries.grp),
        inode: excluded(entries.inode),
        kind: excluded(entries.kind),
        lens: ifUnchanged(entries.lens, sql`NULL`),
        likeCount: ifUnchanged(entries.likeCount, sql`NULL`),
        modifiedMs: excluded(entries.modifiedMs),
        nameFold: excluded(entries.nameFold),
        nameKey: excluded(entries.nameKey),
        rating: ifUnchanged(entries.rating, sql`NULL`),
        size: excluded(entries.size),
        takenMs: ifUnchanged(entries.takenMs, sql`NULL`),
        viewCount: ifUnchanged(entries.viewCount, sql`NULL`),
      },
      // An entry listed as it is changes no row, so a write of nothing new changes no view
      // and stamps no change number.
      setWhere: listedOtherwise,
      target: [entries.parent, entries.name],
    })
    .returning({ entry: entries.entry, exifRead: entries.exifRead, kind: entries.kind })
    .prepare(),
);

const savedRowQuery = preparedOnce((db) =>
  db
    .select({ entry: entries.entry, exifRead: entries.exifRead, kind: entries.kind })
    .from(entries)
    .where(atPlaceholderId)
    .prepare(),
);

/** Adds `entry`, or updates it, dropping its details if its file changed since they were read. */
export function saveEntry(
  db: CatalogDatabase,
  library: number,
  entry: PhotoEntry,
  changeNumber = 0,
): SavedEntry {
  const kind = KIND_CODES[entry.kind];
  const { metadata } = entry;
  // By its ID's folder and name, which the catalog joins into the ID it reads back.
  const { parentId, name } = placeOf(entry.id);
  // Looked up first, because the save returns the row whether it added it or changed it.
  const before = savedRowQuery(db).get({ library, name, parentId });
  const [row] = saveQuery(db).all({
    accessedMs: metadata?.accessedMs ?? null,
    changeNumber,
    createdMs: metadata?.createdMs ?? null,
    grp: kind === KIND_CODES.directory ? 0 : 1,
    inode: metadata?.inode ?? null,
    kind,
    library,
    modifiedMs: metadata?.modifiedMs ?? null,
    name,
    nameFold: nameFold(name),
    nameKey: nameKey(name),
    parent: folderNumber(db, library, parentId, changeNumber),
    size: metadata?.size ?? null,
  });
  if (row) {
    return { ...row, outcome: before ? 'changed' : 'added' };
  }
  // A save that updates nothing returns nothing, so the row is as it was before.
  if (!before) {
    throw new Error('The catalog returned no row for a save.');
  }
  return { ...before, outcome: 'unchanged' };
}

const setAdjustmentsHashStatement = preparedOnce((db) =>
  prepareStatement(
    db,
    `UPDATE entries
    SET adjustments_hash = ?,
      change_number = ?,
      details_only = iif(change_number = ? AND details_only = 0, 0, 1)
    WHERE entry = ? AND adjustments_hash IS NOT ?`,
  ),
);

/**
 * Updates `entries.adjustments_hash` for `entry` when it differs from `adjustmentsHash`,
 * stamping `changeNumber` only if it actually changed. Returns whether the row was updated.
 */
export function setEntryAdjustmentsHash(
  db: CatalogDatabase,
  entry: number,
  adjustmentsHash: string | null,
  changeNumber = 0,
): boolean {
  const { changes } = setAdjustmentsHashStatement(db).run(
    adjustmentsHash,
    changeNumber,
    changeNumber,
    entry,
    adjustmentsHash,
  );
  return Number(changes) > 0;
}
