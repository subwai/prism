// TIFF files built directory by directory, so each test shows the tags it is about, and a reader
// of them that shares no code with the package's own.

export const MAKE = 0x01_0f;
export const XMP = 0x02_bc;
export const SUB_DIRECTORIES = 0x01_4a;
const STRIP_OFFSETS = 0x01_11;

export const BYTE = 1;
export const ASCII = 2;
export const SHORT = 3;
export const LONG = 4;

/** How many bytes one value of each type used here takes. */
const TYPE_BYTES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 7: 1 };

/** A tag: its number, the type of its values, and their bytes, or the numbers they are. */
export type Tag = [tag: number, type: number, value: Buffer | string | number[]];

/** What stands in for each page's compressed image, which no write may change or move. */
export const PIXELS = Buffer.from(Array.from({ length: 1000 }, (_unused, index) => index % 251));

type Order = 'II' | 'MM';

/** `value` as a long of four bytes, or a short of two, in the byte order `order`. */
function numberOf(value: number, type: number, order: Order): Buffer {
  const length = TYPE_BYTES[type] ?? 4;
  const bytes = Buffer.alloc(length);
  if (order === 'II') {
    bytes.writeUIntLE(value, 0, length);
  } else {
    bytes.writeUIntBE(value, 0, length);
  }
  return bytes;
}

function valueBytes([, type, value]: Tag, order: Order): Buffer {
  return Array.isArray(value)
    ? Buffer.concat(value.map((number) => numberOf(number, type, order)))
    : Buffer.from(value);
}

/**
 * A TIFF of `pages`, each a list of tags. A page's image comes first, then its long values, then
 * its directory, as many programs write them. `tags` go in the order given, after which the tag
 * that says where the page's image is goes in its place.
 */
export function tiffOf(pages: Tag[][], order: Order = 'II'): Buffer {
  const parts = [Buffer.from(order), numberOf(42, SHORT, order), Buffer.alloc(4)];
  let length = 8;
  const add = (bytes: Buffer) => {
    const position = length;
    const padded = Buffer.concat([bytes], bytes.length + (bytes.length % 2));
    parts.push(padded);
    length += padded.length;
    return position;
  };
  // Where the place of the next directory has to be written, once it is known.
  const pointers = [{ at: 4, to: 0 }];
  for (const tags of pages) {
    const strip: Tag = [STRIP_OFFSETS, LONG, [add(PIXELS)]];
    const after = tags.findIndex(([tag]) => tag > STRIP_OFFSETS);
    const entries = tags.toSpliced(after === -1 ? tags.length : after, 0, strip).map((tag) => {
      const value = valueBytes(tag, order);
      const [number, type] = tag;
      const count = value.length / (TYPE_BYTES[type] ?? 1);
      return Buffer.concat([
        numberOf(number, SHORT, order),
        numberOf(type, SHORT, order),
        numberOf(count, LONG, order),
        value.length > 4 ? numberOf(add(value), LONG, order) : Buffer.concat([value], 4),
      ]);
    });
    const directory = [numberOf(entries.length, SHORT, order), ...entries, Buffer.alloc(4)];
    const last = pointers.at(-1);
    if (last) {
      last.to = add(Buffer.concat(directory));
    }
    pointers.push({ at: length - 4, to: 0 });
  }
  const file = Buffer.concat(parts);
  for (const { at, to } of pointers) {
    numberOf(to, LONG, order).copy(file, at);
  }
  return file;
}

/** Where the first directory of `tiff` is. */
export function firstDirectoryOf(tiff: Buffer): number {
  return tiff.toString('latin1', 0, 2) === 'II' ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
}

/** Every page of `tiff`: the bytes of each tag's values, by its number, in the order kept. */
export function pagesIn(tiff: Buffer): Map<number, Buffer>[] {
  const isLittle = tiff.toString('latin1', 0, 2) === 'II';
  const short = (at: number) => (isLittle ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const long = (at: number) => (isLittle ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
  const pages: Map<number, Buffer>[] = [];
  let directory = long(4);
  while (directory !== 0) {
    const page = new Map<number, Buffer>();
    const count = short(directory);
    for (let entry = directory + 2; entry < directory + 2 + count * 12; entry += 12) {
      const length = long(entry + 4) * (TYPE_BYTES[short(entry + 2)] ?? 1);
      const start = length > 4 ? long(entry + 8) : entry + 8;
      page.set(short(entry), tiff.subarray(start, start + length));
    }
    pages.push(page);
    directory = long(directory + 2 + count * 12);
  }
  return pages;
}

function tagNumbersOf(page: Map<number, Buffer>): number[] {
  return [...page.keys()];
}

/** The numbers of the tags on every page of `tiff`, in the order kept. */
export function tagsIn(tiff: Buffer): number[][] {
  return pagesIn(tiff).map((page) => tagNumbersOf(page));
}
