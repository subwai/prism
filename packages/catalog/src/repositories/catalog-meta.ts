import type { CatalogDatabase } from '#database/catalog-database';
import { catalogMeta } from '#database/photo-index/schema';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

/** Current sync metadata stored in `catalog_meta`. */
export interface CatalogMeta {
  /** Random ID rotated on rebuild, restore or rollback; mismatch triggers a fresh snapshot. */
  epoch: string;
  /** Highest monotonic change number stamped on any synced row in this catalog. */
  changeNumber: number;
  /** Highest change number whose tombstones have been pruned; clients below this need a snapshot. */
  minRetainedChangeNumber: number;
  /** Version of the sync change-row format written by this catalog. */
  schemaVersion: number;
}

/** The sync schema version written by this build. */
export const CATALOG_SYNC_SCHEMA_VERSION = 1;

const META_ROW_ID = 1;

/** Reads the single `catalog_meta` row, or `null` if it has not been initialized. */
export function readCatalogMeta(db: CatalogDatabase): CatalogMeta | null {
  const [row] = db
    .select({
      changeNumber: catalogMeta.changeNumber,
      epoch: catalogMeta.epoch,
      minRetainedChangeNumber: catalogMeta.minRetainedChangeNumber,
      schemaVersion: catalogMeta.schemaVersion,
    })
    .from(catalogMeta)
    .where(eq(catalogMeta.id, META_ROW_ID))
    .all();
  return row ?? null;
}

/** Ensures the single `catalog_meta` row exists and returns it. */
export function ensureCatalogMeta(db: CatalogDatabase): CatalogMeta {
  const existing = readCatalogMeta(db);
  if (existing) {
    return existing;
  }
  const initial: CatalogMeta = {
    changeNumber: 0,
    epoch: randomUUID(),
    minRetainedChangeNumber: 0,
    schemaVersion: CATALOG_SYNC_SCHEMA_VERSION,
  };
  db.insert(catalogMeta)
    .values({ ...initial, id: META_ROW_ID, suppressTriggers: 0 })
    .onConflictDoNothing()
    .run();
  return readCatalogMeta(db) ?? initial;
}

/** Returns the next change number to stamp on rows written in the current transaction. */
export function nextChangeNumber(db: CatalogDatabase): number {
  return (readCatalogMeta(db)?.changeNumber ?? 0) + 1;
}

/** Advances `catalog_meta.change_number` to at least `changeNumber`. */
export function advanceChangeNumber(db: CatalogDatabase, changeNumber: number): void {
  ensureCatalogMeta(db);
  db.update(catalogMeta)
    .set({ changeNumber: sql`max(${catalogMeta.changeNumber}, ${changeNumber})` })
    .where(eq(catalogMeta.id, META_ROW_ID))
    .run();
}

/**
 * Rotates `catalog_meta.epoch` to a fresh random ID, causing connected clients to take a fresh
 * snapshot on their next sync check.
 */
export function rotateEpoch(db: CatalogDatabase): CatalogMeta {
  ensureCatalogMeta(db);
  const epoch = randomUUID();
  db.update(catalogMeta)
    .set({ epoch, minRetainedChangeNumber: 0 })
    .where(eq(catalogMeta.id, META_ROW_ID))
    .run();
  return ensureCatalogMeta(db);
}

/** Records that tombstones up to `minRetained` have been pruned from `removed_rows`. */
export function updateMinRetainedChangeNumber(db: CatalogDatabase, minRetained: number): void {
  ensureCatalogMeta(db);
  db.update(catalogMeta)
    .set({
      minRetainedChangeNumber: sql`max(${catalogMeta.minRetainedChangeNumber}, ${minRetained})`,
    })
    .where(eq(catalogMeta.id, META_ROW_ID))
    .run();
}

/**
 * Toggles `catalog_meta.suppress_triggers` inside a catch-up transaction so local folder,
 * removed-details, and tombstone triggers stay quiet while host rows are written directly.
 */
export function setSuppressTriggers(db: CatalogDatabase, suppress: boolean): void {
  ensureCatalogMeta(db);
  db.update(catalogMeta)
    .set({ suppressTriggers: suppress ? 1 : 0 })
    .where(eq(catalogMeta.id, META_ROW_ID))
    .run();
}

/** Updates `catalog_meta` to match the host state applied by a client catch-up. */
export function setCatalogMetaSyncState(
  db: CatalogDatabase,
  state: Pick<CatalogMeta, 'changeNumber' | 'epoch' | 'schemaVersion'> & {
    minRetainedChangeNumber?: number;
  },
): void {
  ensureCatalogMeta(db);
  db.update(catalogMeta)
    .set({
      changeNumber: state.changeNumber,
      epoch: state.epoch,
      ...(state.minRetainedChangeNumber === undefined
        ? {}
        : { minRetainedChangeNumber: state.minRetainedChangeNumber }),
      schemaVersion: state.schemaVersion,
    })
    .where(eq(catalogMeta.id, META_ROW_ID))
    .run();
}

/**
 * Writes a compact, consistent copy of the database to `destinationFile` via SQLite's
 * `VACUUM INTO`. Fails if `destinationFile` already exists.
 */
export function vacuumInto(db: CatalogDatabase, destinationFile: string): void {
  db.run(sql`VACUUM INTO ${destinationFile}`);
}
