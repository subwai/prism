// Writes small TIFF files by hand, for what Sharp can't write: a RAW photo, and a scan that names
// its scanner. A TIFF is a list of numbered fields, its directory, and the pixels they describe.

const DENOMINATOR = 10_000;

/** The types a field's values can have: TIFF's number for each, its size in bytes and its writer. */
const FIELD_TYPES = {
  byte: { bytes: 1, code: 1, write: writeByte },
  long: { bytes: 4, code: 4, write: writeLong },
  rational: { bytes: 8, code: 5, write: writeFraction },
  short: { bytes: 2, code: 3, write: writeShort },
  signedRational: { bytes: 8, code: 10, write: writeFraction },
  text: { bytes: 1, code: 2, write: writeByte },
};

/** The numbers of the fields used here, by their names in the TIFF and DNG specifications. */
const TAGS = {
  AsShotNeutral: 50_728,
  BaselineExposure: 50_730,
  BitsPerSample: 258,
  CFAPattern: 33_422,
  CFARepeatPatternDim: 33_421,
  CalibrationIlluminant1: 50_778,
  ColorMatrix1: 50_721,
  Compression: 259,
  DNGVersion: 50_706,
  ImageLength: 257,
  ImageWidth: 256,
  Make: 271,
  Model: 272,
  NewSubfileType: 254,
  Orientation: 274,
  PhotometricInterpretation: 262,
  RowsPerStrip: 278,
  SamplesPerPixel: 277,
  StripByteCounts: 279,
  StripOffsets: 273,
  SubIFDs: 330,
  UniqueCameraModel: 50_708,
  WhiteLevel: 50_717,
};

const UNCOMPRESSED = 1;
const JPEG_COMPRESSED = 7;
/** What a pixel's values mean, as `PhotometricInterpretation`. */
const PIXELS = { blackAndWhite: 1, colorFilters: 32_803, jpegColors: 6, linear: 34_892 };

type Field = [tag: keyof typeof TAGS, type: keyof typeof FIELD_TYPES, values: number[]];

/** What to put in the DNG. */
interface DngContents {
  /** Width in pixels, before orientation. */
  width: number;
  /** Height in pixels, before orientation. */
  height: number;
  /** EXIF's number for how to turn the photo upright. */
  orientation: number;
  /** The scene's red, green and blue at a pixel, from 0 to 1, in linear sRGB. */
  colorAt: (column: number, row: number) => readonly [number, number, number];
  /**
   * The light the camera set its white balance for, as the red, green and blue of a grey card in
   * linear sRGB. Defaults to daylight, where they are equal.
   */
  asShotNeutral?: readonly [number, number, number];
  /** How many stops the camera asks for the photo to be brightened by. Not recorded by default. */
  baselineExposure?: number;
  /**
   * What the sensor records at each pixel: the one color a filter lets through, all three colors, or
   * only how bright it is, as a black-and-white camera does. Defaults to one color.
   */
  records?: 'brightness' | 'color' | 'one color';
  /**
   * The filters over the sensor's first two by two pixels, as indexes into red, green and blue. They
   * repeat. Defaults to red and green above green and blue.
   */
  filters?: readonly number[];
  /** A JPEG to embed as the camera's preview. */
  preview?: Buffer;
  /** The preview's width and height in pixels. Defaults to the sensor's. */
  previewSize?: readonly [width: number, height: number];
}

// From the CIE's XYZ to linear sRGB: this camera sees exactly the colors of sRGB.
const XYZ_TO_SRGB = [3.2406, -1.5372, -0.4986, -0.9689, 1.8758, 0.0415, 0.0557, -0.204, 1.057];
const COLOR_FILTERS = [0, 1, 1, 2];
const DAYLIGHT_NEUTRAL = [1, 1, 1] as const;
/** EXIF's number for daylight, the light the color matrix is for. */
const DAYLIGHT = 21;

function writeByte(to: Buffer, value: number, at: number) {
  to.writeUInt8(value, at);
}

function writeShort(to: Buffer, value: number, at: number) {
  to.writeUInt16LE(value, at);
}

function writeLong(to: Buffer, value: number, at: number) {
  to.writeUInt32LE(value, at);
}

function writeFraction(to: Buffer, value: number, at: number) {
  to.writeInt32LE(Math.round(value * DENOMINATOR), at);
  to.writeInt32LE(DENOMINATOR, at + 4);
}

function text(value: string): number[] {
  return [...Buffer.from(`${value}\0`)];
}

/** The numbers the sensor records: three a pixel if it sees all colors there, and otherwise one. */
function sensorData(contents: DngContents): Buffer {
  const { colorAt, filters = COLOR_FILTERS, height, records = 'one color', width } = contents;
  const values: number[] = [];
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const color = colorAt(column, row);
      if (records === 'color') {
        values.push(...color);
      } else {
        // The scenes for a black-and-white camera are grey, so any color tells how bright they are.
        const filter = filters[(row % 2) * 2 + (column % 2)] ?? 0;
        values.push(color[filter] ?? 0);
      }
    }
  }
  const data = Buffer.alloc(values.length * 2);
  for (const [index, light] of values.entries()) {
    data.writeUInt16LE(Math.round(light * 65_535), index * 2);
  }
  return data;
}

/** The fields that say what the sensor's numbers mean. */
function sensorFields({
  asShotNeutral = DAYLIGHT_NEUTRAL,
  filters = COLOR_FILTERS,
  records = 'one color',
}: DngContents): Field[] {
  if (records === 'brightness') {
    return [
      ['BitsPerSample', 'short', [16]],
      ['PhotometricInterpretation', 'short', [PIXELS.linear]],
      ['SamplesPerPixel', 'short', [1]],
    ];
  }
  const colors: Field[] = [
    ['ColorMatrix1', 'signedRational', XYZ_TO_SRGB],
    ['AsShotNeutral', 'rational', [...asShotNeutral]],
    ['CalibrationIlluminant1', 'short', [DAYLIGHT]],
  ];
  if (records === 'color') {
    return [
      ...colors,
      ['BitsPerSample', 'short', [16, 16, 16]],
      ['PhotometricInterpretation', 'short', [PIXELS.linear]],
      ['SamplesPerPixel', 'short', [3]],
    ];
  }
  return [
    ...colors,
    ['BitsPerSample', 'short', [16]],
    ['PhotometricInterpretation', 'short', [PIXELS.colorFilters]],
    ['SamplesPerPixel', 'short', [1]],
    ['CFARepeatPatternDim', 'short', [2, 2]],
    ['CFAPattern', 'byte', [...filters]],
  ];
}

/** The directory of `fields`, to lie at `start` in the file, followed by their longer values. */
function directory(fields: Field[], start: number): Buffer {
  const sorted = fields.toSorted(([one], [other]) => TAGS[one] - TAGS[other]);
  const table = Buffer.alloc(2 + sorted.length * 12 + 4);
  table.writeUInt16LE(sorted.length, 0);
  const parts = [table];
  let end = start + table.length;
  for (const [index, [tag, typeName, values]] of sorted.entries()) {
    const type = FIELD_TYPES[typeName];
    const length = values.length * type.bytes;
    const written = Buffer.alloc(Math.max(4, length + (length % 2)));
    for (const [position, value] of values.entries()) {
      type.write(written, value, position * type.bytes);
    }
    const entry = 2 + index * 12;
    table.writeUInt16LE(TAGS[tag], entry);
    table.writeUInt16LE(type.code, entry + 2);
    table.writeUInt32LE(values.length, entry + 4);
    // Four bytes or fewer go in the entry itself, and more go after the table.
    if (length <= 4) {
      written.copy(table, entry + 8);
    } else {
      table.writeUInt32LE(end, entry + 8);
      parts.push(written);
      end += written.length;
    }
  }
  return Buffer.concat(parts);
}

/** The first bytes of a TIFF whose directory lies at `directoryStart`. */
function header(directoryStart: number): Buffer {
  const bytes = Buffer.from([0x49, 0x49, 42, 0, 0, 0, 0, 0]);
  bytes.writeUInt32LE(directoryStart, 4);
  return bytes;
}

const HEADER_LENGTH = 8;

/**
 * The smallest DNG, Adobe's open RAW format, that LibRaw reads as it does a camera's, mostly with one
 * value a pixel behind red, green and blue filters. So the tests need no real photo.
 */
export function makeDng(contents: DngContents): Buffer {
  const { height, orientation, width } = contents;
  const sensor = sensorData(contents);
  const [previewWidth, previewHeight] = contents.previewSize ?? [width, height];
  // Every part starts at an even byte, as TIFF asks.
  const preview = Buffer.concat([
    contents.preview ?? Buffer.alloc(0),
    Buffer.alloc((contents.preview?.length ?? 0) % 2),
  ]);
  const previewStart = HEADER_LENGTH + sensor.length;
  const previewDirectoryStart = previewStart + preview.length;
  const previewDirectory = directory(
    [
      // 1 is a smaller copy of the photo.
      ['NewSubfileType', 'long', [1]],
      ['ImageWidth', 'long', [previewWidth]],
      ['ImageLength', 'long', [previewHeight]],
      ['BitsPerSample', 'short', [8, 8, 8]],
      ['Compression', 'short', [JPEG_COMPRESSED]],
      ['PhotometricInterpretation', 'short', [PIXELS.jpegColors]],
      ['StripOffsets', 'long', [previewStart]],
      ['SamplesPerPixel', 'short', [3]],
      ['RowsPerStrip', 'long', [previewHeight]],
      ['StripByteCounts', 'long', [preview.length]],
    ],
    previewDirectoryStart,
  );
  const mainDirectoryStart = previewDirectoryStart + previewDirectory.length;
  const mainDirectory: Field[] = [
    ['NewSubfileType', 'long', [0]],
    ['ImageWidth', 'long', [width]],
    ['ImageLength', 'long', [height]],
    ['Compression', 'short', [UNCOMPRESSED]],
    ['Make', 'text', text('Prism')],
    ['Model', 'text', text('Test Camera')],
    ['StripOffsets', 'long', [HEADER_LENGTH]],
    ['Orientation', 'short', [orientation]],
    ['RowsPerStrip', 'long', [height]],
    ['StripByteCounts', 'long', [sensor.length]],
    ['DNGVersion', 'byte', [1, 4, 0, 0]],
    ['UniqueCameraModel', 'text', text('Prism Test Camera')],
    ['WhiteLevel', 'long', [65_535]],
    ...sensorFields(contents),
  ];
  if (contents.baselineExposure !== undefined) {
    mainDirectory.push(['BaselineExposure', 'signedRational', [contents.baselineExposure]]);
  }
  if (contents.preview) {
    mainDirectory.push(['SubIFDs', 'long', [previewDirectoryStart]]);
  }
  return Buffer.concat([
    header(mainDirectoryStart),
    sensor,
    preview,
    previewDirectory,
    directory(mainDirectory, mainDirectoryStart),
  ]);
}

/** An ordinary black-and-white TIFF with 16 bits a pixel, as a scanner writes: all one mid grey. */
export function makeGreyScan(edge: number): Buffer {
  const pixels = Buffer.alloc(edge * edge * 2, 0x80);
  const directoryStart = HEADER_LENGTH + pixels.length;
  const fields: Field[] = [
    ['ImageWidth', 'long', [edge]],
    ['ImageLength', 'long', [edge]],
    ['BitsPerSample', 'short', [16]],
    ['Compression', 'short', [UNCOMPRESSED]],
    ['PhotometricInterpretation', 'short', [PIXELS.blackAndWhite]],
    ['Make', 'text', text('Test Scanners')],
    ['StripOffsets', 'long', [HEADER_LENGTH]],
    ['SamplesPerPixel', 'short', [1]],
    ['RowsPerStrip', 'long', [edge]],
    ['StripByteCounts', 'long', [pixels.length]],
  ];
  return Buffer.concat([header(directoryStart), pixels, directory(fields, directoryStart)]);
}
