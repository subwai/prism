import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';

// EBML is how Matroska and WebM files are laid out: a tree of elements, each an ID, a size and
// then its data, which for some IDs is more elements. IDs and sizes are variable-length numbers
// ("varints"): the count of leading zero bits in the first byte says how many more bytes follow.
// An ID keeps that marker bit as part of its value, such as 0x18538067 for a Segment; a size
// drops it. A size whose bits are all ones means "unknown": the element runs until its parent
// ends, as a recording still being written leaves it.

/** An element of an EBML file, by where its parts are in the file. */
export interface Element {
  /** Its ID, marker bit included, such as 0x1254C367 for Tags. */
  id: number;
  /** Where its ID starts. */
  start: number;
  /** Where its size starts, and how many bytes the size takes. */
  sizeStart: number;
  sizeLength: number;
  /** Where its data starts. */
  dataStart: number;
  /** Where it ends: where its parent ends if its size is unknown. */
  end: number;
  /** Whether its size is unknown, so it runs until its parent ends. */
  hasUnknownSize: boolean;
}

/** The ID of a Void element, whose data every reader skips. */
export const VOID_ID = 0xec;
/** The ID of a CRC-32 element, a checksum of the other elements beside it. */
export const CRC32_ID = 0xbf;
/** The most bytes an element's header takes: a 4-byte ID and an 8-byte size. */
const MAX_HEADER_BYTES = 12;

/** How many bytes the varint starting with `first` takes, from 1 to 8, or 0 if none. */
function varintLength(first: number) {
  return first === 0 ? 0 : Math.clz32(first) - 23;
}

/** The ID at the start of `bytes`, marker bit included, and how many bytes it takes. */
function readId(bytes: Buffer): { id: number; length: number } {
  const length = varintLength(bytes[0] ?? 0);
  if (length === 0 || length > 4 || bytes.length < length) {
    refuse('An element’s ID isn’t one EBML allows.');
  }
  return { id: bytes.readUIntBE(0, length), length };
}

/** The size at the start of `bytes`, or `null` if it is unknown, and how many bytes it takes. */
function readSize(bytes: Buffer): { size: number | null; length: number } {
  const first = bytes[0] ?? 0;
  const length = varintLength(first);
  if (length === 0 || bytes.length < length) {
    refuse('An element’s size isn’t one EBML allows.');
  }
  // The first byte's bits after the marker, then the following bytes.
  const firstBits = 2 ** (8 - length);
  let size = BigInt(first % firstBits);
  let allOnes = size === BigInt(firstBits - 1);
  for (let index = 1; index < length; index += 1) {
    const byte = bytes[index] ?? 0;
    size = size * 256n + BigInt(byte);
    allOnes &&= byte === 0xff;
  }
  if (allOnes) {
    return { length, size: null };
  }
  if (size > BigInt(Number.MAX_SAFE_INTEGER)) {
    refuse('An element is larger than any file can be.');
  }
  return { length, size: Number(size) };
}

/**
 * The element whose header starts `bytes`, which start at `start` in the file, inside a parent
 * that ends at `end`. Refuses a header that doesn't fit the parent.
 */
function elementAt(bytes: Buffer, start: number, end: number): Element {
  const id = readId(bytes);
  const size = readSize(bytes.subarray(id.length));
  const dataStart = start + id.length + size.length;
  const elementEnd = size.size === null ? end : dataStart + size.size;
  if (dataStart > end || elementEnd > end) {
    refuse('An element’s size doesn’t fit what holds it.');
  }
  return {
    dataStart,
    end: elementEnd,
    hasUnknownSize: size.size === null,
    id: id.id,
    sizeLength: size.length,
    sizeStart: start + id.length,
    start,
  };
}

/** The element whose header starts at `position` in `file`, inside a parent that ends at `end`. */
export async function readElement(
  file: WindowedFile,
  position: number,
  end: number,
): Promise<Element> {
  return elementAt(
    await file.read(position, Math.min(MAX_HEADER_BYTES, end - position)),
    position,
    end,
  );
}

/**
 * The elements of `bytes`, which are the data of an element already read, such as a Tags
 * element's. Their positions are counted from `base`, where `bytes` start in the file.
 */
export function parseElements(bytes: Buffer, base = 0): Element[] {
  const elements: Element[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const element = elementAt(bytes.subarray(offset), base + offset, base + bytes.length);
    elements.push(element);
    offset = element.end - base;
  }
  return elements;
}

/** The bytes of `id`, marker bit included. */
export function encodeId(id: number): Buffer {
  let length = 1;
  while (id >= 256 ** length) {
    length += 1;
  }
  const bytes = Buffer.alloc(length);
  bytes.writeUIntBE(id, 0, length);
  return bytes;
}

/** The largest size a varint of `length` bytes can hold; all ones means "unknown". */
function largestSize(length: number) {
  return 2 ** (7 * length) - 2;
}

/** `size` as a varint of exactly `length` bytes, or `null` if it doesn't fit in that many. */
export function encodeSize(size: number, length: number): Buffer | null {
  if (length < 1 || length > 8 || size > largestSize(length)) {
    return null;
  }
  const bytes = Buffer.alloc(length);
  let left = BigInt(size);
  for (let index = length - 1; index >= 0; index -= 1) {
    bytes[index] = Number(left % 256n);
    left /= 256n;
  }
  // The marker bit, above the size's bits in the first byte, which the size never reaches.
  bytes[0] = (bytes[0] ?? 0) + 2 ** (8 - length);
  return bytes;
}

/** The fewest bytes a varint of `size` takes. */
function sizeLengthOf(size: number) {
  let length = 1;
  while (size > largestSize(length)) {
    length += 1;
  }
  return length;
}

/** An element of `id` holding `data`, its size in `sizeLength` bytes, or the fewest it takes. */
export function encodeElement(id: number, data: Buffer, sizeLength = sizeLengthOf(data.length)) {
  const size = encodeSize(data.length, sizeLength);
  if (!size) {
    refuse('An element is too large for its size to be written.');
  }
  return Buffer.concat([encodeId(id), size, data]);
}

/** `value` as an unsigned integer's data: big-endian, in the fewest bytes, at least one. */
export function encodeUnsigned(value: number): Buffer {
  const bytes: number[] = [];
  let left = BigInt(value);
  do {
    bytes.unshift(Number(left % 256n));
    left /= 256n;
  } while (left > 0n);
  return Buffer.from(bytes);
}

/** The unsigned integer `data` holds, big-endian. */
export function readUnsigned(data: Buffer): number {
  let value = 0n;
  for (const byte of data) {
    value = value * 256n + BigInt(byte);
  }
  return Number(value);
}

/**
 * The header of a Void element `length` bytes long, header included, whose data is whatever is
 * already there: written over the start of an element, it makes readers skip all of it. Needs
 * at least 2 bytes, the fewest an element takes.
 */
export function voidHeader(length: number): Buffer {
  const sizeLength = length - 1 > 8 ? 8 : 1;
  const size = encodeSize(length - 1 - sizeLength, sizeLength);
  if (length < 2 || !size) {
    refuse('A gap of one byte can’t hold a Void element.');
  }
  return Buffer.concat([encodeId(VOID_ID), size]);
}

/** A Void element `length` bytes long, its data zeros, or nothing for a length of 0. */
export function encodeVoid(length: number): Buffer {
  if (length === 0) {
    return Buffer.alloc(0);
  }
  const header = voidHeader(length);
  return Buffer.concat([header, Buffer.alloc(length - header.length)]);
}

/**
 * The bytes to write over a space `length` bytes long to put an element of `id` holding `data`
 * there: the element, then the header of a Void that fills the rest, whose data is whatever is
 * there already, so nothing past its header is written. `null` if it can't fill the space exactly:
 * a gap of one byte can't be a Void, so the element's size takes a byte more then.
 */
export function fillSpace(id: number, data: Buffer, length: number): Buffer | null {
  for (let sizeLength = sizeLengthOf(data.length); sizeLength <= 8; sizeLength += 1) {
    const size = encodeSize(data.length, sizeLength);
    const gap = length - (encodeId(id).length + sizeLength + data.length);
    if (size && (gap === 0 || gap >= 2)) {
      const filler = gap === 0 ? Buffer.alloc(0) : voidHeader(gap);
      return Buffer.concat([encodeId(id), size, data, filler]);
    }
  }
  return null;
}
