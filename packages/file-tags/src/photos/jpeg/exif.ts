import type { Replacement } from '#file-replacements';
import { APP1, type JpegLayout, type JpegSegment, readContent } from '#photos/jpeg/segments';
import { readMakerNote, withoutFirstDirectoryTags } from '#photos/tiff-ifd';
import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';

// A JPEG keeps EXIF, laid out as TIFF is, in an APP1 segment under this name.

const EXIF_NAME = 'Exif\0\0';
/** EXIF written with a wrong name, or a few stray bytes before it, which ExifTool still reads. */
const MISNAMED_EXIF = /^[\s\S]{0,4}Exif\0/iu;

/** Whether `segment` holds EXIF. */
export function isExif({ marker, name }: JpegSegment): boolean {
  return marker === APP1 && name.startsWith(EXIF_NAME);
}

/** The JPEG's EXIF segments, usually one. Refuses EXIF that isn't named as it should be. */
function exifSegments({ segments }: JpegLayout): JpegSegment[] {
  const found = segments.filter(({ marker, name }) => marker === APP1 && MISNAMED_EXIF.test(name));
  if (!found.every((segment) => isExif(segment))) {
    refuse('The JPEG’s EXIF has the wrong name.');
  }
  return found;
}

/** What takes `tags` out of the JPEG's EXIF, keeping its length. */
export async function exifEdits(
  file: WindowedFile,
  layout: JpegLayout,
  tags: ReadonlySet<number>,
): Promise<Replacement[]> {
  if (tags.size === 0) {
    return [];
  }
  const edits: Replacement[] = [];
  for (const segment of exifSegments(layout)) {
    const exif = await readContent(file, segment, EXIF_NAME.length);
    const edited = withoutFirstDirectoryTags(exif, tags);
    if (edited !== null) {
      const position = segment.contentStart + EXIF_NAME.length;
      edits.push({ bytes: edited, length: edited.length, position });
    }
  }
  return edits;
}

/** The camera's own notes in the JPEG's EXIF, one for each EXIF segment that has them. */
export async function readMakerNotes(file: WindowedFile, layout: JpegLayout): Promise<Buffer[]> {
  const notes: Buffer[] = [];
  for (const segment of exifSegments(layout)) {
    const note = readMakerNote(await readContent(file, segment, EXIF_NAME.length));
    if (note !== null) {
      notes.push(note);
    }
  }
  return notes;
}
