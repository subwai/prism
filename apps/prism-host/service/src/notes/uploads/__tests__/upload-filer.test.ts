import { closeHostDatabase, type HostDatabase, openHostDatabase } from '#database/open';
import { HostEventBroadcaster } from '#library/event-broadcaster';
import { HostLibraryRuntime } from '#library/host-library';
import { TEST_PRIMARY_IDENTITY } from '#notes/__tests__/primary-library';
import {
  expectSameBytes,
  hashOfBytes,
  makeBytes,
  makeTempFolder,
  streamOf,
} from '#notes/uploads/__tests__/upload-temp';
import type { HostUploads } from '#notes/uploads/host-uploads';
import { findFileContents } from '#repositories/file-contents';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';

const SIZE = 200_000;

/** A primary host's library at a temp root holding `files`, opened and read into its catalog. */
async function openPrimaryLibrary(files: Record<string, Buffer>) {
  const root = await makeTempFolder('prism-uploads-library-');
  for (const [id, bytes] of Object.entries(files)) {
    // oxlint-disable-next-line no-await-in-loop -- a few files, set up in order
    await mkdir(path.dirname(path.join(root, id)), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop
    await writeFile(path.join(root, id), bytes);
  }
  const hostDb = openHostDatabase(':memory:');
  const events = new HostEventBroadcaster({ heartbeatIntervalMs: 0 });
  const runtime = await HostLibraryRuntime.open({
    dataDir: await makeTempFolder('prism-uploads-data-'),
    events,
    hostDb,
    hostIdentity: TEST_PRIMARY_IDENTITY,
    inProcessCatalog: true,
    libraryId: 'test-library',
    libraryRootPath: root,
    onBecamePrimary: () => null,
    onMirrorProblemChanged: () => null,
    snapshotIntervalMs: 0,
  });
  onTestFinished(async () => {
    await runtime.close();
    events.close();
    closeHostDatabase(hostDb);
  });
  await runtime.waitUntilReady();
  const uploads = runtime.primary?.uploads as HostUploads;
  return { hostDb, root, runtime, uploads };
}

/** Stages `bytes` as a device would upload them, and returns the add that files them. */
async function stageUpload(
  uploads: HostUploads,
  bytes: Buffer,
  place: { folderPath: string; fileName: string },
) {
  const upload = { contentHash: hashOfBytes(bytes), sizeBytes: bytes.byteLength };
  expect(await uploads.staging.receive(upload, { body: streamOf(bytes), offset: 0 })).toEqual({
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
    const { hostDb, root, runtime, uploads } = await openPrimaryLibrary({});
    const bytes = makeBytes(SIZE, 1);
    const add = await stageUpload(uploads, bytes, {
      fileName: 'IMG_1.jpg',
      folderPath: 'Trips/2026',
    });

    const result = await uploads.filer.file(add);
    expect(result).toMatchObject({ kind: 'filed', path: 'Trips/2026/IMG_1.jpg' });
    if (result.kind !== 'filed') {
      return;
    }
    expectSameBytes(await readFile(path.join(root, 'Trips', '2026', 'IMG_1.jpg')), bytes);
    expect(runtime.findEntryByNumber(result.entry)?.id).toBe('Trips/2026/IMG_1.jpg');
    // The filed hash is immediately cached in `file_contents` so the operation log doesn't re-read it.
    expect(await hasKeptHash(hostDb, root, 'Trips/2026/IMG_1.jpg')).toBe(true);
    expect(findFileContents(hostDb, 'Trips/2026/IMG_1.jpg')?.contentHash).toBe(add.contentHash);
    // The device drops its copy once its catalog reaches this change, which holds the file.
    expect(result.change.epoch).toBe(runtime.catalogEpoch);
    expect(result.change.changeNumber).toBeGreaterThan(0);
    expect(await readdir(uploads.staging.folder)).toEqual([]);
  });

  it('files under a free name when the add’s own is taken', async () => {
    const { root, uploads } = await openPrimaryLibrary({
      'Trips/IMG_1.jpg': makeBytes(1000, 9),
    });
    const add = await stageUpload(uploads, makeBytes(SIZE, 2), {
      fileName: 'IMG_1.jpg',
      folderPath: 'Trips',
    });
    expect(await uploads.filer.file(add)).toMatchObject({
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
    const { hostDb, root, uploads } = await openPrimaryLibrary({
      'other-ends.dat': library,
      'same-ends.dat': makeBytes(SIZE, 4),
    });

    // Same size, other ends: told apart by two short reads, so nothing is hashed.
    const otherEnds = await stageUpload(uploads, makeBytes(SIZE, 5), {
      fileName: 'a.dat',
      folderPath: '.',
    });
    expect(await uploads.filer.file(otherEnds)).toMatchObject({ kind: 'filed', path: 'a.dat' });
    expect(await hasKeptHash(hostDb, root, 'other-ends.dat')).toBe(false);

    // Same size and ends, another middle: told apart only by the library file's full hash.
    const middle = await stageUpload(uploads, sameEnds, { fileName: 'b.dat', folderPath: '.' });
    expect(await uploads.filer.file(middle)).toMatchObject({ kind: 'filed', path: 'b.dat' });
    expect(await hasKeptHash(hostDb, root, 'same-ends.dat')).toBe(true);
  });

  it('keeps one copy of a file the library already holds, and says where it is', async () => {
    const bytes = makeBytes(SIZE, 6);
    const { root, uploads } = await openPrimaryLibrary({ '2019/Beach/IMG_0412.jpg': bytes });
    const add = await stageUpload(uploads, bytes, { fileName: 'copy.jpg', folderPath: 'Inbox' });

    expect(await uploads.filer.file(add)).toMatchObject({
      kind: 'already-there',
      path: '2019/Beach/IMG_0412.jpg',
    });
    expect((await readdir(root)).toSorted()).toEqual(['.prism-uploads', '2019']);
    expect(await readdir(uploads.staging.folder)).toEqual([]);
  });

  it('keeps one copy when two devices add the same file to two folders', async () => {
    const { uploads } = await openPrimaryLibrary({});
    const bytes = makeBytes(SIZE, 7);
    const first = await stageUpload(uploads, bytes, { fileName: 'IMG_9.jpg', folderPath: 'Mac' });
    const filed = await uploads.filer.file(first);
    const second = await stageUpload(uploads, bytes, { fileName: 'IMG_9.jpg', folderPath: 'iPad' });
    const again = await uploads.filer.file(second);
    expect(filed).toMatchObject({ kind: 'filed', path: 'Mac/IMG_9.jpg' });
    // The same entry; the catalog may have moved on since, as it reads the file's details.
    expect(again).toEqual({ ...filed, change: expect.anything(), kind: 'already-there' });
  });

  it('says what it can’t file: an upload not staged, or a place inside a file', async () => {
    const { uploads } = await openPrimaryLibrary({ 'notes.txt': Buffer.from('a file') });
    const bytes = makeBytes(SIZE, 8);
    const notStaged = {
      contentHash: hashOfBytes(bytes),
      fileName: 'IMG_2.jpg',
      folderPath: '.',
      sizeBytes: SIZE,
    };
    expect(await uploads.filer.file(notStaged)).toEqual({ kind: 'not-uploaded' });

    const add = await stageUpload(uploads, bytes, {
      fileName: 'IMG_2.jpg',
      folderPath: 'notes.txt/inside',
    });
    expect(await uploads.filer.file(add)).toMatchObject({ kind: 'cannot-file-there' });
    expect(await uploads.staging.verifiedFile(add)).not.toBeNull();
  });
});
