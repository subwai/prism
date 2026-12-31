import { holdsJpegDetails } from '#jpeg-segments';
import { mediaKind, mediaType } from '#kinds';
import { ratingFrom, readXmpOfPhoto, type XmpOfPhoto } from '#ratings';
import { readFirstBytes } from '#read-first-bytes';
import { siteCountsFrom, siteCountsInXmp, withSiteCounts } from '#site-counts';
import { readTags, TagsError } from '@prism/file-tags';
import type { PhotoExif } from '@prism/shared';
import exifr, { type Exifr } from 'exifr';

// The fields a photo's details come from, by the part of the file that holds them. Naming them
// lets exifr skip the rest, and stop reading early, which matters on a network share: most
// cameras and editors write them in the file's first few kilobytes. A photo's tags are its
// keywords, which Windows Explorer keeps in EXIF, Lightroom and Bridge in XMP, and older tools
// in IPTC; exifr has no way to pick fields from XMP, so it reads all of it. Ratings are in XMP
// too, or in EXIF from Windows Explorer, and so are the counts of the site a photo was saved from. The type is read off `exifr.parse`, as exifr does not
// export its options type.
const FIELDS: Parameters<typeof exifr.parse>[1] = {
  exif: {
    pick: [
      'DateTimeOriginal',
      'CreateDate',
      'LensModel',
      'ISO',
      'FNumber',
      'ExposureTime',
      'FocalLength',
    ],
  },
  gps: false,
  icc: false,
  ifd0: { pick: ['Make', 'Model', 'XPKeywords', 'Rating'] },
  ifd1: false,
  ihdr: false,
  interop: false,
  iptc: { pick: ['Keywords'] },
  jfif: false,
  xmp: true,
};

interface Fields {
  /** Windows' keywords, separated by semicolons. */
  XPKeywords?: unknown;
  /** XMP's `dc:subject`: one keyword, or a list. */
  subject?: unknown;
  /** IPTC's keywords: one, or a list. */
  Keywords?: unknown;
  DateTimeOriginal?: unknown;
  CreateDate?: unknown;
  Make?: unknown;
  Model?: unknown;
  LensModel?: unknown;
  ISO?: unknown;
  FNumber?: unknown;
  ExposureTime?: unknown;
  FocalLength?: unknown;
  /** XMP's `xmp:Rating`, or Windows' EXIF rating. */
  Rating?: unknown;
}

function text(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function positive(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function time(value: unknown) {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value.getTime() : undefined;
}

/** "Canon" and "Canon EOS R5" make "Canon EOS R5"; most models name their make already. */
function cameraName(make?: string, model?: string) {
  if (!make || !model) {
    return model ?? make;
  }
  return model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`;
}

/** Windows writes its keywords as UTF-16 bytes; exifr passes them on as it finds them. */
function windowsText(value: unknown): string {
  if (Array.isArray(value) || value instanceof Uint8Array) {
    return Buffer.from(value as ArrayLike<number>)
      .toString('utf16le')
      .replaceAll('\0', '');
  }
  return typeof value === 'string' ? value : '';
}

/** The keywords every tool wrote, once each whatever their case, in the order they came. */
function keywords(fields: Fields) {
  const found = [
    ...windowsText(fields.XPKeywords).split(';'),
    ...[fields.subject, fields.Keywords].flat(),
  ];
  const tags = new Map<string, string>();
  for (const tag of found.map((value) => text(value)).filter((value) => value !== undefined)) {
    if (!tags.has(tag.toLocaleLowerCase())) {
      tags.set(tag.toLocaleLowerCase(), tag);
    }
  }
  return tags.size > 0 ? [...tags.values()] : undefined;
}

/** What `fields` say, leaving out what they do not. */
export function exifFrom(fields?: Fields): PhotoExif {
  if (!fields) {
    return {};
  }
  const exif: PhotoExif = {
    aperture: positive(fields.FNumber),
    camera: cameraName(text(fields.Make), text(fields.Model)),
    exposureSeconds: positive(fields.ExposureTime),
    focalLength: positive(fields.FocalLength),
    iso: positive(fields.ISO),
    lens: text(fields.LensModel),
    rating: ratingFrom(fields.Rating),
    tags: keywords(fields),
    takenMs: time(fields.DateTimeOriginal) ?? time(fields.CreateDate),
  };
  return Object.fromEntries(
    Object.entries(exif).filter(([, value]) => value !== undefined),
  ) as PhotoExif;
}

/**
 * How much of a JPEG is read at first. On a large library on a share, exifr read 64 KB and then
 * 64 KB more of 396 photos in 400, and none needed more than 128 KB.
 */
const JPEG_START_BYTES = 128 * 1024;

/**
 * The XMP packet exifr read, as the file holds it, taken from exifr's XMP parser, which keeps it
 * as text. exifr merges XMP's properties by name, whatever namespace they are in, so its output
 * can't tell the site's counts from another namespace's properties of the same names. Its two
 * documented options don't do the job either:
 * - `xmp: { parse: false }` gives the packet at `output.xmp`, but then parses none of it, and the
 *   keywords and rating above come from XMP too;
 * - `mergeOutput: false` keeps namespaces apart, but by the prefix a file gives them rather than
 *   their URI, with values already converted, and changes the shape of every other segment.
 * This reads exifr's internals, so the tests of JPEG, PNG and TIFF photos' site counts fail if an
 * upgrade of exifr moves the packet.
 */
function xmpPacketOf(reader: Exifr): string | undefined {
  const { parsers } = reader as Exifr & { parsers?: { xmp?: { chunk?: unknown } } };
  const packet = parsers?.xmp?.chunk;
  return typeof packet === 'string' ? packet : undefined;
}

/**
 * The kinds of photo exifr reads XMP from, as it names them. It tells a photo's kind from its
 * contents, so a WebP or HEIC photo whose name ends in `.jpg` isn't taken for a JPEG.
 */
const KINDS_WITH_XMP = new Set(['jpeg', 'png', 'tiff']);

/** What exifr read of a photo. */
interface ExifrResult {
  exif: PhotoExif;
  /** Whether that includes the photo's XMP. If not, its rating and site counts are still to read. */
  includesXmp: boolean;
  /** Raw embedded XMP packet text already read by exifr, if present. */
  xmp?: string;
}

/** A photo's EXIF details together with any embedded XMP packet already read in the same pass. */
export interface PhotoExifWithXmp {
  exif: PhotoExif;
  /** Raw embedded XMP packet text when the EXIF pass already read it; never triggers a second read. */
  xmp?: string;
}

/** Whether `reader` reads XMP from the kind of photo it was given. This reads exifr's internals. */
function readsXmp(reader: Exifr): boolean {
  const { fileParser } = reader as Exifr & { fileParser?: { constructor: { type?: string } } };
  return KINDS_WITH_XMP.has(fileParser?.constructor.type ?? '');
}

/** What exifr reads of the photo `file`, from its path or from bytes already read; see `readExif`. */
async function parseExif(file: string | Buffer): Promise<ExifrResult> {
  // `exifr.parse` leaves the file open when a file fails to parse, and the background reads
  // go through every photo of a library, so the reader is closed here whatever happens. Its
  // types leave out the file it reads, and declare the class as an instance.
  const reader = new (exifr.Exifr as unknown as typeof Exifr)(
    FIELDS as ConstructorParameters<typeof Exifr>[0],
  ) as Exifr & {
    file?: { close?: () => Promise<void> };
  };
  try {
    await reader.read(file);
    const exif = exifFrom((await reader.parse()) as Fields | undefined);
    const xmp = xmpPacketOf(reader);
    const counted = withSiteCounts(exif, siteCountsInXmp(xmp));
    return {
      exif: counted,
      includesXmp: readsXmp(reader),
      ...(xmp === undefined ? {} : { xmp }),
    };
  } catch (error) {
    if (error instanceof Error && 'code' in error) {
      throw error;
    }
    return { exif: {}, includesXmp: readsXmp(reader) };
  } finally {
    await reader.file?.close?.();
  }
}

/**
 * What exifr reads of the photo `file`. A JPEG's details are read from its first bytes, read with
 * one call, when those hold every segment before its image data, as they do for almost every JPEG.
 * Given the path, exifr opens the file, looks up its size, reads 64 KB, often 64 KB more, and
 * waits for the file to close: five calls one after another, each a trip across a network share.
 * Any other photo, and a JPEG whose details run past its first bytes, is read by exifr from its path.
 */
async function exifOf(file: string): Promise<ExifrResult> {
  if (mediaType(file) !== 'image/jpeg') {
    return parseExif(file);
  }
  const start = await readFirstBytes(file, JPEG_START_BYTES);
  const holdsDetails = start.isWholeFile || holdsJpegDetails(start.bytes);
  return parseExif(holdsDetails ? start.bytes : file);
}

/**
 * A video's details: the rating, keywords and site counts it keeps in its own file, read by
 * `@prism/file-tags` with a few small reads that never reach its frames. A video laid out
 * otherwise than its format allows has none, as a photo that can't be parsed has none; a failure
 * to read the file at all rejects, so it is tried again later.
 */
async function videoExif(file: string): Promise<PhotoExif> {
  try {
    const tags = await readTags(file);
    const exif = exifFrom({ Keywords: tags.keywords, Rating: tags.rating });
    return withSiteCounts(exif, siteCountsFrom(tags.siteCounts));
  } catch (error) {
    if (error instanceof TagsError) {
      return {};
    }
    throw error;
  }
}

/** The photo's details, with the rating and site counts in its XMP if exifr didn't read it. */
async function completePhotoExif(
  file: string,
  { exif, includesXmp, xmp }: ExifrResult,
): Promise<PhotoExifWithXmp> {
  if (includesXmp) {
    return xmp === undefined ? { exif } : { exif, xmp };
  }
  // That failing, as ExifTool does without Perl, leaves the rest of the details as they are.
  const fromXmp = await readXmpOfPhoto(file).catch(() => ({}) as XmpOfPhoto);
  const rated = fromXmp.rating ? { ...exif, rating: fromXmp.rating } : exif;
  const completed = withSiteCounts(rated, siteCountsFrom(fromXmp.siteCounts));
  return fromXmp.xmp === undefined ? { exif: completed } : { exif: completed, xmp: fromXmp.xmp };
}

/**
 * The EXIF details of photo `file` parsed from its already-read `bytes`, sharing the same rules
 * as `readExif` so single-pass reads never touch the photo twice when exifr reads its XMP.
 */
export async function readPhotoExifFromBytes(file: string, bytes: Buffer): Promise<PhotoExif> {
  return (await completePhotoExif(file, await parseExif(bytes))).exif;
}

/**
 * Reads `file`'s EXIF details and returns any embedded XMP packet that the same pass already read
 * without making an additional disk read.
 */
export async function readExifWithXmp(file: string): Promise<PhotoExifWithXmp> {
  if (mediaKind(file) === 'video') {
    return { exif: await videoExif(file) };
  }
  return completePhotoExif(file, await exifOf(file));
}

/**
 * The EXIF details of the photo `file`, with the rating and site counts it keeps in XMP, or a
 * video's tags. A file the parser cannot read, such as one in a format without EXIF, has none; a
 * failure to read the file at all rejects, so it is tried again later.
 */
export async function readExif(file: string): Promise<PhotoExif> {
  return (await readExifWithXmp(file)).exif;
}
