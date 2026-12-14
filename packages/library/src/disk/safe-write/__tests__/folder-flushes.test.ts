import { readFileState } from '#disk/safe-write/file-state';
import type { ApplyJournal } from '#disk/safe-write/journal/apply-journal';
import { SafeWriter } from '#disk/safe-write/safe-writer';
import {
  moveOriginalAside,
  startSwap,
  swapInNewFile,
  writeNewFileBeside,
} from '#disk/safe-write/swap-in-file';
import { fileIn, openJournal, tempLibrary } from './temp-library.ts';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';

// A move reaches the disk only once its folder is flushed, so each journal step that says a move
// is done, or forgets it, must come after the flush of the folders it moved between. These tests
// record the order of the two.

/**
 * Folder flushes and journal steps, in the order they happened, and the error code folder
 * flushes fail with, if any, as on a filesystem that can't flush folders.
 */
const steps = vi.hoisted(() => ({
  failFlushesWith: null as string | null,
  list: [] as string[],
  root: '',
}));

vi.mock(import('@prism/fs-native'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    flushFolder: async (folder: string) => {
      if (steps.failFlushesWith !== null) {
        const code = steps.failFlushesWith;
        throw Object.assign(new Error(`${code}: the folder can't be flushed`), { code });
      }
      await original.flushFolder(folder);
      steps.list.push(`flush ${path.relative(steps.root, folder)}`);
    },
  };
});

beforeEach(() => {
  steps.list = [];
  steps.failFlushesWith = null;
});

const RETRIES = { attempts: 2, delayMs: 1 };

/** Records each time `journal` says a swap is done, or forgets a record. */
function watchJournal(journal: ApplyJournal): ApplyJournal {
  const recordSwapped = journal.recordSwapped.bind(journal);
  const remove = journal.remove.bind(journal);
  vi.spyOn(journal, 'recordSwapped').mockImplementation((id) => {
    steps.list.push('record swapped');
    recordSwapped(id);
  });
  vi.spyOn(journal, 'remove').mockImplementation((id) => {
    steps.list.push('forget record');
    remove(id);
  });
  return journal;
}

/** A library holding `2019/photo.jpg`, with a journal on disk. */
async function libraryWithPhoto() {
  const { root, journalFile } = await tempLibrary();
  steps.root = root;
  const file = await fileIn(root, '2019/photo.jpg', 'old photo');
  return { file, journal: openJournal(journalFile), journalFile, root };
}

/** Swaps `2019/photo.jpg` for a copy that reads `new photo`. */
async function swapPhoto({ file, journal, root }: Awaited<ReturnType<typeof libraryWithPhoto>>) {
  const { size, mtimeMs } = await stat(file);
  return swapInNewFile({
    journal: watchJournal(journal),
    request: {
      expected: { mtimeMs, size },
      file,
      writeNewFile: (newFile) => writeFile(newFile, 'new photo'),
    },
    retries: RETRIES,
    root,
  });
}

test('a swap on a filesystem that can’t flush folders, such as a share, still finishes', async () => {
  const library = await libraryWithPhoto();
  steps.failFlushesWith = 'ENOTSUP';
  await expect(swapPhoto(library)).resolves.toMatchObject({ kind: 'swapped' });
  await expect(readFile(library.file, 'utf8')).resolves.toBe('new photo');
  expect(library.journal.count()).toBe(0);
});

test('a flush that fails for another reason stops the swap, keeping its record for recovery', async () => {
  const library = await libraryWithPhoto();
  steps.failFlushesWith = 'EIO';
  await expect(swapPhoto(library)).rejects.toMatchObject({ code: 'EIO' });
  expect(steps.list).not.toContain('record swapped');
  expect(library.journal.count()).toBe(1);
});

test('a swap flushes both folders before it records the swap done, and the aside folder before it forgets it', async () => {
  const swapped = await swapPhoto(await libraryWithPhoto());
  expect(swapped).toMatchObject({ kind: 'swapped' });
  expect(steps.list).toEqual([
    'flush 2019',
    'flush .prism-aside',
    'record swapped',
    'flush .prism-aside',
    'forget record',
  ]);
});

test('recovery flushes each move it finishes before it records or forgets it', async () => {
  const { file, journal, journalFile, root } = await libraryWithPhoto();
  const before = await readFileState(file);
  const swap = startSwap({ before, file, journal, root });
  const written = await writeNewFileBeside(
    swap,
    (newFile) => writeFile(newFile, 'new photo'),
    journal,
  );
  // Stopped between the two moves, as a power cut would.
  await moveOriginalAside(written, RETRIES);
  journal.close();

  const next = watchJournal(openJournal(journalFile));
  const outcomes = await new SafeWriter({
    busyRetries: RETRIES,
    openJournal: () => Promise.resolve(next),
    root,
  }).recoverUnfinishedWrites();
  expect(outcomes).toMatchObject([{ kind: 'swapped' }]);
  expect(steps.list).toEqual([
    'flush 2019',
    'flush .prism-aside',
    'record swapped',
    'flush .prism-aside',
    'forget record',
  ]);
});

test('recovery flushes an original it puts back before it forgets the record', async () => {
  const { file, journal, journalFile, root } = await libraryWithPhoto();
  const before = await readFileState(file);
  const swap = startSwap({ before, file, journal, root });
  // Stopped before the new copy was written whole, with the original already aside.
  await moveOriginalAside({ ...swap, newFileId: '0' }, RETRIES);
  journal.close();

  const next = watchJournal(openJournal(journalFile));
  const outcomes = await new SafeWriter({
    busyRetries: RETRIES,
    openJournal: () => Promise.resolve(next),
    root,
  }).recoverUnfinishedWrites();
  expect(outcomes).toEqual([{ kind: 'undone', path: '2019/photo.jpg' }]);
  expect(steps.list).toEqual(['flush 2019', 'flush .prism-aside', 'forget record']);
});
