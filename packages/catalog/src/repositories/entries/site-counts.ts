import type { CatalogDatabase } from '#database/catalog-database';
import { entries } from '#database/photo-index/schema';
import { inScope, type LibraryIndex, readFrom, type Scope } from '#repositories/queries/scope';
import { parseNumbers } from '#repositories/queries/sql-helpers';
import type { SiteCount } from '@prism/shared';
import { type SQL, sql } from 'drizzle-orm';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.
// Site counts are what the site a photo or video was saved from counted of it, read from its
// file with its details.

/**
 * Each count's value on an entry's row, `NULL` where its file gives none, and the partial index
 * that holds the entries that have it. A condition that names `having` lets SQLite read through
 * that index: its values are literals, as SQLite uses a partial index only for a condition it
 * can tell implies the index's own, which a bound parameter hides.
 */
const COUNTS: Record<SiteCount, { value: SQL; having: SQL; index: LibraryIndex }> = {
  approval: {
    having: sql`${entries.approvalPercent} IS NOT NULL`,
    index: 'entries_approval_percent',
    value: sql`${entries.approvalPercent}`,
  },
  likes: {
    having: sql`${entries.likeCount} IS NOT NULL`,
    index: 'entries_like_count',
    value: sql`${entries.likeCount}`,
  },
  // Likes ÷ views, as a fraction rather than in whole numbers, for files with views.
  likesPerView: {
    having: sql`${entries.likeCount} IS NOT NULL AND ${entries.viewCount} > 0`,
    index: 'entries_likes_per_view',
    value: sql`${entries.likeCount} * 1.0 / ${entries.viewCount}`,
  },
  views: {
    having: sql`${entries.viewCount} IS NOT NULL`,
    index: 'entries_view_count',
    value: sql`${entries.viewCount}`,
  },
};

/**
 * The entries of `scope` that have `count`, by it, ascending, then by name, with each one's
 * kind. For a whole library, it reads the count's own index, which holds them in this order, and
 * only the files with the count.
 */
export function entriesBySiteCount(
  db: CatalogDatabase,
  library: number,
  scope: Scope,
  count: SiteCount,
): { entries: number[]; kinds: number[] } {
  const { value, having, index } = COUNTS[count];
  // SQLite gathers the subquery's rows in the order it reads them, as it never flattens a
  // subquery with an `ORDER BY` into an aggregate.
  const row = db.get<{ entries: string; kinds: string }>(sql`
    SELECT json_group_array(entry) AS entries, json_group_array(kind) AS kinds FROM (
      SELECT ${entries.entry}, ${entries.kind} FROM ${readFrom(scope, index)}
      WHERE ${inScope(library, scope)} AND ${having}
      ORDER BY ${value}, ${entries.nameKey}, ${entries.kind}, ${entries.entry})`);
  return { entries: parseNumbers(row?.entries), kinds: parseNumbers(row?.kinds) };
}

/** The entries of `scope` with at least `minimum` of `count`. */
export function entriesWithAtLeast(
  db: CatalogDatabase,
  library: number,
  scope: Scope,
  { count, minimum }: { count: SiteCount; minimum: number },
): number[] {
  const { value, having, index } = COUNTS[count];
  const row = db.get<{ entries: string }>(sql`
    SELECT json_group_array(${entries.entry}) AS entries FROM ${readFrom(scope, index)}
    WHERE ${inScope(library, scope)} AND ${having} AND ${value} >= ${minimum}`);
  return parseNumbers(row?.entries);
}

/** How many entries of `scope` have at least each of `minimums` of `count`, in their order. */
export function countAtLeast(
  db: CatalogDatabase,
  library: number,
  scope: Scope,
  { count, minimums }: { count: SiteCount; minimums: readonly number[] },
): number[] {
  const { value, having, index } = COUNTS[count];
  const sums = minimums.map(
    (minimum, place) => sql`total(${value} >= ${minimum}) AS ${sql.raw(`at${place}`)}`,
  );
  const row = db.get<Record<string, number>>(sql`
    SELECT ${sql.join(sums, sql`, `)} FROM ${readFrom(scope, index)}
    WHERE ${inScope(library, scope)} AND ${having}`);
  return minimums.map((_minimum, place) => row?.[`at${place}`] ?? 0);
}
