import { readFileId } from '@prism/fs-native';
import type { FileStats } from '@prism/media';
import { lstat, stat } from 'node:fs/promises';

// Node gives a file's inode, its number on its disk, as a JavaScript number, which holds only
// 53 bits exactly. Windows' NTFS counts how often a number was used again in its top 16 bits, so
// a busy disk, or a share on one, hands out larger ones, and Node rounds them to a neighbour's. A
// thumbnail or a renamed photo's details would then be looked up under a number that isn't the
// file's. Every look at a file whose inode is kept goes through here, and reads the exact number
// when Node's isn't. That is a second look for those files only, about 850 of 1.9 million in the
// library it was counted on.

/** `info` of the file at `file`, with its exact inode if Node's number for it is rounded. */
async function withExactInode(file: string, info: FileStats): Promise<FileStats> {
  if (!Number.isSafeInteger(info.ino)) {
    info.exactInode = await readFileId(file);
  }
  return info;
}

/** What the disk records of the file at `file`, as Node's `stat` gives it, with its exact inode. */
export async function statExactly(file: string): Promise<FileStats> {
  return withExactInode(file, await stat(file));
}

/** `statExactly`, but for a link the link itself, as Node's `lstat`. */
export async function lstatExactly(file: string): Promise<FileStats> {
  return withExactInode(file, await lstat(file));
}
