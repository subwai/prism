// Each time the details reader asks the catalog for photos to read, the catalog's writer looks
// through the open views for them, and the writes queued so far are sent first. Asking for 64
// photos at a time, a fast disk meant about 80 asks a second during a first walk of 294k photos,
// and the asks took 6% of the walk's time on the writer.
//
// So the reader asks for about one second's worth of photos, at the speed it read the last batch.
// In that walk, the asks fell from about 1,000 to 70, and their time from 6% of the walk to 2%.
// On the share, at about 25 photos a second, it asks for the 64 it always did, so photos just
// shown wait no longer than before. On a fast disk it asks for at most 1024, and a photo just
// shown waits at most about a second for its turn.
const MOST_PHOTOS = 1024;
const BATCH_MS = 1000;

/**
 * How many photos the details reader hands the scheduler at a time, and the fewest it asks the
 * catalog for. The scheduler looks through every waiting job each time one finishes, so handing
 * it a whole batch of 1024 at once halved the rate details were read at and slowed the walk.
 */
export const PHOTOS_READ_TOGETHER = 64;

/** How the last batch of photos went: how many there were, and how long reading them took. */
export interface BatchTiming {
  photos: number;
  ms: number;
}

/**
 * How many photos the details reader asks the catalog for next: about a second's worth at the
 * speed of `last`, the batch before, between 64 and 1024. Without one, it asks for 64.
 */
export function nextBatchSize(last: BatchTiming | null): number {
  if (!last) {
    return PHOTOS_READ_TOGETHER;
  }
  const photosPerSecond = (last.photos * BATCH_MS) / Math.max(last.ms, 1);
  return Math.min(MOST_PHOTOS, Math.max(PHOTOS_READ_TOGETHER, Math.round(photosPerSecond)));
}
