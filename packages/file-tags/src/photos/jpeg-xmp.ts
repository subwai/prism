import { APP1, type JpegSegment, readJpegSegments } from '#photos/jpeg-segments';
import { EXIF_RATING, EXIF_RATING_PERCENT, readFirstDirectoryTags } from '#photos/tiff-ifd';
import type { WindowedFile } from '#windowed-file';
import { decodePacket } from '#xmp-encoding';

// A JPEG keeps XMP and EXIF in APP1 segments, each told apart by a name at the start of its
// content. An XMP packet too long for one segment's 64 KB goes on in "extended XMP" segments.

/** What starts an APP1 segment that holds XMP: its namespace and a zero byte. */
const XMP_NAME = 'http://ns.adobe.com/xap/1.0/\0';
/** What starts an APP1 segment that holds the rest of an XMP packet too long for one segment. */
const EXTENDED_XMP_NAME = 'http://ns.adobe.com/xmp/extension/\0';
/** What starts an APP1 segment that holds EXIF. */
const EXIF_NAME = 'Exif\0\0';
/** EXIF's `Rating` and `RatingPercent`, which Windows writes. */
const EXIF_RATING_TAGS = [EXIF_RATING, EXIF_RATING_PERCENT];

/** Where a JPEG keeps its XMP packet, and the packet as it was read. */
export interface PacketInFile {
  /** Where the packet's text starts. */
  position: number;
  /** Its text, as UTF-8, without the zero bytes some apps pad it with. */
  bytes: Buffer;
  text: string;
}

/** Where the photo's XMP packet is, or why its rating can't be written in place. */
export type PacketSearch =
  | { kind: 'found'; packet: PacketInFile }
  | { kind: 'no-packet' }
  | { kind: 'not-in-place'; reason: string };

/** Whether `segment`'s content starts with `name`. */
async function startsWith(file: WindowedFile, segment: JpegSegment, name: string) {
  if (segment.contentLength < name.length) {
    return false;
  }
  const start = await file.read(segment.contentStart, name.length);
  return start.toString('latin1') === name;
}

/** The APP1 segments that start with `name`. */
async function segmentsNamed(file: WindowedFile, segments: JpegSegment[], name: string) {
  const named: JpegSegment[] = [];
  for (const segment of segments) {
    if (segment.marker === APP1 && (await startsWith(file, segment, name))) {
      named.push(segment);
    }
  }
  return named;
}

/**
 * Why the photo's EXIF keeps its rating from being written in place, or `null` if it doesn't. A
 * rating Windows wrote there would show instead of the new one in some apps, and taking it out
 * changes the EXIF's length, so a photo with one is written anew. So is one whose EXIF can't be
 * read, as it may hold one.
 */
async function exifStopsInPlaceWrite(file: WindowedFile, segments: JpegSegment[]) {
  for (const segment of await segmentsNamed(file, segments, EXIF_NAME)) {
    const tiff = await file.read(
      segment.contentStart + EXIF_NAME.length,
      segment.contentLength - EXIF_NAME.length,
    );
    const tags = readFirstDirectoryTags(tiff);
    if (tags === null) {
      return 'Its EXIF can’t be read.';
    }
    if (EXIF_RATING_TAGS.some((tag) => tags.has(tag))) {
      return 'Its EXIF holds a rating.';
    }
  }
  return null;
}

/** The packet in the XMP segment `segment`, or why it can't be edited in place. */
async function readPacket(file: WindowedFile, segment: JpegSegment): Promise<PacketSearch> {
  const position = segment.contentStart + XMP_NAME.length;
  const content = await file.read(position, segment.contentLength - XMP_NAME.length);
  const text = decodePacket(content);
  if (text === null) {
    return { kind: 'not-in-place', reason: 'Its XMP segment holds no XMP packet.' };
  }
  const bytes = Buffer.from(text);
  // Text that isn't valid UTF-8 would come back as other bytes, of another length.
  if (!bytes.equals(content.subarray(0, bytes.length))) {
    return { kind: 'not-in-place', reason: 'Its XMP isn’t valid UTF-8.' };
  }
  if (/<\?xpacket\s+end\s*=\s*["']r["']/u.test(text)) {
    return { kind: 'not-in-place', reason: 'Its XMP is marked as not to be edited in place.' };
  }
  return { kind: 'found', packet: { bytes, position, text } };
}

/** Finds the photo's one XMP packet, refusing a packet split over several segments. */
async function findPacket(file: WindowedFile, segments: JpegSegment[]): Promise<PacketSearch> {
  if ((await segmentsNamed(file, segments, EXTENDED_XMP_NAME)).length > 0) {
    return { kind: 'not-in-place', reason: 'Its XMP is split over several segments.' };
  }
  const found = await segmentsNamed(file, segments, XMP_NAME);
  const [segment] = found;
  if (segment === undefined) {
    return { kind: 'no-packet' };
  }
  if (found.length > 1) {
    return { kind: 'not-in-place', reason: 'It holds more than one XMP packet.' };
  }
  return readPacket(file, segment);
}

/**
 * Finds the XMP packet that keeps the rating of the JPEG `file`, or says why its rating can't be
 * written there: a file that isn't a JPEG, a packet split over several segments, or EXIF that
 * holds a rating too. It reads only the photo's segment headers, its EXIF and its XMP.
 */
export async function findJpegRatingPacket(file: WindowedFile): Promise<PacketSearch> {
  const segments = await readJpegSegments(file);
  if (segments === null) {
    return { kind: 'not-in-place', reason: 'It isn’t laid out as a JPEG.' };
  }
  const exifProblem = await exifStopsInPlaceWrite(file, segments);
  if (exifProblem !== null) {
    return { kind: 'not-in-place', reason: exifProblem };
  }
  return findPacket(file, segments);
}
