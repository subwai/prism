import { open } from 'node:fs/promises';

/** What `readFirstBytes` read of a file. */
export interface FirstBytes {
  /** The bytes from the start of the file. */
  bytes: Buffer;
  /** Whether they are the whole file, because it ended before the count asked for. */
  isWholeFile: boolean;
}

/**
 * Reads up to `count` bytes from the start of `file` with as few calls to the disk as there can
 * be: an open and one read. On a network share each call is a trip across the network, and the
 * share's slowness, not the CPU, limits how fast photos are read.
 *
 * The file is closed without waiting, so the caller moves on as the close runs. A close that
 * fails only leaves a warning: the bytes were read, and the system closes the file anyway once
 * the process ends.
 */
export async function readFirstBytes(file: string, count: number): Promise<FirstBytes> {
  const handle = await open(file, 'r');
  try {
    const bytes = Buffer.alloc(count);
    const { bytesRead } = await handle.read(bytes, 0, count, 0);
    return { bytes: bytes.subarray(0, bytesRead), isWholeFile: bytesRead < count };
  } finally {
    handle.close().catch((error: unknown) => {
      process.emitWarning(`Closing ${file} failed: ${String(error)}`);
    });
  }
}
