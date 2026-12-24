import { crc32 } from 'node:zlib';

// PNG files built chunk by chunk, so each test shows the chunks it is about.

/** A chunk of `kind` holding `content`, with its length and checksum. */
export function chunk(kind: string, content: Buffer | string = ''): Buffer {
  const checked = Buffer.concat([Buffer.from(kind, 'latin1'), Buffer.from(content)]);
  const ends = Buffer.alloc(8);
  ends.writeUInt32BE(checked.length - 4, 0);
  ends.writeUInt32BE(crc32(checked), 4);
  return Buffer.concat([ends.subarray(0, 4), checked, ends.subarray(4)]);
}

/** An iTXt chunk of XMP holding `packet`. */
export function xmpChunk(packet: string): Buffer {
  return chunk('iTXt', `XML:com.adobe.xmp\0\0\0\0\0${packet}`);
}

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** The header of a 1 × 1 image. */
export const HEADER = chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]));
/** Two chunks that stand in for the compressed image, which no write may change. */
const PIXELS = Buffer.from(Array.from({ length: 1000 }, (_unused, index) => index % 251));
export const IMAGE = Buffer.concat([
  chunk('IDAT', PIXELS.subarray(0, 700)),
  chunk('IDAT', PIXELS.subarray(700)),
]);
export const END = chunk('IEND');

/** A PNG of its header, `beforeImage`, its image, `afterImage` and its end. */
export function pngOf(beforeImage: Buffer[] = [], afterImage: Buffer[] = []): Buffer {
  return Buffer.concat([PNG_SIGNATURE, HEADER, ...beforeImage, IMAGE, ...afterImage, END]);
}
