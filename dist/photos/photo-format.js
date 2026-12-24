import { refuse } from '#tags-error';
import { decodePacket } from '#xmp-encoding';
/** How much of a photo's start says what kind it is. */
export const PHOTO_START_BYTES = 12;
/** The text of the XMP packet `bytes`, refused if it couldn't be written back as it was. */
export function xmpTextOf(bytes) {
    const text = decodePacket(bytes);
    if (text === null) {
        refuse('The photo’s XMP isn’t a packet.');
    }
    // Text that isn't valid UTF-8 would come back as other bytes.
    if (!Buffer.from(text).equals(bytes.subarray(0, Buffer.byteLength(text)))) {
        refuse('The photo’s XMP isn’t valid UTF-8.');
    }
    return text;
}
