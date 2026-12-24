import type { Replacement } from '#file-replacements';
import { type NewPhotoMetadata, type PhotoFormat, xmpTextOf } from '#photos/photo-format';
import { withoutFirstDirectoryTags } from '#photos/tiff-ifd';
import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';
import { encodeReadOnlyPacket } from '#xmp-encoding';
import { crc32, inflateSync } from 'node:zlib';

// A PNG is an 8-byte signature and then a list of chunks: four bytes for the length of its content,
// four letters for its kind, the content, and a CRC-32 checksum of the kind and content. IHDR is
// first, IDAT chunks hold the compressed image, and IEND is last. No chunk points at another by its
// place in the file, so chunks can be put in and taken out freely.
//
// XMP is in an iTXt chunk, international text, under the name `XML:com.adobe.xmp`, and EXIF in an
// eXIf chunk. The rules for odd files here come from ExifTool's PNG.pm and WritePNG.pl.

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A chunk's length and kind, before its content. */
const HEADER_BYTES = 8;
/** A chunk's checksum, after its content. */
const CHECKSUM_BYTES = 4;
/** The longest a chunk's content may be. */
const MAX_CONTENT_BYTES = 0x7f_ff_ff_ff;
/** The most metadata read into memory at once, far more than any real packet. */
const MAX_METADATA_BYTES = 64 * 1024 * 1024;

/** The kinds of chunk that hold text under a name. */
const TEXT_KINDS = new Set(['iTXt', 'tEXt', 'zTXt']);
/** The longest a text chunk's name may be, with the zero byte that ends it. */
const MAX_NAME_BYTES = 80;
/** The name of the text that is XMP. */
const XMP_NAME = 'XML:com.adobe.xmp';
/**
 * The names under which ImageMagick and old programs keep EXIF, XMP and IPTC as hexadecimal text.
 * A rating or keywords there can't be edited here, and would contradict the new ones.
 */
const RAW_PROFILE = /^Raw profile type (?:app1|exif|xmp|iptc|8bim)$/iu;

/** A chunk of a PNG file. */
interface Chunk {
  /** The four letters that say what it is, such as `IDAT`. */
  kind: string;
  /** Where it starts, at its length. */
  position: number;
  /** How many bytes its content takes. */
  contentLength: number;
}

function contentStart(chunk: Chunk): number {
  return chunk.position + HEADER_BYTES;
}

function endOf(chunk: Chunk): number {
  return contentStart(chunk) + chunk.contentLength + CHECKSUM_BYTES;
}

/** The chunk at `position`, refused if it doesn't fit in the file. */
async function readChunk(file: WindowedFile, position: number): Promise<Chunk> {
  const header = await file.read(position, HEADER_BYTES);
  if (header.length < HEADER_BYTES) {
    refuse('The PNG ends before its last chunk.');
  }
  const chunk = {
    contentLength: header.readUInt32BE(0),
    kind: header.toString('latin1', 4, 8),
    position,
  };
  if (chunk.contentLength > MAX_CONTENT_BYTES || endOf(chunk) > file.size) {
    refuse('A chunk of the PNG runs past the end of the file.');
  }
  return chunk;
}

/** Whether a file that starts with `start` is a PNG. */
function startsAsPng(start: Buffer): boolean {
  return start.subarray(0, SIGNATURE.length).equals(SIGNATURE);
}

/** The PNG's chunks but for its image data, in order. Refuses a file not laid out as a PNG. */
async function readChunks(file: WindowedFile): Promise<Chunk[]> {
  if (!startsAsPng(await file.read(0, SIGNATURE.length))) {
    refuse('It isn’t a PNG.');
  }
  const first = await readChunk(file, SIGNATURE.length);
  if (first.kind !== 'IHDR') {
    refuse('The PNG doesn’t start with its header.');
  }
  const chunks = [first];
  let last = first;
  while (last.kind !== 'IEND') {
    last = await readChunk(file, endOf(last));
    // Only the image has many chunks, thousands in a large photo.
    if (last.kind !== 'IDAT') {
      chunks.push(last);
    }
  }
  return chunks;
}

/** The content of `chunk`, once its checksum confirms it. */
async function readContent(file: WindowedFile, chunk: Chunk): Promise<Buffer> {
  if (chunk.contentLength > MAX_METADATA_BYTES) {
    refuse('The PNG’s metadata is too large.');
  }
  // From the chunk's kind to its checksum, all in one read.
  const bytes = await file.read(chunk.position + 4, 4 + chunk.contentLength + CHECKSUM_BYTES);
  const checksumAt = 4 + chunk.contentLength;
  if (
    bytes.length < checksumAt + CHECKSUM_BYTES ||
    crc32(bytes.subarray(0, checksumAt)) !== bytes.readUInt32BE(checksumAt)
  ) {
    refuse('The PNG’s metadata doesn’t match its checksum.');
  }
  return bytes.subarray(4, checksumAt);
}

/** The name of the text chunk `chunk`. */
async function readTextName(file: WindowedFile, chunk: Chunk): Promise<string> {
  const start = await file.read(contentStart(chunk), Math.min(chunk.contentLength, MAX_NAME_BYTES));
  const end = start.indexOf(0);
  return start.toString('latin1', 0, end === -1 ? start.length : end);
}

/** The text chunks whose name `matches` accepts. */
async function textChunksNamed(
  file: WindowedFile,
  chunks: Chunk[],
  matches: (name: string) => boolean,
): Promise<Chunk[]> {
  const named: Chunk[] = [];
  for (const chunk of chunks) {
    if (TEXT_KINDS.has(chunk.kind) && matches(await readTextName(file, chunk))) {
      named.push(chunk);
    }
  }
  return named;
}

/** `compressed` inflated, refused if it is damaged or grows beyond any real packet. */
function inflate(compressed: Buffer): Buffer {
  try {
    return inflateSync(compressed, { maxOutputLength: MAX_METADATA_BYTES });
  } catch {
    return refuse('The PNG’s compressed XMP can’t be read.');
  }
}

/**
 * The text of an iTXt chunk's `content`. After the name and its zero byte come whether the text is
 * compressed, how, and a language and a translated name, each ended by a zero byte.
 */
function internationalText(content: Buffer): Buffer {
  const flags = content.indexOf(0) + 1;
  const language = flags + 2;
  const translatedName = content.indexOf(0, language) + 1;
  const text = translatedName === 0 ? 0 : content.indexOf(0, translatedName) + 1;
  if (flags === 0 || text === 0) {
    refuse('The PNG’s XMP chunk is cut short.');
  }
  const bytes = content.subarray(text);
  return content[flags] === 0 ? bytes : inflate(bytes);
}

/** The PNG's one XMP chunk, or `null` if it has none. */
async function findXmpChunk(file: WindowedFile, chunks: Chunk[]): Promise<Chunk | null> {
  const [found, second] = await textChunksNamed(file, chunks, (name) => name === XMP_NAME);
  if (second) {
    refuse('The PNG holds more than one XMP packet.');
  }
  if (found && found.kind !== 'iTXt') {
    refuse('The PNG keeps its XMP in the wrong kind of chunk.');
  }
  return found ?? null;
}

/** A whole chunk of `kind` holding `content`, with its length and checksum. */
function chunkOf(kind: string, content: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(content.length);
  const checked = Buffer.concat([Buffer.from(kind, 'latin1'), content]);
  const checksum = Buffer.alloc(CHECKSUM_BYTES);
  checksum.writeUInt32BE(crc32(checked));
  return Buffer.concat([length, checked, checksum]);
}

/** The iTXt chunk that holds `packet`: uncompressed, with no language or translated name. */
function xmpChunk(packet: string): Buffer {
  const name = Buffer.from(`${XMP_NAME}\0\0\0\0\0`, 'latin1');
  return chunkOf('iTXt', Buffer.concat([name, encodeReadOnlyPacket(packet)]));
}

/** What takes `tags` out of the PNG's EXIF, if it holds any of them. */
async function exifReplacements(
  file: WindowedFile,
  chunks: Chunk[],
  tags: ReadonlySet<number>,
): Promise<Replacement[]> {
  const replacements: Replacement[] = [];
  for (const chunk of chunks.filter(({ kind }) => kind === 'eXIf')) {
    const edited = withoutFirstDirectoryTags(await readContent(file, chunk), tags);
    if (edited !== null) {
      const { position } = chunk;
      replacements.push({
        bytes: chunkOf('eXIf', edited),
        length: endOf(chunk) - position,
        position,
      });
    }
  }
  return replacements;
}

async function readXmp(file: WindowedFile): Promise<string | null> {
  const chunk = await findXmpChunk(file, await readChunks(file));
  return chunk && xmpTextOf(internationalText(await readContent(file, chunk)));
}

/**
 * Puts the new XMP right after the PNG's header, and takes the old out from wherever it was. Early
 * in the file it is found with the first read, and some readers ignore text after the image.
 */
async function planNewPhoto(
  file: WindowedFile,
  { exifTagsToRemove, packet }: NewPhotoMetadata,
): Promise<Replacement[]> {
  const chunks = await readChunks(file);
  const rawProfiles = await textChunksNamed(file, chunks, (name) => RAW_PROFILE.test(name));
  if (rawProfiles.length > 0) {
    refuse('The PNG keeps metadata as text, which can’t be edited.');
  }
  const replacements = await exifReplacements(file, chunks, exifTagsToRemove);
  const [header] = chunks;
  if (packet === null || !header) {
    return replacements;
  }
  const old = await findXmpChunk(file, chunks);
  const position = endOf(header);
  if (old?.position === position) {
    const length = endOf(old) - position;
    return [...replacements, { bytes: xmpChunk(packet), length, position }];
  }
  return [
    { bytes: xmpChunk(packet), length: 0, position },
    ...(old === null
      ? []
      : [{ bytes: Buffer.alloc(0), length: endOf(old) - old.position, position: old.position }]),
    ...replacements,
  ];
}

/** PNG photos. */
export const pngFormat: PhotoFormat = { planNewPhoto, readXmp, startsAs: startsAsPng };
