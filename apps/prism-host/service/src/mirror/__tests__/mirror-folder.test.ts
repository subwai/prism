import { makeTestFolder } from '#mirror/__tests__/test-mirror';
import { claimMirrorFolder, isMirrorFolder } from '#mirror/mirror-folder';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

const identity = { libraryId: 'library-1', mirrorHostId: 'mirror-1' };

test('takes an empty folder, and knows it again once it holds the library', async () => {
  const folder = await makeTestFolder();
  await writeFile(path.join(folder, '.DS_Store'), '');
  expect(await isMirrorFolder(folder, identity)).toBe(false);
  expect(await claimMirrorFolder(folder, identity)).toEqual({ kind: 'claimed' });

  await mkdir(path.join(folder, 'Trips'));
  expect(await isMirrorFolder(folder, identity)).toBe(true);
  expect(await claimMirrorFolder(folder, identity)).toEqual({ kind: 'claimed' });
});

test('never takes a folder that holds something else, or another mirror’s', async () => {
  const library = await makeTestFolder();
  await writeFile(path.join(library, 'beach.jpg'), '');
  const refused = { kind: 'refused', reason: 'not-empty' };
  expect(await claimMirrorFolder(library, identity)).toEqual(refused);

  const other = await makeTestFolder();
  await claimMirrorFolder(other, { ...identity, mirrorHostId: 'mirror-2' });
  expect(await claimMirrorFolder(other, identity)).toEqual(refused);

  const missing = path.join(other, 'missing');
  expect(await claimMirrorFolder(missing, identity)).toEqual({
    kind: 'refused',
    reason: 'not-found',
  });
});
