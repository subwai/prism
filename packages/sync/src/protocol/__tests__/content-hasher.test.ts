import { ContentHasher } from '#protocol/content-hasher';
import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';

const PIECE_BYTES = 4 * 1024 * 1024;

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest();

function hashInChunks(file: Uint8Array, chunkBytes: number): string {
  const hasher = new ContentHasher();
  for (let offset = 0; offset < file.length; offset += chunkBytes) {
    hasher.update(file.subarray(offset, offset + chunkBytes));
  }
  return hasher.finish();
}

// Added files in a Mac's outbox are named by this hash, so it must never come out differently.
test('is the SHA-256 of the SHA-256s of the 4 MiB pieces, whatever size the chunks are', () => {
  const file = Buffer.alloc(PIECE_BYTES + 1234, 'a photo of a beach');
  const pieces = [file.subarray(0, PIECE_BYTES), file.subarray(PIECE_BYTES)];
  const expected = sha256(Buffer.concat(pieces.map((piece) => sha256(piece)))).toString('hex');
  for (const chunkBytes of [100_003, PIECE_BYTES, file.length]) {
    expect(hashInChunks(file, chunkBytes)).toBe(`sha256-4mib-blocks:${expected}`);
  }
});

test('gives an empty file the hash of no pieces', () => {
  const none = sha256(Buffer.alloc(0)).toString('hex');
  expect(new ContentHasher().finish()).toBe(`sha256-4mib-blocks:${none}`);
});
