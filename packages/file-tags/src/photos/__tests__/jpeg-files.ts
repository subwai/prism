import { jpegFormat } from '#photos/jpeg/jpeg-format';
import type { ByteRange, PhotoRatingWrite } from '#photos/photo-rating';
import { bytesOf } from '../../__tests__/files.ts';
import { xmpIn } from './photo-changes.ts';
import { createHash } from 'node:crypto';
import { expect } from 'vitest';

// JPEG files built byte by byte, so each test shows the segments it is about.

/** What starts an APP1 segment that holds XMP. */
const XMP_NAME = 'http://ns.adobe.com/xap/1.0/\0';
/** What starts an APP1 segment that holds the rest of a long XMP packet. */
const EXTENDED_XMP_NAME = 'http://ns.adobe.com/xmp/extension/\0';

/** A segment: its marker, its length, and `content`, in which each character is one byte. */
export function segment(marker: number, content: Buffer | string): Buffer {
  const bytes = typeof content === 'string' ? Buffer.from(content, 'latin1') : content;
  const header = Buffer.from([0xff, marker, 0, 0]);
  header.writeUInt16BE(bytes.length + 2, 2);
  return Buffer.concat([header, bytes]);
}

/** An APP1 segment of XMP holding `packet`. */
export function xmpSegment(packet: string): Buffer {
  return segment(0xe1, Buffer.concat([Buffer.from(XMP_NAME, 'latin1'), Buffer.from(packet)]));
}

/** Two APP1 segments of extended XMP, each holding half of `packet`. */
export function extendedXmpSegments(packet: string): Buffer[] {
  const bytes = Buffer.from(packet);
  const half = Math.floor(bytes.length / 2);
  const checksum = createHash('md5').update(bytes).digest('hex').toUpperCase();
  return [bytes.subarray(0, half), bytes.subarray(half)].map((piece, index) => {
    const lengthAndPlace = Buffer.alloc(8);
    lengthAndPlace.writeUInt32BE(bytes.length, 0);
    lengthAndPlace.writeUInt32BE(index * half, 4);
    const name = Buffer.from(EXTENDED_XMP_NAME + checksum, 'latin1');
    return segment(0xe1, Buffer.concat([name, lengthAndPlace, piece]));
  });
}

/** An APP1 segment of EXIF whose first directory, little-endian, holds the tags `tags`. */
export function exifSegment(tags: number[]): Buffer {
  const tiff = Buffer.alloc(8 + 2 + tags.length * 12 + 4);
  tiff.write('II', 0, 'latin1');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(tags.length, 8);
  for (const [index, tag] of tags.entries()) {
    const entry = 10 + index * 12;
    // A SHORT, one value, held in the entry itself.
    tiff.writeUInt16LE(tag, entry);
    tiff.writeUInt16LE(3, entry + 2);
    tiff.writeUInt32LE(1, entry + 4);
    tiff.writeUInt16LE(3, entry + 8);
  }
  return segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]));
}

/** APP0, the JFIF segment most JPEGs start with. */
export const JFIF = segment(0xe0, 'JFIF\0\u0001\u0001\0\0\u0001\0\u0001\0\0');

/** Stands in for the compressed image, which no rating write may change. */
const IMAGE_DATA = Buffer.from(Array.from({ length: 2048 }, (_unused, index) => index % 251));

/** A JPEG of `segments`, then a start of scan, the image data and the end of the image. */
export function jpegOf(...segments: Buffer[]): Buffer {
  const startOfScan = segment(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0]));
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...segments,
    startOfScan,
    IMAGE_DATA,
    Buffer.from([0xff, 0xd9]),
  ]);
}

/** A packet as Lightroom writes one, with the rating as an attribute, and `room` of padding. */
export function lightroomPacket(attributes: string, room: number): string {
  return `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/"${attributes}/>
 </rdf:RDF>
</x:xmpmeta>
${' '.repeat(room)}
<?xpacket end="w"?>`;
}

/** Checks that `after` is `before` but for the bytes in `ranges`. */
export function expectChangedOnlyIn(before: Buffer, after: Buffer, ranges: ByteRange[]): void {
  expect(after.length).toBe(before.length);
  const isInRange = (index: number) =>
    ranges.some(({ position, length }) => index >= position && index < position + length);
  const outside = (bytes: Buffer) => Buffer.from(bytes.filter((_byte, index) => !isInRange(index)));
  expect(outside(after).equals(outside(before))).toBe(true);
}

/** Checks that `photo` is `expected`, byte for byte, without printing either. */
export function expectBytes(photo: Buffer, expected: Buffer): void {
  expect(photo.equals(expected)).toBe(true);
}

/** The XMP packet of the JPEG `file`. */
export async function packetOf(file: string): Promise<string> {
  const packet = await xmpIn(jpegFormat, await bytesOf(file));
  if (packet === null) {
    throw new Error('No packet.');
  }
  return packet;
}

/** The bytes a write changed, none if it didn't write in place. */
export function changedRangesOf(write: PhotoRatingWrite): ByteRange[] {
  return write.kind === 'in-place' ? write.changedRanges : [];
}
