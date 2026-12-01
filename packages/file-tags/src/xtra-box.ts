import { refuse } from '#tags-error';

// The Xtra box is where Windows keeps its own tags of an MP4, MOV or M4V file, inside
// `moov/udta`, and what Explorer shows as a video's stars and categories. Its content is a list
// of entries, each:
//
//   u32 size of the entry, these 4 bytes included    (big-endian, as the rest of the file)
//   u32 length of the name, then the name            (such as `WM/SharedUserRating`)
//   u32 count of values, then each value:
//     u32 size of the value, these 6 bytes included
//     u16 type: 8 a UTF-16 string ending in a zero, 19 a 64-bit number
//     the value itself, little-endian               (as Windows writes everything)
//
// ExifTool reads and writes it the same way, in its Microsoft module.

/** An entry of an Xtra box: its name and its bytes, whole, so an entry left alone is copied. */
export interface XtraEntry {
  name: string;
  bytes: Buffer;
}

/** The name of the entry that holds the rating, as a percentage; see `percentOf`. */
export const SHARED_USER_RATING = 'WM/SharedUserRating';
/** The name of the entry that holds the categories, Windows' keywords. */
export const CATEGORY = 'WM/Category';

const STRING_TYPE = 8;
const NUMBER_TYPE = 19;

/** The entries of an Xtra box's `content`. Refuses content that doesn't add up. */
export function parseXtra(content: Buffer): XtraEntry[] {
  const entries: XtraEntry[] = [];
  let offset = 0;
  while (offset + 8 <= content.length) {
    const size = content.readUInt32BE(offset);
    const nameLength = content.readUInt32BE(offset + 4);
    if (size < 12 + nameLength || offset + size > content.length) {
      refuse('The file’s Xtra box isn’t laid out as Windows writes it.');
    }
    const name = content.toString('latin1', offset + 8, offset + 8 + nameLength);
    entries.push({ bytes: content.subarray(offset, offset + size), name });
    offset += size;
  }
  return entries;
}

/** The values of `entry`: their types and their bytes. */
function valuesOf(entry: XtraEntry): { type: number; bytes: Buffer }[] {
  const nameLength = entry.bytes.readUInt32BE(4);
  const count = entry.bytes.readUInt32BE(8 + nameLength);
  const values: { type: number; bytes: Buffer }[] = [];
  let offset = 12 + nameLength;
  for (let index = 0; index < count && offset + 6 <= entry.bytes.length; index += 1) {
    const size = entry.bytes.readUInt32BE(offset);
    if (size < 6 || offset + size > entry.bytes.length) {
      break;
    }
    values.push({
      bytes: entry.bytes.subarray(offset + 6, offset + size),
      type: entry.bytes.readUInt16BE(offset + 4),
    });
    offset += size;
  }
  return values;
}

/** The text values of the entry named `name`, such as the categories. */
export function readStrings(entries: XtraEntry[], name: string): string[] {
  const entry = entries.find((each) => each.name === name);
  return entry
    ? valuesOf(entry)
        .filter(({ type }) => type === STRING_TYPE)
        .map(({ bytes }) => bytes.toString('utf16le').replace(/\0+$/u, ''))
    : [];
}

/** The first number of the entry named `name`, such as the rating's percentage. */
export function readNumber(entries: XtraEntry[], name: string): number | undefined {
  const entry = entries.find((each) => each.name === name);
  const value = entry && valuesOf(entry).find(({ type }) => type === NUMBER_TYPE);
  return value?.bytes.length === 8 ? Number(value.bytes.readBigUInt64LE(0)) : undefined;
}

/** An entry named `name` holding `values`, each with its type. */
function encodeEntry(name: string, values: { type: number; bytes: Buffer }[]): XtraEntry {
  const nameBytes = Buffer.from(name, 'latin1');
  const parts = values.flatMap(({ type, bytes }) => {
    const header = Buffer.alloc(6);
    header.writeUInt32BE(bytes.length + 6, 0);
    header.writeUInt16BE(type, 4);
    return [header, bytes];
  });
  const head = Buffer.alloc(12 + nameBytes.length);
  const size = head.length + parts.reduce((total, part) => total + part.length, 0);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(nameBytes.length, 4);
  nameBytes.copy(head, 8);
  head.writeUInt32BE(values.length, 8 + nameBytes.length);
  return { bytes: Buffer.concat([head, ...parts]), name };
}

/** `entries` with the entry named `name` replaced by `entry`, or with `null` taken out. */
function withEntry(entries: XtraEntry[], name: string, entry: XtraEntry | null): XtraEntry[] {
  if (!entry) {
    return entries.filter((each) => each.name !== name);
  }
  // In its old place, so the other entries keep theirs.
  const isThere = entries.some((each) => each.name === name);
  return isThere ? entries.map((each) => (each.name === name ? entry : each)) : [...entries, entry];
}

/** `entries` with the entry named `name` holding the number `value`, or taken out with `null`. */
export function withNumber(entries: XtraEntry[], name: string, value: number | null) {
  // Entries that already say so come back as they are, so an edit that changes nothing writes
  // nothing.
  if (readNumber(entries, name) === (value ?? undefined)) {
    return entries;
  }
  if (value === null) {
    return withEntry(entries, name, null);
  }
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(BigInt(value), 0);
  return withEntry(entries, name, encodeEntry(name, [{ bytes, type: NUMBER_TYPE }]));
}

/** `entries` with the entry named `name` holding `values`, or taken out if there are none. */
export function withStrings(entries: XtraEntry[], name: string, values: string[]) {
  if (readStrings(entries, name).join('\0') === values.join('\0')) {
    return entries;
  }
  if (values.length === 0) {
    return withEntry(entries, name, null);
  }
  const encoded = values.map((value) => ({
    bytes: Buffer.from(`${value}\0`, 'utf16le'),
    type: STRING_TYPE,
  }));
  return withEntry(entries, name, encodeEntry(name, encoded));
}

/** The content of an Xtra box holding `entries`. */
export function encodeXtra(entries: XtraEntry[]): Buffer {
  return Buffer.concat(entries.map(({ bytes }) => bytes));
}
