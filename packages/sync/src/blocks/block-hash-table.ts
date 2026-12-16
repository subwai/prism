// The block-hash table of one file: the SHA-256 of each 4 MiB piece ("block") of it, in order.
// A host keeps a table for each file over 16 MiB, so when part of a large video changes it can
// tell which blocks differ and send only those to mirrors, and so a mirror can check a patched
// file by hashing only the blocks it wrote.
//
// Tables are kept in a compact binary form, since a library of 18 TiB has about 3.8 million
// blocks: as JSON with hex hashes a table would take more than twice the space. This module is
// the only one that reads or writes that form.

import { createHash } from 'node:crypto';

/** The size of one block: every block but a file's last is exactly this long. */
export const BLOCK_SIZE_BYTES = 4 * 1024 * 1024;

/**
 * Files larger than this keep a block-hash table, and a change made to them outside Prism is
 * sent to mirrors as the changed blocks. A file of up to four blocks is sent whole: the saving
 * would be small, and photos (2.2 MB on average) then need no table at all.
 */
export const BLOCK_TABLE_MIN_FILE_SIZE_BYTES = 16 * 1024 * 1024;

/** The length of one block's SHA-256. */
export const BLOCK_HASH_LENGTH_BYTES = 32;

/**
 * The name of the content-hash algorithm built on block hashes: the SHA-256 of all of a file's
 * block hashes, one after the other. The block size is part of the name, so a build that ever
 * cuts blocks differently names its hashes differently and never misreads these.
 */
export const BLOCK_CONTENT_HASH_ALGORITHM = 'sha256-4mib-blocks';

/** The binary form's version. A reader refuses any other. */
export const BLOCK_TABLE_FORMAT_VERSION = 1;

/** The first four bytes of every table, so a table is never mistaken for other bytes. */
const MAGIC = Buffer.from('PRBT', 'ascii');
/** Magic (4 bytes), version (2 bytes), file size (8 bytes). */
const HEADER_LENGTH_BYTES = 14;

/** A file's block hashes. */
export interface BlockHashTable {
  /** Each block's SHA-256 in file order, 32 bytes each, with no gaps. */
  blockHashes: Uint8Array;
  /** The file's length, which sets how many blocks it has. */
  fileSizeBytes: number;
}

/** How many blocks a file of this size has. An empty file has none. */
export function countBlocks(fileSizeBytes: number): number {
  return Math.ceil(fileSizeBytes / BLOCK_SIZE_BYTES);
}

/** Whether a file of this size keeps a block-hash table. */
export function hasBlockHashTable(fileSizeBytes: number): boolean {
  return fileSizeBytes > BLOCK_TABLE_MIN_FILE_SIZE_BYTES;
}

/** The SHA-256 of block `index`, a view into the table. */
export function blockHashAt(table: BlockHashTable, index: number): Uint8Array {
  const start = index * BLOCK_HASH_LENGTH_BYTES;
  return table.blockHashes.subarray(start, start + BLOCK_HASH_LENGTH_BYTES);
}

/**
 * Returns the file's content hash, `sha256-4mib-blocks:<hex>`: the SHA-256 of its block hashes.
 * It names the file's whole content, like a plain SHA-256 would, but after a few blocks change
 * it can be worked out again from the table without reading the rest of the file.
 */
export function contentHashOfTable(table: BlockHashTable): string {
  const digest = createHash('sha256').update(table.blockHashes).digest('hex');
  return `${BLOCK_CONTENT_HASH_ALGORITHM}:${digest}`;
}

/** Writes a table in its binary form. Throws if the table doesn't fit its file size. */
export function encodeBlockHashTable(table: BlockHashTable): Uint8Array {
  if (!hasRightHashCount(table)) {
    throw new Error('A block-hash table must hold one hash per block of its file.');
  }
  const bytes = Buffer.alloc(HEADER_LENGTH_BYTES + table.blockHashes.length);
  MAGIC.copy(bytes, 0);
  bytes.writeUInt16BE(BLOCK_TABLE_FORMAT_VERSION, 4);
  bytes.writeBigUInt64BE(BigInt(table.fileSizeBytes), 6);
  bytes.set(table.blockHashes, HEADER_LENGTH_BYTES);
  return bytes;
}

export type DecodeBlockHashTableResult =
  | { kind: 'valid'; table: BlockHashTable }
  /** Written by a build with a newer form. Rebuild the table rather than guess. */
  | { formatVersion: number; kind: 'unknown-version' }
  | { kind: 'malformed'; reason: string };

/** Reads a table's binary form, refusing anything it doesn't fully understand. */
export function decodeBlockHashTable(bytes: Uint8Array): DecodeBlockHashTableResult {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buffer.length < HEADER_LENGTH_BYTES || !buffer.subarray(0, 4).equals(MAGIC)) {
    return { kind: 'malformed', reason: 'Not a block-hash table.' };
  }
  const formatVersion = buffer.readUInt16BE(4);
  if (formatVersion !== BLOCK_TABLE_FORMAT_VERSION) {
    return { formatVersion, kind: 'unknown-version' };
  }
  const fileSize = buffer.readBigUInt64BE(6);
  if (fileSize > BigInt(Number.MAX_SAFE_INTEGER)) {
    return { kind: 'malformed', reason: 'File size is too large.' };
  }
  const table = {
    blockHashes: buffer.subarray(HEADER_LENGTH_BYTES),
    fileSizeBytes: Number(fileSize),
  };
  if (!hasRightHashCount(table)) {
    return { kind: 'malformed', reason: 'Hash count does not match the file size.' };
  }
  return { kind: 'valid', table };
}

function hasRightHashCount(table: BlockHashTable): boolean {
  return (
    Number.isSafeInteger(table.fileSizeBytes) &&
    table.fileSizeBytes >= 0 &&
    table.blockHashes.length === countBlocks(table.fileSizeBytes) * BLOCK_HASH_LENGTH_BYTES
  );
}
