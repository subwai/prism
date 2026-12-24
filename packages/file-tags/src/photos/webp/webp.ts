import type { Replacement } from '#file-replacements';
import { type NewPhotoMetadata, type PhotoFormat, xmpTextOf } from '#photos/photo-format';
import { withoutFirstDirectoryTags } from '#photos/tiff-ifd';
import { type ImageInfo, readLosslessImageInfo, readLossyImageInfo } from '#photos/webp/image-info';
import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';
import { encodeReadOnlyPacket } from '#xmp-encoding';

/* eslint-disable no-bitwise -- the header's flags are bits of one byte */

// A WebP is a RIFF file: "RIFF", the length of the rest, "WEBP", and then a list of chunks. A chunk
// is four letters for its kind, four bytes for the length of its content, little-endian, the
// content, and a zero byte if that length is odd.
//
// A simple WebP holds one chunk, the image: `VP8 ` if it is lossy, or `VP8L` if it is lossless. An
// extended one, which metadata needs, starts with a `VP8X` chunk that gives the size of the image
// and says which other kinds of chunk there are. Then come a colour profile, the image or an
// animation's frames, EXIF, XMP, and chunks of unknown kinds, in that order. No chunk points at
// another by its place in the file, so metadata can be put in and taken out freely.
//
// What reading costs: the chunks' headers, so one read for the start of the file, and one more for
// what follows the image if that is over 64 KB, as well as one for each frame that large. The rules
// for odd files come from ExifTool's RIFF.pm and WriteRIFF.pl.

/** "RIFF", the length of the rest, and "WEBP". */
const RIFF_HEADER_BYTES = 12;
/** What of the file the length in its header leaves out: "RIFF" and that length. */
const UNCOUNTED_BYTES = 8;
/** The most the length in the header may be. */
const MAX_RIFF_LENGTH = 2 ** 32 - 10;
/** A chunk's kind and length, before its content. */
const CHUNK_HEADER_BYTES = 8;
/** The most metadata read into memory at once, far more than any real packet. */
const MAX_METADATA_BYTES = 64 * 1024 * 1024;

/** The kinds only an extended WebP may hold. */
const EXTENDED_KINDS = new Set(['VP8X', 'ICCP', 'ANIM', 'ANMF', 'ALPH']);
/** The kinds that come before XMP: all that are known. */
const KINDS_BEFORE_XMP = new Set([...EXTENDED_KINDS, 'VP8 ', 'VP8L', 'EXIF']);
/** XMP's kind, and how some old Google software misspelled it, as ExifTool notes. */
const XMP_KINDS = new Set(['XMP ', 'XMP\0']);
/** Not a kind: a file damaged by runs of zeros seems to hold endless empty chunks of it. */
const ZERO_KIND = '\0\0\0\0';
/** What some programs wrongly put before an EXIF chunk's TIFF data, as a JPEG has it. */
const EXIF_PREFIX = Buffer.from('Exif\0\0', 'latin1');

/** How long a `VP8X` chunk's content is: flags, three zero bytes, and the width and height. */
const EXTENDED_HEADER_BYTES = 10;
/** The flags in the first byte of a `VP8X` chunk that say what the file holds. */
const XMP_FLAG = 0x04;
const EXIF_FLAG = 0x08;
const ALPHA_FLAG = 0x10;

/** A chunk of a WebP file. */
interface Chunk {
  /** The four letters that say what it is, such as `VP8X`. */
  kind: string;
  /** Where it starts, at its kind. */
  position: number;
  /** How many bytes its content takes, without the zero byte after an odd length. */
  contentLength: number;
}

/** What a WebP file holds. */
interface WebpLayout {
  /** The first chunk, which says whether the file is simple or extended. */
  first: Chunk;
  /** Every chunk in order, but for an animation's frames, of which there can be thousands. */
  chunks: Chunk[];
  /** Where new XMP goes: after the image and EXIF, and before any chunks of unknown kinds. */
  newXmpPosition: number;
  /** Where the last chunk ends. Anything after it isn't part of the WebP. */
  end: number;
}

function contentStart(chunk: Chunk): number {
  return chunk.position + CHUNK_HEADER_BYTES;
}

function endOf(chunk: Chunk): number {
  return contentStart(chunk) + chunk.contentLength + (chunk.contentLength % 2);
}

/** The chunk at `position`, refused if it doesn't end by `fileEnd`. */
async function readChunk(file: WindowedFile, position: number, fileEnd: number): Promise<Chunk> {
  const header = await file.read(position, CHUNK_HEADER_BYTES);
  if (header.length < CHUNK_HEADER_BYTES) {
    refuse('The WebP is cut short in a chunk.');
  }
  const chunk = {
    contentLength: header.readUInt32LE(4),
    kind: header.toString('latin1', 0, 4),
    position,
  };
  if (endOf(chunk) > fileEnd) {
    refuse('A chunk of the WebP runs past its end.');
  }
  if (chunk.kind === ZERO_KIND) {
    refuse('The WebP holds zeros where a chunk should be.');
  }
  return chunk;
}

/** Whether a file that starts with `start` is a WebP. */
function startsAsWebp(start: Buffer): boolean {
  return start.toString('latin1', 0, 4) === 'RIFF' && start.toString('latin1', 8, 12) === 'WEBP';
}

/** Where the WebP ends by the length in its header. Refuses a file that isn't one, or cut short. */
async function readEnd(file: WindowedFile): Promise<number> {
  const header = await file.read(0, RIFF_HEADER_BYTES);
  if (!startsAsWebp(header)) {
    refuse('It isn’t a WebP.');
  }
  const end = UNCOUNTED_BYTES + header.readUInt32LE(4);
  if (end > file.size) {
    refuse('The WebP is cut short.');
  }
  return end;
}

async function readLayout(file: WindowedFile): Promise<WebpLayout> {
  const end = await readEnd(file);
  const first = await readChunk(file, RIFF_HEADER_BYTES, end);
  const chunks = [first];
  let newXmpPosition = endOf(first);
  let position = endOf(first);
  while (position < end) {
    const chunk = await readChunk(file, position, end);
    position = endOf(chunk);
    if (KINDS_BEFORE_XMP.has(chunk.kind)) {
      newXmpPosition = position;
    }
    if (chunk.kind !== 'ANMF') {
      chunks.push(chunk);
    }
  }
  return { chunks, end, first, newXmpPosition };
}

/** The content of the metadata chunk `chunk`. */
function readContent(file: WindowedFile, chunk: Chunk): Promise<Buffer> {
  if (chunk.contentLength > MAX_METADATA_BYTES) {
    refuse('The WebP’s metadata is too large.');
  }
  return file.read(contentStart(chunk), chunk.contentLength);
}

/** The one XMP chunk of `chunks`, or `null` if there is none. */
function findXmpChunk(chunks: Chunk[]): Chunk | null {
  const [found, second] = chunks.filter(({ kind }) => XMP_KINDS.has(kind));
  if (second) {
    refuse('The WebP holds more than one XMP packet.');
  }
  return found ?? null;
}

/** A whole chunk of `kind` holding `content`. */
function chunkOf(kind: string, content: Buffer): Buffer {
  const header = Buffer.alloc(CHUNK_HEADER_BYTES);
  header.write(kind, 'latin1');
  header.writeUInt32LE(content.length, 4);
  return Buffer.concat([header, content, Buffer.alloc(content.length % 2)]);
}

/** What the image `image` of a simple WebP says of itself in its first bytes. */
async function readImageInfo(file: WindowedFile, image: Chunk): Promise<ImageInfo> {
  const start = await file.read(contentStart(image), Math.min(image.contentLength, 10));
  return image.kind === 'VP8L' ? readLosslessImageInfo(start) : readLossyImageInfo(start);
}

/** The `VP8X` chunk that makes a simple WebP of `image` an extended one that holds XMP. */
function extendedHeader({ hasAlpha, height, width }: ImageInfo, hasExif: boolean): Buffer {
  const content = Buffer.alloc(EXTENDED_HEADER_BYTES);
  content.writeUInt8(XMP_FLAG | (hasExif ? EXIF_FLAG : 0) | (hasAlpha ? ALPHA_FLAG : 0));
  content.writeUIntLE(width - 1, 4, 3);
  content.writeUIntLE(height - 1, 7, 3);
  return chunkOf('VP8X', content);
}

/** What makes the start of the file say that it holds XMP, if it doesn't yet. */
async function xmpFlagReplacements(
  file: WindowedFile,
  { chunks, first }: WebpLayout,
): Promise<Replacement[]> {
  if (first.kind === 'VP8X') {
    const [flags] = await file.read(contentStart(first), 1);
    if (first.contentLength < EXTENDED_HEADER_BYTES || flags === undefined) {
      refuse('The WebP’s header is cut short.');
    }
    const bytes = Buffer.from([flags | XMP_FLAG]);
    return bytes[0] === flags ? [] : [{ bytes, length: 1, position: contentStart(first) }];
  }
  if (first.kind !== 'VP8 ' && first.kind !== 'VP8L') {
    refuse('The WebP starts with neither a header nor an image.');
  }
  if (chunks.some(({ kind }) => EXTENDED_KINDS.has(kind))) {
    refuse('The WebP holds parts that need a header it doesn’t have.');
  }
  const hasExif = chunks.some(({ kind }) => kind === 'EXIF');
  const bytes = extendedHeader(await readImageInfo(file, first), hasExif);
  return [{ bytes, length: 0, position: first.position }];
}

/** What takes `tags` out of the WebP's EXIF, if it holds any of them. */
async function exifReplacements(
  file: WindowedFile,
  chunks: Chunk[],
  tags: ReadonlySet<number>,
): Promise<Replacement[]> {
  const replacements: Replacement[] = [];
  for (const chunk of chunks.filter(({ kind }) => kind === 'EXIF')) {
    const content = await readContent(file, chunk);
    const hasPrefix = content.subarray(0, EXIF_PREFIX.length).equals(EXIF_PREFIX);
    const tiffStart = hasPrefix ? EXIF_PREFIX.length : 0;
    const edited = withoutFirstDirectoryTags(content.subarray(tiffStart), tags);
    if (edited !== null) {
      const position = contentStart(chunk) + tiffStart;
      replacements.push({ bytes: edited, length: edited.length, position });
    }
  }
  return replacements;
}

/** Puts `packet` where the WebP's XMP is, or else after its image and EXIF. */
async function xmpReplacements(
  file: WindowedFile,
  layout: WebpLayout,
  packet: string,
): Promise<Replacement[]> {
  const old = findXmpChunk(layout.chunks);
  return [
    ...(await xmpFlagReplacements(file, layout)),
    {
      bytes: chunkOf('XMP ', encodeReadOnlyPacket(packet)),
      length: old === null ? 0 : endOf(old) - old.position,
      position: old?.position ?? layout.newXmpPosition,
    },
  ];
}

/** What gives the file's header the new length that `replacements` make, if it changes. */
function lengthReplacements(end: number, replacements: Replacement[]): Replacement[] {
  const growth = replacements.reduce((sum, { bytes, length }) => sum + bytes.length - length, 0);
  if (growth === 0) {
    return [];
  }
  const newLength = end - UNCOUNTED_BYTES + growth;
  if (newLength > MAX_RIFF_LENGTH) {
    refuse('The WebP has no room for more metadata.');
  }
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(newLength);
  return [{ bytes, length: bytes.length, position: 4 }];
}

async function readXmp(file: WindowedFile): Promise<string | null> {
  const chunk = findXmpChunk((await readLayout(file)).chunks);
  return chunk && xmpTextOf(await readContent(file, chunk));
}

async function planNewPhoto(
  file: WindowedFile,
  { exifTagsToRemove, packet }: NewPhotoMetadata,
): Promise<Replacement[]> {
  const layout = await readLayout(file);
  const replacements = [
    ...(await exifReplacements(file, layout.chunks, exifTagsToRemove)),
    ...(packet === null ? [] : await xmpReplacements(file, layout, packet)),
  ];
  return [...lengthReplacements(layout.end, replacements), ...replacements];
}

/** WebP photos. */
export const webpFormat: PhotoFormat = { planNewPhoto, readXmp, startsAs: startsAsWebp };
