import { keepsLength } from '#file-replacements';
import { planMetadataEdits, readJpegStart } from '#photos/jpeg/jpeg-format';
import { metadataWith } from '#photos/photo-tags';
import { refuse, TagsError } from '#tags-error';
import { WindowedFile } from '#windowed-file';
import { open } from 'node:fs/promises';
import path from 'node:path';
/** The photos whose rating can be written in place, by extension. */
const IN_PLACE_PHOTOS = new Set(['.jpeg', '.jpg']);
const ONLY_JPEGS = 'Only a JPEG’s rating is written in place.';
/** One second, by which a write moves the modified time forward if the system didn't. */
const ONE_SECOND_MS = 1000;
function notInPlace(reason) {
    return { kind: 'not-in-place', reason };
}
/** The one run of bytes from the first that differs to the last, or `null` if none differ. */
function differingRange(before, after) {
    let start = 0;
    while (start < before.length && before[start] === after[start]) {
        start += 1;
    }
    if (start === before.length) {
        return null;
    }
    let end = before.length;
    while (before[end - 1] === after[end - 1]) {
        end -= 1;
    }
    return { end, start };
}
/**
 * Moves the photo's modified time forward if the write didn't, as on a disk that keeps it to the
 * second, or for a photo whose time was ahead of the clock. Whatever looks for changed files by
 * their size and modified time would otherwise miss the new rating.
 */
async function moveModifiedTimeForward(handle, before) {
    const after = await handle.stat();
    if (after.mtimeMs <= before.mtimeMs) {
        await handle.utimes(after.atime, new Date(before.mtimeMs + ONE_SECOND_MS));
    }
}
/**
 * Writes `changes` into `file`, once a fresh read confirms the expected bytes are still there.
 * Rejects with `TagsError`, having written nothing, if another writer changed them meanwhile.
 */
async function applyPlannedChanges(file, changes) {
    for (const change of changes) {
        const now = await file.readFromDisk(change.position, change.before.length);
        if (!now.equals(change.before)) {
            refuse('The photo’s tags changed while its rating was being written.');
        }
    }
    for (const change of changes) {
        await file.write(change.position, change.after);
        const written = await file.readFromDisk(change.position, change.after.length);
        if (!written.equals(change.after)) {
            throw new Error('The photo’s rating didn’t read back as it was written.');
        }
    }
    return changes.map(({ after, position }) => ({ length: after.length, position }));
}
/**
 * The one run of bytes `replacement`, which keeps its length, changes in `file`, if any. The bytes
 * there now come from the same read as the ones it was worked out from; see `readJpegStart`.
 */
async function changeOf(file, { bytes, length, position }) {
    const before = await file.read(position, length);
    const changed = differingRange(before, bytes);
    return changed === null
        ? []
        : [
            {
                after: bytes.subarray(changed.start, changed.end),
                before: before.subarray(changed.start, changed.end),
                position: position + changed.start,
            },
        ];
}
/** Works out what `rating` changes in the JPEG `file`, which is refused if it can't be read. */
async function planJpegRating(file, rating) {
    const start = await readJpegStart(file);
    const metadata = metadataWith(start.xmp?.packet ?? null, { rating });
    const edits = await planMetadataEdits(file, start, metadata);
    if (!keepsLength(edits)) {
        return { kind: 'not-in-place', reason: 'Its XMP has no room for the rating.' };
    }
    const changes = [];
    for (const edit of edits) {
        changes.push(...(await changeOf(file, edit)));
    }
    return { changes, kind: 'in-place' };
}
/**
 * Works out which bytes of the photo writing `rating` in place would change, reading it through
 * `file` and writing nothing, or why it can't be written in place. The caller checks the bytes
 * are still there and writes them, and moves the modified time forward.
 */
export async function planPhotoRating({ name, file, size, rating, }) {
    if (!IN_PLACE_PHOTOS.has(path.extname(name).toLowerCase())) {
        return { kind: 'not-in-place', reason: ONLY_JPEGS };
    }
    try {
        return await planJpegRating(new WindowedFile(file, size), rating);
    }
    catch (error) {
        if (error instanceof TagsError) {
            return { kind: 'not-in-place', reason: error.message };
        }
        throw error;
    }
}
/**
 * Writes `rating` into the JPEG open as `handle`, or with `null` takes it out, changing only
 * bytes of its XMP and EXIF and keeping its length. Everything is read and written through
 * `handle`. Resolves with the bytes it changed, or with why it can't write in place, having
 * changed nothing. Rejects with a `TagsError`, having changed nothing, if another writer changed
 * them while this one was reading them.
 */
export async function writePhotoRatingInPlace(handle, rating) {
    const before = await handle.stat();
    const plan = await planPhotoRating({
        file: handle,
        name: 'photo.jpg',
        rating,
        size: before.size,
    });
    if (plan.kind === 'not-in-place') {
        return notInPlace(plan.reason);
    }
    if (plan.changes.length === 0) {
        return { changedRanges: [], kind: 'in-place' };
    }
    const changedRanges = await applyPlannedChanges(new WindowedFile(handle, before.size), plan.changes);
    await moveModifiedTimeForward(handle, before);
    return { changedRanges, kind: 'in-place' };
}
/**
 * Writes `rating` into the XMP of the photo `file`, or with `null` takes it out, in place: only
 * the bytes that differ are written, in the room the XMP packet leaves for edits, so the photo
 * keeps its length, and its modified time moves forward. Resolves with the bytes it changed, or
 * with why the rating can't be written in place, such as a photo that isn't a JPEG or whose XMP
 * has no room left, having changed nothing. Rejects with a `TagsError`, having changed nothing,
 * if another writer changed the XMP meanwhile, and with the system's error for a photo that
 * can't be opened to write.
 */
export async function writePhotoRating(file, rating) {
    if (!IN_PLACE_PHOTOS.has(path.extname(file).toLowerCase())) {
        return notInPlace(ONLY_JPEGS);
    }
    const handle = await open(file, 'r+');
    try {
        return await writePhotoRatingInPlace(handle, rating);
    }
    finally {
        await handle.close();
    }
}
