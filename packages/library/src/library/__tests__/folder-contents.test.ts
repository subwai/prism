import { listedIn } from '#library/__tests__/launches';
import { PhotoLibrary } from '#library/library';
import { LIMITS } from '#scheduler/limits';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { expect, onTestFinished, test } from 'vitest';

async function openLibrary() {
  const made = await mkdtemp(path.join(tmpdir(), 'folder-contents-'));
  const root = await realpath(made);
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const library = PhotoLibrary.open(root);
  onTestFinished(() => library.close());
  const changedFolders: string[] = [];
  library.onFoldersChanged(({ folders }) => changedFolders.push(...folders));
  return { changedFolders, library, root };
}

test("a folder's contents come from the catalog at once, and the window is sent the folder once the read lands", async () => {
  const { library, changedFolders, root } = await openLibrary();
  await mkdir(path.join(root, 'Trips'));
  await writeFile(path.join(root, 'a.jpg'), '');
  // Every read of a folder the window could wait for is taken.
  const busy = Promise.withResolvers<null>();
  for (let index = 0; index < LIMITS.folder.visible; index += 1) {
    library.scheduler
      .run(
        'folder',
        `busy ${index}`,
        () => 'visible',
        () => busy.promise,
      )
      .catch(() => null);
  }
  await expect(library.folderState('.')).resolves.toEqual({
    error: null,
    missing: false,
    read: false,
  });
  expect(changedFolders).toEqual([]);
  busy.resolve(null);
  await library.readFolder('.');
  await expect.poll(() => changedFolders, { interval: 5 }).toContain('.');
  await expect(library.folderState('.')).resolves.toMatchObject({ error: null, read: true });
  expect((await listedIn(library, '.')).map((entry) => entry.id)).toEqual(['Trips', 'a.jpg']);
});

test('a folder that cannot be read says why once the read finds out, and is reported', async () => {
  const { library, changedFolders } = await openLibrary();
  await expect(library.folderState('gone')).resolves.toMatchObject({ error: null, read: false });
  await library.readFolder('gone');
  await expect.poll(() => changedFolders, { interval: 5 }).toEqual(['gone']);
  await expect(library.folderState('gone')).resolves.toMatchObject({
    error: expect.stringMatching(/ENOENT/u),
    missing: true,
  });
});

test('a folder that cannot be read is reported once, and not read again until asked anew', async () => {
  const { library, changedFolders } = await openLibrary();
  const reads = () => changedFolders.filter((id) => id === 'gone').length;
  await library.readFolder('gone');
  await expect.poll(reads, { interval: 5 }).toBe(1);
  // As the window lists it again on hearing of it, which must not read it again.
  for (let again = 0; again < 3; again += 1) {
    await library.folderState('gone');
  }
  // A view of it reads it again, and failing as before changes nothing to tell.
  await library.readFolder('gone');
  await setImmediate();
  expect(reads()).toBe(1);
  // Once forgotten, as a refresh or a change does, listing it reads it again.
  library.forget(['gone']);
  await library.folderState('gone');
  await expect.poll(reads, { interval: 5 }).toBe(2);
});

test('a rewritten file is in the catalog, with its new rating, once it is stored', async () => {
  const { library, root } = await openLibrary();
  await writeFile(path.join(root, 'a.jpg'), 'a');
  await library.readFolder('.');
  const entry = await library.entryAt('a.jpg', '.');
  if (!entry) {
    throw new Error('The photo was not found.');
  }
  await library.storeRewrite(
    entry,
    { mtimeMs: 1000, size: 1 },
    { exif: { rating: 4 }, id: 'a.jpg', modifiedMs: 1000, size: 1 },
  );
  // Whoever hears of the rating reads the row next, so the catalog must have written it by now.
  expect(library.catalog.activity().unsavedEntries).toBe(0);
});
