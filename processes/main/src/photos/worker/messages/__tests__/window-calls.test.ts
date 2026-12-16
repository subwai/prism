import { WorkerBackend } from '#photos/worker/messages/backend';
import { answerWindowCall } from '#photos/worker/messages/window-calls';
import { LibraryViews } from '#photos/worker/views/library-views';
import { PhotoLibrary } from '@prism/library';
import { thumbnailCache } from '@prism/media';
import { emptyFilter, type ViewSpec } from '@prism/shared';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';

/**
 * The worker's backend for a library with one photo, beside a folder outside it with a photo of
 * its own, which no call from the window may reach.
 */
async function openBackend() {
  const folder = await mkdtemp(path.join(tmpdir(), 'window-calls-'));
  onTestFinished(() => rm(folder, { force: true, recursive: true }));
  const root = path.join(folder, 'library');
  await mkdir(root);
  await writeFile(path.join(root, 'photo.jpg'), '');
  await mkdir(path.join(folder, 'outside'));
  await writeFile(path.join(folder, 'outside', 'secret.jpg'), '');
  // The library opens at its canonical path, as the main process opens it.
  const library = PhotoLibrary.open(await realpath(root));
  onTestFinished(() => library.close());
  return new WorkerBackend({
    cache: thumbnailCache(path.join(folder, 'thumbnails')),
    library,
    views: new LibraryViews(library),
  });
}

let nextId = 0;

/** What the worker answers the window's call of `method` with `args`. */
function callFromWindow(backend: WorkerBackend, method: string, args: unknown[]) {
  nextId += 1;
  return answerWindowCall(backend, { args, id: nextId, method });
}

const VIEW: ViewSpec = {
  descending: false,
  directoryId: '.',
  filter: emptyFilter(),
  recursive: false,
  search: '',
  show: 'all',
  sort: 'name',
  suggesting: false,
};

test('a message that is not a call gets no answer', async () => {
  const backend = await openBackend();
  for (const message of [
    null,
    undefined,
    'getEntry',
    42,
    [],
    {},
    { args: [], method: 'getEntry' },
    { args: [], id: '1', method: 'getEntry' },
    { args: [], id: 1.5, method: 'getEntry' },
    { args: 'photo.jpg', id: 1, method: 'getEntry' },
    { args: [], id: 1, method: 7 },
    { args: Array.from({ length: 100 }), id: 1, method: 'getEntry' },
  ]) {
    await expect(answerWindowCall(backend, message)).resolves.toBeNull();
  }
});

test('the window may not call methods meant for the main process, or that are not methods', async () => {
  const backend = await openBackend();
  for (const method of [
    'resolve',
    'original',
    'convertedOriginal',
    'cachedThumbnail',
    'readEveryFolder',
    'forgetDetails',
    'saveBeforeQuitting',
    'remakeStaleThumbnails',
    'constructor',
    'toString',
    '__proto__',
    'hasOwnProperty',
    'missing',
  ]) {
    await expect(callFromWindow(backend, method, ['photo.jpg'])).resolves.toEqual({
      error: `${method} cannot be called here.`,
      id: nextId,
      kind: 'error',
    });
  }
});

describe('a call with arguments of the wrong type or shape fails, and the worker carries on', () => {
  const malformed: [string, unknown[]][] = [
    ['getEntry', []],
    ['getEntry', [42]],
    ['getEntry', [{ toString: 'photo.jpg' }]],
    ['getFolderState', [null]],
    ['getFolderState', [['.']]],
    ['listSubfolders', ['.']],
    ['listSubfolders', [[1, 2]]],
    ['listFoldersById', [{ length: 1 }]],
    ['openView', [null]],
    ['openView', [{ ...VIEW, sort: 'random' }]],
    ['openView', [{ ...VIEW, filter: null }]],
    ['viewRows', ['view', -1, 0, 10]],
    ['viewRows', ['view', 0, 0, 1e9]],
    ['viewRows', ['view', '0', 0, 10]],
    ['viewIndexOf', ['view', Number.NaN, 'photo.jpg']],
    ['viewFacets', [1]],
    ['viewErrors', [null]],
    ['closeView', [{}]],
    ['rate', ['photo.jpg', 9]],
    ['rate', [7, 3]],
    ['readFileInfo', [null]],
    ['rename', ['photo.jpg', 5]],
    ['rename', ['photo.jpg', '../moved.jpg']],
    ['rename', ['photo.jpg', '']],
    ['reportScreenContents', [null]],
    ['reportScreenContents', [{ foldersToRead: 'all', shown: [], views: [] }]],
    ['storeThumbnail', [null]],
    ['storeThumbnail', [{ entryId: 'photo.jpg', image: 'not bytes' }]],
    ['viewTrashPlan', ['view', 0, null]],
    ['viewTrashFiles', ['view', 0, { decisions: [], defaults: {} }]],
    ['trashView', ['view', 0, null, 'system']],
    ['trashView', ['view', 0, { decisions: {}, defaults: {} }, 7]],
    ['undoTrash', [5]],
    ['prismTrashContents', [{}]],
    ['putBackTrashBatch', [null]],
    ['deleteTrashBatch', [['batch']]],
  ];
  test.for(malformed)('%s %j', async ([method, args]) => {
    const backend = await openBackend();
    await expect(callFromWindow(backend, method, args)).resolves.toMatchObject({
      id: nextId,
      kind: 'error',
    });
    await expect(callFromWindow(backend, 'getEntry', ['photo.jpg'])).resolves.toMatchObject({
      kind: 'value',
    });
  });
});

describe('a call that names a place outside the library fails before it reaches the disk', () => {
  const outside: [string, unknown[]][] = [
    ['getFolderState', ['..']],
    ['getFolderState', ['../outside']],
    ['getFolderState', ['/']],
    ['getFolderState', ['./../outside']],
    ['getEntry', ['../outside/secret.jpg']],
    ['listSubfolders', [['..']]],
    ['listFoldersById', [['../outside']]],
    ['openView', [{ ...VIEW, directoryId: '../outside', recursive: true }]],
    ['reportScreenContents', [{ foldersToRead: ['../outside'], shown: [], views: [] }]],
    ['reportScreenContents', [{ foldersToRead: [], shown: ['../outside/secret.jpg'], views: [] }]],
    ['rate', ['../outside/secret.jpg', 3]],
    ['readFileInfo', ['../outside/secret.jpg']],
    ['rename', ['../outside/secret.jpg', 'taken.jpg']],
    ['storeThumbnail', [{ entryId: '../outside/secret.jpg', image: new Uint8Array(1) }]],
    ['deleteTrashBatch', ['../outside']],
  ];
  test.for(outside)('%s %j', async ([method, args]) => {
    const backend = await openBackend();
    await expect(callFromWindow(backend, method, args)).resolves.toMatchObject({
      id: nextId,
      kind: 'error',
    });
  });
});
