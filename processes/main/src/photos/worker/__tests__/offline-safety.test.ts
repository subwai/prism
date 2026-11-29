import { entriesIn, folder, listedIn } from '#photos/worker/__tests__/launches';
import { Share, type ShareState } from '#photos/worker/disk/share/share';
import { hasChanged } from '#photos/worker/indexer/write-changed-entries';
import { PhotoLibrary } from '#photos/worker/library/library';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

/** A library of `Trips/a.jpg` and `b.jpg`, read once, whose share is as `share.state` says. */
async function readLibrary() {
  const root = await folder('offline-safety-');
  await mkdir(path.join(root, 'Trips'));
  await writeFile(path.join(root, 'Trips', 'a.jpg'), 'a');
  await writeFile(path.join(root, 'b.jpg'), 'b');
  const share = { state: 'online' as ShareState };
  const library = PhotoLibrary.open(root, {
    share: new Share(() => Promise.resolve({ state: share.state })),
  });
  onTestFinished(() => library.close());
  await library.checkEveryFolder();
  return { library, root, share };
}

test('a folder read while its share is offline waits for it, and removes nothing meanwhile', async () => {
  const { library, root, share } = await readLibrary();
  share.state = 'offline';
  // As an unmounted volume leaves its mount point.
  await rename(root, `${root}-away`);
  await mkdir(root);
  library.forget();
  let settled = false;
  const reading = library.readFolder('.').finally(() => {
    settled = true;
  });
  await expect.poll(() => library.share.state).toBe('offline');
  expect(settled).toBe(false);
  const entries = await listedIn(library, '.');
  const { missing } = await library.folderState('.');
  expect({ ids: entries.map(({ id }) => id), missing }).toEqual({
    ids: ['Trips', 'b.jpg'],
    missing: false,
  });
  // Back, as it was.
  await rm(root, { recursive: true });
  await rename(`${root}-away`, root);
  share.state = 'online';
  await library.share.check();
  await expect(reading).resolves.toMatchObject({ error: null });
  expect((await entriesIn(library, '.')).map(({ id }) => id)).toEqual(['Trips', 'b.jpg']);
});

test("with its share offline, a folder's state and its entry come from the catalog", async () => {
  const { library, root, share } = await readLibrary();
  await library.keepRating('Trips', 3);
  await rename(root, `${root}-away`);
  onTestFinished(() => rename(`${root}-away`, root));
  share.state = 'offline';
  await library.share.check();
  library.forget();
  await expect(library.folderState('.')).resolves.toEqual({
    error: null,
    missing: false,
    read: true,
  });
  await expect(library.listedEntry('Trips')).resolves.toMatchObject({
    id: 'Trips',
    kind: 'directory',
    rating: 3,
  });
  await expect(library.listedEntry('Gone')).resolves.toBeNull();
});

test('a library whose share is offline opens from its catalog, and checks every folder once it is back', async () => {
  const { library, root, share } = await readLibrary();
  await rename(root, `${root}-away`);
  share.state = 'offline';
  await library.share.check();
  library.forget();
  const checked = library.checkEveryFolder();
  await expect(library.folderState('.')).resolves.toMatchObject({ missing: false, read: true });
  expect((await library.listSubfolders(['.'])).folders).toHaveLength(1);
  // What changed meanwhile, the next check finds.
  await rename(`${root}-away`, root);
  await writeFile(path.join(root, 'Trips', 'c.jpg'), 'c');
  share.state = 'online';
  await library.share.check();
  await checked;
  expect((await entriesIn(library, 'Trips')).map(({ id }) => id)).toEqual([
    path.join('Trips', 'a.jpg'),
    path.join('Trips', 'c.jpg'),
  ]);
});

test('a library gone from a share that is there is missing', async () => {
  const { library, root, share } = await readLibrary();
  await rename(root, `${root}-away`);
  onTestFinished(() => rm(`${root}-away`, { force: true, recursive: true }));
  share.state = 'gone';
  library.forget();
  await library.readFolder('.');
  await expect(library.folderState('.')).resolves.toMatchObject({ missing: true });
});

test('a change the watcher saw just before the share went removes nothing', async () => {
  const { library, root, share } = await readLibrary();
  await rm(path.join(root, 'b.jpg'));
  share.state = 'offline';
  const gone = { id: 'b.jpg', parentId: '.' };
  await expect(library.describeChanges([gone])).resolves.toEqual([]);
  expect((await entriesIn(library, '.')).map(({ id }) => id)).toContain('b.jpg');
  share.state = 'online';
  await expect(library.describeChanges([gone])).resolves.toMatchObject([
    { entry: null, id: 'b.jpg' },
  ]);
});

test('an entry listed but not looked at keeps what the catalog knew of it', () => {
  const known = { id: 'a.jpg', inode: '7', kind: 'image' as const, modifiedMs: 1, size: 2 };
  const listed = { id: 'a.jpg', kind: 'image' as const, name: 'a.jpg', parentId: '.' };
  expect(hasChanged(known, listed)).toBe(false);
  expect(hasChanged(known, { ...listed, kind: 'directory' })).toBe(true);
  expect(hasChanged(undefined, listed)).toBe(true);
});
