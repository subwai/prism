import type { StoredCodeHash } from '#hidden/code-hash';
import {
  type HiddenUnlockMethod,
  isInsideLibrary,
  LIBRARY_FOLDER_ID,
  OneAfterAnother,
} from '@prism/shared';
import { isNotFound } from '@prism/shared/fs-errors';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  array,
  literal,
  number,
  object,
  optional,
  picklist,
  pipe,
  record,
  safeInteger,
  safeParse,
  string,
} from 'valibot';

const HIDDEN_CONFIG_FILE = 'hidden-lock-config.json';
const HIDDEN_FOLDERS_FILE = 'hidden-folders.json';
const STORE_VERSION = 1;
const PRIVATE_FILE_MODE = 0o600;

/** Persisted unlock configuration: chosen active method and optional salted scrypt code hash. */
export interface StoredHiddenConfig {
  method: HiddenUnlockMethod;
  codeHash?: StoredCodeHash;
}

const PositiveInt = pipe(number(), safeInteger());

const CodeHashSchema = object({
  blockSize: PositiveInt,
  cost: PositiveInt,
  hash: string(),
  parallelization: PositiveInt,
  salt: string(),
});

const HiddenConfigFileSchema = object({
  codeHash: optional(CodeHashSchema),
  method: picklist(['code', 'system']),
  version: literal(STORE_VERSION),
});

const FolderListSchema = array(string());

const HiddenFoldersFileSchema = object({
  libraries: record(string(), FolderListSchema),
  version: literal(STORE_VERSION),
});

async function atomicWritePrivateJson(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: 'utf8',
      mode: PRIVATE_FILE_MODE,
    });
    await rename(tempPath, filePath);
  } catch (error) {
    await unlink(tempPath).catch(() => null);
    throw error;
  }
}

async function readJsonOrUndefined(filePath: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(filePath, 'utf8')) as unknown;
  } catch (error) {
    if (isNotFound(error)) {
      return undefined;
    }
    return undefined;
  }
}

/** Durable, never-evicting storage for hidden folders and unlock config in `userData`. */
export interface HiddenStore {
  readConfig: () => Promise<StoredHiddenConfig | null>;
  writeConfig: (config: StoredHiddenConfig) => Promise<void>;
  readFolders: () => Promise<Record<string, string[]>>;
  writeFolders: (libraries: Record<string, string[]>) => Promise<void>;
  written: () => Promise<unknown>;
}

/** Creates a `HiddenStore` backed by JSON files inside `dataDir()`. */
export function createHiddenStore(dataDir: () => string): HiddenStore {
  const writes = new OneAfterAnother();

  return {
    async readConfig(): Promise<StoredHiddenConfig | null> {
      await writes.done();
      const raw = await readJsonOrUndefined(path.join(dataDir(), HIDDEN_CONFIG_FILE));
      const parsed = safeParse(HiddenConfigFileSchema, raw);
      if (!parsed.success) {
        return null;
      }
      return parsed.output.codeHash
        ? { codeHash: parsed.output.codeHash, method: parsed.output.method }
        : { method: parsed.output.method };
    },

    async readFolders(): Promise<Record<string, string[]>> {
      await writes.done();
      const raw = await readJsonOrUndefined(path.join(dataDir(), HIDDEN_FOLDERS_FILE));
      const parsed = safeParse(HiddenFoldersFileSchema, raw);
      if (!parsed.success) {
        return {};
      }
      const cleaned: Record<string, string[]> = {};
      for (const [key, list] of Object.entries(parsed.output.libraries)) {
        const valid = [
          ...new Set(list.filter((id) => id !== LIBRARY_FOLDER_ID && isInsideLibrary(id))),
        ].toSorted();
        if (valid.length > 0) {
          cleaned[key] = valid;
        }
      }
      return cleaned;
    },

    writeConfig(config: StoredHiddenConfig): Promise<void> {
      return writes.run(() =>
        atomicWritePrivateJson(path.join(dataDir(), HIDDEN_CONFIG_FILE), {
          ...(config.codeHash ? { codeHash: config.codeHash } : {}),
          method: config.method,
          version: STORE_VERSION,
        }),
      );
    },

    writeFolders(libraries: Record<string, string[]>): Promise<void> {
      return writes.run(() =>
        atomicWritePrivateJson(path.join(dataDir(), HIDDEN_FOLDERS_FILE), {
          libraries,
          version: STORE_VERSION,
        }),
      );
    },

    written(): Promise<unknown> {
      return writes.done();
    },
  };
}
