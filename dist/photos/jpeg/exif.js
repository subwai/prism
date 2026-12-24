import { APP1, readContent } from '#photos/jpeg/segments';
import { findEntry, placeOutsideEntry, readDirectoryIn, readFirstDirectoryIn, valueInEntry, withoutFirstDirectoryTags, } from '#photos/tiff-ifd';
import { refuse } from '#tags-error';
// A JPEG keeps EXIF, laid out as TIFF is, in an APP1 segment under this name.
const EXIF_NAME = 'Exif\0\0';
/** EXIF written with a wrong name, or a few stray bytes before it, which ExifTool still reads. */
const MISNAMED_EXIF = /^[\s\S]{0,4}Exif\0/iu;
/** The tag that says where the EXIF directory is, and in that one, the camera's own notes. */
const EXIF_DIRECTORY = 0x87_69;
const MAKER_NOTE = 0x92_7c;
/** Whether `segment` holds EXIF. */
export function isExif({ marker, name }) {
    return marker === APP1 && name.startsWith(EXIF_NAME);
}
/** The JPEG's EXIF segments, usually one. Refuses EXIF that isn't named as it should be. */
function exifSegments({ segments }) {
    const found = segments.filter(({ marker, name }) => marker === APP1 && MISNAMED_EXIF.test(name));
    if (!found.every((segment) => isExif(segment))) {
        refuse('The JPEG’s EXIF has the wrong name.');
    }
    return found;
}
/** What takes `tags` out of the JPEG's EXIF, keeping its length. */
export async function exifEdits(file, layout, tags) {
    if (tags.size === 0) {
        return [];
    }
    const edits = [];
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
/** The bytes of the values of `entry`, cut short where they run past the end of `exif`. */
function valueOf(exif, entry, order) {
    const place = placeOutsideEntry(entry, order);
    return place ? exif.subarray(place.position, place.position + place.length) : valueInEntry(entry);
}
/** The directory of `exif` with details of how the photo was taken, or `null` if it has none. */
function readExifDirectory(exif) {
    const first = readFirstDirectoryIn(exif);
    if (first === null) {
        return refuse('The photo’s EXIF can’t be read.');
    }
    const pointer = findEntry(first, EXIF_DIRECTORY);
    if (pointer === null) {
        return null;
    }
    const { order } = first;
    const position = valueOf(exif, pointer, order);
    return ((position.length === 4 ? readDirectoryIn(exif, order.readLong(position, 0), order) : null) ??
        refuse('The photo’s EXIF can’t be read.'));
}
/**
 * The camera's own notes in `exif`, or `null` if it has none. They are empty if they are kept
 * outside the EXIF, as a few Leicas do. Refuses EXIF that can't be read.
 */
function readMakerNote(exif) {
    const directory = readExifDirectory(exif);
    const entry = directory && findEntry(directory, MAKER_NOTE);
    return entry && valueOf(exif, entry, directory.order);
}
/** The camera's own notes in the JPEG's EXIF, one for each EXIF segment that has them. */
export async function readMakerNotes(file, layout) {
    const notes = [];
    for (const segment of exifSegments(layout)) {
        const note = readMakerNote(await readContent(file, segment, EXIF_NAME.length));
        if (note !== null) {
            notes.push(note);
        }
    }
    return notes;
}
