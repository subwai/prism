import { putLibraryCopyNote } from '#disk/library-copy-note';
import { Share, type ShareState } from '#disk/share/share';
import type * as batchManifest from '#disk/trash/batch-manifest';
import type * as prismTrash from '#disk/trash/prism-trash';
import { listBatches, shareTopTrashOf } from '#disk/trash/prism-trash';
import { PrismTrashBatch } from '#disk/trash/prism-trash-batch';
import { PhotoLibrary } from '#library/library';
import { moveShareTrashIntoLibrary } from '#trash/share-trash-move';
import { trashService } from '#trash/trash-service';
import { putBackBatch } from '#trash/undo';
import * as fsNative from '@prism/fs-native';
import { LIBRARY_ID_FILE } from '@prism/media';
import { lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';

vi.mock('@prism/fs-native', async (original) => {
  const actual = await original<typeof fsNative>();
  return { ...actual, moveWithoutReplacing: vi.fn(actual.moveWithoutReplacing) };
});
// These tests check where batches go, not that a manifest outlives a power cut, so a save doesn't
// wait for the disk itself: on a busy Windows runner each such wait took about half a second.
vi.mock('#disk/trash/batch-manifest', async (original) => {
  const actual = await original<typeof batchManifest>();
  return { ...actual, saveManifestToDisk: actual.saveManifest };
});
vi.mock('#disk/share/folder-location', () => ({
  folderLocation: vi.fn(() => 'network'),
}));
// The top of a temporary folder stands in for the share's, rather than the real disk's.
vi.mock('#disk/trash/prism-trash', async (original) => ({
  ...(await original<typeof prismTrash>()),
  shareTopTrashOf: vi.fn(),
}));

// A test that fails before its moves were made would leave its stand-ins to the next test.
afterEach(() => {
  vi.mocked(fsNative.moveWithoutReplacing).mockReset();
});

function exists(file: string) {
  return lstat(file).then(
    () => true,
    () => false,
  );
}

/** The files under `dir`, by their paths from there. */
async function filesIn(dir: string) {
  const found = await readdir(dir, { recursive: true, withFileTypes: true });
  return found
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .toSorted();
}

/**
 * A library in the `Photos` folder of a temporary share holding `files`, with two batches of the
 * Trash at the share's top, as Prism kept them before the library had an ID file: one holding
 * `a.jpg`, the other `b.jpg`. `state` says whether the share answers.
 */
async function libraryWithShareTrash({ hasIdFile }: { hasIdFile: boolean }) {
  const made = await mkdtemp(path.join(tmpdir(), 'prism-share-'));
  const top = await realpath(made);
  onTestFinished(() => rm(top, { force: true, recursive: true }));
  const root = path.join(top, 'Photos');
  await mkdir(root);
  for (const name of ['a.jpg', 'b.jpg', 'c.jpg']) {
    await writeFile(path.join(root, name), name);
  }
  for (const [index, name] of ['a.jpg', 'b.jpg'].entries()) {
    const batch = await PrismTrashBatch.open(root, { date: new Date(index * 1000), top });
    await batch.put(path.join(root, name));
    await batch.keepSaved();
  }
  if (hasIdFile) {
    await writeFile(path.join(root, LIBRARY_ID_FILE), '{}');
  }
  vi.mocked(shareTopTrashOf).mockResolvedValue({ top, trash: path.join(top, '.prism-trash') });
  const state: { now: ShareState } = { now: 'online' };
  const share = new Share(() => Promise.resolve({ state: state.now }));
  const library = PhotoLibrary.open(root, { share });
  onTestFinished(() => library.close());
  return { library, root, shareTrash: path.join(top, '.prism-trash'), state };
}

/**
 * Resolves once `library`'s scheduler holds its one folder job back because the share is offline.
 * It hears of it from the scheduler, however long the disk takes, rather than looking again for a
 * while and giving up.
 */
function jobHeldWhileOffline({ scheduler }: PhotoLibrary) {
  return new Promise<void>((resolve) => {
    const stop = scheduler.onChange(() => {
      const { running, waiting } = scheduler.jobCounts().folder;
      if (scheduler.isPaused('offline') && running === 0 && waiting === 1) {
        stop();
        resolve();
      }
    });
  });
}

test('with no library ID file, the share’s Trash stays where it is', async () => {
  const { library, root, shareTrash } = await libraryWithShareTrash({ hasIdFile: false });
  const before = await filesIn(shareTrash);

  await expect(moveShareTrashIntoLibrary(library)).resolves.toEqual({ kind: 'not needed' });

  expect(await filesIn(shareTrash)).toEqual(before);
  expect(await exists(path.join(root, '.prism-trash'))).toBe(false);
});

test('a folder that is only a copy of a library is left as it is', async () => {
  const { library, root, shareTrash } = await libraryWithShareTrash({ hasIdFile: true });
  await putLibraryCopyNote(root);
  const before = await filesIn(shareTrash);

  await expect(moveShareTrashIntoLibrary(library)).resolves.toEqual({ kind: 'not needed' });

  expect(await filesIn(shareTrash)).toEqual(before);
});

test('an offline share pauses the move, which goes on once it is back, losing nothing', async () => {
  const { library, root, shareTrash, state } = await libraryWithShareTrash({ hasIdFile: true });
  const actual = await vi.importActual<typeof fsNative>('@prism/fs-native');
  const { moveWithoutReplacing } = vi.mocked(fsNative);
  // The share stops answering once the first batch has moved, as the second moves.
  moveWithoutReplacing.mockImplementationOnce(async (...move) => {
    await actual.moveWithoutReplacing(...move);
    state.now = 'offline';
  });
  moveWithoutReplacing.mockImplementationOnce(() =>
    Promise.reject(Object.assign(new Error('The host is down.'), { code: 'EHOSTDOWN' })),
  );

  const held = jobHeldWhileOffline(library);
  const move = moveShareTrashIntoLibrary(library);
  // A move that ends instead of waiting for the share fails the test at once, with its reason.
  await Promise.race([held, move]);
  expect(library.scheduler.jobCounts().folder).toEqual({ running: 0, waiting: 1 });
  state.now = 'online';
  await library.share.check();

  // The job runs again from the start, and finds only the batch the share's going left.
  await expect(move).resolves.toMatchObject({
    batches: [{ batch: path.join(shareTrash, '1970-01-01T00-00-01Z'), move: { kind: 'moved' } }],
    kind: 'done',
  });
  expect(await exists(shareTrash)).toBe(false);
  const trash = path.join(root, '.prism-trash');
  expect(await filesIn(trash)).toEqual([
    path.join('1970-01-01T00-00-00Z', 'a.jpg'),
    path.join('1970-01-01T00-00-00Z', 'manifest.json'),
    path.join('1970-01-01T00-00-01Z', 'b.jpg'),
    path.join('1970-01-01T00-00-01Z', 'manifest.json'),
  ]);
});

test('the Trash shows batches from before and after the move, and puts both back', async () => {
  const { library, root } = await libraryWithShareTrash({ hasIdFile: true });
  const service = trashService(library);
  await moveShareTrashIntoLibrary(library);
  await expect(service.getTrashLocation()).resolves.toEqual({
    destination: 'prism',
    share: 'Photos',
  });

  await service.trashPlan({
    plan: {
      groups: [],
      moves: [],
      rescued: { files: 0, folders: 0, photos: 0, size: 0, videos: 0 },
      targets: ['c.jpg'],
      totals: { files: 1, folders: 0, photos: 1, size: 1, videos: 0 },
    },
    to: 'prism',
  });

  const trash = path.join(root, '.prism-trash');
  const batches = await listBatches(trash);
  expect(batches.map(({ entries }) => entries)).toEqual([1, 1, 1]);
  for (const { id } of batches) {
    await putBackBatch(library, path.join(trash, id));
  }
  expect(await filesIn(root)).toEqual(['.prism-library.json', 'a.jpg', 'b.jpg', 'c.jpg']);
  await expect(service.prismTrash()).resolves.toEqual({ batches: [], share: 'Photos' });
});
