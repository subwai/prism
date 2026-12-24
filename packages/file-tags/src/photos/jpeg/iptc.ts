import type { Replacement } from '#file-replacements';
import {
  APP13,
  type JpegLayout,
  readContent,
  replaceSegment,
  segmentOf,
} from '#photos/jpeg/segments';
import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';
import { createHash } from 'node:crypto';

// IPTC is the metadata news agencies used before XMP, and older programs keep keywords in it. A
// JPEG has it inside Photoshop's data, in an APP13 segment: a list of "resources", each with a
// signature, a number, a name and its data. IPTC is one of them, a list of "data sets", one for
// each value. Another resource is a checksum of the IPTC, by which Adobe's programs see whether
// one that doesn't know XMP changed the IPTC since: if so, they take its values over XMP's.
// The rules for odd files come from ExifTool's WritePhotoshop.pl and WriteIPTC.pl.

const PHOTOSHOP_NAME = 'Photoshop 3.0\0';
/** Photoshop's data under any name, such as that of version 2.5, laid out in another way. */
const ANY_PHOTOSHOP_NAME = /^(?:Adobe_)?Photoshop/u;

/** The signatures of resources; nearly all have the first. */
const RESOURCE_SIGNATURES = new Set(['8BIM', 'PHUT', 'DCSR', 'AgHg', 'MeSa']);
const IPTC_RESOURCE = 0x04_04;
const IPTC_CHECKSUM_RESOURCE = 0x04_25;
/** The least a resource takes: its signature, its number, an empty name and its length. */
const MIN_RESOURCE_BYTES = 12;

/** What starts each data set of IPTC. */
const DATA_SET_MARK = 0x1c;
/** A data set's mark, record, number and length. */
const DATA_SET_HEADER_BYTES = 5;
/** The longest a data set of the usual kind is; a longer one gives its length in another way. */
const MAX_DATA_SET_BYTES = 0x7f_ff;
/** The record and number of a keyword's data set, each keyword having one of its own. */
const KEYWORD_RECORD = 2;
const KEYWORD_NUMBER = 25;

/** One resource of Photoshop's data. */
interface Resource {
  /** What it holds, `null` for one that isn't Photoshop's own. */
  number: number | null;
  /** All of it before its data's length: its signature, number and name. */
  header: Buffer;
  data: Buffer;
}

function isZeroes(bytes: Buffer): boolean {
  return bytes.every((byte) => byte === 0);
}

/** `length` rounded up to an even number, as Photoshop pads names and data. */
function padded(length: number): number {
  return length + (length % 2);
}

/** The resource at `start` of Photoshop's data, and where the next one starts. */
function readResource(bytes: Buffer, start: number): { resource: Resource; end: number } {
  const signature = bytes.toString('latin1', start, start + 4);
  if (start + MIN_RESOURCE_BYTES > bytes.length || !RESOURCE_SIGNATURES.has(signature)) {
    refuse('The JPEG’s Photoshop data can’t be read.');
  }
  // The name is its length in one byte, and then its letters.
  const lengthAt = start + 6 + padded(1 + bytes.readUInt8(start + 6));
  const dataStart = lengthAt + 4;
  const dataEnd = dataStart > bytes.length ? Infinity : dataStart + bytes.readUInt32BE(lengthAt);
  if (dataEnd > bytes.length) {
    refuse('The JPEG’s Photoshop data can’t be read.');
  }
  const resource = {
    data: bytes.subarray(dataStart, dataEnd),
    header: bytes.subarray(start, lengthAt),
    number: signature === '8BIM' ? bytes.readUInt16BE(start + 4) : null,
  };
  return { end: dataStart + padded(dataEnd - dataStart), resource };
}

function readResources(bytes: Buffer): Resource[] {
  const resources: Resource[] = [];
  let position = 0;
  while (position < bytes.length && !isZeroes(bytes.subarray(position))) {
    const { end, resource } = readResource(bytes, position);
    resources.push(resource);
    position = end;
  }
  return resources;
}

function encodeResource({ data, header }: Resource): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([header, length, data, Buffer.alloc(padded(data.length) - data.length)]);
}

/** The IPTC data `iptc` without its keywords. */
function withoutKeywords(iptc: Buffer): Buffer {
  const kept: Buffer[] = [];
  let position = 0;
  while (position < iptc.length && !isZeroes(iptc.subarray(position))) {
    const dataStart = position + DATA_SET_HEADER_BYTES;
    if (dataStart > iptc.length || iptc[position] !== DATA_SET_MARK) {
      refuse('The JPEG’s IPTC can’t be read.');
    }
    const length = iptc.readUInt16BE(position + 3);
    const end = dataStart + length;
    if (length > MAX_DATA_SET_BYTES || end > iptc.length) {
      refuse('The JPEG’s IPTC can’t be read.');
    }
    const isKeyword =
      iptc[position + 1] === KEYWORD_RECORD && iptc[position + 2] === KEYWORD_NUMBER;
    if (!isKeyword) {
      kept.push(iptc.subarray(position, end));
    }
    position = end;
  }
  // Some programs pad it with zero bytes, which count in its checksum.
  return Buffer.concat([...kept, iptc.subarray(position)]);
}

function checksumOf(iptc: Buffer): Buffer {
  return createHash('md5').update(iptc).digest();
}

/**
 * `resources` without the keywords in their IPTC, or `null` if it has none. A checksum that was
 * right is made right again, and one that wasn't stays wrong, as the IPTC's other values may still
 * be newer than XMP's. With no IPTC left, both resources go.
 */
function withoutIptcKeywords(resources: Resource[]): Resource[] | null {
  const [found, second] = resources.filter(({ number }) => number === IPTC_RESOURCE);
  if (second) {
    refuse('The JPEG holds IPTC twice.');
  }
  const iptc = found && withoutKeywords(found.data);
  if (!iptc || iptc.length === found.data.length) {
    return null;
  }
  const oldChecksum = checksumOf(found.data);
  return resources.flatMap((resource) => {
    const isIptc = resource === found;
    if (!isIptc && resource.number !== IPTC_CHECKSUM_RESOURCE) {
      return [resource];
    }
    if (isZeroes(iptc)) {
      return [];
    }
    if (isIptc) {
      return [{ ...resource, data: iptc }];
    }
    return [resource.data.equals(oldChecksum) ? { ...resource, data: checksumOf(iptc) } : resource];
  });
}

/** A segment holding `resources`, or no bytes if there are none. */
function photoshopSegment(resources: Resource[]): Buffer {
  if (resources.length === 0) {
    return Buffer.alloc(0);
  }
  const encoded = resources.map((resource) => encodeResource(resource));
  return segmentOf(APP13, Buffer.concat([Buffer.from(PHOTOSHOP_NAME, 'latin1'), ...encoded]));
}

/** What takes the keywords out of the JPEG's IPTC. */
export async function iptcKeywordEdits(
  file: WindowedFile,
  { segments }: JpegLayout,
): Promise<Replacement[]> {
  const edits: Replacement[] = [];
  const photoshop = segments.filter(
    ({ marker, name }) => marker === APP13 && ANY_PHOTOSHOP_NAME.test(name),
  );
  for (const segment of photoshop) {
    if (!segment.name.startsWith(PHOTOSHOP_NAME)) {
      refuse('The JPEG’s Photoshop data is of a kind that can’t be edited.');
    }
    // Data too long for one segment goes on in the next, and then neither can be read alone.
    const resources = readResources(await readContent(file, segment, PHOTOSHOP_NAME.length));
    const kept = withoutIptcKeywords(resources);
    if (kept !== null) {
      edits.push(replaceSegment(segment, photoshopSegment(kept)));
    }
  }
  return edits;
}
