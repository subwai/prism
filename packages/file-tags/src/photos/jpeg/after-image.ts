import { movedPositionOf, type Replacement } from '#file-replacements';
import { readMakerNotes } from '#photos/jpeg/exif';
import type { JpegLayout } from '#photos/jpeg/segments';
import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';

// Many cameras and phones put more after the end of a JPEG's image, where viewers don't look: a
// motion photo's video, a preview, sound. New metadata moves all of it, so whatever says where it
// is has to be right after. Google's motion photos count from the end of the file, which nothing
// before the image changes, but Samsung's and some old formats count from its start, and some
// cameras' own notes count from the EXIF. The rules come from ExifTool's Samsung.pm, AFCP.pm,
// Exif.pm and the modules of each camera.

/** How the file ends when it holds data known to count from the start of the file. */
const AFCP_END = /AXS[!*][\s\S]{8}$/u;
const SAMSUNG_SOUND_END = 'QDIOBS';
const SAMSUNG_END = 'SEFT';
/** More than any of the endings above. */
const ENDING_BYTES = 12;

/** Samsung's directory of its data: a header of 12 bytes, then 12 bytes for each part. */
const SAMSUNG_HEADER = 'SEFH';
const SAMSUNG_ENTRY_BYTES = 12;
/** The longest directory ExifTool takes for one. */
const MAX_SAMSUNG_DIRECTORY_BYTES = 0x1_00_00;
/** The part that holds a motion photo's video, or says where it is. */
const MOTION_PHOTO = 0x0a_30;
/** A part that says where the video is, by this mark, its start and its size, 4 bytes each. */
const VIDEO_POINTER_MARK = 'mpv2';
const VIDEO_POINTER_BYTES = 12;
/** A part's own header: its kind, and the length of its name, which comes next. */
const PART_HEADER_BYTES = 8;
/** What a video starts with, after the 4 bytes of its first box's size. */
const VIDEO_START = 'ftyp';

/** The makers whose notes point at nothing outside the EXIF. */
const SELF_CONTAINED_NOTES = /^(?:Apple iOS\0|FUJIFILM|HDRP)/u;

const END_OF_IMAGE = Buffer.from([0xff, 0xd9]);
/** How much of the image is searched at once for its end. */
const SEARCH_BYTES = 1024 * 1024;

/** Whether the bytes at `position` start a video. */
async function isVideo(file: WindowedFile, position: number): Promise<boolean> {
  const start = await file.read(position, PART_HEADER_BYTES);
  return start.toString('latin1', 4) === VIDEO_START;
}

/**
 * What keeps the start of a motion photo's video right, in the part of Samsung's data at
 * `position` that takes `length` bytes, once `edits` move the video.
 */
async function videoPointerEdits(
  file: WindowedFile,
  { position, length, edits }: { position: number; length: number; edits: Replacement[] },
): Promise<Replacement[]> {
  const header = await file.read(position, PART_HEADER_BYTES);
  if (header.length < PART_HEADER_BYTES) {
    refuse('The JPEG’s Samsung data can’t be read.');
  }
  const nameLength = header.readUInt32LE(4);
  if (PART_HEADER_BYTES + nameLength + VIDEO_POINTER_BYTES !== length) {
    // It holds the video itself.
    return [];
  }
  const pointerAt = position + PART_HEADER_BYTES + nameLength;
  const pointer = await file.read(pointerAt, VIDEO_POINTER_BYTES);
  const isPointer =
    pointer.length === VIDEO_POINTER_BYTES &&
    pointer.toString('latin1', 0, 4) === VIDEO_POINTER_MARK;
  const video = isPointer
    ? { length: pointer.readUInt32BE(8), position: pointer.readUInt32BE(4) }
    : null;
  if (video === null || !(await isVideo(file, video.position))) {
    refuse('The JPEG’s Samsung data says where its video is in a way that isn’t known.');
  }
  const start = Buffer.alloc(4);
  start.writeUInt32BE(movedPositionOf(video, edits));
  return [{ bytes: start, length: start.length, position: pointerAt + 4 }];
}

/** What keeps Samsung's data at the end of the file right, once `edits` move it. */
async function samsungEdits(file: WindowedFile, edits: Replacement[]): Promise<Replacement[]> {
  const directoryEnd = file.size - PART_HEADER_BYTES;
  const directoryLength = (await file.read(directoryEnd, 4)).readUInt32LE();
  const start = directoryEnd - directoryLength;
  if (directoryLength > MAX_SAMSUNG_DIRECTORY_BYTES || directoryLength < 12 || start < 0) {
    refuse('The JPEG’s Samsung data can’t be read.');
  }
  const directory = await file.read(start, directoryLength);
  const count = directory.readUInt32LE(8);
  if (
    directory.toString('latin1', 0, 4) !== SAMSUNG_HEADER ||
    12 + count * SAMSUNG_ENTRY_BYTES > directoryLength
  ) {
    refuse('The JPEG’s Samsung data can’t be read.');
  }
  const pointerEdits: Replacement[] = [];
  for (let index = 0; index < count; index += 1) {
    const entry = 12 + index * SAMSUNG_ENTRY_BYTES;
    // Each part is found by how far before the directory it starts.
    const position = start - directory.readUInt32LE(entry + 4);
    const length = directory.readUInt32LE(entry + 8);
    if (directory.readUInt16LE(entry + 2) === MOTION_PHOTO) {
      if (position < 0) {
        refuse('The JPEG’s Samsung data can’t be read.');
      }
      pointerEdits.push(...(await videoPointerEdits(file, { edits, length, position })));
    }
  }
  return pointerEdits;
}

/** Where the image that starts at `scanStart` ends, or the end of the file if it is cut short. */
async function findEndOfImage(file: WindowedFile, scanStart: number): Promise<number> {
  let position = scanStart;
  while (position < file.size) {
    const bytes = await file.read(position, SEARCH_BYTES);
    const found = bytes.indexOf(END_OF_IMAGE);
    if (found !== -1) {
      return position + found + END_OF_IMAGE.length;
    }
    // One byte less, as the two may fall on either side.
    position += Math.max(1, bytes.length - 1);
  }
  return file.size;
}

/**
 * Refuses a photo whose camera's own notes may point at data after the image. Each camera lays
 * them out in its own way, which only ExifTool knows, so any with data there is refused, unless its
 * maker is known not to do that.
 */
async function refusePointersInMakerNotes(file: WindowedFile, layout: JpegLayout): Promise<void> {
  const notes = await readMakerNotes(file, layout);
  const areSelfContained = notes.every((note) =>
    SELF_CONTAINED_NOTES.test(note.toString('latin1', 0, 16)),
  );
  if (!areSelfContained && (await findEndOfImage(file, layout.scanStart)) < file.size) {
    refuse('The camera’s notes in the JPEG may point at data after its image.');
  }
}

/**
 * What keeps the data after the image right once `edits` move it. Refuses a photo in which
 * something may point there in a way that isn't known.
 */
export async function afterImageEdits(
  file: WindowedFile,
  layout: JpegLayout,
  edits: Replacement[],
): Promise<Replacement[]> {
  const ending = await file.read(Math.max(0, file.size - ENDING_BYTES), ENDING_BYTES);
  const text = ending.toString('latin1');
  if (AFCP_END.test(text) || text.endsWith(SAMSUNG_SOUND_END)) {
    refuse('The JPEG ends with data that counts from the start of the file.');
  }
  if (text.endsWith(SAMSUNG_END)) {
    // Only Samsung's phones write it, and their cameras' notes point at nothing there.
    return samsungEdits(file, edits);
  }
  await refusePointersInMakerNotes(file, layout);
  return [];
}
