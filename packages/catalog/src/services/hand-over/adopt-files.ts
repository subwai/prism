import type { CatalogDatabase } from '#database/catalog-database';
import {
  dropHandedOverFile,
  handedOverFileAt,
  type HandedOverRow,
} from '#repositories/handed-over-files';
import type { PhotoFile } from '#services/details/reusable-details';
import { storeDetails } from '#services/writes/write-details';
import type { AdoptedPhoto } from '#services/writes/write-result';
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

/** What adopting found of the photos it was given. */
export interface AdoptedFiles {
  /** Photos that took the details handed over of them. */
  adopted: AdoptedPhoto[];
  /** The numbers of photos whose files changed since the details were read, which are read here. */
  changedSinceRead: number[];
}

/**
 * Stores the details handed over of each of `photos`, as its folder's read here listed it, if
 * the hand-over had the same file in a format this build reads. Every handed-over row met is
 * dropped, adopted or not: a file that changed is read here, as any other is. The writer runs
 * this inside the write's transaction, so a row is never dropped without its details stored.
 */
export function adoptHandedOverFiles(
  db: CatalogDatabase,
  options: { library: number; photos: PhotoFile[]; changeNumber: number },
): AdoptedFiles {
  const { library, changeNumber } = options;
  const found: AdoptedFiles = { adopted: [], changedSinceRead: [] };
  for (const photo of options.photos) {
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
  return found;
}
