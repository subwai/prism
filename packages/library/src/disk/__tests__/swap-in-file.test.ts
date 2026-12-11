import { swapInNewFile, swapPathBeside } from '#disk/swap-in-file';
import { mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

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
  await swapInNewFile(file, newFile, await stat(file));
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
