import { swapInNewFile, swapPathBeside } from '#disk/swap-in-file';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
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

/** A folder holding `photo.jpg`, and a new file for it beside it. */
async function photoAndNewFile() {
  const root = await mkdtemp(path.join(tmpdir(), 'prism-swap-in-file-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const file = path.join(root, 'photo.jpg');
  await writeFile(file, 'old photo');
  const newFile = swapPathBeside(file, 'new');
  await writeFile(newFile, 'new photo, rated');
  return { file, newFile, root };
}

test('the new file takes the photo’s name, and the old one is gone', async () => {
  const { file, newFile, root } = await photoAndNewFile();
  await expect(swapInNewFile(file, newFile, await stat(file))).resolves.toEqual({
    kind: 'swapped',
  });
  await expect(readFile(file, 'utf8')).resolves.toBe('new photo, rated');
  await expect(readdir(root)).resolves.toEqual(['photo.jpg']);
});

test('a photo written since it was read is not swapped, and both files are left as they were', async () => {
  const { file, newFile, root } = await photoAndNewFile();
  const before = await stat(file);
  await writeFile(file, 'another app’s edit');
  await expect(swapInNewFile(file, newFile, before)).rejects.toThrow('changed');
  await expect(readFile(file, 'utf8')).resolves.toBe('another app’s edit');
  await expect(readdir(root)).resolves.toEqual(
    expect.arrayContaining(['photo.jpg', path.basename(newFile)]),
  );
});

test('the new file’s modified time comes after the old one’s, even one ahead of the clock', async () => {
  const { file, newFile } = await photoAndNewFile();
  const ahead = new Date(Date.now() + 60_000);
  await utimes(file, ahead, ahead);
  await swapInNewFile(file, newFile, await stat(file));
  expect((await stat(file)).mtimeMs).toBeGreaterThan(ahead.getTime());
});

test('names for the swap start with a dot and have no extension, so no view lists them', () => {
  const name = path.basename(swapPathBeside('/library/2019/IMG_0412.jpg', 'old'));
  expect(name).toMatch(/^\.prism-old-[\da-f-]+$/u);
  expect(path.extname(name)).toBe('');
});

test('an old file that can’t be deleted is left beside the photo, and the swap still counts', async () => {
  const { file, newFile, root } = await photoAndNewFile();
  deletes.fail = true;
  onTestFinished(() => {
    deletes.fail = false;
  });
  const swap = await swapInNewFile(file, newFile, await stat(file));
  expect(swap).toMatchObject({ kind: 'swapped-old-left' });
  await expect(readFile(file, 'utf8')).resolves.toBe('new photo, rated');
  const oldFile = swap.kind === 'swapped-old-left' ? swap.oldFile : '';
  await expect(readFile(oldFile, 'utf8')).resolves.toBe('old photo');
  expect(path.dirname(oldFile)).toBe(root);
});

// Linux has no call that sets a file's creation time.
test.skipIf(process.platform === 'linux')(
  'the photo swapped in keeps the old one’s creation time',
  async () => {
    const { file, newFile } = await photoAndNewFile();
    // On a Mac, a modified time before the creation time moves the creation time back too.
    const longAgo = new Date('2019-05-01T10:00:00Z');
    await utimes(file, longAgo, longAgo);
    const { birthtimeMs } = await stat(file);
    await swapInNewFile(file, newFile, await stat(file));
    expect((await stat(file)).birthtimeMs).toBe(birthtimeMs);
  },
);

test.skipIf(process.platform !== 'darwin')(
  'the photo swapped in keeps its Finder tags',
  async () => {
    const { file, newFile } = await photoAndNewFile();
    const tags = 'com.apple.metadata:_kMDItemUserTags';
    execFileSync('xattr', ['-w', tags, 'Red', file]);
    await swapInNewFile(file, newFile, await stat(file));
    expect(execFileSync('xattr', ['-p', tags, file]).toString().trim()).toBe('Red');
  },
);
