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

/** The first directory of TIFF data, which in a photo's EXIF describes the main image. */
interface Directory {
  /** Where its first entry starts. */
  entriesStart: number;
  /** The number of the tag each entry holds, in order. */
  tags: number[];
  isLittleEndian: boolean;
}

/** The first directory of the TIFF data `bytes`, or `null` if `bytes` isn't laid out as TIFF. */
function readFirstDirectory(bytes: Buffer): Directory | null {
  const order = bytes.toString('latin1', 0, 2);
  if (bytes.length < 8 || (order !== 'II' && order !== 'MM')) {
    return null;
  }
  const isLittleEndian = order === 'II';
  const readShort = (at: number) =>
    isLittleEndian ? bytes.readUInt16LE(at) : bytes.readUInt16BE(at);
  if (readShort(2) !== 42) {
    return null;
  }
  const directory = isLittleEndian ? bytes.readUInt32LE(4) : bytes.readUInt32BE(4);
  if (directory + 2 > bytes.length) {
    return null;
  }
  const count = readShort(directory);
  const entriesStart = directory + 2;
  if (entriesStart + count * ENTRY_BYTES > bytes.length) {
    return null;
  }
  const tags = Array.from({ length: count }, (_unused, index) =>
    readShort(entriesStart + index * ENTRY_BYTES),
  );
  return { entriesStart, isLittleEndian, tags };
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
