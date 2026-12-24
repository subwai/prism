import { closeExifTool } from '#exiftool';
import { readFileInfo } from '#file-info';
import { rewritePhotoWithRating } from '#ratings';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, expect, onTestFinished, test } from 'vitest';

afterAll(() => closeExifTool());

const require = createRequire(import.meta.url);

/** A copy of the test media file `name` in a folder of its own, removed after the test. */
async function copyOf(name: string) {
  const root = await mkdtemp(path.join(tmpdir(), 'file-info-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const file = path.join(root, name);
  await copyFile(require.resolve(`@prism/test-media/${name}`), file);
  return file;
}

test("a photo's info has what the file and its JPEG data say, and the rating in its XMP", async () => {
  const file = await copyOf('small.jpg');
  await rewritePhotoWithRating(file, 4);
  const groups = await readFileInfo(file);
  const field = (group: string, name: string) =>
    groups.find((each) => each.name === group)?.fields.find((each) => each.name === name)?.value;
  expect(field('System', 'File Name')).toBe('small.jpg');
  expect(field('File', 'MIME Type')).toBe('image/jpeg');
  expect(field('Composite', 'Image Size')).toBe('600x400');
  expect(field('XMP-xmp', 'Rating')).toBe('4');
  expect(groups.some((group) => group.name === 'ExifTool')).toBe(false);
});

test("a video's info has its tracks", async () => {
  const file = await copyOf('clip.mp4');
  const groups = await readFileInfo(file);
  const track = groups.find((group) => group.name === 'Track1');
  expect(track?.fields).toContainEqual({ name: 'Image Width', value: '320' });
});

test('a file that is gone fails to read', async () => {
  const file = await copyOf('small.jpg');
  await rm(file);
  await expect(readFileInfo(file)).rejects.toThrow();
});
