import { refuse } from '#tags-error';

/** `value` in `size` bytes, as the boxes of a photo hold numbers, refused if it doesn't fit. */
export function encodeNumber(value: number, size: 2 | 4): Buffer {
  if (value >= 256 ** size) {
    refuse('The photo’s boxes have no room for a number this large.');
  }
  const bytes = Buffer.alloc(size);
  bytes.writeUIntBE(value, 0, size);
  return bytes;
}
