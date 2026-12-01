// A JPEG file is a list of segments. Each starts with a marker, the byte 0xFF and a byte for its
// kind, and then, for most kinds, two bytes for its length, which count themselves but not the
// marker. Its details, such as EXIF, XMP and IPTC, are in the segments before the image data.
// The image data follows the "start of scan" segment (0xFFDA) and runs to the end of the file.

const MARKER = 0xff;
const START_OF_IMAGE = 0xd8;
const START_OF_SCAN = 0xda;

/**
 * Whether `bytes`, read from the start of a JPEG, hold every segment before its image data, so
 * its details can be read from them alone. False for bytes that end before the image data, or
 * that are not a JPEG.
 */
export function holdsJpegDetails(bytes: Buffer): boolean {
  if (bytes[0] !== MARKER || bytes[1] !== START_OF_IMAGE) {
    return false;
  }
  let offset = 2;
  // Each segment needs its marker and its length within the bytes.
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== MARKER) {
      return false;
    }
    const kind = bytes[offset + 1];
    // A run of 0xFF bytes is padding before a marker.
    if (kind === MARKER) {
      offset += 1;
      continue;
    }
    if (kind === START_OF_SCAN) {
      return true;
    }
    offset += 2 + bytes.readUInt16BE(offset + 2);
  }
  return false;
}
