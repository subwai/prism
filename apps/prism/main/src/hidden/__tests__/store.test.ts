import { createHiddenStore } from '#hidden/store';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';

const onWindows = process.platform === 'win32';
const CONFIG_FILE = 'hidden-lock-config.json';
const FOLDERS_FILE = 'hidden-folders.json';

function createStore() {
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-hidden-store-'));
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
  return { dir, store: createHiddenStore(() => dir) };
}

describe('HiddenStore', () => {
  test('returns null config and empty folders when files do not exist yet', async () => {
    const { store } = createStore();
    expect(await store.readConfig()).toBeNull();
    expect(await store.readFolders()).toEqual({});
  });

  test('persists config and folders atomically with private permissions', async () => {
    const { dir, store } = createStore();
    await store.writeConfig({ method: 'system' });
    await store.writeFolders({ '/lib': ['Private', '2024/Secret'] });

    expect(await store.readConfig()).toEqual({ method: 'system' });
    expect(await store.readFolders()).toEqual({ '/lib': ['2024/Secret', 'Private'] });
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);

    if (!onWindows) {
      for (const file of [CONFIG_FILE, FOLDERS_FILE]) {
        // oxlint-disable-next-line no-bitwise -- POSIX mode bits mask permission flags.
        expect(statSync(path.join(dir, file)).mode & 0o777).toBe(0o600);
      }
    }
  });

  test.each([
    [
      'JSON parse errors',
      (file: string) => writeFileSync(file, '{broken', 'utf8'),
      SyntaxError,
      SyntaxError,
    ],
    ['non-ENOENT file system errors', (file: string) => mkdirSync(file), /EISDIR/u, /EISDIR/u],
    [
      'invalid schemas',
      (file: string) =>
        writeFileSync(
          file,
          JSON.stringify(
            file.endsWith(CONFIG_FILE) ? { version: 99 } : { libraries: 'bad', version: 1 },
          ),
          'utf8',
        ),
      /hidden-lock-config\.json/u,
      /hidden-folders\.json/u,
    ],
  ])('propagates %s instead of failing open', async (_label, corrupt, configErr, foldersErr) => {
    const { dir, store } = createStore();
    corrupt(path.join(dir, CONFIG_FILE));
    corrupt(path.join(dir, FOLDERS_FILE));
    await expect(store.readConfig()).rejects.toThrow(configErr);
    await expect(store.readFolders()).rejects.toThrow(foldersErr);
  });
});
