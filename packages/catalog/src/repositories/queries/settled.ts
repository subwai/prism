import { catalogMeta } from '#database/photo-index/schema';
import { type Column, sql, type SQL } from 'drizzle-orm';

/**
 * When an outbox row stops being laid over the catalog. Notes and adds both use this one rule,
 * which only a connection with the outbox attached can run, as it reads the catalog's
 * `catalog_meta` beside the outbox's row.
 *
 * A row is settled once the primary host has confirmed it, naming the epoch and change number of
 * its catalog that hold the change, and this catalog has caught up to that change: the same
 * epoch, at that change number or past it. A catalog of another epoch was rebuilt from a fresh
 * snapshot since, which holds the change too, so the row is settled then as well. (If the host's
 * epoch changed after this catalog's last catch-up but before the confirmation, the change may
 * vanish from view until the fresh snapshot comes; it is never lost, as the primary has it.)
 */

/** The confirmation columns an outbox table keeps; see `notes` and `adds`. */
interface Confirmed {
  confirmedEpoch: Column;
  confirmedChangeNumber: Column;
}

const currentEpoch = sql`(SELECT ${catalogMeta.epoch} FROM ${catalogMeta} WHERE ${catalogMeta.id} = 1)`;
const currentChangeNumber = sql`(SELECT ${catalogMeta.changeNumber} FROM ${catalogMeta}
  WHERE ${catalogMeta.id} = 1)`;

/** Whether a row of `table` still shows over the catalog: not settled yet. */
export function isPending(table: Confirmed): SQL {
  return sql`(${table.confirmedChangeNumber} IS NULL
    OR (${table.confirmedEpoch} = ${currentEpoch}
      AND ${table.confirmedChangeNumber} > ${currentChangeNumber}))`;
}

/** Whether a row of `table` is settled: the catalog holds its change now. */
export function isSettled(table: Confirmed): SQL {
  return sql`(${table.confirmedChangeNumber} IS NOT NULL AND NOT ${isPending(table)})`;
}
