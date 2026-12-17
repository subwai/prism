import { canHoldKeywords, changeVideoKeywordInOpenFile, type KeywordChange } from '#keywords';
import { readFileTags } from '@prism/file-tags';
import { copyFile, mkdtemp, open, rm, stat } from 'node:fs/promises';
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

async function applyKeyword(file: string, change: KeywordChange): Promise<boolean> {
  const handle = await open(file, 'r+');
  try {
    const result = await changeVideoKeywordInOpenFile({
      change,
      file: handle,
      name: file,
      size: (await handle.stat()).size,
    });
    expect(result.changedRanges.length > 0).toBe(result.changed);
    return result.changed;
  } finally {
    await handle.close();
  }
}

test('only MP4, MOV and M4V videos hold keywords Prism writes', () => {
  expect(canHoldKeywords('Trips/clip.MOV')).toBe(true);
  expect(canHoldKeywords('Trips/clip.webm')).toBe(false);
  expect(canHoldKeywords('Trips/beach.jpg')).toBe(false);
});

test('a keyword is added once, whatever its case, and taken out again', async () => {
  const file = await copyOfClip();

  expect(await applyKeyword(file, { action: 'add', keyword: 'Beach' })).toBe(true);
  const { size } = await stat(file);
  expect(await applyKeyword(file, { action: 'add', keyword: 'beach' })).toBe(false);
  expect(await applyKeyword(file, { action: 'add', keyword: 'Sunset' })).toBe(true);
  expect((await readFileTags(file)).keywords).toEqual(['Beach', 'Sunset']);

  expect(await applyKeyword(file, { action: 'remove', keyword: 'BEACH' })).toBe(true);
  expect((await readFileTags(file)).keywords).toEqual(['Sunset']);
  expect((await stat(file)).size).toBeGreaterThanOrEqual(size);
});

test('a photo is refused, unwritten', async () => {
  const noopFile = {
    read: () => Promise.resolve({ bytesRead: 0 }),
    sync: () => Promise.resolve(),
    write: () => Promise.resolve(),
  };
  await expect(
    changeVideoKeywordInOpenFile({
      change: { action: 'add', keyword: 'Beach' },
      file: noopFile,
      name: '/nowhere/beach.jpg',
      size: 0,
    }),
  ).rejects.toThrow(/only be written into MP4/u);
});
