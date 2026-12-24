// GIF files built block by block, so each test shows the blocks it is about.

/** `content` cut into sub-blocks of up to 255 bytes, and the empty one that ends them. */
function subBlocks(content: Buffer): Buffer {
  const blocks: Buffer[] = [];
  for (let start = 0; start < content.length; start += 255) {
    const block = content.subarray(start, start + 255);
    blocks.push(Buffer.from([block.length]), block);
  }
  return Buffer.concat([...blocks, Buffer.from([0])]);
}

/** The header of a 1 × 1 image with a table of two colours. */
export function gifHeader(version = 'GIF89a'): Buffer {
  const screen = Buffer.from([1, 0, 1, 0, 0x80, 0, 0]);
  return Buffer.concat([Buffer.from(version), screen, Buffer.from([0, 0, 0, 255, 255, 255])]);
}

/** An image of `length` compressed bytes, which no write may change. */
export function gifImage(length = 1000): Buffer {
  const pixels = Buffer.from(Array.from({ length }, (_unused, index) => index % 251));
  // The place, the size, and flags that give it a table of four colours; then the code size.
  const descriptor = Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0x81]);
  return Buffer.concat([descriptor, Buffer.alloc(12, 0x3b), Buffer.from([2]), subBlocks(pixels)]);
}

/** An extension for the application `name`, holding `content` in sub-blocks. */
export function applicationExtension(name: string, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([0x21, 0xff, 11]), Buffer.from(name), subBlocks(content)]);
}

/** What makes an animation repeat for ever. */
export const LOOP = applicationExtension('NETSCAPE2.0', Buffer.from([1, 0, 0]));
export const COMMENT = Buffer.concat([
  Buffer.from([0x21, 0xfe]),
  subBlocks(Buffer.from('kept as it is')),
]);
/** What says how long the next image of an animation shows. */
export const DELAY = Buffer.from([0x21, 0xf9, 4, 0, 10, 0, 0, 0]);
export const GIF_TRAILER = Buffer.from([0x3b]);

/** An extension of XMP holding `packet`, which isn't in sub-blocks, and its magic trailer. */
export function xmpExtension(packet: string): Buffer {
  const countdown = Buffer.from(Array.from({ length: 256 }, (_unused, index) => 255 - index));
  return Buffer.concat([
    Buffer.from([0x21, 0xff, 11]),
    Buffer.from(`XMP DataXMP${packet}\u0001`),
    countdown,
    Buffer.from([0]),
  ]);
}

/** A GIF of its header, `blocks`, and its trailer. */
export function gifOf(...blocks: Buffer[]): Buffer {
  return Buffer.concat([gifHeader(), ...blocks, GIF_TRAILER]);
}
