import { findJpegRatingPacket } from '#photos/jpeg-xmp';
import { refuse, TagsError } from '#tags-error';
import { WindowedFile } from '#windowed-file';
import { encodePacket, RATING, RATING_PERCENT, withValue } from '#xmp-packet';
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
/**
 * `packet` with `rating` as `xmp:Rating`, or with `null` without one. `MicrosoftPhoto:Rating`,
 * the percentage that marks a site's rating, goes, as a person's rating isn't a site's.
 */
function withRating(packet, rating) {
    return withValue(withValue(packet, RATING, rating), RATING_PERCENT, null);
}
/** `packet` with `rating`, as many bytes as it was, or why it can't be made. */
function editPacket(packet, rating) {
    let edited;
    try {
        edited = withRating(packet.text, rating);
    }
    catch (error) {
        if (error instanceof TagsError) {
            return { kind: 'not-in-place', reason: error.message };
        }
        throw error;
    }
    const bytes = encodePacket(edited, packet.bytes.length);
    return bytes === null
        ? { kind: 'not-in-place', reason: 'Its XMP has no room left for the rating.' }
        : { bytes, kind: 'edited' };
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
            refuse('The photo’s XMP changed while its rating was being written.');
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
/** The one run of bytes that differs between `packet` and `edited`. */
function changeBetween(packet, edited) {
    const changed = differingRange(packet.bytes, edited);
    return changed === null
        ? []
        : [
            {
                after: edited.subarray(changed.start, changed.end),
                before: packet.bytes.subarray(changed.start, changed.end),
                position: packet.position + changed.start,
            },
        ];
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
    const search = await findJpegRatingPacket(new WindowedFile(file, size));
    switch (search.kind) {
        case 'not-in-place': {
            return { kind: 'not-in-place', reason: search.reason };
        }
        case 'no-packet': {
            // With no XMP there is no rating to take out, as long as EXIF holds none either.
            return rating === null
                ? { changes: [], kind: 'in-place' }
                : { kind: 'not-in-place', reason: 'It has no XMP to keep a rating in.' };
        }
        default: {
            const edit = editPacket(search.packet, rating);
            if (edit.kind === 'not-in-place') {
                return edit;
            }
            return { changes: changeBetween(search.packet, edit.bytes), kind: 'in-place' };
        }
    }
}
/**
 * Writes `rating` into the JPEG open as `handle`, or with `null` takes it out, changing only
 * bytes of its XMP packet and keeping its length. Everything is read and written through
 * `handle`. Resolves with the bytes it changed, or with why it can't write in place, having
 * changed nothing. Rejects with a `TagsError`, having changed nothing, if another writer changed
 * the packet while this one was reading it.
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
