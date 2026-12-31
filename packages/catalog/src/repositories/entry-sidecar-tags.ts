import { type CatalogDatabase, preparedOnce, prepareStatement } from '#database/catalog-database';
import type { Rating } from '@prism/shared';

/** The rating and keywords a photo's sidecar gives it, each left out if the sidecar has none. */
export interface SidecarTags {
  rating?: Rating;
  keywords?: string[];
}

const sidecarTagsStatement = preparedOnce((db) =>
  prepareStatement(
    db,
    `SELECT adjustments_json -> '$.metadata' AS tags FROM entry_adjustments
    WHERE entry = ? AND source = 'sidecar'`,
  ),
);

/**
 * What the sidecar of the photo numbered `entry` said of its rating and keywords when it was last
 * read, or `null` if it has no sidecar, or one with neither.
 */
export function sidecarTagsOf(db: CatalogDatabase, entry: number): SidecarTags | null {
  const row = sidecarTagsStatement(db).get(entry) as { tags: string | null } | undefined;
  return row?.tags ? (JSON.parse(row.tags) as SidecarTags) : null;
}
