import { windowExifTool } from '#exiftool';
import type { FileInfoField, FileInfoGroup } from '@prism/shared';

/**
 * How ExifTool is asked for a file's info:
 * - `-G1` puts the group each field comes from in front of its name, as in "IFD0:Make", so the
 *   panel can show where in the file each one is;
 * - `-a` keeps fields of the same name in different groups, such as the photo's own resolution
 *   and its embedded preview's, which ExifTool would otherwise drop.
 *
 * `-fast` is left out on purpose: it stops before the end of a JPEG, where some cameras keep
 * their multi-picture and depth data. The viewer has just read the same file to show it, so a
 * full read costs little more.
 */
const READ_ARGS = ['-G1', '-a'];

/** Fields about ExifTool itself rather than the file. */
const ABOUT_EXIFTOOL = new Set(['ExifTool:ExifToolVersion']);

/** How ExifTool writes a value it holds as bytes, such as an embedded preview. */
const BINARY_NOTE = /^\(Binary data (?<bytes>\d+) bytes, use -b option to extract\)$/u;

/**
 * Every field the photo or video `file` holds, grouped by where in the file each is. It uses its
 * own ExifTool process, so it never waits behind the background reads of photos' details.
 */
export async function readFileInfo(file: string): Promise<FileInfoGroup[]> {
  const fields = await windowExifTool().readRaw<Record<string, unknown>>(file, {
    readArgs: READ_ARGS,
  });
  return groupFileInfo(fields);
}

/**
 * The fields ExifTool read, as "Group:Name" keys, gathered into their groups in the order the
 * file holds them. Keys without a group, such as the file's path and the errors the ExifTool
 * library adds, are left out.
 */
export function groupFileInfo(fields: Record<string, unknown>): FileInfoGroup[] {
  const groups = new Map<string, FileInfoField[]>();
  for (const [key, value] of Object.entries(fields)) {
    const colon = key.indexOf(':');
    if (colon === -1 || ABOUT_EXIFTOOL.has(key)) {
      continue;
    }
    const group = key.slice(0, colon);
    const field = { name: nameInWords(key.slice(colon + 1)), value: valueInWords(value) };
    const groupFields = groups.get(group) ?? [];
    groupFields.push(field);
    groups.set(group, groupFields);
  }
  return [...groups].map(([name, groupFields]) => ({ fields: groupFields, name }));
}

/** "ExposureTime" as "Exposure Time", and "GPSLatitude" as "GPS Latitude". */
export function nameInWords(name: string): string {
  return name
    .replaceAll(/(?<before>[a-z\d])(?<word>[A-Z])/gu, '$<before> $<word>')
    .replaceAll(/(?<abbreviation>[A-Z])(?<word>[A-Z][a-z])/gu, '$<abbreviation> $<word>');
}

/** A value as people read it: a list joined by commas, and bytes by how many there are. */
export function valueInWords(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((item) => valueInWords(item)).join(', ');
  }
  if (typeof value === 'string') {
    const binary = BINARY_NOTE.exec(value);
    return binary ? `Binary data, ${binary.groups?.bytes} bytes` : value;
  }
  if (typeof value === 'object' && value !== null) {
    return JSON.stringify(value);
  }
  return String(value ?? '');
}
