import type { Replacement } from '#file-replacements';
import { type NewPhotoMetadata, type PhotoFormat, xmpTextOf } from '#photos/photo-format';
import {
  type ByteOrder,
  type DirectoryEntry,
  directoryLength,
  directoryOf,
  entryPointingAt,
  EXIF_KEYWORDS,
  findEntry,
  placeOutsideEntry,
  readTiffHeader,
  withoutTags,
} from '#photos/tiff-ifd';
import { refuseRawImages, refuseRawSignature } from '#photos/tiff/camera-raw';
import {
  readFirstDirectory,
  readLaterDirectories,
  readValue,
  type TiffDirectory,
} from '#photos/tiff/tiff-directories';
import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';
import { encodePacket, encodePacketWithRoom } from '#xmp-encoding';

// A TIFF is an 8-byte header that says where the first directory is, and directories and image
// data anywhere after it, each found by its place in the file. So nothing in it may move: an edit
// changes bytes where they are, at their own length, or adds new ones at the end.
//
// XMP is the value of a tag in the first directory. New XMP takes the old one's place where it
// fits. Where it doesn't, or there was none, it goes at the end of the file, after a new first
// directory that points at it, and the header is made to point there. What the old directory and
// the old XMP took stays as it was: nothing leads to them any more, and another page may share
// that XMP, or a value that lies among them. It costs a few KB, rarely more than once, as new XMP
// has room for later edits.
//
// The rules come from the TIFF 6.0 specification, part 3 of the XMP one, and ExifTool's
// WriteExif.pl.

/** Where the header says where the first directory is. */
const FIRST_DIRECTORY_POINTER = 4;
/** The largest place in the file that a TIFF, whose offsets are four bytes, can point at. */
const MAX_POSITION = 0xff_ff_ff_ff;

/** The tag whose value is the XMP packet. */
const XMP = 0x02_bc;
/** The tag that holds IPTC, the older metadata of news agencies, which has keywords too. */
const IPTC = 0x83_bb;
/** The tag that holds Photoshop's own data, which can have a copy of the IPTC. */
const PHOTOSHOP = 0x86_49;
/** What starts a keyword in IPTC: a marker, record 2 and dataset 25. */
const IPTC_KEYWORD = Buffer.from([0x1c, 0x02, 0x19]);
/** What IPTC starts with. */
const IPTC_MARKER = 0x1c;

/** The types of values that are bytes, text and bytes of no known meaning. */
const BYTE = 1;
const ASCII = 2;
const UNDEFINED = 7;

/**
 * The longest value copied beside a new directory. The camera's name, dates and keywords are far
 * shorter; some scientific images describe themselves in megabytes of text.
 */
const MAX_COPIED_BYTES = 4096;

/** The entry for the TIFF's XMP packet, or `null` if it has none. */
function findXmpEntry(directory: TiffDirectory): DirectoryEntry | null {
  const entry = findEntry(directory, XMP);
  if (entry && entry.type !== BYTE && entry.type !== UNDEFINED) {
    refuse('The TIFF’s XMP isn’t kept as bytes.');
  }
  return entry;
}

async function readXmp(file: WindowedFile): Promise<string | null> {
  const directory = await readFirstDirectory(file);
  const entry = findXmpEntry(directory);
  return entry && xmpTextOf(await readValue(file, entry, directory.order));
}

/** Refuses a TIFF with keywords in IPTC, which would contradict the new ones in its XMP. */
async function refuseIptcKeywords(file: WindowedFile, directory: TiffDirectory): Promise<void> {
  const { order } = directory;
  const iptcEntry = findEntry(directory, IPTC);
  if (iptcEntry) {
    const iptc = await readValue(file, iptcEntry, order);
    // Some programs swapped its bytes by mistake, four at a time, which hides its keywords.
    if (iptc[0] !== IPTC_MARKER || iptc.includes(IPTC_KEYWORD)) {
      refuse('The TIFF keeps keywords in IPTC, which can’t be edited.');
    }
  }
  const photoshopEntry = findEntry(directory, PHOTOSHOP);
  if (photoshopEntry && (await readValue(file, photoshopEntry, order)).includes(IPTC_KEYWORD)) {
    refuse('The TIFF may keep keywords in Photoshop’s data, which can’t be edited.');
  }
}

/** Refuses a directory whose tags aren't in order, once each, as a new one couldn't be right. */
function refuseUnsorted({ entries }: TiffDirectory): void {
  if (entries.some(({ tag }, index) => tag <= (entries[index - 1]?.tag ?? -1))) {
    refuse('The tags of the TIFF aren’t in order.');
  }
}

/** What takes `tags` out of `directory` where it is, if it holds any of them. */
function directoryReplacements(
  { bytes, entries, order, position }: TiffDirectory,
  tags: ReadonlySet<number>,
): Replacement[] {
  return entries.some(({ tag }) => tags.has(tag))
    ? [{ bytes: withoutTags(bytes, tags, order), length: bytes.length, position }]
    : [];
}

/** What puts `packet` where the TIFF's XMP is, or `null` if it has none or it doesn't fit there. */
async function packetInPlace(
  file: WindowedFile,
  directory: TiffDirectory,
  packet: string,
): Promise<Replacement | null> {
  const entry = findXmpEntry(directory);
  const place = entry && placeOutsideEntry(entry, directory.order);
  if (!entry || !place) {
    return null;
  }
  // Only the text is known to be the packet's own: what looks like padding after it may not be.
  const oldText = xmpTextOf(await readValue(file, entry, directory.order));
  const length = Buffer.byteLength(oldText);
  const bytes = encodePacket(packet, length);
  return bytes && { bytes, length, position: place.position };
}

/** `bytes` with a zero byte after them if their length is odd, as TIFF's offsets must be even. */
function atEvenLength(bytes: Buffer): Buffer {
  return bytes.length % 2 === 0 ? bytes : Buffer.concat([bytes, Buffer.alloc(1)]);
}

/** Whether `entry` holds text about the photo, such as its camera, or keywords. */
function holdsText({ tag, type }: DirectoryEntry): boolean {
  return type === ASCII || tag === EXIF_KEYWORDS || tag === IPTC;
}

/**
 * Whether the value of `entry` goes beside a new directory too, rather than only staying where it
 * is. Readers such as `exifr` read a directory with what follows it, in one go, and look for text
 * only there. Text means the same wherever it is, unlike values that may hold offsets.
 */
function isCopiedBeside(entry: DirectoryEntry, order: ByteOrder): boolean {
  const place = holdsText(entry) ? placeOutsideEntry(entry, order) : null;
  return place !== null && place.length <= MAX_COPIED_BYTES;
}

/** An entry for a new directory. */
interface NewEntry {
  entry: Omit<DirectoryEntry, 'bytes'>;
  /** The value to put after the directory, or the whole entry as it was if its value stays. */
  content: { kind: 'new-value'; value: Buffer } | { kind: 'as-it-was'; bytes: Buffer };
}

/** The entries of a new first directory, with `packet` as its XMP and without `exifTagsToRemove`. */
async function newEntries(
  file: WindowedFile,
  { entries: oldEntries, order }: TiffDirectory,
  { exifTagsToRemove, packet }: { exifTagsToRemove: ReadonlySet<number>; packet: Buffer },
): Promise<NewEntry[]> {
  const entries: NewEntry[] = [
    {
      content: { kind: 'new-value', value: packet },
      entry: { count: packet.length, tag: XMP, type: BYTE },
    },
  ];
  for (const entry of oldEntries) {
    if (entry.tag !== XMP && !exifTagsToRemove.has(entry.tag)) {
      const content: NewEntry['content'] = isCopiedBeside(entry, order)
        ? { kind: 'new-value', value: await readValue(file, entry, order) }
        : { bytes: entry.bytes, kind: 'as-it-was' };
      entries.push({ content, entry });
    }
  }
  return entries.toSorted((one, other) => one.entry.tag - other.entry.tag);
}

/** What puts a directory of `entries` at the end of the file, and makes it the first one. */
function appendedDirectory(
  file: WindowedFile,
  { next, order }: TiffDirectory,
  entries: NewEntry[],
): Replacement[] {
  const padding = Buffer.alloc(file.size % 2);
  const position = file.size + padding.length;
  const values: Buffer[] = [];
  let end = position + directoryLength(entries.length);
  const entryBytes = entries.map(({ content, entry }) => {
    if (content.kind === 'as-it-was') {
      return content.bytes;
    }
    const value = atEvenLength(content.value);
    const valuePosition = end;
    values.push(value);
    end += value.length;
    if (end > MAX_POSITION) {
      refuse('The TIFF has no room for more: it would be over 4 GB.');
    }
    return entryPointingAt(entry, valuePosition, order);
  });
  const pointer = Buffer.alloc(4);
  order.writeLong(pointer, position, 0);
  const directory = directoryOf(entryBytes, next, order);
  return [
    { bytes: pointer, length: pointer.length, position: FIRST_DIRECTORY_POINTER },
    { bytes: Buffer.concat([padding, directory, ...values]), length: 0, position: file.size },
  ];
}

async function planNewPhoto(
  file: WindowedFile,
  { exifTagsToRemove, packet, replacesKeywords }: NewPhotoMetadata,
): Promise<Replacement[]> {
  await refuseRawSignature(file);
  const directory = await readFirstDirectory(file);
  refuseUnsorted(directory);
  await refuseRawImages(file, [directory, ...(await readLaterDirectories(file, directory))]);
  if (replacesKeywords) {
    await refuseIptcKeywords(file, directory);
  }
  if (packet === null) {
    return directoryReplacements(directory, exifTagsToRemove);
  }
  const inPlace = await packetInPlace(file, directory, packet);
  if (inPlace) {
    return [...directoryReplacements(directory, exifTagsToRemove), inPlace];
  }
  const entries = await newEntries(file, directory, {
    exifTagsToRemove,
    packet: encodePacketWithRoom(packet),
  });
  return appendedDirectory(file, directory, entries);
}

/** TIFF photos, of any number of pages. */
export const tiffFormat: PhotoFormat = {
  planNewPhoto,
  readXmp,
  startsAs: (start) => readTiffHeader(start) !== null,
};
