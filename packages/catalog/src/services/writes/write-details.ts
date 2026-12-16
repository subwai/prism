import type { CatalogDatabase } from '#database/catalog-database';
import { setDetails, setUnreadable, type UnreadableFile } from '#repositories/entries/details';
import { entryNumberOf } from '#repositories/entries/entries';
import { setTags } from '#repositories/entry-tags';
import {
  findReusableDetails,
  type PhotoFile,
  type ReadDetails,
} from '#services/details/reusable-details';
import type { PhotoChanges } from '#services/writes/write-result';

/**
 * Stores a photo's details and its tags. Returns the photo's number if its file changed since
 * they were read, so they were left out, and the catalog has it.
 */
export function storeDetails(
  db: CatalogDatabase,
  library: number,
  details: ReadDetails,
  changeNumber: number,
) {
  const outcome = setDetails(db, library, details, changeNumber);
  const entry = entryNumberOf(db, library, details.id);
  if (outcome !== 'stale' && entry !== undefined) {
    setTags(db, library, entry, details.exif.tags ?? [], changeNumber);
  }
  return outcome === 'stale' ? entry : undefined;
}

/** Stores what was read from photos' files. */
export function storeReadDetails(
  db: CatalogDatabase,
  library: number,
  reads: ReadDetails[],
  photos: PhotoChanges,
  changeNumber: number,
): void {
  for (const read of reads) {
    const entry = storeDetails(db, library, read, changeNumber);
    if (entry !== undefined) {
      photos.changedSinceRead.push(entry);
    }
  }
}

/** Marks photos whose details could not be read, noting those whose files changed since. */
export function storeUnreadable(
  db: CatalogDatabase,
  library: number,
  files: UnreadableFile[],
  photos: PhotoChanges,
  changeNumber: number,
): void {
  for (const file of files) {
    const entry = setUnreadable(db, library, file, changeNumber)
      ? undefined
      : entryNumberOf(db, library, file.id);
    if (entry !== undefined) {
      photos.changedSinceRead.push(entry);
    }
  }
}

/**
 * Stores the details the catalog kept before of `files`, noting those it has none of; see
 * `findReusableDetails`.
 */
export function storeReusableDetails(
  db: CatalogDatabase,
  library: number,
  files: PhotoFile[],
  found: PhotoChanges,
  changeNumber: number,
): void {
  for (const photo of files) {
    const exif = findReusableDetails(db, library, photo);
    if (!exif) {
      found.toRead.push(photo.id);
      continue;
    }
    const entry = storeDetails(db, library, { ...photo, exif }, changeNumber);
    if (entry !== undefined) {
      found.changedSinceRead.push(entry);
    }
  }
}
