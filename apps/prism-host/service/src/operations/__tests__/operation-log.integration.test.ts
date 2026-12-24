import {
  applyNotes,
  MEDIA,
  openPrimaryLibrary,
  TEST_HOST_KEY,
} from '#notes/__tests__/primary-library';
import { identityOf, makeNote, pairDevice, sendNotes } from '#notes/__tests__/test-notes';
import { hashOfBytes, makeBytes, streamOf } from '#notes/uploads/__tests__/upload-temp';
import { keepTestPrimaryRecord, readLoggedEntries } from '#operations/__tests__/test-operations';
import { defaultTrashChoices } from '@prism/shared';
import { hashTrashPlan } from '@prism/sync';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const TRASH_DEFAULTS = defaultTrashChoices().defaults;

/** The file at `id` as the log describes it. */
async function stateOf(root: string, id: string) {
  const { mtimeMs, size } = await stat(path.join(root, id));
  return { modifiedTimeMs: mtimeMs, sizeBytes: size };
}

/** The paths the log says went to the Trash, in order. */
function trashedPaths(hostDb: Parameters<typeof readLoggedEntries>[0]): string[] {
  return readLoggedEntries(hostDb).flatMap(({ change }) =>
    change.kind === 'trash' ? [change.fromPath] : [],
  );
}

describe('the operation log', () => {
  it('logs every change an applied note made, in order', async () => {
    const { hostDb, notes, root, runtime } = await openPrimaryLibrary({
      'Trips/beach.jpg': MEDIA.photo,
      'Trips/clip.mp4': MEDIA.clip,
      'Trips/old.jpg': MEDIA.photo,
      'Trips/rename-me.jpg': MEDIA.photo,
    });
    const laptop = pairDevice(hostDb, 'laptop');
    keepTestPrimaryRecord(hostDb, { hostKey: TEST_HOST_KEY, owner: laptop });
    const old = await identityOf(root, 'Trips/old.jpg');
    const beach = await stateOf(root, 'Trips/beach.jpg');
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
        file: await identityOf(root, 'Trips/clip.mp4'),
        kind: 'rate-file',
        rating: 3,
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

    const entries = readLoggedEntries(hostDb);
    expect(entries.map(({ change }) => change.kind)).toEqual([
      'change-file',
      'change-file',
      'move',
      'trash',
      'add-file',
    ]);
    expect(entries.map(({ sequence }) => sequence)).toEqual([1, 2, 3, 4, 5]);
    for (const entry of entries) {
      expect(entry).toMatchObject({ epoch: 1, primaryNumber: 1, source: 'prism' });
    }
    const [rating, videoRating, rename, trash, add] = entries.map(({ change }) => change);
    expect(rating).toMatchObject({
      after: await stateOf(root, 'Trips/beach.jpg'),
      before: beach,
      changedRanges: expect.any(Array),
      path: 'Trips/beach.jpg',
    });
    expect(videoRating).toMatchObject({
      after: await stateOf(root, 'Trips/clip.mp4'),
      changedRanges: expect.any(Array),
      path: 'Trips/clip.mp4',
    });
    expect(rename).toMatchObject({
      fromPath: 'Trips/rename-me.jpg',
      target: { file: await stateOf(root, 'Trips/renamed.jpg'), kind: 'file' },
      toPath: 'Trips/renamed.jpg',
    });
    expect(trash).toMatchObject({ fromPath: 'Trips/old.jpg', target: { kind: 'file' } });
    if (trash?.kind !== 'trash') {
      throw new Error('Expected a Trash entry.');
    }
    expect(trash.trashPath).toMatch(/^\.prism-trash\/.+\/old\.jpg$/u);
    expect(add).toMatchObject({
      file: await stateOf(root, 'Trips/new.bin'),
      path: 'Trips/new.bin',
    });
  });

  it('counts the files at any depth inside a folder it moves', async () => {
    const { hostDb, notes } = await openPrimaryLibrary({
      'Trips/Day 1/a.jpg': MEDIA.photo,
      'Trips/Day 1/b.jpg': MEDIA.photo,
      'Trips/c.jpg': MEDIA.photo,
    });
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
    expect(trashedPaths(hostDb)).toEqual(['Trips/A/one.jpg']);

    cutShort.mockRestore();
    offline.mockRestore();
    await applyNotes(notes);
    expect(trashedPaths(hostDb)).toEqual(['Trips/A/one.jpg', 'Trips/B/two.jpg']);
  });

  it('logs an outside change before Prism’s own edit of the same file', async () => {
    const { hostDb, notes, root, runtime } = await openPrimaryLibrary({ 'a.jpg': MEDIA.photo });
    const laptop = pairDevice(hostDb, 'laptop');
    keepTestPrimaryRecord(hostDb, { hostKey: TEST_HOST_KEY, owner: laptop });
    // The watcher found the photo, which still waits for its quiet time.
    const file = await stateOf(root, 'a.jpg');
    runtime.primary?.outsideChanges.record([{ file, kind: 'add-file', path: 'a.jpg' }]);
    sendNotes(hostDb, laptop, [
      makeNote(laptop, { file: await identityOf(root, 'a.jpg'), kind: 'rate-file', rating: 3 }),
    ]);
    await applyNotes(notes);
    expect(readLoggedEntries(hostDb)).toMatchObject([
      { change: { file, kind: 'add-file' }, source: 'outside' },
      { change: { before: file, kind: 'change-file' }, source: 'prism' },
    ]);
  });

  it('logs nothing on a host that no primary record names', async () => {
    const { hostDb, notes, root } = await openPrimaryLibrary({ 'a.jpg': MEDIA.photo });
    const laptop = pairDevice(hostDb, 'laptop');
    sendNotes(hostDb, laptop, [
      makeNote(laptop, { file: await identityOf(root, 'a.jpg'), kind: 'rate-file', rating: 3 }),
    ]);
    await applyNotes(notes);
    expect(readLoggedEntries(hostDb)).toEqual([]);
  });
});
