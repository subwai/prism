import { readFileState } from '#disk/safe-write/file-state';
import type { ApplyJournal } from '#disk/safe-write/journal/apply-journal';
import { SafeWriter } from '#disk/safe-write/safe-writer';
import {
  moveNewFileIn,
  moveOriginalAside,
  startSwap,
  type SwapUnderWay,
  writeNewFileBeside,
  type WrittenSwap,
} from '#disk/safe-write/swap-in-file';
import { fileIn, openJournal, tempLibrary } from './temp-library.ts';
import { PRISM_ASIDE } from '@prism/media';
import { mkdir, readdir, readFile, rename, rm, unlink, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

// Each test stops a write between two of its steps, as a crash or power cut would, closes the
// journal as the writer's process ending would, and then recovers with a new writer.

const RETRIES = { attempts: 2, delayMs: 1 };

/** A library holding `2019/photo.jpg` with `contents`, and the journal a writer had open. */
async function libraryWithPhoto(contents: string) {
  const { root, journalFile } = await tempLibrary();
  const file = await fileIn(root, '2019/photo.jpg', contents);
  return { file, journal: openJournal(journalFile), journalFile, root };
}

/** Closes `journal`, as a crashed writer's process ending does, and recovers with a new writer. */
async function recoverAfterCrash({
  journal,
  journalFile,
  root,
}: {
  journal: ApplyJournal;
  journalFile: string;
  root: string;
}) {
  journal.close();
  const next = openJournal(journalFile);
  const outcomes = await new SafeWriter({
    busyRetries: RETRIES,
    openJournal: () => Promise.resolve(next),
    root,
  }).recoverUnfinishedWrites();
  return { outcomes, recordsLeft: next.count() };
}

describe('a change in place', () => {
  const OLD = 'rating=abcd rest';
  const CHANGE = { after: Buffer.from('wxyz'), before: Buffer.from('abcd'), position: 7 };

  /** Records the change in the journal, as the writer does just before it writes. */
  async function recordedChange() {
    const library = await libraryWithPhoto(OLD);
    const before = await readFileState(library.file);
    library.journal.recordInPlace({ before, changes: [CHANGE], path: '2019/photo.jpg' });
    return { ...library, before };
  }

  test('stopped before writing is undone, which leaves the photo as it was', async () => {
    const library = await recordedChange();
    await expect(recoverAfterCrash(library)).resolves.toEqual({
      outcomes: [{ kind: 'undone', path: '2019/photo.jpg' }],
      recordsLeft: 0,
    });
    await expect(readFile(library.file, 'utf8')).resolves.toBe(OLD);
  });

  test('stopped after writing, before the time moved, is finished by moving the time forward', async () => {
    const library = await recordedChange();
    await writeFile(library.file, 'rating=wxyz rest');
    const before = new Date(library.before.mtimeMs);
    await utimes(library.file, before, before);
    await expect(recoverAfterCrash(library)).resolves.toEqual({
      outcomes: [{ kind: 'written', path: '2019/photo.jpg' }],
      recordsLeft: 0,
    });
    await expect(readFile(library.file, 'utf8')).resolves.toBe('rating=wxyz rest');
    expect((await readFileState(library.file)).mtimeMs).toBeGreaterThan(library.before.mtimeMs);
  });

  test('stopped partway through the write gets its old bytes back', async () => {
    const library = await recordedChange();
    await writeFile(library.file, 'rating=wxcd rest');
    await expect(recoverAfterCrash(library)).resolves.toMatchObject({
      outcomes: [{ kind: 'undone' }],
      recordsLeft: 0,
    });
    await expect(readFile(library.file, 'utf8')).resolves.toBe(OLD);
  });

  test('changed by someone else since is left as they left it', async () => {
    const library = await recordedChange();
    await writeFile(library.file, 'rating=qqqq rest');
    await expect(recoverAfterCrash(library)).resolves.toMatchObject({
      outcomes: [{ kind: 'changed-since' }],
      recordsLeft: 0,
    });
    await expect(readFile(library.file, 'utf8')).resolves.toBe('rating=qqqq rest');
  });

  test('to a photo that is gone since is dropped', async () => {
    const library = await recordedChange();
    await unlink(library.file);
    await expect(recoverAfterCrash(library)).resolves.toMatchObject({
      outcomes: [{ kind: 'gone' }],
      recordsLeft: 0,
    });
  });
});

/** Starts a swap of the photo, as the writer does, ready to stop after any step. */
async function startedSwap() {
  const library = await libraryWithPhoto('old photo');
  const swap = startSwap({
    before: await readFileState(library.file),
    file: library.file,
    journal: library.journal,
    root: library.root,
  });
  const writeNew = (): Promise<WrittenSwap> =>
    writeNewFileBeside(swap, (newFile) => writeFile(newFile, 'new photo'), library.journal);
  return { ...library, swap, writeNew };
}

/** The names in the photo's folder and in the aside folder. */
async function namesLeft({ root, swap }: { root: string; swap: SwapUnderWay }) {
  const aside = path.join(root, PRISM_ASIDE);
  return {
    aside: await readdir(aside).catch(() => []),
    folder: await readdir(path.dirname(swap.file)),
  };
}

describe('a swap', () => {
  test('stopped before its new copy was written is undone', async () => {
    const library = await startedSwap();
    await writeFile(library.swap.newFile, 'half a new ph');
    await expect(recoverAfterCrash(library)).resolves.toMatchObject({
      outcomes: [{ kind: 'undone' }],
      recordsLeft: 0,
    });
    await expect(readFile(library.file, 'utf8')).resolves.toBe('old photo');
    await expect(namesLeft(library)).resolves.toEqual({ aside: [], folder: ['photo.jpg'] });
  });

  test('stopped with its new copy written, before the original moved, is undone', async () => {
    const library = await startedSwap();
    await library.writeNew();
    await expect(recoverAfterCrash(library)).resolves.toMatchObject({
      outcomes: [{ kind: 'undone' }],
    });
    await expect(readFile(library.file, 'utf8')).resolves.toBe('old photo');
    await expect(namesLeft(library)).resolves.toEqual({ aside: [], folder: ['photo.jpg'] });
  });

  test('stopped between moving the original aside and moving the copy in is finished', async () => {
    const library = await startedSwap();
    const written = await library.writeNew();
    await moveOriginalAside(written, RETRIES);
    const { outcomes, recordsLeft } = await recoverAfterCrash(library);
    expect(outcomes).toEqual([
      {
        kind: 'swapped',
        newFileId: written.newFileId,
        oldFileId: written.before.fileId,
        path: '2019/photo.jpg',
      },
    ]);
    expect(recordsLeft).toBe(0);
    await expect(readFile(library.file, 'utf8')).resolves.toBe('new photo');
    await expect(namesLeft(library)).resolves.toEqual({ aside: [], folder: ['photo.jpg'] });
  });

  test('stopped after moving the copy in, before deleting the original, is finished', async () => {
    const library = await startedSwap();
    const written = await library.writeNew();
    await moveOriginalAside(written, RETRIES);
    await moveNewFileIn(written, RETRIES);
    await expect(recoverAfterCrash(library)).resolves.toMatchObject({
      outcomes: [{ kind: 'swapped', newFileId: written.newFileId }],
      recordsLeft: 0,
    });
    await expect(readFile(library.file, 'utf8')).resolves.toBe('new photo');
    await expect(namesLeft(library)).resolves.toEqual({ aside: [], folder: ['photo.jpg'] });
  });

  test('stopped after deleting the original, before deleting the record, is finished', async () => {
    const library = await startedSwap();
    const written = await library.writeNew();
    await moveOriginalAside(written, RETRIES);
    await moveNewFileIn(written, RETRIES);
    await rm(written.asideFile);
    await expect(recoverAfterCrash(library)).resolves.toMatchObject({
      outcomes: [{ kind: 'swapped', newFileId: written.newFileId }],
      recordsLeft: 0,
    });
    await expect(readFile(library.file, 'utf8')).resolves.toBe('new photo');
  });

  test('whose name another file took puts the original beside it, where the library lists it', async () => {
    const library = await startedSwap();
    const written = await library.writeNew();
    await moveOriginalAside(written, RETRIES);
    await writeFile(library.file, 'another app’s new file');
    await expect(recoverAfterCrash(library)).resolves.toEqual({
      outcomes: [
        {
          besidePath: '2019/photo (restored).jpg',
          kind: 'original-beside',
          path: '2019/photo.jpg',
        },
      ],
      recordsLeft: 0,
    });
    await expect(readFile(library.file, 'utf8')).resolves.toBe('another app’s new file');
    const beside = path.join(path.dirname(library.file), 'photo (restored).jpg');
    await expect(readFile(beside, 'utf8')).resolves.toBe('old photo');
    const names = await namesLeft(library);
    expect(names.aside).toEqual([]);
    expect(names.folder.toSorted()).toEqual(['photo (restored).jpg', 'photo.jpg']);
  });
});

/** A swap that is done and checked, stopped before its original was deleted. */
async function swapLeftToClean() {
  const library = await startedSwap();
  const written = await library.writeNew();
  await moveOriginalAside(written, RETRIES);
  await moveNewFileIn(written, RETRIES);
  library.journal.recordSwapped(written.entryId);
  return { ...library, written };
}

describe('an original left to delete', () => {
  test('is deleted, and not brought back for a photo renamed since', async () => {
    const library = await swapLeftToClean();
    await rename(library.file, path.join(path.dirname(library.file), 'renamed.jpg'));
    await expect(recoverAfterCrash(library)).resolves.toMatchObject({
      outcomes: [{ kind: 'swapped', newFileId: library.written.newFileId }],
      recordsLeft: 0,
    });
    await expect(namesLeft(library)).resolves.toEqual({ aside: [], folder: ['renamed.jpg'] });
  });

  test('that the disk refuses to delete keeps its record, and holds up no other recovery', async () => {
    const library = await swapLeftToClean();
    // A folder in its place makes the delete fail on every system.
    await rm(library.written.asideFile);
    await mkdir(library.written.asideFile);
    const other = await fileIn(library.root, '2019/other.jpg', 'rating=1');
    library.journal.recordInPlace({
      before: await readFileState(other),
      changes: [{ after: Buffer.from('4'), before: Buffer.from('1'), position: 7 }],
      path: '2019/other.jpg',
    });
    await expect(recoverAfterCrash(library)).resolves.toMatchObject({
      outcomes: [
        { kind: 'failed', path: '2019/photo.jpg' },
        { kind: 'undone', path: '2019/other.jpg' },
      ],
      recordsLeft: 1,
    });
  });
});

test('recovery leaves alone the changes of the writer doing it', async () => {
  const library = await libraryWithPhoto('rating=1 rest');
  const writer = new SafeWriter({
    busyRetries: RETRIES,
    openJournal: () => Promise.resolve(library.journal),
    root: library.root,
  });
  library.journal.recordInPlace({
    before: await readFileState(library.file),
    changes: [{ after: Buffer.from('4'), before: Buffer.from('1'), position: 7 }],
    path: '2019/photo.jpg',
  });
  await expect(writer.recoverUnfinishedWrites()).resolves.toEqual([]);
  expect(library.journal.count()).toBe(1);
});
