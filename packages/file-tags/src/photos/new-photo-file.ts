import { type FileHandle, open } from 'node:fs/promises';

/** Where a new photo comes from and goes to. */
export interface NewPhotoFiles {
  /** The photo as it is, which is only read. */
  photo: string;
  /** Where the new photo goes: a file that is already there, whatever it holds. */
  newFile: string;
}

/** A photo and its new file, both open. */
export interface OpenNewPhoto {
  source: FileHandle;
  /** The new file, open to read and write, and empty. */
  target: FileHandle;
}

/** Empties the new file and fills it with `write`, which is given both files open. */
export async function fillNewPhotoFile(
  { newFile, photo }: NewPhotoFiles,
  write: (files: OpenNewPhoto) => Promise<void>,
): Promise<void> {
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
}
