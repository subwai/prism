import { isInState, setModifiedTime } from '#mirror/files/file-state';
import { keepReplacedBytes, type ReplacedBytes } from '#mirror/files/kept-files';
import { requestFileBytes } from '#mirror/files/request-file-bytes';
import type { Mirror } from '#mirror/mirror';
import { fileOfEntry } from '@prism/shared/entry-files';
import type { ByteSlice, OperationChange, SyncTransportClient } from '@prism/sync';
import { type FileHandle, open } from 'node:fs/promises';

/**
 * The most bytes a change may write or replace to be made in place, since both are held in
 * memory. Prism's own edits, such as a rating, are a few KB; anything larger is copied whole.
 */
const MAX_BYTES_IN_PLACE = 16 * 1024 * 1024;

type FileChange = Extract<OperationChange, { kind: 'change-file' }>;

/**
 * Changes only the bytes that differ in the mirror's copy of a file, so rating a 4 GB video
 * doesn't copy it all again. Returns whether it did: if not, the copy needs the whole file.
 *
 * If this is cut off part of the way, the copy has a new modified time and so matches neither
 * version, and the whole file is copied instead.
 */
export async function patchFile(
  mirror: Mirror,
  options: { change: FileChange; client: SyncTransportClient; signal: AbortSignal },
): Promise<boolean> {
  const { after, before, changedRanges, path } = options.change;
  if (!changedRanges) {
    return false;
  }
  const replacedRanges = findReplacedRanges(changedRanges, options.change);
  if (countBytes(changedRanges) + countBytes(replacedRanges) > MAX_BYTES_IN_PLACE) {
    return false;
  }
  const file = fileOfEntry(mirror.folder, path);
  if (!(await isInState(file, before))) {
    return false;
  }
  const newBytes = await fetchNewBytes({ ...options, changedRanges });
  if (!newBytes) {
    return false;
  }
  const handle = await open(file, 'r+');
  try {
    const replaced = await readRanges(handle, replacedRanges);
    await keepReplacedBytes(mirror, { libraryPath: path, replaced, sizeBytes: before.sizeBytes });
    for (const [index, { offset }] of changedRanges.entries()) {
      const bytes = newBytes[index] as Buffer;
      // oxlint-disable-next-line no-await-in-loop -- in file order, which a disk writes fastest
      await handle.write(bytes, 0, bytes.length, offset);
    }
    await handle.truncate(after.sizeBytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await setModifiedTime(file, after.modifiedTimeMs);
  return true;
}

/** The bytes a change replaces: those under its ranges, and those past the new end. */
function findReplacedRanges(
  changedRanges: readonly ByteSlice[],
  { after, before }: FileChange,
): ByteSlice[] {
  const cutOff = { length: before.sizeBytes - after.sizeBytes, offset: after.sizeBytes };
  return [...changedRanges, cutOff]
    .map(({ length, offset }) => ({ length: Math.min(length, before.sizeBytes - offset), offset }))
    .filter(({ length }) => length > 0);
}

function countBytes(ranges: readonly ByteSlice[]): number {
  return ranges.reduce((total, { length }) => total + length, 0);
}

async function readRanges(
  handle: FileHandle,
  ranges: readonly ByteSlice[],
): Promise<ReplacedBytes[]> {
  const read: ReplacedBytes[] = [];
  for (const { length, offset } of ranges) {
    const bytes = Buffer.alloc(length);
    // oxlint-disable-next-line no-await-in-loop -- in file order, which a disk reads fastest
    await handle.read(bytes, 0, length, offset);
    read.push({ bytes, offset });
  }
  return read;
}

/** Each range's new bytes, or `null` if the primary no longer has the file as the change left it. */
async function fetchNewBytes(options: {
  change: FileChange;
  changedRanges: readonly ByteSlice[];
  client: SyncTransportClient;
  signal: AbortSignal;
}): Promise<Buffer[] | null> {
  const { change, changedRanges, client, signal } = options;
  if (changedRanges.length === 0) {
    return [];
  }
  const answer = await requestFileBytes({
    client,
    path: change.path,
    ranges: [...changedRanges],
    signal,
    state: change.after,
  });
  if (answer.kind !== 'bytes') {
    return null;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of answer.chunks) {
    chunks.push(chunk);
  }
  const all = Buffer.concat(chunks);
  if (all.length !== countBytes(changedRanges)) {
    return null;
  }
  let position = 0;
  return changedRanges.map(({ length }) => {
    const bytes = all.subarray(position, position + length);
    position += length;
    return bytes;
  });
}
