import { encodeBox } from '#iso-bmff';
import { encodeNumber } from '#photos/heif/encode-number';
import { FieldReader } from '#photos/heif/field-reader';
import { refuse } from '#tags-error';

// The `iloc` box says where the content of each item is: in one or more runs of bytes, its
// "extents". It is the one box of a photo that gives places in the file. How many bytes its numbers
// take is up to the file, and it may split a place into a base, shared by an item's extents, and
// an offset from there.

/** A run of bytes of an item's content. */
interface Extent {
  /** Where it starts, counted from the start of what holds it. */
  offset: number;
  length: number;
}

/** Where an item's content is. */
export interface ItemLocation {
  /** The item's number. */
  id: number;
  /** What holds it: the file, or the `idat` box beside this one, for a few bytes of content. */
  holder: 'file' | 'idat';
  /** Its runs of bytes, which make up its content one after another. */
  extents: Extent[];
}

/** What an `iloc` box holds. */
export interface ItemLocations {
  /** 0, 1 or 2. Version 0 knows no `idat`, and only version 2 has room for numbers over 65,535. */
  version: number;
  locations: ItemLocation[];
}

/** How many bytes the numbers of an `iloc` box may take. */
const FIELD_SIZES = new Set([0, 4, 8]);
/** How this package writes those sizes: 4 bytes for offsets and lengths, and no base or index. */
const WRITTEN_FIELD_SIZES = 0x44_00;

/** How many bytes an item's number, and the count of items, take in an `iloc` box of `version`. */
function idBytes(version: number): 2 | 4 {
  return version < 2 ? 2 : 4;
}

/** What the construction method of an item, a number, says holds its content. */
function holderOf(constructionMethod: number): ItemLocation['holder'] {
  switch (constructionMethod) {
    case 0: {
      return 'file';
    }
    case 1: {
      return 'idat';
    }
    default: {
      return refuse('The photo builds an item from other items.');
    }
  }
}

/** The four sizes that say how long the numbers of an `iloc` box are. */
function readFieldSizes(reader: FieldReader) {
  // Each takes half a byte, which is one hexadecimal digit.
  const sizes = Array.from(reader.bytes(2).toString('hex'), Number);
  if (!sizes.every((size) => FIELD_SIZES.has(size))) {
    refuse('The photo’s item locations have numbers of an unknown size.');
  }
  const [offset = 0, length = 0, base = 0, index = 0] = sizes;
  // Without lengths, each extent would run to the end of the file.
  if (length === 0) {
    refuse('The photo doesn’t say how long its items are.');
  }
  return { base, index, length, offset };
}

/** What the `iloc` box with `content` holds. */
export function readItemLocations(content: Buffer): ItemLocations {
  const reader = new FieldReader(content);
  const version = reader.number(1);
  if (version > 2) {
    refuse('The photo’s item locations are of an unknown version.');
  }
  reader.bytes(3);
  const sizes = readFieldSizes(reader);
  // The first version has neither construction methods nor the index they may use.
  const indexBytes = version === 0 ? 0 : sizes.index;
  const locations: ItemLocation[] = [];
  const count = reader.number(idBytes(version));
  for (let item = 0; item < count; item += 1) {
    const id = reader.number(idBytes(version));
    // Only the last of these 16 bits are used, and a value over 1 is refused either way.
    const holder = holderOf(version === 0 ? 0 : reader.number(2));
    if (reader.number(2) !== 0) {
      refuse('The photo keeps an item in another file.');
    }
    const base = reader.number(sizes.base);
    const extentCount = reader.number(2);
    const extents: Extent[] = [];
    for (let extent = 0; extent < extentCount; extent += 1) {
      reader.bytes(indexBytes);
      const offset = base + reader.number(sizes.offset);
      extents.push({ length: reader.number(sizes.length), offset });
    }
    locations.push({ extents, holder, id });
  }
  return { locations, version };
}

/**
 * An `iloc` box holding `locations`, always in the form iPhones write, whatever form the photo's own
 * had: 4 bytes for each offset and length, and whole offsets, with no base. A place then has one
 * way to be written, and always fits, but for a photo over 4 GB, which is refused. The length of the
 * box depends only on how many items and extents there are, not on where they are.
 */
export function encodeItemLocations({ locations, version }: ItemLocations): Buffer {
  const idSize = idBytes(version);
  const items = locations.flatMap(({ extents, holder, id }) => [
    encodeNumber(id, idSize),
    ...(version === 0 ? [] : [encodeNumber(holder === 'idat' ? 1 : 0, 2)]),
    // Which file it is in: this one.
    encodeNumber(0, 2),
    encodeNumber(extents.length, 2),
    ...extents.flatMap(({ length, offset }) => [encodeNumber(offset, 4), encodeNumber(length, 4)]),
  ]);
  const start = [Buffer.from([version, 0, 0, 0]), encodeNumber(WRITTEN_FIELD_SIZES, 2)];
  return encodeBox(
    'iloc',
    Buffer.concat([...start, encodeNumber(locations.length, idSize), ...items]),
  );
}
