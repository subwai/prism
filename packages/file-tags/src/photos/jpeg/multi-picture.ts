import { growthBefore, type Replacement } from '#file-replacements';
import { APP2, type JpegLayout, type JpegSegment, readContent } from '#photos/jpeg/segments';
import { findTagValue, readFirstDirectory, readLong } from '#photos/tiff-ifd';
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
  const directory = readFirstDirectory(bytes);
  if (directory === null) {
    return refuse('The JPEG’s list of images can’t be read.');
  }
  const list = findTagValue(bytes, directory, IMAGE_LIST);
  if (list === null) {
    // Each further image has a segment like this too, which only describes itself.
    return [];
  }
  if (list.position + list.length > bytes.length) {
    return refuse('The JPEG’s list of images can’t be read.');
  }
  const { isLittleEndian } = directory;
  const listStart = segment.contentStart + MPF_NAME.length;
  const images = Buffer.from(bytes.subarray(list.position, list.position + list.length));
  const add = (at: number, growth: number) => {
    const value = readLong(images, at, isLittleEndian) + growth;
    if (value < 0 || value > MAX_LONG) {
      refuse('The JPEG’s list of images can’t be read.');
    }
    return isLittleEndian ? images.writeUInt32LE(value, at) : images.writeUInt32BE(value, at);
  };
  // Every edit is before the image data, so all of it moves what comes after.
  const growth = growthBefore(edits, scanStart);
  for (let image = 0; image + LISTED_IMAGE_BYTES <= images.length; image += LISTED_IMAGE_BYTES) {
    const start = readLong(images, image + START_AT, isLittleEndian);
    const size = readLong(images, image + SIZE_AT, isLittleEndian);
    if (start === 0 && size > 0) {
      add(image + SIZE_AT, growth);
    } else if (start > 0) {
      if (listStart + start < scanStart) {
        refuse('The JPEG lists an image that isn’t after its own.');
      }
      add(image + START_AT, growth - growthBefore(edits, listStart));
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
