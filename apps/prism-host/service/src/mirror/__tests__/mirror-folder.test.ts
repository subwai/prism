import { makeTestFolder } from '#mirror/__tests__/test-mirror';
import { claimMirrorFolder, isMirrorFolder } from '#mirror/mirror-folder';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

const identity = { libraryId: 'library-1', mirrorHostId: 'mirror-1' };

test('makes and takes a folder, and knows it again once it holds the library', async () => {
  const folder = path.join(await makeTestFolder(), 'Photos');
  expect(await isMirrorFolder(folder, identity)).toBe(false);
  expect(await claimMirrorFolder(folder, identity)).toBe(true);

  await mkdir(path.join(folder, 'Trips'));
  expect(await isMirrorFolder(folder, identity)).toBe(true);
  expect(await claimMirrorFolder(folder, identity)).toBe(true);
});

test('takes a folder that holds only what the system put there', async () => {
  const folder = await makeTestFolder();
  await writeFile(path.join(folder, '.DS_Store'), '');
  expect(await claimMirrorFolder(folder, identity)).toBe(true);
});

test('never takes a folder that holds something else, or another mirror’s', async () => {
  const library = await makeTestFolder();
  await writeFile(path.join(library, 'beach.jpg'), '');
  expect(await claimMirrorFolder(library, identity)).toBe(false);
  expect(await readdir(library)).toEqual(['beach.jpg']);

  const other = await makeTestFolder();
  await claimMirrorFolder(other, { ...identity, mirrorHostId: 'mirror-2' });
  expect(await claimMirrorFolder(other, identity)).toBe(false);
});
