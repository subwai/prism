import type { Replacement } from '#file-replacements';
import { type NewPhotoMetadata, type PhotoFormat, xmpTextOf } from '#photos/photo-format';
import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';
import { encodeReadOnlyPacket } from '#xmp-encoding';

/* eslint-disable no-bitwise -- the size of a colour table is in a few bits of a byte */

// A GIF is a header, usually a table of colours, and then a list of blocks: images, extensions,
// which hold anything else, and a trailer, one byte that ends the list. What a block holds is cut
// into sub-blocks of up to 255 bytes, each after a byte with its length, and an empty one ends
// them. Nothing points at a block by its place in the file, so extensions can be put in and taken
// out freely.
//
// XMP is in an application extension, one with the name of the program it is for. Its packet is not
// cut into sub-blocks. A reader that doesn't know this takes the packet's bytes for lengths and
// jumps through it, so the packet is followed by a "magic trailer" that leads it to the end: see
// `MAGIC_TRAILER`.
//
// What reading costs: a block doesn't say how long it is, so finding the next one takes every
// sub-block's length, one byte in 256. Reading those one by one would be thousands of trips across
// a network share, so the file is read 64 KB at a time until the XMP is found: one read if it is
// near the start, where this module puts it, but all of the file if it has none, 160 reads for
// 10 MB. ExifTool reads as far, and took four times as long for 16 MB on a local disk, 44 ms
// against 11. Its `-fast` ends sooner only in a GIF with a comment: it stops there, so it misses
// any XMP after the comment, and such a GIF costs more here if it has none. The rules for odd files
// come from ExifTool's GIF.pm.

/** The two versions of the format. Only the second has application extensions. */
const VERSION_87A = 'GIF87a';
const VERSION_89A = 'GIF89a';
/** The version, the size of the image, and what its colour table is like. */
const HEADER_BYTES = 13;
/** Where the header says whether a colour table follows, and its size. */
const HEADER_FLAGS_AT = 10;

/** The first byte of each kind of block. */
const EXTENSION = 0x21;
const IMAGE = 0x2c;
const TRAILER = 0x3b;

/** What comes before an image's own colour table: its first byte, place, size and flags. */
const IMAGE_HEADER_BYTES = 10;
/** Where an image's header says whether it has a colour table of its own, and its size. */
const IMAGE_FLAGS_AT = 9;

/** The byte after `EXTENSION` that makes it an application's. */
const APPLICATION = 0xff;
/** How long the application's name is, its first sub-block. */
const NAME_BYTES = 11;
/** An application extension's first two bytes, and its name with the name's length. */
const APPLICATION_HEADER_BYTES = 3 + NAME_BYTES;
const XMP_NAME = 'XMP DataXMP';
/** The names under which an animation says how many times it repeats. */
const LOOP_NAMES = new Set(['NETSCAPE2.0', 'ANIMEXTS1.0']);

/**
 * What follows an XMP packet: 1, every byte from 255 down to 0, and a last 0. Wherever a reader
 * lands in it, the byte there, taken for a length, leads to the last 0, which ends the sub-blocks.
 */
const MAGIC_TRAILER = Buffer.from([
  1,
  ...Array.from({ length: 256 }, (_unused, index) => 255 - index),
  0,
]);

/** The largest XMP read into memory, far more than any real packet. */
const MAX_PACKET_BYTES = 64 * 1024 * 1024;

/** A block of a GIF, but for the trailer. */
interface Block {
  /** Whether it is XMP, says how an animation repeats, or is anything else, such as an image. */
  kind: 'xmp' | 'loop' | 'other';
  /** Where it starts. */
  position: number;
  /** Where the next block starts. */
  end: number;
}

/** How many bytes the colour table takes that a header or an image describes in `flags`. */
function colourTableBytes(flags: number): number {
  const hasTable = (flags & 0x80) !== 0;
  return hasTable ? 3 * 2 ** ((flags & 0x07) + 1) : 0;
}

/** The version of GIF a file that starts with `start` says it is, such as `GIF89a`. */
function versionIn(start: Buffer): string {
  return start.toString('latin1', 0, VERSION_89A.length);
}

/** Whether a file that starts with `start` is a GIF. */
function startsAsGif(start: Buffer): boolean {
  const version = versionIn(start);
  return version === VERSION_87A || version === VERSION_89A;
}

/** The version of the GIF, and where its first block starts. Refuses a file that isn't a GIF. */
async function readHeader(file: WindowedFile): Promise<{ version: string; end: number }> {
  const header = await file.read(0, HEADER_BYTES);
  if (header.length < HEADER_BYTES || !startsAsGif(header)) {
    refuse('It isn’t a GIF.');
  }
  const end = HEADER_BYTES + colourTableBytes(header.readUInt8(HEADER_FLAGS_AT));
  return { end, version: versionIn(header) };
}

/** Where the sub-blocks that start at `position` end, after the empty one that ends them. */
async function endOfSubBlocks(file: WindowedFile, position: number): Promise<number> {
  let next = position;
  for (;;) {
    const [length] = await file.read(next, 1);
    if (length === undefined) {
      refuse('The GIF is cut short in a block.');
    }
    next += 1 + length;
    if (length === 0) {
      return next;
    }
  }
}

/** Where the image at `position`, whose first bytes are `header`, ends. */
function endOfImage(file: WindowedFile, position: number, header: Buffer): Promise<number> {
  const table = colourTableBytes(header[IMAGE_FLAGS_AT] ?? 0);
  // One byte before the sub-blocks says how the image is compressed.
  return endOfSubBlocks(file, position + IMAGE_HEADER_BYTES + table + 1);
}

/** What kind of block the extension that starts with `header` is. */
function extensionKind(header: Buffer): Block['kind'] {
  if (header[1] !== APPLICATION || header[2] !== NAME_BYTES) {
    return 'other';
  }
  const name = header.toString('latin1', 3, APPLICATION_HEADER_BYTES);
  if (name === XMP_NAME) {
    return 'xmp';
  }
  return LOOP_NAMES.has(name) ? 'loop' : 'other';
}

/**
 * The GIF's blocks from `start` up to its trailer, each read only when it is asked for, so whoever
 * finds what they want early reads no further. Refuses a GIF that ends before its trailer.
 */
async function* readBlocks(file: WindowedFile, start: number): AsyncGenerator<Block> {
  let position = start;
  for (;;) {
    const header = await file.read(position, APPLICATION_HEADER_BYTES);
    const block: Block = { end: position, kind: 'other', position };
    switch (header[0]) {
      case TRAILER: {
        return;
      }
      case IMAGE: {
        block.end = await endOfImage(file, position, header);
        break;
      }
      case EXTENSION: {
        block.kind = extensionKind(header);
        // Its sub-blocks come after its first byte and the one that says what it is.
        block.end = await endOfSubBlocks(file, position + 2);
        break;
      }
      case undefined: {
        return refuse('The GIF ends before its trailer.');
      }
      default: {
        return refuse('The GIF holds a block of an unknown kind.');
      }
    }
    yield block;
    position = block.end;
  }
}

/** The XMP packet in the extension `block`, without its magic trailer. */
async function readPacket(file: WindowedFile, block: Block): Promise<string> {
  const start = block.position + APPLICATION_HEADER_BYTES;
  if (block.end - start > MAX_PACKET_BYTES) {
    refuse('The GIF’s XMP is too large.');
  }
  const bytes = await file.read(start, block.end - start);
  const packetEnd = bytes.length - MAGIC_TRAILER.length;
  if (packetEnd < 0 || !bytes.subarray(packetEnd).equals(MAGIC_TRAILER)) {
    refuse('The GIF’s XMP doesn’t end as it should.');
  }
  return xmpTextOf(bytes.subarray(0, packetEnd));
}

/** The application extension that holds `packet`. */
function xmpExtension(packet: string): Buffer {
  const bytes = encodeReadOnlyPacket(packet);
  // A reader jumping through the packet would take a zero byte for its end.
  if (bytes.includes(0)) {
    refuse('The GIF’s XMP holds a zero byte.');
  }
  const start = Buffer.from([EXTENSION, APPLICATION, NAME_BYTES]);
  return Buffer.concat([start, Buffer.from(XMP_NAME, 'latin1'), bytes, MAGIC_TRAILER]);
}

/** The GIF's XMP, from the first extension that holds any. */
async function readXmp(file: WindowedFile): Promise<string | null> {
  const { end } = await readHeader(file);
  for await (const block of readBlocks(file, end)) {
    if (block.kind === 'xmp') {
      return readPacket(file, block);
    }
  }
  return null;
}

/**
 * Puts the new XMP before every other block, so it is found with the first read, and takes the old
 * out from wherever it was. Only the block that makes an animation repeat stays ahead of it, as
 * some players look for that one nowhere but right after the colour table.
 */
async function planNewPhoto(
  file: WindowedFile,
  { packet }: NewPhotoMetadata,
): Promise<Replacement[]> {
  const header = await readHeader(file);
  let old: Block | null = null;
  let firstOther: Block | null = null;
  for await (const block of readBlocks(file, header.end)) {
    if (block.kind !== 'xmp') {
      firstOther ??= block;
    } else if (old === null) {
      old = block;
    } else {
      refuse('The GIF holds more than one XMP packet.');
    }
  }
  if (packet === null) {
    return [];
  }
  const replacements: Replacement[] = [];
  if (header.version === VERSION_87A) {
    const bytes = Buffer.from(VERSION_89A, 'latin1');
    replacements.push({ bytes, length: bytes.length, position: 0 });
  }
  if (old !== null) {
    const { end, position } = old;
    replacements.push({ bytes: Buffer.alloc(0), length: end - position, position });
  }
  const position = firstOther?.kind === 'loop' ? firstOther.end : header.end;
  // Ahead of the old XMP's removal, which may start at the same place.
  return [{ bytes: xmpExtension(packet), length: 0, position }, ...replacements];
}

/** GIF photos. */
export const gifFormat: PhotoFormat = { planNewPhoto, readXmp, startsAs: startsAsGif };
