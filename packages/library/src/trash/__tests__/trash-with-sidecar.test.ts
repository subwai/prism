import { PrismTrashBatch } from '#disk/trash/prism-trash-batch';
import { folder, launch } from '#library/__tests__/launches';
import { deleteForGood } from '#trash/destination';
import { runTrashPlan } from '#trash/run';
import { putBackBatch, undoTrashRun } from '#trash/undo';
import type { TrashPlan } from '@prism/shared';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, vi } from 'vitest';

const NO_COUNTS = { files: 0, folders: 0, photos: 0, size: 0, videos: 0 };

/**
 * A library of `files`, each holding its own path, which the catalog has read. Its Trash is inside
 * it, as a host keeps it.
 */
async function libraryOf(files: string[]) {
  const root = await folder('trash-with-sidecar-');
  for (const file of files) {
    await mkdir(path.join(root, path.dirname(file)), { recursive: true });
    await writeFile(path.join(root, file), file);
  }
  const library = launch(root, await folder('trash-with-sidecar-catalog-'));
  for (const folderId of new Set(['.', ...files.map((file) => path.posix.dirname(file))])) {
    await library.readFolder(folderId);
  }
  const batch = await PrismTrashBatch.openInLibrary(root);
  /** Trashes `targets`, after moving `moves` out, as a run of the window's does. */
  const trash = (targets: string[], moves: TrashPlan['moves'] = []) =>
    runTrashPlan(library, {
      destination: {
        batch: batch.dir,
        keepSaved: () => batch.keepSaved(),
        kind: 'prism',
        put: (file, sidecarName) => batch.putWithSidecar(file, sidecarName),
      },
      onProgress: vi.fn(),
      plan: { groups: [], moves, rescued: NO_COUNTS, targets, totals: NO_COUNTS },
    });
  const names = async (dir = root) =>
    (await readdir(dir)).filter((name) => name !== '.prism-trash').toSorted();
  return { batch, library, names, root, trash };
}

test.each(['a.xmp', 'a.CR3.xmp'])(
  'the sidecar %s goes to Prism’s Trash and comes back with its photo, by Undo or Put Back',
  async (sidecar) => {
    const { batch, library, names, trash } = await libraryOf(['a.CR3', sidecar, 'b.jpg']);

    const { error, run } = await trash(['a.CR3']);
    expect(error).toBeUndefined();
    expect(await names()).toEqual(['b.jpg']);
    expect(await names(batch.dir)).toEqual(['a.CR3', sidecar, 'manifest.json'].toSorted());

    await expect(undoTrashRun(library, run)).resolves.toEqual({ renamed: [], restored: 1 });
    expect(await names()).toEqual(['a.CR3', sidecar, 'b.jpg'].toSorted());

    const again = await PrismTrashBatch.openInLibrary(library.root);
    await again.putWithSidecar(path.join(library.root, 'a.CR3'), sidecar);
    await again.keepSaved();
    await expect(putBackBatch(library, again.dir)).resolves.toEqual({ renamed: [], restored: 1 });
    expect(await names()).toEqual(['a.CR3', sidecar, 'b.jpg'].toSorted());
  },
);

test('a photo whose sidecar’s place was taken comes back under one restored name with it', async () => {
  const { batch, library, names, root, trash } = await libraryOf(['a.jpg', 'a.xmp']);
  await trash(['a.jpg']);
  await writeFile(path.join(root, 'a.xmp'), 'new');

  await expect(putBackBatch(library, batch.dir)).resolves.toEqual({
    renamed: ['a (restored).jpg'],
    restored: 1,
  });

  expect(await names()).toEqual(['a (restored).jpg', 'a (restored).xmp', 'a.xmp']);
  await expect(readFile(path.join(root, 'a.xmp'), 'utf8')).resolves.toBe('new');
});

test('neither goes to the Trash when the sidecar can’t', async () => {
  const { batch, names, trash } = await libraryOf(['a.jpg', 'a.xmp']);
  // Something in the batch has the sidecar's place.
  await writeFile(path.join(batch.dir, 'a.xmp'), 'taken');

  const { error, run } = await trash(['a.jpg']);

  expect(error).toContain('Its sidecar “a.xmp” couldn’t go with it');
  expect(run.trashed).toEqual([]);
  expect(await names()).toEqual(['a.jpg', 'a.xmp']);
});

test('a photo kept from a folder that goes takes its sidecar out, and Undo puts both back', async () => {
  const { library, names, root, trash } = await libraryOf([
    'Trips/bad.jpg',
    'Trips/good.jpg',
    'Trips/good.xmp',
  ]);

  const { run } = await trash(['Trips'], [{ id: 'Trips/good.jpg', to: '.' }]);
  expect(await names()).toEqual(['good.jpg', 'good.xmp']);
  expect(await library.catalog.call('entryAdjustmentsAt', 'good.jpg')).toMatchObject({
    sidecarName: 'good.xmp',
  });

  await expect(undoTrashRun(library, run)).resolves.toEqual({ renamed: [], restored: 2 });
  expect(await names(path.join(root, 'Trips'))).toEqual(['bad.jpg', 'good.jpg', 'good.xmp']);
});

test('deleting a photo for good takes its sidecar too', async () => {
  const { names, root } = await libraryOf(['a.jpg', 'a.xmp', 'b.xmp']);
  const destination = await deleteForGood(root);
  await destination.put(path.join(root, 'a.jpg'), 'a.xmp');
  expect(await names()).toEqual(['b.xmp']);
});
