import type { CatalogDatabase } from '#database/catalog-database';
import { setDetails, setUnreadable, type UnreadableFile } from '#repositories/entries/details';
import { entryNumberOf } from '#repositories/entries/entries';
import { setTags } from '#repositories/entry-tags';
import { forgetNextBatch, startForgettingDetails } from '#services/details/forget-details';
import {
  findReusableDetails,
  type PhotoFile,
  type ReadDetails,
} from '#services/details/reusable-details';
import { adoptHandedOverFiles } from '#services/hand-over/adopt-files';
import type { WorkDone } from '#services/writes/commit-write';
import { applyAdjustmentsWrite } from '#services/writes/write-adjustments';
import type { CatalogWrite } from '#services/writes/write-catalog';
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
function storeReadDetails(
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
function storeUnreadable(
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
function storeReusableDetails(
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

/** A catalog write that updates photo details, hand-overs, forgetting, or adjustments. */
export type DetailsCatalogWrite = Extract<
  CatalogWrite,
  {
    kind:
      | 'storeDetails'
      | 'markUnreadable'
      | 'reuseDetails'
      | 'adoptHandedOver'
      | 'startForgettingDetails'
      | 'forgetDetailsBatch'
      | 'upsertSidecars'
      | 'clearSidecars'
      | 'storeAdjustments';
  }
>;

/** Applies a photo-details or adjustments write inside a `writeCatalog` transaction. */
export function applyDetailsWrite(
  db: CatalogDatabase,
  library: number,
  options: {
    write: DetailsCatalogWrite;
    done: WorkDone;
    changeNumber: number;
    recordUnsynced: (write: () => void) => void;
  },
): void {
  const { changeNumber, done, recordUnsynced, write } = options;
  const { effects } = done;
  switch (write.kind) {
    case 'storeDetails': {
      storeReadDetails(db, library, write.details, done, changeNumber);
      return;
    }
    case 'markUnreadable': {
      storeUnreadable(db, library, write.files, done, changeNumber);
      return;
    }
    case 'reuseDetails': {
      storeReusableDetails(db, library, write.photos, done, changeNumber);
      return;
    }
    case 'adoptHandedOver': {
      const { adopted, changedSinceRead, leftThumbnails } = adoptHandedOverFiles(db, {
        changeNumber,
        library,
        photos: write.photos,
      });
      done.adopted.push(...adopted);
      done.changedSinceRead.push(...changedSinceRead);
      done.leftThumbnails.push(...leftThumbnails);
      return;
    }
    case 'startForgettingDetails': {
      recordUnsynced(() => startForgettingDetails(db));
      return;
    }
    case 'forgetDetailsBatch': {
      effects.unsynced += forgetNextBatch(db, changeNumber);
      return;
    }
    default: {
      applyAdjustmentsWrite(db, library, write, effects, changeNumber);
    }
  }
}
