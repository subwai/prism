import { browseHostFolders } from '#disk/browse-folders';
import { validateHostDiskPath, validateLibraryRootPath } from '#disk/path-safety';
import { listPersonalFolders } from '#disk/starting-places';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'prism-host-browse-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      chmodSync(path.join(dir, 'locked'), 0o755);
    } catch {
      // Ignore if the test did not create a locked subfolder.
    }
    rmSync(dir, { force: true, recursive: true });
  }
});

describe('host disk folder browser and path validation', () => {
  it('rejects relative paths, traversal segments, and NUL bytes', () => {
    expect(validateHostDiskPath('')).toMatchObject({ kind: 'invalid' });
    expect(validateHostDiskPath('relative/photos')).toMatchObject({ kind: 'invalid' });
    expect(validateHostDiskPath('/photos/../etc')).toMatchObject({ kind: 'invalid' });
    expect(validateHostDiskPath('/photos/./sub')).toMatchObject({ kind: 'invalid' });
    expect(validateHostDiskPath('/photos\0bad')).toMatchObject({ kind: 'invalid' });
    expect(validateHostDiskPath('/photos/2026')).toMatchObject({ kind: 'ok' });
  });

  it('lists allowed roots, subfolders, hasSubfolders, and blocks escapes outside allowed roots', async () => {
    const root = makeTempDir();
    const outside = makeTempDir('prism-host-outside-');
    mkdirSync(path.join(root, 'Photos', '2025'), { recursive: true });
    mkdirSync(path.join(root, 'Empty'));
    writeFileSync(path.join(root, 'ignore-me.jpg'), 'not a folder');
    symlinkSync(outside, path.join(root, 'escape-link'));

    const rootsResult = await browseHostFolders(null, { allowedRoots: [root] });
    expect(rootsResult.kind).toBe('ok');
    if (rootsResult.kind === 'ok') {
      expect(rootsResult.response.currentPath).toBeNull();
      expect(rootsResult.response.parentPath).toBeNull();
      expect(rootsResult.response.entries).toEqual([
        {
          hasSubfolders: true,
          name: path.basename(root),
          path: path.resolve(root),
          readable: true,
        },
      ]);
    }

    const childrenResult = await browseHostFolders(root, { allowedRoots: [root] });
    expect(childrenResult.kind).toBe('ok');
    if (childrenResult.kind === 'ok') {
      expect(childrenResult.response.currentPath).toBe(path.resolve(root));
      expect(childrenResult.response.parentPath).toBeNull();
      expect(childrenResult.response.entries.map((entry) => entry.name)).toEqual([
        'Empty',
        'escape-link',
        'Photos',
      ]);
      const photosEntry = childrenResult.response.entries.find((entry) => entry.name === 'Photos');
      const emptyEntry = childrenResult.response.entries.find((entry) => entry.name === 'Empty');
      expect(photosEntry?.hasSubfolders).toBe(true);
      expect(emptyEntry?.hasSubfolders).toBe(false);
    }

    const nestedResult = await browseHostFolders(path.join(root, 'Photos'), {
      allowedRoots: [root],
    });
    expect(nestedResult.kind).toBe('ok');
    if (nestedResult.kind === 'ok') {
      expect(nestedResult.response.parentPath).toBe(path.resolve(root));
      expect(nestedResult.response.entries).toHaveLength(1);
      expect(nestedResult.response.entries[0]?.name).toBe('2025');
    }

    // Traversing directly outside allowed roots or through a symlink is rejected with 403.
    expect(await browseHostFolders(outside, { allowedRoots: [root] })).toMatchObject({
      kind: 'error',
      status: 403,
    });
    expect(
      await browseHostFolders(path.join(root, 'escape-link'), { allowedRoots: [root] }),
    ).toMatchObject({
      kind: 'error',
      status: 403,
    });

    // Raw traversal segments and files return 400; missing folders return 404.
    expect(await browseHostFolders(`${root}/Photos/..`)).toMatchObject({
      kind: 'error',
      status: 400,
    });
    expect(await browseHostFolders(path.join(root, 'ignore-me.jpg'))).toMatchObject({
      kind: 'error',
      status: 400,
    });
    expect(await browseHostFolders(path.join(root, 'does-not-exist'))).toMatchObject({
      kind: 'error',
      status: 404,
    });
  });

  it('validates candidate library root paths cleanly', async () => {
    const root = makeTempDir();
    const libraryDir = path.join(root, 'Library');
    const filePath = path.join(root, 'photo.jpg');
    mkdirSync(libraryDir);
    writeFileSync(filePath, 'bytes');

    expect(await validateLibraryRootPath(libraryDir, { allowedRoots: [root] })).toEqual({
      kind: 'ok',
      path: path.resolve(libraryDir),
    });
    expect(await validateLibraryRootPath(filePath, { allowedRoots: [root] })).toMatchObject({
      kind: 'error',
      status: 400,
    });
    expect(
      await validateLibraryRootPath(path.join(root, 'missing'), { allowedRoots: [root] }),
    ).toMatchObject({
      kind: 'error',
      status: 404,
    });
  });

  it('starts from a person’s home and Pictures, but not a system service’s home', async () => {
    const home = path.join(makeTempDir('prism-host-places-'), 'Users', 'alice');
    const pictures = path.join(home, 'Pictures');
    mkdirSync(pictures, { recursive: true });
    expect(await listPersonalFolders(home)).toEqual([
      { name: 'alice', path: home },
      { name: 'Pictures', path: pictures },
    ]);
    expect(await listPersonalFolders(makeTempDir('prism-host-places-'))).toEqual([]);
  });
});
