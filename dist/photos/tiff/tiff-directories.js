import { directoryLength, nextDirectoryOf, placeOutsideEntry, readEntries, readTiffHeader, TIFF_HEADER_BYTES, valueInEntry, } from '#photos/tiff-ifd';
import { refuse } from '#tags-error';
// The directories of a TIFF file, read from the disk one at a time: they can be anywhere in it,
// often after the image data. Each describes one image, a page, and says where the next is. How a
// directory is laid out is in `tiff-ifd.ts`.
/** The most pages looked at. A page may cost a read of the disk, and few documents have as many. */
const MAX_PAGES = 1000;
/** The most of a value read into memory at once, far more than any real metadata. */
const MAX_VALUE_BYTES = 64 * 1024 * 1024;
/** The directory at `position`, refused if it is empty or doesn't fit in the file. */
export async function readDirectory(file, position, order) {
    const count = await file.read(position, 2);
    const entryCount = count.length === 2 ? order.readShort(count, 0) : 0;
    const length = directoryLength(entryCount);
    if (position < TIFF_HEADER_BYTES || entryCount === 0 || position + length > file.size) {
        refuse('A directory of the TIFF is damaged.');
    }
    const bytes = await file.read(position, length);
    if (bytes.length < length) {
        refuse('The TIFF became shorter while it was read.');
    }
    return {
        bytes,
        entries: readEntries(bytes, order),
        next: nextDirectoryOf(bytes, order),
        order,
        position,
    };
}
/** The directory of the TIFF's first page. Refuses a file that isn't a TIFF of up to 4 GB. */
export async function readFirstDirectory(file) {
    // BigTIFF, for files over 4 GB, has the number 43 where a TIFF has 42, so it is refused here.
    const header = readTiffHeader(await file.read(0, TIFF_HEADER_BYTES));
    if (header === null) {
        refuse('It isn’t a TIFF.');
    }
    return readDirectory(file, header.firstDirectory, header.order);
}
/** The directories of the pages after `first`, refused if they lead back to one already read. */
export async function readLaterDirectories(file, first) {
    const later = [];
    const positions = new Set([first.position]);
    let { next } = first;
    while (next !== 0) {
        if (positions.has(next)) {
            refuse('The pages of the TIFF go round in a circle.');
        }
        if (positions.size === MAX_PAGES) {
            refuse('The TIFF has too many pages.');
        }
        positions.add(next);
        const directory = await readDirectory(file, next, first.order);
        later.push(directory);
        ({ next } = directory);
    }
    return later;
}
/** The bytes of the values of `entry`, refused if they are too many or outside the file. */
export async function readValue(file, entry, order) {
    const place = placeOutsideEntry(entry, order);
    if (place === null) {
        return valueInEntry(entry);
    }
    const { length, position } = place;
    if (length > MAX_VALUE_BYTES) {
        refuse('The TIFF’s metadata is too large.');
    }
    if (position < TIFF_HEADER_BYTES || position + length > file.size) {
        refuse('A tag of the TIFF points outside the file.');
    }
    const bytes = await file.read(position, length);
    if (bytes.length < length) {
        refuse('The TIFF became shorter while it was read.');
    }
    return bytes;
}
