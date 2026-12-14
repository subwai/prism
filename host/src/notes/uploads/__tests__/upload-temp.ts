import { contentHashOf, createContentHasher } from '#notes/uploads/content-hash';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { onTestFinished } from 'vitest';

/** A temp folder removed when the test finishes. */
export async function makeTempFolder(prefix = 'prism-uploads-'): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), prefix));
  onTestFinished(() => rm(folder, { force: true, recursive: true }));
  return folder;
}

/** `sizeBytes` bytes that differ from one `seed` to another. */
export function makeBytes(sizeBytes: number, seed = 1): Buffer {
  const bytes = Buffer.alloc(sizeBytes);
  for (let index = 0; index < sizeBytes; index += 1) {
    bytes[index] = (index * 31 + seed * 17) % 251;
  }
  return bytes;
}

/** The content hash of `bytes`, as a device would send it. */
export function hashOfBytes(bytes: Buffer): string {
  return contentHashOf(createContentHasher().update(bytes));
}

/** A stream of `bytes` in chunks of `chunkSize`, failing after `failAfterChunks` if given. */
export function streamOf(
  bytes: Buffer,
  options: { chunkSize?: number; failAfterChunks?: number } = {},
): Readable {
  const { chunkSize = 16 * 1024, failAfterChunks } = options;
  const chunks: Buffer[] = [];
  for (let start = 0; start < bytes.byteLength; start += chunkSize) {
    chunks.push(bytes.subarray(start, start + chunkSize));
  }
  return Readable.from(
    (function* sendChunks() {
      for (const [index, chunk] of chunks.entries()) {
        if (index === failAfterChunks) {
          throw new Error('The connection dropped.');
        }
        yield chunk;
      }
    })(),
  );
}
