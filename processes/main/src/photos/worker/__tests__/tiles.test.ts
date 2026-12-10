import { listedIn } from '#photos/worker/__tests__/launches';
import { WorkerBackend } from '#photos/worker/messages/backend';
import type * as ReadTile from '#photos/worker/on-screen/read-tile';
import { readTile } from '#photos/worker/on-screen/read-tile';
import { LibraryViews } from '#photos/worker/views/library-views';
import { ALWAYS_VISIBLE, LIMITS, PhotoLibrary } from '@prism/library';
import type { FolderSummary } from '@prism/shared';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';

vi.mock(import('#photos/worker/on-screen/read-tile'), async (original) => {
  const actual = await original();
  return { ...actual, readTile: vi.fn(actual.readTile) };
});

const actual = await vi.importActual<typeof ReadTile>('#photos/worker/on-screen/read-tile');

beforeEach(() => {
  vi.mocked(readTile).mockClear().mockImplementation(actual.readTile);
});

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
async function tileOf(library: PhotoLibrary, id: string) {
  await list(library, path.dirname(id));
  await readTile(
    { catalog: library.catalog, indexer: library.indexer, priority: ALWAYS_VISIBLE },
    id,
  );
  const entries = await list(library, path.dirname(id));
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
    covers: [expect.objectContaining({ id: path.join('top', 'a', 'deeper', 'deepest.jpg') })],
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
  const coversFromSubfolder = await tileOf(library, path.join('top', 'b'));
  expect(coverIds(coversFromSubfolder)).toEqual([
    path.join('top', 'b', 'shallow.jpg'),
    path.join('top', 'b', 'clip.mp4'),
  ]);
});

test('folders of folders find covers past a wide layer of folders without photos', async () => {
  const root = await openLibrary();
  // A year of day folders: more folders a layer down than a cover search opens.
  for (let month = 1; month <= 12; month += 1) {
    for (let day = 1; day <= 25; day += 1) {
      await mkdir(path.join(root, '2024', `${month}`, `${day}`), { recursive: true });
    }
  }
  await writeFile(path.join(root, '2024', '1', '1', 'day.jpg'), '');
  const library = await open(root);
  expect(coverIds(await tileOf(library, '2024'))).toEqual([path.join('2024', '1', '1', 'day.jpg')]);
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
  library.forget(['top', path.join('top', 'a')]);
  expect(coverIds(await tileOf(library, 'top'))).toEqual([path.join('top', 'a', 'late.jpg')]);
});

test('a folder with photos of its own keeps them as covers', async () => {
  const root = await openLibrary();
  await mkdir(path.join(root, 'top', 'child'), { recursive: true });
  await writeFile(path.join(root, 'top', 'child', 'nested.jpg'), '');
  await writeFile(path.join(root, 'top', 'own.jpg'), '');
  const library = await open(root);
  expect(coverIds(await tileOf(library, 'top'))).toEqual([path.join('top', 'own.jpg')]);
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
      id: path.join('top', 'a', 'deeper', 'first.jpg'),
      parentId: path.join('top', 'a', 'deeper'),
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
  const backend = new WorkerBackend({
    cacheDirectory: path.join(root, 'cache'),
    library,
    views: new LibraryViews(library),
  });
  const read = vi.mocked(readTile).mockResolvedValue();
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
  const backend = new WorkerBackend({
    cacheDirectory: path.join(root, 'cache'),
    library,
    views: new LibraryViews(library),
  });
  const gates = new Map<string, PromiseWithResolvers<null>>();
  const read = vi.mocked(readTile).mockImplementation(async (_sources, id) => {
    const gate = Promise.withResolvers<null>();
    gates.set(id, gate);
    await gate.promise;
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
  const backend = new WorkerBackend({
    cacheDirectory: path.join(root, 'cache'),
    library,
    views: new LibraryViews(library),
  });
  const read = vi.mocked(readTile).mockResolvedValue();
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
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
});
