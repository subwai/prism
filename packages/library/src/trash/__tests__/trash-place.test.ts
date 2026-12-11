import { folderLocation } from '#disk/share/folder-location';
import type * as prismTrash from '#disk/trash/prism-trash';
import { shareTopTrashOf } from '#disk/trash/prism-trash';
import { findTrashPlace } from '#trash/trash-place';
import { LIBRARY_ID_FILE } from '@prism/media';
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

vi.mock('#disk/share/folder-location', () => ({
  folderLocation: vi.fn(() => 'network'),
}));
// The top of a temporary folder stands in for the share's, rather than the real disk's.
vi.mock('#disk/trash/prism-trash', async (original) => ({
  ...(await original<typeof prismTrash>()),
  shareTopTrashOf: vi.fn(),
}));

/** A library in the `Photos` folder of a temporary share, with an ID file if `hasIdFile`. */
async function library({ hasIdFile, isOnHost }: { hasIdFile: boolean; isOnHost: boolean }) {
  const made = await mkdtemp(path.join(tmpdir(), 'prism-share-'));
  const top = await realpath(made);
  onTestFinished(() => rm(top, { force: true, recursive: true }));
  const root = path.join(top, 'Photos');
  await mkdir(root);
  if (hasIdFile) {
    await writeFile(path.join(root, LIBRARY_ID_FILE), '{}');
  }
  vi.mocked(shareTopTrashOf).mockResolvedValue({ top, trash: path.join(top, '.prism-trash') });
  vi.mocked(folderLocation).mockResolvedValue('network');
  return { isOnHost, root, top };
}

test('a host keeps Prism’s Trash inside the library, even on its own disk', async () => {
  const opened = await library({ hasIdFile: false, isOnHost: true });
  vi.mocked(folderLocation).mockResolvedValue('local');

  await expect(findTrashPlace(opened)).resolves.toEqual({
    kind: 'library',
    top: opened.root,
    trash: path.join(opened.root, '.prism-trash'),
  });
});

test('a share with a library ID file keeps Prism’s Trash inside the library', async () => {
  const opened = await library({ hasIdFile: true, isOnHost: false });

  await expect(findTrashPlace(opened)).resolves.toEqual({
    kind: 'library',
    top: opened.root,
    trash: path.join(opened.root, '.prism-trash'),
  });
});

test('a share with no library ID file keeps Prism’s Trash at its top, as always', async () => {
  const opened = await library({ hasIdFile: false, isOnHost: false });

  await expect(findTrashPlace(opened)).resolves.toEqual({
    kind: 'share',
    top: opened.top,
    trash: path.join(opened.top, '.prism-trash'),
  });
});

test('a folder on this computer with no library ID file uses the system’s Trash', async () => {
  const opened = await library({ hasIdFile: false, isOnHost: false });
  vi.mocked(folderLocation).mockResolvedValue('local');

  await expect(findTrashPlace(opened)).resolves.toEqual({ kind: 'system' });
});

// Windows keeps no read permission in a folder's mode.
test.skipIf(process.platform === 'win32')(
  'a library whose ID file can’t be looked at gets no place, rather than a guess',
  async () => {
    const opened = await library({ hasIdFile: true, isOnHost: false });
    await chmod(opened.root, 0o000);
    onTestFinished(() => chmod(opened.root, 0o755));

    await expect(findTrashPlace(opened)).rejects.toMatchObject({ code: 'EACCES' });
  },
);
