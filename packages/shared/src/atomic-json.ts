// Writes a JSON file whole through a temporary file beside it and renames it into place, so a
// crash or concurrent reader never sees a half-written file.

import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Options for writing a JSON file atomically. */
export interface WriteJsonAtomicOptions {
  /** Formats with 2-space indentation and a trailing newline. Defaults to `true`. */
  pretty?: boolean;
  /** Restricts the written file to the current user (`0o600`) when true. */
  private?: boolean;
}

function prepareWrite(filePath: string, value: unknown, options: WriteJsonAtomicOptions) {
  const { pretty = true, private: isPrivate = false } = options;
  const text = pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value);
  if (text === undefined) {
    throw new TypeError('Value cannot be serialized to JSON.');
  }
  return {
    payload: pretty ? `${text}\n` : text,
    tempPath: `${filePath}.${process.pid}.${randomUUID()}.tmp`,
    writeOptions: isPrivate
      ? ({ encoding: 'utf8', mode: 0o600 } as const)
      : ({ encoding: 'utf8' } as const),
  };
}

/** Writes `value` as JSON to `filePath` via a sibling temp file and rename. */
export async function writeJsonAtomic(
  filePath: string,
  value: unknown,
  options: WriteJsonAtomicOptions = {},
): Promise<void> {
  const { payload, tempPath, writeOptions } = prepareWrite(filePath, value, options);
  await mkdir(path.dirname(filePath), { recursive: true });
  try {
    await writeFile(tempPath, payload, writeOptions);
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => null);
    throw error;
  }
}

/** Synchronous counterpart of `writeJsonAtomic`. */
export function writeJsonAtomicSync(
  filePath: string,
  value: unknown,
  options: WriteJsonAtomicOptions = {},
): void {
  const { payload, tempPath, writeOptions } = prepareWrite(filePath, value, options);
  mkdirSync(path.dirname(filePath), { recursive: true });
  try {
    writeFileSync(tempPath, payload, writeOptions);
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
