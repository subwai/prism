import { makeTestFolder } from '#mirror/__tests__/test-mirror';
import * as roundedTimes from '#mirror/files/rounded-times';
import { claimExistingCopy, claimMirrorFolder, isMirrorFolder } from '#mirror/mirror-folder';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, vi } from 'vitest';

vi.mock('#mirror/files/rounded-times', { spy: true });

const identity = { libraryId: 'library-1', mirrorHostId: 'mirror-1' };

test('makes and takes a folder, and knows it again once it holds the library', async () => {
  const folder = path.join(await makeTestFolder(), 'Photos');
  expect(await isMirrorFolder(folder, identity)).toBe(false);
  expect(await claimMirrorFolder(folder, identity)).toBeNull();

  await mkdir(path.join(folder, 'Trips'));
  expect(await isMirrorFolder(folder, identity)).toBe(true);
  expect(await claimMirrorFolder(folder, identity)).toBeNull();
});

test('takes a folder that holds only what the system put there', async () => {
  const folder = await makeTestFolder();
  await writeFile(path.join(folder, '.DS_Store'), '');
  expect(await claimMirrorFolder(folder, identity)).toBeNull();
});

test('never takes a folder that holds something else, or another mirror’s', async () => {
  const library = await makeTestFolder();
  await writeFile(path.join(library, 'beach.jpg'), '');
  expect(await claimMirrorFolder(library, identity)).toMatch(/already a folder with files/u);
  expect(await readdir(library)).toEqual(['beach.jpg']);

  const other = await makeTestFolder();
  await claimMirrorFolder(other, { ...identity, mirrorHostId: 'mirror-2' });
  expect(await claimMirrorFolder(other, identity)).toMatch(/already a folder with files/u);
});

test('takes a copy someone made, but only when told that it is one', async () => {
  const copy = await makeTestFolder();
  await writeFile(path.join(copy, 'beach.jpg'), '');
  expect(await claimExistingCopy(copy, identity)).toBeNull();
  expect(await isMirrorFolder(copy, identity)).toBe(true);
  expect(await readdir(copy)).toContain('beach.jpg');
});

test('never takes another mirror’s folder for a copy', async () => {
  const other = await makeTestFolder();
  const otherIdentity = { ...identity, mirrorHostId: 'mirror-2' };
  await claimMirrorFolder(other, otherIdentity);
  expect(await claimExistingCopy(other, identity)).toMatch(/belongs to another mirror/u);
  expect(await isMirrorFolder(other, otherIdentity)).toBe(true);
});

test('takes no folder on a disk that rounds times', async () => {
  vi.mocked(roundedTimes.isOnRoundingDisk).mockResolvedValue(true);
  const [copy, empty] = [await makeTestFolder(), await makeTestFolder()];
  await writeFile(path.join(copy, 'beach.jpg'), '');
  expect(await claimExistingCopy(copy, identity)).toMatch(/rounds the times/u);
  expect(await claimMirrorFolder(empty, identity)).toMatch(/rounds the times/u);
  expect(await isMirrorFolder(copy, identity)).toBe(false);
});
