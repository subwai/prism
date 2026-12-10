import type { PrismTrashManifest } from '#photos/worker/disk/trash/batch-manifest';
import { restoreFromBatch } from '#photos/worker/disk/trash/prism-trash';
import { PrismTrashBatch } from '#photos/worker/disk/trash/prism-trash-batch';
import { PhotoLibrary } from '#photos/worker/library/library';
import { putBackBatch } from '#photos/worker/trash/undo';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

const DATE = new Date('2026-11-12T14:03:22.500Z');

async function share(files: string[]) {
  const made = await mkdtemp(path.join(tmpdir(), 'prism-share-no-replace-'));
  const top = await realpath(made);
  onTestFinished(() => rm(top, { force: true, recursive: true }));
  const library = path.join(top, 'Photos');
  for (const file of files) {
    await mkdir(path.join(library, path.dirname(file)), { recursive: true });
    await writeFile(path.join(library, file), file);
  }
  return { library, top };
}

async function manifestOf(batch: PrismTrashBatch) {
  return JSON.parse(
    await readFile(path.join(batch.dir, 'manifest.json'), 'utf8'),
  ) as PrismTrashManifest;
}

test('restoreFromBatch refuses with EEXIST instead of overwriting an existing file or folder', async () => {
  const { library, top } = await share(['a.jpg', 'Trips/beach.jpg']);
  const batch = await PrismTrashBatch.open(library, { date: DATE, top });
  const landedFile = await batch.put(path.join(library, 'a.jpg'));
  const landedFolder = await batch.put(path.join(library, 'Trips'));
  await batch.keepSaved();

  await writeFile(path.join(library, 'a.jpg'), 'replacement');
  await mkdir(path.join(library, 'Trips'));

  await expect(
    restoreFromBatch(batch.dir, landedFile, path.join(library, 'a.jpg')),
  ).rejects.toMatchObject({ code: 'EEXIST' });
  await expect(
    restoreFromBatch(batch.dir, landedFolder, path.join(library, 'Trips')),
  ).rejects.toMatchObject({ code: 'EEXIST' });

  await expect(readFile(path.join(library, 'a.jpg'), 'utf8')).resolves.toBe('replacement');
  await expect(readFile(landedFile, 'utf8')).resolves.toBe('a.jpg');
  await expect(readFile(path.join(landedFolder, 'beach.jpg'), 'utf8')).resolves.toBe(
    'Trips/beach.jpg',
  );
  await expect(manifestOf(batch)).resolves.toMatchObject({
    items: [{ at: path.join('Photos', 'a.jpg') }, { at: path.join('Photos', 'Trips') }],
  });
});

test('PrismTrashBatch.put refuses with EEXIST instead of overwriting an existing item in the batch', async () => {
  const { library, top } = await share(['a.jpg']);
  const batch = await PrismTrashBatch.open(library, { date: DATE, top });
  const landed = await batch.put(path.join(library, 'a.jpg'));
  await batch.keepSaved();

  await writeFile(path.join(library, 'a.jpg'), 'second');

  await expect(batch.put(path.join(library, 'a.jpg'))).rejects.toMatchObject({ code: 'EEXIST' });
  await expect(readFile(landed, 'utf8')).resolves.toBe('a.jpg');
  await expect(readFile(path.join(library, 'a.jpg'), 'utf8')).resolves.toBe('second');
});

test('two batches put back at the same time never overwrite each other', async () => {
  const { library, top } = await share(['a.jpg']);
  const photos = PhotoLibrary.open(await realpath(library));
  onTestFinished(() => photos.close());

  const first = await PrismTrashBatch.open(library, { date: DATE, top });
  await first.put(path.join(library, 'a.jpg'));
  await first.keepSaved();

  await writeFile(path.join(library, 'a.jpg'), 'second-version');
  const second = await PrismTrashBatch.open(library, {
    date: new Date('2026-11-12T14:04:00.000Z'),
    top,
  });
  await second.put(path.join(library, 'a.jpg'));
  await second.keepSaved();

  const [firstSummary, secondSummary] = await Promise.all([
    putBackBatch(photos, first.dir),
    putBackBatch(photos, second.dir),
  ]);

  expect(firstSummary.error).toBeUndefined();
  expect(secondSummary.error).toBeUndefined();
  expect(firstSummary.restored + secondSummary.restored).toBe(2);
  expect((await readdir(library)).toSorted()).toEqual(['a (restored).jpg', 'a.jpg']);
  const contents = (
    await Promise.all([
      readFile(path.join(library, 'a.jpg'), 'utf8'),
      readFile(path.join(library, 'a (restored).jpg'), 'utf8'),
    ])
  ).toSorted();
  expect(contents).toEqual(['a.jpg', 'second-version']);
});
