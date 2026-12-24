import { type PrismTrashManifest, readManifest, unlistedFiles } from '#disk/trash/batch-manifest';
import { PrismTrashBatch } from '#disk/trash/prism-trash-batch';
import { PhotoLibrary } from '#library/library';
import { putBackBatch } from '#trash/undo';
import { emptyFilter } from '@prism/shared';
import { entryIdOfRelativePath } from '@prism/shared/entry-files';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

const DATE = new Date('2026-11-12T14:03:22.500Z');

/** A folder standing in for the top of a share, with the library's folder inside it. */
async function share(files: string[]) {
  // Its real path, as the library's paths are.
  const made = await mkdtemp(path.join(tmpdir(), 'prism-share-'));
  const top = await realpath(made);
  onTestFinished(() => rm(top, { force: true, recursive: true }));
  const library = path.join(top, 'Photos');
  const dirs = new Set(files.map((file) => path.join(library, path.dirname(file))));
  await Promise.all([...dirs].map((dir) => mkdir(dir, { recursive: true })));
  await Promise.all(files.map((file) => writeFile(path.join(library, file), file)));
  return { library, top };
}

/** How many items the manifest of `batch` lists, as saved so far. */
async function savedCount(batch: PrismTrashBatch) {
  const file = path.join(batch.dir, 'manifest.json');
  const isSaved = await lstat(file).then(
    () => true,
    () => false,
  );
  if (!isSaved) {
    return 0;
  }
  const manifest = JSON.parse(await readFile(file, 'utf8')) as PrismTrashManifest;
  return manifest.items.length;
}

test('the manifest is saved every 100 items, or once a second has passed, and at the end', async () => {
  const names = Array.from({ length: 103 }, (_unused, index) => `${index}.jpg`);
  const { library, top } = await share(names);
  let nowMs = 0;
  const batch = await PrismTrashBatch.open(library, { date: DATE, now: () => nowMs, top });

  for (const name of names.slice(0, 99)) {
    await batch.put(path.join(library, name));
  }
  expect(await savedCount(batch)).toBe(0);
  await batch.put(path.join(library, names[99] ?? ''));
  expect(await savedCount(batch)).toBe(100);

  await batch.put(path.join(library, names[100] ?? ''));
  nowMs = 1000;
  await batch.put(path.join(library, names[101] ?? ''));
  expect(await savedCount(batch)).toBe(102);

  await batch.put(path.join(library, names[102] ?? ''));
  await batch.keepSaved();
  expect(await savedCount(batch)).toBe(103);
});

test('a run stopped between saves, as by a quit, is put back in full', async () => {
  const saved = ['a.jpg', 'b.jpg'];
  const unsaved = ['c.jpg', 'd.jpg'];
  const { library, top } = await share([
    ...saved,
    ...unsaved,
    'Trips/beach.jpg',
    'Trips/Day 2/sea.jpg',
  ]);
  const photos = PhotoLibrary.open(await realpath(library));
  onTestFinished(() => photos.close());
  let nowMs = 0;
  const batch = await PrismTrashBatch.open(library, { date: DATE, now: () => nowMs, top });
  await batch.put(path.join(library, saved[0] ?? ''));
  // Advancing the clock triggers one manifest save for the first two items.
  nowMs = 1000;
  await batch.put(path.join(library, saved[1] ?? ''));
  expect(await savedCount(batch)).toBe(2);

  // Items moved after the last save stay unlisted in the manifest until put back.
  for (const name of unsaved) {
    await batch.put(path.join(library, name));
  }
  // A folder moved in whole after the last save comes back by its files.
  await batch.put(path.join(library, 'Trips'));
  // Finder's clutter in the batch is not an item.
  await writeFile(path.join(batch.dir, 'Photos', '.DS_Store'), '');
  expect(await savedCount(batch)).toBe(2);

  await expect(putBackBatch(photos, batch.dir)).resolves.toEqual({ renamed: [], restored: 6 });

  const back = await readdir(library, { recursive: true });
  expect(back.map((relative) => entryIdOfRelativePath(relative)).toSorted()).toEqual(
    [
      ...saved,
      ...unsaved,
      'Trips',
      'Trips/beach.jpg',
      'Trips/Day 2',
      'Trips/Day 2/sea.jpg',
    ].toSorted(),
  );
});

test('files inside an item the manifest lists are not items of their own', () => {
  expect(
    unlistedFiles(
      [path.join('Photos', 'Trips', 'a.jpg'), path.join('Photos', 'Trips 2', 'b.jpg'), 'c.jpg'],
      [path.join('Photos', 'Trips')],
    ),
  ).toEqual([path.join('Photos', 'Trips 2', 'b.jpg'), 'c.jpg']);
});

test('a view recorded before a filter field existed reads as not filtering by it', async () => {
  const made = await mkdtemp(path.join(tmpdir(), 'prism-batch-'));
  const dir = await realpath(made);
  onTestFinished(() => rm(dir, { force: true, recursive: true }));
  const filter = { camera: [], format: [], lens: [], rating: ['max2'], tag: [] };
  await writeFile(
    path.join(dir, 'manifest.json'),
    JSON.stringify({
      items: [],
      library: '/x',
      trashedAt: '',
      version: 1,
      view: { filter, folder: '.', search: '' },
    }),
  );
  expect((await readManifest(dir)).view?.filter).toEqual({ ...emptyFilter(), rating: ['max2'] });
});
