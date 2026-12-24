import { exifSegment } from '../../__tests__/jpeg-files.ts';

// WebP files built chunk by chunk, so each test shows the chunks it is about.

/** A chunk of `kind` holding `content`, with a zero byte after an odd length. */
export function chunk(kind: string, content: Buffer | string = ''): Buffer {
  const bytes = Buffer.from(content);
  const header = Buffer.alloc(8);
  header.write(kind, 'latin1');
  header.writeUInt32LE(bytes.length, 4);
  return Buffer.concat([header, bytes, Buffer.alloc(bytes.length % 2)]);
}

/** Stands in for compressed pixels, which no write may change. */
const PIXELS = Buffer.from(Array.from({ length: 1001 }, (_unused, index) => index % 251));

/** A lossy image of 300 × 200, whose sizes also ask to be scaled up, in the two highest bits. */
export const LOSSY = chunk(
  'VP8 ',
  Buffer.concat([Buffer.from([0x10, 0, 0, 0x9d, 0x01, 0x2a, 0x2c, 0x41, 0xc8, 0x80]), PIXELS]),
);

/** A lossless image of 300 × 200. */
export function losslessImage(hasAlpha: boolean): Buffer {
  const start = Buffer.from([0x2f, 0, 0, 0, 0]);
  start.writeUInt32LE(299 + 199 * 2 ** 14 + (hasAlpha ? 2 ** 28 : 0), 1);
  return chunk('VP8L', Buffer.concat([start, PIXELS]));
}

/** The header of an extended WebP of 300 × 200 with `flags`. */
export function extendedHeader(flags: number): Buffer {
  return chunk('VP8X', Buffer.from([flags, 0, 0, 0, 0x2b, 0x01, 0, 0xc7, 0, 0]));
}

/** An EXIF chunk whose first directory holds `tags`, after `prefix`. */
export function exifChunk(tags: number[], prefix = ''): Buffer {
  const tiff = exifSegment(tags).subarray('????Exif\0\0'.length);
  return chunk('EXIF', Buffer.concat([Buffer.from(prefix), tiff]));
}

/** A WebP of `chunks`, whose header gives their length as a chunk's does. */
export function webpOf(...chunks: Buffer[]): Buffer {
  return chunk('RIFF', Buffer.concat([Buffer.from('WEBP'), ...chunks]));
}
