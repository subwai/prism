import { type FileHandle, open, rm } from 'node:fs/promises';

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
export async function writeNewPhotoFile(
  { newFile, photo }: NewPhotoFiles,
  write: (source: FileHandle, target: FileHandle) => Promise<void>,
): Promise<void> {
  const source = await open(photo, 'r');
  try {
    // `wx+` fails if the file exists, so nothing is ever written over.
    const target = await open(newFile, 'wx+');
    try {
      await write(source, target);
      // A copy has its original's permissions, whatever the program's own defaults are.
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
}
