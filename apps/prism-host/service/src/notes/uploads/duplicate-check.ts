import { type FileEnds, haveSameEnds, readFileEnds } from '#notes/uploads/file-ends';
import { hashFileStart } from '#notes/uploads/hashed-append';
import { fileOfEntry } from '@prism/shared/entry-files';
import { isNotFoundOrNotAFolder } from '@prism/shared/fs-errors';
import { ContentHasher, type UploadName } from '@prism/sync';
import { stat } from 'node:fs/promises';

// Whether the library already holds an upload, checked in three steps, each costlier than the
// last and each run only on what the one before let through:
//
// 1. Its size: the catalog's index of files by size gives the few files of exactly that size,
//    nearly always none or one, without reading any other.
// 2. Its first and last 64 KB, against each of those files': two short reads each.
// 3. Its full hash, against each file whose ends matched: nearly always the very same photo. This
//    reads the library's file whole.

/** A library file the catalog holds, by its entry number and entry ID. */
export interface LibraryFile {
  entry: number;
  id: string;
}

/** What `findDuplicate` looks at. */
export interface DuplicateCheck {
  /** The library's root folder. */
  root: string;
  /** The upload, with the hash it was checked against as it arrived. */
  upload: UploadName;
  /** Where the complete upload is staged. */
  stagedFile: string;
  /** The catalog's files of the upload's size. */
  sameSizeFiles: AsyncIterable<LibraryFile>;
}

/** The library file holding the same bytes as the upload, or `null` if there is none. */
export async function findDuplicate(check: DuplicateCheck): Promise<LibraryFile | null> {
  const { root, sameSizeFiles, stagedFile, upload } = check;
  const uploadEnds = await readFileEnds(stagedFile, upload.sizeBytes);
  for await (const candidate of sameSizeFiles) {
    const file = fileOfEntry(root, candidate.id);
    // oxlint-disable-next-line no-await-in-loop -- one file at a time keeps the disk calm
    if (await holdsSameBytes({ file, upload, uploadEnds })) {
      return candidate;
    }
  }
  return null;
}

/** The content hash of `file`, or `null` if it changed while it was read. */
async function hashUnchangedFile(file: string): Promise<string | null> {
  const before = await stat(file);
  const hasher = new ContentHasher();
  await hashFileStart(hasher, file, before.size);
  const after = await stat(file);
  const isUnchanged = after.size === before.size && after.mtimeMs === before.mtimeMs;
  return isUnchanged ? hasher.finish() : null;
}

/** Whether `file` has the upload's ends and then its hash; `false` if it has gone since. */
async function holdsSameBytes(options: {
  file: string;
  upload: UploadName;
  uploadEnds: FileEnds;
}): Promise<boolean> {
  const { file, upload, uploadEnds } = options;
  try {
    const ends = await readFileEnds(file, upload.sizeBytes);
    if (!haveSameEnds(uploadEnds, ends)) {
      return false;
    }
    return (await hashUnchangedFile(file)) === upload.contentHash;
  } catch (error) {
    // The catalog can be a moment behind the disk: a file it lists may have just been removed.
    if (isNotFoundOrNotAFolder(error)) {
      return false;
    }
    throw error;
  }
}
