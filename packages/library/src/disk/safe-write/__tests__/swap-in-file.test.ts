import { readFileState } from '#disk/safe-write/file-state';
import { swapInNewFile } from '#disk/safe-write/swap-in-file';
import { fileIn, tempLibrary } from './temp-library.ts';
import { execFileSync } from 'node:child_process';
import { readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

const RETRIES = { attempts: 2, delayMs: 1 };

/**
 * A library holding `2019/photo.jpg`, and a swap of it that writes `newContents`.
 * `expected` is the photo as the caller saw it, read when the swap starts unless given.
 */
async function photoToSwap(newContents = 'new photo, rated') {
  const { root } = await tempLibrary();
  const file = await fileIn(root, '2019/photo.jpg', 'old photo');
  const swap = async ({
    writeNewFile = (newFile: string) => writeFile(newFile, newContents),
    expected,
  }: {
    writeNewFile?: (newFile: string) => Promise<void>;
    expected?: { size: number; mtimeMs: number };
  } = {}) => {
    const { size, mtimeMs } = expected ?? (await stat(file));
    return swapInNewFile({
      request: { expected: { mtimeMs, size }, file, writeNewFile },
      retries: RETRIES,
    });
  };
  return { file, root, swap };
}

test('the new copy takes the file’s name, its new file ID is given, and nothing is left behind', async () => {
  const { file, swap } = await photoToSwap();
  const before = await readFileState(file);
  const swapped = await swap();
  expect(swapped).toMatchObject({ kind: 'swapped', oldFileId: before.fileId });
  const after = await readFileState(file);
  expect(swapped).toMatchObject({ after });
  expect(after.fileId).not.toBe(before.fileId);
  await expect(readFile(file, 'utf8')).resolves.toBe('new photo, rated');
  await expect(readdir(path.dirname(file))).resolves.toEqual(['photo.jpg']);
});

test('a file written while its new copy was made is not swapped, and is left as it was', async () => {
  const { file, swap } = await photoToSwap();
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
});

test('a file written since the caller read it is not swapped, and its new copy is deleted', async () => {
  const { file, swap } = await photoToSwap();
  const expected = await stat(file);
  await writeFile(file, 'another app’s edit, longer');
  await expect(swap({ expected })).resolves.toMatchObject({ kind: 'file-changed' });
  await expect(readFile(file, 'utf8')).resolves.toBe('another app’s edit, longer');
  await expect(readdir(path.dirname(file))).resolves.toEqual(['photo.jpg']);
});

test('a new copy that fails to be written is deleted, and the file is left as it was', async () => {
  const { file, swap } = await photoToSwap();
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
});

test('the new copy’s modified time comes after the original’s, even one ahead of the clock', async () => {
  const { file, swap } = await photoToSwap();
  const ahead = new Date(Date.now() + 60_000);
  await utimes(file, ahead, ahead);
  await swap();
  expect((await stat(file)).mtimeMs).toBeGreaterThan(ahead.getTime());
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
