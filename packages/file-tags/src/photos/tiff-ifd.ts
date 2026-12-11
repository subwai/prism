// EXIF is laid out as TIFF is: a header that says the byte order, "II" for little-endian or "MM"
// for big-endian, then the number 42 and where the first directory of tags is. A directory, an
// "IFD", is a count and then 12 bytes for each tag: its number, its type, how many values it has,
// and the values themselves or where they are. Offsets count from the start of the header.

/** The size of one tag's entry in a directory. */
const ENTRY_BYTES = 12;

/**
 * The numbers of the tags in the first directory of the TIFF data `bytes`, which in a photo's
 * EXIF describes the main image, or `null` if `bytes` isn't laid out as TIFF.
 */
export function readFirstDirectoryTags(bytes: Buffer): Set<number> | null {
  const order = bytes.toString('latin1', 0, 2);
  if (bytes.length < 8 || (order !== 'II' && order !== 'MM')) {
    return null;
  }
  const isLittleEndian = order === 'II';
  const readShort = (at: number) =>
    isLittleEndian ? bytes.readUInt16LE(at) : bytes.readUInt16BE(at);
  const readLong = (at: number) =>
    isLittleEndian ? bytes.readUInt32LE(at) : bytes.readUInt32BE(at);
  if (readShort(2) !== 42) {
    return null;
  }
  const directory = readLong(4);
  if (directory + 2 > bytes.length) {
    return null;
  }
  const count = readShort(directory);
  if (directory + 2 + count * ENTRY_BYTES > bytes.length) {
    return null;
  }
  const tags = new Set<number>();
  for (let index = 0; index < count; index += 1) {
    tags.add(readShort(directory + 2 + index * ENTRY_BYTES));
  }
  return tags;
}
