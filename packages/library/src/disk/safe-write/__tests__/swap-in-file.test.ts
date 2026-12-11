import { readFileState } from '#disk/safe-write/file-state';
import { swapInNewFile } from '#disk/safe-write/swap-in-file';
import { fileIn, openJournal, tempLibrary } from './temp-library.ts';
import { PRISM_ASIDE } from '@prism/media';
import { execFileSync } from 'node:child_process';
import { readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

/** Whether deleting a file fails, as on a share that refuses it, for the test that needs it. */
const deletes = vi.hoisted(() => ({ fail: false }));

vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    unlink: (file: Parameters<typeof original.unlink>[0]) =>
      deletes.fail
        ? Promise.reject(Object.assign(new Error('EBUSY: in use'), { code: 'EBUSY' }))
        : original.unlink(file),
  };
});

const RETRIES = { attempts: 2, delayMs: 1 };

/**
 * A library holding `2019/photo.jpg`, with a journal, and a swap of it that writes `newContents`.
 * `expected` is the photo as the caller saw it, read when the swap starts unless given.
 */
async function photoToSwap(newContents = 'new photo, rated') {
  const { root, journalFile } = await tempLibrary();
  const file = await fileIn(root, '2019/photo.jpg', 'old photo');
  const journal = openJournal(journalFile);
  const swap = async ({
    writeNewFile = (newFile: string) => writeFile(newFile, newContents),
    expected,
  }: {
    writeNewFile?: (newFile: string) => Promise<void>;
    expected?: { size: number; mtimeMs: number };
  } = {}) => {
    const { size, mtimeMs } = expected ?? (await stat(file));
    return swapInNewFile({
      journal,
      request: { expected: { mtimeMs, size }, file, writeNewFile },
      retries: RETRIES,
      root,
    });
  };
  return { file, journal, root, swap };
}

test('the new copy takes the file’s name, its new file ID is given, and nothing is left behind', async () => {
  const { file, journal, root, swap } = await photoToSwap();
  const before = await readFileState(file);
  const swapped = await swap();
  expect(swapped).toMatchObject({ kind: 'swapped', oldFileId: before.fileId });
  const after = await readFileState(file);
  expect(swapped).toMatchObject({ after });
  expect(after.fileId).not.toBe(before.fileId);
  await expect(readFile(file, 'utf8')).resolves.toBe('new photo, rated');
  await expect(readdir(path.dirname(file))).resolves.toEqual(['photo.jpg']);
  await expect(readdir(path.join(root, PRISM_ASIDE))).resolves.toEqual([]);
  expect(journal.count()).toBe(0);
});

test('a file written while its new copy was made is not swapped, and is left as it was', async () => {
  const { file, journal, swap } = await photoToSwap();
  const result = await swap({
    writeNewFile: async (newFile) => {
      await writeFile(newFile, 'new photo, rated');
      // Another app's edit, at the last moment.
      await writeFile(file, 'another app’s edit');
    },
  });
  expect(result).toMatchObject({ kind: 'file-changed' });
  await expect(readFile(file, 'utf8')).resolves.toBe('another app’s edit');
  await expect(readdir(path.dirname(file))).resolves.toEqual(['photo.jpg']);
  expect(journal.count()).toBe(0);
});

test('a file written since the caller read it is not swapped, and its new copy is deleted', async () => {
  const { file, journal, swap } = await photoToSwap();
  const expected = await stat(file);
  await writeFile(file, 'another app’s edit, longer');
  await expect(swap({ expected })).resolves.toMatchObject({ kind: 'file-changed' });
  await expect(readFile(file, 'utf8')).resolves.toBe('another app’s edit, longer');
  await expect(readdir(path.dirname(file))).resolves.toEqual(['photo.jpg']);
  expect(journal.count()).toBe(0);
});

test('a new copy that fails to be written is deleted, and the file is left as it was', async () => {
  const { file, journal, swap } = await photoToSwap();
  await expect(
    swap({
      writeNewFile: async (newFile) => {
        await writeFile(newFile, 'half');
        throw new Error('ExifTool failed');
      },
    }),
  ).rejects.toThrow('ExifTool failed');
  await expect(readFile(file, 'utf8')).resolves.toBe('old photo');
  await expect(readdir(path.dirname(file))).resolves.toEqual(['photo.jpg']);
  expect(journal.count()).toBe(0);
});

test('the new copy’s modified time comes after the original’s, even one ahead of the clock', async () => {
  const { file, swap } = await photoToSwap();
  const ahead = new Date(Date.now() + 60_000);
  await utimes(file, ahead, ahead);
  await swap();
  expect((await stat(file)).mtimeMs).toBeGreaterThan(ahead.getTime());
});

test('an original that can’t be deleted is left in the aside folder, and the swap still counts', async () => {
  const { file, journal, root, swap } = await photoToSwap();
  deletes.fail = true;
  onTestFinished(() => {
    deletes.fail = false;
  });
  const swapped = await swap();
  expect(swapped).toMatchObject({ kind: 'swapped-aside-left' });
  await expect(readFile(file, 'utf8')).resolves.toBe('new photo, rated');
  const asideFile = swapped.kind === 'swapped-aside-left' ? swapped.asideFile : '';
  expect(path.dirname(asideFile)).toBe(path.join(root, PRISM_ASIDE));
  await expect(readFile(asideFile, 'utf8')).resolves.toBe('old photo');
  // Its record stays, so the next recovery tries again to delete it.
  expect(journal.count()).toBe(1);
});

// Linux has no call that sets a file's creation time.
test.skipIf(process.platform === 'linux')(
  'the file swapped in keeps the original’s creation time',
  async () => {
    const { file, swap } = await photoToSwap();
    // On a Mac, a modified time before the creation time moves the creation time back too.
    const longAgo = new Date('2019-05-01T10:00:00Z');
    await utimes(file, longAgo, longAgo);
    const { birthtimeMs } = await stat(file);
    await swap();
    expect((await stat(file)).birthtimeMs).toBe(birthtimeMs);
  },
);

test.skipIf(process.platform !== 'darwin')(
  'the file swapped in keeps its Finder tags',
  async () => {
    const { file, swap } = await photoToSwap();
    const tags = 'com.apple.metadata:_kMDItemUserTags';
    execFileSync('xattr', ['-w', tags, 'Red', file]);
    await swap();
    expect(execFileSync('xattr', ['-p', tags, file]).toString().trim()).toBe('Red');
  },
);
