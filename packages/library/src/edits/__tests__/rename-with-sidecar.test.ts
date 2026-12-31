import { renameEntry } from '#edits/rename';
import { folder, launch } from '#library/__tests__/launches';
import { finishSidecarRename } from '#sidecars/finish-sidecar-rename';
import { readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

/** A library of `files`, each holding its own name, which the catalog has read. */
async function libraryOf(files: string[]) {
  const root = await folder('rename-with-sidecar-');
  await Promise.all(files.map((name) => writeFile(path.join(root, name), name)));
  const library = launch(root, await folder('rename-with-sidecar-catalog-'));
  await library.readFolder('.');
  return { library, names: async () => (await readdir(root)).toSorted(), root };
}

test.each([
  ['IMG_0001.xmp', 'Sunset.xmp'],
  ['IMG_0001.CR3.xmp', 'Sunset.CR3.xmp'],
])('renames the sidecar %s to %s with its photo', async (sidecar, renamed) => {
  const { library, names, root } = await libraryOf(['IMG_0001.CR3', sidecar]);

  await expect(renameEntry(library, 'IMG_0001.CR3', 'Sunset.CR3')).resolves.toMatchObject({
    entry: { id: 'Sunset.CR3' },
    sidecar: { from: sidecar, to: renamed },
  });

  expect(await names()).toEqual(['Sunset.CR3', renamed].toSorted());
  await expect(readFile(path.join(root, renamed), 'utf8')).resolves.toBe(sidecar);
  expect(await library.catalog.call('entryAdjustmentsAt', 'IMG_0001.CR3')).toBeNull();
  expect(await library.catalog.call('entryAdjustmentsAt', 'Sunset.CR3')).toMatchObject({
    sidecarName: renamed,
  });
});

test('renames a sidecar the catalog hasn’t heard of yet', async () => {
  const { library, names, root } = await libraryOf(['a.jpg']);
  await writeFile(path.join(root, 'a.xmp'), 'edits');

  await renameEntry(library, 'a.jpg', 'b.jpg');

  expect(await names()).toEqual(['b.jpg', 'b.xmp']);
});

test('leaves a sidecar with the RAW it belongs to when the JPG of the same name is renamed', async () => {
  const { library, names } = await libraryOf(['a.CR3', 'a.jpg', 'a.xmp']);

  await renameEntry(library, 'a.jpg', 'b.jpg');

  expect(await names()).toEqual(['a.CR3', 'a.xmp', 'b.jpg']);
});

test('renames neither when the sidecar’s new name is taken', async () => {
  const { library, names, root } = await libraryOf(['a.jpg', 'a.xmp', 'b.xmp']);

  await expect(renameEntry(library, 'a.jpg', 'b.jpg')).rejects.toThrow(
    'The name “b.xmp” is already taken. Choose a different name.',
  );

  expect(await names()).toEqual(['a.jpg', 'a.xmp', 'b.xmp']);
  await expect(readFile(path.join(root, 'b.xmp'), 'utf8')).resolves.toBe('b.xmp');
  expect(await library.listedEntry('a.jpg')).toMatchObject({ id: 'a.jpg' });
  expect(await library.catalog.call('entryAdjustmentsAt', 'a.jpg')).toMatchObject({
    sidecarName: 'a.xmp',
  });
});

test('finishes a rename that stopped before the sidecar’s turn, and says so again if asked again', async () => {
  const { library, names, root } = await libraryOf(['a.jpg', 'a.xmp']);
  await rename(path.join(root, 'a.jpg'), path.join(root, 'b.jpg'));
  const photo = { from: 'a.jpg', to: 'b.jpg' };
  const sidecar = { from: 'a.xmp', to: 'b.xmp' };

  await expect(finishSidecarRename(library, photo)).resolves.toEqual(sidecar);
  expect(await names()).toEqual(['b.jpg', 'b.xmp']);
  await expect(finishSidecarRename(library, photo)).resolves.toEqual(sidecar);
});
