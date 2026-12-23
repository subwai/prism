import { type Column, or, sql, type SQL } from 'drizzle-orm';

/**
 * Matches `column` holding the library path `path` or any path inside it, as a range of the
 * column's index: paths inside `a/b` sort from `a/b/` up to, not including, `a/b0`, as `0` is the
 * character after `/`.
 */
export function isAtOrInside(column: Column, path: string): SQL | undefined {
  return or(
    sql`${column} = ${path}`,
    sql`(${column} >= ${`${path}/`} AND ${column} < ${`${path}0`})`,
  );
}

/**
 * `column`'s path with its start `from` changed to `to`, for rows `isAtOrInside(column, from)`.
 * SQLite measures `from`, since it counts an emoji as one character and JavaScript as two.
 */
export function movedPath(column: Column, move: { from: string; to: string }): SQL {
  return sql`${move.to} || substr(${column}, length(${move.from}) + 1)`;
}
