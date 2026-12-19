import { open } from 'node:fs/promises';

// Two files of one size are nearly always different files, and the difference nearly always
// shows in their first or last bytes: a photo's header holds its own time and camera details,
// and its end the last of its pixels. Comparing 64 KB at each end costs two short reads, where a
// full hash reads the whole file, so only files whose ends match are hashed.

/** How much of each end of a file is compared. */
const END_SIZE = 64 * 1024;

/** The first and last 64 KB of a file, or all of it if it is smaller than both together. */
export interface FileEnds {
  first: Buffer;
  last: Buffer;
}

/** Reads the ends of `file`, which is `sizeBytes` long. */
export async function readFileEnds(file: string, sizeBytes: number): Promise<FileEnds> {
  const handle = await open(file, 'r');
  try {
    const firstSize = Math.min(END_SIZE, sizeBytes);
    const lastSize = Math.min(END_SIZE, sizeBytes - firstSize);
    const first = Buffer.alloc(firstSize);
    const last = Buffer.alloc(lastSize);
    await handle.read(first, 0, firstSize, 0);
    await handle.read(last, 0, lastSize, sizeBytes - lastSize);
    return { first, last };
  } finally {
    await handle.close();
  }
}

/** Whether two files' ends hold the same bytes. */
export function haveSameEnds(left: FileEnds, right: FileEnds): boolean {
  return left.first.equals(right.first) && left.last.equals(right.last);
}
