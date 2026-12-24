import { keepsLength } from '#file-replacements';
import { afterImageEdits } from '#photos/jpeg/after-image';
import { exifEdits } from '#photos/jpeg/exif';
import { iptcKeywordEdits } from '#photos/jpeg/iptc';
import { multiPictureEdits } from '#photos/jpeg/multi-picture';
import { readJpegLayout, startsAsJpeg } from '#photos/jpeg/segments';
import { findXmp, xmpEdits } from '#photos/jpeg/xmp';
import { refuse } from '#tags-error';
/** The most metadata read into memory at once, far more than any real photo has. */
const MAX_START_BYTES = 64 * 1024 * 1024;
/**
 * Reads what the JPEG `file` holds before its image. All of it is read at once, as one window of
 * the file, and what reads its parts after this takes them from there. So they are all from one
 * moment, even if another writer changes the file meanwhile, and one trip across a network share.
 */
export async function readJpegStart(file) {
    const layout = await readJpegLayout(file);
    if (layout.scanStart > MAX_START_BYTES) {
        refuse('The JPEG’s metadata is too large.');
    }
    await file.read(0, layout.scanStart);
    return { layout, xmp: await findXmp(file, layout) };
}
/**
 * What to replace in the JPEG for its metadata to be `metadata`. If every replacement keeps its
 * length, nothing else has to change; `planNewPhoto` sees to what else moves if one doesn't.
 */
export async function planMetadataEdits(file, { layout, xmp }, { exifTagsToRemove, packet, replacesKeywords }) {
    return [
        ...xmpEdits(layout, xmp, packet),
        ...(await exifEdits(file, layout, exifTagsToRemove)),
        ...(replacesKeywords ? await iptcKeywordEdits(file, layout) : []),
    ];
}
async function readXmp(file) {
    return (await readJpegStart(file)).xmp?.packet ?? null;
}
async function planNewPhoto(file, metadata) {
    const start = await readJpegStart(file);
    const edits = await planMetadataEdits(file, start, metadata);
    if (keepsLength(edits)) {
        return edits;
    }
    return [
        ...edits,
        ...(await multiPictureEdits(file, start.layout, edits)),
        ...(await afterImageEdits(file, start.layout, edits)),
    ];
}
/** JPEG photos. */
export const jpegFormat = { planNewPhoto, readXmp, startsAs: startsAsJpeg };
