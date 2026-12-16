import { debug, errorMessage } from '@prism/shared';
import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const log = debug('host-worker:pinned');

/**
 * Where the folders pinned in a host library are remembered on this Mac: a small JSON file beside
 * the library's catalog, as its outbox is, so a snapshot swap of the catalog leaves it alone.
 */
export function pinListFileBeside(catalogFile: string): string {
  const { dir, name } = path.parse(catalogFile);
  return path.join(dir, `${name}.pinned.json`);
}

function isFolderList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((folder) => typeof folder === 'string');
}

/** The pinned folders saved in `file`; none if it is missing or can't be read. */
export async function readPinList(file: string): Promise<string[]> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (isFolderList(parsed)) {
      return parsed;
    }
  } catch (error) {
    log('pinned folders unreadable: %s', errorMessage(error));
  }
  return [];
}

/** Saves the pinned folders to `file`, whole: written beside it and then renamed over it. */
export async function writePinList(file: string, folders: readonly string[]): Promise<void> {
  const written = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(written, JSON.stringify(folders), 'utf8');
    await rename(written, file);
  } finally {
    await rm(written, { force: true });
  }
}
