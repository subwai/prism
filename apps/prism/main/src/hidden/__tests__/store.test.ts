import { createHiddenStore } from '#hidden/store';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';

const onWindows = process.platform === 'win32';

function createTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-hidden-store-'));
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

describe('HiddenStore', () => {
  test('returns null config and empty folders when files do not exist yet', async () => {
    const dir = createTempDir();
    const store = createHiddenStore(() => dir);

    expect(await store.readConfig()).toBeNull();
    expect(await store.readFolders()).toEqual({});
  });

  test('persists config and folders atomically with private permissions', async () => {
    const dir = createTempDir();
    const store = createHiddenStore(() => dir);

    await store.writeConfig({ method: 'system' });
    await store.writeFolders({ '/lib': ['Private', '2024/Secret'] });

    expect(await store.readConfig()).toEqual({ method: 'system' });
    expect(await store.readFolders()).toEqual({ '/lib': ['2024/Secret', 'Private'] });
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);

    if (!onWindows) {
      // oxlint-disable-next-line no-bitwise -- POSIX mode bits mask permission flags.
      expect(statSync(path.join(dir, 'hidden-lock-config.json')).mode & 0o777).toBe(0o600);
      // oxlint-disable-next-line no-bitwise -- POSIX mode bits mask permission flags.
      expect(statSync(path.join(dir, 'hidden-folders.json')).mode & 0o777).toBe(0o600);
    }
  });

  test('propagates JSON parse errors instead of returning empty state', async () => {
    const dir = createTempDir();
    const store = createHiddenStore(() => dir);

    writeFileSync(path.join(dir, 'hidden-lock-config.json'), '{broken', 'utf8');
    writeFileSync(path.join(dir, 'hidden-folders.json'), '{broken', 'utf8');

    await expect(store.readConfig()).rejects.toThrow(SyntaxError);
    await expect(store.readFolders()).rejects.toThrow(SyntaxError);
  });

  test('propagates non-ENOENT file system errors instead of returning empty state', async () => {
    const dir = createTempDir();
    const store = createHiddenStore(() => dir);

    // Replacing the files with directories triggers EISDIR on readFile.
    mkdirSync(path.join(dir, 'hidden-lock-config.json'));
    mkdirSync(path.join(dir, 'hidden-folders.json'));

    await expect(store.readConfig()).rejects.toMatchObject({ code: 'EISDIR' });
    await expect(store.readFolders()).rejects.toMatchObject({ code: 'EISDIR' });
  });

  test('rejects existing files with an invalid schema instead of failing open', async () => {
    const dir = createTempDir();
    const store = createHiddenStore(() => dir);

    writeFileSync(
      path.join(dir, 'hidden-lock-config.json'),
      JSON.stringify({ version: 99 }),
      'utf8',
    );
    writeFileSync(
      path.join(dir, 'hidden-folders.json'),
      JSON.stringify({ libraries: 'bad', version: 1 }),
      'utf8',
    );

    await expect(store.readConfig()).rejects.toThrow(/hidden-lock-config\.json/u);
    await expect(store.readFolders()).rejects.toThrow(/hidden-folders\.json/u);
  });
});
