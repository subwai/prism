import { subfoldersIn } from '#data/tree/tree-state';
import { changed, child, fixture, removed, sendUpdate } from './fixtures.ts';
import { treeListingOf } from './tree-listings.ts';
import { type PhotoEntry, type SerializedTreeListing, treeListingToText } from '@prism/shared';
import { expect, test, vi } from 'vitest';

const trips: PhotoEntry = { ...child, id: 'Trips', name: 'Trips' };
const beach: PhotoEntry = {
  id: 'Trips/Beach',
  kind: 'directory',
  name: 'Beach',
  parentId: 'Trips',
};

test('the tree reads every folder once a session, with the folders it had open', async () => {
  const { api, library } = fixture([trips, beach]);
  api.openedFolders.mockResolvedValue([['Trips', true]]);
  await Promise.all([library.tree.readOnce(), library.tree.readOnce()]);
  expect(api.listWholeTree).toHaveBeenCalledOnce();
  const state = library.tree.getSnapshot();
  expect(subfoldersIn(state, '.').map((folder) => folder.id)).toEqual(['Trips']);
  expect(subfoldersIn(state, 'Trips')).toEqual([beach]);
  expect(state.opened).toEqual(new Map([['Trips', true]]));
});

test('the tree remembers the folders it has open once they stop changing, or the window goes', async () => {
  vi.useFakeTimers();
  try {
    const { api, library } = fixture([trips, beach]);
    await library.tree.readOnce();
    library.tree.setOpened(new Map([['Trips', true]]));
    library.tree.setOpened(new Map([['Trips/Beach', true]]));
    expect(library.tree.getSnapshot().opened).toEqual(new Map([['Trips/Beach', true]]));
    expect(api.rememberOpenedFolders).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(api.rememberOpenedFolders).toHaveBeenCalledExactlyOnceWith('test', [
      ['Trips/Beach', true],
    ]);
    // As the window goes away, what is still to remember is sent at once, and only once.
    library.tree.setOpened(new Map());
    library.tree.saveOpenedFoldersNow();
    expect(api.rememberOpenedFolders).toHaveBeenLastCalledWith('test', []);
    library.tree.saveOpenedFoldersNow();
    await vi.runAllTimersAsync();
    expect(api.rememberOpenedFolders).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

test("changes to folders' contents read the folders in them again, and rewrites do not", async () => {
  const { api, library } = fixture([trips, beach]);
  await library.tree.readOnce();
  const photo: PhotoEntry = { id: 'Trips/a.jpg', kind: 'image', name: 'a.jpg', parentId: 'Trips' };
  const rewrite = changed(photo, { contentChanged: true, folderContentsChanged: false });
  await library.applyChanges({ changed: [rewrite], everything: false }).read;
  expect(api.listSubfolders).not.toHaveBeenCalled();
  api.listSubfolders.mockResolvedValueOnce(treeListingOf([]));
  await library.applyChanges({
    changed: [removed(beach), removed(photo)],
    everything: false,
  }).read;
  expect(api.listSubfolders).toHaveBeenLastCalledWith(['Trips']);
  expect(subfoldersIn(library.tree.getSnapshot(), 'Trips')).toEqual([]);
});

test('folders the worker found changed are read again, and a refresh reads them all', async () => {
  const { api, library } = fixture([trips, beach]);
  await library.tree.readOnce();
  sendUpdate(api, { changes: null, folders: ['Trips', 'Trips'], views: [] });
  await expect.poll(() => api.listSubfolders, { interval: 1 }).toHaveBeenLastCalledWith(['Trips']);
  await library.refresh();
  // Every folder, rather than some.
  expect(api.listWholeTree).toHaveBeenCalledTimes(2);
});

test('folders whose tiles changed are read again in place', async () => {
  const { api, library } = fixture([trips, beach]);
  await library.tree.readOnce();
  api.listFoldersById.mockResolvedValueOnce(
    treeListingOf(
      [
        ['Trips/Beach', 'Trips', 'Beach', [true, false, -1, true]],
        // One the tree has yet to hear of comes with its folder's subfolders instead.
        ['Trips/Cove', 'Trips', 'Cove', [false, false, -1, false]],
      ],
      { root: [true, true, -1, true] },
    ),
  );
  sendUpdate(api, { changes: null, tiles: ['Trips/Beach'], views: [] });
  await expect
    .poll(() => subfoldersIn(library.tree.getSnapshot(), 'Trips'), { interval: 1 })
    .toEqual([
      {
        ...beach,
        summary: expect.objectContaining({
          covers: [],
          hasEntries: true,
          hasSubfolders: false,
          read: true,
        }),
      },
    ]);
  expect(api.listFoldersById).toHaveBeenCalledWith(['Trips/Beach']);
  expect(api.listSubfolders).not.toHaveBeenCalled();
  expect(library.tree.getSnapshot().root).toMatchObject({ hasEntries: true, read: true });
});

test('tiles read while the subfolders they belong to were read land on those subfolders', async () => {
  const { api, library } = fixture([trips]);
  api.listWholeTree.mockResolvedValueOnce(treeListingToText(treeListingOf([])));
  await library.tree.readOnce();
  const unread = treeListingOf([['Trips', '.', 'Trips', [false, false, -1, false]]]);
  const read = treeListingOf([['Trips', '.', 'Trips', [true, false, -1, true]]], {
    root: [true, true, -1, true],
  });
  // The tiles answer last, once the subfolders read meanwhile put Trips in the tree.
  const tiles = Promise.withResolvers<SerializedTreeListing>();
  api.listSubfolders.mockResolvedValueOnce(unread);
  api.listFoldersById.mockReturnValueOnce(tiles.promise);
  sendUpdate(api, {
    changes: null,
    folders: ['.'],
    tiles: ['Trips'],
    views: [],
  });
  await expect
    .poll(() => subfoldersIn(library.tree.getSnapshot(), '.').map((folder) => folder.id), {
      interval: 1,
    })
    .toEqual(['Trips']);
  tiles.resolve(read);
  await expect
    .poll(() => subfoldersIn(library.tree.getSnapshot(), '.')[0]?.summary, { interval: 1 })
    .toMatchObject({ covers: [], hasEntries: true, hasSubfolders: false, read: true });
});

test('a large refresh reads its folders in calls of 64 and lands complete, in one change', async () => {
  const folders = Array.from({ length: 150 }, (_folder, index): PhotoEntry => ({
    ...child,
    id: `F${index}`,
    name: `F${index}`,
    parentId: '.',
  }));
  const { api, library } = fixture([trips, ...folders]);
  await library.tree.readOnce();
  const untouched = subfoldersIn(library.tree.getSnapshot(), '.').find(({ id }) => id === 'Trips');
  api.listFoldersById.mockImplementation((ids) =>
    Promise.resolve(
      treeListingOf(ids.map((id) => [id, '.', id, [true, false, -1, true]] as const)),
    ),
  );
  const changes = vi.fn();
  library.tree.subscribe(changes);
  await library.tree.refreshFolderTiles(folders.map(({ id }) => id));
  expect(api.listFoldersById.mock.calls.map(([ids]) => ids.length)).toEqual([64, 64, 22]);
  expect(changes).toHaveBeenCalledOnce();
  const shown = subfoldersIn(library.tree.getSnapshot(), '.');
  expect(shown.filter(({ summary }) => summary?.read)).toHaveLength(150);
  // A folder the refresh did not name keeps the very same tile.
  expect(shown.find(({ id }) => id === 'Trips')).toBe(untouched);
  await library.tree.rereadSubfolders(folders.map(({ id }) => id));
  expect(api.listSubfolders.mock.calls.map(([ids]) => ids.length)).toEqual([64, 64, 22]);
});

test('folders read again while the whole tree is read at launch keep the whole tree', async () => {
  const { api, library } = fixture([trips, beach]);
  // The worker reports a changed folder before the window's first read of every folder is in,
  // and that folder's subfolders answer only after it.
  const wholeTree = Promise.withResolvers<string>();
  const subfolders = Promise.withResolvers<SerializedTreeListing>();
  const fullText = await api.listWholeTree();
  api.listWholeTree.mockReturnValueOnce(wholeTree.promise);
  api.listSubfolders.mockReturnValueOnce(subfolders.promise);
  const reading = library.tree.readOnce();
  sendUpdate(api, { changes: null, folders: ['Trips'], views: [] });
  await expect.poll(() => api.listSubfolders, { interval: 1 }).toHaveBeenCalledWith(['Trips']);
  wholeTree.resolve(fullText);
  await reading;
  subfolders.resolve(treeListingOf([['Trips/Beach', 'Trips', 'Beach', null]]));
  await expect
    .poll(() => subfoldersIn(library.tree.getSnapshot(), 'Trips').map((folder) => folder.id), {
      interval: 1,
    })
    .toEqual(['Trips/Beach']);
  expect(subfoldersIn(library.tree.getSnapshot(), '.').map((folder) => folder.id)).toEqual([
    'Trips',
  ]);
});
