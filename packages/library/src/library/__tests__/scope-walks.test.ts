import type * as ReadFolder from '#disk/read-folder';
import { readFolderTimes } from '#disk/read-folder';
import { entryId } from '#library/__tests__/entry-id';
import { folder, launch, listed, sizeIn } from '#library/__tests__/launches';
import { PhotoLibrary } from '#library/library';
import { prepareIndex, prepareRatings } from '@prism/catalog';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

// Each read of a folder's contents and look at its own times, as they are, so the tests see which
// happen.
vi.mock(import('#disk/read-folder'), async (original) => {
  const actual = await original();
  return {
    ...actual,
    readFolder: vi.fn(actual.readFolder),
    readFolderTimes: vi.fn(actual.readFolderTimes),
  };
});

const actual = await vi.importActual<typeof ReadFolder>('#disk/read-folder');

/** Reads `directoryId`, or everything inside it, as opening a view of that scope does. */
async function indexScope(
  library: PhotoLibrary,
  directoryId: string,
  recursive = false,
  fullRead = false,
) {
  await library.indexer.index({ directoryId, recursive }, library.signal, { fullRead }).done;
}

test('a walk of every folder reads only those that changed, and a full read reads them all', async () => {
  const root = await folder('unchanged-');
  const catalog = await folder('unchanged-catalog-');
  await mkdir(path.join(root, 'Trips', 'Beach'), { recursive: true });
  await writeFile(path.join(root, 'Trips', 'a.jpg'), 'a');
  const first = launch(root, catalog);
  await first.checkEveryFolder();
  await first.close();

  await writeFile(path.join(root, 'Trips', 'a.jpg'), 'longer');
  await writeFile(path.join(root, 'Trips', 'Beach', 'b.jpg'), '');
  listed();
  const again = launch(root, catalog);
  await indexScope(again, '.', true);
  // Its own folder is on show, so it is read in full.
  expect(listed()).toEqual(['.', entryId('Trips/Beach')]);
  // As is a folder the window opens.
  await indexScope(again, 'Trips');
  expect(listed()).toEqual(['Trips']);
  expect(await sizeIn(again, entryId('Trips/a.jpg'))).toBe(6);

  await writeFile(path.join(root, 'Trips', 'a.jpg'), 'longer still');
  again.forget();
  await indexScope(again, '.', true, true);
  expect(listed()).toEqual(['.', 'Trips', entryId('Trips/Beach')]);
  expect(await sizeIn(again, entryId('Trips/a.jpg'))).toBe(12);
});

test("a scope walk opened after a launch's check looks at no folder's times again", async () => {
  const root = await folder('unchanged-');
  const catalog = await folder('unchanged-catalog-');
  await mkdir(path.join(root, 'Trips', 'Beach'), { recursive: true });
  const first = launch(root, catalog);
  await first.checkEveryFolder();
  await first.close();

  const again = launch(root, catalog);
  await again.checkEveryFolder();
  listed();
  vi.mocked(readFolderTimes).mockClear();
  await indexScope(again, 'Trips', true);
  // Only its own folder, which is on show, is read.
  expect(listed()).toEqual(['Trips']);
  expect(readFolderTimes).not.toHaveBeenCalled();
});

test("a scope walk during a full read looks up no folder's times, and reads each folder once", async () => {
  const root = await folder('unchanged-');
  const catalog = await folder('unchanged-catalog-');
  await mkdir(path.join(root, 'Trips', 'Beach'), { recursive: true });
  await mkdir(path.join(root, 'Album'));
  const first = launch(root, catalog);
  await first.checkEveryFolder();
  await first.close();

  const again = launch(root, catalog);
  await again.checkEveryFolder();
  listed();
  vi.mocked(readFolderTimes).mockClear();
  await Promise.all([again.readEveryFolder(), indexScope(again, '.', true)]);
  expect(readFolderTimes).not.toHaveBeenCalled();
  expect(listed()).toEqual(['.', 'Album', 'Trips', entryId('Trips/Beach')]);
});

test('a scope walk looks again at the times of folders found unchanged over ten minutes ago', async () => {
  const root = await folder('unchanged-');
  const catalog = await folder('unchanged-catalog-');
  await mkdir(path.join(root, 'Trips', 'Beach'), { recursive: true });
  const first = launch(root, catalog);
  await first.checkEveryFolder();
  await first.close();

  // The next launch's check finds every folder unchanged.
  const clock = { nowMs: Date.now() };
  const files = {
    index: prepareIndex(path.join(catalog, 'index.db')),
    ratings: prepareRatings(path.join(catalog, 'ratings.db')),
  };
  const library = PhotoLibrary.open(root, { files, now: () => clock.nowMs });
  onTestFinished(() => library.close());
  await library.checkEveryFolder();
  vi.mocked(readFolderTimes).mockClear();

  clock.nowMs += 9 * 60 * 1000;
  await indexScope(library, 'Trips', true);
  expect(readFolderTimes).not.toHaveBeenCalled();

  clock.nowMs += 2 * 60 * 1000;
  await indexScope(library, 'Trips', true);
  expect(vi.mocked(readFolderTimes).mock.calls.map(([, id]) => id)).toEqual([
    entryId('Trips/Beach'),
  ]);
});

test('a scope walk right after a slow check looks nothing up, as the ten minutes count from its end', async () => {
  const root = await folder('unchanged-');
  const catalog = await folder('unchanged-catalog-');
  await mkdir(path.join(root, 'Trips', 'Beach'), { recursive: true });
  const first = launch(root, catalog);
  await first.checkEveryFolder();
  await first.close();

  // A slow share: each look at a folder's times takes twenty minutes.
  const clock = { nowMs: Date.now() };
  const files = {
    index: prepareIndex(path.join(catalog, 'index.db')),
    ratings: prepareRatings(path.join(catalog, 'ratings.db')),
  };
  const library = PhotoLibrary.open(root, { files, now: () => clock.nowMs });
  onTestFinished(() => library.close());
  vi.mocked(readFolderTimes).mockImplementation((at, id) => {
    clock.nowMs += 20 * 60 * 1000;
    return actual.readFolderTimes(at, id);
  });
  onTestFinished(() => {
    vi.mocked(readFolderTimes).mockImplementation(actual.readFolderTimes);
  });
  await library.checkEveryFolder();
  vi.mocked(readFolderTimes).mockClear();

  await indexScope(library, 'Trips', true);
  expect(readFolderTimes).not.toHaveBeenCalled();

  clock.nowMs += 11 * 60 * 1000;
  await indexScope(library, 'Trips', true);
  expect(vi.mocked(readFolderTimes).mock.calls.map(([, id]) => id)).toEqual([
    entryId('Trips/Beach'),
  ]);
});
