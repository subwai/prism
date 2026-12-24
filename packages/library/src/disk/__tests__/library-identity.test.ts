import { checkLibraryIdentity, readVolumeIdentity } from '#disk/library-identity';
import { readFolder, readFolderNative } from '#disk/read-folder';
import { folder } from '#library/__tests__/launches';
import { PhotoLibrary } from '#library/library';
import { LIBRARY_ID_FILE } from '@prism/media';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

test('opening a plain folder never creates a library ID file and ignores an existing one in listings', async () => {
  const root = await folder('lib-id-plain-');
  await writeFile(path.join(root, 'photo.jpg'), 'pixels');

  const plain = PhotoLibrary.open(root);
  try {
    await plain.checkEveryFolder();
  } finally {
    await plain.close();
  }
  expect(await readdir(root)).toEqual(['photo.jpg']);

  // Neither reader lists an ID file that is there.
  await writeFile(path.join(root, LIBRARY_ID_FILE), '{}');
  const resolve = (id: string) => Promise.resolve(path.join(root, id));
  const { signal } = new AbortController();

  const nodeNames: string[] = [];
  for await (const part of readFolder(root, '.', { resolve, signal })) {
    if (part.kind === 'entry') {
      nodeNames.push(part.entry.name);
    }
  }
  const nativeNames: string[] = [];
  for await (const part of readFolderNative(root, '.', { resolve, signal })) {
    if (part.kind === 'entry') {
      nativeNames.push(part.entry.name);
    }
  }

  expect(nodeNames).toEqual(['photo.jpg']);
  expect(nativeNames).toEqual(['photo.jpg']);
});

test('checkLibraryIdentity catches missing folder, replaced root folder, and mismatched volume ID', async () => {
  const parent = await folder('lib-id-check-vol-');
  const root = path.join(parent, 'Library');
  await mkdir(root);

  const expected = await readVolumeIdentity(root);

  await expect(checkLibraryIdentity(root, expected)).resolves.toEqual({ kind: 'online' });

  // Mismatched volume ID -> offline.
  await expect(
    checkLibraryIdentity(root, { ...expected, volumeId: `${expected.volumeId}-other` }),
  ).resolves.toMatchObject({
    kind: 'offline',
    reason: expect.stringContaining('expected volume'),
  });

  // Missing folder -> offline.
  await rename(root, `${root}-away`);
  await expect(checkLibraryIdentity(root, expected)).resolves.toMatchObject({
    kind: 'offline',
    reason: expect.stringContaining('not available'),
  });

  // Replaced with a brand-new empty folder at the same path (different rootFileId) -> offline.
  await mkdir(root);
  await expect(checkLibraryIdentity(root, expected)).resolves.toMatchObject({
    kind: 'offline',
    reason: expect.stringContaining('expected library root folder'),
  });

  // Restoring the original folder makes it online again.
  await rm(root, { recursive: true });
  await rename(`${root}-away`, root);
  await expect(checkLibraryIdentity(root, expected)).resolves.toEqual({ kind: 'online' });
});
