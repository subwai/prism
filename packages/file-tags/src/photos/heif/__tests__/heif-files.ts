import { encodeBox } from '#iso-bmff';
import { FRAMES } from '../../../__tests__/files.ts';
import { exifSegment } from '../../__tests__/jpeg-files.ts';
import { packetWith } from '../../__tests__/photo-changes.ts';

// HEIF photos built box by box, in every form of the boxes that list and place their items, and a
// reader of their items that shares nothing with the code it checks.

/** The type of an item that is XMP: its item type and media type, with no compression. */
export const XMP_TYPE = 'mime\0application/rdf+xml\0';

/** An item to put in a photo. */
export interface TestItem {
  id: number;
  /** Its four-letter type, and for a `mime` item its empty name, media type and compression. */
  type: string;
  content: Buffer;
  /** Whether its content goes in the `idat` box rather than in `mdat`. */
  isInIdat?: boolean;
  /** How many extents its content is split into, 1 if left out. */
  extents?: number;
  /** Which other items it describes. */
  describes?: number[];
}

/** How a photo is laid out. */
export interface TestLayout {
  items: TestItem[];
  /** The version of the box that places the items, 1 if left out. */
  version?: number;
  /** How many bytes its offsets, lengths, bases and indexes take, `4400` if left out. */
  sizes?: string;
  /** Boxes between `meta` and `mdat`, and after `mdat`. */
  beforeImage?: Buffer[];
  afterImage?: Buffer[];
  /** More boxes at the end of the `meta` box. */
  inMeta?: Buffer[];
  /** Whether `mdat` comes before `meta`. */
  isImageFirst?: boolean;
  /** Whether each box that has them uses its form for large item numbers. */
  hasLongIds?: boolean;
}

/** `value` in `size` bytes. */
export function numberIn(value: number, size: number): Buffer {
  const bytes = Buffer.alloc(size);
  if (size === 8) {
    bytes.writeBigUInt64BE(BigInt(value));
  } else if (size > 0) {
    bytes.writeUIntBE(value, 0, size);
  }
  return bytes;
}

/** A box of `type` whose content starts with `version`, and `flags`. */
export function versionedBox(type: string, version: number, ...parts: Buffer[]): Buffer {
  return encodeBox(type, Buffer.concat([Buffer.from([version, 0, 0, 0]), ...parts]));
}

const HANDLER = versionedBox('hdlr', 0, Buffer.from('\0\0\0\0pict\0\0\0\0\0\0\0\0\0\0\0\0\0'));

/** The box that lists `items`. */
function itemList(items: TestItem[], hasLongIds: boolean): Buffer {
  const entries = items.map(({ id, type }) =>
    versionedBox(
      'infe',
      hasLongIds ? 3 : 2,
      numberIn(id, hasLongIds ? 4 : 2),
      // Not encrypted, its type, and after that its empty name.
      Buffer.from(`\0\0${type.slice(0, 4)}\0${type.slice(5)}`),
    ),
  );
  const count = numberIn(items.length, hasLongIds ? 4 : 2);
  return versionedBox('iinf', hasLongIds ? 1 : 0, count, ...entries);
}

/** The box that says which items describe which, or nothing if none does. */
function itemReferences(items: TestItem[], hasLongIds: boolean): Buffer {
  const idBytes = hasLongIds ? 4 : 2;
  const references = items
    .filter(({ describes }) => describes)
    .map(({ describes = [], id, type }) =>
      // An HDR image is derived from others, and metadata describes them.
      encodeBox(
        type === 'tmap' ? 'dimg' : 'cdsc',
        Buffer.concat([
          numberIn(id, idBytes),
          numberIn(describes.length, 2),
          ...describes.map((each) => numberIn(each, idBytes)),
        ]),
      ),
    );
  return references.length === 0
    ? Buffer.alloc(0)
    : versionedBox('iref', hasLongIds ? 1 : 0, ...references);
}

/** The content of `item` cut into its extents, the last of which takes what is left over. */
function extentsOf({ content, extents = 1 }: TestItem): Buffer[] {
  const length = Math.floor(content.length / extents);
  return Array.from({ length: extents }, (_unused, index) =>
    content.subarray(index * length, index === extents - 1 ? undefined : (index + 1) * length),
  );
}

/**
 * The runs of bytes an `mdat` or `idat` box holds, and where each starts in it. Extents are kept
 * apart by a byte, so that reading one too many or too few shows.
 */
function packed(items: TestItem[]) {
  const starts = new Map<number, number[]>();
  const parts: Buffer[] = [];
  let position = 0;
  for (const item of items) {
    const itemStarts: number[] = [];
    for (const extent of extentsOf(item)) {
      itemStarts.push(position);
      parts.push(extent, Buffer.from([0xee]));
      position += extent.length + 1;
    }
    starts.set(item.id, itemStarts);
  }
  return { content: Buffer.concat(parts), starts };
}

/** A HEIF photo laid out as `layout` says, whose first item is the photo itself. */
export function heifOf({
  afterImage = [],
  beforeImage = [],
  hasLongIds = false,
  inMeta = [],
  isImageFirst = false,
  items,
  sizes = '4400',
  version = 1,
}: TestLayout): Buffer {
  const [offsetBytes = 0, lengthBytes = 0, baseBytes = 0, indexBytes = 0] = Array.from(
    sizes,
    Number,
  );
  const image = packed(items.filter(({ isInIdat }) => !isInIdat));
  const small = packed(items.filter(({ isInIdat }) => isInIdat));
  const idBytes = version === 2 ? 4 : 2;
  const locations = (imageStart: number) =>
    versionedBox(
      'iloc',
      version,
      Buffer.from(sizes, 'hex'),
      numberIn(items.length, idBytes),
      ...items.flatMap((item) => {
        const starts = (image.starts.get(item.id) ?? small.starts.get(item.id) ?? []).map(
          (start) => start + (item.isInIdat ? 0 : imageStart),
        );
        const base = baseBytes === 0 ? 0 : (starts[0] ?? 0);
        return [
          numberIn(item.id, idBytes),
          version === 0 ? Buffer.alloc(0) : numberIn(item.isInIdat ? 1 : 0, 2),
          numberIn(0, 2),
          numberIn(base, baseBytes),
          numberIn(starts.length, 2),
          ...extentsOf(item).flatMap(({ length }, index) => [
            numberIn(0, version === 0 ? 0 : indexBytes),
            numberIn((starts[index] ?? 0) - base, offsetBytes),
            numberIn(length, lengthBytes),
          ]),
        ];
      }),
    );
  const meta = (imageStart: number) =>
    versionedBox(
      'meta',
      0,
      HANDLER,
      versionedBox('pitm', hasLongIds ? 1 : 0, numberIn(items[0]?.id ?? 0, hasLongIds ? 4 : 2)),
      locations(imageStart),
      itemList(items, hasLongIds),
      itemReferences(items, hasLongIds),
      ...(small.content.length > 0 ? [encodeBox('idat', small.content)] : []),
      ...inMeta,
    );
  const fileType = encodeBox('ftyp', Buffer.from('heic\0\0\0\0mif1heic'));
  const mdat = encodeBox('mdat', image.content);
  if (isImageFirst) {
    return Buffer.concat([fileType, mdat, meta(fileType.length + 8), ...afterImage]);
  }
  const before = Buffer.concat(beforeImage);
  const imageStart = fileType.length + meta(0).length + before.length + 8;
  return Buffer.concat([fileType, meta(imageStart), before, mdat, ...afterImage]);
}

export const OLD = packetWith("xmp:Rating='2'");
export const NEW = packetWith("xmp:Rating='5' xmp:Label='a longer packet than the old one'");

/** The photo itself, made of two tiles, as a phone's is, with its layout in the `idat` box. */
export const PHOTO: TestItem = { content: Buffer.from('a grid of 1 × 2'), id: 1, type: 'grid' };
export const TILES: TestItem[] = [
  { content: FRAMES.subarray(0, 900), id: 2, type: 'hvc1' },
  { content: FRAMES.subarray(900, 2000), id: 3, type: 'hvc1' },
];
export const DEPTH_MAP: TestItem = { content: FRAMES.subarray(2000, 2300), id: 4, type: 'hvc1' };

/** EXIF as a HEIF item holds it: how long the name before its TIFF data is, the name, the data. */
export function exifItem(tags: number[]): TestItem {
  const content = Buffer.concat([numberIn(6, 4), exifSegment(tags).subarray(4)]);
  return { content, describes: [1], id: 5, type: 'Exif' };
}

export const EXIF = exifItem([0x01_0f, 0x01_10]);

export function xmpItem(packet: string, item: Partial<TestItem> = {}): TestItem {
  return { content: Buffer.from(packet), describes: [1], id: 6, type: XMP_TYPE, ...item };
}

export const IMAGES = [PHOTO, ...TILES, DEPTH_MAP, EXIF];

/** The content of the first box of `type` in `boxes`, and where it starts. */
function contentIn(boxes: Buffer, type: string): { content: Buffer; start: number } {
  let start = 0;
  while (start < boxes.length) {
    const end = start + boxes.readUInt32BE(start);
    if (boxes.toString('latin1', start + 4, start + 8) === type) {
      return { content: boxes.subarray(start + 8, end), start: start + 8 };
    }
    start = end;
  }
  return { content: Buffer.alloc(0), start: 0 };
}

/** The content of every item of `photo`, by its number, found through its `iloc` box. */
export function contentsOf(photo: Buffer): Map<number, Buffer> {
  const boxes = contentIn(photo, 'meta').content.subarray(4);
  const { content: iloc } = contentIn(boxes, 'iloc');
  const { content: idat } = contentIn(boxes, 'idat');
  let position = 4;
  const next = (size: number) => {
    position += size;
    return size === 0 ? 0 : Number(`0x${iloc.toString('hex', position - size, position)}`);
  };
  const [version = 0] = iloc;
  const [offsetBytes = 0, lengthBytes = 0, baseBytes = 0, indexBytes = 0] = Array.from(
    iloc.toString('hex', 4, 6),
    Number,
  );
  next(2);
  const idBytes = version === 2 ? 4 : 2;
  const contents = new Map<number, Buffer>();
  for (let left = next(idBytes); left > 0; left -= 1) {
    const id = next(idBytes);
    const holder = version > 0 && next(2) === 1 ? idat : photo;
    next(2);
    const base = next(baseBytes);
    const extents: Buffer[] = [];
    for (let extentsLeft = next(2); extentsLeft > 0; extentsLeft -= 1) {
      next(version === 0 ? 0 : indexBytes);
      const start = base + next(offsetBytes);
      extents.push(holder.subarray(start, start + next(lengthBytes)));
    }
    contents.set(id, Buffer.concat(extents));
  }
  return contents;
}

/** The types of the boxes at the top level of `photo`, in order. */
export function topLevelTypes(photo: Buffer): string[] {
  const types: string[] = [];
  for (let start = 0; start < photo.length; start += photo.readUInt32BE(start)) {
    types.push(photo.toString('latin1', start + 4, start + 8));
  }
  return types;
}
