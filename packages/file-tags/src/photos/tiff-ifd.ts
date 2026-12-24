import { refuse } from '#tags-error';

// EXIF is laid out as TIFF is: a header that says the byte order, "II" for little-endian or "MM"
// for big-endian, then the number 42 and where the first directory of tags is. A directory, an
// "IFD", is a count and then 12 bytes for each tag: its number, its type, how many values it has,
// and the values themselves or where they are. Offsets count from the start of the header.

/** The size of one tag's entry in a directory. */
const ENTRY_BYTES = 12;
/** What follows a directory's entries: where the next directory is, or 0. */
const NEXT_DIRECTORY_BYTES = 4;

/** The tags Windows keeps a rating in: the stars, and the percentage. */
export const EXIF_RATING = 0x47_46;
export const EXIF_RATING_PERCENT = 0x47_49;
/** The tag Windows keeps keywords in. */
export const EXIF_KEYWORDS = 0x9c_9e;

/** The tag that says where the EXIF directory is, and in that one, the camera's own notes. */
const EXIF_DIRECTORY = 0x87_69;
const MAKER_NOTE = 0x92_7c;

/**
 * How many bytes one value of each type takes, by the type's number: BYTE, ASCII, SHORT, LONG,
 * RATIONAL, their signed kinds, UNDEFINED, FLOAT, DOUBLE and IFD.
 */
const TYPE_BYTES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
/** The most bytes of values an entry holds itself; longer ones are elsewhere. */
const INLINE_BYTES = 4;

/** The value of a tag, by where it is in the TIFF data. */
export interface TagValue {
  position: number;
  /** How many bytes it takes. */
  length: number;
}

/** A directory of TIFF data. The first one in a photo's EXIF describes the main image. */
export interface Directory {
  /** Where its first entry starts. */
  entriesStart: number;
  /** The number of the tag each entry holds, in order. */
  tags: number[];
  isLittleEndian: boolean;
}

/** The whole number in the four bytes at `position`. */
export function readLong(bytes: Buffer, position: number, isLittleEndian: boolean): number {
  return isLittleEndian ? bytes.readUInt32LE(position) : bytes.readUInt32BE(position);
}

function readShort(bytes: Buffer, position: number, isLittleEndian: boolean): number {
  return isLittleEndian ? bytes.readUInt16LE(position) : bytes.readUInt16BE(position);
}

/** The directory at `position` of the TIFF data `bytes`, or `null` if it doesn't fit there. */
function readDirectory(bytes: Buffer, position: number, isLittleEndian: boolean): Directory | null {
  const entriesStart = position + 2;
  if (entriesStart > bytes.length) {
    return null;
  }
  const count = readShort(bytes, position, isLittleEndian);
  if (entriesStart + count * ENTRY_BYTES > bytes.length) {
    return null;
  }
  const tags = Array.from({ length: count }, (_unused, index) =>
    readShort(bytes, entriesStart + index * ENTRY_BYTES, isLittleEndian),
  );
  return { entriesStart, isLittleEndian, tags };
}

/** The first directory of the TIFF data `bytes`, or `null` if `bytes` isn't laid out as TIFF. */
export function readFirstDirectory(bytes: Buffer): Directory | null {
  const order = bytes.toString('latin1', 0, 2);
  if (bytes.length < 8 || (order !== 'II' && order !== 'MM')) {
    return null;
  }
  const isLittleEndian = order === 'II';
  if (readShort(bytes, 2, isLittleEndian) !== 42) {
    return null;
  }
  return readDirectory(bytes, readLong(bytes, 4, isLittleEndian), isLittleEndian);
}

/**
 * Where the value of `tag` is, or `null` if `directory`, one of the TIFF data `bytes`, has none.
 * It may be outside `bytes`: some cameras keep a value after the image instead.
 */
export function findTagValue(bytes: Buffer, directory: Directory, tag: number): TagValue | null {
  const { entriesStart, isLittleEndian, tags } = directory;
  const index = tags.indexOf(tag);
  if (index === -1) {
    return null;
  }
  const entry = entriesStart + index * ENTRY_BYTES;
  const type = readShort(bytes, entry + 2, isLittleEndian);
  const length = readLong(bytes, entry + 4, isLittleEndian) * (TYPE_BYTES[type] ?? 1);
  const inline = entry + 8;
  const position = length <= INLINE_BYTES ? inline : readLong(bytes, inline, isLittleEndian);
  return { length, position };
}

/**
 * The camera's own notes in the EXIF `bytes`, or `null` if it has none. They are empty if they
 * are kept outside the EXIF, as a few Leicas do. Refuses EXIF that can't be read.
 */
export function readMakerNote(bytes: Buffer): Buffer | null {
  const first = readFirstDirectory(bytes);
  if (first === null) {
    return refuse('The photo’s EXIF can’t be read.');
  }
  const pointer = findTagValue(bytes, first, EXIF_DIRECTORY);
  if (pointer === null) {
    return null;
  }
  const { isLittleEndian } = first;
  const directory =
    pointer.position + pointer.length > bytes.length
      ? null
      : readDirectory(bytes, readLong(bytes, pointer.position, isLittleEndian), isLittleEndian);
  if (directory === null) {
    return refuse('The photo’s EXIF can’t be read.');
  }
  const note = findTagValue(bytes, directory, MAKER_NOTE);
  return note && bytes.subarray(note.position, note.position + note.length);
}

/**
 * The numbers of the tags in the first directory of the TIFF data `bytes`, or `null` if `bytes`
 * isn't laid out as TIFF.
 */
export function readFirstDirectoryTags(bytes: Buffer): Set<number> | null {
  const directory = readFirstDirectory(bytes);
  return directory && new Set(directory.tags);
}

/**
 * The TIFF data `bytes` without `removed` in its first directory, or `null` if it holds none of
 * them. It keeps its length: the entries after a removed one move up, along with where the next
 * directory is, and the room left after them is zeroed. So no offset in the data has to change,
 * which matters as some, in cameras' own notes, can't be found. A long value a removed entry
 * pointed at stays, but nothing leads to it any more.
 */
export function withoutFirstDirectoryTags(
  bytes: Buffer,
  removed: ReadonlySet<number>,
): Buffer | null {
  if (removed.size === 0) {
    return null;
  }
  const directory = readFirstDirectory(bytes);
  if (directory === null) {
    return refuse('The photo’s EXIF can’t be read.');
  }
  const { entriesStart, isLittleEndian, tags } = directory;
  const kept = [...tags.keys()].filter((index) => !removed.has(tags[index] ?? 0));
  if (kept.length === tags.length) {
    return null;
  }
  const entriesEnd = entriesStart + tags.length * ENTRY_BYTES;
  if (entriesEnd + NEXT_DIRECTORY_BYTES > bytes.length) {
    return refuse('The photo’s EXIF is cut short.');
  }
  const entries = kept.map((index) => {
    const start = entriesStart + index * ENTRY_BYTES;
    return bytes.subarray(start, start + ENTRY_BYTES);
  });
  const nextDirectory = bytes.subarray(entriesEnd, entriesEnd + NEXT_DIRECTORY_BYTES);
  const edited = Buffer.from(bytes);
  edited.fill(0, entriesStart, entriesEnd + NEXT_DIRECTORY_BYTES);
  Buffer.concat([...entries, nextDirectory]).copy(edited, entriesStart);
  if (isLittleEndian) {
    edited.writeUInt16LE(kept.length, entriesStart - 2);
  } else {
    edited.writeUInt16BE(kept.length, entriesStart - 2);
  }
  return edited;
}
