import {
  BLOCK_HASH_LENGTH_BYTES,
  type BlockHashTable,
  countBlocks,
} from '#blocks/block-hash-table';

/**
 * Returns the indexes of the blocks of `after` whose bytes differ from `before`: blocks whose
 * hash changed, and blocks past the old end of the file. A file that only got shorter has no
 * changed blocks; its new size says where it ends.
 */
export function findChangedBlocks(options: {
  after: BlockHashTable;
  before: BlockHashTable;
}): number[] {
  const { after, before } = options;
  const blocksBefore = countBlocks(before.fileSizeBytes);
  const changedBlocks: number[] = [];
  for (let index = 0; index < countBlocks(after.fileSizeBytes); index += 1) {
    if (index >= blocksBefore || !isSameBlockHash({ after, before, index })) {
      changedBlocks.push(index);
    }
  }
  return changedBlocks;
}

function isSameBlockHash(options: {
  after: BlockHashTable;
  before: BlockHashTable;
  index: number;
}): boolean {
  const start = options.index * BLOCK_HASH_LENGTH_BYTES;
  const end = start + BLOCK_HASH_LENGTH_BYTES;
  return Buffer.from(options.before.blockHashes.subarray(start, end)).equals(
    options.after.blockHashes.subarray(start, end),
  );
}
