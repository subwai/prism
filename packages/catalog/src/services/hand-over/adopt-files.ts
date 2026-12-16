import type { CatalogDatabase } from '#database/catalog-database';
import {
  dropHandedOverFile,
  handedOverFileAt,
  type HandedOverRow,
} from '#repositories/handed-over-files';
import type { PhotoFile } from '#services/details/reusable-details';
import { storeDetails } from '#services/writes/write-details';
import type { PhotoChanges } from '#services/writes/write-result';
import type { PhotoExif } from '@prism/shared';
import { isSameFileState, READABLE_DETAILS_FORMATS } from '@prism/sync';

/**
 * Whether the file handed over as `row` is the one listed here as `photo`: the same path, which
 * found the row, the same size, and a modified time within the tolerance for systems' different
 * precisions. Never by inode, which a share and the host's own disk report differently.
 */
function isSameFile(row: HandedOverRow, photo: PhotoFile): boolean {
  return isSameFileState(
    { modifiedTimeMs: row.modifiedMs, sizeBytes: row.size },
    { modifiedTimeMs: photo.modifiedMs, sizeBytes: photo.size },
  );
}

/**
 * Stores the details handed over of each of `photos`, as its folder's read here listed it, if
 * the hand-over had the same file in a format this build reads, and notes it in `found.adopted`.
 * Every handed-over row met is dropped, adopted or not: a file that changed is read here, as any
 * other is.
 */
export function adoptHandedOverFiles(
  db: CatalogDatabase,
  library: number,
  photos: PhotoFile[],
  found: PhotoChanges,
  changeNumber: number,
): void {
  for (const photo of photos) {
    const row = handedOverFileAt(db, library, photo.id);
    if (!row) {
      continue;
    }
    dropHandedOverFile(db, library, photo.id);
    if (!READABLE_DETAILS_FORMATS.includes(row.detailsFormat) || !isSameFile(row, photo)) {
      continue;
    }
    const exif = JSON.parse(row.exif) as PhotoExif;
    const changed = storeDetails(db, library, { ...photo, exif }, changeNumber);
    if (changed === undefined) {
      found.adopted.push({ id: photo.id, thumbnailKey: row.thumbnailKey });
    } else {
      found.changedSinceRead.push(changed);
    }
  }
}
