import { describeExif, formatSize } from '#data/entries';
import type { FileInfoField, FileInfoGroup, PhotoEntry } from '@prism/shared';

/** Dates as the system's language writes them, such as "12 Jun 2024, 21:14". */
const DATE_AND_TIME = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

/**
 * What the catalog already knows of `entry`, for the top of the Info panel. It shows at once,
 * and while the share is offline, as it needs no read of the file.
 */
export function summaryOf({ kind, metadata, exif, rating }: PhotoEntry): FileInfoField[] {
  const fields: [string, string | undefined][] = [
    ['Kind', kind === 'video' ? 'Video' : 'Photo'],
    ['Size', metadata && formatSize(metadata.size)],
    ['Modified', metadata && DATE_AND_TIME.format(metadata.modifiedMs)],
    ['Taken', exif?.takenMs === undefined ? undefined : DATE_AND_TIME.format(exif.takenMs)],
    ['Camera', exif && (describeExif(exif) || undefined)],
    ['Lens', exif?.lens],
    ['Keywords', exif?.tags?.join(', ') || undefined],
    ['Rating', rating && `${rating} of 5 stars`],
  ];
  return fields.flatMap(([name, value]) => (value ? [{ name, value }] : []));
}

const ANY_OF = new Intl.ListFormat('en', { type: 'disjunction' });

/** Says which of the photo's Lightroom edits Prism can't show, given their names. */
export function describeUnsupported(features: string[]): string {
  return `Prism can’t show ${ANY_OF.format(features)}, so this photo may look slightly different from Lightroom.`;
}

/** `text` without spaces and in lower case, so "datetimeoriginal" finds "Date Time Original". */
function looseText(text: string) {
  return text.replaceAll(/\s/gu, '').toLowerCase();
}

/**
 * The groups and fields that match what was typed in the panel's filter: a field whose name or
 * value holds it, or every field of a group whose name does. Spaces and case are ignored, so
 * ExifTool's own names, such as "DateTimeOriginal", find fields too. Groups left empty go.
 */
export function filterFileInfo(groups: FileInfoGroup[], typed: string): FileInfoGroup[] {
  const wanted = looseText(typed);
  if (wanted === '') {
    return groups;
  }
  const matches = (text: string) => looseText(text).includes(wanted);
  return groups.flatMap((group) => {
    if (matches(group.name)) {
      return [group];
    }
    const fields = group.fields.filter((field) => matches(field.name) || matches(field.value));
    return fields.length > 0 ? [{ ...group, fields }] : [];
  });
}

/** The groups as plain text, to copy: each group's name, then a line per field under it. */
export function fileInfoAsText(groups: FileInfoGroup[]): string {
  return groups
    .map(({ name, fields }) =>
      [`[${name}]`, ...fields.map((field) => `${field.name}: ${field.value}`)].join('\n'),
    )
    .join('\n\n');
}
