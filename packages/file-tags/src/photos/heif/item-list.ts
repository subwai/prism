import { encodeBox } from '#iso-bmff';
import { encodeNumber } from '#photos/heif/encode-number';
import { FieldReader } from '#photos/heif/field-reader';
import { refuse } from '#tags-error';

// The `iinf` box lists the items of a photo, an `infe` box for each: the main image, its tiles and
// thumbnail, its EXIF and its XMP. The `iref` box says which belongs to which, such as metadata to
// the image it describes.

/** The largest number an item has in the short forms of these boxes. */
export const MAX_SHORT_ID = 0xff_ff;

/** What the photo says an item is. */
export interface Item {
  /** Its number, which other boxes name it by. */
  id: number;
  /** Its four-letter type, such as `hvc1` or `Exif`, empty in the oldest form of the box. */
  type: string;
  /** The media type of an item of type `mime`, such as `application/rdf+xml`. */
  contentType: string;
  /** How the item is compressed, such as `deflate`, or empty if it isn't. */
  contentEncoding: string;
  isEncrypted: boolean;
}

/** That one item refers to others. */
export interface ItemReference {
  /** What the reference means, such as `cdsc`: the item describes the others. */
  type: string;
  from: number;
  to: number[];
}

/** The media type of XMP. */
const XMP_CONTENT_TYPE = 'application/rdf+xml';

export function isXmp({ contentType, type }: Item): boolean {
  // The oldest form of the box gives a media type and no item type.
  return (type === 'mime' || type === '') && contentType === XMP_CONTENT_TYPE;
}

/** The item the `infe` box with `content` lists. */
export function readItem(content: Buffer): Item {
  const reader = new FieldReader(content);
  const version = reader.number(1);
  if (version > 3) {
    refuse('The photo lists an item in an unknown way.');
  }
  reader.bytes(3);
  const id = reader.number(version === 3 ? 4 : 2);
  const isEncrypted = reader.number(2) !== 0;
  const type = version < 2 ? '' : reader.letters();
  // Its name, which nothing needs.
  reader.text();
  const hasContentType = type === '' || type === 'mime';
  const contentType = hasContentType ? reader.text() : '';
  const contentEncoding = hasContentType ? reader.text() : '';
  return { contentEncoding, contentType, id, isEncrypted, type };
}

/** An `infe` box that lists item `id` as XMP, hidden, as it isn't an image to show. */
export function encodeXmpItem(id: number): Buffer {
  const isShort = id <= MAX_SHORT_ID;
  const start = Buffer.from([isShort ? 2 : 3, 0, 0, 1]);
  // Its zero bytes are for not being encrypted, and the end of its empty name.
  const rest = Buffer.from(`\0\0mime\0${XMP_CONTENT_TYPE}\0`, 'latin1');
  return encodeBox('infe', Buffer.concat([start, encodeNumber(id, isShort ? 2 : 4), rest]));
}

/** The reference of `type` whose box has `content`, in an `iref` box of `version`. */
export function readReference(type: string, content: Buffer, version: number): ItemReference {
  const reader = new FieldReader(content);
  const idBytes = version === 0 ? 2 : 4;
  const from = reader.number(idBytes);
  const count = reader.number(2);
  return { from, to: Array.from({ length: count }, () => reader.number(idBytes)), type };
}

/** The box that says what `reference` does, for an `iref` box of `version`. */
export function encodeReference({ from, to, type }: ItemReference, version: number): Buffer {
  const idBytes = version === 0 ? 2 : 4;
  const count = encodeNumber(to.length, 2);
  const targets = to.map((id) => encodeNumber(id, idBytes));
  return encodeBox(type, Buffer.concat([encodeNumber(from, idBytes), count, ...targets]));
}
