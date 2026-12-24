import type { Box } from '#iso-bmff';
import { type ByteRun, doRunsOverlap, runsOf } from '#photos/heif/item-content';
import type { Item } from '#photos/heif/item-list';
import { boxOf, type PhotoItems } from '#photos/heif/photo-items';
import { refuse } from '#tags-error';

// What is checked before anything in a HEIF photo is moved or changed.

/**
 * The top-level boxes a photo that is rewritten may hold. None gives a place in the file but
 * `meta`: `mpvd` is a motion photo's video, a whole MP4 file whose places count from its own start.
 * Refused are, among others, `moov`, an image sequence, whose index gives the place of each frame;
 * `uuid`, which may hold a C2PA signature of the whole file and a place in it; and `sefd`, notes
 * Samsung's phones leave, which may hold the place of the motion photo's video.
 */
const KNOWN_FILE_BOXES = new Set(['ftyp', 'meta', 'mdat', 'mpvd', 'free', 'skip']);

/**
 * The boxes that `meta` may hold in a photo that is rewritten. Only `iloc` gives places in the file.
 * One that is refused is `ipro`, which says how items are encrypted.
 */
const KNOWN_META_BOXES = new Set([
  'hdlr',
  'dinf',
  'pitm',
  'iinf',
  'iloc',
  'iref',
  'iprp',
  'idat',
  'grpl',
  'free',
  'skip',
]);

/** Refuses a photo that may hold a place in the file that isn't known here. */
export function refuseUnknownBoxes(fileBoxes: Box[], { boxes }: PhotoItems) {
  const unknown =
    fileBoxes.find(({ type }) => !KNOWN_FILE_BOXES.has(type)) ??
    boxes.find(({ type }) => !KNOWN_META_BOXES.has(type));
  if (unknown) {
    refuse(`The photo has a \`${unknown.type}\` box, which may not stay right in a new photo.`);
  }
  if (fileBoxes.filter(({ type }) => type === 'meta').length > 1) {
    refuse('The photo has more than one `meta` box.');
  }
  // After its version and flags and four zero bytes, a `hdlr` box says what the `meta` box is for.
  if (boxOf(boxes, 'hdlr')?.content.toString('latin1', 8, 12) !== 'pict') {
    refuse('The photo’s `meta` box doesn’t describe a picture.');
  }
}

/** Refuses a photo in which an item is partly in the `meta` box itself or past the end of the file. */
export function refuseMisplacedItems(fileSize: number, photo: PhotoItems) {
  const { end, start } = photo.meta;
  const runs = photo.locations
    .filter(({ holder }) => holder === 'file')
    .flatMap((location) => runsOf(photo, location));
  if (runs.some(({ length, position }) => position + length > fileSize)) {
    refuse('The photo is cut short.');
  }
  if (runs.some((run) => doRunsOverlap(run, { length: end - start, position: start }))) {
    refuse('An item of the photo is in its `meta` box.');
  }
}

/** Refuses to change `runs`, the content of `item`, if another item has some of the same bytes. */
export function refuseSharedBytes(photo: PhotoItems, item: Item, runs: ByteRun[]) {
  const others = photo.locations
    .filter(({ id }) => id !== item.id)
    .flatMap((location) => runsOf(photo, location));
  if (runs.some((run) => others.some((other) => doRunsOverlap(run, other)))) {
    refuse('Two items of the photo share their bytes.');
  }
}
