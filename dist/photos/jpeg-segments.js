/** The marker of APP1, the segment that holds EXIF or XMP. */
export const APP1 = 0xe1;
/** "Start of scan": the compressed image follows, so no more metadata does. */
const START_OF_SCAN = 0xda;
/** "End of image". */
const END_OF_IMAGE = 0xd9;
/** Whether `marker` stands alone, with no length or content after it. */
function standsAlone(marker) {
    // TEM, and the restart markers RST0 to RST7.
    return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7);
}
/**
 * The segments of the JPEG `file` before its image data, or `null` if it isn't a JPEG or its
 * segments don't fit in it. It reads only their markers and lengths, a few bytes each, which
 * the file's windows hold many of at once.
 */
export async function readJpegSegments(file) {
    const start = await file.read(0, 2);
    if (start.length < 2 || start[0] !== 0xff || start[1] !== 0xd8) {
        return null;
    }
    const segments = [];
    let position = 2;
    while (position < file.size) {
        const header = await file.read(position, 4);
        const [first, marker] = header;
        if (first !== 0xff || marker === undefined) {
            return null;
        }
        if (marker === 0xff) {
            // A fill byte before the marker, which JPEG allows.
            position += 1;
            continue;
        }
        if (marker === START_OF_SCAN || marker === END_OF_IMAGE) {
            return segments;
        }
        if (standsAlone(marker)) {
            position += 2;
            continue;
        }
        if (header.length < 4 || header.readUInt16BE(2) < 2) {
            return null;
        }
        const contentLength = header.readUInt16BE(2) - 2;
        segments.push({ contentLength, contentStart: position + 4, marker });
        position += 4 + contentLength;
    }
    // The file ended before its image data.
    return null;
}
