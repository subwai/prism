import { type FileHandle } from 'node:fs/promises';
/** Where a new photo comes from and goes to. */
interface NewPhotoFiles {
    /** The photo as it is, which is only read. */
    photo: string;
    /** Where the new photo goes, which must not exist yet. */
    newFile: string;
}
/**
 * Makes the new photo at `newFile` with `write`, which is given `photo` open to read and the new
 * file open to write, and gives it the permissions of `photo`. If that fails, no new file is left.
 */
export declare function writeNewPhotoFile({ newFile, photo }: NewPhotoFiles, write: (source: FileHandle, target: FileHandle) => Promise<void>): Promise<void>;
export {};
