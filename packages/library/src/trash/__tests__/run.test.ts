import { restoredName } from '#disk/put-at-free-path';
import { entryId } from '#library/__tests__/entry-id';
import { PhotoLibrary } from '#library/library';
import { deleteForGood, SYSTEM_TRASH } from '#trash/destination';
import { runTrashPlan } from '#trash/run';
import { undoTrashRun } from '#trash/undo';
import type { TrashPlan } from '@prism/shared';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

const NO_COUNTS = { files: 0, folders: 0, photos: 0, size: 0, videos: 0 };

/** A library of `files`, by ID, each holding its own name. */
async function library(files: string[]) {
  const root = await mkdtemp(path.join(tmpdir(), 'photo-trash-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  if (process.platform === 'linux') {
    // The home Trash, here, rather than the one of whoever runs the tests.
    vi.stubEnv('XDG_DATA_HOME', path.join(root, '.data'));
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
  }
  for (const file of files) {
    await mkdir(path.join(root, path.dirname(file)), { recursive: true });
    await writeFile(path.join(root, file), file);
  }
  const opened = PhotoLibrary.open(await realpath(root));
  onTestFinished(() => opened.close());
  return opened;
}

function plan(moves: TrashPlan['moves'], targets: string[]): TrashPlan {
  return { groups: [], moves, rescued: NO_COUNTS, targets, totals: NO_COUNTS };
}

/** Runs `of`, and puts back what it moved once the test is done, whatever the test did. */
async function run(photos: PhotoLibrary, of: TrashPlan) {
  const onProgress = vi.fn();
  const outcome = await runTrashPlan(photos, {
    destination: SYSTEM_TRASH,
    onProgress,
    plan: of,
  });
  onTestFinished(async () => {
    await undoTrashRun(photos, outcome.run);
  });
  return { ...outcome, onProgress };
}

/** Every file under the library's folder, by ID. */
async function filesOf(photos: PhotoLibrary) {
  const found = await readdir(photos.root, { recursive: true, withFileTypes: true });
  return found
    .filter((entry) => entry.isFile() && !entry.parentPath.includes('.data'))
    .map((entry) => path.relative(photos.root, path.join(entry.parentPath, entry.name)))
    .toSorted();
}

test('rescues move out first, then the rest goes to the Trash, and Undo puts it all back', async () => {
  const photos = await library([
    entryId('Trips/bad.jpg'),
    entryId('Trips/good.jpg'),
    entryId('Trips/good.xmp'),
    'loose.jpg',
  ]);
  const ran = await run(
    photos,
    plan(
      [
        { id: entryId('Trips/good.jpg'), to: '.' },
        { id: entryId('Trips/good.xmp'), to: '.' },
      ],
      ['Trips', 'loose.jpg'],
    ),
  );

  expect(ran.error).toBeUndefined();
  expect(await filesOf(photos)).toEqual(['good.jpg', 'good.xmp']);
  expect(ran.run.moved).toEqual([
    { from: entryId('Trips/good.jpg'), to: 'good.jpg' },
    { from: entryId('Trips/good.xmp'), to: 'good.xmp' },
  ]);
  expect(ran.onProgress.mock.calls).toEqual([[{ done: 1, total: 2 }], [{ done: 2, total: 2 }]]);
  const [trip] = ran.run.trashed;
  await expect(readFile(path.join(trip?.landed ?? '', 'bad.jpg'), 'utf8')).resolves.toBe(
    entryId('Trips/bad.jpg'),
  );

  await expect(undoTrashRun(photos, ran.run)).resolves.toEqual({ renamed: [], restored: 4 });
  expect(await filesOf(photos)).toEqual([
    entryId('Trips/bad.jpg'),
    entryId('Trips/good.jpg'),
    entryId('Trips/good.xmp'),
    'loose.jpg',
  ]);
});

test('entries gone since the plan was made are left out', async () => {
  const photos = await library(['a.jpg']);
  const ran = await run(photos, plan([{ id: 'moved.jpg', to: '.' }], ['gone.jpg', 'a.jpg']));

  expect(ran).toMatchObject({ run: { moved: [] }, skipped: 2 });
  expect(ran.run.trashed.map(({ id }) => id)).toEqual(['a.jpg']);
  expect(ran.error).toBeUndefined();
});

test('a rescue that can’t move out stops the run before anything goes', async () => {
  const photos = await library([entryId('Trips/good.jpg'), 'good.jpg']);
  const ran = await run(photos, plan([{ id: entryId('Trips/good.jpg'), to: '.' }], ['Trips']));

  expect(ran.error).toBe('Couldn’t move “good.jpg” out: “good.jpg” is in the top folder already.');
  expect(ran.run).toEqual({ batch: null, moved: [], trashed: [] });
  expect(await filesOf(photos)).toEqual([entryId('Trips/good.jpg'), 'good.jpg']);
});

test('Undo puts an entry back beside one that took its place', async () => {
  const photos = await library(['beach.jpg']);
  const ran = await run(photos, plan([], ['beach.jpg']));
  await writeFile(path.join(photos.root, 'beach.jpg'), 'new');

  await expect(undoTrashRun(photos, ran.run)).resolves.toEqual({
    renamed: ['beach (restored).jpg'],
    restored: 1,
  });
  await expect(readFile(path.join(photos.root, 'beach (restored).jpg'), 'utf8')).resolves.toBe(
    'beach.jpg',
  );
  await expect(readFile(path.join(photos.root, 'beach.jpg'), 'utf8')).resolves.toBe('new');
});

test('deleting for good takes what goes, folders whole, after the rescues', async () => {
  const photos = await library([
    entryId('Trips/bad.jpg'),
    entryId('Trips/good.jpg'),
    entryId('Trips/deep/a.jpg'),
    'loose.jpg',
  ]);

  const { error, run: deleted } = await runTrashPlan(photos, {
    destination: await deleteForGood(photos.root),
    onProgress: vi.fn(),
    plan: plan([{ id: entryId('Trips/good.jpg'), to: '.' }], ['Trips', 'loose.jpg']),
  });

  expect(error).toBeUndefined();
  expect(deleted).toMatchObject({
    batch: null,
    moved: [{ from: entryId('Trips/good.jpg'), to: 'good.jpg' }],
  });
  expect(await filesOf(photos)).toEqual(['good.jpg']);
});

test('restored names keep the extension, and count up', () => {
  expect(restoredName('beach.jpg', 1)).toBe('beach (restored).jpg');
  expect(restoredName('beach.jpg', 2)).toBe('beach (restored 2).jpg');
  expect(restoredName('Trips', 1)).toBe('Trips (restored)');
  expect(restoredName('.hidden', 1)).toBe('.hidden (restored)');
});
