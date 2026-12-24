import { refuse } from '#tags-error';

/* eslint-disable no-bitwise -- the image's sizes are packed into bits, not whole bytes */

// A simple WebP says how large it is only in the header of its compressed image, which each of the
// two kinds of image lays out in its own way.

/** What a simple WebP's image says of itself. */
export interface ImageInfo {
  width: number;
  height: number;
  hasAlpha: boolean;
}

/** The size of a lossy image, from the header of its one frame. */
export function readLossyImageInfo(content: Buffer): ImageInfo {
  // Three bytes on the frame, whose lowest bit is 0 for a whole image, then a fixed code.
  const isWholeImage = content.length >= 10 && content.readUInt8(0) % 2 === 0;
  if (!isWholeImage || content.readUIntBE(3, 3) !== 0x9d_01_2a) {
    refuse('The WebP’s image can’t be read.');
  }
  // The two bits above each 14-bit size only say how to scale it for display.
  const width = content.readUInt16LE(6) & 0x3f_ff;
  const height = content.readUInt16LE(8) & 0x3f_ff;
  if (width === 0 || height === 0) {
    refuse('The WebP’s image has no size.');
  }
  // Transparency is in a chunk of its own, which only an extended WebP has.
  return { hasAlpha: false, height, width };
}

/** The size of a lossless image, and whether it has transparency, from its header. */
export function readLosslessImageInfo(content: Buffer): ImageInfo {
  if (content.length < 5 || content.readUInt8(0) !== 0x2f) {
    refuse('The WebP’s image can’t be read.');
  }
  // From the lowest bit: 14 for the width less one, 14 for the height less one, one for
  // transparency, and three for the version, which is 0.
  const bits = content.readUInt32LE(1);
  if (bits >>> 29 !== 0) {
    refuse('The WebP’s image is of an unknown version.');
  }
  return {
    hasAlpha: ((bits >>> 28) & 1) === 1,
    height: ((bits >>> 14) & 0x3f_ff) + 1,
    width: (bits & 0x3f_ff) + 1,
  };
}
