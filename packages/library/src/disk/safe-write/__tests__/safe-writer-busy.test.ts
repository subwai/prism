import { SafeWriter } from '#disk/safe-write/safe-writer';
import { fileIn, openJournal, tempLibrary } from './temp-library.ts';
import { readFile, stat } from 'node:fs/promises';
import { beforeEach, expect, test, vi } from 'vitest';

// macOS and Linux have no lock another writer must respect, so these tests stand in for the
// Windows collision: the lock's open fails with `FileInUseError` for as long as `busy.opens` says.

const busy = vi.hoisted(() => ({ opens: 0 }));

vi.mock(import('@prism/fs-native'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    openWithWriteLock: (file: string) => {
      if (busy.opens > 0) {
        busy.opens -= 1;
        return Promise.reject(new original.FileInUseError('EBUSY: the file is in use'));
      }
      return original.openWithWriteLock(file);
    },
  };
});

beforeEach(() => {
  busy.opens = 0;
});

async function photoAndWriter() {
  const { root, journalFile } = await tempLibrary();
  const file = await fileIn(root, '2019/photo.jpg', 'rating=1 rest');
  const journal = openJournal(journalFile);
  const writer = new SafeWriter({
    busyRetries: { attempts: 3, delayMs: 5 },
    openJournal: () => Promise.resolve(journal),
    root,
  });
  const { size, mtimeMs } = await stat(file);
  const write = () =>
    writer.changeInPlace({
      expected: { mtimeMs, size },
      file,
      planChanges: () =>
        Promise.resolve({
          changes: [{ after: Buffer.from('4'), before: Buffer.from('1'), position: 7 }],
          kind: 'in-place',
        }),
    });
  return { file, journal, write };
}

test('a write that finds the file in use tries again, and goes through once it is free', async () => {
  const { file, write } = await photoAndWriter();
  busy.opens = 2;
  await expect(write()).resolves.toMatchObject({ kind: 'written' });
  await expect(readFile(file, 'utf8')).resolves.toBe('rating=4 rest');
});

test('a file in use at every try is reported busy, never dropped quietly', async () => {
  const { file, journal, write } = await photoAndWriter();
  busy.opens = 3;
  await expect(write()).resolves.toEqual({ kind: 'busy' });
  await expect(readFile(file, 'utf8')).resolves.toBe('rating=1 rest');
  expect(journal.count()).toBe(0);
});
