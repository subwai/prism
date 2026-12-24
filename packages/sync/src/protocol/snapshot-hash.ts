import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

/**
 * The SHA-256 of a catalog snapshot's file, as `SnapshotMetadata.sha256` gives it: the host names
 * its snapshot by it, and a client checks its download with it. The file is read a piece at a time,
 * never whole.
 */
export async function hashSnapshotFile(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(filePath), hash);
  return hash.digest('hex');
}
