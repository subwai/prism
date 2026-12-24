import { isInState, setModifiedTime } from '#mirror/files/file-state';
import { keepReplacedBytes, type ReplacedBytes } from '#mirror/files/kept-files';
import { requestFileBytes } from '#mirror/files/request-file-bytes';
import type { Mirror } from '#mirror/mirror';
import { fileOfEntry } from '@prism/shared/entry-files';
import type { ByteSlice, FilePatch, OperationChange, SyncTransportClient } from '@prism/sync';
import { createHash } from 'node:crypto';
import { type FileHandle, open } from 'node:fs/promises';

/**
 * The most bytes a patch may write or replace to be applied in place, since both are held in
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
  const { after, before, patch, path } = options.change;
  if (!patch) {
    return false;
  }
  const replacedRanges = findReplacedRanges(patch);
  if (countBytes(patch.ranges) + countBytes(replacedRanges) > MAX_BYTES_IN_PLACE) {
    return false;
  }
  const file = fileOfEntry(mirror.folder, path);
  if (!(await isInState(file, before))) {
    return false;
  }
  const newBytes = await fetchNewBytes({ ...options, patch });
  if (!newBytes) {
    return false;
  }
  const handle = await open(file, 'r+');
  try {
    const replaced = await readRanges(handle, replacedRanges);
    await keepReplacedBytes(mirror, { libraryPath: path, replaced, sizeBytes: before.sizeBytes });
    for (const [index, { offset }] of patch.ranges.entries()) {
      const bytes = newBytes[index] as Buffer;
      // oxlint-disable-next-line no-await-in-loop -- in file order, which a disk writes fastest
      await handle.write(bytes, 0, bytes.length, offset);
    }
    await handle.truncate(patch.sizeAfterBytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await setModifiedTime(file, after.modifiedTimeMs);
  return true;
}

/** The bytes a patch replaces: those under its ranges, and those past the new end. */
function findReplacedRanges(patch: FilePatch): ByteSlice[] {
  const { ranges, sizeAfterBytes, sizeBeforeBytes } = patch;
  const cutOff = { length: sizeBeforeBytes - sizeAfterBytes, offset: sizeAfterBytes };
  return [...ranges, cutOff]
    .map(({ length, offset }) => ({ length: Math.min(length, sizeBeforeBytes - offset), offset }))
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

/** Each range's new bytes, or `null` if the primary no longer has them or they don't check out. */
async function fetchNewBytes(options: {
  change: FileChange;
  client: SyncTransportClient;
  patch: FilePatch;
  signal: AbortSignal;
}): Promise<Buffer[] | null> {
  const { change, client, patch, signal } = options;
  if (patch.ranges.length === 0) {
    return [];
  }
  const answer = await requestFileBytes({
    client,
    path: change.path,
    ranges: patch.ranges.map(({ length, offset }) => ({ length, offset })),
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
  let position = 0;
  const newBytes: Buffer[] = [];
  for (const { hash, length } of patch.ranges) {
    const bytes = all.subarray(position, position + length);
    if (`sha256:${createHash('sha256').update(bytes).digest('hex')}` !== hash) {
      return null;
    }
    newBytes.push(bytes);
    position += length;
  }
  return newBytes;
}
