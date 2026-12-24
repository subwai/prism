import type { HostDatabase } from '#database/open';
import { type FileEnds, haveSameEnds, readFileEnds } from '#notes/uploads/file-ends';
import { readFileContents } from '#operations/read-file-contents';
import { findFileContents, saveFileContents } from '#repositories/file-contents';
import { fileOfEntry } from '@prism/shared/entry-files';
import { isNotFoundOrNotAFolder } from '@prism/shared/fs-errors';
import type { UploadName } from '@prism/sync';
import { stat } from 'node:fs/promises';

// Whether the library already holds an upload, checked in three steps, each costlier than the
// last and each run only on what the one before let through:
//
// 1. Its size: the catalog's index of files by size gives the few files of exactly that size,
//    nearly always none or one, without reading any other.
// 2. Its first and last 64 KB, against each of those files': two short reads each.
// 3. Its full hash, against each file whose ends matched. Each hash is kept in `file_contents`
//    with its 4 MiB block table (shared with the operation log), so a file is read whole at most
//    once while unchanged.

/** A library file the catalog holds, by its entry number and entry ID. */
export interface LibraryFile {
  entry: number;
  id: string;
}

/** What `findDuplicate` looks at. */
export interface DuplicateCheck {
  /** The host database holding the shared `file_contents` hash cache. */
  db: HostDatabase;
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
  const { db, root, sameSizeFiles, stagedFile, upload } = check;
  const uploadEnds = await readFileEnds(stagedFile, upload.sizeBytes);
  for await (const candidate of sameSizeFiles) {
    const file = fileOfEntry(root, candidate.id);
    // oxlint-disable-next-line no-await-in-loop -- one file at a time keeps the disk calm
    if (await holdsSameBytes({ db, file, path: candidate.id, upload, uploadEnds })) {
      return candidate;
    }
  }
  return null;
}

/** The cached or freshly read content hash of `file` at library path `path`, or `null` if changed. */
async function contentHashOfLibraryFile(
  db: HostDatabase,
  path: string,
  file: string,
): Promise<string | null> {
  const stats = await stat(file);
  const kept = findFileContents(db, path);
  if (kept?.sizeBytes === stats.size && kept.modifiedMs === stats.mtimeMs) {
    return kept.contentHash;
  }
  const contents = await readFileContents({
    expected: { modifiedTimeMs: stats.mtimeMs, sizeBytes: stats.size },
    file,
    signal: new AbortController().signal,
  });
  if (!contents) {
    return null;
  }
  saveFileContents(db, path, contents);
  return contents.contentHash;
}

/** Whether `file` has the upload's ends and then its hash; `false` if it has gone since. */
async function holdsSameBytes(options: {
  db: HostDatabase;
  file: string;
  path: string;
  upload: UploadName;
  uploadEnds: FileEnds;
}): Promise<boolean> {
  const { db, file, path, upload, uploadEnds } = options;
  try {
    const ends = await readFileEnds(file, upload.sizeBytes);
    if (!haveSameEnds(uploadEnds, ends)) {
      return false;
    }
    return (await contentHashOfLibraryFile(db, path, file)) === upload.contentHash;
  } catch (error) {
    // The catalog can be a moment behind the disk: a file it lists may have just been removed.
    if (isNotFoundOrNotAFolder(error)) {
      return false;
    }
    throw error;
  }
}
