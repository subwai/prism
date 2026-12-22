import { makeTempFolder } from '#notes/uploads/__tests__/upload-temp';
import { moveUnderFreeName } from '#notes/uploads/move-under-free-name';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

test('moves a file in under its own name, or the first free one like it', async () => {
  const root = await makeTempFolder();
  const staged = path.join(root, 'staged');
  await writeFile(path.join(root, 'img_0001.jpg'), 'first');
  await writeFile(path.join(root, 'IMG_0001 (2).jpg'), 'second');

  await writeFile(staged, 'third');
  // Taken by a name that differs only in case, as most disks compare names.
  expect(await moveUnderFreeName({ desiredName: 'IMG_0001.jpg', file: staged, folder: root })).toBe(
    'IMG_0001 (3).jpg',
  );
  expect(await readFile(path.join(root, 'img_0001.jpg'), 'utf8')).toBe('first');
  expect(await readFile(path.join(root, 'IMG_0001 (3).jpg'), 'utf8')).toBe('third');

  await writeFile(staged, 'fresh');
  expect(await moveUnderFreeName({ desiredName: 'new.jpg', file: staged, folder: root })).toBe(
    'new.jpg',
  );
});

test('never takes a name Prism keeps for itself', async () => {
  const root = await makeTempFolder();
  const staged = path.join(root, 'staged');
  await writeFile(staged, 'bytes');
  expect(await moveUnderFreeName({ desiredName: '.prism-trash', file: staged, folder: root })).toBe(
    '.prism-trash (2)',
  );
  expect((await readdir(root)).toSorted()).toEqual(['.prism-trash (2)']);
});
