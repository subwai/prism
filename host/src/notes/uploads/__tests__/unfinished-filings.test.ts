import { closeHostDatabase, openHostDatabase } from '#database/open';
import {
  hashOfBytes,
  makeBytes,
  makeTempFolder,
  streamOf,
} from '#notes/uploads/__tests__/upload-temp';
import { FileHashCache } from '#notes/uploads/file-hash-cache';
import { type FilingLibrary, UploadFiler } from '#notes/uploads/upload-filer';
import { UploadStaging } from '#notes/uploads/upload-staging';
import { insertUnfinishedFiling, listUnfinishedFilings } from '#repositories/unfinished-filings';
import { fileOfEntry } from '@prism/shared/entry-files';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

const SIZE = 150_000;

/**
 * A library at a temp root with a catalog kept in memory, which learns of files only when told,
 * as no folder watcher runs here.
 */
async function makeLibrary() {
  const root = await makeTempFolder('prism-unfinished-filings-');
  const files: { entry: number; id: string; size: number }[] = [];
  const db = openHostDatabase(':memory:');
  onTestFinished(() => closeHostDatabase(db));
  const library: FilingLibrary = {
    addToCatalog: async (ids) => {
      for (const id of ids) {
        // oxlint-disable-next-line no-await-in-loop -- a few entries, in order
        const { size } = await stat(fileOfEntry(root, id));
        files.push({ entry: files.length + 1, id, size });
      }
      return { changeNumber: files.length, epoch: 'test' };
    },
    checkOnline: () => Promise.resolve(true),
    currentChange: () => Promise.resolve({ changeNumber: files.length, epoch: 'test' }),
    entryAt: (id) => files.find((file) => file.id === id) ?? null,
    async *filesOfSize(sizeBytes) {
      yield* files.filter((file) => file.size === sizeBytes);
    },
    root,
  };
  const staging = new UploadStaging({
    folder: path.join(root, '.prism-uploads'),
    minimumFreeBytes: 0,
  });
  const hashCache = new FileHashCache(db);
  /** A filer as the host makes one at each start, over `filingLibrary`. */
  const startFiler = (filingLibrary: FilingLibrary) =>
    new UploadFiler({ db, filingsPerSecond: 1000, hashCache, library: filingLibrary, staging });
  return { db, library, root, staging, startFiler };
}

test('finishes a filing the host stopped in, so the file sent again is kept once', async () => {
  const { library, root, staging, startFiler } = await makeLibrary();
  const bytes = makeBytes(SIZE, 1);
  const add = {
    contentHash: hashOfBytes(bytes),
    fileName: 'IMG_1.jpg',
    folderPath: 'Trips',
    sizeBytes: SIZE,
  };
  const sendUpload = () => staging.receive(add, { body: streamOf(bytes), offset: 0 });

  // The host stops after the move, before the catalog takes the file in.
  await sendUpload();
  const stopping = startFiler({
    ...library,
    addToCatalog: () => Promise.reject(new Error('The host stopped.')),
  });
  await expect(stopping.file(add)).rejects.toThrow('The host stopped.');
  expect(library.entryAt('Trips/IMG_1.jpg')).toBeNull();

  // After a restart, the device, never told the file was filed, sends it again.
  await sendUpload();
  expect(await startFiler(library).file(add)).toMatchObject({
    kind: 'already-there',
    path: 'Trips/IMG_1.jpg',
  });
  expect(await readdir(path.join(root, 'Trips'))).toEqual(['IMG_1.jpg']);
});

test('forgets a record of a move that never happened, and files the upload', async () => {
  const { db, library, staging, startFiler } = await makeLibrary();
  insertUnfinishedFiling(db, { fileId: '123456789', folderPath: 'Gone' });
  const bytes = makeBytes(SIZE, 2);
  const add = {
    contentHash: hashOfBytes(bytes),
    fileName: 'IMG_2.jpg',
    folderPath: '.',
    sizeBytes: SIZE,
  };
  await staging.receive(add, { body: streamOf(bytes), offset: 0 });
  expect(await startFiler(library).file(add)).toMatchObject({ kind: 'filed', path: 'IMG_2.jpg' });
  expect(listUnfinishedFilings(db)).toEqual([]);
});
