import type { CatalogDatabase } from '#database/catalog-database';
import { entries, entryAdjustments, folders } from '#database/photo-index/schema';
import type { SidecarMetadata } from '#repositories/entry-adjustments';
import { joinEntryId } from '@prism/shared';
import { sql } from 'drizzle-orm';

interface FolderSidecarRow {
  name: string;
  sidecarInode: string | null;
  sidecarModifiedMs: number | null;
  sidecarName: string | null;
  sidecarSize: number | null;
}

/**
 * Existing `'sidecar'` rows directly inside `directoryId`, read through `folders_path` and
 * `entries_parent` so folder sync and watcher sidecar checks never scan outside the folder.
 */
export function sidecarsInFolder(
  db: CatalogDatabase,
  library: number,
  directoryId: string,
): SidecarMetadata[] {
  return db
    .all<FolderSidecarRow>(sql`
      SELECT ${entries.name} AS name, ${entryAdjustments.sidecarName} AS sidecarName,
        ${entryAdjustments.sidecarSize} AS sidecarSize,
        ${entryAdjustments.sidecarModifiedMs} AS sidecarModifiedMs,
        ${entryAdjustments.sidecarInode} AS sidecarInode
      FROM ${folders} INDEXED BY folders_path
      JOIN ${entries} INDEXED BY entries_parent ON ${entries.parent} = ${folders.folder}
      JOIN ${entryAdjustments} ON ${entryAdjustments.entry} = ${entries.entry}
      WHERE ${folders.library} = ${library} AND ${folders.path} = ${directoryId}
        AND ${entryAdjustments.source} = 'sidecar'`)
    .flatMap((row) =>
      row.sidecarName !== null && row.sidecarSize !== null && row.sidecarModifiedMs !== null
        ? [
            {
              id: joinEntryId(directoryId, row.name),
              sidecarInode: row.sidecarInode,
              sidecarModifiedMs: row.sidecarModifiedMs,
              sidecarName: row.sidecarName,
              sidecarSize: row.sidecarSize,
            },
          ]
        : [],
    );
}
