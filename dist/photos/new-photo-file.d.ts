import { type FileHandle } from 'node:fs/promises';
/** Where a new photo comes from and goes to. */
export interface NewPhotoFiles {
    /** The photo as it is, which is only read. */
    photo: string;
    /** Where the new photo goes. */
    newFile: string;
}
/** A photo and its new file, both open. */
export interface OpenNewPhoto {
    source: FileHandle;
    /** The new file, open to read and write, and empty. */
    target: FileHandle;
}
/** Opens a photo and its new file, has `write` fill the new one, and closes both. */
export type NewPhotoFileWriter = (files: NewPhotoFiles, write: (opened: OpenNewPhoto) => Promise<void>) => Promise<void>;
/**
 * Makes the new file, which must not exist yet, with the photo's permissions. If `write` fails, no
 * new file is left.
 */
export declare const createNewPhotoFile: NewPhotoFileWriter;
/** Empties the new file, which is there already, and keeps what the system keeps about it. */
export declare const refillNewPhotoFile: NewPhotoFileWriter;
