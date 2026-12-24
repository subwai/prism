import type { Stars } from '#stars';
import { type PositionedFile } from '#windowed-file';
import { type FileHandle } from 'node:fs/promises';
/** A run of bytes in a file: where it starts, and how many bytes it takes. */
export interface ByteRange {
    position: number;
    length: number;
}
/** One run of bytes a rating changes: where it starts, the bytes there now, and the new ones. */
export interface ByteChange {
    position: number;
    /** The bytes the file holds there now, as long as `after`. */
    before: Buffer;
    after: Buffer;
}
/** What a photo's rating would change in place, worked out without writing anything. */
export type PhotoRatingPlan = {
    /** The rating fits where the photo keeps it. */
    kind: 'in-place';
    /** The bytes to change, none if the photo already holds the rating. */
    changes: ByteChange[];
} | {
    /** The rating can't be written in place. */
    kind: 'not-in-place';
    /** Why, in words. */
    reason: string;
};
/** What writing a photo's rating in place did. */
export type PhotoRatingWrite = {
    /** The rating was written into the photo where it is, or was already there. */
    kind: 'in-place';
    /** The bytes it changed, none if the photo already held the rating. */
    changedRanges: ByteRange[];
} | {
    /** The rating can't be written in place; nothing in the photo was changed. */
    kind: 'not-in-place';
    /** Why, in words. */
    reason: string;
};
/** What `planPhotoRating` works out for. */
export interface PhotoToRate {
    /** The photo's name or path, whose extension says whether it is a JPEG. */
    name: string;
    /** The photo, open to read. */
    file: PositionedFile;
    /** Its size in bytes. */
    size: number;
    /** The rating to give it, or `null` to take its rating out. */
    rating: Stars | null;
}
/**
 * Works out which bytes of the photo writing `rating` in place would change, reading it through
 * `file` and writing nothing, or why it can't be written in place. The caller checks the bytes
 * are still there and writes them, and moves the modified time forward.
 */
export declare function planPhotoRating({ name, file, size, rating, }: PhotoToRate): Promise<PhotoRatingPlan>;
/**
 * Writes `rating` into the JPEG open as `handle`, or with `null` takes it out, changing only
 * bytes of its XMP packet and keeping its length. Everything is read and written through
 * `handle`. Resolves with the bytes it changed, or with why it can't write in place, having
 * changed nothing. Rejects with a `TagsError`, having changed nothing, if another writer changed
 * the packet while this one was reading it.
 */
export declare function writePhotoRatingInPlace(handle: FileHandle, rating: Stars | null): Promise<PhotoRatingWrite>;
/**
 * Writes `rating` into the XMP of the photo `file`, or with `null` takes it out, in place: only
 * the bytes that differ are written, in the room the XMP packet leaves for edits, so the photo
 * keeps its length, and its modified time moves forward. Resolves with the bytes it changed, or
 * with why the rating can't be written in place, such as a photo that isn't a JPEG or whose XMP
 * has no room left, having changed nothing. Rejects with a `TagsError`, having changed nothing,
 * if another writer changed the XMP meanwhile, and with the system's error for a photo that
 * can't be opened to write.
 */
export declare function writePhotoRating(file: string, rating: Stars | null): Promise<PhotoRatingWrite>;
