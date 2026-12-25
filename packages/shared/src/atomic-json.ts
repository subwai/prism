// Writes a JSON file whole through a temporary file beside it and renames it into place, so a
// crash or concurrent reader never sees a half-written file.

import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const PRIVATE_FILE_MODE = 0o600;

/** Options for writing a JSON file atomically. */
export interface WriteJsonAtomicOptions {
  /** Formats with 2-space indentation and a trailing newline. Defaults to `true`. */
  pretty?: boolean;
  /** Restricts the written file to the current user (`0o600`) when true. */
  private?: boolean;
}

function serializeJson(value: unknown, pretty: boolean): string {
  const text = pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value);
  if (text === undefined) {
    throw new TypeError('Value cannot be serialized to JSON.');
  }
  return pretty ? `${text}\n` : text;
}

function tempPathFor(filePath: string): string {
  return `${filePath}.${process.pid}.${randomUUID()}.tmp`;
}

function writeOptionsFor(isPrivate: boolean): { encoding: 'utf8'; mode?: number } {
  return isPrivate ? { encoding: 'utf8', mode: PRIVATE_FILE_MODE } : { encoding: 'utf8' };
}

/**
 * Writes `value` as JSON to `filePath` by writing a unique temporary file beside it and renaming
 * it into place. Creates parent folders if needed and removes the temporary file if the write or
 * rename fails.
 */
export async function writeJsonAtomic(
  filePath: string,
  value: unknown,
  options: WriteJsonAtomicOptions = {},
): Promise<void> {
  const { pretty = true, private: isPrivate = false } = options;
  const payload = serializeJson(value, pretty);
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = tempPathFor(filePath);
  try {
    await writeFile(tempPath, payload, writeOptionsFor(isPrivate));
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => null);
    throw error;
  }
}

/**
 * Synchronous version of `writeJsonAtomic`: writes `value` as JSON through a unique temporary
 * file beside `filePath` and renames it into place, creating parent folders if needed and
 * removing the temporary file on error.
 */
export function writeJsonAtomicSync(
  filePath: string,
  value: unknown,
  options: WriteJsonAtomicOptions = {},
): void {
  const { pretty = true, private: isPrivate = false } = options;
  const payload = serializeJson(value, pretty);
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = tempPathFor(filePath);
  try {
    writeFileSync(tempPath, payload, writeOptionsFor(isPrivate));
    renameSync(tempPath, filePath);
  } catch (error) {
    try {
      rmSync(tempPath, { force: true });
    } catch {
      // Keep the original write or rename error.
    }
    throw error;
  }
}
