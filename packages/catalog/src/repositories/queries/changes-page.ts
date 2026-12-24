import { type Column, sql, type SQL } from 'drizzle-orm';

/**
 * Reading a table's changed rows a page at a time, for a client that catches up with this catalog.
 * Every synced table keeps the number of the change that last touched each row, and an index in
 * order of it. Many rows can share one change number, so the index goes on by the table's own key,
 * and a page starts after the exact row the last one ended at.
 */

/** Which changed rows to read. `Key` holds the columns that tell rows of one change apart. */
export interface ChangesPage<Key> {
  /** Reads rows changed after this change number. */
  sinceChangeNumber: number;
  /** Reads rows changed up to this change number, and at it. */
  upToChangeNumber: number;
  /** The row the last page ended at; the first page has none. */
  after?: Key & { changeNumber: number };
  /** The most rows to read. */
  limit: number;
}

/**
 * Whether a row of `table` changed in the range of `page`, after the row the last page ended at.
 * `key` names the columns that follow the change number in the table's index, in its order.
 */
export function isOnPage<Name extends string>(
  table: Record<'changeNumber' | NoInfer<Name>, Column>,
  key: readonly Name[],
  page: ChangesPage<Record<NoInfer<Name>, number | string>>,
): SQL {
  const { after, sinceChangeNumber, upToChangeNumber } = page;
  const order = ['changeNumber', ...key] as const;
  const separator = sql`, `;
  const columns = sql.join(
    order.map((name) => sql`${table[name]}`),
    separator,
  );
  const lastRow =
    after &&
    sql.join(
      order.map((name) => sql`${after[name]}`),
      separator,
    );
  const isAfterLastPage = lastRow
    ? sql`(${columns}) > (${lastRow})`
    : sql`${table.changeNumber} > ${sinceChangeNumber}`;
  return sql`${isAfterLastPage} AND ${table.changeNumber} <= ${upToChangeNumber}`;
}
