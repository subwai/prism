import { entryId } from '#library/__tests__/entry-id';
import { listedIn } from '#library/__tests__/launches';
import { PhotoLibrary } from '#library/library';
import { Catalog, prepareIndex, prepareRatings } from '@prism/catalog';
import { treeListingFromText } from '@prism/shared';
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

async function folder(prefix: string) {
  const made = await mkdtemp(path.join(tmpdir(), prefix));
  onTestFinished(() => rm(made, { force: true, recursive: true }));
  return realpath(made);
}

/** Opens the library at `root` on the catalog kept in `catalog`, as each launch does. */
function launch(root: string, catalog: string) {
  const library = PhotoLibrary.open(root, {
    files: {
      index: prepareIndex(path.join(catalog, 'index.db')),
      ratings: prepareRatings(path.join(catalog, 'ratings.db')),
    },
  });
  onTestFinished(() => library.close());
  return library;
}

async function folderIds(library: PhotoLibrary) {
  const { folders } = treeListingFromText(await library.listWholeTree());
  return folders.flatMap(([, subfolders]) => subfolders.map(([id]) => id)).toSorted();
}

test('each launch reads every folder once, so the catalog learns what changed meanwhile', async () => {
  const root = await folder('every-folder-');
  const catalog = await folder('every-folder-catalog-');
  await mkdir(path.join(root, 'Trips', 'Beach'), { recursive: true });
  await mkdir(path.join(root, 'Album'));
  const first = launch(root, catalog);
  await first.checkEveryFolder();
  expect(await folderIds(first)).toEqual(['Album', 'Trips', entryId('Trips/Beach')]);
  await first.close();

  // While the app was closed, a folder went and others came, deep inside one known.
  await rm(path.join(root, 'Trips', 'Beach'), { recursive: true });
  await mkdir(path.join(root, 'Album', 'Kids', 'Party'), { recursive: true });
  await writeFile(path.join(root, 'Album', 'Kids', 'Party', 'a.jpg'), '');
  const again = launch(root, catalog);
  // The catalog shows what it had at once.
  expect(await folderIds(again)).toEqual(['Album', 'Trips', entryId('Trips/Beach')]);
  await again.checkEveryFolder();
  expect(await folderIds(again)).toEqual([
    'Album',
    entryId('Album/Kids'),
    entryId('Album/Kids/Party'),
    'Trips',
  ]);
  await expect(again.folderState(entryId('Album/Kids/Party'))).resolves.toMatchObject({
    read: true,
  });
});

test('a library whose folder is gone opens from its catalog, and reads nothing inside it', async () => {
  const root = await folder('every-folder-');
  const catalog = await folder('every-folder-catalog-');
  await mkdir(path.join(root, 'Trips', 'Beach'), { recursive: true });
  const first = launch(root, catalog);
  await first.checkEveryFolder();
  await first.close();

  // As a share that is offline, or a folder moved away.
  await rename(root, `${root}-away`);
  onTestFinished(() => rm(`${root}-away`, { force: true, recursive: true }));
  const again = launch(root, catalog);
  const changedFolders: string[] = [];
  again.onFoldersChanged(({ folders }) => changedFolders.push(...folders));
  await again.checkEveryFolder();
  await expect.poll(() => changedFolders).toEqual(['.']);
  await expect(again.folderState('.')).resolves.toMatchObject({ missing: true });
  expect(await folderIds(again)).toEqual(['Trips', entryId('Trips/Beach')]);
});

test('the first walk reads everything inside a folder the window read before it got there', async () => {
  const root = await folder('every-folder-');
  await mkdir(path.join(root, 'Album', 'Kids', 'Party'), { recursive: true });
  await writeFile(path.join(root, 'Album', 'Kids', 'Party', 'a.jpg'), '');
  const files = { index: ':memory:', ratings: ':memory:' };
  const library = PhotoLibrary.open(root, {
    connect: (opened, at) => {
      const catalog = Catalog.inProcess(opened, at);
      // Typed loosely, as a stand-in for every method of `call` at once.
      const call = catalog.call.bind(catalog) as (...args: unknown[]) => Promise<unknown>;
      // The window reads a folder once the walk has asked the empty catalog what it holds.
      vi.spyOn(catalog, 'call').mockImplementation((async (...args: unknown[]) => {
        const answer = await call(...args);
        if (args[0] === 'lastReadsToWalk') {
          await library.readFolder('Album');
        }
        return answer;
      }) as typeof catalog.call);
      return catalog;
    },
    files,
  });
  onTestFinished(() => library.close());
  await library.checkEveryFolder();
  expect(await folderIds(library)).toEqual([
    'Album',
    entryId('Album/Kids'),
    entryId('Album/Kids/Party'),
  ]);
  await expect(library.folderState(entryId('Album/Kids/Party'))).resolves.toMatchObject({
    read: true,
  });
  expect(await listedIn(library, entryId('Album/Kids/Party'))).toEqual([
    expect.objectContaining({ id: entryId('Album/Kids/Party/a.jpg') }),
  ]);
});

test('a launch’s check asks the catalog nothing for each folder it walks', async () => {
  const root = await folder('every-folder-');
  const catalog = await folder('every-folder-catalog-');
  await mkdir(path.join(root, 'Trips', 'Beach'), { recursive: true });
  await mkdir(path.join(root, 'Album', 'Kids'), { recursive: true });
  const first = launch(root, catalog);
  await first.checkEveryFolder();
  await first.close();

  const calls: string[] = [];
  const again = PhotoLibrary.open(root, {
    connect: (opened, at) => {
      const connected = Catalog.inProcess(opened, at);
      const call = connected.call.bind(connected) as (...args: unknown[]) => Promise<unknown>;
      vi.spyOn(connected, 'call').mockImplementation(((...args: unknown[]) => {
        calls.push(String(args[0]));
        return call(...args);
      }) as typeof connected.call);
      return connected;
    },
    files: {
      index: prepareIndex(path.join(catalog, 'index.db')),
      ratings: prepareRatings(path.join(catalog, 'ratings.db')),
    },
  });
  onTestFinished(() => again.close());
  await again.checkEveryFolder();
  // Only the library's own folder is read, as no other changed. The list of folders to walk
  // carries what the catalog kept of each, and is asked for once more as the walk ends.
  expect(calls.filter((method) => method !== 'photosToRead').toSorted()).toEqual([
    'folderBeforeRead',
    'fullReads',
    'lastReadsToWalk',
    'lastReadsToWalk',
  ]);
});

/** Every value of whether work waits for a launch's check, as `library`'s activity changed. */
function launchCheckHolds(library: PhotoLibrary) {
  const holds: boolean[] = [];
  const stop = library.activity.onChange(() =>
    holds.push(library.activity.current().waitingForLaunchCheck),
  );
  onTestFinished(stop);
  return holds;
}

test('a launch’s check goes ahead of photos’ details until it ends, but a full read does not', async () => {
  const root = await folder('every-folder-');
  const catalog = await folder('every-folder-catalog-');
  await mkdir(path.join(root, 'Album'));
  // The first launch reads every folder in full, as none was read before.
  const first = launch(root, catalog);
  const duringFullRead = launchCheckHolds(first);
  await first.checkEveryFolder();
  expect(duringFullRead).not.toContain(true);
  await first.close();

  const again = launch(root, catalog);
  const duringCheck = launchCheckHolds(again);
  await again.checkEveryFolder();
  expect(duringCheck).toContain(true);
  expect(again.activity.current().waitingForLaunchCheck).toBe(false);
});
