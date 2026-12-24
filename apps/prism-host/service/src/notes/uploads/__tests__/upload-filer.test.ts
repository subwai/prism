import { closeHostDatabase, type HostDatabase, openHostDatabase } from '#database/open';
import {
  expectSameBytes,
  hashOfBytes,
  makeBytes,
  makeTempFolder,
  streamOf,
} from '#notes/uploads/__tests__/upload-temp';
import { type FilingLibrary, UploadFiler } from '#notes/uploads/upload-filer';
import { UploadStaging } from '#notes/uploads/upload-staging';
import { findFileContents } from '#repositories/file-contents';
import { fileOfEntry } from '@prism/shared/entry-files';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';

const SIZE = 200_000;

/** An in-memory `FilingLibrary` backed by a temp folder and `:memory:` host DB. */
async function openTestUploads(initialFiles: Record<string, Buffer>) {
  const root = await makeTempFolder('prism-uploads-library-');
  const entries: { entry: number; id: string; size: number }[] = [];
  for (const [id, bytes] of Object.entries(initialFiles)) {
    const filePath = fileOfEntry(root, id);
    // oxlint-disable-next-line no-await-in-loop -- a few files, set up in order
    await mkdir(path.dirname(filePath), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop
    await writeFile(filePath, bytes);
    entries.push({ entry: entries.length + 1, id, size: bytes.byteLength });
  }
  const hostDb = openHostDatabase(':memory:');
  onTestFinished(() => closeHostDatabase(hostDb));

  const library: FilingLibrary = {
    addToCatalog: async (ids) => {
      for (const id of ids) {
        // oxlint-disable-next-line no-await-in-loop -- a few entries, in order
        const { size } = await stat(fileOfEntry(root, id));
        entries.push({ entry: entries.length + 1, id, size });
      }
      return { changeNumber: entries.length, epoch: 'test-epoch' };
    },
    checkOnline: () => Promise.resolve(true),
    currentChange: () => Promise.resolve({ changeNumber: entries.length, epoch: 'test-epoch' }),
    entryAt: (id) => entries.find((item) => item.id === id) ?? null,
    async *filesOfSize(sizeBytes) {
      yield* entries.filter((item) => item.size === sizeBytes);
    },
    root,
  };

  const staging = new UploadStaging({
    folder: path.join(root, '.prism-uploads'),
    minimumFreeBytes: 0,
  });
  const filer = new UploadFiler({ db: hostDb, filingsPerSecond: 1000, library, staging });
  return {
    entries,
    filer,
    findEntryByNumber: (entryNumber: number) =>
      entries.find((item) => item.entry === entryNumber) ?? null,
    hostDb,
    root,
    staging,
  };
}

/** Stages `bytes` as a device would upload them, and returns the add that files them. */
async function stageUpload(
  staging: UploadStaging,
  bytes: Buffer,
  place: { folderPath: string; fileName: string },
) {
  const upload = { contentHash: hashOfBytes(bytes), sizeBytes: bytes.byteLength };
  expect(await staging.receive(upload, { body: streamOf(bytes), offset: 0 })).toEqual({
    kind: 'verified',
  });
  return { ...upload, ...place };
}

/** Whether a hash is kept in `file_contents` for `libraryPath` as it is now. */
async function hasKeptHash(db: HostDatabase, root: string, libraryPath: string): Promise<boolean> {
  const stats = await stat(path.join(root, libraryPath));
  const kept = findFileContents(db, libraryPath);
  return kept?.sizeBytes === stats.size && kept.modifiedMs === stats.mtimeMs;
}

/** `bytes` with its middle changed, keeping the first and last 64 KB. */
function withOtherMiddle(bytes: Buffer): Buffer {
  const changed = Buffer.from(bytes);
  const middle = bytes.byteLength / 2;
  changed[middle] = ((changed[middle] ?? 0) + 1) % 256;
  return changed;
}

describe('UploadFiler', () => {
  it('files an upload into a folder the library lacks, which the catalog then holds', async () => {
    const { filer, findEntryByNumber, hostDb, root, staging } = await openTestUploads({});
    const bytes = makeBytes(SIZE, 1);
    const add = await stageUpload(staging, bytes, {
      fileName: 'IMG_1.jpg',
      folderPath: 'Trips/2026',
    });

    const result = await filer.file(add);
    expect(result).toMatchObject({ kind: 'filed', path: 'Trips/2026/IMG_1.jpg' });
    if (result.kind !== 'filed') {
      return;
    }
    expectSameBytes(await readFile(path.join(root, 'Trips', '2026', 'IMG_1.jpg')), bytes);
    expect(findEntryByNumber(result.entry)?.id).toBe('Trips/2026/IMG_1.jpg');
    // The filed hash is immediately cached in `file_contents` so the operation log doesn't re-read it.
    expect(await hasKeptHash(hostDb, root, 'Trips/2026/IMG_1.jpg')).toBe(true);
    expect(findFileContents(hostDb, 'Trips/2026/IMG_1.jpg')?.contentHash).toBe(add.contentHash);
    // The device drops its copy once its catalog reaches this change, which holds the file.
    expect(result.change.epoch).toBe('test-epoch');
    expect(result.change.changeNumber).toBeGreaterThan(0);
    expect(await readdir(staging.folder)).toEqual([]);
  });

  it('files under a free name when the add’s own is taken', async () => {
    const { filer, root, staging } = await openTestUploads({
      'Trips/IMG_1.jpg': makeBytes(1000, 9),
    });
    const add = await stageUpload(staging, makeBytes(SIZE, 2), {
      fileName: 'IMG_1.jpg',
      folderPath: 'Trips',
    });
    expect(await filer.file(add)).toMatchObject({
      kind: 'filed',
      path: 'Trips/IMG_1 (2).jpg',
    });
    expect((await readdir(path.join(root, 'Trips'))).toSorted()).toEqual([
      'IMG_1 (2).jpg',
      'IMG_1.jpg',
    ]);
  });

  it('tells files of the same size apart by their ends, then by their hash', async () => {
    const library = makeBytes(SIZE, 3);
    const sameEnds = withOtherMiddle(makeBytes(SIZE, 4));
    const { filer, hostDb, root, staging } = await openTestUploads({
      'other-ends.dat': library,
      'same-ends.dat': makeBytes(SIZE, 4),
    });

    // Same size, other ends: told apart by two short reads, so nothing is hashed.
    const otherEnds = await stageUpload(staging, makeBytes(SIZE, 5), {
      fileName: 'a.dat',
      folderPath: '.',
    });
    expect(await filer.file(otherEnds)).toMatchObject({ kind: 'filed', path: 'a.dat' });
    expect(await hasKeptHash(hostDb, root, 'other-ends.dat')).toBe(false);

    // Same size and ends, another middle: told apart only by the library file's full hash.
    const middle = await stageUpload(staging, sameEnds, { fileName: 'b.dat', folderPath: '.' });
    expect(await filer.file(middle)).toMatchObject({ kind: 'filed', path: 'b.dat' });
    expect(await hasKeptHash(hostDb, root, 'same-ends.dat')).toBe(true);
  });

  it('keeps one copy of a file the library already holds, and says where it is', async () => {
    const bytes = makeBytes(SIZE, 6);
    const { filer, root, staging } = await openTestUploads({ '2019/Beach/IMG_0412.jpg': bytes });
    const add = await stageUpload(staging, bytes, { fileName: 'copy.jpg', folderPath: 'Inbox' });

    expect(await filer.file(add)).toMatchObject({
      kind: 'already-there',
      path: '2019/Beach/IMG_0412.jpg',
    });
    expect((await readdir(root)).toSorted()).toEqual(['.prism-uploads', '2019']);
    expect(await readdir(staging.folder)).toEqual([]);
  });

  it('keeps one copy when two devices add the same file to two folders', async () => {
    const { filer, staging } = await openTestUploads({});
    const bytes = makeBytes(SIZE, 7);
    const first = await stageUpload(staging, bytes, { fileName: 'IMG_9.jpg', folderPath: 'Mac' });
    const filed = await filer.file(first);
    const second = await stageUpload(staging, bytes, { fileName: 'IMG_9.jpg', folderPath: 'iPad' });
    const again = await filer.file(second);
    expect(filed).toMatchObject({ kind: 'filed', path: 'Mac/IMG_9.jpg' });
    expect(again).toEqual({ ...filed, change: expect.anything(), kind: 'already-there' });
  });

  it('says what it can’t file: an upload not staged, or a place inside a file', async () => {
    const { filer, staging } = await openTestUploads({ 'notes.txt': Buffer.from('a file') });
    const bytes = makeBytes(SIZE, 8);
    const notStaged = {
      contentHash: hashOfBytes(bytes),
      fileName: 'IMG_2.jpg',
      folderPath: '.',
      sizeBytes: SIZE,
    };
    expect(await filer.file(notStaged)).toEqual({ kind: 'not-uploaded' });

    const add = await stageUpload(staging, bytes, {
      fileName: 'IMG_2.jpg',
      folderPath: 'notes.txt/inside',
    });
    expect(await filer.file(add)).toMatchObject({ kind: 'cannot-file-there' });
    expect(await staging.verifiedFile(add)).not.toBeNull();
  });
});
