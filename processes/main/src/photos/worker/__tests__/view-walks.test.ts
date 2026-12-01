import { folder, launch, listed, sizeIn } from '#photos/worker/__tests__/launches';
import type * as ReadFolder from '#photos/worker/disk/read-folder';
import { readFolderTimes } from '#photos/worker/disk/read-folder';
import { PhotoLibrary } from '#photos/worker/library/library';
import { prepareIndex, prepareRatings } from '@prism/catalog';
import { emptyFilter } from '@prism/shared';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

// Each read of a folder's contents and look at its own times, as they are, so the tests see which
// happen.
vi.mock(import('#photos/worker/disk/read-folder'), async (original) => {
  const actual = await original();
  return {
    ...actual,
    readFolder: vi.fn(actual.readFolder),
    readFolderTimes: vi.fn(actual.readFolderTimes),
  };
});

const actual = await vi.importActual<typeof ReadFolder>('#photos/worker/disk/read-folder');

/**
 * Settles once the library next sends the state of a view, `viewId` if given, whose folders are all
 * read.
 */
function viewRead(library: PhotoLibrary, viewId?: string) {
  return new Promise<void>((resolve) => {
    const stop = library.views.onNewVersion((state) => {
      if (!state.loading && (viewId ?? state.viewId) === state.viewId) {
        stop();
        resolve();
      }
    });
  });
}

/**
 * Opens a view of `directoryId`, as the gallery does, or of everything inside it, as the
 * filmstrip does, once its folders are read.
 */
async function view(library: PhotoLibrary, directoryId: string, recursive = false) {
  const read = viewRead(library);
  const { viewId } = await library.views.open({
    descending: false,
    directoryId,
    filter: emptyFilter(),
    recursive,
    search: '',
    show: 'all',
    sort: 'name',
    suggesting: false,
  });
  await read;
  return viewId;
}

test('a view of every folder reads only those that changed, and a refresh reads them all', async () => {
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
  const everything = await view(again, '.', true);
  // Its own folder is on show, so it is read in full.
  expect(listed()).toEqual(['.', 'Trips/Beach']);
  // As is a folder the window opens.
  await view(again, 'Trips');
  expect(listed()).toEqual(['Trips']);
  expect(await sizeIn(again, 'Trips/a.jpg')).toBe(6);

  await writeFile(path.join(root, 'Trips', 'a.jpg'), 'longer still');
  const refreshed = viewRead(again, everything);
  again.forget();
  await refreshed;
  expect(listed()).toEqual(['.', 'Trips', 'Trips/Beach']);
  expect(await sizeIn(again, 'Trips/a.jpg')).toBe(12);
});

test("a view opened after a launch's check looks at no folder's times again", async () => {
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
  await view(again, 'Trips', true);
  // Only its own folder, which is on show, is read.
  expect(listed()).toEqual(['Trips']);
  expect(readFolderTimes).not.toHaveBeenCalled();
});

test("a view opened during a full read looks up no folder's times, and reads each folder once", async () => {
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
  await Promise.all([again.readEveryFolder(), view(again, '.', true)]);
  expect(readFolderTimes).not.toHaveBeenCalled();
  expect(listed()).toEqual(['.', 'Album', 'Trips', 'Trips/Beach']);
});

test('a view looks again at the times of folders found unchanged over ten minutes ago', async () => {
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
  const early = await view(library, 'Trips', true);
  expect(readFolderTimes).not.toHaveBeenCalled();
  await library.views.close(early);

  clock.nowMs += 2 * 60 * 1000;
  await view(library, 'Trips', true);
  expect(vi.mocked(readFolderTimes).mock.calls.map(([, id]) => id)).toEqual(['Trips/Beach']);
});

test('a view opened right after a slow check looks nothing up, as the ten minutes count from its end', async () => {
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

  const early = await view(library, 'Trips', true);
  expect(readFolderTimes).not.toHaveBeenCalled();
  await library.views.close(early);

  clock.nowMs += 11 * 60 * 1000;
  await view(library, 'Trips', true);
  expect(vi.mocked(readFolderTimes).mock.calls.map(([, id]) => id)).toEqual(['Trips/Beach']);
});
