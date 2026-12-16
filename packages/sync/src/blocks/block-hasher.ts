import {
  BLOCK_SIZE_BYTES,
  type BlockHashTable,
  contentHashOfTable,
} from '#blocks/block-hash-table';
import { createHash, type Hash } from 'node:crypto';

/**
 * Hashes a file's 4 MiB blocks while its bytes stream past, in chunks of any size, so a host can
 * build a file's block-hash table and content hash while it reads, copies or receives the file,
 * without reading it a second time.
 *
 * It keeps no file bytes: only the hash of the block in progress and 32 bytes per finished block
 * (about 32 KB for a 4 GB video). It is a class because the block in progress, the bytes counted
 * into it and the finished hashes must change together as chunks arrive.
 */
export class BlockHasher {
  readonly #finishedHashes: Buffer[] = [];
  #currentBlock: Hash = createHash('sha256');
  #bytesInCurrentBlock = 0;
  #totalBytes = 0;
  #isFinished = false;

  /** Adds the file's next bytes. */
  update(chunk: Uint8Array): void {
    if (this.#isFinished) {
      throw new Error('This block hasher has already finished.');
    }
    let offset = 0;
    while (offset < chunk.length) {
      const room = BLOCK_SIZE_BYTES - this.#bytesInCurrentBlock;
      const piece = chunk.subarray(offset, offset + room);
      this.#currentBlock.update(piece);
      this.#bytesInCurrentBlock += piece.length;
      offset += piece.length;
      if (this.#bytesInCurrentBlock === BLOCK_SIZE_BYTES) {
        this.#finishCurrentBlock();
      }
    }
    this.#totalBytes += chunk.length;
  }

  /** Returns the file's table and content hash, once every byte has been added. */
  finish(): { contentHash: string; table: BlockHashTable } {
    if (this.#isFinished) {
      throw new Error('This block hasher has already finished.');
    }
    if (this.#bytesInCurrentBlock > 0) {
      this.#finishCurrentBlock();
    }
    this.#isFinished = true;
    const table = {
      blockHashes: Buffer.concat(this.#finishedHashes),
      fileSizeBytes: this.#totalBytes,
    };
    return { contentHash: contentHashOfTable(table), table };
  }

  #finishCurrentBlock(): void {
    this.#finishedHashes.push(this.#currentBlock.digest());
    this.#currentBlock = createHash('sha256');
    this.#bytesInCurrentBlock = 0;
  }
}
