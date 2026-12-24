import { TIFF_HEADER_BYTES } from '#photos/tiff-ifd';
import {
  findEntry,
  readDirectory,
  readValue,
  type TiffDirectory,
} from '#photos/tiff/tiff-directories';
import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';

// Many cameras' raw files are laid out as TIFF, and some are named as one. They are refused: their
// makers keep things in them at places no tag tells of, which only ExifTool knows. What gives one
// away here is what ExifTool goes by, in its ExifTool.pm and in `IdentifyRawFile` of Exif.pm, and
// the kinds of image that only raw files hold.

/** What follows the header in Canon's CR2, in its older raw files, and in ExifTool's EXIF files. */
const RAW_SIGNATURES = [
  Buffer.from('CR\u0002\0', 'latin1'),
  Buffer.from([0xba, 0xb0, 0xac, 0xbb]),
  Buffer.from('ExifMeta', 'latin1'),
];
const LONGEST_SIGNATURE = 8;
/** The tag every DNG, Adobe's raw format, has in its first directory. */
const DNG_VERSION = 0xc6_12;

/** The tag that says how an image is compressed. */
const COMPRESSION = 0x01_03;
/** The compressions of Sony, Samsung, Kodak, Nikon and Pentax raw files. */
const RAW_COMPRESSIONS = new Set([32_767, 32_770, 32_772, 32_867, 34_713, 65_000, 65_535]);

/** The tag that says what the numbers of an image mean, such as red, green and blue. */
const PHOTOMETRIC = 0x01_06;
/** A sensor's own readings, one color for each pixel, and those made into every color. */
const RAW_PHOTOMETRICS = new Set([32_803, 34_892]);

/** The tag that points at the directories of an image's other versions, where raw images are. */
const SUB_DIRECTORIES = 0x01_4a;
/** The most of those ExifTool looks at. */
const MAX_SUB_DIRECTORIES = 10;

/** The type of numbers of 2 bytes. Other types of whole numbers in these tags have 4. */
const SHORT = 3;

/** The number `tag` holds in `directory`, or `null` if it isn't there. */
async function readNumber(file: WindowedFile, directory: TiffDirectory, tag: number) {
  const { order } = directory;
  const entry = findEntry(directory, tag);
  if (entry === null || entry.count === 0) {
    return null;
  }
  const value = await readValue(file, entry, order);
  if (value.length < 4 && entry.type !== SHORT) {
    refuse('A tag of the TIFF isn’t a number.');
  }
  return entry.type === SHORT ? order.readShort(value, 0) : order.readLong(value, 0);
}

/** The directories `directory` points at for other versions of its image. */
async function readSubDirectories(file: WindowedFile, directory: TiffDirectory) {
  const entry = findEntry(directory, SUB_DIRECTORIES);
  if (entry === null) {
    return [];
  }
  const { order } = directory;
  const positions = await readValue(file, entry, order);
  if (positions.length !== entry.count * 4 || entry.count > MAX_SUB_DIRECTORIES) {
    refuse('The TIFF’s other versions of its image can’t be read.');
  }
  const subDirectories: TiffDirectory[] = [];
  for (let at = 0; at < positions.length; at += 4) {
    subDirectories.push(await readDirectory(file, order.readLong(positions, at), order));
  }
  return subDirectories;
}

/** Whether `directory` describes an image as a camera's sensor saw it. */
async function holdsRawImage(file: WindowedFile, directory: TiffDirectory): Promise<boolean> {
  const compression = await readNumber(file, directory, COMPRESSION);
  const photometric = await readNumber(file, directory, PHOTOMETRIC);
  return RAW_COMPRESSIONS.has(compression ?? 0) || RAW_PHOTOMETRICS.has(photometric ?? 0);
}

/** Refuses a file that says right after its header that it is a camera's raw file. */
export async function refuseRawSignature(file: WindowedFile): Promise<void> {
  const start = await file.read(TIFF_HEADER_BYTES, LONGEST_SIGNATURE);
  if (RAW_SIGNATURES.some((signature) => start.subarray(0, signature.length).equals(signature))) {
    refuse('It is a camera’s raw file, not a TIFF photo.');
  }
}

/** Refuses the TIFF whose pages are `pages` if one, or another version of the first, is raw. */
export async function refuseRawImages(file: WindowedFile, pages: TiffDirectory[]): Promise<void> {
  const [first] = pages;
  const subDirectories = first ? await readSubDirectories(file, first) : [];
  for (const directory of [...pages, ...subDirectories]) {
    if (findEntry(directory, DNG_VERSION) || (await holdsRawImage(file, directory))) {
      refuse('It is a camera’s raw file, not a TIFF photo.');
    }
  }
}
