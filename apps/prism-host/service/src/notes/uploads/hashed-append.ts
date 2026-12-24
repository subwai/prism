import type { ContentHasher } from '@prism/sync';
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import type { Readable } from 'node:stream';

// Appends a stream to a file while working out the file's hash, so that the hash and the file
// always cover the same bytes: each write is given to the hasher only once it is in the file, and
// a stream that fails midway leaves the file cut back to its last whole write. A file can then
// take more bytes later, from another stream, and its hash carries on from where it stopped.

/** How much of a partial upload one read takes when rebuilding a dropped hasher. */
const REHASH_READ_BYTES = 1024 * 1024;

/** A hasher that has been given exactly the first `byteCount` bytes of a file. */
export interface HashedLength {
  hasher: ContentHasher;
  byteCount: number;
}

/** Gives `hasher` the first `byteCount` bytes of `file`, read from the start in large reads. */
export async function hashFileStart(
  hasher: ContentHasher,
  file: string,
  byteCount: number,
): Promise<void> {
  if (byteCount === 0) {
    return;
  }
  const stream = createReadStream(file, { end: byteCount - 1, highWaterMark: REHASH_READ_BYTES });
  for await (const chunk of stream) {
    hasher.update(chunk as Buffer);
  }
}

/** How appending a stream ended; see each kind. */
export type AppendResult =
  | {
      /** The whole stream is in the file. */
      kind: 'appended';
    }
  | {
      /** The stream held more than `maxBytes` allowed; the file holds what came before. */
      kind: 'too-many-bytes';
    };

/**
 * Appends `body` to `file`, which `hashed` describes, and moves `hashed` on with each write. Stops
 * before the file would pass `maxBytes`. Throws what the stream or the disk threw, with the file
 * and `hashed` still matching.
 */
export async function appendHashed(options: {
  file: string;
  hashed: HashedLength;
  body: Readable;
  maxBytes: number;
}): Promise<AppendResult> {
  const { body, file, hashed, maxBytes } = options;
  const handle = await open(file, 'a');
  try {
    // Not destroyed on an early return, so the request it comes from can still be answered.
    for await (const chunk of body.iterator({ destroyOnReturn: false })) {
      const bytes = chunk as Buffer;
      if (hashed.byteCount + bytes.byteLength > maxBytes) {
        return { kind: 'too-many-bytes' };
      }
      // oxlint-disable-next-line no-await-in-loop -- writes go in order, each before its hash
      await handle.write(bytes);
      hashed.hasher.update(bytes);
      hashed.byteCount += bytes.byteLength;
    }
    return { kind: 'appended' };
  } catch (error) {
    // A write that failed midway may have left some of its bytes; the hasher has none of them.
    await handle.truncate(hashed.byteCount);
    throw error;
  } finally {
    await handle.close();
  }
}
