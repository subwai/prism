import {
  applyNotes,
  MEDIA,
  openPrimaryLibrary,
  TEST_HOST_KEY,
} from '#notes/__tests__/primary-library';
import { identityOf, makeNote, pairDevice, sendNotes } from '#notes/__tests__/test-notes';
import { hashOfBytes, makeBytes, streamOf } from '#notes/uploads/__tests__/upload-temp';
import { keepTestPrimaryRecord, readLoggedEntries } from '#operations/__tests__/test-operations';
import type { OperationLogger } from '#operations/operation-logger';
import { countPendingOperations } from '#repositories/pending-operations';
import { defaultTrashChoices } from '@prism/shared';
import { BlockHasher, hashOperation, hashTrashPlan } from '@prism/sync';
import { appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const TRASH_DEFAULTS = defaultTrashChoices().defaults;

/** The content hash of the file at `id`, as a mirror would work it out from its bytes. */
async function contentHashOf(root: string, id: string): Promise<string> {
  const hasher = new BlockHasher();
  const file = path.join(root, ...id.split('/'));
  hasher.update(await readFile(file));
  return hasher.finish().contentHash;
}

/** The paths the log says went to the Trash, in order. */
function trashedPaths(hostDb: Parameters<typeof readLoggedEntries>[0]): string[] {
  return readLoggedEntries(hostDb).flatMap(({ change }) =>
    change.kind === 'trash' ? [change.fromPath] : [],
  );
}

/** Logs every change waiting, and waits until it has. */
async function logChanges(operations: OperationLogger): Promise<void> {
  operations.wake();
  await operations.whenIdle();
}

describe('the operation log', () => {
  it('logs every change an applied note made, in order, each linked to the one before', async () => {
    const { hostDb, notes, root, runtime } = await openPrimaryLibrary({
      'Trips/beach.jpg': MEDIA.photo,
      'Trips/clip.mp4': MEDIA.clip,
      'Trips/old.jpg': MEDIA.photo,
      'Trips/rename-me.jpg': MEDIA.photo,
    });
    const operations = runtime.primary?.operations as OperationLogger;
    const laptop = pairDevice(hostDb, 'laptop');
    keepTestPrimaryRecord(hostDb, { hostKey: TEST_HOST_KEY, owner: laptop });
    const old = await identityOf(root, 'Trips/old.jpg');
    const bytes = makeBytes(50_000);
    const upload = { contentHash: hashOfBytes(bytes), sizeBytes: bytes.byteLength };
    await runtime.primary?.uploads.staging.receive(upload, { body: streamOf(bytes), offset: 0 });
    sendNotes(hostDb, laptop, [
      makeNote(laptop, {
        file: await identityOf(root, 'Trips/beach.jpg'),
        kind: 'rate-file',
        rating: 4,
      }),
      // A folder's rating is kept in the catalog, so it changes no file and logs nothing.
      makeNote(laptop, {
        folder: { fileIdHint: null, path: 'Trips' },
        kind: 'rate-folder',
        rating: 5,
      }),
      makeNote(laptop, {
        action: 'add',
        file: await identityOf(root, 'Trips/clip.mp4'),
        keyword: 'Beach',
        kind: 'change-keyword',
      }),
      makeNote(laptop, {
        file: await identityOf(root, 'Trips/rename-me.jpg'),
        kind: 'rename-file',
        newName: 'renamed.jpg',
      }),
      makeNote(laptop, {
        kind: 'trash',
        planHash: hashTrashPlan([old.path]),
        plannedEntries: [old],
        scope: {
          decisions: {},
          defaults: TRASH_DEFAULTS,
          depth: 'direct',
          filter: {},
          folderPath: 'Trips',
          search: 'old',
        },
      }),
      makeNote(laptop, { ...upload, fileName: 'new.bin', folderPath: 'Trips', kind: 'add-file' }),
    ]);

    await applyNotes(notes);
    await logChanges(operations);

    const entries = readLoggedEntries(hostDb);
    expect(entries.map(({ change }) => change.kind)).toEqual([
      'change-file',
      'change-file',
      'move',
      'trash',
      'add-file',
    ]);
    expect(entries.map(({ sequence }) => sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(entries[0]?.previousHash).toBeNull();
    for (const [index, entry] of entries.entries()) {
      expect(entry).toMatchObject({ epoch: 1, primaryNumber: 1, source: 'prism' });
      const previous = entries[index - 1];
      if (previous) {
        expect(entry.previousHash).toBe(hashOperation(JSON.stringify(previous)));
      }
    }
    const [rating, keyword, rename, trash, add] = entries.map(({ change }) => change);
    // Nothing read the photo before its rating, so only its size and time say what it was.
    expect(rating).toMatchObject({
      after: { contentHash: await contentHashOf(root, 'Trips/beach.jpg') },
      before: { contentHash: null },
      path: 'Trips/beach.jpg',
    });
    expect(keyword).toMatchObject({
      after: { contentHash: await contentHashOf(root, 'Trips/clip.mp4') },
      path: 'Trips/clip.mp4',
    });
    expect(rename).toMatchObject({
      fromPath: 'Trips/rename-me.jpg',
      target: { file: { contentHash: null }, kind: 'file' },
      toPath: 'Trips/renamed.jpg',
    });
    expect(trash).toMatchObject({ fromPath: 'Trips/old.jpg', target: { kind: 'file' } });
    if (trash?.kind !== 'trash') {
      throw new Error('Expected a Trash entry.');
    }
    expect(trash.trashPath).toMatch(/^\.prism-trash\/.+\/old\.jpg$/u);
    expect(add).toMatchObject({
      file: { contentHash: await contentHashOf(root, 'Trips/new.bin'), sizeBytes: 50_000 },
      path: 'Trips/new.bin',
    });
    expect(countPendingOperations(hostDb)).toBe(0);
  });

  it('knows a file’s hash before its next change, after its folder was renamed', async () => {
    const { hostDb, notes, root, runtime } = await openPrimaryLibrary({
      'Trips/a.jpg': MEDIA.photo,
      'Trips/b.jpg': MEDIA.photo,
    });
    const operations = runtime.primary?.operations as OperationLogger;
    const laptop = pairDevice(hostDb, 'laptop');
    keepTestPrimaryRecord(hostDb, { hostKey: TEST_HOST_KEY, owner: laptop });
    sendNotes(hostDb, laptop, [
      makeNote(laptop, {
        file: await identityOf(root, 'Trips/a.jpg'),
        kind: 'rate-file',
        rating: 2,
      }),
    ]);
    await applyNotes(notes);
    await logChanges(operations);
    const ratedHash = await contentHashOf(root, 'Trips/a.jpg');
    sendNotes(hostDb, laptop, [
      makeNote(laptop, {
        folder: { fileIdHint: null, path: 'Trips' },
        kind: 'rename-folder',
        newName: 'Holiday',
      }),
    ]);
    await applyNotes(notes);
    sendNotes(hostDb, laptop, [
      makeNote(laptop, {
        file: await identityOf(root, 'Holiday/a.jpg'),
        kind: 'rate-file',
        rating: 5,
      }),
    ]);
    await applyNotes(notes);
    await logChanges(operations);

    const changes = readLoggedEntries(hostDb).map(({ change }) => change);
    expect(changes).toMatchObject([
      { kind: 'change-file', path: 'Trips/a.jpg' },
      // The folder's file count is left out: the watcher can briefly list the rating's hidden new
      // copy in the folder, so the count depends on its timing.
      { fromPath: 'Trips', kind: 'move', target: { kind: 'folder' }, toPath: 'Holiday' },
      { before: { contentHash: ratedHash }, kind: 'change-file', path: 'Holiday/a.jpg' },
    ]);
  });

  it('counts the files at any depth inside a folder it moves', async () => {
    const { hostDb, notes, runtime } = await openPrimaryLibrary({
      'Trips/Day 1/a.jpg': MEDIA.photo,
      'Trips/Day 1/b.jpg': MEDIA.photo,
      'Trips/c.jpg': MEDIA.photo,
    });
    const operations = runtime.primary?.operations as OperationLogger;
    const laptop = pairDevice(hostDb, 'laptop');
    keepTestPrimaryRecord(hostDb, { hostKey: TEST_HOST_KEY, owner: laptop });
    sendNotes(hostDb, laptop, [
      makeNote(laptop, {
        folder: { fileIdHint: null, path: 'Trips' },
        kind: 'rename-folder',
        newName: 'Holiday',
      }),
    ]);
    await applyNotes(notes);
    await logChanges(operations);

    // Three files; the folder inside isn't counted.
    expect(readLoggedEntries(hostDb).map(({ change }) => change)).toMatchObject([
      { kind: 'move', target: { fileCount: 3, kind: 'folder' } },
    ]);
  });

  it('logs what a Trash run moved before the library went away, and the rest once it is back', async () => {
    const { hostDb, notes, root, runtime } = await openPrimaryLibrary({
      // A file in each folder stays, so the plan sends files, not whole folders, to the Trash.
      'Trips/A/keep.bin': Buffer.from('kept'),
      'Trips/A/one.jpg': MEDIA.photo,
      'Trips/B/keep.bin': Buffer.from('kept'),
      'Trips/B/two.jpg': MEDIA.photo,
    });
    const operations = runtime.primary?.operations as OperationLogger;
    const laptop = pairDevice(hostDb, 'laptop');
    keepTestPrimaryRecord(hostDb, { hostKey: TEST_HOST_KEY, owner: laptop });
    const planned = [
      await identityOf(root, 'Trips/A/one.jpg'),
      await identityOf(root, 'Trips/B/two.jpg'),
    ];
    const planHash = hashTrashPlan(planned.map((entry) => entry.path));
    sendNotes(hostDb, laptop, [
      makeNote(laptop, {
        kind: 'trash',
        planHash,
        plannedEntries: planned,
        scope: {
          decisions: {},
          defaults: TRASH_DEFAULTS,
          depth: 'deep',
          filter: {},
          folderPath: 'Trips',
          search: '.jpg',
        },
      }),
    ]);
    // The run moves one.jpg, then can't find folder B, and from then on the library looks
    // offline, as when a share drops partway through a run.
    const { library } = runtime;
    const resolveFolder = library.resolve.bind(library);
    const checkShare = library.share.check.bind(library.share);
    let hasDropped = false;
    const cutShort = vi.spyOn(library, 'resolve').mockImplementation((folderId) => {
      if (folderId !== 'Trips/B') {
        return resolveFolder(folderId);
      }
      hasDropped = true;
      return Promise.reject(new Error('The share went away.'));
    });
    const offline = vi
      .spyOn(library.share, 'check')
      .mockImplementation(() => (hasDropped ? Promise.resolve('offline') : checkShare()));

    await applyNotes(notes);
    await logChanges(operations);
    expect(trashedPaths(hostDb)).toEqual(['Trips/A/one.jpg']);

    cutShort.mockRestore();
    offline.mockRestore();
    await applyNotes(notes);
    await logChanges(operations);
    expect(trashedPaths(hostDb)).toEqual(['Trips/A/one.jpg', 'Trips/B/two.jpg']);
  });

  it('leaves out a write the file has moved on from, and logs nothing until it is primary', async () => {
    const { hostDb, notes, root, runtime } = await openPrimaryLibrary({ 'a.jpg': MEDIA.photo });
    const operations = runtime.primary?.operations as OperationLogger;
    const laptop = pairDevice(hostDb, 'laptop');
    sendNotes(hostDb, laptop, [
      makeNote(laptop, { file: await identityOf(root, 'a.jpg'), kind: 'rate-file', rating: 3 }),
    ]);
    await applyNotes(notes);
    await logChanges(operations);
    // No primary record names this host yet, so the change waits.
    expect(readLoggedEntries(hostDb)).toEqual([]);
    expect(countPendingOperations(hostDb)).toBe(1);

    // Changed again before it was logged: its hash now would not be of what the rating left.
    await appendFile(path.join(root, 'a.jpg'), 'more');
    keepTestPrimaryRecord(hostDb, { hostKey: TEST_HOST_KEY, owner: laptop });
    await logChanges(operations);

    expect(readLoggedEntries(hostDb)).toEqual([]);
    expect(countPendingOperations(hostDb)).toBe(0);
  });
});
