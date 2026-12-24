import { type FileHandle, open, rm } from 'node:fs/promises';

// Two ways to open a photo and the file its new version goes in. Neither looks up or opens a file
// more often than it has to, as each time is a trip across the network for a photo on a share.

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
export type NewPhotoFileWriter = (
  files: NewPhotoFiles,
  write: (opened: OpenNewPhoto) => Promise<void>,
) => Promise<void>;

/**
 * Makes the new file, which must not exist yet, with the photo's permissions. If `write` fails, no
 * new file is left.
 */
export const createNewPhotoFile: NewPhotoFileWriter = async ({ newFile, photo }, write) => {
  const source = await open(photo, 'r');
  try {
    // `wx+` fails if the file exists, so nothing is ever written over.
    const target = await open(newFile, 'wx+');
    try {
      await write({ source, target });
      // The photo's permissions, whatever the program's own defaults are.
      await target.chmod((await source.stat()).mode);
    } catch (error) {
      await rm(newFile, { force: true });
      throw error;
    } finally {
      await target.close();
    }
  } finally {
    await source.close();
  }
};

/** Empties the new file, which is there already, and keeps what the system keeps about it. */
export const refillNewPhotoFile: NewPhotoFileWriter = async ({ newFile, photo }, write) => {
  const source = await open(photo, 'r');
  try {
    const target = await open(newFile, 'r+');
    try {
      await target.truncate(0);
      await write({ source, target });
    } finally {
      await target.close();
    }
  } finally {
    await source.close();
  }
};
