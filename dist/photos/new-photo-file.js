import { open, rm } from 'node:fs/promises';
/**
 * Makes the new file, which must not exist yet, with the photo's permissions. If `write` fails, no
 * new file is left.
 */
export const createNewPhotoFile = async ({ newFile, photo }, write) => {
    const source = await open(photo, 'r');
    try {
        // `wx+` fails if the file exists, so nothing is ever written over.
        const target = await open(newFile, 'wx+');
        try {
            await write({ source, target });
            // The photo's permissions, whatever the program's own defaults are.
            await target.chmod((await source.stat()).mode);
        }
        catch (error) {
            await rm(newFile, { force: true });
            throw error;
        }
        finally {
            await target.close();
        }
    }
    finally {
        await source.close();
    }
};
/** Empties the new file, which is there already, and keeps what the system keeps about it. */
export const refillNewPhotoFile = async ({ newFile, photo }, write) => {
    const source = await open(photo, 'r');
    try {
        const target = await open(newFile, 'r+');
        try {
            await target.truncate(0);
            await write({ source, target });
        }
        finally {
            await target.close();
        }
    }
    finally {
        await source.close();
    }
};
