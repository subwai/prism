import { walkFolders } from '#photos/worker/indexer/folder-walk';
import type { FolderRead } from '#photos/worker/indexer/index-run';
import { expect, test } from 'vitest';

/** A read that found `subfolders`. */
function readWith(subfolders: string[] = []): FolderRead {
  return { error: null, errors: [], missing: false, subfolders };
}

/**
 * A catalog of `folders` that another read fills in as the walk goes, and a walk over it that
 * skips every folder in `skipped`, as one already read.
 */
function walkOver({
  catalog,
  skipped,
  subfoldersOf = {},
  recursive = true,
}: {
  catalog: string[];
  skipped: Set<string>;
  subfoldersOf?: Record<string, string[]>;
  recursive?: boolean;
}) {
  const read: string[] = [];
  const found: Record<string, string> = {};
  const progress: [number, number][] = [];
  let lists = 0;
  const done = walkFolders({
    listKnownFolders: () => {
      lists += 1;
      return Promise.resolve([...catalog]);
    },
    onProgress: (looked, all) => progress.push([looked, all]),
    onRead: () => null,
    read: (folder, how) => {
      found[folder] = how;
      if (skipped.has(folder)) {
        return Promise.resolve(readWith());
      }
      read.push(folder);
      return Promise.resolve(readWith(subfoldersOf[folder]));
    },
    scope: { directoryId: '.', recursive },
    signal: new AbortController().signal,
  });
  return { done, found, lists: () => lists, progress, read };
}

test('a walk takes the subfolders of folders it skips from one more list of the catalog', async () => {
  // Another read read `Trips` and wrote `Trips/Beach` after the walk listed the catalog.
  const catalog = ['Trips'];
  const walk = walkOver({ catalog, skipped: new Set(['.', 'Trips']) });
  catalog.push('Trips/Beach');
  await walk.done;
  expect(walk.read).toEqual(['Trips/Beach']);
  expect(walk.found).toEqual({ '.': 'own', Trips: 'known', 'Trips/Beach': 'listed' });
  // Once as it began, once more for `Trips/Beach`, and a last time that found nothing new.
  expect(walk.lists()).toBe(3);
  expect(walk.progress.at(-1)).toEqual([3, 3]);
});

test('a walk reads each folder once, however it found it', async () => {
  const walk = walkOver({
    catalog: ['Trips', 'Trips/Beach'],
    skipped: new Set(),
    subfoldersOf: { '.': ['Trips'], Trips: ['Trips/Beach', 'Trips/Snow'] },
  });
  await walk.done;
  expect(walk.read.toSorted()).toEqual(['.', 'Trips', 'Trips/Beach', 'Trips/Snow']);
  expect(walk.lists()).toBe(2);
  expect(walk.progress.at(-1)).toEqual([4, 4]);
});

test('a walk of one folder never lists the catalog', async () => {
  const walk = walkOver({
    catalog: ['Trips'],
    recursive: false,
    skipped: new Set(),
    subfoldersOf: { '.': ['Trips'] },
  });
  await walk.done;
  expect(walk.read).toEqual(['.']);
  expect(walk.lists()).toBe(0);
});
