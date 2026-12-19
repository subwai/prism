import { OneAfterAnother } from '@prism/shared';
import { app } from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** How many folders a per-folder file keeps, the most recently used; older ones open as new. */
const MAX_ROOTS = 32;

/**
 * The writes of every remembered file, one at a time: a later one is never overwritten by one
 * that started before it, and quitting can wait for them all (see `rememberedFilesWritten`).
 */
const writes = new OneAfterAnother();

/** Settles once every remembered file written so far is on disk, or failed to be. */
export function rememberedFilesWritten(): Promise<unknown> {
  return writes.done();
}

/** The file `name` in the user data folder. */
function userDataFile(name: string) {
  return path.join(app.getPath('userData'), name);
}

/** What `file` holds, or `undefined` if it is missing or not JSON. */
async function readJSON(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * One value the app remembers, in `name` in the user data folder. What it read goes through
 * `parse`, which returns it as this version keeps it, or nothing, as the file may hold anything;
 * losing it only starts over from the defaults.
 */
export function rememberedFile<Value>(name: string, parse: (value: unknown) => Value | undefined) {
  const file = () => userDataFile(name);
  return {
    /** What was remembered, if anything. */
    async read(): Promise<Value | undefined> {
      await writes.done();
      return parse(await readJSON(file()));
    },
    /** Remembers `value` for the next launch. */
    write(value: Value): Promise<void> {
      return writes.run(async () => {
        await writeFile(file(), JSON.stringify(value)).catch(() => null);
      });
    },
  };
}

/**
 * Something remembered for each folder opened, by the folder's path, in `name` in the user data
 * folder. What it read is checked with `check`, as the file may hold anything; losing it only
 * opens the folder as new.
 */
export function perFolderFile<Value>(name: string, check: (value: unknown) => value is Value) {
  const file = () => userDataFile(name);

  /** Each folder's value, by the folder's path, the most recently remembered last. */
  async function readAll(): Promise<Record<string, unknown>> {
    const saved = await readJSON(file());
    return saved && typeof saved === 'object' && !Array.isArray(saved)
      ? (saved as Record<string, unknown>)
      : {};
  }

  return {
    /** What was remembered when `root` was last open, if anything. */
    async read(root: string): Promise<Value | undefined> {
      await writes.done();
      const value = (await readAll())[root];
      return check(value) ? value : undefined;
    },
    /** Remembers `value` for the next time `root` opens. */
    write(root: string, value: Value): Promise<void> {
      return writes.run(async () => {
        const { [root]: _previous, ...others } = await readAll();
        const kept = Object.entries(others).slice(1 - MAX_ROOTS);
        const all = Object.fromEntries([...kept, [root, value]]);
        await writeFile(file(), JSON.stringify(all)).catch(() => null);
      });
    },
  };
}
