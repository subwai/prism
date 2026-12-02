import { ExifTool } from 'exiftool-vendored';

// ExifTool runs Perl processes of its own until it is closed. Each library worker needs only a
// few, so this module keeps them, started when first needed.

/**
 * At most two processes for ratings. They are read and written one at a time, and without a cap
 * the background reads of photos' details would start one for every core.
 */
const MAX_RATING_PROCESSES = 2;

let ratingsTool: ExifTool | null = null;
let windowTool: ExifTool | null = null;

/** The ExifTool that reads and writes ratings, for the background reads of details too. */
export function ratingsExifTool(): ExifTool {
  ratingsTool ??= new ExifTool({ maxProcs: MAX_RATING_PROCESSES });
  return ratingsTool;
}

/**
 * The ExifTool for what the window asks to see, such as every tag of the photo on screen. It is
 * kept apart from the ratings' one so that it never waits behind the background reads of
 * details, which can keep both of those processes busy for seconds on a network share.
 */
export function windowExifTool(): ExifTool {
  windowTool ??= new ExifTool({ maxProcs: 1 });
  return windowTool;
}

/** Stops ExifTool's processes, as the folder closes; the next call starts them again. */
export async function closeExifTool(): Promise<void> {
  const closing = [ratingsTool, windowTool];
  ratingsTool = null;
  windowTool = null;
  await Promise.all(closing.map((tool) => tool?.end()));
}
