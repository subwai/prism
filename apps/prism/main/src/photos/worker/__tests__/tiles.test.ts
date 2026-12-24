import { listedIn } from '#photos/worker/__tests__/launches';
import { WorkerBackend } from '#photos/worker/messages/backend';
import { readTile } from '#photos/worker/on-screen/read-tile';
import { LibraryViews } from '#photos/worker/views/library-views';
import { ALWAYS_VISIBLE, LIMITS, PhotoLibrary } from '@prism/library';
import { thumbnailCache } from '@prism/media';
import { type FolderSummary, parentIdOf } from '@prism/shared';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { expect, onTestFinished, test, vi } from 'vitest';

async function openLibrary() {
  const root = await mkdtemp(path.join(tmpdir(), 'folder-tiles-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

async function open(root: string) {
  const library = PhotoLibrary.open(await realpath(root));
  onTestFinished(() => library.close());
  return library;
}

/** The folder's own entries, once read, which must all have been. */
async function list(library: PhotoLibrary, directoryId: string) {
  expect((await library.readFolder(directoryId)).errors).toEqual([]);
  return await listedIn(library, directoryId);
}

/**
 * The tile the catalog keeps of the folder `id` once the worker read it, as it is on show, as a
 * contents of the folder holding it have it.
 */
async function tileOf(library: PhotoLibrary, id: string, maxCoverFolders?: number) {
  await list(library, parentIdOf(id));
  await readTile(
    {
      catalog: library.catalog,
      indexer: library.indexer,
      maxCoverFolders,
      priority: ALWAYS_VISIBLE,
    },
    id,
  );
  const entries = await list(library, parentIdOf(id));
  return entries.find((entry) => entry.id === id)?.summary;
}

function coverIds(summary: FolderSummary | undefined) {
  return summary?.covers.map((cover) => cover.id);
}

test('folders without photos of their own take covers from the first folder inside with any', async () => {
  const root = await openLibrary();
  await mkdir(path.join(root, 'top', 'a', 'deeper'), { recursive: true });
  await mkdir(path.join(root, 'top', 'b'));
  await writeFile(path.join(root, 'top', 'a', 'deeper', 'deepest.jpg'), '');
  await writeFile(path.join(root, 'top', 'b', 'shallow.jpg'), '');
  await writeFile(path.join(root, 'top', 'b', 'clip.mp4'), '');
  await mkdir(path.join(root, 'empty'));
  const library = await open(root);
  // The first subfolder by name with covers gives them to its parent, however deep they are, rather
  // than the shallowest folder with any.
  expect(await tileOf(library, 'top')).toEqual({
    covers: [expect.objectContaining({ id: 'top/a/deeper/deepest.jpg' })],
    hasEntries: true,
    hasSubfolders: true,
    read: true,
  });
  expect(await tileOf(library, 'empty')).toEqual({
    covers: [],
    hasEntries: false,
    hasSubfolders: false,
    read: true,
  });
  const coversFromSubfolder = await tileOf(library, 'top/b');
  expect(coverIds(coversFromSubfolder)).toEqual(['top/b/shallow.jpg', 'top/b/clip.mp4']);
});

test('folders of folders find covers past a wide layer of folders without photos', async () => {
  const root = await openLibrary();
  // More folders a layer down (4 × 4 = 16, 20 total) than `maxCoverFolders` (10) opens.
  await Promise.all(
    Array.from({ length: 4 }, (_unusedMonth, month) =>
      Array.from({ length: 4 }, (_unusedDay, day) =>
        mkdir(path.join(root, '2024', `${month + 1}`, `${day + 1}`), { recursive: true }),
      ),
    ).flat(),
  );
  await writeFile(path.join(root, '2024', '1', '1', 'day.jpg'), '');
  const library = await open(root);
  expect(coverIds(await tileOf(library, '2024', 10))).toEqual(['2024/1/1/day.jpg']);
});

test('a tile read while its folder changed has what the folder holds once read again', async () => {
  const root = await openLibrary();
  await mkdir(path.join(root, 'top', 'a'), { recursive: true });
  const library = await open(root);
  const reading = readTile(
    { catalog: library.catalog, indexer: library.indexer, priority: ALWAYS_VISIBLE },
    'top',
  );
  library.forget(['top']);
  await reading;
  await writeFile(path.join(root, 'top', 'a', 'late.jpg'), '');
  library.forget(['top', 'top/a']);
  expect(coverIds(await tileOf(library, 'top'))).toEqual(['top/a/late.jpg']);
});

test('a folder with photos of its own keeps them as covers', async () => {
  const root = await openLibrary();
  await mkdir(path.join(root, 'top', 'child'), { recursive: true });
  await writeFile(path.join(root, 'top', 'child', 'nested.jpg'), '');
  await writeFile(path.join(root, 'top', 'own.jpg'), '');
  const library = await open(root);
  expect(coverIds(await tileOf(library, 'top'))).toEqual(['top/own.jpg']);
});

test('a change deep inside a folder replaces the cover it took from there', async () => {
  const root = await openLibrary();
  await mkdir(path.join(root, 'top', 'a', 'deeper'), { recursive: true });
  await writeFile(path.join(root, 'top', 'a', 'deeper', 'first.jpg'), '');
  const library = await open(root);
  expect(coverIds(await tileOf(library, 'top'))).toHaveLength(1);
  await rm(path.join(root, 'top', 'a', 'deeper', 'first.jpg'));
  await library.describeChanges([
    {
      id: 'top/a/deeper/first.jpg',
      parentId: 'top/a/deeper',
    },
  ]);
  // The catalog passes the change up, with no read of the tile.
  await library.catalog.committed();
  const [top] = await list(library, '.');
  expect(top?.summary?.covers).toEqual([]);
});

/** What the window says it has on show: the tiles of `folderIds`. */
function onShow(folderIds: string[]) {
  return { foldersToRead: folderIds, shown: [], views: [] };
}

test("the worker reads each folder's tile once a session, and again after a refresh", async () => {
  const root = await openLibrary();
  await mkdir(path.join(root, 'a'));
  const library = await open(root);
  const read = vi.fn<typeof readTile>().mockResolvedValue();
  const backend = new WorkerBackend({
    cache: thumbnailCache(path.join(root, 'cache')),
    library,
    readTile: read,
    views: new LibraryViews(library),
  });
  await backend.reportScreenContents(onShow(['a', 'a']));
  await backend.reportScreenContents(onShow(['a']));
  await setImmediate();
  expect(read).toHaveBeenCalledOnce();
  // Once that read is done.
  await setImmediate();
  backend.refresh();
  await backend.reportScreenContents(onShow(['a']));
  await setImmediate();
  expect(read).toHaveBeenCalledTimes(2);
});

test('a tile that leaves the screen before its turn is not read, until on show again', async () => {
  const root = await openLibrary();
  await mkdir(path.join(root, 'a'));
  await mkdir(path.join(root, 'b'));
  const library = await open(root);
  const gates = new Map<string, PromiseWithResolvers<null>>();
  const read = vi.fn<typeof readTile>(async (_sources, id) => {
    const gate = Promise.withResolvers<null>();
    gates.set(id, gate);
    await gate.promise;
  });
  const backend = new WorkerBackend({
    cache: thumbnailCache(path.join(root, 'cache')),
    library,
    readTile: read,
    views: new LibraryViews(library),
  });
  // Four tiles read at once; the fifth waits its turn, and leaves the screen meanwhile.
  const folders = ['a', 'b', 'c', 'd', 'e'];
  await backend.reportScreenContents(onShow(folders));
  await setImmediate();
  expect(read.mock.calls.map(([, id]) => id)).toEqual(['a', 'b', 'c', 'd']);
  await backend.reportScreenContents(onShow(['a', 'b', 'c', 'd']));
  gates.get('a')?.resolve(null);
  await setImmediate();
  expect(read.mock.calls.map(([, id]) => id)).toEqual(['a', 'b', 'c', 'd']);
  await backend.reportScreenContents(onShow(['e']));
  await setImmediate();
  expect(read.mock.calls.map(([, id]) => id)).toEqual(['a', 'b', 'c', 'd', 'e']);
});

test('a tile dropped before its turn is read once on show again, however soon', async () => {
  const root = await openLibrary();
  await mkdir(path.join(root, 'a'));
  const library = await open(root);
  const readDone = Promise.withResolvers<null>();
  const read = vi.fn<typeof readTile>(() => {
    readDone.resolve(null);
    return Promise.resolve();
  });
  const backend = new WorkerBackend({
    cache: thumbnailCache(path.join(root, 'cache')),
    library,
    readTile: read,
    views: new LibraryViews(library),
  });
  // Every tile read taken, so the one of `a` waits its turn.
  const busy = Promise.withResolvers<null>();
  for (let index = 0; index < LIMITS.tile.visible; index += 1) {
    library.scheduler
      .run(
        'tile',
        `busy ${index}`,
        () => 'visible',
        () => busy.promise,
      )
      .catch(() => null);
  }
  await backend.reportScreenContents(onShow(['a']));
  await setImmediate();
  // On show again as soon as the read is dropped, before anything that follows the drop runs.
  await backend.reportScreenContents(onShow([]));
  await backend.reportScreenContents(onShow(['a']));
  busy.resolve(null);
  await readDone.promise;
  expect(read).toHaveBeenCalledOnce();
});
