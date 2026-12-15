import { canHoldKeywords, changeVideoKeyword } from '#keywords';
import { readFileTags } from '@prism/file-tags';
import { copyFile, mkdtemp, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

const require = createRequire(import.meta.url);

async function copyOfClip(): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), 'prism-keywords-'));
  onTestFinished(() => rm(folder, { force: true, recursive: true }));
  const file = path.join(folder, 'clip.mp4');
  await copyFile(require.resolve('@prism/test-media/clip.mp4'), file);
  return file;
}

test('only MP4, MOV and M4V videos hold keywords Prism writes', () => {
  expect(canHoldKeywords('Trips/clip.MOV')).toBe(true);
  expect(canHoldKeywords('Trips/clip.webm')).toBe(false);
  expect(canHoldKeywords('Trips/beach.jpg')).toBe(false);
});

test('a keyword is added once, whatever its case, and taken out again', async () => {
  const file = await copyOfClip();

  await changeVideoKeyword(file, { action: 'add', keyword: 'Beach' });
  const { size } = await stat(file);
  await changeVideoKeyword(file, { action: 'add', keyword: 'beach' });
  await changeVideoKeyword(file, { action: 'add', keyword: 'Sunset' });
  expect((await readFileTags(file)).keywords).toEqual(['Beach', 'Sunset']);

  await changeVideoKeyword(file, { action: 'remove', keyword: 'BEACH' });
  expect((await readFileTags(file)).keywords).toEqual(['Sunset']);
  expect((await stat(file)).size).toBeGreaterThanOrEqual(size);
});

test('a photo is refused, unwritten', async () => {
  await expect(
    changeVideoKeyword('/nowhere/beach.jpg', { action: 'add', keyword: 'Beach' }),
  ).rejects.toThrow(/only be written into MP4/u);
});
