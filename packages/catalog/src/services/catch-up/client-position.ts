import type { CatalogDatabase } from '#database/catalog-database';
import {
  CATALOG_SYNC_SCHEMA_VERSION,
  type CatalogMeta,
  readCatalogMeta,
} from '#repositories/catalog-meta';

/** How far a client's copy of this catalog got. */
export interface ClientPosition {
  /** The client's last applied change number. */
  sinceChangeNumber: number;
  /** The epoch of the client's copy, if it says; see `CatalogMeta.epoch`. */
  expectedEpoch?: string;
}

/** This catalog's sync metadata, or that of a catalog with no changes yet if it has none. */
export function readMetaOrEmpty(db: CatalogDatabase): CatalogMeta {
  return (
    readCatalogMeta(db) ?? {
      changeNumber: 0,
      epoch: '',
      minRetainedChangeNumber: 0,
      schemaVersion: CATALOG_SYNC_SCHEMA_VERSION,
    }
  );
}

/**
 * Why a client can't catch up and must take a fresh snapshot, or `null` if it can: the catalog's
 * change numbers started over, or it no longer keeps every removal the client missed.
 */
export function reasonForSnapshot(
  meta: CatalogMeta,
  { expectedEpoch, sinceChangeNumber }: ClientPosition,
): 'epochChanged' | 'tombstonesPruned' | null {
  if (expectedEpoch !== undefined && expectedEpoch !== meta.epoch) {
    return 'epochChanged';
  }
  return sinceChangeNumber < meta.minRetainedChangeNumber ? 'tombstonesPruned' : null;
}
