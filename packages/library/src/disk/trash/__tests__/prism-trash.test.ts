import type { PrismTrashManifest } from '#disk/trash/batch-manifest';
import {
  batchContents,
  batchName,
  listBatches,
  restoreFromBatch,
  volumeTopOf,
} from '#disk/trash/prism-trash';
import { PrismTrashBatch } from '#disk/trash/prism-trash-batch';
import { entryId } from '#library/__tests__/entry-id';
import { PhotoLibrary } from '#library/library';
import { runTrashPlan } from '#trash/run';
import { putBackBatch, undoTrashRun } from '#trash/undo';
import { listable } from '@prism/media';
import { emptyFilter } from '@prism/shared';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

const NO_COUNTS = { files: 0, folders: 0, photos: 0, size: 0, videos: 0 };
const DATE = new Date('2026-11-12T14:03:22.500Z');

/** A folder standing in for the top of a share, with the library's folder inside it. */
async function share(files: string[]) {
  // Its real path, as the library's paths are.
  const made = await mkdtemp(path.join(tmpdir(), 'prism-share-'));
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

function exists(file: string) {
  return lstat(file).then(
    () => true,
    () => false,
  );
}

test('a batch is named by when its run began, sortably and safely on every disk', () => {
  expect(batchName(DATE)).toBe('2026-11-12T14-03-22Z');
});

test('the top of a volume is the highest folder above on the same disk', async () => {
  const { library } = await share(['a.jpg']);
  const top = await volumeTopOf(path.join(library, 'a.jpg'));

  expect(path.join(library, 'a.jpg').startsWith(top)).toBe(true);
  const { dev } = await stat(top);
  expect(dev).toBe((await stat(library)).dev);
  const above = path.dirname(top);
  // Either the top of everything, or a folder on another disk.
  expect(above === top || (await stat(above)).dev !== dev).toBe(true);
});

test('items move into the batch at their paths from the top, which the manifest records', async () => {
  const { library, top } = await share([entryId('Trips/beach.jpg'), 'loose.jpg']);
  const batch = await PrismTrashBatch.open(library, { date: DATE, top });

  const landed = await batch.put(path.join(library, 'Trips'));
  await batch.keepSaved();

  expect(batch.dir).toBe(path.join(top, '.prism-trash', '2026-11-12T14-03-22Z'));
  expect(landed).toBe(path.join(batch.dir, 'Photos', 'Trips'));
  await expect(readFile(path.join(landed, 'beach.jpg'), 'utf8')).resolves.toBe(
    entryId('Trips/beach.jpg'),
  );
  await expect(manifestOf(batch)).resolves.toEqual({
    items: [{ at: path.join('Photos', 'Trips'), from: path.join(library, 'Trips') }],
    library,
    trashedAt: DATE.toISOString(),
    version: 1,
  });
});

test('a file named as the manifest at the top never goes in, where it would be saved over', async () => {
  const { library } = await share(['manifest.json']);
  // A library's own Trash, whose top is the library's folder.
  const batch = await PrismTrashBatch.open(library, { top: library });

  await expect(batch.put(path.join(library, 'manifest.json'))).rejects.toThrow(
    'Prism’s Trash keeps its record as “manifest.json”',
  );
  expect(await readFile(path.join(library, 'manifest.json'), 'utf8')).toBe('manifest.json');
});

test('runs a second apart get batches of their own', async () => {
  const { library, top } = await share([]);
  const first = await PrismTrashBatch.open(library, { date: DATE, top });
  const second = await PrismTrashBatch.open(library, { date: DATE, top });

  expect(path.basename(first.dir)).toBe('2026-11-12T14-03-22Z');
  expect(path.basename(second.dir)).toBe('2026-11-12T14-03-22Z-2');
});

test('a run into Prism’s Trash is undone, and the Trash goes once empty', async () => {
  const { library, top } = await share([
    entryId('Trips/beach.jpg'),
    entryId('Trips/good.jpg'),
    'loose.jpg',
  ]);
  const photos = PhotoLibrary.open(await realpath(library));
  onTestFinished(() => photos.close());
  const batch = await PrismTrashBatch.open(library, { date: DATE, top });
  const plan = {
    groups: [],
    moves: [{ id: entryId('Trips/good.jpg'), to: '.' }],
    rescued: NO_COUNTS,
    targets: ['Trips', 'loose.jpg'],
    totals: NO_COUNTS,
  };

  const { run, error } = await runTrashPlan(photos, {
    destination: {
      batch: batch.dir,
      keepSaved: () => batch.keepSaved(),
      kind: 'prism',
      put: (file) => batch.put(file),
    },
    onProgress: vi.fn(),
    plan,
  });

  expect(error).toBeUndefined();
  expect(await readdir(library)).toEqual(['good.jpg']);
  expect((await readdir(path.join(batch.dir, 'Photos'))).toSorted()).toEqual([
    'Trips',
    'loose.jpg',
  ]);
  await expect(undoTrashRun(photos, run)).resolves.toEqual({ renamed: [], restored: 3 });
  expect((await readdir(library)).toSorted()).toEqual(['Trips', 'loose.jpg']);
  expect((await readdir(path.join(library, 'Trips'))).toSorted()).toEqual([
    'beach.jpg',
    'good.jpg',
  ]);
  expect(await exists(path.join(top, '.prism-trash'))).toBe(false);
});

test("Prism’s Trash shows in no folder's contents", async () => {
  const { top } = await share(['a.jpg']);
  await mkdir(path.join(top, '.prism-trash'));

  const names = listable(await readdir(top, { withFileTypes: true })).map(({ name }) => name);

  expect(names).toEqual(['Photos']);
});

test('a folder a share is mounted at is the top of its own volume', async () => {
  const { library } = await share(['a.jpg']);
  const top = await volumeTopOf(library);

  await expect(volumeTopOf(top)).resolves.toBe(top);
});

const VIEW = {
  filter: { ...emptyFilter(), rating: ['max2'] },
  search: 'beach',
};

test('a batch remembers what its run was of, by the folder from the top', async () => {
  const { library, top } = await share([entryId('Trips/beach.jpg')]);
  const batch = await PrismTrashBatch.open(library, {
    date: DATE,
    top,
    view: { ...VIEW, folder: path.join(library, 'Trips') },
  });
  await batch.put(path.join(library, 'Trips', 'beach.jpg'));
  await batch.keepSaved();

  await expect(manifestOf(batch)).resolves.toMatchObject({
    view: { ...VIEW, folder: path.join('Photos', 'Trips') },
  });
});

test('batches list newest first, with what their runs were of and how many items they hold', async () => {
  const { library, top } = await share(['a.jpg', 'b.jpg', 'c.jpg']);
  const older = await PrismTrashBatch.open(library, { date: DATE, top });
  await older.put(path.join(library, 'a.jpg'));
  await older.keepSaved();
  const newer = await PrismTrashBatch.open(library, {
    date: new Date('2026-11-13T08:00:00.000Z'),
    top,
    view: { ...VIEW, folder: library },
  });
  await newer.put(path.join(library, 'b.jpg'));
  await newer.put(path.join(library, 'c.jpg'));
  await newer.keepSaved();
  // One whose manifest is gone still lists, so it can be deleted.
  await mkdir(path.join(top, '.prism-trash', '2026-11-01T00-00-00Z'));

  await expect(listBatches(path.join(top, '.prism-trash'))).resolves.toEqual([
    {
      entries: 2,
      id: '2026-11-13T08-00-00Z',
      trashedAt: '2026-11-13T08:00:00.000Z',
      view: { ...VIEW, folder: 'Photos' },
    },
    { entries: 1, id: '2026-11-12T14-03-22Z', trashedAt: DATE.toISOString() },
    { entries: 0, id: '2026-11-01T00-00-00Z', trashedAt: null },
  ]);
});

test('no Trash on the share yet lists no batches', async () => {
  const { top } = await share([]);

  await expect(listBatches(path.join(top, '.prism-trash'))).resolves.toEqual([]);
});

test('what a batch holds counts every depth, but its manifest and the system’s clutter', async () => {
  const { library, top } = await share([
    entryId('Trips/beach.jpg'),
    entryId('Trips/clip.mov'),
    entryId('Trips/notes.txt'),
    entryId('Trips/.DS_Store'),
  ]);
  const batch = await PrismTrashBatch.open(library, { date: DATE, top });
  await batch.put(path.join(library, 'Trips'));
  await batch.keepSaved();

  await expect(batchContents(batch.dir)).resolves.toEqual({
    files: 1,
    // The batch keeps the item's path from the top: Photos, then Trips.
    folders: 2,
    photos: 1,
    size:
      entryId('Trips/beach.jpg').length +
      entryId('Trips/clip.mov').length +
      entryId('Trips/notes.txt').length,
    videos: 1,
  });
});

test('Put Back restores a batch where it came from, beside what took a place, and takes it away', async () => {
  const { library, top } = await share(['a.jpg', entryId('Trips/b.jpg')]);
  const photos = PhotoLibrary.open(await realpath(library));
  onTestFinished(() => photos.close());
  const batch = await PrismTrashBatch.open(library, { date: DATE, top });
  await batch.put(path.join(library, 'a.jpg'));
  await batch.put(path.join(library, 'Trips'));
  await batch.keepSaved();
  await writeFile(path.join(library, 'a.jpg'), 'new');

  await expect(putBackBatch(photos, batch.dir)).resolves.toEqual({
    renamed: ['a (restored).jpg'],
    restored: 2,
  });
  expect((await readdir(library)).toSorted()).toEqual(['Trips', 'a (restored).jpg', 'a.jpg']);
  await expect(readFile(path.join(library, 'Trips', 'b.jpg'), 'utf8')).resolves.toBe(
    entryId('Trips/b.jpg'),
  );
  expect(await exists(path.join(top, '.prism-trash'))).toBe(false);
});

test('Undo of part of a batch leaves the rest listed', async () => {
  const { library, top } = await share(['a.jpg', 'b.jpg']);
  const batch = await PrismTrashBatch.open(library, { date: DATE, top });
  const landed = await batch.put(path.join(library, 'a.jpg'));
  await batch.put(path.join(library, 'b.jpg'));
  await batch.keepSaved();

  await restoreFromBatch(batch.dir, landed, path.join(library, 'a.jpg'));

  await expect(manifestOf(batch)).resolves.toMatchObject({
    items: [{ at: path.join('Photos', 'b.jpg') }],
  });
});
