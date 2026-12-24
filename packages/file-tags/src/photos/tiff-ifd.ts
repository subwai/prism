import { refuse } from '#tags-error';

// EXIF is laid out as TIFF is: a header that says the byte order, "II" for little-endian or "MM"
// for big-endian, then the number 42 and where the first directory of tags is. A directory, an
// "IFD", is a count and then 12 bytes for each tag: its number, its type, how many values it has,
// and the values themselves or where they are. Offsets count from the start of the header.

/** The size of the header: the byte order, the number 42, and where the first directory is. */
export const TIFF_HEADER_BYTES = 8;
/** The size of the count a directory starts with. */
const COUNT_BYTES = 2;
/** The size of one tag's entry in a directory. */
const ENTRY_BYTES = 12;
/** What follows a directory's entries: where the next directory is, or 0. */
const NEXT_DIRECTORY_BYTES = 4;

/**
 * The size of one value of each type, by the type's number, as TIFF 6.0 and ExifTool give them:
 * BYTE, ASCII, SHORT, LONG, RATIONAL, their signed kinds, UNDEFINED, FLOAT, DOUBLE and IFD.
 */
const TYPE_BYTES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
/** Values that take no more than this are in the entry itself. */
const BYTES_IN_ENTRY = 4;
/** Where in an entry the values, or where they are, start. */
const VALUE_IN_ENTRY = 8;

/** The tags Windows keeps a rating in: the stars, and the percentage. */
export const EXIF_RATING = 0x47_46;
export const EXIF_RATING_PERCENT = 0x47_49;
/** The tag Windows keeps keywords in. */
export const EXIF_KEYWORDS = 0x9c_9e;

/** Reads and writes numbers in the byte order a file is in: shorts of 2 bytes, longs of 4. */
export interface ByteOrder {
  readShort: (bytes: Buffer, at: number) => number;
  readLong: (bytes: Buffer, at: number) => number;
  writeShort: (bytes: Buffer, value: number, at: number) => void;
  writeLong: (bytes: Buffer, value: number, at: number) => void;
}

const LITTLE_ENDIAN: ByteOrder = {
  readLong: (bytes, at) => bytes.readUInt32LE(at),
  readShort: (bytes, at) => bytes.readUInt16LE(at),
  writeLong: (bytes, value, at) => bytes.writeUInt32LE(value, at),
  writeShort: (bytes, value, at) => bytes.writeUInt16LE(value, at),
};

const BIG_ENDIAN: ByteOrder = {
  readLong: (bytes, at) => bytes.readUInt32BE(at),
  readShort: (bytes, at) => bytes.readUInt16BE(at),
  writeLong: (bytes, value, at) => bytes.writeUInt32BE(value, at),
  writeShort: (bytes, value, at) => bytes.writeUInt16BE(value, at),
};

/** What the header of TIFF data says. */
export interface TiffHeader {
  order: ByteOrder;
  /** Where the first directory starts. */
  firstDirectory: number;
}

/** The header `bytes` starts with, or `null` if it isn't TIFF's. */
export function readTiffHeader(bytes: Buffer): TiffHeader | null {
  const orderName = bytes.toString('latin1', 0, 2);
  if (bytes.length < TIFF_HEADER_BYTES || (orderName !== 'II' && orderName !== 'MM')) {
    return null;
  }
  const order = orderName === 'II' ? LITTLE_ENDIAN : BIG_ENDIAN;
  return order.readShort(bytes, 2) === 42
    ? { firstDirectory: order.readLong(bytes, 4), order }
    : null;
}

/** How many bytes a directory of `entryCount` entries takes, from its count to its end. */
export function directoryLength(entryCount: number): number {
  return COUNT_BYTES + entryCount * ENTRY_BYTES + NEXT_DIRECTORY_BYTES;
}

/** A tag's entry in a directory. */
export interface DirectoryEntry {
  /** The tag's number. */
  tag: number;
  /** The number of the type of its values, such as 1 for bytes. */
  type: number;
  /** How many values it has. */
  count: number;
  /** The whole entry as it is kept, whose last four bytes are the values or where they are. */
  bytes: Buffer;
}

/** The entries of the directory `bytes` starts with, which must hold all of them. */
export function readEntries(bytes: Buffer, order: ByteOrder): DirectoryEntry[] {
  return Array.from({ length: order.readShort(bytes, 0) }, (_unused, index) => {
    const start = COUNT_BYTES + index * ENTRY_BYTES;
    return {
      bytes: bytes.subarray(start, start + ENTRY_BYTES),
      count: order.readLong(bytes, start + 4),
      tag: order.readShort(bytes, start),
      type: order.readShort(bytes, start + 2),
    };
  });
}

/** The one entry of a directory for `tag`, or `null` if it has none. */
export function findEntry(
  { entries }: { entries: DirectoryEntry[] },
  tag: number,
): DirectoryEntry | null {
  const [entry, second] = entries.filter((each) => each.tag === tag);
  if (second) {
    refuse('The photo has the same tag twice.');
  }
  return entry ?? null;
}

/** How many bytes the values of `entry` take, refused if their type is unknown. */
function valueLength({ count, type }: DirectoryEntry): number {
  const typeBytes = TYPE_BYTES[type] ?? 0;
  if (typeBytes === 0) {
    refuse('The photo has a tag of an unknown type.');
  }
  return typeBytes * count;
}

/** Where the values of an entry are, counted from the start of the TIFF data. */
export interface ValuePlace {
  position: number;
  length: number;
}

/** Where the values of `entry` are if they are outside it, or `null` if it holds them itself. */
export function placeOutsideEntry(entry: DirectoryEntry, order: ByteOrder): ValuePlace | null {
  const length = valueLength(entry);
  return length <= BYTES_IN_ENTRY
    ? null
    : { length, position: order.readLong(entry.bytes, VALUE_IN_ENTRY) };
}

/** The bytes of the values `entry` holds itself. */
export function valueInEntry(entry: DirectoryEntry): Buffer {
  return entry.bytes.subarray(VALUE_IN_ENTRY, VALUE_IN_ENTRY + valueLength(entry));
}

/** Where the directory after `directory` is, or 0 if there is none. */
export function nextDirectoryOf(directory: Buffer, order: ByteOrder): number {
  return order.readLong(directory, directory.length - NEXT_DIRECTORY_BYTES);
}

/** An entry for a tag whose values, too long to be in the entry, are at `offset`. */
export function entryPointingAt(
  { count, tag, type }: Omit<DirectoryEntry, 'bytes'>,
  offset: number,
  order: ByteOrder,
): Buffer {
  const entry = Buffer.alloc(ENTRY_BYTES);
  order.writeShort(entry, tag, 0);
  order.writeShort(entry, type, 2);
  order.writeLong(entry, count, 4);
  order.writeLong(entry, offset, 8);
  return entry;
}

/** A directory of `entries`, with where the next one is. */
export function directoryOf(entries: Buffer[], nextDirectory: number, order: ByteOrder): Buffer {
  const directory = Buffer.concat(
    [Buffer.alloc(COUNT_BYTES), ...entries],
    directoryLength(entries.length),
  );
  order.writeShort(directory, entries.length, 0);
  order.writeLong(directory, nextDirectory, directory.length - NEXT_DIRECTORY_BYTES);
  return directory;
}

/**
 * The whole directory `directory` without the tags `removed`. It keeps its length: the entries
 * after a removed one move up, along with where the next directory is, and the room left after
 * them is zeroed. So no offset in the file has to change, which matters as some, in cameras' own
 * notes, can't be found. A long value a removed entry pointed at stays, but nothing leads to it
 * any more.
 */
export function withoutTags(
  directory: Buffer,
  removed: ReadonlySet<number>,
  order: ByteOrder,
): Buffer {
  const kept = readEntries(directory, order).filter(({ tag }) => !removed.has(tag));
  const shorter = directoryOf(
    kept.map(({ bytes }) => bytes),
    nextDirectoryOf(directory, order),
    order,
  );
  return Buffer.concat([shorter], directory.length);
}

/** A directory of TIFF data that is all in memory, as a photo's EXIF is. */
export interface DirectoryInMemory {
  order: ByteOrder;
  /** Where it starts, at its count. */
  start: number;
  entries: DirectoryEntry[];
}

/** The directory at `start` of the TIFF data `bytes`, or `null` if its entries don't fit there. */
export function readDirectoryIn(
  bytes: Buffer,
  start: number,
  order: ByteOrder,
): DirectoryInMemory | null {
  if (start + COUNT_BYTES > bytes.length) {
    return null;
  }
  const count = order.readShort(bytes, start);
  if (start + COUNT_BYTES + count * ENTRY_BYTES > bytes.length) {
    return null;
  }
  return { entries: readEntries(bytes.subarray(start), order), order, start };
}

/**
 * The first directory of the TIFF data `bytes`, which in a photo's EXIF describes the main image,
 * or `null` if `bytes` isn't laid out as TIFF.
 */
export function readFirstDirectoryIn(bytes: Buffer): DirectoryInMemory | null {
  const header = readTiffHeader(bytes);
  return header && readDirectoryIn(bytes, header.firstDirectory, header.order);
}

/**
 * The numbers of the tags in the first directory of the TIFF data `bytes`, or `null` if `bytes`
 * isn't laid out as TIFF.
 */
export function readFirstDirectoryTags(bytes: Buffer): Set<number> | null {
  const directory = readFirstDirectoryIn(bytes);
  return directory && new Set(directory.entries.map(({ tag }) => tag));
}

/**
 * The TIFF data `bytes` without `removed` in its first directory, or `null` if it holds none of
 * them. It keeps its length, and nothing outside that directory moves: see `withoutTags`.
 */
export function withoutFirstDirectoryTags(
  bytes: Buffer,
  removed: ReadonlySet<number>,
): Buffer | null {
  if (removed.size === 0) {
    return null;
  }
  const directory = readFirstDirectoryIn(bytes);
  if (directory === null) {
    return refuse('The photo’s EXIF can’t be read.');
  }
  const { entries, order, start } = directory;
  if (!entries.some(({ tag }) => removed.has(tag))) {
    return null;
  }
  const end = start + directoryLength(entries.length);
  if (end > bytes.length) {
    return refuse('The photo’s EXIF is cut short.');
  }
  const edited = withoutTags(bytes.subarray(start, end), removed, order);
  return Buffer.concat([bytes.subarray(0, start), edited, bytes.subarray(end)]);
}
