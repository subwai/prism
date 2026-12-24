import { readVolumeIdentity } from '#disk/library-identity';
import { entriesIn, folder, listedIn } from '#library/__tests__/launches';
import { PhotoLibrary } from '#library/library';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

/** Resolves once `library.share.state` reaches `'offline'`. */
function waitUntilOffline(library: PhotoLibrary): Promise<void> {
  if (library.share.state === 'offline') {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const stop = library.share.onChange((state) => {
      if (state === 'offline') {
        stop();
        resolve();
      }
    });
  });
}

async function makePhotoFolder(prefix: string) {
  const parent = await folder(prefix);
  const root = path.join(parent, 'Library');
  await mkdir(path.join(root, 'Trips'), { recursive: true });
  await writeFile(path.join(root, 'Trips', 'a.jpg'), 'a');
  await writeFile(path.join(root, 'b.jpg'), 'b');
  return root;
}

test('read-only volume identity check treats a replaced folder as offline and removes nothing from the catalog', async () => {
  const root = await makePhotoFolder('vol-identity-guard-');
  const volume = await readVolumeIdentity(root);

  const library = PhotoLibrary.open(root, {
    directoryReader: 'native',
    identityCheck: volume,
  });
  onTestFinished(() => library.close());

  await library.checkEveryFolder();
  expect((await listedIn(library, '.')).map(({ id }) => id)).toEqual(['Trips', 'b.jpg']);

  // Replace the library root with a different folder containing an unrelated photo (simulating an
  // unmounted drive or wrong volume mounted at the same path).
  await rename(root, `${root}-real`);
  await mkdir(root);
  await writeFile(path.join(root, 'wrong-drive.jpg'), 'not-ours');
  library.forget();

  let settled = false;
  const reading = library.readFolder('.').finally(() => {
    settled = true;
  });

  await waitUntilOffline(library);
  expect(library.share.offlineReason).toContain('expected library root folder');
  expect(settled).toBe(false);

  // Catalog keeps all original entries and never indexes the wrong folder's files.
  expect((await listedIn(library, '.')).map(({ id }) => id)).toEqual(['Trips', 'b.jpg']);
  expect((await listedIn(library, 'Trips')).map(({ id }) => id)).toEqual(['Trips/a.jpg']);

  // Watcher reports of missing files while identity fails also remove nothing.
  await expect(library.describeChanges([{ id: 'b.jpg', parentId: '.' }])).resolves.toEqual([]);
  expect((await listedIn(library, '.')).map(({ id }) => id)).toEqual(['Trips', 'b.jpg']);

  // Restore the real folder: share returns online and pending reads complete.
  await rm(root, { recursive: true });
  await rename(`${root}-real`, root);
  await expect(library.share.check()).resolves.toBe('online');
  expect(library.share.offlineReason).toBeNull();
  await expect(reading).resolves.toMatchObject({ error: null });
  expect((await entriesIn(library, '.')).map(({ id }) => id)).toEqual(['Trips', 'b.jpg']);
});

test('read-only volume identity check treats a missing root folder as offline instead of gone', async () => {
  const root = await makePhotoFolder('vol-identity-missing-');
  const volume = await readVolumeIdentity(root);

  const library = PhotoLibrary.open(root, {
    identityCheck: volume,
  });
  onTestFinished(() => library.close());

  await library.checkEveryFolder();

  // Remove the root folder completely (like a drive letter that has not mounted yet after reboot).
  await rename(root, `${root}-real`);
  library.forget();

  let settled = false;
  const reading = library.readFolder('Trips').finally(() => {
    settled = true;
  });

  await waitUntilOffline(library);
  expect(settled).toBe(false);
  await expect(library.folderState('Trips')).resolves.toEqual({
    error: null,
    missing: false,
    read: true,
  });
  expect((await listedIn(library, 'Trips')).map(({ id }) => id)).toEqual(['Trips/a.jpg']);

  await rename(`${root}-real`, root);
  await expect(library.share.check()).resolves.toBe('online');
  await expect(reading).resolves.toMatchObject({ error: null });
});
