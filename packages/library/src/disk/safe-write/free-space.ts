import { statfs } from 'node:fs/promises';

/** How many bytes the disk holding `folder` has free for this user, as the system reports it. */
export async function readFreeBytes(folder: string): Promise<number> {
  const { bavail, bsize } = await statfs(folder);
  return bavail * bsize;
}
