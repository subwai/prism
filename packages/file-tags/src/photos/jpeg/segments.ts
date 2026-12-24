import type { Replacement } from '#file-replacements';
import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';

// A JPEG file is a list of segments. Each starts with a marker, the byte 0xFF and a byte that
// says what the segment is, and most then give their length in two bytes, which counts those two
// bytes but not the marker. Metadata sits in "application" segments near the start of the file:
// APP1, marker 0xE1, holds EXIF or XMP, told apart by a name at the start of its content. The
// compressed image follows the "start of scan" marker, 0xDA, which has no length that covers it,
// so the list of segments is read only up to there.

/** A segment of a JPEG file before its image data. */
export interface JpegSegment {
  /** The byte after 0xFF that says what the segment is, such as 0xE1 for APP1. */
  marker: number;
  /** The first bytes of its content, one character each, which name what it holds. */
  name: string;
  /** Where it starts, at its marker. */
  position: number;
  /** Where its content starts, after its marker and length. */
  contentStart: number;
  /** Where it ends, and the next one starts. */
  end: number;
}

/** What a JPEG holds before its image data, and where that starts. */
export interface JpegLayout {
  /** Its segments, in order. */
  segments: JpegSegment[];
  /** Where the "start of scan" is: no metadata comes after it. */
  scanStart: number;
}

/** APP0, which holds JFIF, the header most JPEGs start with. */
export const APP0 = 0xe0;
/** APP1, which holds EXIF or XMP. */
export const APP1 = 0xe1;
/** APP2, which holds colour profiles and the list of a file's further images. */
export const APP2 = 0xe2;
/** APP13, which holds Photoshop's data, IPTC among it. */
export const APP13 = 0xed;

/** "Start of scan": the compressed image follows, so no more metadata does. */
const START_OF_SCAN = 0xda;
/** The lowest marker of a segment with a length. JPEG gives those below it no use. */
const FIRST_SEGMENT_MARKER = 0xc0;

/** A segment's marker and length. */
const HEADER_BYTES = 4;
/** How much of each segment's content is read to tell what it holds: more than any name takes. */
const NAME_BYTES = 40;
/** More segments than any real photo has, so a damaged file can't fill the memory with them. */
const MAX_SEGMENTS = 10_000;

/** Whether `marker` stands alone, with no length or content after it. */
function standsAlone(marker: number) {
  // TEM, and the restart markers RST0 to RST7.
  return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7);
}

/** Whether `marker` starts a segment with a length: not the start or the end of an image. */
function hasLength(marker: number) {
  return marker >= FIRST_SEGMENT_MARKER && marker !== 0xd8 && marker !== 0xd9;
}

/** Whether a file that starts with `start` is a JPEG: with the marker "start of image". */
export function startsAsJpeg(start: Buffer): boolean {
  return start[0] === 0xff && start[1] === 0xd8;
}

/**
 * The segments of the JPEG `file` before its image data. Refuses a file that isn't a JPEG, or
 * whose segments don't fit in it. It reads only the start of each segment, a few bytes, which
 * the file's windows hold many of at once.
 */
export async function readJpegLayout(file: WindowedFile): Promise<JpegLayout> {
  if (!startsAsJpeg(await file.read(0, 2))) {
    refuse('It isn’t a JPEG.');
  }
  const segments: JpegSegment[] = [];
  let position = 2;
  while (position < file.size && segments.length < MAX_SEGMENTS) {
    const header = await file.read(position, HEADER_BYTES + NAME_BYTES);
    const [first, marker] = header;
    if (first !== 0xff || marker === undefined) {
      break;
    }
    if (marker === 0xff) {
      // A fill byte before the marker, which JPEG allows.
      position += 1;
    } else if (marker === START_OF_SCAN) {
      return { scanStart: position, segments };
    } else if (standsAlone(marker)) {
      position += 2;
    } else {
      if (!hasLength(marker) || header.length < HEADER_BYTES || header.readUInt16BE(2) < 2) {
        break;
      }
      const contentStart = position + HEADER_BYTES;
      const end = position + 2 + header.readUInt16BE(2);
      const nameEnd = Math.min(HEADER_BYTES + NAME_BYTES, end - position);
      const name = header.toString('latin1', HEADER_BYTES, nameEnd);
      segments.push({ contentStart, end, marker, name, position });
      position = end;
    }
  }
  return refuse('The JPEG’s segments don’t add up.');
}

/** The content of `segment` after its first `skipped` bytes. */
export function readContent(
  file: WindowedFile,
  { contentStart, end }: JpegSegment,
  skipped: number,
): Promise<Buffer> {
  return file.read(contentStart + skipped, end - contentStart - skipped);
}

/** A whole segment holding `content`, 65,533 bytes at most, as the length counts itself. */
export function segmentOf(marker: number, content: Buffer): Buffer {
  const header = Buffer.from([0xff, marker, 0, 0]);
  header.writeUInt16BE(content.length + 2, 2);
  return Buffer.concat([header, content]);
}

/** What puts `bytes`, a whole segment or none, in the place of `segment`. */
export function replaceSegment({ end, position }: JpegSegment, bytes: Buffer): Replacement {
  return { bytes, length: end - position, position };
}
