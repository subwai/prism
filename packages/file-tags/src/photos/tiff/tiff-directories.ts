import {
  type ByteOrder,
  type DirectoryEntry,
  directoryLength,
  nextDirectoryOf,
  readEntries,
  readTiffHeader,
  TIFF_HEADER_BYTES,
} from '#photos/tiff-ifd';
import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';

// The directories of a TIFF file, read from the disk one at a time: they can be anywhere in it,
// often after the image data. Each describes one image, a page, and says where the next is. How a
// directory is laid out is in `tiff-ifd.ts`.

/** The most pages looked at. A page may cost a read of the disk, and few documents have as many. */
const MAX_PAGES = 1000;
/** The most of a value read into memory at once, far more than any real metadata. */
const MAX_VALUE_BYTES = 64 * 1024 * 1024;

/** The size of one value of each type, by the type's number, as TIFF 6.0 and ExifTool give them. */
const TYPE_BYTES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
/** Values that take no more than this are in the entry itself. */
const BYTES_IN_ENTRY = 4;
/** Where in an entry the values, or where they are, start. */
const VALUE_IN_ENTRY = 8;

/** A directory of a TIFF file. */
export interface TiffDirectory {
  /** The byte order of the whole file. */
  order: ByteOrder;
  /** Where it starts, at its count. */
  position: number;
  /** The whole of it, from its count to where the next directory is. */
  bytes: Buffer;
  entries: DirectoryEntry[];
  /** Where the next directory is, or 0 if it is the last. */
  next: number;
}

/** The directory at `position`, refused if it is empty or doesn't fit in the file. */
export async function readDirectory(
  file: WindowedFile,
  position: number,
  order: ByteOrder,
): Promise<TiffDirectory> {
  const count = await file.read(position, 2);
  const entryCount = count.length === 2 ? order.readShort(count, 0) : 0;
  const length = directoryLength(entryCount);
  if (position < TIFF_HEADER_BYTES || entryCount === 0 || position + length > file.size) {
    refuse('A directory of the TIFF is damaged.');
  }
  const bytes = await file.read(position, length);
  if (bytes.length < length) {
    refuse('The TIFF became shorter while it was read.');
  }
  return {
    bytes,
    entries: readEntries(bytes, order),
    next: nextDirectoryOf(bytes, order),
    order,
    position,
  };
}

/** The directory of the TIFF's first page. Refuses a file that isn't a TIFF of up to 4 GB. */
export async function readFirstDirectory(file: WindowedFile): Promise<TiffDirectory> {
  // BigTIFF, for files over 4 GB, has the number 43 where a TIFF has 42, so it is refused here.
  const header = readTiffHeader(await file.read(0, TIFF_HEADER_BYTES));
  if (header === null) {
    refuse('It isn’t a TIFF.');
  }
  return readDirectory(file, header.firstDirectory, header.order);
}

/** The directories of the pages after `first`, refused if they lead back to one already read. */
export async function readLaterDirectories(
  file: WindowedFile,
  first: TiffDirectory,
): Promise<TiffDirectory[]> {
  const later: TiffDirectory[] = [];
  const positions = new Set([first.position]);
  let { next } = first;
  while (next !== 0) {
    if (positions.has(next)) {
      refuse('The pages of the TIFF go round in a circle.');
    }
    if (positions.size === MAX_PAGES) {
      refuse('The TIFF has too many pages.');
    }
    positions.add(next);
    const directory = await readDirectory(file, next, first.order);
    later.push(directory);
    ({ next } = directory);
  }
  return later;
}

/** The one entry of `directory` for `tag`, or `null` if it has none. */
export function findEntry(directory: TiffDirectory, tag: number): DirectoryEntry | null {
  const [entry, second] = directory.entries.filter((each) => each.tag === tag);
  if (second) {
    refuse('The TIFF has the same tag twice.');
  }
  return entry ?? null;
}

/** How many bytes the values of `entry` take, refused if their type is unknown. */
function valueLength({ count, type }: DirectoryEntry): number {
  const typeBytes = TYPE_BYTES[type] ?? 0;
  if (typeBytes === 0) {
    refuse('The TIFF has a tag of an unknown type.');
  }
  return typeBytes * count;
}

/** Where the values of an entry are in the file. */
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

/** The bytes of the values of `entry`, refused if they are too many or outside the file. */
export async function readValue(
  file: WindowedFile,
  entry: DirectoryEntry,
  order: ByteOrder,
): Promise<Buffer> {
  const place = placeOutsideEntry(entry, order);
  if (place === null) {
    return entry.bytes.subarray(VALUE_IN_ENTRY, VALUE_IN_ENTRY + valueLength(entry));
  }
  const { length, position } = place;
  if (length > MAX_VALUE_BYTES) {
    refuse('The TIFF’s metadata is too large.');
  }
  if (position < TIFF_HEADER_BYTES || position + length > file.size) {
    refuse('A tag of the TIFF points outside the file.');
  }
  const bytes = await file.read(position, length);
  if (bytes.length < length) {
    refuse('The TIFF became shorter while it was read.');
  }
  return bytes;
}
