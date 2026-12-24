import { movedPositionOf, type Replacement } from '#file-replacements';
import { APP2, type JpegLayout, type JpegSegment, readContent } from '#photos/jpeg/segments';
import { findEntry, placeOutsideEntry, readFirstDirectoryIn } from '#photos/tiff-ifd';
import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';

// A Multi-Picture Format file is a JPEG with further whole JPEGs after it, such as a larger
// preview, or the map of highlights an HDR photo is shown with. An APP2 segment in the first lists
// them all, laid out as TIFF is, with 16 bytes for each: its kind, its size, and where it starts,
// counted from the list's TIFF header. The first image has 0 there instead, for the start of the
// file. The rules are in CIPA's DC-007 specification. ExifTool leaves the list as it was.

const MPF_NAME = 'MPF\0';
/** The tag that holds the list of images. */
const IMAGE_LIST = 0xb0_02;
const LISTED_IMAGE_BYTES = 16;
/** Where a listed image's size and start are in its 16 bytes. */
const SIZE_AT = 4;
const START_AT = 8;
const MAX_LONG = 0xff_ff_ff_ff;

/** What keeps the list in `segment` right once `edits` are made. */
async function listEdits(
  file: WindowedFile,
  { segment, scanStart, edits }: { segment: JpegSegment; scanStart: number; edits: Replacement[] },
): Promise<Replacement[]> {
  const bytes = await readContent(file, segment, MPF_NAME.length);
  const directory = readFirstDirectoryIn(bytes);
  if (directory === null) {
    return refuse('The JPEG’s list of images can’t be read.');
  }
  const { order } = directory;
  const entry = findEntry(directory, IMAGE_LIST);
  if (entry === null) {
    // Each further image has a segment like this too, which only describes itself.
    return [];
  }
  const list = placeOutsideEntry(entry, order);
  if (list === null || list.position + list.length > bytes.length) {
    return refuse('The JPEG’s list of images can’t be read.');
  }
  const images = Buffer.from(bytes.subarray(list.position, list.position + list.length));
  const write = (value: number, at: number) => {
    if (value > MAX_LONG) {
      refuse('The JPEG’s list of images can’t be read.');
    }
    order.writeLong(images, value, at);
  };
  const listStart = segment.contentStart + MPF_NAME.length;
  const newListStart = movedPositionOf({ length: 0, position: listStart }, edits);
  for (let image = 0; image + LISTED_IMAGE_BYTES <= images.length; image += LISTED_IMAGE_BYTES) {
    const start = order.readLong(images, image + START_AT);
    const size = order.readLong(images, image + SIZE_AT);
    if (start === 0 && size > 0) {
      // The first image starts the file, so its size is also where it ends.
      write(movedPositionOf({ length: 0, position: size }, edits), image + SIZE_AT);
    } else if (start > 0) {
      const position = listStart + start;
      if (position < scanStart) {
        refuse('The JPEG lists an image that isn’t after its own.');
      }
      write(movedPositionOf({ length: size, position }, edits) - newListStart, image + START_AT);
    }
  }
  return [{ bytes: images, length: images.length, position: listStart + list.position }];
}

/** What keeps the list of the file's images right once `edits` are made. */
export async function multiPictureEdits(
  file: WindowedFile,
  { segments, scanStart }: JpegLayout,
  edits: Replacement[],
): Promise<Replacement[]> {
  const lists: Replacement[] = [];
  for (const segment of segments) {
    if (segment.marker === APP2 && segment.name.startsWith(MPF_NAME)) {
      lists.push(...(await listEdits(file, { edits, scanStart, segment })));
    }
  }
  return lists;
}
