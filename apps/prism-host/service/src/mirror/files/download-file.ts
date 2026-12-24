import { isInState, setModifiedTime } from '#mirror/files/file-state';
import { removeFromLibrary } from '#mirror/files/kept-files';
import { moveEntry } from '#mirror/files/move-entry';
import { requestFileBytes } from '#mirror/files/request-file-bytes';
import type { Mirror } from '#mirror/mirror';
import { incomingFolder } from '#mirror/mirror-folder';
import type { MissingFile } from '#repositories/missing-files';
import { readFreeBytes } from '@prism/library';
import { fileOfEntry } from '@prism/shared/entry-files';
import { isBusy } from '@prism/shared/fs-errors';
import { BlockHasher, type SyncTransportClient } from '@prism/sync';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { type FileHandle, mkdir, open, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';

export type DownloadResult =
  /** The library holds the file. */
  | 'copied'
  /** The primary no longer has it like this; the log says what became of it. */
  | 'changed'
  /** The primary couldn't read it. */
  | 'unreadable'
  /** The bytes that came aren't the file the log names. */
  | 'damaged'
  /** Another app has the copy it replaces open. What arrived is kept for the next try. */
  | 'in-use'
  /** The disk has too little room for it. */
  | 'low-on-space';

interface DownloadOptions {
  client: SyncTransportClient;
  file: MissingFile;
  signal: AbortSignal;
}

/**
 * Copies one missing file from the primary into the library. It arrives in the mirror's own
 * folder and is moved into place once it is whole and checked, so the library never holds half a
 * file. A download that was cut off carries on from where it stopped.
 */
export async function downloadFile(
  mirror: Mirror,
  options: DownloadOptions,
): Promise<DownloadResult> {
  const { file } = options;
  const target = fileOfEntry(mirror.folder, file.path);
  if (await isInState(target, file)) {
    return 'copied';
  }
  const partial = await openPartialFile(mirror, file);
  let result: DownloadResult;
  try {
    const neededBytes = file.sizeBytes - partial.sizeBytes + mirror.minimumFreeBytes;
    if ((await readFreeBytes(mirror.folder)) < neededBytes) {
      return 'low-on-space';
    }
    result = await receiveRest(partial, options);
  } finally {
    await partial.handle.close();
  }
  if (result !== 'copied') {
    await rm(partial.path, { force: true });
    return result;
  }
  await setModifiedTime(partial.path, file.modifiedTimeMs);
  try {
    await removeFromLibrary(mirror, file.path);
    await moveEntry(partial.path, target);
  } catch (error) {
    if (isBusy(error)) {
      return 'in-use';
    }
    throw error;
  }
  return 'copied';
}

/** A file part of the way through its download. */
interface PartialFile {
  handle: FileHandle;
  path: string;
  /** How much of the file it holds. */
  sizeBytes: number;
}

/**
 * Opens the partial file of `file`, and deletes any other: only one file downloads at a time, so
 * another is left from a file that has since changed. It is named for the file's exact version,
 * so what an earlier try received is only ever added to with more of the same.
 */
async function openPartialFile(mirror: Mirror, file: MissingFile): Promise<PartialFile> {
  const folder = incomingFolder(mirror.folder);
  await mkdir(folder, { recursive: true });
  const { contentHash, modifiedTimeMs, sizeBytes } = file;
  const version = JSON.stringify([file.path, sizeBytes, modifiedTimeMs, contentHash]);
  const name = createHash('sha256').update(version).digest('hex');
  for (const other of await readdir(folder)) {
    if (other !== name) {
      // oxlint-disable-next-line no-await-in-loop -- there is at most one
      await rm(path.join(folder, other), { force: true });
    }
  }
  const partial = path.join(folder, name);
  const handle = await open(partial, 'a');
  return { handle, path: partial, sizeBytes: (await stat(partial)).size };
}

/**
 * Deletes what a run of Prism Host before this one had received: a power cut can leave a file
 * with its length but not its bytes, and not every file has a hash to catch that with.
 */
export async function clearIncomingFiles(mirror: Mirror): Promise<void> {
  await rm(incomingFolder(mirror.folder), { force: true, recursive: true });
}

/** Receives what `partial` still lacks, and checks the whole file against its hash. */
async function receiveRest(
  partial: PartialFile,
  { client, file, signal }: DownloadOptions,
): Promise<DownloadResult> {
  const hasher = new BlockHasher();
  for await (const chunk of createReadStream(partial.path)) {
    hasher.update(chunk as Buffer);
  }
  let { sizeBytes } = partial;
  if (sizeBytes < file.sizeBytes) {
    const answer = await requestFileBytes({
      client,
      path: file.path,
      ranges: [{ length: file.sizeBytes - sizeBytes, offset: sizeBytes }],
      signal,
      state: file,
    });
    if (answer.kind !== 'bytes') {
      return answer.kind;
    }
    try {
      for await (const chunk of answer.chunks) {
        hasher.update(chunk);
        await partial.handle.appendFile(chunk);
        sizeBytes += chunk.length;
      }
    } catch (error) {
      // Cut off. With some of it here, the next try carries on; with none, it is the file that
      // the primary can't read, and trying it again now would hold up the others.
      if (signal.aborted || sizeBytes > partial.sizeBytes) {
        throw error;
      }
      return 'unreadable';
    }
    if (sizeBytes < file.sizeBytes) {
      throw new Error(`The primary stopped sending “${file.path}” before its end.`);
    }
  }
  await partial.handle.sync();
  const isWhole =
    sizeBytes === file.sizeBytes &&
    (file.contentHash === null || hasher.finish().contentHash === file.contentHash);
  return isWhole ? 'copied' : 'damaged';
}
