import { CONTENT_HASH_ALGORITHM } from '@prism/sync';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * Where the files added to a host library wait on this Mac until the primary host has filed them:
 * a folder beside the library's catalog, as its outbox is. Its name ends in `.added` and it holds
 * only copies Prism made, so the outbox sync deletes from it and nowhere else.
 */
export function addedFilesFolderBeside(catalogFile: string): string {
  const { dir, name } = path.parse(catalogFile);
  return path.join(dir, `${name}.added`);
}

/** Whether `file` is directly in the added-files folder `folder`, the only one Prism deletes from. */
export function isInAddedFilesFolder(folder: string, file: string): boolean {
  return path.dirname(path.resolve(file)) === path.resolve(folder);
}

/** A file copied into the added-files folder, with what its add note needs. */
export interface CopiedFile {
  localPath: string;
  /** A hash of the whole file, naming its algorithm, as `sha256:<hex>`. */
  contentHash: string;
  sizeBytes: number;
  modifiedMs: number;
}

/**
 * Copies `sourcePath` into `folder` under a name of its own, hashing it as the bytes go by, so the
 * file is read once. The copy is what uploads, so the source, such as a camera's card, can go
 * away at once. A copy cut short is deleted.
 */
export async function copyAddedFile(sourcePath: string, folder: string): Promise<CopiedFile> {
  await mkdir(folder, { recursive: true });
  const source = await stat(sourcePath);
  if (!source.isFile()) {
    throw new Error(`“${path.basename(sourcePath)}” isn’t a file.`);
  }
  const localPath = path.join(folder, `${randomUUID()}${path.extname(sourcePath).toLowerCase()}`);
  const hash = createHash(CONTENT_HASH_ALGORITHM);
  const hashing = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk);
      done(null, chunk);
    },
  });
  try {
    await pipeline(
      createReadStream(sourcePath),
      hashing,
      createWriteStream(localPath, { flags: 'wx' }),
    );
  } catch (error) {
    await rm(localPath, { force: true });
    throw error;
  }
  const copied = await stat(localPath);
  return {
    contentHash: `${CONTENT_HASH_ALGORITHM}:${hash.digest('hex')}`,
    localPath,
    modifiedMs: source.mtimeMs,
    sizeBytes: copied.size,
  };
}
