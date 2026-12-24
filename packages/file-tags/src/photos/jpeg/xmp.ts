import type { Replacement } from '#file-replacements';
import { isExif } from '#photos/jpeg/exif';
import {
  APP0,
  APP1,
  type JpegLayout,
  type JpegSegment,
  readContent,
  replaceSegment,
  segmentOf,
} from '#photos/jpeg/segments';
import { xmpTextOf } from '#photos/photo-format';
import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';
import {
  asWritablePacket,
  encodePacket,
  encodePacketWithRoom,
  isReadOnlyPacket,
} from '#xmp-encoding';
import { holdsXmpTags } from '#xmp-tags';

// A JPEG keeps its XMP packet in an APP1 segment, which holds 64 KB at most. What doesn't fit,
// such as a depth map, goes on in "extended XMP" segments: a second packet, cut into pieces. The
// first packet names the second by its checksum, so the first can change while the second stays.
// The rules are in part 3 of the XMP specification, section 1.1.3.

/** What starts an APP1 segment that holds XMP: its namespace and a zero byte. */
const XMP_NAME = 'http://ns.adobe.com/xap/1.0/\0';
/** What starts an APP1 segment that holds a piece of extended XMP. */
const EXTENDED_XMP_NAME = 'http://ns.adobe.com/xmp/extension/\0';

/** The two bytes that start the image, "start of image", before its first segment. */
const IMAGE_START_BYTES = 2;

/** The longest packet the specification allows in one segment. */
const MAX_PACKET_BYTES = 65_502;

/** After a piece's name: the whole packet's checksum, 32 letters, its length, and the piece's place. */
const CHECKSUM_BYTES = 32;
const PIECE_HEADER_BYTES = CHECKSUM_BYTES + 4 + 4;

/** Where a JPEG keeps its XMP packet, and the packet's text. */
export interface JpegXmp {
  segment: JpegSegment;
  /** Its text, without the zero bytes some apps pad it with. */
  packet: string;
}

/** A piece of extended XMP. */
interface ExtendedPiece {
  /** The checksum of the whole packet it is a piece of. */
  checksum: string;
  /** How many bytes the whole packet takes. */
  packetLength: number;
  /** Where the piece goes in the whole packet. */
  offset: number;
  bytes: Buffer;
}

async function readPiece(file: WindowedFile, segment: JpegSegment): Promise<ExtendedPiece> {
  const content = await readContent(file, segment, EXTENDED_XMP_NAME.length);
  if (content.length < PIECE_HEADER_BYTES) {
    refuse('The JPEG’s extended XMP is cut short.');
  }
  return {
    bytes: content.subarray(PIECE_HEADER_BYTES),
    checksum: content.toString('latin1', 0, CHECKSUM_BYTES),
    offset: content.readUInt32BE(CHECKSUM_BYTES + 4),
    packetLength: content.readUInt32BE(CHECKSUM_BYTES),
  };
}

/** The packet that `segments` of extended XMP hold together, refused if a piece is missing. */
async function readExtendedPacket(file: WindowedFile, segments: JpegSegment[]): Promise<string> {
  const pieces: ExtendedPiece[] = [];
  for (const segment of segments) {
    pieces.push(await readPiece(file, segment));
  }
  pieces.sort((one, other) => one.offset - other.offset);
  const [first] = pieces;
  let length = 0;
  for (const { bytes, checksum, offset, packetLength } of pieces) {
    if (checksum !== first?.checksum || packetLength !== first.packetLength || offset !== length) {
      refuse('The JPEG’s extended XMP doesn’t add up.');
    }
    length += bytes.length;
  }
  if (length !== first?.packetLength) {
    refuse('The JPEG’s extended XMP doesn’t add up.');
  }
  return Buffer.concat(pieces.map(({ bytes }) => bytes)).toString('utf8');
}

/**
 * The JPEG's one XMP packet, or `null` if it has none. Refuses two packets, XMP under a name other
 * programs may still read, and tags in extended XMP, which would contradict new ones in the packet.
 */
export async function findXmp(
  file: WindowedFile,
  { segments }: JpegLayout,
): Promise<JpegXmp | null> {
  const named = segments.filter(({ marker, name }) => marker === APP1 && name.startsWith('http'));
  const packets = named.filter(({ name }) => name.startsWith(XMP_NAME));
  const extended = named.filter(({ name }) => name.startsWith(EXTENDED_XMP_NAME));
  if (packets.length + extended.length < named.length) {
    refuse('The JPEG holds XMP under a name that isn’t XMP’s.');
  }
  if (extended.length > 0 && holdsXmpTags(await readExtendedPacket(file, extended))) {
    refuse('The JPEG keeps tags in extended XMP.');
  }
  const [segment, second] = packets;
  if (second) {
    refuse('The JPEG holds more than one XMP packet.');
  }
  if (!segment) {
    return null;
  }
  return { packet: xmpTextOf(await readContent(file, segment, XMP_NAME.length)), segment };
}

/**
 * Where a first XMP segment goes: right after EXIF, as readers expect, or else after JFIF, which
 * has to come first. That is also before the list of further images, whose offsets then stay right.
 */
function placeForXmp({ segments }: JpegLayout): number {
  const lastExif = segments.findLast((segment) => isExif(segment));
  if (lastExif) {
    return lastExif.end;
  }
  const firstOther = segments.findIndex(({ marker }) => marker !== APP0);
  const headers = firstOther === -1 ? segments : segments.slice(0, firstOther);
  return headers.at(-1)?.end ?? IMAGE_START_BYTES;
}

/**
 * A segment holding `packet`, with room for later edits: 2 KB, or as much as fits. A packet too
 * long for one segment is refused: only ExifTool splits one.
 */
function xmpSegment(packet: string): Buffer {
  const writable = asWritablePacket(packet);
  const roomy = encodePacketWithRoom(writable);
  const bytes = roomy.length <= MAX_PACKET_BYTES ? roomy : encodePacket(writable, MAX_PACKET_BYTES);
  if (bytes === null) {
    refuse('The XMP is too long for one segment of a JPEG.');
  }
  return segmentOf(APP1, Buffer.concat([Buffer.from(XMP_NAME, 'latin1'), bytes]));
}

/**
 * What makes `packet` the JPEG's XMP in the place of `old`: written over it at the same length if
 * it leaves room for that, so nothing else in the photo moves, or else in a new segment.
 */
export function xmpEdits(
  layout: JpegLayout,
  old: JpegXmp | null,
  packet: string | null,
): Replacement[] {
  if (packet === null || packet === old?.packet) {
    return [];
  }
  if (old === null) {
    return [{ bytes: xmpSegment(packet), length: 0, position: placeForXmp(layout) }];
  }
  const fitted = isReadOnlyPacket(old.packet)
    ? null
    : encodePacket(packet, Buffer.byteLength(old.packet));
  if (fitted === null) {
    return [replaceSegment(old.segment, xmpSegment(packet))];
  }
  const position = old.segment.contentStart + XMP_NAME.length;
  return [{ bytes: fitted, length: fitted.length, position }];
}
