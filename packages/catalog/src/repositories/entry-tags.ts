import { type CatalogDatabase, preparedOnce, prepareStatement } from '#database/catalog-database';
import { entries, entryTags } from '#database/photo-index/schema';
import type { ValueCount } from '#repositories/entries/filters';
import { inScope, isWholeLibrary, readFrom, type Scope } from '#repositories/queries/scope';
import { isIn, matchAll, parseNumbers } from '#repositories/queries/sql-helpers';
import { eq, gt, inArray, lte, sql } from 'drizzle-orm';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.

const byTagEntry = eq(entryTags.entry, sql.placeholder('entry'));
const byOneTag = matchAll(
  eq(entryTags.library, sql.placeholder('library')),
  byTagEntry,
  eq(entryTags.tag, sql.placeholder('tag')),
);
const byTagBeforeChange = matchAll(
  byOneTag,
  sql`${entryTags.changeNumber} < ${sql.placeholder('beforeChangeNumber')}`,
);

const tagsOfEntryQuery = preparedOnce((db) =>
  db.select({ tag: entryTags.tag }).from(entryTags).where(byTagEntry).prepare(),
);

const deleteOneTagQuery = preparedOnce((db) => db.delete(entryTags).where(byOneTag).prepare());

const deleteTagsOfEntryQuery = preparedOnce((db) =>
  db.delete(entryTags).where(byTagEntry).prepare(),
);

const insertTagQuery = preparedOnce((db) =>
  db
    .insert(entryTags)
    .values({
      changeNumber: sql.placeholder('changeNumber'),
      entry: sql.placeholder('entry'),
      library: sql.placeholder('library'),
      tag: sql.placeholder('tag'),
    })
    .onConflictDoNothing()
    .prepare(),
);

/**
 * Replaces the tags of the photo numbered `entry`, diffing against its current tags so unchanged
 * tags stamp nothing and only removed or added tags write to the database.
 */
export function setTags(
  db: CatalogDatabase,
  library: number,
  entry: number,
  tags: string[],
  changeNumber = 0,
): void {
  const existing = new Set(
    tagsOfEntryQuery(db)
      .all({ entry })
      .map((row) => row.tag),
  );
  const next = new Set(tags);
  for (const tag of existing) {
    if (!next.has(tag)) {
      deleteOneTagQuery(db).run({ entry, library, tag });
    }
  }
  for (const tag of next) {
    if (!existing.has(tag)) {
      insertTagQuery(db).run({ changeNumber, entry, library, tag });
    }
  }
}

/** The photos tagged with any of `tags`, in any scope: views filter them to their own. */
export function photosTagged(db: CatalogDatabase, library: number, tags: string[]): number[] {
  const row = db.get<{ entries: string }>(sql`
    SELECT json_group_array(${entryTags.entry}) AS entries FROM ${entryTags}
    WHERE ${matchAll(eq(entryTags.library, library), isIn(entryTags.tag, tags))}`);
  return parseNumbers(row?.entries);
}

/** Every tag in the library, to find the ones a search matches. */
export function allTags(db: CatalogDatabase, library: number): string[] {
  return db
    .selectDistinct({ tag: entryTags.tag })
    .from(entryTags)
    .where(eq(entryTags.library, library))
    .all()
    .map((row) => row.tag);
}

/** How many photos of `scope` have each tag. */
export function countTags(db: CatalogDatabase, library: number, scope: Scope): ValueCount[] {
  const inLibrary = isWholeLibrary(scope)
    ? eq(entryTags.library, library)
    : inArray(
        entryTags.entry,
        sql`(SELECT ${entries.entry} FROM ${readFrom(scope)} WHERE ${inScope(library, scope)})`,
      );
  return db
    .select({ count: sql<number>`count(*)`, value: entryTags.tag })
    .from(entryTags)
    .where(inLibrary)
    .groupBy(entryTags.tag)
    .all();
}

/** Deletes the tags of every photo of `library`. */
export function deleteTagsOfLibrary(db: CatalogDatabase, library: number): void {
  db.delete(entryTags).where(eq(entryTags.library, library)).run();
}

/** Deletes the tags of the photos numbered after `after`, up to `through`, in every library. */
export function deleteTagsBetween(db: CatalogDatabase, after: number, through: number): void {
  db.delete(entryTags)
    .where(matchAll(gt(entryTags.entry, after), lte(entryTags.entry, through)))
    .run();
}

/** An `entry_tags` row as synced from host to client during catch-up. */
export interface SyncEntryTagRow {
  entry: number;
  tag: string;
  changeNumber: number;
}

/**
 * Reads up to `limit` entry tags of `library` added after `sinceChangeNumber` (and up to
 * `upToChangeNumber`) through `entry_tags_change`, resuming after `after` if given.
 */
export function changedEntryTagsSince(
  db: CatalogDatabase,
  library: number,
  options: {
    sinceChangeNumber: number;
    upToChangeNumber: number;
    after?: { changeNumber: number; entry: number; tag: string };
    limit: number;
  },
): SyncEntryTagRow[] {
  const { after, limit, sinceChangeNumber, upToChangeNumber } = options;
  const lower = after
    ? sql`(${entryTags.changeNumber}, ${entryTags.entry}, ${entryTags.tag}) > (${after.changeNumber}, ${after.entry}, ${after.tag})`
    : sql`${entryTags.changeNumber} > ${sinceChangeNumber}`;
  return db.all<SyncEntryTagRow>(sql`
    SELECT ${entryTags.entry} AS entry, ${entryTags.tag} AS tag,
      ${entryTags.changeNumber} AS changeNumber
    FROM ${entryTags} INDEXED BY entry_tags_change
    WHERE ${entryTags.library} = ${library}
      AND ${lower}
      AND ${entryTags.changeNumber} <= ${upToChangeNumber}
    ORDER BY ${entryTags.changeNumber}, ${entryTags.entry}, ${entryTags.tag}
    LIMIT ${limit}`);
}

const replaceSyncedTagStatement = preparedOnce((db) =>
  prepareStatement(
    db,
    `INSERT OR REPLACE INTO entry_tags (library, tag, entry, change_number)
    VALUES (?, ?, ?, ?)`,
  ),
);

/** Writes a synced entry tag row during client catch-up. */
export function upsertSyncedEntryTag(
  db: CatalogDatabase,
  library: number,
  row: SyncEntryTagRow,
): void {
  replaceSyncedTagStatement(db).run(library, row.tag, row.entry, row.changeNumber);
}

const deleteSyncedTagQuery = preparedOnce((db) =>
  db.delete(entryTags).where(byTagBeforeChange).prepare(),
);

/**
 * Deletes a single tag of an entry during client catch-up (with triggers suppressed) if it has
 * not been re-added at or after `tombstoneChangeNumber`.
 */
export function deleteSyncedEntryTag(
  db: CatalogDatabase,
  library: number,
  entry: number,
  tag: string,
  tombstoneChangeNumber: number,
): boolean {
  const { changes } = deleteSyncedTagQuery(db).run({
    beforeChangeNumber: tombstoneChangeNumber,
    entry,
    library,
    tag,
  });
  return Number(changes) > 0;
}

/** Deletes all tags of a removed entry during client catch-up (with triggers suppressed). */
export function deleteTagsOfEntry(db: CatalogDatabase, entry: number): void {
  deleteTagsOfEntryQuery(db).run({ entry });
}
